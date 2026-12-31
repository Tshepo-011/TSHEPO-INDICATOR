import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Lock,
  Minus,
  Plus,
  RefreshCw,
  Send,
  ShieldCheck,
  WifiOff,
  X,
  XCircle,
} from 'lucide-react';
import { auth } from '../lib/firebase.ts';
import {
  formatPrice,
  type TradeAnalysisResult,
} from '../shared/markets.ts';

export type ExecutionStatusLabel =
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

const CLOUDFLARE_EXECUTE_URL =
  'https://tshepo-trading-bridge.tshepoclipping730.workers.dev/api/execute';

const FIXED_LOT_SIZE = 0.01;
const MIN_TRADES = 1;
const MAX_TRADES = 10;

const KNOWN_STATUSES: ExecutionStatusLabel[] = [
  'Waiting for execution',
  'Sending command',
  'Command queued',
  'MT5 connected',
  'MT5 received command',
  'Executing demo orders',
  'Partially executed',
  'Successfully executed',
  'Rejected',
  'Expired',
  'MT5 offline',
];

function sanitizeServerText(input: string): string {
  return input
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED]')
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[TOKEN REDACTED]')
    .replace(/("?(?:token|secret|password|deviceToken|bridgeSecret|authorization|apiKey)"?\s*[:=]\s*)"?[^",\s}]+"?/gi, '$1"[REDACTED]"')
    .trim()
    .slice(0, 320);
}

function sanitizeJsonForDisplay(value: unknown): string {
  try {
    return sanitizeServerText(JSON.stringify(value));
  } catch {
    return '';
  }
}

function isConfirmedMt5Execution(data: Record<string, unknown>): boolean {
  const statusStr = typeof data.status === 'string' ? data.status.toLowerCase() : '';
  const hasConfirmFlag =
    data.mt5Confirmed === true ||
    data.confirmedByMt5 === true ||
    (data.executionSource === 'mt5' && data.executed === true);
  if (hasConfirmFlag && (data.executed === true || statusStr.includes('executed'))) {
    return true;
  }
  return false;
}

function mapCloudflareStatus(
  httpStatus: number,
  ok: boolean,
  data: Record<string, unknown>
): ExecutionStatusLabel {
  const rawStatus = typeof data.status === 'string' ? data.status.trim() : '';

  if (ok) {
    if (isConfirmedMt5Execution(data)) {
      return 'Successfully executed';
    }
    if (rawStatus.toLowerCase() === 'partially executed' && Number(data.executedCount) > 0) {
      return 'Partially executed';
    }
    // Never show "Successfully executed" unless MT5 actually confirmed execution
    if (rawStatus.toLowerCase() === 'successfully executed' || rawStatus.toLowerCase() === 'executed') {
      return 'Command queued';
    }
    const matched = KNOWN_STATUSES.find((s) => s.toLowerCase() === rawStatus.toLowerCase());
    if (matched && matched !== 'Successfully executed' && matched !== 'Waiting for execution') {
      return matched;
    }
    return 'Command queued';
  }

  if (httpStatus === 503 || rawStatus.toLowerCase() === 'mt5 offline') {
    return 'MT5 offline';
  }
  if (rawStatus.toLowerCase() === 'expired') {
    return 'Expired';
  }
  return 'Rejected';
}

function buildStatusMessage(
  httpStatus: number,
  ok: boolean,
  data: Record<string, unknown>,
  rawText: string
): string {
  const backendDetailRaw =
    typeof data.message === 'string'
      ? data.message
      : typeof data.error === 'string'
        ? data.error
        : typeof data.reason === 'string'
          ? data.reason
          : rawText;
  const detail = backendDetailRaw ? sanitizeServerText(backendDetailRaw) : '';

  if (ok) {
    if (isConfirmedMt5Execution(data)) {
      return detail || `HTTP ${httpStatus} — Execution confirmed by MT5.`;
    }
    return (
      detail ||
      `HTTP ${httpStatus} — Command accepted by Cloudflare Worker. Awaiting MT5 confirmation; not marked executed.`
    );
  }

  switch (httpStatus) {
    case 401:
      return detail
        ? `HTTP 401 — Unauthorized: ${detail}`
        : 'HTTP 401 — Unauthorized: Your Firebase login token was rejected or expired. Please sign in again.';
    case 403:
      return detail
        ? `HTTP 403 — Forbidden: ${detail}`
        : 'HTTP 403 — Forbidden: Your account is not authorized to execute trades on the bridge.';
    case 400:
      return detail
        ? `HTTP 400 — Bad Request: ${detail}`
        : 'HTTP 400 — Bad Request: The backend rejected the submitted trade parameters.';
    case 423:
      return detail
        ? `HTTP 423 — Trading Locked: ${detail}`
        : 'HTTP 423 — Trading Locked: Execution is currently disabled on the Cloudflare Worker. No order was placed.';
    default:
      return detail
        ? `HTTP ${httpStatus} — ${detail}`
        : `Cloudflare Worker returned HTTP ${httpStatus}. No order was executed.`;
  }
}

