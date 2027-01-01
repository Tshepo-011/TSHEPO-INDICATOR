import express, { type NextFunction, type Request, type Response } from 'express';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI } from '@google/genai';
import {
  INSTRUMENTS,
  INSTRUMENT_MAP,
  TRADINGVIEW_SYMBOL_MAP,
  TIMEFRAMES,
  getHigherTimeframe,
  type Candle,
  type ChartResponse,
  type MarketInstrument,
  type QuoteData,
  type Timeframe,
  type TradeAnalysisResult,
} from '../src/shared/markets.ts';
import { ALL_STRATEGIES, TRADING_STYLES, type TradingStyle } from '../src/shared/themes.ts';
import {
  calibrateLevelsForStyle,
  computeStyleRiskBand,
  TRADING_STYLE_PROFILES,
} from '../src/shared/styleRisk.ts';
import { analyzeTechnicals } from '../src/shared/indicators.ts';
import {
  getOrCreateVapidKeys,
  hashSubscriptionId,
  listAlertsForSubscription,
  removeEventAlert,
  scheduleEventAlert,
  sendTestPushNotification,
  validatePushSubscription,
} from './pushAlerts.ts';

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

const DEFAULT_BRIDGE_URL = 'https://tshepo-trading-bridge.tshepoclipping730.workers.dev';
const ALLOWED_BRIDGE_HOSTS = new Set([
  'tshepo-trading-bridge.tshepoclipping730.workers.dev',
]);

function resolveBridgeUrl(): string {
  const candidate = (process.env.CLOUDFLARE_BRIDGE_URL?.trim() || DEFAULT_BRIDGE_URL).replace(/\/+$/, '');
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'https:') return DEFAULT_BRIDGE_URL;
    if (
      ALLOWED_BRIDGE_HOSTS.has(parsed.hostname) ||
      parsed.hostname.endsWith('.workers.dev')
    ) {
      return parsed.origin;
    }
    return DEFAULT_BRIDGE_URL;
  } catch {
    return DEFAULT_BRIDGE_URL;
  }
}

const CLOUDFLARE_BRIDGE_URL = resolveBridgeUrl();
const FIXED_LOT_SIZE = 0.01;
const MIN_TRADES = 1;
const MAX_TRADES = 10;
const MAX_TOTAL_VOLUME = 0.1;

function getSignalMaxAgeMs(): number {
  const raw = Number(process.env.SIGNAL_MAX_AGE_SEC);
  const seconds = Number.isFinite(raw) && raw >= 30 && raw <= 3600 ? Math.floor(raw) : 300;
  return seconds * 1000;
}

function getBridgeSharedSecret(): string {
  return process.env.BRIDGE_SHARED_SECRET?.trim() || '';
}

function isUserAuthorizedForExecution(uid: string, email?: string): boolean {
  const allowedUids = (process.env.AUTHORIZED_TRADER_UIDS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const allowedEmails = (process.env.AUTHORIZED_TRADER_EMAILS || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

  if (allowedUids.length === 0 && allowedEmails.length === 0) {
    return true;
  }
  if (allowedUids.includes(uid)) return true;
  if (email && allowedEmails.includes(email.toLowerCase())) return true;
  return false;
}

type ExecutionStatusLabel =
  | 'Waiting for execution'
  | 'Sending command'
  | 'Command queued'
  | 'MT5 connected'
  | 'MT5 received command'
  | 'Executing demo orders'
  | 'Partially executed'
  | 'Successfully executed'
  | 'Rejected'
  | 'Expired'
  | 'MT5 offline';

interface ExecutionRecord {
  requestId: string;
  ownerId: string;
  symbol: string;
  direction: 'BUY' | 'SELL';
  timeframe: Timeframe;
  entryPrice: number;
  stopLoss: number;
  takeProfit: number;
  tp2: number;
  tradesCount: number;
  lotSize: number;
  totalVolume: number;
  accountMode: 'DEMO';
  status: ExecutionStatusLabel;
  message: string;
  executedCount: number;
  mt5AccountMode: string | null;
  createdAt: string;
  updatedAt: string;
  expiresAt: number;
}

const executionStore = new Map<string, ExecutionRecord>();
const seenSignalSignatures = new Map<string, number>();
const EXECUTION_TTL_MS = 24 * 60 * 60 * 1000;

function cleanupExecutionCaches() {
  const now = Date.now();
  for (const [id, rec] of executionStore.entries()) {
    if (rec.expiresAt < now) executionStore.delete(id);
  }
  for (const [sig, exp] of seenSignalSignatures.entries()) {
    if (exp < now) seenSignalSignatures.delete(sig);
  }
}

function normalizeBridgeStatus(rawStatus: unknown): ExecutionStatusLabel {
  const s = String(rawStatus || '').trim().toLowerCase();
  if (s === 'queued' || s === 'command queued' || s === 'pending') return 'Command queued';
  if (s === 'mt5 connected' || s === 'connected') return 'MT5 connected';
  if (s === 'received' || s === 'mt5 received command') return 'MT5 received command';
  if (s === 'executing' || s === 'executing demo orders') return 'Executing demo orders';
  if (s === 'partial' || s === 'partially executed' || s === 'partially_executed') return 'Partially executed';
  if (s === 'executed' || s === 'success' || s === 'completed' || s === 'successfully executed') {
    return 'Successfully executed';
  }
  if (s === 'expired') return 'Expired';
  if (s === 'offline' || s === 'mt5 offline' || s === 'mt5_offline') return 'MT5 offline';
  return 'Rejected';
}

interface BridgeHealthSummary {
  reachable: boolean;
  bridgeUrl: string;
  service: string;
  status: string;
  database: string;
  trading: string;
  mt5Connected: boolean | null;
  mt5AccountMode: string | null;
  demoOnly: true;
  bridgeSecretConfigured: boolean;
  checkedAt: string;
  error?: string;
}

async function fetchBridgeHealth(): Promise<BridgeHealthSummary> {
  const checkedAt = new Date().toISOString();
  const bridgeSecretConfigured = Boolean(getBridgeSharedSecret());
  try {
    const res = await fetch(`${CLOUDFLARE_BRIDGE_URL}/health`, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) {
      return {
        reachable: false,
        bridgeUrl: CLOUDFLARE_BRIDGE_URL,
        service: 'Tshepo Trading Bridge',
        status: 'offline',
        database: 'unknown',
        trading: 'disabled',
        mt5Connected: null,
        mt5AccountMode: null,
        demoOnly: true,
        bridgeSecretConfigured,
        checkedAt,
        error: `Bridge returned HTTP ${res.status}`,
      };
    }
    const json = (await res.json()) as Record<string, unknown>;
    const mt5Connected =
      typeof json.mt5Connected === 'boolean'
        ? json.mt5Connected
        : typeof json.mt5_connected === 'boolean'
          ? json.mt5_connected
          : null;
    const rawMode = json.mt5AccountMode ?? json.accountMode ?? json.mt5_account_mode;
    const mt5AccountMode = typeof rawMode === 'string' && rawMode.trim() ? rawMode.trim().toUpperCase() : null;

    return {
      reachable: true,
      bridgeUrl: CLOUDFLARE_BRIDGE_URL,
      service: String(json.service || 'Tshepo Trading Bridge'),
      status: String(json.status || 'online'),
      database: String(json.database || 'unknown'),
      trading: String(json.trading || 'disabled').toLowerCase(),
      mt5Connected,
      mt5AccountMode,
      demoOnly: true,
      bridgeSecretConfigured,
      checkedAt,
    };
  } catch (err) {
    return {
      reachable: false,
      bridgeUrl: CLOUDFLARE_BRIDGE_URL,
      service: 'Tshepo Trading Bridge',
      status: 'offline',
      database: 'unknown',
      trading: 'disabled',
      mt5Connected: null,
      mt5AccountMode: null,
      demoOnly: true,
      bridgeSecretConfigured,
      checkedAt,
      error: err instanceof Error ? err.message : 'Bridge unreachable',
    };
  }
}

function generateRequestId(): string {
  return `req_${Date.now()}_${crypto.randomBytes(6).toString('hex')}`;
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

const QUOTES_TTL_MS = 900;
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
    mt5BridgeConfigured: Boolean(CLOUDFLARE_BRIDGE_URL),
    bridgeSecretConfigured: Boolean(getBridgeSharedSecret()),
    demoOnly: true,
    encryptionActive: true,
    serverTime: new Date().toISOString(),
  });
});

