import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  Maximize2,
  Minimize2,
  RefreshCw,
  TrendingDown,
  TrendingUp,
  Zap,
} from 'lucide-react';
import {
  INSTRUMENT_MAP,
  INSTRUMENTS,
  TIMEFRAMES,
  formatPrice,
  type ChartResponse,
  type QuoteData,
  type Timeframe,
  type TradeAnalysisResult,
} from '../shared/markets.ts';
import { analyzeTechnicals } from '../shared/indicators.ts';
import { THEME_MAP } from '../shared/themes.ts';
import type { TerminalPreferences } from '../lib/firestoreService.ts';

interface ChartViewProps {
  symbol: string;
  timeframe: Timeframe;
  quote?: QuoteData;
  prefs: TerminalPreferences;
  latestAnalysis: TradeAnalysisResult | null;
  analyzing: boolean;
  analysisError: string | null;
  isAuthenticated: boolean;
  onChangeSymbol: (symbol: string) => void;
  onChangeTimeframe: (tf: Timeframe) => void;
  onUpdatePrefs: (partial: Partial<TerminalPreferences>) => void;
  onAnalyzeChart: (symbol: string, timeframe: Timeframe) => Promise<void>;
  onSaveSignal: (result: TradeAnalysisResult) => Promise<void>;
  onSignIn: () => void;
  onOpenTrade: () => void;
}

const TRADINGVIEW_SYMBOL_MAP: Record<string, string> = {
  EURUSD: 'FX:EURUSD',
  GBPUSD: 'FX:GBPUSD',
  USDJPY: 'FX:USDJPY',
  USDCHF: 'FX:USDCHF',
  AUDUSD: 'FX:AUDUSD',
  USDCAD: 'FX:USDCAD',
  NZDUSD: 'FX:NZDUSD',
  EURJPY: 'FX:EURJPY',
  GBPJPY: 'FX:GBPJPY',
  EURZAR: 'FX:EURZAR',
  USDZAR: 'FX:USDZAR',
  GBPZAR: 'FX:GBPZAR',
  XAUUSD: 'OANDA:XAUUSD',
  XAGUSD: 'OANDA:XAGUSD',
  NAS100: 'OANDA:NAS100USD',
  US30: 'OANDA:US30USD',
  BTCUSD: 'COINBASE:BTCUSD',
  ETHUSD: 'COINBASE:ETHUSD',
};

const TRADINGVIEW_INTERVAL_MAP: Record<Timeframe, string> = {
  M1: '1',
  M5: '5',
  M15: '15',
  M30: '30',
  H1: '60',
  H4: '240',
  D1: 'D',
  W1: 'W',
};