interface BridgeStatus {
  reachable: boolean;
  service: string;
  status: string;
  database: string;
  trading: string;
  mt5Connected: boolean | null;
  mt5AccountMode: string | null;
  demoOnly: boolean;
  bridgeSecretConfigured: boolean;
  checkedAt: string;
  error?: string;
}

interface ExecutionResult {
  requestId: string;
  status: ExecutionStatusLabel;
  message: string;
  httpStatus?: number;
  rawResponse?: string;
  executedCount?: number;
  updatedAt?: string;
}

interface ExecutionPanelProps {
  analysis: TradeAnalysisResult;
  decimals: number;
  isAuthenticated: boolean;
  onRequireAuth: () => void;
}

function makeClientRequestId(): string {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 12)
      : Math.random().toString(36).slice(2, 14);
  return `req_${Date.now()}_${rand}`;
}

function getStatusVisual(status: ExecutionStatusLabel): {
  color: string;
  border: string;
  bg: string;
  icon: typeof CheckCircle2;
} {
  switch (status) {
    case 'Successfully executed':
    case 'MT5 connected':
      return {
        color: 'var(--accent)',
        border: 'var(--accent)',
        bg: 'rgba(0, 255, 85, 0.1)',
        icon: CheckCircle2,
      };
    case 'Command queued':
    case 'MT5 received command':
    case 'Executing demo orders':
    case 'Sending command':
    case 'Partially executed':
      return {
        color: '#f5a623',
        border: 'rgba(245, 166, 35, 0.55)',
        bg: 'rgba(245, 166, 35, 0.1)',
        icon: Clock,
      };
    case 'Rejected':
    case 'Expired':
      return {
        color: 'var(--negative)',
        border: 'rgba(255, 51, 79, 0.5)',
        bg: 'rgba(255, 51, 79, 0.1)',
        icon: XCircle,
      };
    case 'MT5 offline':
      return {
        color: 'var(--negative)',
        border: 'rgba(255, 51, 79, 0.45)',
        bg: 'rgba(255, 51, 79, 0.08)',
        icon: WifiOff,
      };
    default:
      return {
        color: 'var(--text-muted)',
        border: 'var(--border)',
        bg: 'var(--bg)',
        icon: ShieldCheck,
      };
  }
}

