export type MarketCategory =
  | 'ALL'
  | 'MAJOR FX'
  | 'CROSSES'
  | 'METALS'
  | 'COMMODITIES'
  | 'CRYPTO';

export type Timeframe = 'M1' | 'M5' | 'M15' | 'M30' | 'H1' | 'H4' | 'D1' | 'W1';

export type SignalDirection = 'BUY' | 'SELL' | 'WAIT';

export type SignalStatus =
  | 'ACTIVE'
  | 'TP1_HIT'
  | 'TP2_HIT'
  | 'TP3_HIT'
  | 'SL_HIT'
  | 'INVALIDATED'
  | 'CLOSED'
  | 'WAIT_LOG';

export type HigherTimeframeTrend = 'BULLISH' | 'BEARISH' | 'RANGING' | 'INSUFFICIENT_DATA';

export interface MarketInstrument {
  symbol: string;
  name: string;
  category: Exclude<MarketCategory, 'ALL'>;
  decimals: number;
  yahooSymbol: string;
  twelveDataSymbol: string;
  coinbaseProduct?: string;
  base: string;
  quote: string;
  note?: string;
}

export const INSTRUMENTS: MarketInstrument[] = [
  { symbol: 'EURUSD', name: 'Euro / US Dollar', category: 'MAJOR FX', decimals: 5, yahooSymbol: 'EURUSD=X', twelveDataSymbol: 'EUR/USD', base: 'EUR', quote: 'USD' },
  { symbol: 'GBPUSD', name: 'British Pound / US Dollar', category: 'MAJOR FX', decimals: 5, yahooSymbol: 'GBPUSD=X', twelveDataSymbol: 'GBP/USD', base: 'GBP', quote: 'USD' },
  { symbol: 'USDJPY', name: 'US Dollar / Japanese Yen', category: 'MAJOR FX', decimals: 3, yahooSymbol: 'USDJPY=X', twelveDataSymbol: 'USD/JPY', base: 'USD', quote: 'JPY' },
  { symbol: 'USDCHF', name: 'US Dollar / Swiss Franc', category: 'MAJOR FX', decimals: 5, yahooSymbol: 'USDCHF=X', twelveDataSymbol: 'USD/CHF', base: 'USD', quote: 'CHF' },
  { symbol: 'AUDUSD', name: 'Australian Dollar / US Dollar', category: 'MAJOR FX', decimals: 5, yahooSymbol: 'AUDUSD=X', twelveDataSymbol: 'AUD/USD', base: 'AUD', quote: 'USD' },
  { symbol: 'USDCAD', name: 'US Dollar / Canadian Dollar', category: 'MAJOR FX', decimals: 5, yahooSymbol: 'USDCAD=X', twelveDataSymbol: 'USD/CAD', base: 'USD', quote: 'CAD' },
  { symbol: 'NZDUSD', name: 'New Zealand Dollar / US Dollar', category: 'MAJOR FX', decimals: 5, yahooSymbol: 'NZDUSD=X', twelveDataSymbol: 'NZD/USD', base: 'NZD', quote: 'USD' },
  { symbol: 'EURJPY', name: 'Euro / Japanese Yen', category: 'CROSSES', decimals: 3, yahooSymbol: 'EURJPY=X', twelveDataSymbol: 'EUR/JPY', base: 'EUR', quote: 'JPY' },
  { symbol: 'GBPJPY', name: 'British Pound / Japanese Yen', category: 'CROSSES', decimals: 3, yahooSymbol: 'GBPJPY=X', twelveDataSymbol: 'GBP/JPY', base: 'GBP', quote: 'JPY' },
  { symbol: 'EURZAR', name: 'Euro / South African Rand', category: 'CROSSES', decimals: 4, yahooSymbol: 'EURZAR=X', twelveDataSymbol: 'EUR/ZAR', base: 'EUR', quote: 'ZAR' },
  { symbol: 'USDZAR', name: 'US Dollar / South African Rand', category: 'CROSSES', decimals: 4, yahooSymbol: 'USDZAR=X', twelveDataSymbol: 'USD/ZAR', base: 'USD', quote: 'ZAR' },
  { symbol: 'GBPZAR', name: 'British Pound / South African Rand', category: 'CROSSES', decimals: 4, yahooSymbol: 'GBPZAR=X', twelveDataSymbol: 'GBP/ZAR', base: 'GBP', quote: 'ZAR' },
  { symbol: 'XAUUSD', name: 'Gold Spot / Futures (GC=F)', category: 'METALS', decimals: 2, yahooSymbol: 'GC=F', twelveDataSymbol: 'XAU/USD', base: 'XAU', quote: 'USD', note: 'COMEX Gold Futures proxy when Twelve Data is unset' },
  { symbol: 'XAGUSD', name: 'Silver Spot / Futures (SI=F)', category: 'METALS', decimals: 3, yahooSymbol: 'SI=F', twelveDataSymbol: 'XAG/USD', base: 'XAG', quote: 'USD', note: 'COMEX Silver Futures proxy when Twelve Data is unset' },
  { symbol: 'NAS100', name: 'Nasdaq 100 Index', category: 'COMMODITIES', decimals: 2, yahooSymbol: '^NDX', twelveDataSymbol: 'NDX', base: 'NDX', quote: 'USD', note: 'Index feed (NDX)' },
  { symbol: 'US30', name: 'Dow Jones Industrial 30', category: 'COMMODITIES', decimals: 2, yahooSymbol: '^DJI', twelveDataSymbol: 'DJI', base: 'DJI', quote: 'USD', note: 'Index feed (DJI)' },
  { symbol: 'BTCUSD', name: 'Bitcoin / US Dollar', category: 'CRYPTO', decimals: 2, yahooSymbol: 'BTC-USD', twelveDataSymbol: 'BTC/USD', coinbaseProduct: 'BTC-USD', base: 'BTC', quote: 'USD' },
  { symbol: 'ETHUSD', name: 'Ethereum / US Dollar', category: 'CRYPTO', decimals: 2, yahooSymbol: 'ETH-USD', twelveDataSymbol: 'ETH/USD', coinbaseProduct: 'ETH-USD', base: 'ETH', quote: 'USD' },
];

