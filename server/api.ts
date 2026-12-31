import express, { type NextFunction, type Request, type Response } from 'express';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI } from '@google/genai';
import {
  INSTRUMENTS,
  INSTRUMENT_MAP,
  TIMEFRAMES,
  getHigherTimeframe,
  type Candle,
  type ChartResponse,
  type MarketInstrument,
  type QuoteData,
  type Timeframe,
  type TradeAnalysisResult,
} from '../src/shared/markets.ts';
import { ALL_STRATEGIES, TRADING_STYLES } from '../src/shared/themes.ts';
import { analyzeTechnicals } from '../src/shared/indicators.ts';

function getCandidateDirs(): string[] {
  const dirs = [process.cwd()];
  try {
    if (typeof import.meta?.url === 'string' && import.meta.url) {
      const metaDir = path.dirname(fileURLToPath(import.meta.url));
      dirs.push(metaDir, path.resolve(metaDir, '..'));
    }
  } catch {
    // Ignore when bundled into a non-ESM runtime
  }
  return dirs;
}

function resolveFirebaseProjectId(): string | undefined {
  if (process.env.FIREBASE_PROJECT_ID?.trim()) {
    return process.env.FIREBASE_PROJECT_ID.trim();
  }
  for (const dir of getCandidateDirs()) {
    const configPath = path.resolve(dir, 'firebase-applet-config.json');
    if (fs.existsSync(configPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8'));
        if (typeof parsed?.projectId === 'string' && parsed.projectId.trim()) {
          return parsed.projectId.trim();
        }
      } catch {
        // Try next candidate
      }
    }
  }
  return undefined;
}

// Lazy-load Firebase Admin solely for stateless verifyIdToken() on MT5 routes
// so public market data routes never fail or slow down on serverless cold starts.
let cachedAdminAuth: { verifyIdToken: (token: string) => Promise<{ uid: string; email?: string }> } | null = null;
async function getAdminAuth() {
  if (cachedAdminAuth) return cachedAdminAuth;
  const [{ getApp, getApps, initializeApp }, { getAuth }] = await Promise.all([
    import('firebase-admin/app'),
    import('firebase-admin/auth'),
  ]);
  const firebaseProjectId = resolveFirebaseProjectId();
  const adminApp = getApps().length
    ? getApp()
    : initializeApp(firebaseProjectId ? { projectId: firebaseProjectId } : undefined);
  cachedAdminAuth = getAuth(adminApp);
  return cachedAdminAuth;
}

// AES-256-GCM encryption key for MT5 broker credentials kept strictly in backend memory
const rawMt5Key = process.env.MT5_ENCRYPTION_KEY?.trim() || '';
const MT5_KEY =
  rawMt5Key.length === 64 && /^[0-9a-fA-F]+$/.test(rawMt5Key)
    ? Buffer.from(rawMt5Key, 'hex')
    : crypto.randomBytes(32);
const MT5_BRIDGE_URL = process.env.MT5_BRIDGE_URL?.trim() || '';

interface EncryptedSecret {
  iv: string;
  tag: string;
  ciphertext: string;
}

interface StoredMt5Connection {
  broker: string;
  server: string;
  loginMasked: string;
  accountType: 'DEMO' | 'LIVE';
  riskPercent: number;
  autoTrade: boolean;
  encryptedCreds: EncryptedSecret;
  updatedAt: string;
}

const mt5Vault = new Map<string, StoredMt5Connection>();

function encryptSecret(plaintext: string): EncryptedSecret {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', MT5_KEY, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    ciphertext: encrypted.toString('base64'),
  };
}

function maskLogin(login: string): string {
  const clean = login.trim();
  if (clean.length <= 4) return '••••';
  return `${'•'.repeat(Math.min(6, clean.length - 4))}${clean.slice(-4)}`;
}

interface AuthedRequest extends Request {
  userId?: string;
  userEmail?: string;
}

async function requireFirebaseAuth(req: AuthedRequest, res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }
  const token = authHeader.slice(7).trim();
  if (!token) {
    res.status(401).json({ error: 'Missing bearer token' });
    return;
  }
  try {
    const adminAuth = await getAdminAuth();
    const decoded = await adminAuth.verifyIdToken(token);
    req.userId = decoded.uid;
    req.userEmail = decoded.email;
    next();
  } catch {
    res.status(401).json({ error: 'Invalid or expired session token' });
  }
}

export const apiApp = express();
apiApp.use(express.json({ limit: '64kb' }));

const TWELVE_DATA_API_KEY = process.env.TWELVE_DATA_API_KEY?.trim() || '';

let cachedAi: GoogleGenAI | null = null;
let cachedAiKey: string | null = null;

function getGeminiApiKey(): string {
  return process.env.GEMINI_API_KEY?.trim() || process.env.GOOGLE_API_KEY?.trim() || '';
}

function getAiClient(): GoogleGenAI | null {
  const apiKey = getGeminiApiKey();
  if (!apiKey) return null;
  if (!cachedAi || cachedAiKey !== apiKey) {
    cachedAi = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
    cachedAiKey = apiKey;
  }
  return cachedAi;
}

// ---- Simple In-Memory TTL Cache (keeps upstream providers healthy) ----
interface CacheEntry<T> {
  data: T;
  expiresAt: number;
}
const quotesCache: { entry: CacheEntry<QuoteData[]> | null } = { entry: null };
const candleCache = new Map<string, CacheEntry<ChartResponse>>();

const QUOTES_TTL_MS = 10_000;
const CANDLE_TTL_MS = 20_000;

