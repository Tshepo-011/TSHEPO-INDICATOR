import { useMemo, useState } from 'react';
import { History, LogIn, RefreshCw, Trash2, X, Zap } from 'lucide-react';
import {
  INSTRUMENT_MAP,
  formatPrice,
  type SignalStatus,
} from '../shared/markets.ts';
import type { SavedSignal } from '../lib/firestoreService.ts';

interface HistoryViewProps {
  signals: SavedSignal[];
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
  onOpenPair: (symbol: string) => void;
  onOpenScanner?: () => void;
}

const TERMINAL_STATUSES: SignalStatus[] = ['TP3_HIT', 'SL_HIT', 'INVALIDATED', 'CLOSED'];

function isWinTrade(s: SavedSignal): boolean {
  if (s.status === 'TP1_HIT' || s.status === 'TP2_HIT' || s.status === 'TP3_HIT') return true;
  if (s.status === 'CLOSED' && s.profitLoss > 0) return true;
  return false;
}

function isLossTrade(s: SavedSignal): boolean {
  if (s.status === 'SL_HIT') return true;
  if (s.status === 'CLOSED' && s.profitLoss < 0) return true;
  return false;
}

export function HistoryView({
  signals,
  loading,
  isAuthenticated,
  authReady,
  onSignIn,
  onRefresh,
  onUpdateStatus,
  onDelete,
  onOpenPair,
  onOpenScanner,
}: HistoryViewProps) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [closingTrade, setClosingTrade] = useState<SavedSignal | null>(null);
  const [closePriceInput, setClosePriceInput] = useState('');
  const [pnlInput, setPnlInput] = useState('');
  const [closeStatus, setCloseStatus] = useState<SignalStatus>('CLOSED');

  const stats = useMemo(() => {
    const wins = signals.filter(isWinTrade).length;
    const losses = signals.filter(isLossTrade).length;
    const totalClosed = wins + losses;
    const winRate = totalClosed > 0 ? Math.round((wins / totalClosed) * 100) : 0;
    return { wins, losses, totalClosed, winRate };
  }, [signals]);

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
      setActionError(err instanceof Error ? err.message : 'Unable to close trade');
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
      setActionError(err instanceof Error ? err.message : 'Unable to delete trade');
    } finally {
      setBusyId(null);
    }
  };

  const showEmpty = !loading && signals.length === 0;

  return (
    <div className="space-y-5">
      {/* Header Row matching Scan History reference */}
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

        {isAuthenticated && signals.length > 0 && (
          <button
            type="button"
            onClick={onRefresh}
            disabled={loading}
            className="app-btn-ghost inline-flex items-center gap-2 px-3.5 py-2 min-h-[40px] text-xs font-semibold cursor-pointer disabled:opacity-60 self-start sm:self-auto"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            SYNC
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
      ) : showEmpty || !isAuthenticated ? (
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
            <p
              className="text-xs leading-relaxed"
              style={{ color: 'var(--text-muted)' }}
            >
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
          {/* Compact Performance Summary Strip when scans exist */}
          <div className="grid grid-cols-3 gap-3">
            <div className="terminal-card p-3.5 text-center space-y-0.5">
              <div className="text-[10px] font-bold tracking-[0.14em]" style={{ color: 'var(--text-muted)' }}>
                WINS
              </div>
              <div className="text-xl sm:text-2xl font-bold tabular-nums" style={{ color: 'var(--accent)' }}>
                {stats.wins}
              </div>
            </div>

            <div className="terminal-card p-3.5 text-center space-y-0.5">
              <div className="text-[10px] font-bold tracking-[0.14em]" style={{ color: 'var(--text-muted)' }}>
                LOSSES
              </div>
              <div className="text-xl sm:text-2xl font-bold tabular-nums" style={{ color: 'var(--negative)' }}>
                {stats.losses}
              </div>
            </div>

            <div className="terminal-card p-3.5 text-center space-y-0.5">
              <div className="text-[10px] font-bold tracking-[0.14em]" style={{ color: 'var(--text-muted)' }}>
                WIN RATE
              </div>
              <div className="text-xl sm:text-2xl font-bold tabular-nums" style={{ color: 'var(--text-bright)' }}>
                {stats.totalClosed > 0 ? `${stats.winRate}%` : '—'}
              </div>
            </div>
          </div>

          <div className="space-y-3">
            {signals.map((sig) => {
              const dec = INSTRUMENT_MAP[sig.pair]?.decimals ?? 4;
              const isLocked = TERMINAL_STATUSES.includes(sig.status);
              const hasPnl = sig.profitLoss !== 0;

              return (
                <div key={sig.id} className="terminal-card p-4 space-y-3">
                  <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                    <div className="flex items-center gap-2.5 flex-wrap">
                      <button
                        type="button"
                        onClick={() => onOpenPair(sig.pair)}
                        className="text-base font-bold hover:underline cursor-pointer"
                        style={{ color: 'var(--accent)' }}
                      >
                        {sig.pair}
                      </button>
                      <span
                        className="px-2 py-0.5 rounded text-[11px] font-bold border"
                        style={
                          sig.direction === 'BUY'
                            ? { borderColor: 'var(--accent)', color: 'var(--accent)', backgroundColor: 'var(--card-hover)' }
                            : sig.direction === 'SELL'
                              ? { borderColor: 'var(--negative)', color: 'var(--negative)', backgroundColor: 'rgba(255, 51, 79, 0.1)' }
                              : { borderColor: 'var(--border)', color: 'var(--text-muted)', backgroundColor: 'var(--card)' }
                        }
                      >
                        {sig.direction}
                      </span>
                      <span className="text-[11px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                        {sig.timeframe} · {sig.status.replace('_', ' ')} ·{' '}
                        {sig.createdAt
                          ? sig.createdAt.toLocaleString([], {
                              month: 'short',
                              day: 'numeric',
                              hour: '2-digit',
                              minute: '2-digit',
                            })
                          : 'Pending'}
                      </span>
                    </div>

                    <div className="flex items-center gap-2">
                      {!isLocked && (
                        <button
                          type="button"
                          onClick={() => {
                            setClosingTrade(sig);
                            setClosePriceInput(sig.closePrice > 0 ? String(sig.closePrice) : '');
                            setPnlInput(sig.profitLoss !== 0 ? String(sig.profitLoss) : '');
                            setCloseStatus('CLOSED');
                          }}
                          className="app-btn-ghost px-3 py-1.5 min-h-[36px] text-[11px] font-bold cursor-pointer"
                          style={{ color: 'var(--accent)' }}
                        >
                          CLOSE / UPDATE
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => handleDelete(sig.id)}
                        disabled={busyId === sig.id}
                        aria-label={`Delete ${sig.pair} scan`}
                        className="app-btn-ghost h-9 w-9 flex items-center justify-center cursor-pointer disabled:opacity-50"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  <div
                    className="grid grid-cols-2 sm:grid-cols-4 gap-3 border-t pt-2.5 text-xs tabular-nums"
                    style={{ borderColor: 'var(--border)' }}
                  >
                    <div>
                      <span className="text-[10px] block" style={{ color: 'var(--text-muted)' }}>ENTRY PRICE</span>
                      <span className="font-semibold" style={{ color: 'var(--text-bright)' }}>
                        {sig.direction === 'WAIT' ? 'WAIT' : formatPrice(sig.entryPrice, dec)}
                      </span>
                    </div>
                    <div>
                      <span className="text-[10px] block" style={{ color: 'var(--text-muted)' }}>CLOSING PRICE</span>
                      <span className="font-semibold" style={{ color: 'var(--text-bright)' }}>
                        {sig.closePrice > 0 ? formatPrice(sig.closePrice, dec) : '—'}
                      </span>
                    </div>
                    <div>
                      <span className="text-[10px] block" style={{ color: 'var(--text-muted)' }}>PROFIT / LOSS</span>
                      <span
                        className="font-bold"
                        style={{
                          color: !hasPnl
                            ? 'var(--text-muted)'
                            : sig.profitLoss > 0
                              ? 'var(--accent)'
                              : 'var(--negative)',
                        }}
                      >
                        {hasPnl ? `${sig.profitLoss > 0 ? '+' : ''}${sig.profitLoss.toFixed(2)}` : '—'}
                      </span>
                    </div>
                    <div>
                      <span className="text-[10px] block" style={{ color: 'var(--text-muted)' }}>SL / TP1</span>
                      <span style={{ color: 'var(--text-muted)' }}>
                        {sig.stopLoss > 0 ? formatPrice(sig.stopLoss, dec) : '—'} /{' '}
                        {sig.tp1 > 0 ? formatPrice(sig.tp1, dec) : '—'}
                      </span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Close Trade Modal */}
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