export function ExecutionPanel({
  analysis,
  decimals,
  isAuthenticated,
  onRequireAuth,
}: ExecutionPanelProps) {
  const [tradesCount, setTradesCount] = useState<number>(1);
  const [confirmOpen, setConfirmOpen] = useState<boolean>(false);
  const [pendingRequestId, setPendingRequestId] = useState<string>('');
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [bridgeStatus, setBridgeStatus] = useState<BridgeStatus | null>(null);
  const [bridgeLoading, setBridgeLoading] = useState<boolean>(false);
  const [execution, setExecution] = useState<ExecutionResult>({
    requestId: '',
    status: 'Waiting for execution',
    message: 'Review levels and choose 1 to 10 demo orders before executing.',
  });

  const totalVolume = Number((tradesCount * FIXED_LOT_SIZE).toFixed(2));
  const isBuy = analysis.decision === 'BUY';

  const loadBridgeStatus = useCallback(async () => {
    setBridgeLoading(true);
    try {
      const res = await fetch('/api/bridge/status');
      const contentType = res.headers.get('content-type') || '';
      if (contentType.includes('application/json')) {
        const data = (await res.json()) as BridgeStatus;
        setBridgeStatus(data);
      }
    } catch {
      setBridgeStatus(null);
    } finally {
      setBridgeLoading(false);
    }
  }, []);

  useEffect(() => {
    loadBridgeStatus();
  }, [loadBridgeStatus]);

  // Reset execution panel whenever a new scanner signal arrives
  useEffect(() => {
    setConfirmOpen(false);
    setPendingRequestId('');
    setSubmitting(false);
    setExecution({
      requestId: '',
      status: 'Waiting for execution',
      message: 'Review levels and choose 1 to 10 demo orders before executing.',
    });
  }, [analysis.analyzedAt, analysis.pair, analysis.timeframe]);

  const handleOpenConfirm = () => {
    if (!isAuthenticated) {
      onRequireAuth();
      return;
    }
    if (analysis.decision !== 'BUY' && analysis.decision !== 'SELL') return;
    setPendingRequestId(makeClientRequestId());
    setConfirmOpen(true);
  };

  const handleConfirmExecute = async () => {
    if (!auth.currentUser || !pendingRequestId) {
      setConfirmOpen(false);
      onRequireAuth();
      return;
    }

    setConfirmOpen(false);
    setSubmitting(true);
    setExecution({
      requestId: pendingRequestId,
      status: 'Sending command',
      message: 'Authenticating session and sending command to Cloudflare Worker...',
    });

    try {
      // Always request a fresh Firebase ID token; never log or render it.
      const idToken = await auth.currentUser.getIdToken(true);

      // Do not send lotSize — the backend enforces the fixed 0.01 lot size.
      const payload = {
        symbol: analysis.pair,
        direction: analysis.decision,
        entry: analysis.entryPrice,
        stopLoss: analysis.stopLoss,
        takeProfit: analysis.tp1,
        timeframe: analysis.timeframe,
        numberOfTrades: tradesCount,
      };

      const res = await fetch(CLOUDFLARE_EXECUTE_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify(payload),
      });

      const rawText = await res.text();
      let data: Record<string, unknown> = {};
      if (rawText) {
        try {
          const parsed = JSON.parse(rawText);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            data = parsed as Record<string, unknown>;
          }
        } catch {
          // Response body was plain text, handled via rawText below
        }
      }

      const returnedId =
        typeof data.requestId === 'string' && data.requestId
          ? data.requestId
          : typeof data.id === 'string' && data.id
            ? data.id
            : typeof data.commandId === 'string' && data.commandId
              ? data.commandId
              : pendingRequestId;

      const status = mapCloudflareStatus(res.status, res.ok, data);
      const message = buildStatusMessage(res.status, res.ok, data, rawText);
      const rawDisplay =
        Object.keys(data).length > 0
          ? sanitizeJsonForDisplay(data)
          : sanitizeServerText(rawText);

      setExecution({
        requestId: returnedId,
        status,
        message,
        httpStatus: res.status,
        rawResponse: rawDisplay || undefined,
        executedCount: typeof data.executedCount === 'number' ? data.executedCount : undefined,
        updatedAt: typeof data.updatedAt === 'string' ? data.updatedAt : new Date().toISOString(),
      });
    } catch (err) {
      const errText = err instanceof Error ? err.message : 'Network error';
      const isNetworkOrCors =
        err instanceof TypeError || /failed to fetch|networkerror|load failed/i.test(errText);
      setExecution({
        requestId: pendingRequestId,
        status: 'MT5 offline',
        message: isNetworkOrCors
          ? 'Network error: Unable to reach the Cloudflare Worker. Check your internet connection or verify this site origin is allowed by Worker CORS headers.'
          : `Request failed: ${sanitizeServerText(errText)}`,
        updatedAt: new Date().toISOString(),
      });
    } finally {
      setSubmitting(false);
    }
  };

  const statusMeta = getStatusVisual(execution.status);
  const StatusIcon = statusMeta.icon;

  const bridgeBadgeLabel = !bridgeStatus
    ? bridgeLoading
      ? 'CHECKING BRIDGE...'
      : 'BRIDGE UNKNOWN'
    : !bridgeStatus.reachable
      ? 'MT5 OFFLINE'
      : bridgeStatus.trading === 'disabled'
        ? 'TRADING DISABLED'
        : bridgeStatus.mt5Connected
          ? 'MT5 CONNECTED'
          : 'BRIDGE ONLINE';

  const bridgeBadgeColor =
    bridgeStatus?.reachable && bridgeStatus.trading !== 'disabled' && bridgeStatus.mt5Connected
      ? 'var(--accent)'
      : bridgeStatus?.reachable
        ? '#f5a623'
        : 'var(--negative)';

  return (
    <div className="terminal-card p-4 sm:p-5 space-y-4">
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 border-b pb-3" style={{ borderColor: 'var(--border)' }}>
        <div className="flex items-center gap-2.5 flex-wrap">
          <Send className="w-4 h-4 shrink-0" style={{ color: 'var(--accent)' }} />
          <h2 className="text-xs sm:text-sm font-bold tracking-[0.12em] uppercase" style={{ color: 'var(--accent)' }}>
            EXECUTION
          </h2>
          <span
            className="px-2 py-0.5 rounded-md border text-[10px] font-bold tracking-wider"
            style={{
              borderColor: 'var(--border-bright)',
              backgroundColor: 'rgba(0, 255, 85, 0.08)',
              color: 'var(--accent)',
            }}
          >
            DEMO ONLY
          </span>
        </div>

        <button
          type="button"
          onClick={loadBridgeStatus}
          disabled={bridgeLoading}
          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-[10px] font-bold tracking-wider cursor-pointer disabled:opacity-60"
          style={{
            borderColor: bridgeBadgeColor,
            color: bridgeBadgeColor,
            backgroundColor: 'var(--bg)',
          }}
        >
          <RefreshCw className={`w-3 h-3 ${bridgeLoading ? 'animate-spin' : ''}`} />
          {bridgeBadgeLabel}
        </button>
      </div>

      {/* Signal Execution Details Grid */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
        <div className="rounded-xl border px-3 py-2.5 space-y-0.5" style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)' }}>
          <div className="text-[9px] tracking-[0.12em]" style={{ color: 'var(--text-muted)' }}>SYMBOL</div>
          <div className="text-xs sm:text-sm font-bold" style={{ color: 'var(--text-bright)' }}>{analysis.pair}</div>
        </div>
        <div className="rounded-xl border px-3 py-2.5 space-y-0.5" style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)' }}>
          <div className="text-[9px] tracking-[0.12em]" style={{ color: 'var(--text-muted)' }}>DIRECTION</div>
          <div className="text-xs sm:text-sm font-bold" style={{ color: isBuy ? 'var(--accent)' : 'var(--negative)' }}>
            {analysis.decision}
          </div>
        </div>
        <div className="rounded-xl border px-3 py-2.5 space-y-0.5" style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)' }}>
          <div className="text-[9px] tracking-[0.12em]" style={{ color: 'var(--text-muted)' }}>ENTRY</div>
          <div className="text-xs sm:text-sm font-bold tabular-nums" style={{ color: 'var(--text-bright)' }}>
            {formatPrice(analysis.entryPrice, decimals)}
          </div>
        </div>
        <div className="rounded-xl border px-3 py-2.5 space-y-0.5" style={{ backgroundColor: 'rgba(122, 16, 32, 0.16)', borderColor: '#7A1F2B' }}>
          <div className="text-[9px] tracking-[0.12em]" style={{ color: '#FF6B7E' }}>STOP LOSS</div>
          <div className="text-xs sm:text-sm font-bold tabular-nums" style={{ color: '#FF8A99' }}>
            {formatPrice(analysis.stopLoss, decimals)}
          </div>
        </div>
        <div className="rounded-xl border px-3 py-2.5 space-y-0.5" style={{ backgroundColor: 'rgba(0, 80, 32, 0.14)', borderColor: 'var(--border-bright)' }}>
          <div className="text-[9px] tracking-[0.12em]" style={{ color: 'var(--accent-2)' }}>TAKE PROFIT</div>
          <div className="text-xs sm:text-sm font-bold tabular-nums" style={{ color: 'var(--accent)' }}>
            {formatPrice(analysis.tp1, decimals)}
          </div>
        </div>
        <div className="rounded-xl border px-3 py-2.5 space-y-0.5" style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)' }}>
          <div className="text-[9px] tracking-[0.12em]" style={{ color: 'var(--text-muted)' }}>TIMEFRAME</div>
          <div className="text-xs sm:text-sm font-bold" style={{ color: 'var(--accent)' }}>{analysis.timeframe}</div>
        </div>
      </div>

      {/* Trade Quantity, Fixed Lot Size & Total Volume */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="rounded-xl border px-3.5 py-3 space-y-2" style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)' }}>
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-bold tracking-[0.1em]" style={{ color: 'var(--text-muted)' }}>
              NUMBER OF TRADES
            </span>
            <span className="text-[10px]" style={{ color: 'var(--text-dim)' }}>1–10</span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setTradesCount((c) => Math.max(MIN_TRADES, c - 1))}
              disabled={tradesCount <= MIN_TRADES || submitting}
              aria-label="Decrease trades"
              className="app-btn-ghost w-9 h-9 flex items-center justify-center cursor-pointer disabled:opacity-40"
            >
              <Minus className="w-4 h-4" />
            </button>
            <select
              value={tradesCount}
              onChange={(e) => setTradesCount(Math.max(MIN_TRADES, Math.min(MAX_TRADES, Number(e.target.value) || 1)))}
              aria-label="Number of trades"
              className="bg-transparent text-center text-base font-bold tabular-nums cursor-pointer focus:outline-none px-2"
              style={{ color: 'var(--accent)' }}
            >
              {Array.from({ length: MAX_TRADES }, (_, idx) => idx + 1).map((n) => (
                <option key={n} value={n} className="bg-black text-white">
                  {n} {n === 1 ? 'trade' : 'trades'}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => setTradesCount((c) => Math.min(MAX_TRADES, c + 1))}
              disabled={tradesCount >= MAX_TRADES || submitting}
              aria-label="Increase trades"
              className="app-btn-ghost w-9 h-9 flex items-center justify-center cursor-pointer disabled:opacity-40"
            >
              <Plus className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="rounded-xl border px-3.5 py-3 flex flex-col justify-between" style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)' }}>
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-bold tracking-[0.1em]" style={{ color: 'var(--text-muted)' }}>
              LOT SIZE / TRADE
            </span>
            <Lock className="w-3 h-3" style={{ color: 'var(--text-dim)' }} />
          </div>
          <div className="text-lg font-bold tabular-nums" style={{ color: 'var(--text-bright)' }}>
            0.01 <span className="text-[11px] font-normal" style={{ color: 'var(--text-muted)' }}>fixed</span>
          </div>
        </div>

        <div className="rounded-xl border px-3.5 py-3 flex flex-col justify-between" style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border-bright)' }}>
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-bold tracking-[0.1em]" style={{ color: 'var(--text-muted)' }}>
              TOTAL VOLUME
            </span>
            <span className="text-[10px]" style={{ color: 'var(--text-dim)' }}>MAX 0.10</span>
          </div>
          <div className="text-lg font-bold tabular-nums" style={{ color: 'var(--accent)' }}>
            {totalVolume.toFixed(2)} <span className="text-[11px] font-normal" style={{ color: 'var(--text-muted)' }}>lots</span>
          </div>
        </div>
      </div>

      {/* Execute Button (Protected by Auth) */}
      {isAuthenticated ? (
        <button
          type="button"
          onClick={handleOpenConfirm}
          disabled={submitting}
          className="app-btn-primary w-full h-12 px-5 inline-flex items-center justify-center gap-2 text-xs sm:text-sm font-bold tracking-[0.1em] uppercase cursor-pointer disabled:opacity-60"
        >
          {submitting ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
          {submitting
            ? 'SENDING DEMO COMMAND...'
            : `EXECUTE ${tradesCount} × 0.01 ${analysis.decision} ${analysis.pair} (DEMO)`}
        </button>
      ) : (
        <button
          type="button"
          onClick={onRequireAuth}
          className="app-btn-ghost w-full h-12 px-5 inline-flex items-center justify-center gap-2 text-xs font-bold tracking-[0.1em] uppercase cursor-pointer"
          style={{ borderColor: 'var(--accent)', color: 'var(--accent)' }}
        >
          <Lock className="w-4 h-4" />
          SIGN IN TO EXECUTE DEMO TRADES
        </button>
      )}

      {/* Execution Status Panel */}
      <div
        className="rounded-xl border p-3.5 space-y-2"
        style={{ borderColor: statusMeta.border, backgroundColor: statusMeta.bg }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 flex-wrap">
            <StatusIcon className="w-4 h-4 shrink-0" style={{ color: statusMeta.color }} />
            <span className="text-xs font-bold tracking-wider uppercase" style={{ color: statusMeta.color }}>
              {execution.status}
            </span>
            {typeof execution.httpStatus === 'number' && (
              <span
                className="px-1.5 py-0.5 rounded border text-[10px] font-mono font-bold tabular-nums"
                style={{
                  borderColor: statusMeta.border,
                  color: statusMeta.color,
                  backgroundColor: 'var(--bg)',
                }}
              >
                HTTP {execution.httpStatus}
              </span>
            )}
          </div>
          {execution.requestId && (
            <span className="text-[10px] font-mono tabular-nums" style={{ color: 'var(--text-muted)' }}>
              ID: {execution.requestId}
            </span>
          )}
        </div>
        <p className="text-[11px] font-sans leading-relaxed" style={{ color: 'var(--text-bright)' }}>
          {execution.message}
        </p>
        {execution.rawResponse && (
          <div
            className="rounded-lg border px-2.5 py-1.5 text-[10px] font-mono break-all"
            style={{
              backgroundColor: 'var(--bg)',
              borderColor: 'var(--border)',
              color: 'var(--text-muted)',
            }}
          >
            Response: {execution.rawResponse}
          </div>
        )}
        {execution.executedCount !== undefined && execution.executedCount > 0 && (
          <div className="text-[10px] font-bold tracking-wider" style={{ color: 'var(--accent)' }}>
            DEMO ORDERS FILLED: {execution.executedCount} / {tradesCount}
          </div>
        )}
      </div>

      {/* Confirmation Modal */}
      {confirmOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ backgroundColor: 'rgba(0, 0, 0, 0.86)' }}
          onClick={() => setConfirmOpen(false)}
        >
          <div
            className="terminal-card max-w-md w-full p-5 space-y-4 accent-border-active"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <AlertTriangle className="w-5 h-5" style={{ color: 'var(--accent)' }} />
                <h3 className="text-sm font-bold tracking-wider uppercase" style={{ color: 'var(--accent)' }}>
                  CONFIRM DEMO EXECUTION
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setConfirmOpen(false)}
                aria-label="Cancel execution confirmation"
                className="app-btn w-8 h-8 flex items-center justify-center cursor-pointer"
                style={{ border: '1px solid var(--border)', color: 'var(--text-muted)' }}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="rounded-xl border p-3.5 space-y-2 text-xs tabular-nums" style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)' }}>
              <div className="flex justify-between">
                <span style={{ color: 'var(--text-muted)' }}>Account Mode</span>
                <span className="font-bold" style={{ color: 'var(--accent)' }}>HEADWAY MT5 DEMO ONLY</span>
              </div>
              <div className="flex justify-between">
                <span style={{ color: 'var(--text-muted)' }}>Symbol &amp; Direction</span>
                <span className="font-bold" style={{ color: isBuy ? 'var(--accent)' : 'var(--negative)' }}>
                  {analysis.pair} · {analysis.decision} ({analysis.timeframe})
                </span>
              </div>
              <div className="flex justify-between">
                <span style={{ color: 'var(--text-muted)' }}>Entry / SL / TP</span>
                <span style={{ color: 'var(--text-bright)' }}>
                  {formatPrice(analysis.entryPrice, decimals)} / {formatPrice(analysis.stopLoss, decimals)} / {formatPrice(analysis.tp1, decimals)}
                </span>
              </div>
              <div className="flex justify-between">
                <span style={{ color: 'var(--text-muted)' }}>Orders &amp; Volume</span>
                <span className="font-bold" style={{ color: 'var(--text-bright)' }}>
                  {tradesCount} × 0.01 = {totalVolume.toFixed(2)} lots
                </span>
              </div>
              <div className="flex justify-between border-t pt-2" style={{ borderColor: 'var(--border)' }}>
                <span style={{ color: 'var(--text-muted)' }}>Request ID</span>
                <span className="font-mono text-[10px]" style={{ color: 'var(--text-muted)' }}>{pendingRequestId}</span>
              </div>
            </div>

            <p className="text-[11px] font-sans leading-relaxed" style={{ color: 'var(--text-muted)' }}>
              This submits your validated command to the secure Cloudflare bridge. Orders are only placed if your Headway MT5 demo account is connected and verified as DEMO.
            </p>

            <div className="flex gap-2.5">
              <button
                type="button"
                onClick={() => setConfirmOpen(false)}
                className="app-btn-ghost flex-1 py-2.5 text-xs font-bold tracking-wider cursor-pointer"
              >
                CANCEL
              </button>
              <button
                type="button"
                onClick={handleConfirmExecute}
                className="app-btn-primary flex-1 py-2.5 text-xs font-bold tracking-wider cursor-pointer"
              >
                CONFIRM &amp; SEND
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