// ---- Timeframe Mapping ----
const YAHOO_TF_MAP: Record<Timeframe, { interval: string; range: string; aggregate?: number }> = {
  M1: { interval: '1m', range: '1d' },
  M5: { interval: '5m', range: '5d' },
  M15: { interval: '15m', range: '5d' },
  M30: { interval: '30m', range: '1mo' },
  H1: { interval: '60m', range: '1mo' },
  H4: { interval: '60m', range: '3mo', aggregate: 4 },
  D1: { interval: '1d', range: '1y' },
  W1: { interval: '1wk', range: '5y' },
};

const TWELVE_TF_MAP: Record<Timeframe, string> = {
  M1: '1min',
  M5: '5min',
  M15: '15min',
  M30: '30min',
  H1: '1h',
  H4: '4h',
  D1: '1day',
  W1: '1week',
};

function isFiniteNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function aggregateCandles(candles: Candle[], groupSize: number): Candle[] {
  if (groupSize <= 1) return candles;
  const bucketSeconds = groupSize * 3600;
  const map = new Map<number, Candle>();
  for (const c of candles) {
    const bucket = Math.floor(c.time / bucketSeconds) * bucketSeconds;
    const existing = map.get(bucket);
    if (!existing) {
      map.set(bucket, { ...c, time: bucket });
    } else {
      existing.high = Math.max(existing.high, c.high);
      existing.low = Math.min(existing.low, c.low);
      existing.close = c.close;
      existing.volume += c.volume;
    }
  }
  return Array.from(map.values()).sort((a, b) => a.time - b.time);
}

async function fetchYahooChart(
  instrument: MarketInstrument,
  timeframe: Timeframe
): Promise<{
  candles: Candle[];
  price: number | null;
  previousClose: number | null;
  high24h: number | null;
  low24h: number | null;
  volume: number | null;
  marketState?: string;
}> {
  const cfg = YAHOO_TF_MAP[timeframe];
  const encoded = encodeURIComponent(instrument.yahooSymbol);
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encoded}?range=${cfg.range}&interval=${cfg.interval}&includePrePost=false`;

  const res = await fetch(url, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (compatible; TshepoIndicator/1.0)',
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(4500),
  });

  if (!res.ok) {
    throw new Error(`Yahoo Finance HTTP ${res.status} for ${instrument.symbol}`);
  }

  const json = await res.json();
  const result = json?.chart?.result?.[0];
  if (!result) {
    throw new Error(`No chart data returned for ${instrument.symbol}`);
  }

  const meta = result.meta ?? {};
  const timestamps: number[] = result.timestamp ?? [];
  const quote = result.indicators?.quote?.[0] ?? {};
  const opens: (number | null)[] = quote.open ?? [];
  const highs: (number | null)[] = quote.high ?? [];
  const lows: (number | null)[] = quote.low ?? [];
  const closes: (number | null)[] = quote.close ?? [];
  const volumes: (number | null)[] = quote.volume ?? [];

  let candles: Candle[] = [];
  for (let i = 0; i < timestamps.length; i++) {
    const t = timestamps[i];
    const o = opens[i];
    const h = highs[i];
    const l = lows[i];
    const c = closes[i];
    const v = volumes[i];
    if (isFiniteNum(t) && isFiniteNum(o) && isFiniteNum(h) && isFiniteNum(l) && isFiniteNum(c)) {
      candles.push({
        time: t,
        open: o,
        high: Math.max(h, o, c),
        low: Math.min(l, o, c),
        close: c,
        volume: isFiniteNum(v) ? v : 0,
      });
    }
  }

  // Deduplicate & sort chronologically
  const seen = new Set<number>();
  candles = candles
    .sort((a, b) => a.time - b.time)
    .filter((c) => {
      if (seen.has(c.time)) return false;
      seen.add(c.time);
      return true;
    });

  if (cfg.aggregate) {
    candles = aggregateCandles(candles, cfg.aggregate);
  }

  const lastCandle = candles[candles.length - 1];
  const price = isFiniteNum(meta.regularMarketPrice)
    ? meta.regularMarketPrice
    : lastCandle
      ? lastCandle.close
      : null;

  const previousClose = isFiniteNum(meta.chartPreviousClose)
    ? meta.chartPreviousClose
    : isFiniteNum(meta.previousClose)
      ? meta.previousClose
      : null;

  const high24h = isFiniteNum(meta.regularMarketDayHigh)
    ? meta.regularMarketDayHigh
    : lastCandle
      ? lastCandle.high
      : null;
  const low24h = isFiniteNum(meta.regularMarketDayLow)
    ? meta.regularMarketDayLow
    : lastCandle
      ? lastCandle.low
      : null;
  const volume = isFiniteNum(meta.regularMarketVolume) ? meta.regularMarketVolume : null;

  return { candles, price, previousClose, high24h, low24h, volume, marketState: meta.marketState };
}

async function fetchCoinbaseTicker(product: string): Promise<{
  price: number | null;
  bid: number | null;
  ask: number | null;
  volume: number | null;
}> {
  const res = await fetch(
    `https://api.exchange.coinbase.com/products/${encodeURIComponent(product)}/ticker`,
    {
      headers: { 'User-Agent': 'TSHEPO-INDICATOR', Accept: 'application/json' },
      signal: AbortSignal.timeout(4500),
    }
  );
  if (!res.ok) throw new Error(`Coinbase HTTP ${res.status}`);
  const data = await res.json();
  const price = Number(data?.price);
  const bid = Number(data?.bid);
  const ask = Number(data?.ask);
  const volume = Number(data?.volume);
  return {
    price: Number.isFinite(price) && price > 0 ? price : null,
    bid: Number.isFinite(bid) && bid > 0 ? bid : null,
    ask: Number.isFinite(ask) && ask > 0 ? ask : null,
    volume: Number.isFinite(volume) && volume >= 0 ? volume : null,
  };
}

