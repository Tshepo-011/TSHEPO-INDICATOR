import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BarChart2,
  BookmarkPlus,
  Check,
  Copy,
  PauseCircle,
  RefreshCw,
  Sparkles,
  TrendingDown,
  TrendingUp,
  Zap,
} from 'lucide-react';
import {
  INSTRUMENT_MAP,
  INSTRUMENTS,
  TIMEFRAMES,
  formatPrice,
  type QuoteData,
  type Timeframe,
  type TradeAnalysisResult,
} from '../shared/markets.ts';
import { ALL_STRATEGIES, TRADING_STYLES, type TradingStyle } from '../shared/themes.ts';
import { rebaseAnalysisToLivePrice, resolveAutoTradingStyle } from '../shared/styleRisk.ts';
import type { TerminalPreferences } from '../lib/firestoreService.ts';
import { ExecutionPanel } from './ExecutionPanel.tsx';

interface TradeViewProps {
  symbol: string;
  timeframe: Timeframe;
  quote: QuoteData | undefined;
  prefs: TerminalPreferences;
  analysis: TradeAnalysisResult | null;
  analyzing: boolean;
  error: string | null;
  isAuthenticated: boolean;
  onChangeSymbol: (symbol: string) => void;
  onChangeTimeframe: (tf: Timeframe) => void;
  onRunAnalysis: (symbol: string, tf: Timeframe, tradingStyle?: TradingStyle) => void;
  onSaveSignal: (analysis: TradeAnalysisResult) => Promise<void>;
  onSignIn: () => void;
  onOpenChart?: () => void;
  onUpdatePrefs?: (partial: Partial<TerminalPreferences>) => void;
  onQuoteTick?: (quote: QuoteData) => void;
  autoTrigger?: boolean;
  onAutoTriggerConsumed?: () => void;
}

function computeSl2(
  decision: TradeAnalysisResult['decision'],
  entryPrice: number,
  stopLoss: number
): number {
  if (decision === 'WAIT' || stopLoss <= 0 || entryPrice <= 0) return 0;
  const risk = Math.abs(entryPrice - stopLoss);
  if (risk <= 0) return stopLoss;
  const buffer = risk * 0.35;
  return decision === 'BUY' ? Math.max(0, stopLoss - buffer) : stopLoss + buffer;
}