// ---- Cloudflare Trading Bridge Status (Read-only, DEMO only) ----
apiRouter.get('/bridge/status', async (_req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  const status = await fetchBridgeHealth();
  res.status(status.reachable ? 200 : 503).json(status);
});

// ---- Authenticated DEMO-only Execution Submission ----
apiRouter.post('/execution/submit', requireFirebaseAuth, async (req: AuthedRequest, res: Response) => {
  cleanupExecutionCaches();
  const uid = req.userId!;
  const email = req.userEmail;

  if (!isUserAuthorizedForExecution(uid, email)) {
    res.status(403).json({
      status: 'Rejected' as ExecutionStatusLabel,
      error: 'Your account is not authorized to submit demo execution commands.',
    });
    return;
  }

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  // Extract and validate request ID
  const rawReqId = typeof req.body?.requestId === 'string' ? req.body.requestId.trim() : '';
  const requestId = /^[a-zA-Z0-9_-]{8,80}$/.test(rawReqId) ? rawReqId : generateRequestId();

  if (executionStore.has(requestId)) {
    res.status(409).json({
      requestId,
      status: 'Rejected' as ExecutionStatusLabel,
      error: 'Duplicate execution request blocked. Generate a new request to proceed.',
    });
    return;
  }

  // Strict DEMO-only and confirmation enforcement
  const accountMode = String(req.body?.accountMode || '').toUpperCase().trim();
  if (accountMode !== 'DEMO') {
    res.status(400).json({
      requestId,
      status: 'Rejected' as ExecutionStatusLabel,
      error: 'DEMO ONLY: Live account execution is strictly disabled.',
    });
    return;
  }
  if (req.body?.confirmed !== true) {
    res.status(400).json({
      requestId,
      status: 'Rejected' as ExecutionStatusLabel,
      error: 'Explicit user confirmation is required before sending an execution command.',
    });
    return;
  }

  // Validate symbol, direction, timeframe
  const symbol = String(req.body?.symbol || '').toUpperCase().trim();
  if (!INSTRUMENT_MAP[symbol]) {
    res.status(400).json({
      requestId,
      status: 'Rejected' as ExecutionStatusLabel,
      error: `Unsupported or invalid trading symbol: ${symbol || 'missing'}.`,
    });
    return;
  }
  const direction = String(req.body?.direction || '').toUpperCase().trim();
  if (direction !== 'BUY' && direction !== 'SELL') {
    res.status(400).json({
      requestId,
      status: 'Rejected' as ExecutionStatusLabel,
      error: 'Only valid BUY or SELL scanner signals may be executed.',
    });
    return;
  }
  const timeframe = String(req.body?.timeframe || '').toUpperCase().trim() as Timeframe;
  if (!TIMEFRAMES.includes(timeframe)) {
    res.status(400).json({
      requestId,
      status: 'Rejected' as ExecutionStatusLabel,
      error: `Unsupported signal timeframe: ${timeframe || 'missing'}.`,
    });
    return;
  }

  // Validate trade quantity (1..10) and fixed lot size (0.01)
  const tradesRaw = Number(req.body?.tradesCount);
  if (!Number.isInteger(tradesRaw) || tradesRaw < MIN_TRADES || tradesRaw > MAX_TRADES) {
    res.status(400).json({
      requestId,
      status: 'Rejected' as ExecutionStatusLabel,
      error: `Number of trades must be an integer between ${MIN_TRADES} and ${MAX_TRADES}.`,
    });
    return;
  }
  const lotRaw = Number(req.body?.lotSize);
  if (!Number.isFinite(lotRaw) || Math.abs(lotRaw - FIXED_LOT_SIZE) > 1e-6) {
    res.status(400).json({
      requestId,
      status: 'Rejected' as ExecutionStatusLabel,
      error: `Lot size per trade is strictly fixed at ${FIXED_LOT_SIZE.toFixed(2)} lots.`,
    });
    return;
  }
  const totalVolume = Number((tradesRaw * FIXED_LOT_SIZE).toFixed(2));
  if (totalVolume > MAX_TOTAL_VOLUME + 1e-6) {
    res.status(400).json({
      requestId,
      status: 'Rejected' as ExecutionStatusLabel,
      error: `Maximum total requested volume is ${MAX_TOTAL_VOLUME.toFixed(2)} lots.`,
    });
    return;
  }

  // Validate prices & directional geometry
  const entryPrice = Number(req.body?.entryPrice);
  const stopLoss = Number(req.body?.stopLoss);
  const takeProfit = Number(req.body?.takeProfit ?? req.body?.tp1);
  const tp2Raw = Number(req.body?.tp2 ?? 0);
  const tp2 = Number.isFinite(tp2Raw) && tp2Raw > 0 ? tp2Raw : 0;

  if (!isFiniteNum(entryPrice) || !isFiniteNum(stopLoss) || !isFiniteNum(takeProfit) || entryPrice <= 0 || stopLoss <= 0 || takeProfit <= 0) {
    res.status(400).json({
      requestId,
      status: 'Rejected' as ExecutionStatusLabel,
      error: 'Entry, Stop Loss, and Take Profit must all be valid positive prices.',
    });
    return;
  }
  if (direction === 'BUY' && !(stopLoss < entryPrice && takeProfit > entryPrice)) {
    res.status(400).json({
      requestId,
      status: 'Rejected' as ExecutionStatusLabel,
      error: 'Invalid BUY levels: Stop Loss must be below Entry and Take Profit must be above Entry.',
    });
    return;
  }
  if (direction === 'SELL' && !(stopLoss > entryPrice && takeProfit < entryPrice)) {
    res.status(400).json({
      requestId,
      status: 'Rejected' as ExecutionStatusLabel,
      error: 'Invalid SELL levels: Stop Loss must be above Entry and Take Profit must be below Entry.',
    });
    return;
  }

  // Validate signal freshness (reject expired signals)
  const analyzedAtRaw = String(req.body?.analyzedAt || '').trim();
  const analyzedAtMs = analyzedAtRaw ? Date.parse(analyzedAtRaw) : NaN;
  const maxAgeMs = getSignalMaxAgeMs();
  if (!Number.isFinite(analyzedAtMs)) {
    res.status(400).json({
      requestId,
      status: 'Rejected' as ExecutionStatusLabel,
      error: 'Signal timestamp is missing or invalid.',
    });
    return;
  }
  if (nowMs - analyzedAtMs > maxAgeMs) {
    res.status(409).json({
      requestId,
      status: 'Expired' as ExecutionStatusLabel,
      error: `Signal has expired (older than ${Math.round(maxAgeMs / 60000)} minutes). Run a fresh scan before executing.`,
      updatedAt: nowIso,
    });
    return;
  }
  if (analyzedAtMs - nowMs > 60_000) {
    res.status(400).json({
      requestId,
      status: 'Rejected' as ExecutionStatusLabel,
      error: 'Signal timestamp is invalid.',
    });
    return;
  }

  // Prevent duplicate execution of the exact same scanner signal
  const signalSignature = `${uid}:${symbol}:${direction}:${timeframe}:${analyzedAtRaw}`;
  if (seenSignalSignatures.has(signalSignature)) {
    res.status(409).json({
      requestId,
      status: 'Rejected' as ExecutionStatusLabel,
      error: 'This scanner signal was already submitted. Run a new scan before executing again.',
    });
    return;
  }

  // Check real Cloudflare Worker health before sending
  const health = await fetchBridgeHealth();
  if (!health.reachable) {
    const rec: ExecutionRecord = {
      requestId,
      ownerId: uid,
      symbol,
      direction,
      timeframe,
      entryPrice,
      stopLoss,
      takeProfit,
      tp2,
      tradesCount: tradesRaw,
      lotSize: FIXED_LOT_SIZE,
      totalVolume,
      accountMode: 'DEMO',
      status: 'MT5 offline',
      message: 'Cloudflare Trading Bridge is unreachable right now. No command was sent.',
      executedCount: 0,
      mt5AccountMode: null,
      createdAt: nowIso,
      updatedAt: nowIso,
      expiresAt: nowMs + EXECUTION_TTL_MS,
    };
    executionStore.set(requestId, rec);
    res.status(503).json(rec);
    return;
  }

  if (health.mt5AccountMode && health.mt5AccountMode !== 'DEMO') {
    const rec: ExecutionRecord = {
      requestId,
      ownerId: uid,
      symbol,
      direction,
      timeframe,
      entryPrice,
      stopLoss,
      takeProfit,
      tp2,
      tradesCount: tradesRaw,
      lotSize: FIXED_LOT_SIZE,
      totalVolume,
      accountMode: 'DEMO',
      status: 'Rejected',
      message: `Connected MT5 account is not verified as DEMO (${health.mt5AccountMode}). Command rejected.`,
      executedCount: 0,
      mt5AccountMode: health.mt5AccountMode,
      createdAt: nowIso,
      updatedAt: nowIso,
      expiresAt: nowMs + EXECUTION_TTL_MS,
    };
    executionStore.set(requestId, rec);
    res.status(403).json(rec);
    return;
  }

  if (health.trading === 'disabled') {
    const rec: ExecutionRecord = {
      requestId,
      ownerId: uid,
      symbol,
      direction,
      timeframe,
      entryPrice,
      stopLoss,
      takeProfit,
      tp2,
      tradesCount: tradesRaw,
      lotSize: FIXED_LOT_SIZE,
      totalVolume,
      accountMode: 'DEMO',
      status: 'Rejected',
      message: 'Cloudflare Worker currently reports trading: "disabled". Enable demo execution endpoints on the Worker and connect your Headway MT5 Demo PC agent before sending live demo commands.',
      executedCount: 0,
      mt5AccountMode: health.mt5AccountMode,
      createdAt: nowIso,
      updatedAt: nowIso,
      expiresAt: nowMs + EXECUTION_TTL_MS,
    };
    executionStore.set(requestId, rec);
    res.status(409).json(rec);
    return;
  }

  if (health.mt5Connected === false) {
    const rec: ExecutionRecord = {
      requestId,
      ownerId: uid,
      symbol,
      direction,
      timeframe,
      entryPrice,
      stopLoss,
      takeProfit,
      tp2,
      tradesCount: tradesRaw,
      lotSize: FIXED_LOT_SIZE,
      totalVolume,
      accountMode: 'DEMO',
      status: 'MT5 offline',
      message: 'Headway MT5 demo terminal on your Windows PC is offline. Command rejected.',
      executedCount: 0,
      mt5AccountMode: health.mt5AccountMode,
      createdAt: nowIso,
      updatedAt: nowIso,
      expiresAt: nowMs + EXECUTION_TTL_MS,
    };
    executionStore.set(requestId, rec);
    res.status(503).json(rec);
    return;
  }

  const sharedSecret = getBridgeSharedSecret();
  if (!sharedSecret) {
    res.status(503).json({
      requestId,
      status: 'Rejected' as ExecutionStatusLabel,
      error: 'BRIDGE_SHARED_SECRET is not configured on the backend server. Add BRIDGE_SHARED_SECRET to your hosting environment variables.',
    });
    return;
  }

  // Forward strictly validated DEMO command to Cloudflare Worker
  try {
    const workerPayload = {
      requestId,
      userId: uid,
      userEmail: email || null,
      accountMode: 'DEMO',
      symbol,
      direction,
      timeframe,
      entryPrice,
      stopLoss,
      takeProfit,
      tp2: tp2 > 0 ? tp2 : undefined,
      tradesCount: tradesRaw,
      lotSize: FIXED_LOT_SIZE,
      totalVolume,
      analyzedAt: analyzedAtRaw,
      submittedAt: nowIso,
    };

    const workerRes = await fetch(`${CLOUDFLARE_BRIDGE_URL}/api/execute`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'X-Bridge-Secret': sharedSecret,
        'X-Request-Id': requestId,
        'X-User-Uid': uid,
      },
      body: JSON.stringify(workerPayload),
      signal: AbortSignal.timeout(7000),
    });

    const contentType = workerRes.headers.get('content-type') || '';
    const workerJson = contentType.includes('application/json')
      ? ((await workerRes.json()) as Record<string, unknown>)
      : {};

    if (!workerRes.ok) {
      const errStatus = workerRes.status === 503 ? 'MT5 offline' : 'Rejected';
      const errMsg =
        typeof workerJson.error === 'string'
          ? workerJson.error
          : typeof workerJson.message === 'string'
            ? workerJson.message
            : `Cloudflare Worker rejected command (HTTP ${workerRes.status}).`;
      const rec: ExecutionRecord = {
        requestId,
        ownerId: uid,
        symbol,
        direction,
        timeframe,
        entryPrice,
        stopLoss,
        takeProfit,
        tp2,
        tradesCount: tradesRaw,
        lotSize: FIXED_LOT_SIZE,
        totalVolume,
        accountMode: 'DEMO',
        status: errStatus,
        message: errMsg,
        executedCount: Number(workerJson.executedCount || 0),
        mt5AccountMode:
          typeof workerJson.mt5AccountMode === 'string' ? workerJson.mt5AccountMode.toUpperCase() : health.mt5AccountMode,
        createdAt: nowIso,
        updatedAt: new Date().toISOString(),
        expiresAt: nowMs + EXECUTION_TTL_MS,
      };
      executionStore.set(requestId, rec);
      res.status(workerRes.status >= 400 && workerRes.status < 600 ? workerRes.status : 502).json(rec);
      return;
    }

    const mappedStatus = normalizeBridgeStatus(workerJson.status);
    const rec: ExecutionRecord = {
      requestId: typeof workerJson.requestId === 'string' ? workerJson.requestId : requestId,
      ownerId: uid,
      symbol,
      direction,
      timeframe,
      entryPrice,
      stopLoss,
      takeProfit,
      tp2,
      tradesCount: tradesRaw,
      lotSize: FIXED_LOT_SIZE,
      totalVolume,
      accountMode: 'DEMO',
      status: mappedStatus,
      message:
        typeof workerJson.message === 'string'
          ? workerJson.message
          : `Cloudflare bridge responded with status: ${mappedStatus}.`,
      executedCount: Number(workerJson.executedCount || 0),
      mt5AccountMode:
        typeof workerJson.mt5AccountMode === 'string' ? workerJson.mt5AccountMode.toUpperCase() : health.mt5AccountMode,
      createdAt: nowIso,
      updatedAt: typeof workerJson.updatedAt === 'string' ? workerJson.updatedAt : new Date().toISOString(),
      expiresAt: nowMs + EXECUTION_TTL_MS,
    };

    seenSignalSignatures.set(signalSignature, nowMs + maxAgeMs);
    executionStore.set(rec.requestId, rec);
    res.status(202).json(rec);
  } catch (err) {
    res.status(502).json({
      requestId,
      status: 'MT5 offline' as ExecutionStatusLabel,
      error: err instanceof Error ? err.message : 'Failed to communicate with Cloudflare Trading Bridge.',
    });
  }
});