async function fetchTwelveDataCandles(
  instrument: MarketInstrument,
  timeframe: Timeframe
): Promise<{ candles: Candle[]; price: number | null; previousClose: number | null }> {
  const interval = TWELVE_TF_MAP[timeframe];
  const url = `https://api.twelvedata.com/time_series?symbol=${encodeURIComponent(
    instrument.twelveDataSymbol
  )}&interval=${interval}&outputsize=220&apikey=${encodeURIComponent(TWELVE_DATA_API_KEY)}`;

  const res = await fetch(url, { signal: AbortSignal.timeout(5500) });
  if (!res.ok) throw new Error(`Twelve Data HTTP ${res.status}`);
  const json = await res.json();
  if (json?.status === 'error' || !Array.isArray(json?.values)) {
    throw new Error(json?.message || 'Twelve Data invalid response');
  }

  const candles: Candle[] = json.values
    .map((row: Record<string, string>) => {
      const ts = Math.floor(Date.parse(row.datetime.replace(' ', 'T') + 'Z') / 1000);
      const o = Number(row.open);
      const h = Number(row.high);
      const l = Number(row.low);
      const c = Number(row.close);
      const v = Number(row.volume ?? '0');
      if (![ts, o, h, l, c].every(Number.isFinite)) return null;
      return { time: ts, open: o, high: h, low: l, close: c, volume: Number.isFinite(v) ? v : 0 };
    })
    .filter((c: Candle | null): c is Candle => c !== null)
    .sort((a: Candle, b: Candle) => a.time - b.time);

  if (candles.length === 0) throw new Error('Twelve Data returned zero candles');
  const price = candles[candles.length - 1].close;
  const previousClose = candles.length > 1 ? candles[candles.length - 2].close : null;
  return { candles, price, previousClose };
}

async function getQuoteForInstrument(instrument: MarketInstrument): Promise<QuoteData> {
  const nowIso = new Date().toISOString();
  try {
    let price: number | null = null;
    let bid: number | null = null;
    let ask: number | null = null;
    let previousClose: number | null = null;
    let high24h: number | null = null;
    let low24h: number | null = null;
    let volume: number | null = null;
    let source = 'Yahoo Finance';
    let status: QuoteData['status'] = 'DELAYED';

    // Use Coinbase real-time bid/ask + Yahoo 24h baseline for Crypto
    if (instrument.coinbaseProduct) {
      const [cbRes, yhRes] = await Promise.allSettled([
        fetchCoinbaseTicker(instrument.coinbaseProduct),
        fetchYahooChart(instrument, 'D1'),
      ]);

      if (yhRes.status === 'fulfilled') {
        price = yhRes.value.price;
        const candles = yhRes.value.candles;
        if (candles.length >= 2) {
          previousClose = candles[candles.length - 2].close;
        } else {
          previousClose = yhRes.value.previousClose;
        }
        high24h = yhRes.value.high24h;
        low24h = yhRes.value.low24h;
        volume = yhRes.value.volume;
      }

      if (cbRes.status === 'fulfilled' && cbRes.value.price !== null) {
        price = cbRes.value.price;
        bid = cbRes.value.bid;
        ask = cbRes.value.ask;
        if (cbRes.value.volume !== null) volume = cbRes.value.volume;
        source = 'Coinbase Exchange';
        status = 'LIVE';
      }
    } else if (TWELVE_DATA_API_KEY) {
      try {
        const res = await fetch(
          `https://api.twelvedata.com/quote?symbol=${encodeURIComponent(
            instrument.twelveDataSymbol
          )}&apikey=${encodeURIComponent(TWELVE_DATA_API_KEY)}`,
          { signal: AbortSignal.timeout(5000) }
        );
        const q = await res.json();
        if (res.ok && q && q.status !== 'error' && Number.isFinite(Number(q.close))) {
          price = Number(q.close);
          previousClose = Number.isFinite(Number(q.previous_close)) ? Number(q.previous_close) : null;
          high24h = Number.isFinite(Number(q.high)) ? Number(q.high) : null;
          low24h = Number.isFinite(Number(q.low)) ? Number(q.low) : null;
          volume = Number.isFinite(Number(q.volume)) ? Number(q.volume) : null;
          source = 'Twelve Data';
          status = 'LIVE';
        }
      } catch {
        // Fallback to Yahoo Finance below
      }
    }

    if (price === null) {
      const yh = await fetchYahooChart(instrument, 'D1');
      price = yh.price;
      const candles = yh.candles;
      if (candles.length >= 2) {
        const prior = candles[candles.length - 2].close;
        previousClose = Number.isFinite(prior) ? prior : yh.previousClose;
      } else {
        previousClose = yh.previousClose;
      }
      high24h = yh.high24h;
      low24h = yh.low24h;
      volume = yh.volume;
      source = 'Yahoo Finance';
      status =
        yh.marketState === 'REGULAR' ||
        instrument.category === 'MAJOR FX' ||
        instrument.category === 'CROSSES'
          ? 'LIVE'
          : 'DELAYED';
    }

    if (price === null) {
      throw new Error('Price unavailable');
    }

    const change = previousClose !== null && previousClose > 0 ? price - previousClose : null;
    const changePercent =
      previousClose !== null && previousClose > 0 ? ((price - previousClose) / previousClose) * 100 : null;

    return {
      symbol: instrument.symbol,
      name: instrument.name,
      category: instrument.category,
      decimals: instrument.decimals,
      price,
      bid,
      ask,
      previousClose,
      change,
      changePercent,
      high24h,
      low24h,
      volume,
      source,
      status,
      updatedAt: nowIso,
    };
  } catch (err) {
    return {
      symbol: instrument.symbol,
      name: instrument.name,
      category: instrument.category,
      decimals: instrument.decimals,
      price: null,
      bid: null,
      ask: null,
      previousClose: null,
      change: null,
      changePercent: null,
      high24h: null,
      low24h: null,
      volume: null,
      source: 'Disconnected',
      status: 'DATA UNAVAILABLE',
      updatedAt: nowIso,
      error: err instanceof Error ? err.message : 'DATA UNAVAILABLE',
    };
  }
}

