import { useMemo, useState } from 'react';
import {
  Calendar,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  History,
  LogIn,
  Minus,
  Target,
  Trash2,
  TrendingDown,
  TrendingUp,
  X,
  XCircle,
  Zap,
} from 'lucide-react';
import {
  INSTRUMENT_MAP,
  formatPrice,
  type QuoteData,
  type SignalStatus,
} from '../shared/markets.ts';
import type { SavedSignal } from '../lib/firestoreService.ts';

type HistoryFilter = 'ALL' | 'ACTIVE' | 'TP_HIT' | 'SL_HIT';

interface HistoryViewProps {
  signals: SavedSignal[];
  quotes?: QuoteData[];
  loading: boolean;
  isAuthenticated: boolean;
  authReady: boolean;
  onSignIn: () => void;
  onRefresh: () => void;
  onUpdateStatus: (
    signalId: string,
    status: SignalStatus,
    closePrice?: number,
    profitLoss?: number
  ) => Promise<void>;
  onDelete: (signalId: string) => Promise<void>;
  onClearAll?: () => Promise<void>;
  onOpenPair: (symbol: string) => void;
  onOpenScanner?: () => void;
}

const TERMINAL_STATUSES: SignalStatus[] = ['TP3_HIT', 'SL_HIT', 'INVALIDATED', 'CLOSED'];

function isTpHit(s: SavedSignal): boolean {
  return s.status === 'TP1_HIT' || s.status === 'TP2_HIT' || s.status === 'TP3_HIT';
}

function isSlHit(s: SavedSignal): boolean {
  return s.status === 'SL_HIT';
}

function isActiveSignal(s: SavedSignal): boolean {
  return s.status === 'ACTIVE' || s.status === 'WAIT_LOG';
}

function getPipSize(symbol: string, decimals: number): number {
  const upper = symbol.toUpperCase();
  if (upper.includes('JPY')) return 0.01;
  if (decimals >= 4) return 0.0001;
  if (decimals === 3) return 0.01;
  if (upper.startsWith('XAU')) return 0.1;
  return 1;
}

function computePips(sig: SavedSignal, livePrice: number | null): number | null {
  if (sig.direction === 'WAIT' || !livePrice || !Number.isFinite(livePrice) || sig.entryPrice <= 0) {
    return null;
  }
  const dec = INSTRUMENT_MAP[sig.pair]?.decimals ?? 4;
  const pipSize = getPipSize(sig.pair, dec);
  const diff = sig.direction === 'BUY' ? livePrice - sig.entryPrice : sig.entryPrice - livePrice;
  return Math.round(diff / pipSize);
}