// ---- Authenticated Execution Status Polling ----
apiRouter.get('/execution/status/:requestId', requireFirebaseAuth, async (req: AuthedRequest, res: Response) => {
  cleanupExecutionCaches();
  const uid = req.userId!;
  const requestId = String(req.params.requestId || '').trim();
  if (!/^[a-zA-Z0-9_-]{8,80}$/.test(requestId)) {
    res.status(400).json({ error: 'Invalid execution request ID.' });
    return;
  }

  const localRecord = executionStore.get(requestId);
  if (localRecord && localRecord.ownerId !== uid) {
    res.status(403).json({ error: 'You are not authorized to view this execution request.' });
    return;
  }

  const sharedSecret = getBridgeSharedSecret();
  if (sharedSecret) {
    try {
      const workerRes = await fetch(
        `${CLOUDFLARE_BRIDGE_URL}/api/status/${encodeURIComponent(requestId)}`,
        {
          headers: {
            Accept: 'application/json',
            'X-Bridge-Secret': sharedSecret,
            'X-User-Uid': uid,
          },
          signal: AbortSignal.timeout(5000),
        }
      );
      if (workerRes.ok) {
        const json = (await workerRes.json()) as Record<string, unknown>;
        const mappedStatus = normalizeBridgeStatus(json.status);
        const updatedAt = typeof json.updatedAt === 'string' ? json.updatedAt : new Date().toISOString();
        const message =
          typeof json.message === 'string'
            ? json.message
            : `Bridge status: ${mappedStatus}.`;
        const executedCount = Number(json.executedCount || 0);

        if (localRecord) {
          localRecord.status = mappedStatus;
          localRecord.message = message;
          localRecord.executedCount = executedCount;
          localRecord.updatedAt = updatedAt;
          res.json(localRecord);
          return;
        }
        res.json({
          requestId,
          status: mappedStatus,
          message,
          executedCount,
          updatedAt,
        });
        return;
      }
    } catch {
      // Fall back to last confirmed backend record below
    }
  }

  if (localRecord) {
    res.json(localRecord);
    return;
  }

  res.status(404).json({ error: 'Execution request not found.' });
});