async function getCandlesData(symbol: string, timeframe: Timeframe): Promise<ChartResponse> {
  const key = `${symbol}:${timeframe}`;
  const cached = candleCache.get(key);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.data;
  }

  const instrument = INSTRUMENT_MAP[symbol];
  const nowIso = new Date().toISOString();

  try {
    let candles: Candle[] = [];
    let price: number | null = null;
    let previousClose: number | null = null;
    let source = 'Yahoo Finance';
    let status: ChartResponse['status'] = 'LIVE';

    if (TWELVE_DATA_API_KEY) {
      try {
        const td = await fetchTwelveDataCandles(instrument, timeframe);
        candles = td.candles;
        price = td.price;
        previousClose = td.previousClose;
        source = 'Twelve Data';
        status = 'LIVE';
      } catch {
        // Fallback to Yahoo Finance
      }
    }

    if (candles.length === 0) {
      const yh = await fetchYahooChart(instrument, timeframe);
      candles = yh.candles;
      price = yh.price;
      previousClose = yh.previousClose;
      source = 'Yahoo Finance';
      status =
        yh.marketState === 'REGULAR' ||
        instrument.category === 'MAJOR FX' ||
        instrument.category === 'CROSSES' ||
        instrument.category === 'CRYPTO'
          ? 'LIVE'
          : 'DELAYED';
    }

    if (candles.length === 0) {
      throw new Error('No OHLC candles available');
    }

    const changePercent =
      price !== null && previousClose !== null && previousClose > 0
        ? ((price - previousClose) / previousClose) * 100
        : null;

    const hasRealVolume = candles.some((c) => c.volume > 0);

    const payload: ChartResponse = {
      symbol,
      timeframe,
      source,
      status,
      updatedAt: nowIso,
      candles,
      price,
      previousClose,
      changePercent,
      hasRealVolume,
    };

    candleCache.set(key, { data: payload, expiresAt: Date.now() + CANDLE_TTL_MS });
    return payload;
  } catch (err) {
    return {
      symbol,
      timeframe,
      source: 'Disconnected',
      status: 'DATA UNAVAILABLE',
      updatedAt: nowIso,
      candles: [],
      price: null,
      previousClose: null,
      changePercent: null,
      hasRealVolume: false,
      error: err instanceof Error ? err.message : 'DATA UNAVAILABLE',
    };
  }
}

const ANALYSIS_SCHEMA = {
  type: 'object',
  properties: {
    decision: { type: 'string', enum: ['BUY', 'SELL', 'WAIT'] },
    entryPrice: { type: 'number' },
    stopLoss: { type: 'number' },
    tp1: { type: 'number' },
    tp2: { type: 'number' },
    tp3: { type: 'number' },
    riskRewardRatio: { type: 'string' },
    confidenceScore: { type: 'number' },
    higherTimeframeTrend: {
      type: 'string',
      enum: ['BULLISH', 'BEARISH', 'RANGING', 'INSUFFICIENT_DATA'],
    },
    marketStructure: { type: 'string' },
    bosStatus: { type: 'string' },
    chochStatus: { type: 'string' },
    liquiditySweep: { type: 'string' },
    candlestickPatterns: { type: 'array', items: { type: 'string' } },
    emaAlignment: { type: 'string' },
    rsiReading: { type: 'string' },
    macdReading: { type: 'string' },
    volatility: { type: 'string' },
    invalidationLevel: { type: 'string' },
    reasons: { type: 'array', items: { type: 'string' } },
    conflicts: { type: 'array', items: { type: 'string' } },
  },
  required: [
    'decision',
    'entryPrice',
    'stopLoss',
    'tp1',
    'tp2',
    'tp3',
    'riskRewardRatio',
    'confidenceScore',
    'higherTimeframeTrend',
    'marketStructure',
    'bosStatus',
    'chochStatus',
    'liquiditySweep',
    'candlestickPatterns',
    'emaAlignment',
    'rsiReading',
    'macdReading',
    'volatility',
    'invalidationLevel',
    'reasons',
    'conflicts',
  ],
};

// ---- Shared API Router (works on Express and Netlify Functions) ----
export const apiRouter = express.Router();