export const INSTRUMENT_MAP: Record<string, MarketInstrument> = Object.fromEntries(
  INSTRUMENTS.map((item) => [item.symbol, item])
);

export const TRADINGVIEW_SYMBOL_MAP: Record<string, string> = {
  EURUSD: 'FX:EURUSD',
  GBPUSD: 'FX:GBPUSD',
  USDJPY: 'FX:USDJPY',
  USDCHF: 'FX:USDCHF',
  AUDUSD: 'FX:AUDUSD',
  USDCAD: 'FX:USDCAD',
  NZDUSD: 'FX:NZDUSD',
  EURJPY: 'FX:EURJPY',
  GBPJPY: 'FX:GBPJPY',
  EURZAR: 'OANDA:EURZAR',
  USDZAR: 'FX:USDZAR',
  GBPZAR: 'OANDA:GBPZAR',
  XAUUSD: 'OANDA:XAUUSD',
  XAGUSD: 'OANDA:XAGUSD',
  NAS100: 'PEPPERSTONE:NAS100',
  US30: 'OANDA:US30USD',
  BTCUSD: 'COINBASE:BTCUSD',
  ETHUSD: 'COINBASE:ETHUSD',
};

export const CATEGORIES: MarketCategory[] = [
  'ALL',
  'MAJOR FX',
  'CROSSES',
  'METALS',
  'COMMODITIES',
  'CRYPTO',
];

export const TIMEFRAMES: Timeframe[] = ['M1', 'M5', 'M15', 'M30', 'H1', 'H4', 'D1', 'W1'];

export interface QuoteData {
  symbol: string;
  name: string;
  category: Exclude<MarketCategory, 'ALL'>;
  decimals: number;
  price: number | null;
  bid: number | null;
  ask: number | null;
  previousClose: number | null;
  change: number | null;
  changePercent: number | null;
  high24h: number | null;
  low24h: number | null;
  volume: number | null;
  source: string;
  status: 'LIVE' | 'DELAYED' | 'DATA UNAVAILABLE';
  updatedAt: string;
  error?: string;
}

export interface Candle {
  time: number; // Unix timestamp in seconds
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface ChartResponse {
  symbol: string;
  timeframe: Timeframe;
  source: string;
  status: 'LIVE' | 'DELAYED' | 'DATA UNAVAILABLE';
  updatedAt: string;
  candles: Candle[];
  price: number | null;
  previousClose: number | null;
  changePercent: number | null;
  hasRealVolume: boolean;
  error?: string;
}

export interface TradeAnalysisResult {
  pair: string;
  timeframe: Timeframe;
  higherTimeframe: Timeframe;
  decision: SignalDirection;
  currentPrice: number | null;
  entryPrice: number;
  stopLoss: number;
  tp1: number;
  tp2: number;
  tp3: number;
  riskRewardRatio: string;
  confidenceScore: number;
  higherTimeframeTrend: HigherTimeframeTrend;
  marketStructure: string;
  bosStatus: string;
  chochStatus: string;
  liquiditySweep: string;
  candlestickPatterns: string[];
  emaAlignment: string;
  rsiReading: string;
  macdReading: string;
  volatility: string;
  invalidationLevel: string;
  reasons: string[];
  conflicts: string[];
  dataStatus: 'SUFFICIENT' | 'INSUFFICIENT';
  dataSource: string;
  tradingStyle?: string;
  targetRiskReward?: number;
  appliedStrategies?: string[];
  analyzedAt: string;
  disclaimer: string;
  error?: string;
}

export function formatPrice(value: number | null | undefined, decimals: number): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return value.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

export function getHigherTimeframe(tf: Timeframe): Timeframe {
  switch (tf) {
    case 'M1': return 'M15';
    case 'M5': return 'H1';
    case 'M15': return 'H4';
    case 'M30': return 'H4';
    case 'H1': return 'D1';
    case 'H4': return 'D1';
    case 'D1': return 'W1';
    case 'W1': return 'W1';
  }
}