// ---- Legacy /mt5/connection Endpoints (DEMO-only safety: broker passwords disabled) ----
apiRouter.get('/mt5/connection', requireFirebaseAuth, async (_req: AuthedRequest, res: Response) => {
  const health = await fetchBridgeHealth();
  res.json({
    configured: health.reachable,
    connected: Boolean(health.mt5Connected),
    status: !health.reachable
      ? 'MT5 OFFLINE'
      : health.trading === 'disabled'
        ? 'TRADING DISABLED'
        : health.mt5Connected
          ? 'MT5 CONNECTED'
          : 'BRIDGE ONLINE',
    broker: 'HEADWAY',
    server: 'DEMO ONLY (via Cloudflare Bridge)',
    loginMasked: '',
    accountType: 'DEMO',
    riskPercent: 0,
    autoTrade: false,
    bridgeConfigured: true,
    updatedAt: health.checkedAt,
  });
});

apiRouter.post('/mt5/connection', requireFirebaseAuth, (_req: AuthedRequest, res: Response) => {
  res.status(410).json({
    error: 'DEMO ONLY: Broker login credentials and MT5 passwords are not accepted or stored on the website.',
  });
});

apiRouter.patch('/mt5/connection', requireFirebaseAuth, (_req: AuthedRequest, res: Response) => {
  res.status(410).json({
    error: 'DEMO ONLY: Auto-trade and live broker settings are disabled.',
  });
});

apiRouter.delete('/mt5/connection', requireFirebaseAuth, (_req: AuthedRequest, res: Response) => {
  res.json({ ok: true, message: 'No broker credentials are stored.' });
});