apiRouter.get('/health', (_req: Request, res: Response) => {
  res.json({
    ok: true,
    product: 'TSHEPO INDICATOR',
    marketDataProvider: TWELVE_DATA_API_KEY
      ? 'Twelve Data (Primary) + Yahoo Finance / Coinbase (Fallback)'
      : 'Yahoo Finance + Coinbase Exchange (Live Public Feed)',
    twelveDataConfigured: Boolean(TWELVE_DATA_API_KEY),
    geminiConfigured: Boolean(getGeminiApiKey()),
    mt5BridgeConfigured: Boolean(MT5_BRIDGE_URL),
    encryptionActive: true,
    serverTime: new Date().toISOString(),
  });
});

// ---- Authenticated Encrypted MT5 Bridge Routes ----
apiRouter.get('/mt5/connection', requireFirebaseAuth, (req: AuthedRequest, res: Response) => {
  const uid = req.userId!;
  const record = mt5Vault.get(uid);
  if (!record) {
    res.json({
      configured: false,
      connected: false,
      status: 'NOT CONNECTED',
      broker: 'HFM',
      server: 'HFMarketsSA-Demo',
      loginMasked: '',
      accountType: 'DEMO',
      riskPercent: 1,
      autoTrade: false,
      bridgeConfigured: Boolean(MT5_BRIDGE_URL),
      updatedAt: null,
    });
    return;
  }
  res.json({
    configured: true,
    connected: false,
    status: MT5_BRIDGE_URL ? 'BRIDGE STANDBY' : 'NOT CONNECTED',
    broker: record.broker,
    server: record.server,
    loginMasked: record.loginMasked,
    accountType: record.accountType,
    riskPercent: record.riskPercent,
    autoTrade: record.autoTrade,
    bridgeConfigured: Boolean(MT5_BRIDGE_URL),
    updatedAt: record.updatedAt,
  });
});

apiRouter.post('/mt5/connection', requireFirebaseAuth, (req: AuthedRequest, res: Response) => {
  const uid = req.userId!;
  const broker = String(req.body?.broker || '').trim().slice(0, 64);
  const server = String(req.body?.server || '').trim().slice(0, 96);
  const login = String(req.body?.login || '').trim().slice(0, 48);
  const password = String(req.body?.password || '');
  const accountType = req.body?.accountType === 'LIVE' ? 'LIVE' : 'DEMO';
  const riskRaw = Number(req.body?.riskPercent);
  const riskPercent = Number.isFinite(riskRaw) ? Math.max(0.1, Math.min(10, Number(riskRaw.toFixed(2)))) : 1;
  const autoTrade = Boolean(req.body?.autoTrade);
  const autoTradeConfirmed = Boolean(req.body?.autoTradeConfirmed);

  if (!broker || !server || !login) {
    res.status(400).json({ error: 'Broker, Server, and Login are required.' });
    return;
  }
  const existing = mt5Vault.get(uid);
  if (!password && !existing) {
    res.status(400).json({ error: 'Broker password is required for initial connection.' });
    return;
  }
  if (autoTrade && !autoTradeConfirmed) {
    res.status(400).json({ error: 'Explicit confirmation is required before enabling auto-trade.' });
    return;
  }

  const encryptedCreds = password
    ? encryptSecret(JSON.stringify({ login, password, server, broker }))
    : existing!.encryptedCreds;

  const updated: StoredMt5Connection = {
    broker,
    server,
    loginMasked: maskLogin(login),
    accountType,
    riskPercent,
    autoTrade: MT5_BRIDGE_URL ? autoTrade : false,
    encryptedCreds,
    updatedAt: new Date().toISOString(),
  };

  mt5Vault.set(uid, updated);

  res.json({
    configured: true,
    connected: false,
    status: MT5_BRIDGE_URL ? 'BRIDGE STANDBY' : 'NOT CONNECTED',
    broker: updated.broker,
    server: updated.server,
    loginMasked: updated.loginMasked,
    accountType: updated.accountType,
    riskPercent: updated.riskPercent,
    autoTrade: updated.autoTrade,
    bridgeConfigured: Boolean(MT5_BRIDGE_URL),
    updatedAt: updated.updatedAt,
    message: MT5_BRIDGE_URL
      ? 'Credentials encrypted and stored for the external MT5 bridge.'
      : 'Credentials encrypted in backend vault. Connect an external authenticated MT5 bridge (MT5_BRIDGE_URL) to enable live order execution.',
  });
});

apiRouter.patch('/mt5/connection', requireFirebaseAuth, (req: AuthedRequest, res: Response) => {
  const uid = req.userId!;
  const existing = mt5Vault.get(uid);
  if (!existing) {
    res.status(404).json({ error: 'No broker connection saved yet.' });
    return;
  }
  const nextAuto = Boolean(req.body?.autoTrade);
  if (nextAuto && !req.body?.autoTradeConfirmed) {
    res.status(400).json({ error: 'Explicit confirmation required to enable auto-trade.' });
    return;
  }
  existing.autoTrade = MT5_BRIDGE_URL ? nextAuto : false;
  existing.updatedAt = new Date().toISOString();
  res.json({
    configured: true,
    connected: false,
    status: MT5_BRIDGE_URL ? 'BRIDGE STANDBY' : 'NOT CONNECTED',
    broker: existing.broker,
    server: existing.server,
    loginMasked: existing.loginMasked,
    accountType: existing.accountType,
    riskPercent: existing.riskPercent,
    autoTrade: existing.autoTrade,
    bridgeConfigured: Boolean(MT5_BRIDGE_URL),
    updatedAt: existing.updatedAt,
  });
});