function formatDateStamp(date: Date | null): { dateStr: string; timeStr: string; relStr: string } {
  if (!date) {
    return { dateStr: 'Pending', timeStr: '—:—:—', relStr: 'just now' };
  }
  const dateStr = date.toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
  const timeStr = date.toLocaleTimeString('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
  const diffSec = Math.max(0, Math.floor((Date.now() - date.getTime()) / 1000));
  let relStr = 'just now';
  if (diffSec >= 86400) relStr = `${Math.floor(diffSec / 86400)}d ago`;
  else if (diffSec >= 3600) relStr = `${Math.floor(diffSec / 3600)}h ago`;
  else if (diffSec >= 60) relStr = `${Math.floor(diffSec / 60)}m ago`;
  else if (diffSec >= 5) relStr = `${diffSec}s ago`;
  return { dateStr, timeStr, relStr };
}

function extractFactors(sig: SavedSignal): { label: string; value: string; tone?: 'bull' | 'bear' | 'neutral' }[] {
  const factors: { label: string; value: string; tone?: 'bull' | 'bear' | 'neutral' }[] = [];
  const text = sig.summary || '';

  const rsiMatch = text.match(/\bRSI(?:\s*\(14\))?\s*(?:at|of|is|=|:)?\s*(\d{1,2}(?:\.\d)?)\b/i);
  if (rsiMatch) {
    factors.push({ label: 'RSI', value: rsiMatch[1] });
  }
  if (sig.riskRewardRatio && sig.riskRewardRatio !== '—') {
    factors.push({ label: 'R:R', value: sig.riskRewardRatio });
  }
  if (/\bEMA\b/i.test(text)) {
    const emaMatch = text.match(/\bEMA\s*(?:alignment)?\s*(bullish|bearish|mixed|aligned)\b/i);
    factors.push({
      label: 'EMA',
      value: emaMatch ? emaMatch[1].toUpperCase() : 'ACTIVE',
      tone: emaMatch
        ? emaMatch[1].toLowerCase() === 'bullish'
          ? 'bull'
          : emaMatch[1].toLowerCase() === 'bearish'
            ? 'bear'
            : 'neutral'
        : 'neutral',
    });
  }
  if (sig.higherTimeframeTrend && sig.higherTimeframeTrend !== 'INSUFFICIENT_DATA') {
    factors.push({
      label: 'TREND',
      value: sig.higherTimeframeTrend,
      tone:
        sig.higherTimeframeTrend === 'BULLISH'
          ? 'bull'
          : sig.higherTimeframeTrend === 'BEARISH'
            ? 'bear'
            : 'neutral',
    });
  }

  return factors;
}

export function HistoryView({
  signals,
  quotes = [],
  loading,
  isAuthenticated,
  authReady,
  onSignIn,
  onUpdateStatus,
  onDelete,
  onClearAll,
  onOpenPair,
  onOpenScanner,
}: HistoryViewProps) {
  const [filter, setFilter] = useState<HistoryFilter>('ALL');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [clearingAll, setClearingAll] = useState(false);
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [closingTrade, setClosingTrade] = useState<SavedSignal | null>(null);
  const [closePriceInput, setClosePriceInput] = useState('');
  const [pnlInput, setPnlInput] = useState('');
  const [closeStatus, setCloseStatus] = useState<SignalStatus>('CLOSED');

  const quotePriceMap = useMemo(() => {
    const map: Record<string, number> = {};
    for (const q of quotes) {
      if (q.price !== null && Number.isFinite(q.price)) {
        map[q.symbol] = q.price;
      }
    }
    return map;
  }, [quotes]);

  const counts = useMemo(
    () => ({
      all: signals.length,
      active: signals.filter(isActiveSignal).length,
      tp: signals.filter(isTpHit).length,
      sl: signals.filter(isSlHit).length,
    }),
    [signals]
  );

  const filteredSignals = useMemo(() => {
    if (filter === 'ACTIVE') return signals.filter(isActiveSignal);
    if (filter === 'TP_HIT') return signals.filter(isTpHit);
    if (filter === 'SL_HIT') return signals.filter(isSlHit);
    return signals;
  }, [signals, filter]);

  const handleConfirmClose = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!closingTrade) return;
    setBusyId(closingTrade.id);
    setActionError(null);
    try {
      const cp = closePriceInput.trim() ? Number(closePriceInput) : closingTrade.closePrice || 0;
      const pnl = pnlInput.trim() ? Number(pnlInput) : 0;
      await onUpdateStatus(
        closingTrade.id,
        closeStatus,
        Number.isFinite(cp) && cp >= 0 ? cp : 0,
        Number.isFinite(pnl) ? pnl : 0
      );
      setClosingTrade(null);
      setClosePriceInput('');
      setPnlInput('');
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to update scan');
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (id: string) => {
    setBusyId(id);
    setActionError(null);
    try {
      await onDelete(id);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to delete scan');
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirmClearAll = async () => {
    if (!onClearAll) return;
    setClearingAll(true);
    setActionError(null);
    try {
      await onClearAll();
      setConfirmClearOpen(false);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to clear scan history');
    } finally {
      setClearingAll(false);
    }
  };

  const handleCopySignal = async (sig: SavedSignal) => {
    const dec = INSTRUMENT_MAP[sig.pair]?.decimals ?? 4;
    const text = [
      `${sig.pair} ${sig.direction} (${sig.timeframe}${sig.tradingStyle ? ` · ${sig.tradingStyle}` : ''})`,
      `Conviction: ${sig.confidenceScore}%`,
      `Entry: ${sig.direction === 'WAIT' ? 'WAIT' : formatPrice(sig.entryPrice, dec)}`,
      `TP1: ${sig.tp1 > 0 ? formatPrice(sig.tp1, dec) : '—'}`,
      `TP2: ${sig.tp2 > 0 ? formatPrice(sig.tp2, dec) : '—'}`,
      `SL: ${sig.stopLoss > 0 ? formatPrice(sig.stopLoss, dec) : '—'}`,
      `Trend: ${sig.higherTimeframeTrend}`,
    ].join('\n');
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(sig.id);
      window.setTimeout(() => setCopiedId((prev) => (prev === sig.id ? null : prev)), 1800);
    } catch {
      // Clipboard blocked in sandboxed iframe
    }
  };

  const showEmpty = !loading && signals.length === 0;

  return (
    <div className="space-y-4 sm:space-y-5">
      {/* Header Row */}
      <div
        className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 border-b pb-4"
        style={{ borderColor: 'var(--border)' }}
      >
        <div className="space-y-1 min-w-0">
          <div className="flex items-center gap-2.5">
            <History className="w-5 h-5 sm:w-6 sm:h-6 shrink-0" style={{ color: 'var(--accent)' }} />
            <h1
              className="text-xl sm:text-2xl font-bold tracking-[0.06em] uppercase"
              style={{ color: 'var(--text-bright)' }}
            >
              SCAN HISTORY
            </h1>
          </div>
          <p className="text-xs font-sans" style={{ color: 'var(--text-muted)' }}>
            Real-time outcome tracking for all generated setups &amp; time logs
          </p>
        </div>

        {signals.length > 0 && onClearAll && (
          <button
            type="button"
            onClick={() => setConfirmClearOpen(true)}
            className="inline-flex items-center gap-2 px-4 py-2 min-h-[38px] rounded-xl border text-[11px] font-bold tracking-[0.08em] uppercase whitespace-nowrap cursor-pointer self-start sm:self-auto transition-colors hover:bg-red-500/15"
            style={{
              borderColor: 'rgba(255, 51, 79, 0.35)',
              backgroundColor: 'rgba(255, 51, 79, 0.06)',
              color: 'var(--negative)',
            }}
          >
            <Trash2 className="w-3.5 h-3.5" />
            CLEAR ALL ({signals.length})
          </button>
        )}
      </div>

      {actionError && (
        <div
          className="terminal-card p-3 text-xs"
          style={{ borderColor: 'var(--negative)', color: 'var(--negative)' }}
        >
          {actionError}
        </div>
      )}

      {/* Main Content */}
      {!authReady && isAuthenticated ? (
        <div className="terminal-card p-12 text-center text-xs animate-pulse" style={{ color: 'var(--text-muted)' }}>
          Connecting to Firebase...
        </div>
      ) : loading && signals.length === 0 ? (
        <div className="terminal-card p-12 text-center text-xs animate-pulse" style={{ color: 'var(--text-muted)' }}>
          Loading scan history...
        </div>
      ) : showEmpty ? (
        <div className="terminal-card py-16 sm:py-20 px-6 flex flex-col items-center justify-center text-center space-y-5">
          <div
            className="w-14 h-14 rounded-2xl border flex items-center justify-center"
            style={{
              backgroundColor: 'rgba(0, 255, 85, 0.06)',
              borderColor: 'var(--border-bright)',
              boxShadow: '0 0 18px rgba(0, 255, 85, 0.08)',
            }}
          >
            <History className="w-6 h-6" style={{ color: 'var(--accent)' }} />
          </div>

          <div className="space-y-2 max-w-md">
            <h2
              className="text-sm sm:text-base font-bold tracking-[0.08em] uppercase"
              style={{ color: 'var(--text-bright)' }}
            >
              NO SCAN HISTORY YET
            </h2>
            <p className="text-xs leading-relaxed" style={{ color: 'var(--text-muted)' }}>
              Every time you generate an AI signal or run a scan, your setup targets, timestamps, and live market outcomes will automatically be logged here.
            </p>
          </div>

          <div className="flex flex-col items-center gap-3 pt-1">
            <button
              type="button"
              onClick={() => (onOpenScanner ? onOpenScanner() : onOpenPair('EURUSD'))}
              className="app-btn-primary inline-flex items-center justify-center gap-2 px-6 py-3 min-h-[44px] text-xs font-bold tracking-[0.08em] uppercase cursor-pointer"
            >
              <Zap className="w-4 h-4 fill-current" />
              OPEN SCANNER TO GENERATE SIGNAL
            </button>

            {!isAuthenticated && (
              <button
                type="button"
                onClick={onSignIn}
                className="inline-flex items-center gap-1.5 text-[11px] font-semibold tracking-wider cursor-pointer hover:underline"
                style={{ color: 'var(--text-muted)' }}
              >
                <LogIn className="w-3.5 h-3.5" style={{ color: 'var(--accent-2)' }} />
                Sign in with Google to save &amp; sync scan history
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          {/* Filter Tabs Strip */}
          <div className="terminal-card px-3.5 py-3 flex items-center gap-2 overflow-x-auto no-scrollbar">
            <button
              type="button"
              onClick={() => setFilter('ALL')}
              className="px-4 py-1.5 rounded-xl text-xs font-bold whitespace-nowrap shrink-0 cursor-pointer transition-all border"
              style={
                filter === 'ALL'
                  ? {
                      backgroundColor: 'var(--accent)',
                      borderColor: 'var(--accent)',
                      color: '#000000',
                      boxShadow: '0 0 14px rgba(0, 255, 85, 0.25)',
                    }
                  : {
                      backgroundColor: 'transparent',
                      borderColor: 'var(--border)',
                      color: 'var(--text-muted)',
                    }
              }
            >
              All ({counts.all})
            </button>

            <button
              type="button"
              onClick={() => setFilter('ACTIVE')}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer transition-all border"
              style={
                filter === 'ACTIVE'
                  ? {
                      backgroundColor: 'rgba(245, 166, 35, 0.14)',
                      borderColor: '#f5a623',
                      color: '#f5a623',
                    }
                  : {
                      backgroundColor: 'transparent',
                      borderColor: 'var(--border)',
                      color: '#f5a623',
                    }
              }
            >
              <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: '#f5a623' }} />
              Active ({counts.active})
            </button>

            <button
              type="button"
              onClick={() => setFilter('TP_HIT')}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer transition-all border"
              style={
                filter === 'TP_HIT'
                  ? {
                      backgroundColor: 'rgba(0, 255, 85, 0.12)',
                      borderColor: 'var(--accent)',
                      color: 'var(--accent)',
                    }
                  : {
                      backgroundColor: 'transparent',
                      borderColor: 'var(--border)',
                      color: 'var(--accent)',
                    }
              }
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              TP Hit ({counts.tp})
            </button>

            <button
              type="button"
              onClick={() => setFilter('SL_HIT')}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer transition-all border"
              style={
                filter === 'SL_HIT'
                  ? {
                      backgroundColor: 'rgba(255, 51, 79, 0.14)',
                      borderColor: 'var(--negative)',
                      color: 'var(--negative)',
                    }
                  : {
                      backgroundColor: 'transparent',
                      borderColor: 'var(--border)',
                      color: 'var(--negative)',
                    }
              }
            >
              <XCircle className="w-3.5 h-3.5" />
              SL Hit ({counts.sl})
            </button>
          </div>

          {filteredSignals.length === 0 ? (
            <div className="terminal-card p-10 text-center space-y-2">
              <p className="text-xs font-semibold" style={{ color: 'var(--text-bright)' }}>
                No scans match this filter
              </p>
              <button
                type="button"
                onClick={() => setFilter('ALL')}
                className="app-btn-ghost px-3.5 py-1.5 text-[11px] font-bold tracking-wider cursor-pointer"
              >
                SHOW ALL ({counts.all})
              </button>
            </div>
          ) : (
            <div className="space-y-3.5">
              {filteredSignals.map((sig) => {
                const dec = INSTRUMENT_MAP[sig.pair]?.decimals ?? 4;
                const isBuy = sig.direction === 'BUY';
                const isSell = sig.direction === 'SELL';
                const isWait = sig.direction === 'WAIT';
                const livePrice = quotePriceMap[sig.pair] ?? (sig.marketPriceAtSignal > 0 ? sig.marketPriceAtSignal : null);
                const pips = computePips(sig, livePrice);
                const { dateStr, timeStr, relStr } = formatDateStamp(sig.createdAt);
                const isLocked = TERMINAL_STATUSES.includes(sig.status);
                const factors = extractFactors(sig);
                const isCopied = copiedId === sig.id;
                const pipLabel =
                  pips !== null ? ` (${pips >= 0 ? '+' : ''}${pips} pips)` : '';

                const statusBadgeStyle = isTpHit(sig)
                  ? {
                      borderColor: 'rgba(0, 255, 85, 0.5)',
                      backgroundColor: 'rgba(0, 255, 85, 0.08)',
                      color: 'var(--accent)',
                    }
                  : isSlHit(sig)
                    ? {
                        borderColor: 'rgba(255, 51, 79, 0.5)',
                        backgroundColor: 'rgba(255, 51, 79, 0.08)',
                        color: 'var(--negative)',
                      }
                    : isActiveSignal(sig)
                      ? {
                          borderColor: 'rgba(245, 166, 35, 0.55)',
                          backgroundColor: 'rgba(245, 166, 35, 0.08)',
                          color: '#f5a623',
                        }
                      : {
                          borderColor: 'var(--border)',
                          backgroundColor: 'var(--card)',
                          color: 'var(--text-muted)',
                        };

                return (
                  <div key={sig.id} className="terminal-card p-4 sm:p-5 space-y-4">
                    {/* Top Row: Direction Icon, Pair/Badges/Time, Status Capsule & Delete */}
                    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                      <div className="flex items-start sm:items-center gap-3.5 min-w-0">
                        <div
                          className="w-11 h-11 rounded-xl border flex items-center justify-center shrink-0"
                          style={
                            isSell
                              ? {
                                  borderColor: 'rgba(255, 51, 79, 0.45)',
                                  backgroundColor: 'rgba(255, 51, 79, 0.09)',
                                  color: 'var(--negative)',
                                }
                              : isBuy
                                ? {
                                    borderColor: 'rgba(0, 255, 85, 0.45)',
                                    backgroundColor: 'rgba(0, 255, 85, 0.09)',
                                    color: 'var(--accent)',
                                  }
                                : {
                                    borderColor: 'var(--border)',
                                    backgroundColor: 'var(--card-hover)',
                                    color: 'var(--text-muted)',
                                  }
                          }
                        >
                          {isSell ? (
                            <TrendingDown className="w-5 h-5" />
                          ) : isBuy ? (
                            <TrendingUp className="w-5 h-5" />
                          ) : (
                            <Minus className="w-5 h-5" />
                          )}
                        </div>

                        <div className="min-w-0 space-y-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <button
                              type="button"
                              onClick={() => onOpenPair(sig.pair)}
                              className="text-base sm:text-lg font-bold tracking-wide hover:underline cursor-pointer"
                              style={{ color: 'var(--text-bright)' }}
                            >
                              {sig.pair}
                            </button>

                            <span
                              className="px-2 py-0.5 rounded-md text-[10px] font-bold tracking-wider border uppercase"
                              style={
                                isSell
                                  ? {
                                      borderColor: 'rgba(255, 51, 79, 0.4)',
                                      backgroundColor: 'rgba(255, 51, 79, 0.12)',
                                      color: 'var(--negative)',
                                    }
                                  : isBuy
                                    ? {
                                        borderColor: 'rgba(0, 255, 85, 0.4)',
                                        backgroundColor: 'rgba(0, 255, 85, 0.1)',
                                        color: 'var(--accent)',
                                      }
                                    : {
                                        borderColor: 'var(--border)',
                                        backgroundColor: 'var(--card)',
                                        color: 'var(--text-muted)',
                                      }
                              }
                            >
                              {sig.direction}
                            </span>

                            <span
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold border"
                              style={{
                                borderColor: 'rgba(0, 255, 85, 0.35)',
                                backgroundColor: 'rgba(0, 255, 85, 0.08)',
                                color: 'var(--accent)',
                              }}
                            >
                              <Clock className="w-2.5 h-2.5" />
                              {sig.timeframe}
                            </span>

                            {sig.tradingStyle && (
                              <span
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold border uppercase tracking-wider"
                                style={{
                                  borderColor: 'rgba(0, 255, 85, 0.35)',
                                  backgroundColor: 'rgba(0, 255, 85, 0.06)',
                                  color: 'var(--accent)',
                                }}
                              >
                                {sig.tradingStyle}
                              </span>
                            )}

                            <span className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
                              {sig.confidenceScore}% AI Conviction
                            </span>
                          </div>

                          <div
                            className="flex items-center gap-2 flex-wrap text-[11px] tabular-nums"
                            style={{ color: 'var(--text-muted)' }}
                          >
                            <span className="inline-flex items-center gap-1">
                              <Calendar className="w-3 h-3" />
                              {dateStr}
                            </span>
                            <span>•</span>
                            <span className="inline-flex items-center gap-1 font-semibold" style={{ color: 'var(--accent)' }}>
                              <Clock className="w-3 h-3" />
                              {timeStr}
                            </span>
                            <span style={{ color: 'var(--text-muted)' }}>({relStr})</span>
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 self-start sm:self-center shrink-0">
                        <button
                          type="button"
                          disabled={isLocked}
                          onClick={() => {
                            if (isLocked) return;
                            setClosingTrade(sig);
                            setClosePriceInput(sig.closePrice > 0 ? String(sig.closePrice) : '');
                            setPnlInput(sig.profitLoss !== 0 ? String(sig.profitLoss) : '');
                            setCloseStatus(isTpHit(sig) ? sig.status : 'CLOSED');
                          }}
                          title={isLocked ? 'Outcome locked' : 'Click to update outcome'}
                          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full border text-[11px] font-bold tracking-[0.04em] whitespace-nowrap tabular-nums disabled:cursor-default cursor-pointer"
                          style={statusBadgeStyle}
                        >
                          {isTpHit(sig) ? (
                            <CheckCircle2 className="w-3.5 h-3.5" />
                          ) : isSlHit(sig) ? (
                            <XCircle className="w-3.5 h-3.5" />
                          ) : (
                            <Target className="w-3.5 h-3.5" />
                          )}
                          {isActiveSignal(sig)
                            ? `${sig.status === 'WAIT_LOG' ? 'WAIT' : 'ACTIVE'}${pipLabel}`
                            : `${sig.status.replace('_', ' ')}${sig.profitLoss !== 0 ? ` (${sig.profitLoss > 0 ? '+' : ''}${sig.profitLoss.toFixed(1)})` : ''}`}
                        </button>

                        <button
                          type="button"
                          onClick={() => handleDelete(sig.id)}
                          disabled={busyId === sig.id}
                          aria-label={`Delete ${sig.pair} scan`}
                          className="h-8 w-8 rounded-lg border flex items-center justify-center cursor-pointer disabled:opacity-50 transition-colors hover:border-red-500/40 hover:text-red-400"
                          style={{
                            borderColor: 'var(--border)',
                            color: 'var(--text-muted)',
                            backgroundColor: 'transparent',
                          }}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    {/* 4-Box Price Targets Grid */}
                    <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-3">
                      <div
                        className="rounded-xl border px-3.5 py-3 space-y-1"
                        style={{
                          borderColor: 'var(--border)',
                          backgroundColor: 'rgba(255, 255, 255, 0.02)',
                        }}
                      >
                        <div className="text-[10px] font-bold tracking-[0.08em] uppercase" style={{ color: 'var(--text-muted)' }}>
                          ENTRY PRICE
                        </div>
                        <div
                          className="text-sm sm:text-base font-bold tabular-nums leading-tight"
                          style={{ color: 'var(--text-bright)' }}
                        >
                          {isWait ? 'WAIT' : formatPrice(sig.entryPrice, dec)}
                        </div>
                        <div className="text-[11px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                          Live:{' '}
                          <span className="font-semibold" style={{ color: 'var(--text-bright)' }}>
                            {livePrice !== null ? formatPrice(livePrice, dec) : '—'}
                          </span>
                        </div>
                      </div>

                      <div
                        className="rounded-xl border px-3.5 py-3 space-y-1"
                        style={{
                          borderColor: 'rgba(0, 255, 85, 0.16)',
                          backgroundColor: 'rgba(0, 255, 85, 0.03)',
                        }}
                      >
                        <div className="text-[10px] font-bold tracking-[0.08em] uppercase" style={{ color: 'var(--accent)' }}>
                          TAKE PROFIT 1
                        </div>
                        <div
                          className="text-sm sm:text-base font-bold tabular-nums leading-tight"
                          style={{ color: 'var(--accent)' }}
                        >
                          {sig.tp1 > 0 ? formatPrice(sig.tp1, dec) : '—'}
                        </div>
                      </div>

                      <div
                        className="rounded-xl border px-3.5 py-3 space-y-1"
                        style={{
                          borderColor: 'rgba(0, 255, 85, 0.16)',
                          backgroundColor: 'rgba(0, 255, 85, 0.03)',
                        }}
                      >
                        <div className="text-[10px] font-bold tracking-[0.08em] uppercase" style={{ color: 'var(--accent)' }}>
                          TAKE PROFIT 2
                        </div>
                        <div
                          className="text-sm sm:text-base font-bold tabular-nums leading-tight"
                          style={{ color: 'var(--accent)' }}
                        >
                          {sig.tp2 > 0 ? formatPrice(sig.tp2, dec) : '—'}
                        </div>
                      </div>

                      <div
                        className="rounded-xl border px-3.5 py-3 space-y-1"
                        style={{
                          borderColor: 'rgba(255, 51, 79, 0.25)',
                          backgroundColor: 'rgba(255, 51, 79, 0.04)',
                        }}
                      >
                        <div className="text-[10px] font-bold tracking-[0.08em] uppercase" style={{ color: 'var(--negative)' }}>
                          STOP LOSS
                        </div>
                        <div
                          className="text-sm sm:text-base font-bold tabular-nums leading-tight"
                          style={{ color: 'var(--negative)' }}
                        >
                          {sig.stopLoss > 0 ? formatPrice(sig.stopLoss, dec) : '—'}
                        </div>
                      </div>
                    </div>

                    {/* Footer Row: Factors & Copy/Chart Actions */}
                    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pt-0.5">
                      <div className="flex items-center gap-2 flex-wrap text-[11px] uppercase tracking-[0.04em] min-w-0">
                        <span className="font-semibold" style={{ color: 'var(--text-muted)' }}>
                          FACTORS:
                        </span>
                        {factors.length > 0 ? (
                          factors.map((f, idx) => (
                            <span key={`${f.label}-${idx}`} className="inline-flex items-center gap-2">
                              {idx > 0 && <span style={{ color: 'var(--text-muted)' }}>•</span>}
                              <span style={{ color: 'var(--text-muted)' }}>
                                {f.label}:{' '}
                                <strong
                                  className="font-bold"
                                  style={{
                                    color:
                                      f.tone === 'bull'
                                        ? 'var(--accent)'
                                        : f.tone === 'bear'
                                          ? 'var(--negative)'
                                          : 'var(--text-bright)',
                                  }}
                                >
                                  {f.value}
                                </strong>
                              </span>
                            </span>
                          ))
                        ) : (
                          <span className="truncate max-w-md normal-case" style={{ color: 'var(--text-muted)' }}>
                            {sig.summary || 'AI market structure scan logged'}
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-2 shrink-0 self-start sm:self-auto">
                        <button
                          type="button"
                          onClick={() => handleCopySignal(sig)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-[11px] font-bold tracking-wider uppercase cursor-pointer transition-colors hover:bg-white/5"
                          style={{
                            borderColor: 'var(--border)',
                            color: isCopied ? 'var(--accent)' : 'var(--text-bright)',
                          }}
                        >
                          {isCopied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                          {isCopied ? 'COPIED' : 'COPY'}
                        </button>

                        <button
                          type="button"
                          onClick={() => onOpenPair(sig.pair)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-[11px] font-bold tracking-wider uppercase cursor-pointer transition-colors hover:bg-green-500/15"
                          style={{
                            borderColor: 'rgba(0, 255, 85, 0.35)',
                            backgroundColor: 'rgba(0, 255, 85, 0.08)',
                            color: 'var(--accent)',
                          }}
                        >
                          <TrendingUp className="w-3.5 h-3.5" />
                          CHART
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {!isAuthenticated && (
            <div className="text-center pt-1">
              <button
                type="button"
                onClick={onSignIn}
                className="inline-flex items-center gap-1.5 text-[11px] font-semibold tracking-wider cursor-pointer hover:underline"
                style={{ color: 'var(--text-muted)' }}
              >
                <LogIn className="w-3.5 h-3.5" style={{ color: 'var(--accent-2)' }} />
                Sign in with Google to save scan history permanently
              </button>
            </div>
          )}
        </div>
      )}

      {/* Clear All Confirmation Modal */}
      {confirmClearOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ backgroundColor: 'rgba(0, 0, 0, 0.85)' }}
          onClick={() => !clearingAll && setConfirmClearOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="terminal-card max-w-sm w-full p-5 space-y-4"
            style={{ borderColor: 'rgba(255, 51, 79, 0.45)' }}
          >
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-bold tracking-wider uppercase" style={{ color: 'var(--negative)' }}>
                CLEAR ALL HISTORY?
              </h2>
              <button
                type="button"
                onClick={() => setConfirmClearOpen(false)}
                className="app-btn w-8 h-8 flex items-center justify-center cursor-pointer"
                style={{ border: '1px solid var(--border)', color: 'var(--text-muted)' }}
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs leading-relaxed" style={{ color: 'var(--text-muted)' }}>
              This will permanently remove all {signals.length} logged scan{signals.length === 1 ? '' : 's'} from your history.
            </p>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setConfirmClearOpen(false)}
                disabled={clearingAll}
                className="app-btn-ghost flex-1 py-2.5 text-xs font-bold tracking-wider cursor-pointer"
              >
                CANCEL
              </button>
              <button
                type="button"
                onClick={handleConfirmClearAll}
                disabled={clearingAll}
                className="flex-1 py-2.5 rounded-xl border text-xs font-bold tracking-wider cursor-pointer disabled:opacity-60"
                style={{
                  borderColor: 'var(--negative)',
                  backgroundColor: 'rgba(255, 51, 79, 0.16)',
                  color: 'var(--negative)',
                }}
              >
                {clearingAll ? 'CLEARING...' : 'CLEAR ALL'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Update Trade Outcome Modal */}
      {closingTrade && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ backgroundColor: 'rgba(0, 0, 0, 0.85)' }}
          onClick={() => setClosingTrade(null)}
        >
          <form
            onSubmit={handleConfirmClose}
            onClick={(e) => e.stopPropagation()}
            className="terminal-card max-w-sm w-full p-5 space-y-4 accent-border-active"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-bold tracking-wider" style={{ color: 'var(--accent)' }}>
                UPDATE {closingTrade.pair}
              </h2>
              <button
                type="button"
                onClick={() => setClosingTrade(null)}
                className="app-btn w-8 h-8 flex items-center justify-center cursor-pointer"
                style={{ border: '1px solid var(--border)', color: 'var(--text-muted)' }}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <label className="block space-y-1">
              <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>TRADE STATUS</span>
              <select
                value={closeStatus}
                onChange={(e) => setCloseStatus(e.target.value as SignalStatus)}
                className="theme-input w-full h-11 px-3 text-xs font-semibold cursor-pointer"
              >
                <option value="TP1_HIT" className="bg-black">TP1 HIT (Win)</option>
                <option value="TP2_HIT" className="bg-black">TP2 HIT (Win)</option>
                <option value="TP3_HIT" className="bg-black">TP3 HIT (Win &amp; Lock)</option>
                <option value="SL_HIT" className="bg-black">SL HIT (Loss &amp; Lock)</option>
                <option value="CLOSED" className="bg-black">CLOSED (Use P/L)</option>
                <option value="INVALIDATED" className="bg-black">INVALIDATED</option>
              </select>
            </label>

            <label className="block space-y-1">
              <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>CLOSING PRICE</span>
              <input
                type="number"
                step="any"
                value={closePriceInput}
                onChange={(e) => setClosePriceInput(e.target.value)}
                placeholder="e.g. 1.06850"
                className="theme-input w-full h-11 px-3 text-xs tabular-nums"
              />
            </label>

            <label className="block space-y-1">
              <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>PROFIT / LOSS ($ or pips)</span>
              <input
                type="number"
                step="any"
                value={pnlInput}
                onChange={(e) => setPnlInput(e.target.value)}
                placeholder="e.g. 125.50 or -40.00"
                className="theme-input w-full h-11 px-3 text-xs tabular-nums"
              />
            </label>

            <button
              type="submit"
              disabled={busyId === closingTrade.id}
              className="app-btn-primary w-full py-2.5 text-xs font-bold tracking-wider cursor-pointer disabled:opacity-60"
            >
              {busyId === closingTrade.id ? 'SAVING...' : 'SAVE TRADE UPDATE'}
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