// ---- TradingView Exact-Match Live Quote Feed ----
interface TradingViewQuoteRow {
  price: number;
  bid: number | null;
  ask: number | null;
  high24h: number | null;
  low24h: number | null;
  previousClose: number | null;
  change: number | null;
  changePercent: number | null;
  volume: number | null;
  updateMode: string;
}

async function fetchTradingViewQuotes(
  instruments: MarketInstrument[]
): Promise<Map<string, TradingViewQuoteRow>> {
  const resultMap = new Map<string, TradingViewQuoteRow>();
  const tickerToSymbol = new Map<string, string>();
  const tickers: string[] = [];

  for (const inst of instruments) {
    const tvTicker = TRADINGVIEW_SYMBOL_MAP[inst.symbol];
    if (tvTicker) {
      tickerToSymbol.set(tvTicker, inst.symbol);
      tickers.push(tvTicker);
    }
  }
  if (tickers.length === 0) return resultMap;

  const res = await fetch('https://scanner.tradingview.com/global/scan', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'https://www.tradingview.com',
      Referer: 'https://www.tradingview.com/',
      'User-Agent': 'Mozilla/5.0 (compatible; TshepoIndicator/1.0)',
    },
    body: JSON.stringify({
      symbols: { tickers, query: { types: [] } },
      columns: ['name', 'close', 'bid', 'ask', 'high', 'low', 'open', 'change', 'change_abs', 'volume', 'update_mode'],
    }),
    signal: AbortSignal.timeout(2500),
  });

  if (!res.ok) {
    throw new Error(`TradingView scanner HTTP ${res.status}`);
  }

  const json = (await res.json()) as {
    data?: Array<{ s?: string; d?: Array<string | number | null> }>;
  };

  for (const row of json?.data ?? []) {
    const symbol = row.s ? tickerToSymbol.get(row.s) : undefined;
    const cols = row.d;
    if (!symbol || !Array.isArray(cols)) continue;

    const closeVal = typeof cols[1] === 'number' && Number.isFinite(cols[1]) ? cols[1] : null;
    const bidVal = typeof cols[2] === 'number' && Number.isFinite(cols[2]) ? cols[2] : null;
    const askVal = typeof cols[3] === 'number' && Number.isFinite(cols[3]) ? cols[3] : null;
    const highVal = typeof cols[4] === 'number' && Number.isFinite(cols[4]) ? cols[4] : null;
    const lowVal = typeof cols[5] === 'number' && Number.isFinite(cols[5]) ? cols[5] : null;
    const changePctVal = typeof cols[7] === 'number' && Number.isFinite(cols[7]) ? cols[7] : null;
    const changeAbsVal = typeof cols[8] === 'number' && Number.isFinite(cols[8]) ? cols[8] : null;
    const volVal = typeof cols[9] === 'number' && Number.isFinite(cols[9]) ? cols[9] : null;
    const updateMode = typeof cols[10] === 'string' ? cols[10] : 'streaming';

    const price = closeVal ?? bidVal ?? askVal;
    if (price === null || price <= 0) continue;

    const previousClose = changeAbsVal !== null ? price - changeAbsVal : null;
    resultMap.set(symbol, {
      price,
      bid: bidVal,
      ask: askVal,
      high24h: highVal,
      low24h: lowVal,
      previousClose,
      change: changeAbsVal,
      changePercent: changePctVal,
      volume: volVal,
      updateMode,
    });
  }

  return resultMap;
}