apiRouter.delete('/mt5/connection', requireFirebaseAuth, (req: AuthedRequest, res: Response) => {
  mt5Vault.delete(req.userId!);
  res.json({
    configured: false,
    connected: false,
    status: 'NOT CONNECTED',
    broker: 'HFM',
    server: 'HFMarketsSA-Demo',
    loginMasked: '',
    accountType: 'DEMO',
    riskPercent: 1,
    autoTrade: false,
    bridgeConfigured: Boolean(MT5_BRIDGE_URL),
    updatedAt: null,
  });
});

apiRouter.get('/quotes', async (_req: Request, res: Response) => {
  try {
    res.setHeader('Cache-Control', 'public, s-maxage=10, stale-while-revalidate=20');
    if (quotesCache.entry && quotesCache.entry.expiresAt > Date.now()) {
      res.json({
        quotes: quotesCache.entry.data,
        provider: TWELVE_DATA_API_KEY ? 'Twelve Data / Public Feed' : 'Yahoo Finance / Coinbase Exchange',
        updatedAt: new Date().toISOString(),
        cached: true,
      });
      return;
    }

    const results = await Promise.all(INSTRUMENTS.map((inst) => getQuoteForInstrument(inst)));
    quotesCache.entry = { data: results, expiresAt: Date.now() + QUOTES_TTL_MS };

    const anyLive = results.some((q) => q.status === 'LIVE' || q.status === 'DELAYED');
    res.json({
      quotes: results,
      provider: TWELVE_DATA_API_KEY ? 'Twelve Data / Public Feed' : 'Yahoo Finance / Coinbase Exchange',
      connectionStatus: anyLive ? 'CONNECTED' : 'DISCONNECTED',
      updatedAt: new Date().toISOString(),
      cached: false,
    });
  } catch (err) {
    res.status(502).json({
      quotes: [],
      connectionStatus: 'DISCONNECTED',
      error: err instanceof Error ? err.message : 'DATA UNAVAILABLE',
    });
  }
});

apiRouter.get('/candles', async (req: Request, res: Response) => {
  const symbol = String(req.query.symbol || '').toUpperCase().trim();
  const timeframe = String(req.query.timeframe || 'H1').toUpperCase().trim() as Timeframe;

  if (!INSTRUMENT_MAP[symbol]) {
    res.status(400).json({ error: `Unsupported symbol: ${symbol}` });
    return;
  }
  if (!TIMEFRAMES.includes(timeframe)) {
    res.status(400).json({ error: `Unsupported timeframe: ${timeframe}` });
    return;
  }

  res.setHeader('Cache-Control', 'public, s-maxage=15, stale-while-revalidate=30');
  const data = await getCandlesData(symbol, timeframe);
  if (data.status === 'DATA UNAVAILABLE') {
    res.status(503).json(data);
    return;
  }
  res.json(data);
});