export function TradeView({
  symbol,
  timeframe,
  quote,
  prefs,
  analysis,
  analyzing,
  error,
  isAuthenticated,
  onChangeSymbol,
  onChangeTimeframe,
  onRunAnalysis,
  onSaveSignal,
  onSignIn,
  onOpenChart,
  onUpdatePrefs,
  onQuoteTick,
  autoTrigger,
  onAutoTriggerConsumed,
}: TradeViewProps) {
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [styleChoice, setStyleChoice] = useState<string>(prefs.tradingStyle || 'DAY TRADING');
  const [liveQuote, setLiveQuote] = useState<QuoteData | null>(null);
  const [lastSyncedAt, setLastSyncedAt] = useState<number | null>(null);
  const pollingRef = useRef(false);
  const onQuoteTickRef = useRef(onQuoteTick);
  onQuoteTickRef.current = onQuoteTick;

  const instrument = INSTRUMENT_MAP[symbol] ?? INSTRUMENTS[0];
  const activeStrategy = prefs.selectedStrategies[0] || 'AI Strategy';
  const effectiveStyle: TradingStyle =
    styleChoice === 'AUTO (AI)'
      ? resolveAutoTradingStyle(timeframe)
      : TRADING_STYLES.includes(styleChoice as TradingStyle)
        ? (styleChoice as TradingStyle)
        : prefs.tradingStyle;

  useEffect(() => {
    if (styleChoice !== 'AUTO (AI)' && prefs.tradingStyle && prefs.tradingStyle !== styleChoice) {
      setStyleChoice(prefs.tradingStyle);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prefs.tradingStyle]);

  useEffect(() => {
    if (autoTrigger) {
      onAutoTriggerConsumed?.();
      onRunAnalysis(symbol, timeframe, effectiveStyle);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoTrigger]);

  useEffect(() => {
    setSavedNotice(false);
    setSaveError(null);
    setCopied(false);
  }, [analysis?.analyzedAt]);

  // Sync live price every 1 second for active symbol (no overlapping requests)
  useEffect(() => {
    let active = true;
    setLiveQuote(null);
    setLastSyncedAt(null);

    const fetchLiveTick = async () => {
      if (!active || pollingRef.current) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      pollingRef.current = true;
      try {
        const res = await fetch(`/api/quote?symbol=${encodeURIComponent(symbol)}`, {
          cache: 'no-store',
        });
        if (!res.ok) return;
        const data = (await res.json()) as { quote?: QuoteData };
        const fresh = data.quote;
        if (active && fresh && fresh.symbol === symbol && fresh.price !== null && Number.isFinite(fresh.price)) {
          setLiveQuote(fresh);
          setLastSyncedAt(Date.now());
          onQuoteTickRef.current?.(fresh);
        }
      } catch {
        // Ignore transient network hiccups; keep last valid quote
      } finally {
        pollingRef.current = false;
      }
    };

    void fetchLiveTick();
    const id = window.setInterval(() => {
      void fetchLiveTick();
    }, 1000);

    return () => {
      active = false;
      window.clearInterval(id);
    };
  }, [symbol]);

  const effectiveQuote =
    liveQuote && liveQuote.symbol === symbol ? liveQuote : quote;
  const livePrice =
    effectiveQuote?.price !== null &&
    effectiveQuote?.price !== undefined &&
    Number.isFinite(effectiveQuote.price) &&
    effectiveQuote.price > 0
      ? effectiveQuote.price
      : null;

  const baseAnalysis =
    analysis &&
    analysis.pair === symbol &&
    analysis.timeframe === timeframe &&
    (!analysis.tradingStyle || analysis.tradingStyle === effectiveStyle)
      ? analysis
      : null;

  // Keep Entry, SL 1, SL 2, TP 1, TP 2, TP 3 synced every second to live price
  const currentAnalysis = useMemo(
    () =>
      baseAnalysis
        ? rebaseAnalysisToLivePrice(baseAnalysis, livePrice, instrument.decimals)
        : null,
    [baseAnalysis, livePrice, instrument.decimals]
  );

  const isBuy = currentAnalysis?.decision === 'BUY';
  const isSell = currentAnalysis?.decision === 'SELL';
  const sl2 = currentAnalysis
    ? computeSl2(currentAnalysis.decision, currentAnalysis.entryPrice, currentAnalysis.stopLoss)
    : 0;

  const handleSave = async () => {
    if (!currentAnalysis) return;
    setSaving(true);
    setSaveError(null);
    try {
      await onSaveSignal(currentAnalysis);
      setSavedNotice(true);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Unable to save signal');
    } finally {
      setSaving(false);
    }
  };

  const handleCopySignal = async () => {
    if (!currentAnalysis) return;
    const dec = instrument.decimals;
    const lines = [
      `TSHEPO INDICATOR — ${currentAnalysis.pair} ${currentAnalysis.decision}`,
      `Style: ${styleChoice === 'AUTO (AI)' ? currentAnalysis.tradingStyle || prefs.tradingStyle : styleChoice} · Strategy: ${activeStrategy} · TF: ${currentAnalysis.timeframe}`,
      `AI Confidence: ${currentAnalysis.confidenceScore}%`,
      currentAnalysis.decision === 'WAIT'
        ? `Entry: WAIT`
        : `Entry: ${formatPrice(currentAnalysis.entryPrice, dec)}`,
      ...(currentAnalysis.decision === 'WAIT'
        ? []
        : [
            `SL 1: ${formatPrice(currentAnalysis.stopLoss, dec)}`,
            `SL 2: ${formatPrice(sl2, dec)}`,
            `TP 1: ${formatPrice(currentAnalysis.tp1, dec)}`,
            `TP 2: ${formatPrice(currentAnalysis.tp2, dec)}`,
          ]),
      `Rationale: ${currentAnalysis.reasons.join(' ')}`,
    ];
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };

  const handleStrategyChange = (value: string) => {
    if (onUpdatePrefs) {
      onUpdatePrefs({ selectedStrategies: [value] });
    }
  };

  const handleStyleChange = (value: string) => {
    setStyleChoice(value);
    if (value !== 'AUTO (AI)' && onUpdatePrefs && TRADING_STYLES.includes(value as TradingStyle)) {
      onUpdatePrefs({ tradingStyle: value as TradingStyle });
    }
  };

  const rationaleText = currentAnalysis
    ? currentAnalysis.reasons.join(' ') || currentAnalysis.marketStructure
    : '';

  const styleMetaLabel = currentAnalysis
    ? (currentAnalysis.tradingStyle || effectiveStyle).replace(' TRADING', '')
    : effectiveStyle.replace(' TRADING', '');

  return (
    <div className="space-y-4">
      {/* Header Row */}
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <Zap className="w-6 h-6 shrink-0" style={{ color: 'var(--accent)' }} />
          <h1
            className="text-xl sm:text-2xl font-bold tracking-[0.06em] truncate"
            style={{ color: 'var(--text-bright)' }}
          >
            AI SIGNAL SCANNER
          </h1>
        </div>

        <span
          className="inline-flex items-center justify-center px-4 py-1.5 rounded-full text-[11px] font-bold tracking-[0.14em] border shrink-0"
          style={{
            borderColor: 'var(--border-bright)',
            color: 'var(--accent)',
            backgroundColor: 'var(--card)',
          }}
        >
          AI
        </span>
      </div>

      {/* Scanner Controls Card */}
      <div className="terminal-card p-4 sm:p-5 space-y-4">
        <div className="flex items-center justify-between gap-3">
          <select
            value={symbol}
            onChange={(e) => onChangeSymbol(e.target.value)}
            aria-label="Select trading pair"
            className="bg-transparent text-base sm:text-lg font-bold tracking-wider cursor-pointer focus:outline-none"
            style={{ color: 'var(--accent)' }}
          >
            {INSTRUMENTS.map((inst) => (
              <option key={inst.symbol} value={inst.symbol} className="bg-black text-white">
                {inst.symbol}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={onOpenChart}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border text-[11px] font-bold tracking-wider cursor-pointer transition-colors hover:brightness-110"
            style={{
              backgroundColor: 'var(--bg)',
              borderColor: 'var(--border-bright)',
              color: 'var(--accent)',
            }}
          >
            <BarChart2 className="w-3.5 h-3.5" />
            CHART
          </button>
        </div>

        {/* 4-Column Control Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          {/* LIVE PRICE */}
          <div
            className="rounded-xl border px-3.5 py-3 flex flex-col justify-between gap-1"
            style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)' }}
          >
            <div className="flex items-center justify-between gap-1.5">
              <span className="text-[10px] tracking-[0.12em]" style={{ color: 'var(--text-muted)' }}>
                LIVE PRICE
              </span>
              <span
                className={`inline-flex items-center gap-1 text-[9px] font-bold tracking-wider ${lastSyncedAt ? 'animate-pulse' : ''}`}
                style={{ color: lastSyncedAt ? 'var(--accent)' : 'var(--text-dim)' }}
                title={
                  effectiveQuote?.source
                    ? `Synced every 1s with ${effectiveQuote.source}`
                    : 'Synced every 1 second with TradingView'
                }
              >
                <span
                  className="w-1.5 h-1.5 rounded-full"
                  style={{ backgroundColor: lastSyncedAt ? 'var(--accent)' : 'var(--text-dim)' }}
                />
                TV 1S
              </span>
            </div>
            <span
              className="text-sm sm:text-base font-bold tabular-nums"
              style={{ color: 'var(--text-bright)' }}
            >
              {livePrice !== null ? formatPrice(livePrice, instrument.decimals) : '—'}
            </span>
          </div>

          {/* STRATEGY */}
          <label
            className="rounded-xl border px-3.5 py-3 flex flex-col justify-between gap-1 cursor-pointer"
            style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)' }}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[10px] tracking-[0.12em]" style={{ color: 'var(--text-muted)' }}>
                STRATEGY
              </span>
              <span
                className="w-1.5 h-1.5 rounded-full shrink-0"
                style={{ backgroundColor: 'var(--accent)' }}
              />
            </div>
            <select
              value={activeStrategy}
              onChange={(e) => handleStrategyChange(e.target.value)}
              aria-label="Select strategy"
              className="bg-transparent text-xs sm:text-sm font-bold uppercase tracking-wide w-full cursor-pointer focus:outline-none truncate"
              style={{ color: 'var(--accent)' }}
            >
              {ALL_STRATEGIES.map((strat) => (
                <option key={strat} value={strat} className="bg-black text-white">
                  {strat.toUpperCase()}
                </option>
              ))}
            </select>
          </label>

          {/* STYLE */}
          <label
            className="rounded-xl border px-3.5 py-3 flex flex-col justify-between gap-1 cursor-pointer"
            style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)' }}
          >
            <span className="text-[10px] tracking-[0.12em]" style={{ color: 'var(--text-muted)' }}>
              STYLE
            </span>
            <select
              value={styleChoice}
              onChange={(e) => handleStyleChange(e.target.value)}
              aria-label="Select trading style"
              className="bg-transparent text-xs sm:text-sm font-bold uppercase tracking-wide w-full cursor-pointer focus:outline-none truncate"
              style={{ color: 'var(--accent)' }}
            >
              <option value="AUTO (AI)" className="bg-black text-white">
                {`AUTO (${resolveAutoTradingStyle(timeframe).replace(' TRADING', '')})`}
              </option>
              {TRADING_STYLES.map((st) => (
                <option key={st} value={st} className="bg-black text-white">
                  {st}
                </option>
              ))}
            </select>
          </label>

          {/* TIMEFRAME */}
          <label
            className="rounded-xl border px-3.5 py-3 flex flex-col justify-between gap-1 cursor-pointer"
            style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)' }}
          >
            <span className="text-[10px] tracking-[0.12em]" style={{ color: 'var(--text-muted)' }}>
              TIMEFRAME
            </span>
            <select
              value={timeframe}
              onChange={(e) => onChangeTimeframe(e.target.value as Timeframe)}
              aria-label="Select timeframe"
              className="bg-transparent text-xs sm:text-sm font-bold uppercase tracking-wide w-full cursor-pointer focus:outline-none"
              style={{ color: 'var(--accent)' }}
            >
              {TIMEFRAMES.map((tf) => (
                <option key={tf} value={tf} className="bg-black text-white">
                  {tf}
                </option>
              ))}
            </select>
          </label>
        </div>

        {/* Full-Width Primary CTA */}
        <button
          type="button"
          onClick={() => onRunAnalysis(symbol, timeframe, effectiveStyle)}
          disabled={analyzing}
          className="app-btn-primary w-full h-13 px-5 inline-flex items-center justify-center gap-2 text-xs sm:text-sm font-bold tracking-[0.1em] uppercase cursor-pointer disabled:opacity-65"
        >
          {analyzing && <RefreshCw className="w-4 h-4 animate-spin" />}
          {analyzing ? `GENERATING AI SIGNAL FOR ${symbol}...` : `GENERATE AI SIGNAL FOR ${symbol}`}
        </button>
      </div>

      {/* Error Banner */}
      {error && (
        <div
          className="terminal-card p-4 flex items-start gap-3"
          style={{ borderColor: 'var(--negative)', backgroundColor: 'rgba(255, 51, 79, 0.08)' }}
        >
          <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" style={{ color: 'var(--negative)' }} />
          <div className="space-y-0.5">
            <div className="text-xs font-bold tracking-wider" style={{ color: 'var(--negative)' }}>
              SIGNAL ERROR
            </div>
            <p className="text-xs font-sans" style={{ color: 'var(--text-bright)' }}>
              {error}
            </p>
          </div>
        </div>
      )}

      {/* Loading Card */}
      {analyzing && (
        <div className="terminal-card p-8 text-center space-y-2.5 animate-pulse">
          <Sparkles className="hidden w-6 h-6 mx-auto" style={{ color: 'var(--accent)' }} />
          <div className="text-xs sm:text-sm font-bold tracking-wider" style={{ color: 'var(--accent)' }}>
            ANALYZING {symbol} · {effectiveStyle} · {activeStrategy.toUpperCase()} · {timeframe}
          </div>
          <p className="hidden text-[11px] font-sans" style={{ color: 'var(--text-muted)' }}>
            Evaluating live market structure, EMAs, RSI, MACD, and higher-timeframe alignment...
          </p>
        </div>
      )}

      {/* Result Signal Card */}
      {!analyzing && currentAnalysis && (
        <div className="terminal-card p-4 sm:p-5 space-y-4">
          {/* Card Header */}
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <div
                className="w-11 h-11 rounded-xl border flex items-center justify-center shrink-0"
                style={{
                  borderColor: isSell
                    ? '#7A1F2B'
                    : isBuy
                      ? 'var(--border-bright)'
                      : 'var(--border)',
                  backgroundColor: isSell
                    ? 'rgba(255, 51, 79, 0.1)'
                    : isBuy
                      ? 'rgba(0, 255, 85, 0.08)'
                      : 'var(--bg)',
                }}
              >
                {isSell ? (
                  <TrendingDown className="w-5 h-5" style={{ color: 'var(--negative)' }} />
                ) : isBuy ? (
                  <TrendingUp className="w-5 h-5" style={{ color: 'var(--accent)' }} />
                ) : (
                  <PauseCircle className="w-5 h-5" style={{ color: 'var(--text-muted)' }} />
                )}
              </div>

              <div className="min-w-0 space-y-0.5">
                <div className="flex items-center gap-2 flex-wrap">
                  <span
                    className="text-base sm:text-lg font-bold tracking-wide"
                    style={{ color: 'var(--text-bright)' }}
                  >
                    {currentAnalysis.pair}
                  </span>
                  <span
                    className="px-2 py-0.5 rounded text-[11px] font-bold tracking-wider"
                    style={{
                      backgroundColor: isSell
                        ? 'var(--negative)'
                        : isBuy
                          ? 'var(--accent)'
                          : 'var(--border-bright)',
                      color: isBuy ? '#000000' : '#FFFFFF',
                    }}
                  >
                    {currentAnalysis.decision}
                  </span>
                </div>
                <div
                  className="text-[10px] sm:text-[11px] tracking-[0.08em] uppercase truncate"
                  style={{ color: 'var(--text-muted)' }}
                >
                  {styleMetaLabel} · {activeStrategy.toUpperCase()} · {currentAnalysis.timeframe}
                </div>
              </div>
            </div>

            <div className="text-right shrink-0">
              <div className="text-[10px] tracking-[0.12em]" style={{ color: 'var(--text-muted)' }}>
                AI CONFIDENCE
              </div>
              <div
                className="text-lg sm:text-xl font-bold tabular-nums"
                style={{ color: 'var(--accent)' }}
              >
                {currentAnalysis.confidenceScore}%
              </div>
            </div>
          </div>

          {/* 5-Box Price Levels Strip: ENTRY | SL 1 | SL 2 | TP 1 | TP 2 */}
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
            <div
              className="rounded-xl border py-3.5 px-3 text-center space-y-1 col-span-2 sm:col-span-1"
              style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border-bright)' }}
            >
              <div className="flex items-center justify-center gap-1.5 text-[10px] tracking-[0.12em]" style={{ color: 'var(--text-muted)' }}>
                <span>ENTRY</span>
                {livePrice !== null && (
                  <span
                    className="inline-flex items-center gap-0.5 text-[9px] font-bold"
                    style={{ color: 'var(--accent)' }}
                    title="Entry, SL & TP synced live every second"
                  >
                    <span className="w-1.5 h-1.5 rounded-full animate-pulse" style={{ backgroundColor: 'var(--accent)' }} />
                    LIVE
                  </span>
                )}
              </div>
              <div
                className="text-sm sm:text-base font-bold tabular-nums"
                style={{ color: 'var(--text-bright)' }}
              >
                {currentAnalysis.decision === 'WAIT'
                  ? 'WAIT'
                  : formatPrice(currentAnalysis.entryPrice, instrument.decimals)}
              </div>
            </div>

            <div
              className="rounded-xl border py-3.5 px-3 text-center space-y-1"
              style={{
                backgroundColor: 'rgba(122, 16, 32, 0.22)',
                borderColor: '#7A1F2B',
              }}
            >
              <div className="text-[10px] tracking-[0.12em]" style={{ color: '#FF6B7E' }}>
                SL 1
              </div>
              <div
                className="text-sm sm:text-base font-bold tabular-nums"
                style={{ color: '#FF8A99' }}
              >
                {currentAnalysis.stopLoss > 0
                  ? formatPrice(currentAnalysis.stopLoss, instrument.decimals)
                  : '—'}
              </div>
            </div>

            <div
              className="rounded-xl border py-3.5 px-3 text-center space-y-1"
              style={{
                backgroundColor: 'rgba(122, 16, 32, 0.22)',
                borderColor: '#7A1F2B',
              }}
            >
              <div className="text-[10px] tracking-[0.12em]" style={{ color: '#FF6B7E' }}>
                SL 2
              </div>
              <div
                className="text-sm sm:text-base font-bold tabular-nums"
                style={{ color: '#FF8A99' }}
              >
                {sl2 > 0 ? formatPrice(sl2, instrument.decimals) : '—'}
              </div>
            </div>

            <div
              className="rounded-xl border py-3.5 px-3 text-center space-y-1"
              style={{
                backgroundColor: 'rgba(0, 80, 32, 0.14)',
                borderColor: 'var(--border-bright)',
              }}
            >
              <div className="text-[10px] tracking-[0.12em]" style={{ color: 'var(--accent-2)' }}>
                TP 1
              </div>
              <div
                className="text-sm sm:text-base font-bold tabular-nums"
                style={{ color: 'var(--accent)' }}
              >
                {currentAnalysis.tp1 > 0
                  ? formatPrice(currentAnalysis.tp1, instrument.decimals)
                  : '—'}
              </div>
            </div>

            <div
              className="rounded-xl border py-3.5 px-3 text-center space-y-1"
              style={{
                backgroundColor: 'rgba(0, 80, 32, 0.14)',
                borderColor: 'var(--border-bright)',
              }}
            >
              <div className="text-[10px] tracking-[0.12em]" style={{ color: 'var(--accent-2)' }}>
                TP 2
              </div>
              <div
                className="text-sm sm:text-base font-bold tabular-nums"
                style={{ color: 'var(--accent)' }}
              >
                {currentAnalysis.tp2 > 0
                  ? formatPrice(currentAnalysis.tp2, instrument.decimals)
                  : '—'}
              </div>
            </div>
          </div>

          {/* AI Technical Rationale Box */}
          <div
            className="rounded-xl border p-4 space-y-2"
            style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)' }}
          >
            <div className="flex items-center gap-2">
              <Sparkles className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent)' }} />
              <span
                className="text-[11px] font-bold tracking-[0.12em]"
                style={{ color: 'var(--accent)' }}
              >
                AI TECHNICAL RATIONALE
              </span>
            </div>
            <p
              className="text-xs sm:text-[13px] font-sans leading-relaxed"
              style={{ color: 'var(--text-bright)' }}
            >
              {rationaleText}
            </p>
          </div>

          {/* Full-Width Copy Signal Button */}
          <button
            type="button"
            onClick={handleCopySignal}
            className="app-btn-primary w-full h-12 px-5 inline-flex items-center justify-center gap-2 text-xs sm:text-sm font-bold tracking-[0.1em] uppercase cursor-pointer"
          >
            {copied ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
            {copied ? 'SIGNAL COPIED' : 'COPY SIGNAL'}
          </button>

          {/* Subtle History Save Row */}
          <div className="flex items-center justify-between gap-2 pt-0.5 text-[11px]">
            <span style={{ color: 'var(--text-muted)' }}>
              R:R {currentAnalysis.riskRewardRatio} · HTF {currentAnalysis.higherTimeframe}:{' '}
              {currentAnalysis.higherTimeframeTrend}
            </span>

            {isAuthenticated ? (
              <button
                type="button"
                onClick={handleSave}
                disabled={saving || savedNotice}
                className="inline-flex items-center gap-1.5 font-bold tracking-wider cursor-pointer disabled:opacity-60"
                style={{ color: 'var(--accent-2)' }}
              >
                {savedNotice ? <Check className="w-3.5 h-3.5" /> : <BookmarkPlus className="w-3.5 h-3.5" />}
                {savedNotice ? 'SAVED TO HISTORY' : saving ? 'SAVING...' : 'SAVE SIGNAL'}
              </button>
            ) : (
              <button
                type="button"
                onClick={onSignIn}
                className="font-bold tracking-wider cursor-pointer"
                style={{ color: 'var(--accent-2)' }}
              >
                SIGN IN TO SAVE
              </button>
            )}
          </div>

          {saveError && (
            <div className="text-[11px]" style={{ color: 'var(--negative)' }}>
              {saveError}
            </div>
          )}
        </div>
      )}

      {/* DEMO-only Execution Panel after valid BUY / SELL signal */}
      {!analyzing && currentAnalysis && (isBuy || isSell) && (
        <ExecutionPanel
          analysis={currentAnalysis}
          decimals={instrument.decimals}
          isAuthenticated={isAuthenticated}
          onRequireAuth={onSignIn}
        />
      )}
    </div>
  );
}