apiRouter.get('/quotes', async (_req: Request, res: Response) => {
  try {
    res.setHeader('Cache-Control', 'no-store');
    if (quotesCache.entry && quotesCache.entry.expiresAt > Date.now()) {
      res.json({
        quotes: quotesCache.entry.data,
        provider: 'TradingView Live / Coinbase Exchange',
        connectionStatus: quotesCache.entry.data.some((q) => q.status === 'LIVE' || q.status === 'DELAYED')
          ? 'CONNECTED'
          : 'DISCONNECTED',
        updatedAt: new Date().toISOString(),
        cached: true,
      });
      return;
    }

    const nowIso = new Date().toISOString();
    const cryptoInsts = INSTRUMENTS.filter((i) => Boolean(i.coinbaseProduct));

    const [tvResult, ...cbResults] = await Promise.allSettled([
      fetchTradingViewQuotes(INSTRUMENTS),
      ...cryptoInsts.map((inst) => fetchCoinbaseTicker(inst.coinbaseProduct!)),
    ]);

    const tvMap = tvResult.status === 'fulfilled' ? tvResult.value : new Map<string, TradingViewQuoteRow>();
    const cbMap = new Map<string, Awaited<ReturnType<typeof fetchCoinbaseTicker>>>();
    cryptoInsts.forEach((inst, idx) => {
      const r = cbResults[idx];
      if (r && r.status === 'fulfilled' && r.value.price !== null) {
        cbMap.set(inst.symbol, r.value);
      }
    });

    const prevMap = new Map<string, QuoteData>(
      (quotesCache.entry?.data ?? []).map((q) => [q.symbol, q])
    );

    const results: QuoteData[] = await Promise.all(
      INSTRUMENTS.map(async (inst) => {
        const tvRow = tvMap.get(inst.symbol);
        const cbRow = cbMap.get(inst.symbol);
        const tvTicker = TRADINGVIEW_SYMBOL_MAP[inst.symbol];

        if (cbRow && cbRow.price !== null) {
          const prevClose = tvRow?.previousClose ?? prevMap.get(inst.symbol)?.previousClose ?? null;
          const change = prevClose !== null && prevClose > 0 ? cbRow.price - prevClose : tvRow?.change ?? null;
          const changePercent =
            prevClose !== null && prevClose > 0
              ? ((cbRow.price - prevClose) / prevClose) * 100
              : tvRow?.changePercent ?? null;
          const q: QuoteData = {
            symbol: inst.symbol,
            name: inst.name,
            category: inst.category,
            decimals: inst.decimals,
            price: cbRow.price,
            bid: cbRow.bid,
            ask: cbRow.ask,
            previousClose: prevClose,
            change,
            changePercent,
            high24h: tvRow?.high24h ?? prevMap.get(inst.symbol)?.high24h ?? null,
            low24h: tvRow?.low24h ?? prevMap.get(inst.symbol)?.low24h ?? null,
            volume: cbRow.volume ?? tvRow?.volume ?? null,
            source: `Coinbase (${tvTicker || inst.symbol})`,
            status: 'LIVE',
            updatedAt: nowIso,
          };
          singleQuoteCache.set(inst.symbol, { data: q, expiresAt: Date.now() + SINGLE_QUOTE_TTL_MS });
          return q;
        }

        if (tvRow) {
          const q: QuoteData = {
            symbol: inst.symbol,
            name: inst.name,
            category: inst.category,
            decimals: inst.decimals,
            price: tvRow.price,
            bid: tvRow.bid,
            ask: tvRow.ask,
            previousClose: tvRow.previousClose,
            change: tvRow.change,
            changePercent: tvRow.changePercent,
            high24h: tvRow.high24h,
            low24h: tvRow.low24h,
            volume: tvRow.volume,
            source: `TradingView (${tvTicker || inst.symbol})`,
            status: tvRow.updateMode === 'delayed_streaming_900' ? 'DELAYED' : 'LIVE',
            updatedAt: nowIso,
          };
          singleQuoteCache.set(inst.symbol, { data: q, expiresAt: Date.now() + SINGLE_QUOTE_TTL_MS });
          return q;
        }

        const cachedPrev = prevMap.get(inst.symbol);
        if (cachedPrev && cachedPrev.price !== null) {
          return cachedPrev;
        }
        return await getQuoteForInstrument(inst);
      })
    );

    quotesCache.entry = { data: results, expiresAt: Date.now() + QUOTES_TTL_MS };

    const anyLive = results.some((q) => q.status === 'LIVE' || q.status === 'DELAYED');
    res.json({
      quotes: results,
      provider: 'TradingView Live / Coinbase Exchange',
      connectionStatus: anyLive ? 'CONNECTED' : 'DISCONNECTED',
      updatedAt: nowIso,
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

// Fast single-symbol live quote endpoint (900ms cache) synced directly to TradingView ticker
const singleQuoteCache = new Map<string, CacheEntry<QuoteData>>();
const SINGLE_QUOTE_TTL_MS = 900;

async function getFreshSingleQuote(instrument: MarketInstrument): Promise<QuoteData> {
  const cached = singleQuoteCache.get(instrument.symbol);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.data;
  }

  const nowIso = new Date().toISOString();
  const tvTicker = TRADINGVIEW_SYMBOL_MAP[instrument.symbol];
  const prevQuote =
    cached?.data ?? quotesCache.entry?.data.find((q) => q.symbol === instrument.symbol) ?? null;

  try {
    let price: number | null = null;
    let bid: number | null = prevQuote?.bid ?? null;
    let ask: number | null = prevQuote?.ask ?? null;
    let previousClose: number | null = prevQuote?.previousClose ?? null;
    let high24h: number | null = prevQuote?.high24h ?? null;
    let low24h: number | null = prevQuote?.low24h ?? null;
    let volume: number | null = prevQuote?.volume ?? null;
    let change: number | null = prevQuote?.change ?? null;
    let changePercent: number | null = prevQuote?.changePercent ?? null;
    let source = prevQuote?.source || `TradingView (${tvTicker || instrument.symbol})`;
    let status: QuoteData['status'] = 'LIVE';

    // 1. Crypto: Coinbase Exchange direct ticker matches COINBASE:BTCUSD / COINBASE:ETHUSD to the penny
    if (instrument.coinbaseProduct) {
      const cb = await fetchCoinbaseTicker(instrument.coinbaseProduct);
      if (cb.price !== null) {
        price = cb.price;
        bid = cb.bid;
        ask = cb.ask;
        if (cb.volume !== null) volume = cb.volume;
        source = `Coinbase (${tvTicker || instrument.symbol})`;
        status = 'LIVE';
        if (previousClose !== null && previousClose > 0) {
          change = price - previousClose;
          changePercent = ((price - previousClose) / previousClose) * 100;
        }
      }
    }

    // 2. Exact TradingView Scanner price for FX, Metals (OANDA:XAUUSD / XAGUSD), Indices (PEPPERSTONE:NAS100 / OANDA:US30USD)
    if (price === null && tvTicker) {
      try {
        const tvMap = await fetchTradingViewQuotes([instrument]);
        const tvRow = tvMap.get(instrument.symbol);
        if (tvRow) {
          price = tvRow.price;
          bid = tvRow.bid;
          ask = tvRow.ask;
          previousClose = tvRow.previousClose ?? previousClose;
          high24h = tvRow.high24h ?? high24h;
          low24h = tvRow.low24h ?? low24h;
          volume = tvRow.volume ?? volume;
          change = tvRow.change ?? change;
          changePercent = tvRow.changePercent ?? changePercent;
          source = `TradingView (${tvTicker})`;
          status = tvRow.updateMode === 'delayed_streaming_900' ? 'DELAYED' : 'LIVE';
        }
      } catch {
        // Fall back to Twelve Data / Yahoo below if TradingView scanner is momentarily unreachable
      }
    }

    // 3. Fallback: Twelve Data / Yahoo Finance
    if (price === null && TWELVE_DATA_API_KEY) {
      try {
        const res = await fetch(
          `https://api.twelvedata.com/price?symbol=${encodeURIComponent(
            instrument.twelveDataSymbol
          )}&apikey=${encodeURIComponent(TWELVE_DATA_API_KEY)}`,
          { signal: AbortSignal.timeout(2500) }
        );
        const data = (await res.json()) as { price?: string; status?: string };
        const parsed = Number(data?.price);
        if (res.ok && data?.status !== 'error' && Number.isFinite(parsed) && parsed > 0) {
          price = parsed;
          source = 'Twelve Data';
          status = 'LIVE';
        }
      } catch {
        // Fall through
      }
    }

    if (price === null) {
      return await getQuoteForInstrument(instrument);
    }

    const fresh: QuoteData = {
      symbol: instrument.symbol,
      name: instrument.name,
      category: instrument.category,
      decimals: instrument.decimals,
      price,
      bid,
      ask,
      previousClose,
      change:
        change !== null
          ? change
          : previousClose !== null && previousClose > 0
            ? price - previousClose
            : null,
      changePercent:
        changePercent !== null
          ? changePercent
          : previousClose !== null && previousClose > 0
            ? ((price - previousClose) / previousClose) * 100
            : null,
      high24h,
      low24h,
      volume,
      source,
      status,
      updatedAt: nowIso,
    };

    singleQuoteCache.set(instrument.symbol, {
      data: fresh,
      expiresAt: Date.now() + SINGLE_QUOTE_TTL_MS,
    });

    if (quotesCache.entry) {
      quotesCache.entry.data = quotesCache.entry.data.map((q) =>
        q.symbol === instrument.symbol ? fresh : q
      );
    }

    return fresh;
  } catch {
    if (prevQuote && prevQuote.price !== null) return prevQuote;
    return await getQuoteForInstrument(instrument);
  }
}

apiRouter.get('/quote', async (req: Request, res: Response) => {
  const symbol = String(req.query.symbol || '').toUpperCase().trim();
  const instrument = INSTRUMENT_MAP[symbol];
  if (!instrument) {
    res.status(400).json({ error: `Unsupported symbol: ${symbol}` });
    return;
  }
  res.setHeader('Cache-Control', 'no-store');
  const quote = await getFreshSingleQuote(instrument);
  res.json({ quote, syncedAt: new Date().toISOString() });
});

interface CalendarEventItem {
  id: string;
  title: string;
  country: string;
  date: string;
  impact: 'High' | 'Medium' | 'Low' | 'Holiday';
  forecast: string;
  previous: string;
}

const calendarCache: { entry: CacheEntry<CalendarEventItem[]> | null } = { entry: null };
const CALENDAR_TTL_MS = 5 * 60_000;

apiRouter.get('/calendar', async (_req: Request, res: Response) => {
  try {
    res.setHeader('Cache-Control', 'public, s-maxage=300, stale-while-revalidate=600');
    if (calendarCache.entry && calendarCache.entry.expiresAt > Date.now()) {
      res.json({
        events: calendarCache.entry.data,
        source: 'ForexFactory Weekly Feed',
        updatedAt: new Date().toISOString(),
        cached: true,
      });
      return;
    }

    const upstream = await fetch('https://nfs.faireconomy.media/ff_calendar_thisweek.json', {
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; TshepoIndicator/1.0)',
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(5000),
    });

    if (!upstream.ok) {
      throw new Error(`Calendar feed HTTP ${upstream.status}`);
    }

    const raw = await upstream.json();
    if (!Array.isArray(raw)) {
      throw new Error('Invalid economic calendar format');
    }

    const events: CalendarEventItem[] = raw
      .map((item: Record<string, unknown>, idx: number): CalendarEventItem | null => {
        const title = String(item.title || '').trim();
        const country = String(item.country || '').trim().toUpperCase().slice(0, 6);
        const date = String(item.date || '').trim();
        if (!title || !country || !date || Number.isNaN(Date.parse(date))) return null;
        const rawImpact = String(item.impact || 'Low').trim();
        const impact: CalendarEventItem['impact'] =
          rawImpact === 'High' || rawImpact === 'Medium' || rawImpact === 'Holiday'
            ? rawImpact
            : 'Low';
        return {
          id: `${country}_${date}_${idx}`,
          title: title.slice(0, 140),
          country,
          date,
          impact,
          forecast: String(item.forecast || '').trim().slice(0, 32),
          previous: String(item.previous || '').trim().slice(0, 32),
        };
      })
      .filter((e: CalendarEventItem | null): e is CalendarEventItem => e !== null)
      .sort((a, b) => Date.parse(a.date) - Date.parse(b.date));

    calendarCache.entry = { data: events, expiresAt: Date.now() + CALENDAR_TTL_MS };

    res.json({
      events,
      source: 'ForexFactory Weekly Feed',
      updatedAt: new Date().toISOString(),
      cached: false,
    });
  } catch (err) {
    res.status(502).json({
      events: [],
      source: 'Disconnected',
      error: err instanceof Error ? err.message : 'Unable to load economic calendar',
    });
  }
});

// ==================== FUNDAMENTALS PUSH ALERT ROUTES ====================

apiRouter.get('/push/vapid-public-key', async (_req: Request, res: Response) => {
  try {
    const vapid = await getOrCreateVapidKeys();
    res.setHeader('Cache-Control', 'no-store');
    res.json({ publicKey: vapid.publicKey });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Unable to initialize push keys',
    });
  }
});

apiRouter.get('/alerts/list', async (req: Request, res: Response) => {
  const endpoint = String(req.query.endpoint || '').trim();
  if (!endpoint) {
    res.status(400).json({ error: 'Missing subscription endpoint' });
    return;
  }
  try {
    const parsedUrl = new URL(endpoint);
    if (parsedUrl.protocol !== 'https:') {
      res.status(400).json({ error: 'Invalid subscription endpoint protocol' });
      return;
    }
    const subscriptionId = hashSubscriptionId(endpoint);
    const alerts = await listAlertsForSubscription(subscriptionId);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ alerts });
  } catch {
    res.status(400).json({ error: 'Invalid subscription endpoint' });
  }
});