apiRouter.post('/analysis', async (req: Request, res: Response) => {
  const symbol = String(req.body?.symbol || '').toUpperCase().trim();
  const timeframe = String(req.body?.timeframe || 'H1').toUpperCase().trim() as Timeframe;
  const rawStyle = String(req.body?.tradingStyle || 'DAY TRADING').toUpperCase().trim();
  const tradingStyle = TRADING_STYLES.includes(rawStyle as (typeof TRADING_STYLES)[number])
    ? rawStyle
    : 'DAY TRADING';
  const rawRr = Number(req.body?.riskRewardTarget);
  const targetRiskReward = Number.isFinite(rawRr) ? Math.max(1, Math.min(5, Number(rawRr.toFixed(1)))) : 2.0;
  const rawStrategies = Array.isArray(req.body?.selectedStrategies) ? req.body.selectedStrategies : [];
  const selectedStrategies: string[] = rawStrategies
    .filter((s: unknown): s is string => typeof s === 'string' && ALL_STRATEGIES.includes(s))
    .slice(0, 11);
  const activeStrategies =
    selectedStrategies.length > 0 ? selectedStrategies : ['AI Strategy'];

  const rawChartContext =
    typeof req.body?.chartContext === 'string' ? req.body.chartContext.trim().slice(0, 140) : '';
  const chartContext = rawChartContext || `TradingView Advanced Chart (${symbol}, ${timeframe})`;

  if (!INSTRUMENT_MAP[symbol]) {
    res.status(400).json({ error: `Unsupported symbol: ${symbol}` });
    return;
  }
  if (!TIMEFRAMES.includes(timeframe)) {
    res.status(400).json({ error: `Unsupported timeframe: ${timeframe}` });
    return;
  }

  const instrument = INSTRUMENT_MAP[symbol];
  const higherTimeframe = getHigherTimeframe(timeframe);
  const disclaimer =
    'Analysis only — not financial advice or broker execution. Confidence score reflects multi-factor technical confluence, NOT probability of winning.';

  try {
    const [primaryData, htfData] = await Promise.all([
      getCandlesData(symbol, timeframe),
      higherTimeframe !== timeframe ? getCandlesData(symbol, higherTimeframe) : Promise.resolve(null),
    ]);

    if (primaryData.status === 'DATA UNAVAILABLE' || primaryData.candles.length < 30) {
      const waitPayload: TradeAnalysisResult = {
        pair: symbol,
        timeframe,
        higherTimeframe,
        decision: 'WAIT',
        currentPrice: primaryData.price,
        entryPrice: primaryData.price ?? 0,
        stopLoss: 0,
        tp1: 0,
        tp2: 0,
        tp3: 0,
        riskRewardRatio: '—',
        confidenceScore: 0,
        higherTimeframeTrend: 'INSUFFICIENT_DATA',
        marketStructure: 'Insufficient market data',
        bosStatus: 'Not available',
        chochStatus: 'Not available',
        liquiditySweep: 'Not available',
        candlestickPatterns: [],
        emaAlignment: 'INSUFFICIENT',
        rsiReading: 'INSUFFICIENT',
        macdReading: 'INSUFFICIENT',
        volatility: 'INSUFFICIENT',
        invalidationLevel: 'Wait for live feed reconnection and sufficient candles',
        reasons: ['Live OHLC data is insufficient or unavailable for a confirmed signal.'],
        conflicts: ['Minimum 30 verified candles are required before issuing a directional setup.'],
        dataStatus: 'INSUFFICIENT',
        dataSource: primaryData.source,
        analyzedAt: new Date().toISOString(),
        disclaimer,
      };
      res.json(waitPayload);
      return;
    }

    const ai = getAiClient();
    if (!ai) {
      res.status(503).json({
        error:
          'GEMINI_API_KEY is missing on this server. Add GEMINI_API_KEY in Netlify → Site configuration → Environment variables (enable Functions scope / All scopes), then trigger a new deploy.',
      });
      return;
    }

    const tech = analyzeTechnicals(primaryData.candles);
    const htfTech = htfData && htfData.candles.length >= 30 ? analyzeTechnicals(htfData.candles) : tech;
    const recentCandles = primaryData.candles.slice(-15).map((c) => ({
      t: new Date(c.time * 1000).toISOString(),
      o: Number(c.open.toFixed(instrument.decimals)),
      h: Number(c.high.toFixed(instrument.decimals)),
      l: Number(c.low.toFixed(instrument.decimals)),
      c: Number(c.close.toFixed(instrument.decimals)),
    }));

    const analysisInput = JSON.stringify({
      symbol,
      chartContext,
      instrumentName: instrument.name,
      decimals: instrument.decimals,
      timeframe,
      higherTimeframe,
      tradingStyle,
      targetRiskRewardRatio: `1:${targetRiskReward.toFixed(1)}`,
      selectedStrategies: activeStrategies,
      dataSource: primaryData.source,
      currentPrice: primaryData.price,
      primaryTechnicals: {
        candleCount: tech.candleCount,
        ema20: tech.ema20,
        ema50: tech.ema50,
        ema200: tech.ema200,
        emaAlignment: tech.emaAlignment,
        rsi14: tech.rsi14,
        rsiState: tech.rsiState,
        macd: tech.macd,
        atr14: tech.atr14,
        volatilityLabel: tech.volatilityLabel,
        supportLevels: tech.supportLevels,
        resistanceLevels: tech.resistanceLevels,
        fibonacci: tech.fibonacci?.levels,
        marketStructure: tech.marketStructure,
        bosStatus: tech.bosStatus,
        chochStatus: tech.chochStatus,
        liquiditySweep: tech.liquiditySweep,
        candlestickPatterns: tech.candlestickPatterns,
        trendBias: tech.trendBias,
      },
      higherTimeframeTechnicals: {
        timeframe: higherTimeframe,
        candleCount: htfTech.candleCount,
        emaAlignment: htfTech.emaAlignment,
        rsi14: htfTech.rsi14,
        macdState: htfTech.macd?.state ?? 'INSUFFICIENT',
        marketStructure: htfTech.marketStructure,
        trendBias: htfTech.trendBias,
      },
      last15Candles: recentCandles,
    });

    const systemInstruction = `You are TSHEPO INDICATOR, a disciplined institutional market structure analyst.
You are scanning the active ${chartContext}.
Analyze ONLY the supplied real OHLC candles and computed technical indicators representing that TradingView chart. Never invent prices or news.

ACTIVE TRADER PROFILE:
- Trading Style: ${tradingStyle}
- Preferred Minimum Risk:Reward Ratio (to TP2): 1:${targetRiskReward.toFixed(1)}
- Active Strategies to evaluate explicitly: ${activeStrategies.join(', ')}

STRICT DECISION RULES:
1. You may return ONLY "BUY", "SELL", or "WAIT".
2. Evaluate the setup specifically through the lens of the active strategies (${activeStrategies.join(', ')}) and ${tradingStyle} style (Smart Money Concepts, ICT, Supply & Demand, Order Blocks, BOS/CHoCH, Liquidity Sweeps, Price Action, Fibonacci, Trend/Mean Reversion as selected).
3. Bias toward giving a clear actionable "BUY" or "SELL" setup with realistic Entry, Stop Loss, and TP1/TP2/TP3 whenever the majority of indicators align directionally (for example: higher timeframe trend + EMA alignment + MACD direction agree, OR clear BOS/CHoCH/sweep with momentum support). Do NOT force "WAIT" just because of a minor secondary conflict (such as oversold/overbought RSI in a strong trend, low intraday volatility, or an expanding-range label while EMAs and HTF clearly trend).
4. Return "WAIT" ONLY when:
   - Higher timeframe trend and primary EMA alignment point in directly opposite directions with no BOS/CHoCH confirmation, OR
   - Price action, EMAs, RSI, and MACD are genuinely flat/conflicted with no directional edge, OR
   - Real market data is insufficient.
5. For "BUY":
   - If price is near a pullback/support zone, place entryPrice near currentPrice (or a clear limit/retest level close to currentPrice).
   - stopLoss MUST be strictly below entryPrice (placed near recent support / ATR invalidation).
   - tp1 < tp2 < tp3 and all strictly above entryPrice.
   - Aim for TP2 at least 1:${targetRiskReward.toFixed(1)} risk-to-reward when structure allows.
6. For "SELL":
   - If price is near a pullback/resistance zone, place entryPrice near currentPrice (or a clear limit/retest level close to currentPrice).
   - stopLoss MUST be strictly above entryPrice (placed near recent resistance / ATR invalidation).
   - tp1 > tp2 > tp3 and all strictly below entryPrice.
   - Aim for TP2 at least 1:${targetRiskReward.toFixed(1)} risk-to-reward when structure allows.
7. For "WAIT":
   - Set entryPrice to currentPrice, and set stopLoss, tp1, tp2, tp3 to 0, riskRewardRatio to "—".
8. Round all prices to ${instrument.decimals} decimals.
9. confidenceScore (0-100) measures multi-factor technical confluence ONLY — never claim win probability or guaranteed profits.
10. Explicitly note both supporting factors and any caution/risk factors (e.g., RSI near 30/70, nearby S/R, volatility) inside "reasons" and "conflicts".`;

    const interaction = await ai.interactions.create({
      model: 'gemini-helium',
      input: `Analyze this real market snapshot and return the JSON trade decision:\n${analysisInput}`,
      system_instruction: systemInstruction,
      store: false,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: ANALYSIS_SCHEMA,
      },
    });

    const rawText = interaction.output_text?.trim();
    if (!rawText) {
      throw new Error('Gemini returned an empty analysis response');
    }

    const parsed = JSON.parse(rawText);

    // Server-side sanity guard on price geometry
    let decision = parsed.decision as TradeAnalysisResult['decision'];
    let entryPrice = Number(parsed.entryPrice) || primaryData.price || 0;
    let stopLoss = Number(parsed.stopLoss) || 0;
    let tp1 = Number(parsed.tp1) || 0;
    let tp2 = Number(parsed.tp2) || 0;
    let tp3 = Number(parsed.tp3) || 0;
    let riskRewardRatio = String(parsed.riskRewardRatio || '—').slice(0, 32);

    if (decision === 'BUY') {
      if (!(stopLoss > 0 && stopLoss < entryPrice && tp1 > entryPrice)) {
        decision = 'WAIT';
        stopLoss = 0; tp1 = 0; tp2 = 0; tp3 = 0; riskRewardRatio = '—';
      }
    } else if (decision === 'SELL') {
      if (!(stopLoss > entryPrice && tp1 > 0 && tp1 < entryPrice)) {
        decision = 'WAIT';
        stopLoss = 0; tp1 = 0; tp2 = 0; tp3 = 0; riskRewardRatio = '—';
      }
    } else {
      entryPrice = primaryData.price ?? entryPrice;
      stopLoss = 0; tp1 = 0; tp2 = 0; tp3 = 0; riskRewardRatio = '—';
    }

    const round = (n: number) => Number(n.toFixed(instrument.decimals));
    const responsePayload: TradeAnalysisResult = {
      pair: symbol,
      timeframe,
      higherTimeframe,
      decision,
      currentPrice: primaryData.price,
      entryPrice: round(entryPrice),
      stopLoss: decision === 'WAIT' ? 0 : round(stopLoss),
      tp1: decision === 'WAIT' ? 0 : round(tp1),
      tp2: decision === 'WAIT' ? 0 : round(tp2),
      tp3: decision === 'WAIT' ? 0 : round(tp3),
      riskRewardRatio,
      confidenceScore: Math.max(0, Math.min(100, Math.round(Number(parsed.confidenceScore) || 0))),
      higherTimeframeTrend: parsed.higherTimeframeTrend,
      marketStructure: String(parsed.marketStructure || tech.marketStructure).slice(0, 240),
      bosStatus: String(parsed.bosStatus || tech.bosStatus).slice(0, 200),
      chochStatus: String(parsed.chochStatus || tech.chochStatus).slice(0, 200),
      liquiditySweep: String(parsed.liquiditySweep || tech.liquiditySweep).slice(0, 200),
      candlestickPatterns: Array.isArray(parsed.candlestickPatterns)
        ? parsed.candlestickPatterns.slice(0, 5).map(String)
        : tech.candlestickPatterns,
      emaAlignment: String(parsed.emaAlignment || tech.emaAlignment).slice(0, 160),
      rsiReading: String(parsed.rsiReading || `${tech.rsi14?.toFixed(1) ?? '—'} (${tech.rsiState})`).slice(0, 160),
      macdReading: String(parsed.macdReading || tech.macd?.state || 'INSUFFICIENT').slice(0, 160),
      volatility: String(parsed.volatility || tech.volatilityLabel).slice(0, 160),
      invalidationLevel: String(parsed.invalidationLevel || 'Structure break against signal bias').slice(0, 160),
      reasons: Array.isArray(parsed.reasons) ? parsed.reasons.slice(0, 6).map(String) : [],
      conflicts: Array.isArray(parsed.conflicts) ? parsed.conflicts.slice(0, 5).map(String) : [],
      dataStatus: 'SUFFICIENT',
      dataSource: primaryData.source,
      tradingStyle,
      targetRiskReward,
      appliedStrategies: activeStrategies,
      analyzedAt: new Date().toISOString(),
      disclaimer,
    };

    res.json(responsePayload);
  } catch (err) {
    console.error('AI analysis error:', err);
    const message = err instanceof Error ? err.message : 'AI analysis failed';
    res.status(500).json({ error: message });
  }
});

// Mount under both /api (local dev / Cloud Run / direct) and Netlify's rewritten function path
apiApp.use('/api', apiRouter);
apiApp.use('/.netlify/functions/api', apiRouter);