export function ChartView({
  symbol,
  timeframe,
  quote,
  prefs,
  analyzing,
  onChangeSymbol,
  onChangeTimeframe,
  onAnalyzeChart,
  onOpenTrade,
}: ChartViewProps) {
  const [chartData, setChartData] = useState<ChartResponse | null>(null);
  const [loadingPrice, setLoadingPrice] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const widgetContainerRef = useRef<HTMLDivElement | null>(null);

  const instrument = INSTRUMENT_MAP[symbol] ?? INSTRUMENTS[0];
  const palette = THEME_MAP[prefs.theme] ?? THEME_MAP.matrix;
  const tvSymbol = TRADINGVIEW_SYMBOL_MAP[symbol] ?? `FX:${symbol}`;
  const tvInterval = TRADINGVIEW_INTERVAL_MAP[timeframe] ?? '60';

  const loadPriceSnapshot = async (sym: string, tf: Timeframe) => {
    setLoadingPrice(true);
    try {
      const res = await fetch(
        `/api/candles?symbol=${encodeURIComponent(sym)}&timeframe=${encodeURIComponent(tf)}`
      );
      const data: ChartResponse = await res.json();
      if (res.ok) {
        setChartData(data);
      }
    } catch {
      // TradingView remains live even if local snapshot request fails
    } finally {
      setLoadingPrice(false);
    }
  };

  useEffect(() => {
    loadPriceSnapshot(symbol, timeframe);
    const intervalMs = Math.max(15, prefs.refreshIntervalSec) * 1000;
    const timer = window.setInterval(() => loadPriceSnapshot(symbol, timeframe), intervalMs);
    return () => window.clearInterval(timer);
  }, [symbol, timeframe, prefs.refreshIntervalSec]);

  useEffect(() => {
    const container = widgetContainerRef.current;
    if (!container) return;

    container.innerHTML = '';

    const widgetDiv = document.createElement('div');
    widgetDiv.className = 'tradingview-widget-container__widget';
    widgetDiv.style.height = '100%';
    widgetDiv.style.width = '100%';
    container.appendChild(widgetDiv);

    const script = document.createElement('script');
    script.src = 'https://s3.tradingview.com/external-embedding/embed-widget-advanced-chart.js';
    script.type = 'text/javascript';
    script.async = true;
    script.textContent = JSON.stringify({
      autosize: true,
      symbol: tvSymbol,
      interval: tvInterval,
      timezone: 'Etc/UTC',
      theme: 'dark',
      style: '1',
      locale: 'en',
      backgroundColor: palette.card,
      gridColor: palette.border,
      allow_symbol_change: true,
      calendar: false,
      hide_top_toolbar: false,
      hide_side_toolbar: false,
      withdateranges: true,
      hide_volume: false,
      save_image: false,
      studies: ['STD;MA', 'STD;RSI'],
      support_host: 'https://www.tradingview.com',
    });

    container.appendChild(script);

    return () => {
      container.innerHTML = '';
    };
  }, [tvSymbol, tvInterval, palette.card, palette.border, reloadTick]);

  const tech = useMemo(() => {
    if (!chartData?.candles || chartData.candles.length < 20) return null;
    return analyzeTechnicals(chartData.candles);
  }, [chartData?.candles]);

  const displayPrice = quote?.price ?? chartData?.price ?? null;
  const displayChange = quote?.changePercent ?? chartData?.changePercent ?? null;
  const isPositive = (displayChange ?? 0) > 0;
  const isNegative = (displayChange ?? 0) < 0;

  const { high24, low24 } = useMemo(() => {
    if (quote?.high24h !== null && quote?.high24h !== undefined && quote?.low24h !== null && quote?.low24h !== undefined) {
      return { high24: quote.high24h, low24: quote.low24h };
    }
    const candles = chartData?.candles ?? [];
    if (candles.length === 0) return { high24: null, low24: null };
    const recent = candles.slice(-24);
    let h = -Infinity;
    let l = Infinity;
    for (const c of recent) {
      if (c.high > h) h = c.high;
      if (c.low < l) l = c.low;
    }
    return { high24: Number.isFinite(h) ? h : null, low24: Number.isFinite(l) ? l : null };
  }, [quote?.high24h, quote?.low24h, chartData?.candles]);

  const rsiValue = tech?.rsi14 ?? null;
  const trendLabel = tech
    ? tech.trendBias === 'BULLISH'
      ? 'BULLISH'
      : tech.trendBias === 'BEARISH'
        ? 'BEARISH'
        : 'NEUTRAL'
    : '—';
  const volatilityLabel = tech?.volatilityLabel ?? '—';

  const handleSync = () => {
    loadPriceSnapshot(symbol, timeframe);
    setReloadTick((t) => t + 1);
  };

  const handleGenerateSignal = async () => {
    onOpenTrade();
    await onAnalyzeChart(symbol, timeframe);
  };

  const shortBadge = instrument.base.slice(0, 3).toUpperCase();

  return (
    <div className="flex flex-col flex-1 min-h-0 gap-3 overflow-y-auto lg:overflow-hidden pb-1">
      {/* Top Instrument Summary Card */}
      {!expanded && (
        <div className="terminal-card shrink-0 px-4 py-3.5 flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
          {/* Left: Badge + Symbol Dropdown + Name */}
          <div className="flex items-center gap-3 min-w-0">
            <div
              className="w-11 h-11 rounded-xl border flex items-center justify-center shrink-0 text-xs font-bold tracking-wider"
              style={{
                backgroundColor: 'rgba(0, 255, 85, 0.08)',
                borderColor: 'var(--border-bright)',
                color: 'var(--accent)',
              }}
            >
              {shortBadge}
            </div>

            <div className="min-w-0 space-y-0.5">
              <div className="flex items-center gap-2 flex-wrap">
                <div className="relative inline-flex items-center">
                  <select
                    value={symbol}
                    onChange={(e) => onChangeSymbol(e.target.value)}
                    aria-label="Select trading instrument"
                    className="appearance-none bg-transparent pr-5 text-base font-bold tracking-wide cursor-pointer focus:outline-none"
                    style={{ color: 'var(--text-bright)' }}
                  >
                    {INSTRUMENTS.map((inst) => (
                      <option key={inst.symbol} value={inst.symbol} className="bg-black text-white">
                        {inst.symbol}
                      </option>
                    ))}
                  </select>
                  <ChevronDown
                    className="w-3.5 h-3.5 absolute right-0 pointer-events-none"
                    style={{ color: 'var(--text-muted)' }}
                  />
                </div>

                <span
                  className="px-2 py-0.5 rounded-full border text-[9px] font-bold tracking-[0.1em] uppercase"
                  style={{
                    borderColor: 'var(--border-bright)',
                    color: 'var(--text-muted)',
                    backgroundColor: 'var(--bg)',
                  }}
                >
                  {instrument.category}
                </span>
              </div>

              <div className="text-[11px] font-sans truncate" style={{ color: 'var(--text-muted)' }}>
                {instrument.name} · TradingView:{' '}
                <span className="font-mono font-semibold" style={{ color: 'var(--accent)' }}>
                  {tvSymbol}
                </span>
              </div>
            </div>
          </div>

          {/* Right Group: Price + 24H High/Low + RSI/Trend/Volatility */}
          <div className="flex items-center gap-4 sm:gap-5 flex-wrap xl:flex-nowrap">
            {/* Live Bid/Ask Price */}
            <div className="space-y-0.5 shrink-0">
              <div className="text-[9px] tracking-[0.12em] uppercase" style={{ color: 'var(--text-muted)' }}>
                LIVE BID / ASK
              </div>
              <div className="flex items-center gap-2">
                <span
                  className="text-lg sm:text-xl font-bold tabular-nums leading-none"
                  style={{ color: 'var(--text-bright)' }}
                >
                  {displayPrice !== null ? formatPrice(displayPrice, instrument.decimals) : '—'}
                </span>
                {displayChange !== null && (
                  <span
                    className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10px] font-bold tabular-nums border"
                    style={{
                      borderColor: isNegative
                        ? '#7A1F2B'
                        : isPositive
                          ? 'var(--border-bright)'
                          : 'var(--border)',
                      backgroundColor: isNegative
                        ? 'rgba(255, 51, 79, 0.12)'
                        : isPositive
                          ? 'rgba(0, 255, 85, 0.08)'
                          : 'var(--bg)',
                      color: isNegative
                        ? 'var(--negative)'
                        : isPositive
                          ? 'var(--accent)'
                          : 'var(--text-muted)',
                    }}
                  >
                    {isPositive && <TrendingUp className="w-3 h-3" />}
                    {isNegative && <TrendingDown className="w-3 h-3" />}
                    {isPositive ? '+' : ''}
                    {displayChange.toFixed(2)}%
                  </span>
                )}
              </div>
            </div>

            {/* 24H High / Low */}
            <div
              className="hidden sm:flex flex-col justify-center gap-1 pl-4 border-l text-[10px] tabular-nums shrink-0"
              style={{ borderColor: 'var(--border)' }}
            >
              <div className="flex items-center justify-between gap-3">
                <span style={{ color: 'var(--text-muted)' }}>24H High:</span>
                <span className="font-bold" style={{ color: 'var(--text-bright)' }}>
                  {high24 !== null ? formatPrice(high24, instrument.decimals) : '—'}
                </span>
              </div>
              <div className="flex items-center justify-between gap-3">
                <span style={{ color: 'var(--text-muted)' }}>24H Low:</span>
                <span className="font-bold" style={{ color: 'var(--text-bright)' }}>
                  {low24 !== null ? formatPrice(low24, instrument.decimals) : '—'}
                </span>
              </div>
            </div>

            {/* 3 Mini Metric Boxes */}
            <div className="flex items-center gap-2 shrink-0">
              <div
                className="rounded-xl border px-3 py-2 text-center min-w-[66px]"
                style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)' }}
              >
                <div className="text-[9px] tracking-wider" style={{ color: 'var(--text-muted)' }}>
                  RSI (14)
                </div>
                <div
                  className="text-xs font-bold tabular-nums mt-0.5"
                  style={{
                    color:
                      rsiValue === null
                        ? 'var(--text-muted)'
                        : rsiValue >= 70
                          ? 'var(--negative)'
                          : rsiValue <= 30
                            ? 'var(--accent)'
                            : '#F5B841',
                  }}
                >
                  {rsiValue !== null ? rsiValue.toFixed(1) : '—'}
                </div>
              </div>

              <div
                className="rounded-xl border px-3 py-2 text-center min-w-[76px]"
                style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)' }}
              >
                <div className="text-[9px] tracking-wider" style={{ color: 'var(--text-muted)' }}>
                  TREND
                </div>
                <div
                  className="text-xs font-bold mt-0.5"
                  style={{
                    color:
                      trendLabel === 'BULLISH'
                        ? 'var(--accent)'
                        : trendLabel === 'BEARISH'
                          ? 'var(--negative)'
                          : 'var(--text-bright)',
                  }}
                >
                  {trendLabel}
                </div>
              </div>

              <div
                className="rounded-xl border px-3 py-2 text-center min-w-[78px]"
                style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)' }}
              >
                <div className="text-[9px] tracking-wider" style={{ color: 'var(--text-muted)' }}>
                  VOLATILITY
                </div>
                <div
                  className="text-xs font-bold mt-0.5"
                  style={{
                    color:
                      volatilityLabel === 'HIGH'
                        ? '#F5B841'
                        : volatilityLabel === 'MODERATE'
                          ? 'var(--accent-2)'
                          : 'var(--text-muted)',
                  }}
                >
                  {volatilityLabel}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Timeframe Bar + Sync & Expand */}
      <div className="shrink-0 flex items-center justify-between gap-2">
        <div
          className="inline-flex items-center gap-0.5 p-1 rounded-xl border overflow-x-auto no-scrollbar"
          style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}
        >
          {TIMEFRAMES.map((tf) => {
            const active = timeframe === tf;
            return (
              <button
                key={tf}
                type="button"
                onClick={() => onChangeTimeframe(tf)}
                className="px-2.5 sm:px-3 py-1.5 rounded-lg text-[11px] font-bold tracking-wider cursor-pointer whitespace-nowrap shrink-0 transition-all"
                style={
                  active
                    ? {
                        backgroundColor: 'var(--accent)',
                        color: '#000000',
                        boxShadow: '0 0 12px var(--glow-color)',
                      }
                    : {
                        backgroundColor: 'transparent',
                        color: 'var(--text-muted)',
                      }
                }
              >
                {tf}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={handleSync}
            disabled={loadingPrice}
            aria-label="Refresh chart"
            title="Refresh chart"
            className="w-9 h-9 rounded-xl border flex items-center justify-center cursor-pointer disabled:opacity-60"
            style={{
              backgroundColor: 'var(--card)',
              borderColor: 'var(--border)',
              color: 'var(--accent)',
            }}
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingPrice ? 'animate-spin' : ''}`} />
          </button>
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            aria-label={expanded ? 'Exit expanded chart' : 'Expand chart'}
            title={expanded ? 'Exit expanded chart' : 'Expand chart'}
            className="w-9 h-9 rounded-xl border flex items-center justify-center cursor-pointer"
            style={{
              backgroundColor: 'var(--card)',
              borderColor: 'var(--border)',
              color: 'var(--text-bright)',
            }}
          >
            {expanded ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
          </button>
        </div>
      </div>

      {/* TradingView Live Card */}
      <div className="terminal-card flex flex-col flex-1 min-h-[380px] lg:min-h-0 overflow-hidden w-full">
        {/* Card Header Strip */}
        <div
          className="shrink-0 px-3.5 py-2 border-b flex items-center gap-2 text-[10px] sm:text-[11px] font-bold tracking-wider"
          style={{ borderColor: 'var(--border)', backgroundColor: 'var(--card)' }}
        >
          <span
            className="w-1.5 h-1.5 rounded-full animate-pulse shrink-0"
            style={{ backgroundColor: 'var(--accent)' }}
          />
          <span style={{ color: 'var(--text-bright)' }}>TRADINGVIEW LIVE</span>
          <span style={{ color: 'var(--border-bright)' }}>|</span>
          <span
            className="px-2 py-0.5 rounded border text-[10px]"
            style={{
              backgroundColor: 'rgba(0, 255, 85, 0.08)',
              borderColor: 'var(--border-bright)',
              color: 'var(--accent)',
            }}
          >
            {tvSymbol}
          </span>
          <span className="font-normal" style={{ color: 'var(--text-muted)' }}>
            ({timeframe})
          </span>
        </div>

        {/* Auto-fit TradingView Advanced Chart */}
        <div className="relative flex-1 min-h-0 w-full overflow-hidden">
          <div
            ref={widgetContainerRef}
            className="tradingview-widget-container w-full h-full"
          />
        </div>
      </div>

      {/* Full-Width Bottom Generate Signal CTA */}
      <button
        type="button"
        onClick={handleGenerateSignal}
        disabled={analyzing}
        className="app-btn-primary relative z-10 shrink-0 w-full h-12 inline-flex items-center justify-center gap-2 text-xs sm:text-sm font-bold tracking-[0.12em] uppercase cursor-pointer disabled:opacity-65"
      >
        <Zap className={`w-4 h-4 ${analyzing ? 'animate-pulse' : ''}`} />
        {analyzing ? `GENERATING ${symbol} SIGNAL...` : `GENERATE ${symbol} SIGNAL`}
      </button>
    </div>
  );
}