apiRouter.post('/alerts/schedule', async (req: Request, res: Response) => {
  const subscription = validatePushSubscription(req.body?.subscription);
  if (!subscription) {
    res.status(400).json({ error: 'Valid HTTPS PushSubscription is required' });
    return;
  }

  const eventId = String(req.body?.eventId || '').trim().slice(0, 120);
  const title = String(req.body?.title || '').trim().slice(0, 140);
  const country = String(req.body?.country || '').trim().toUpperCase().slice(0, 8);
  const impact = String(req.body?.impact || 'Low').trim().slice(0, 16);
  const eventDate = String(req.body?.eventDate || '').trim();
  const minutesBeforeRaw = Number(req.body?.minutesBefore);

  if (!eventId || !title || !country || !eventDate || Number.isNaN(Date.parse(eventDate))) {
    res.status(400).json({ error: 'Invalid economic event payload' });
    return;
  }

  if (!Number.isFinite(minutesBeforeRaw) || minutesBeforeRaw < 0 || minutesBeforeRaw > 1440) {
    res.status(400).json({ error: 'Lead time must be between 0 and 1440 minutes' });
    return;
  }

  const minutesBefore = Math.round(minutesBeforeRaw);
  const eventMs = Date.parse(eventDate);
  if (eventMs + 60 * 60_000 < Date.now()) {
    res.status(400).json({ error: 'Cannot schedule an alert for a past event' });
    return;
  }

  try {
    const saved = await scheduleEventAlert({
      subscription,
      eventId,
      title,
      country,
      impact,
      eventDate,
      minutesBefore,
    });
    res.json({
      alert: {
        id: saved.id,
        eventId: saved.eventId,
        title: saved.title,
        country: saved.country,
        impact: saved.impact,
        eventDate: saved.eventDate,
        minutesBefore: saved.minutesBefore,
        notifyAtMs: saved.notifyAtMs,
        sent: saved.sent,
      },
    });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Unable to save scheduled alert',
    });
  }
});

apiRouter.post('/alerts/remove', async (req: Request, res: Response) => {
  const endpoint = String(req.body?.endpoint || '').trim();
  const eventId = typeof req.body?.eventId === 'string' ? req.body.eventId.trim() : undefined;
  const alertId = typeof req.body?.alertId === 'string' ? req.body.alertId.trim() : undefined;
  if (!endpoint || (!eventId && !alertId)) {
    res.status(400).json({ error: 'Missing endpoint or alert identifier' });
    return;
  }
  try {
    const parsedUrl = new URL(endpoint);
    if (parsedUrl.protocol !== 'https:') {
      res.status(400).json({ error: 'Invalid subscription endpoint protocol' });
      return;
    }
    const removed = await removeEventAlert({
      subscriptionId: hashSubscriptionId(endpoint),
      eventId,
      alertId,
    });
    res.json({ removed });
  } catch {
    res.status(400).json({ error: 'Invalid subscription endpoint' });
  }
});

apiRouter.post('/alerts/test', async (req: Request, res: Response) => {
  const subscription = validatePushSubscription(req.body?.subscription);
  if (!subscription) {
    res.status(400).json({ error: 'Valid HTTPS PushSubscription is required' });
    return;
  }
  const eventTitle = typeof req.body?.title === 'string' ? req.body.title.trim().slice(0, 140) : undefined;
  const country = typeof req.body?.country === 'string' ? req.body.country.trim().toUpperCase().slice(0, 8) : undefined;
  const minutesBefore = Number.isFinite(Number(req.body?.minutesBefore))
    ? Math.max(0, Math.min(1440, Math.round(Number(req.body?.minutesBefore))))
    : 30;

  try {
    await sendTestPushNotification(subscription, eventTitle, country, minutesBefore);
    res.json({ sent: true });
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Push delivery failed',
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
  const tradingStyle: TradingStyle = TRADING_STYLES.includes(rawStyle as TradingStyle)
    ? (rawStyle as TradingStyle)
    : 'DAY TRADING';
  const styleProfile = TRADING_STYLE_PROFILES[tradingStyle];
  const rawRr = Number(req.body?.riskRewardTarget);
  const targetRiskReward = Number.isFinite(rawRr)
    ? Math.max(1, Math.min(5, Number(rawRr.toFixed(1))))
    : styleProfile.tp2R;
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
    const [primaryData, htfData, liveQuote] = await Promise.all([
      getCandlesData(symbol, timeframe),
      higherTimeframe !== timeframe ? getCandlesData(symbol, higherTimeframe) : Promise.resolve(null),
      getFreshSingleQuote(instrument).catch(() => null),
    ]);
    const liveSpotPrice =
      liveQuote && liveQuote.price !== null && Number.isFinite(liveQuote.price) && liveQuote.price > 0
        ? liveQuote.price
        : primaryData.price;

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

    const styleBand = computeStyleRiskBand(
      tradingStyle,
      timeframe,
      tech.atr14,
      primaryData.price ?? recentCandles[recentCandles.length - 1]?.c ?? 1
    );
    const fmtBound = (n: number) => Number(n.toFixed(instrument.decimals));

    const analysisInput = JSON.stringify({
      symbol,
      chartContext,
      instrumentName: instrument.name,
      decimals: instrument.decimals,
      timeframe,
      higherTimeframe,
      tradingStyle,
      styleRiskProfile: {
        style: tradingStyle,
        anchorTimeframe: styleProfile.anchorTimeframe,
        holdHorizon: styleProfile.holdHorizon,
        stopLossDistanceRange: `${fmtBound(styleBand.minSlDistance)} to ${fmtBound(styleBand.maxSlDistance)} (target ~${fmtBound(styleBand.targetSlDistance)})`,
        tp1MultiplierR: styleProfile.tp1R,
        tp2MultiplierR: styleProfile.tp2R,
        tp3MultiplierR: styleProfile.tp3R,
      },
      targetRiskRewardRatio: `1:${styleProfile.tp2R.toFixed(1)}`,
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
- Trading Style: ${tradingStyle} (${styleProfile.holdHorizon})
- Style Anchor Timeframe: ${styleProfile.anchorTimeframe}
- Style Stop-Loss Distance Band: ${fmtBound(styleBand.minSlDistance)} to ${fmtBound(styleBand.maxSlDistance)} price units (target ~${fmtBound(styleBand.targetSlDistance)})
- Style Take-Profit Multipliers: TP1 = ${styleProfile.tp1R.toFixed(1)}R, TP2 = ${styleProfile.tp2R.toFixed(1)}R, TP3 = ${styleProfile.tp3R.toFixed(1)}R
- Style Guidance: ${styleProfile.guidance}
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
   - Place entryPrice near currentPrice (or a clear limit/retest level close to currentPrice).
   - stopLoss MUST be strictly below entryPrice and sized strictly for ${tradingStyle} (~${fmtBound(styleBand.minSlDistance)} to ${fmtBound(styleBand.maxSlDistance)} below entryPrice — do NOT use ${tradingStyle === 'SCALPING' ? 'Day Trading or Swing' : 'another style\'s'} stop distances).
   - tp1 < tp2 < tp3 and all strictly above entryPrice matching ${tradingStyle} targets (~${styleProfile.tp1R.toFixed(1)}R / ${styleProfile.tp2R.toFixed(1)}R / ${styleProfile.tp3R.toFixed(1)}R).
6. For "SELL":
   - Place entryPrice near currentPrice (or a clear limit/retest level close to currentPrice).
   - stopLoss MUST be strictly above entryPrice and sized strictly for ${tradingStyle} (~${fmtBound(styleBand.minSlDistance)} to ${fmtBound(styleBand.maxSlDistance)} above entryPrice — do NOT use ${tradingStyle === 'SCALPING' ? 'Day Trading or Swing' : 'another style\'s'} stop distances).
   - tp1 > tp2 > tp3 and all strictly below entryPrice matching ${tradingStyle} targets (~${styleProfile.tp1R.toFixed(1)}R / ${styleProfile.tp2R.toFixed(1)}R / ${styleProfile.tp3R.toFixed(1)}R).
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
    // Always anchor Entry directly to the freshest live spot price so SL/TP are never stale
    if (liveSpotPrice !== null && Number.isFinite(liveSpotPrice) && liveSpotPrice > 0) {
      const oldEntry = entryPrice > 0 ? entryPrice : liveSpotPrice;
      const shift = liveSpotPrice - oldEntry;
      entryPrice = liveSpotPrice;
      if (decision !== 'WAIT' && Math.abs(shift) > 0) {
        if (stopLoss > 0) stopLoss += shift;
        if (tp1 > 0) tp1 += shift;
        if (tp2 > 0) tp2 += shift;
        if (tp3 > 0) tp3 += shift;
      }
    }

    const calibrated = calibrateLevelsForStyle({
      style: tradingStyle,
      timeframe,
      decision,
      entryPrice: round(entryPrice),
      rawStopLoss: stopLoss,
      rawTp1: tp1,
      rawTp2: tp2,
      rawTp3: tp3,
      atr14: tech.atr14,
      decimals: instrument.decimals,
    });

    if (decision !== 'WAIT') {
      stopLoss = calibrated.stopLoss;
      tp1 = calibrated.tp1;
      tp2 = calibrated.tp2;
      tp3 = calibrated.tp3;
      riskRewardRatio = calibrated.riskRewardRatio;
    }

    const responsePayload: TradeAnalysisResult = {
      pair: symbol,
      timeframe,
      higherTimeframe,
      decision,
      currentPrice: liveSpotPrice ?? primaryData.price,
      entryPrice: round(entryPrice),
      stopLoss: decision === 'WAIT' ? 0 : stopLoss,
      tp1: decision === 'WAIT' ? 0 : tp1,
      tp2: decision === 'WAIT' ? 0 : tp2,
      tp3: decision === 'WAIT' ? 0 : tp3,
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
      targetRiskReward: styleProfile.tp2R,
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
