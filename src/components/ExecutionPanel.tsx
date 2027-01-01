import { useCallback, useEffect, useRef, useState } from 'react';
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
  | 'WAITING FOR COMMAND'
  | 'VALIDATING SIGNAL'
  | 'AUTHENTICATING USER'
  | 'SENDING REQUEST'
  | 'WAITING FOR MT5'
  | 'DRY-RUN RECEIVED'
  | 'DRY-RUN VALIDATED'
  | 'EXPIRED'
  | 'REJECTED'
  | 'CONNECTION ERROR';

const CLOUDFLARE_EXECUTE_URL =
  'https://tshepo-trading-bridge.tshepoclipping730.workers.dev/api/execute';

const FIXED_LOT_SIZE = 0.01;
const MIN_TRADES = 1;
const MAX_TRADES = 10;
const SIGNAL_MAX_AGE_MS = 5 * 60 * 1000; // 5 minutes

function sanitizeServerText(input: string): string {
  return input
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED]')
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[TOKEN REDACTED]')
    .replace(
      /("?(?:token|secret|password|deviceToken|bridgeSecret|authorization|apiKey|idToken)"?\s*[:=]\s*)"?[^",\s}]+"?/gi,
      '$1"[REDACTED]"'
    )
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

function makeIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `idem_${crypto.randomUUID()}`;
  }
  const rand = Math.random().toString(36).slice(2, 12);
  return `idem_${Date.now()}_${rand}`;
}

function validateSignalForDryRun(
  analysis: TradeAnalysisResult,
  tradesCount: number
): { ok: true } | { ok: false; status: 'REJECTED' | 'EXPIRED'; message: string } {
  if (analysis.decision !== 'BUY' && analysis.decision !== 'SELL') {
    return {
      ok: false,
      status: 'REJECTED',
      message: 'Signal direction must be BUY or SELL.',
    };
  }
  if (!analysis.pair || !analysis.timeframe) {
    return {
      ok: false,
      status: 'REJECTED',
      message: 'Signal is missing symbol or timeframe.',
    };
  }
  if (!Number.isInteger(tradesCount) || tradesCount < MIN_TRADES || tradesCount > MAX_TRADES) {
    return {
      ok: false,
      status: 'REJECTED',
      message: 'Number of trades must be between 1 and 10.',
    };
  }
  const { entryPrice, stopLoss, tp1 } = analysis;
  if (
    !Number.isFinite(entryPrice) ||
    !Number.isFinite(stopLoss) ||
    !Number.isFinite(tp1) ||
    entryPrice <= 0 ||
    stopLoss <= 0 ||
    tp1 <= 0
  ) {
    return {
      ok: false,
      status: 'REJECTED',
      message: 'Signal contains invalid entry, stop loss, or take profit values.',
    };
  }
  if (analysis.decision === 'BUY' && !(stopLoss < entryPrice && entryPrice < tp1)) {
    return {
      ok: false,
      status: 'REJECTED',
      message: 'Invalid BUY levels: Stop Loss must be below Entry and Take Profit above Entry.',
    };
  }
  if (analysis.decision === 'SELL' && !(tp1 < entryPrice && entryPrice < stopLoss)) {
    return {
      ok: false,
      status: 'REJECTED',
      message: 'Invalid SELL levels: Take Profit must be below Entry and Stop Loss above Entry.',
    };
  }
  if (analysis.analyzedAt) {
    const ts = Date.parse(analysis.analyzedAt);
    if (Number.isFinite(ts) && Date.now() - ts > SIGNAL_MAX_AGE_MS) {
      return {
        ok: false,
        status: 'EXPIRED',
        message:
          'This signal is older than 5 minutes and has expired. Expired commands are never queued or executed — run a fresh scan first.',
      };
    }
  }
  return { ok: true };
}

function mapCloudflareStatus(
  httpStatus: number,
  ok: boolean,
  data: Record<string, unknown>
): ExecutionStatusLabel {
  const rawStatus =
    typeof data.status === 'string'
      ? data.status.trim().toUpperCase().replace(/_/g, ' ')
      : '';
  const rawLower = rawStatus.toLowerCase();

  if (ok) {
    // Strictly dry-run statuses only — never show EXECUTED / SUCCESSFUL TRADE.
    if (rawLower.includes('expired')) return 'EXPIRED';
    if (rawLower.includes('reject') || rawLower.includes('invalid')) return 'REJECTED';
    if (rawLower.includes('dry-run validated') || rawLower.includes('dry run validated') || rawLower === 'validated') {
      return 'DRY-RUN VALIDATED';
    }
    if (rawLower.includes('dry-run received') || rawLower.includes('dry run received') || rawLower === 'received') {
      return 'DRY-RUN RECEIVED';
    }
    return 'WAITING FOR MT5';
  }

  if (httpStatus === 500 || httpStatus === 503 || httpStatus === 502 || httpStatus === 504) {
    return 'CONNECTION ERROR';
  }
  if (rawLower.includes('expired')) {
    return 'EXPIRED';
  }
  if (httpStatus === 400 || httpStatus === 401 || httpStatus === 403 || httpStatus === 423) {
    return 'REJECTED';
  }
  return 'REJECTED';
}

function buildStatusMessage(
  httpStatus: number,
  ok: boolean,
  status: ExecutionStatusLabel,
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
  const mt5OfflineFlag =
    data.mt5Connected === false ||
    data.mt5Offline === true ||
    /offline|not connected/i.test(detail);

  if (ok) {
    if (mt5OfflineFlag) {
      return detail
        ? `MT5 is offline — command was not received by MT5. (${detail})`
        : 'MT5 is offline — command was not received by MT5. Expired commands will not execute after reconnection.';
    }
    if (status === 'DRY-RUN VALIDATED') {
      return detail
        ? `${detail} (Dry-run validation only — no order was placed.)`
        : `HTTP ${httpStatus} — Dry-run command validated by MT5 TshepoBridgeConnector EA. No trade was opened.`;
    }
    if (status === 'DRY-RUN RECEIVED') {
      return detail
        ? `${detail} (Dry-run received — no order was placed.)`
        : `HTTP ${httpStatus} — Dry-run command received by MT5. Awaiting validation; no trade was opened.`;
    }
    if (status === 'EXPIRED') {
      return detail || `HTTP ${httpStatus} — Command expired and will not execute after reconnection.`;
    }
    if (status === 'REJECTED') {
      return detail || `HTTP ${httpStatus} — Command was rejected by the bridge. No order was placed.`;
    }
    return detail
      ? `HTTP ${httpStatus} — ${detail} (No order was placed; awaiting MT5 TshepoBridgeConnector EA.)`
      : `HTTP ${httpStatus} — Command queued at Cloudflare Worker. Waiting for MT5 TshepoBridgeConnector EA (dry-run only; no trade opened).`;
  }

  switch (httpStatus) {
    case 400:
      return detail
        ? `HTTP 400 — Invalid trading request: ${detail}`
        : 'HTTP 400 — Invalid trading request: The bridge rejected the submitted parameters.';
    case 401:
      return detail
        ? `HTTP 401 — Login or authentication problem: ${detail}`
        : 'HTTP 401 — Login or authentication problem: Your Firebase session token was rejected or expired. Sign in again and retry.';
    case 403:
      return detail
        ? `HTTP 403 — Account or device not authorized: ${detail}`
        : 'HTTP 403 — Account or device not authorized to send commands to this bridge.';
    case 423:
      return detail
        ? `HTTP 423 — Execution currently disabled: ${detail}`
        : 'HTTP 423 — Execution currently disabled on the Cloudflare Worker. No command was queued or placed.';
    case 500:
    case 503:
      return detail
        ? `HTTP ${httpStatus} — Server temporarily unavailable: ${detail}`
        : `HTTP ${httpStatus} — Server temporarily unavailable. You can safely retry using the same idempotency key.`;
    default:
      return detail
        ? `HTTP ${httpStatus} — ${detail}`
        : `Cloudflare Worker returned HTTP ${httpStatus}. Command was not executed.`;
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
  updatedAt?: string;
}

interface ExecutionPanelProps {
  analysis: TradeAnalysisResult;
  decimals: number;
  isAuthenticated: boolean;
  onRequireAuth: () => void;
}

function getStatusVisual(status: ExecutionStatusLabel): {
  color: string;
  border: string;
  bg: string;
  icon: typeof CheckCircle2;
} {
  switch (status) {
    case 'DRY-RUN VALIDATED':
      return {
        color: 'var(--accent)',
        border: 'var(--accent)',
        bg: 'rgba(0, 255, 85, 0.1)',
        icon: CheckCircle2,
      };
    case 'DRY-RUN RECEIVED':
    case 'WAITING FOR MT5':
    case 'VALIDATING SIGNAL':
    case 'AUTHENTICATING USER':
    case 'SENDING REQUEST':
      return {
        color: '#f5a623',
        border: 'rgba(245, 166, 35, 0.55)',
        bg: 'rgba(245, 166, 35, 0.1)',
        icon: Clock,
      };
    case 'REJECTED':
    case 'EXPIRED':
      return {
        color: 'var(--negative)',
        border: 'rgba(255, 51, 79, 0.5)',
        bg: 'rgba(255, 51, 79, 0.1)',
        icon: XCircle,
      };
    case 'CONNECTION ERROR':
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
  const [pendingIdempotencyKey, setPendingIdempotencyKey] = useState<string>('');
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [canRetrySameKey, setCanRetrySameKey] = useState<boolean>(false);
  const [bridgeStatus, setBridgeStatus] = useState<BridgeStatus | null>(null);
  const [bridgeLoading, setBridgeLoading] = useState<boolean>(false);
  const [execution, setExecution] = useState<ExecutionResult>({
    requestId: '',
    status: 'WAITING FOR COMMAND',
    message: 'Demo dry-run queue only. Review levels and select 1 to 10 trades before sending.',
  });

  // Preserve the idempotency key per user submission so retries never create duplicates.
  const idempotencyKeyRef = useRef<string>('');
  const idempotencyFingerprintRef = useRef<string>('');
  const keyWasRejectedRef = useRef<boolean>(false);

  const totalVolume = Number((tradesCount * FIXED_LOT_SIZE).toFixed(2));
  const isBuy = analysis.decision === 'BUY';

  const [confirmSnapshot, setConfirmSnapshot] = useState<{
    entryPrice: number;
    stopLoss: number;
    tp1: number;
  } | null>(null);

  const submissionFingerprint = [
    analysis.pair,
    analysis.timeframe,
    analysis.decision,
    tradesCount,
    analysis.analyzedAt || '',
  ].join('|');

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

  // Reset execution panel and idempotency key whenever a new scanner signal arrives
  useEffect(() => {
    idempotencyKeyRef.current = '';
    idempotencyFingerprintRef.current = '';
    keyWasRejectedRef.current = false;
    setConfirmOpen(false);
    setConfirmSnapshot(null);
    setPendingIdempotencyKey('');
    setSubmitting(false);
    setCanRetrySameKey(false);
    setExecution({
      requestId: '',
      status: 'WAITING FOR COMMAND',
      message: 'Demo dry-run queue only. Review levels and select 1 to 10 trades before sending.',
    });
  }, [analysis.analyzedAt, analysis.pair, analysis.timeframe]);

  const getOrCreateIdempotencyKey = (): string => {
    const sameSubmission =
      Boolean(idempotencyKeyRef.current) &&
      idempotencyFingerprintRef.current === submissionFingerprint;

    // Reuse the existing key on retries or unchanged submissions unless the
    // backend definitively rejected the previous submission.
    if (sameSubmission && !keyWasRejectedRef.current) {
      return idempotencyKeyRef.current;
    }

    const freshKey = makeIdempotencyKey();
    idempotencyKeyRef.current = freshKey;
    idempotencyFingerprintRef.current = submissionFingerprint;
    keyWasRejectedRef.current = false;
    return freshKey;
  };

  const handleOpenConfirm = () => {
    if (!isAuthenticated) {
      onRequireAuth();
      return;
    }
    const validation = validateSignalForDryRun(analysis, tradesCount);
    if (!validation.ok) {
      setExecution({
        requestId: '',
        status: validation.status,
        message: validation.message,
        updatedAt: new Date().toISOString(),
      });
      return;
    }
    const key = getOrCreateIdempotencyKey();
    setPendingIdempotencyKey(key);
    setConfirmSnapshot({
      entryPrice: analysis.entryPrice,
      stopLoss: analysis.stopLoss,
      tp1: analysis.tp1,
    });
    setConfirmOpen(true);
  };

  const submitCommand = async (
    idempotencyKey: string,
    overrideLevels?: { entryPrice: number; stopLoss: number; tp1: number }
  ) => {
    const activeLevels = overrideLevels ?? {
      entryPrice: analysis.entryPrice,
      stopLoss: analysis.stopLoss,
      tp1: analysis.tp1,
    };
    const effectiveAnalysis: TradeAnalysisResult = {
      ...analysis,
      entryPrice: activeLevels.entryPrice,
      stopLoss: activeLevels.stopLoss,
      tp1: activeLevels.tp1,
    };
    setConfirmOpen(false);
    setSubmitting(true);
    setCanRetrySameKey(false);

    // 1. VALIDATING SIGNAL
    setExecution({
      requestId: idempotencyKey,
      status: 'VALIDATING SIGNAL',
      message: 'Checking symbol, direction, price geometry, trade count (1–10), and expiry...',
    });

    const validation = validateSignalForDryRun(effectiveAnalysis, tradesCount);
    if (!validation.ok) {
      keyWasRejectedRef.current = true;
      setExecution({
        requestId: idempotencyKey,
        status: validation.status,
        message: validation.message,
        updatedAt: new Date().toISOString(),
      });
      setSubmitting(false);
      return;
    }

    // 2. AUTHENTICATING USER
    if (!auth.currentUser) {
      setSubmitting(false);
      onRequireAuth();
      return;
    }

    setExecution({
      requestId: idempotencyKey,
      status: 'AUTHENTICATING USER',
      message: 'Refreshing Firebase authentication session securely...',
    });

    let idToken: string;
    try {
      // Never log or expose the Firebase ID token in UI, state, or console.
      idToken = await auth.currentUser.getIdToken(true);
    } catch {
      keyWasRejectedRef.current = true;
      setExecution({
        requestId: idempotencyKey,
        status: 'REJECTED',
        message: 'Login or authentication problem: Unable to refresh your Firebase session. Please sign in again.',
        updatedAt: new Date().toISOString(),
      });
      setSubmitting(false);
      return;
    }

    // 3. SENDING REQUEST
    setExecution({
      requestId: idempotencyKey,
      status: 'SENDING REQUEST',
      message: 'Sending demo dry-run command to Cloudflare Worker queue...',
    });

    try {
      // Never send lotSize — the backend enforces the fixed 0.01 lot size per trade.
      const payload = {
        symbol: effectiveAnalysis.pair,
        direction: effectiveAnalysis.decision,
        entry: effectiveAnalysis.entryPrice,
        stopLoss: effectiveAnalysis.stopLoss,
        takeProfit: effectiveAnalysis.tp1,
        timeframe: effectiveAnalysis.timeframe,
        numberOfTrades: tradesCount,
        idempotencyKey,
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
        typeof data.idempotencyKey === 'string' && data.idempotencyKey
          ? data.idempotencyKey
          : typeof data.requestId === 'string' && data.requestId
            ? data.requestId
            : typeof data.commandId === 'string' && data.commandId
              ? data.commandId
              : typeof data.id === 'string' && data.id
                ? data.id
                : idempotencyKey;

      const status = mapCloudflareStatus(res.status, res.ok, data);
      const message = buildStatusMessage(res.status, res.ok, status, data, rawText);
      const rawDisplay =
        Object.keys(data).length > 0
          ? sanitizeJsonForDisplay(data)
          : sanitizeServerText(rawText);

      // Keep the same key for retry on transient 500/503/5xx server errors;
      // allow a fresh key only after definitive 400/401/403/423/EXPIRED/REJECTED responses.
      const isTransientServerError = res.status >= 500 && res.status <= 599;
      if (isTransientServerError) {
        keyWasRejectedRef.current = false;
        setCanRetrySameKey(true);
      } else if (!res.ok || status === 'REJECTED' || status === 'EXPIRED') {
        keyWasRejectedRef.current = true;
        setCanRetrySameKey(false);
      } else {
        keyWasRejectedRef.current = false;
        setCanRetrySameKey(false);
      }

      setExecution({
        requestId: returnedId,
        status,
        message,
        httpStatus: res.status,
        rawResponse: rawDisplay || undefined,
        updatedAt: typeof data.updatedAt === 'string' ? data.updatedAt : new Date().toISOString(),
      });
    } catch (err) {
      // Preserve idempotency key so retrying never duplicates a queued command.
      keyWasRejectedRef.current = false;
      setCanRetrySameKey(true);

      const errText = err instanceof Error ? err.message : 'Network error';
      const isNetworkOrCors =
        err instanceof TypeError || /failed to fetch|networkerror|load failed/i.test(errText);
      setExecution({
        requestId: idempotencyKey,
        status: 'CONNECTION ERROR',
        message: isNetworkOrCors
          ? 'Connection error: Command was not confirmed received by Cloudflare or MT5. Check your network connection (or verify this origin is allowed in Worker CORS settings), then retry using the same idempotency key.'
          : `Connection error: ${sanitizeServerText(errText)}`,
        updatedAt: new Date().toISOString(),
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmExecute = async () => {
    if (!auth.currentUser || !pendingIdempotencyKey) {
      setConfirmOpen(false);
      onRequireAuth();
      return;
    }
    const levelsToSend = confirmSnapshot ?? {
      entryPrice: analysis.entryPrice,
      stopLoss: analysis.stopLoss,
      tp1: analysis.tp1,
    };
    await submitCommand(pendingIdempotencyKey, levelsToSend);
  };

  const handleRetrySameRequest = async () => {
    if (!isAuthenticated || !auth.currentUser) {
      onRequireAuth();
      return;
    }
    if (!idempotencyKeyRef.current) return;
    await submitCommand(idempotencyKeyRef.current, confirmSnapshot ?? undefined);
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
            ? 'SENDING DEMO REQUEST...'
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

      {/* Command Status Panel */}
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
            <span className="text-[10px] font-mono tabular-nums break-all" style={{ color: 'var(--text-muted)' }}>
              KEY: {execution.requestId}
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
        {canRetrySameKey && !submitting && (
          <div className="pt-1">
            <button
              type="button"
              onClick={handleRetrySameRequest}
              className="app-btn-ghost inline-flex items-center gap-1.5 px-3 py-1.5 text-[10px] font-bold tracking-wider uppercase cursor-pointer"
              style={{ borderColor: statusMeta.border, color: statusMeta.color }}
            >
              <RefreshCw className="w-3 h-3" />
              RETRY WITH SAME KEY
            </button>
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
                  CONFIRM DEMO DRY-RUN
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
                <span style={{ color: 'var(--text-muted)' }}>Mode</span>
                <span className="font-bold" style={{ color: 'var(--accent)' }}>MT5 DEMO DRY-RUN QUEUE</span>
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
                  {formatPrice(confirmSnapshot?.entryPrice ?? analysis.entryPrice, decimals)} / {formatPrice(confirmSnapshot?.stopLoss ?? analysis.stopLoss, decimals)} / {formatPrice(confirmSnapshot?.tp1 ?? analysis.tp1, decimals)}
                </span>
              </div>
              <div className="flex justify-between">
                <span style={{ color: 'var(--text-muted)' }}>Trades &amp; Total Volume</span>
                <span className="font-bold" style={{ color: 'var(--text-bright)' }}>
                  {tradesCount} × 0.01 = {totalVolume.toFixed(2)} lots
                </span>
              </div>
              <div className="flex justify-between gap-2 border-t pt-2" style={{ borderColor: 'var(--border)' }}>
                <span className="shrink-0" style={{ color: 'var(--text-muted)' }}>Idempotency Key</span>
                <span className="font-mono text-[10px] break-all text-right" style={{ color: 'var(--text-muted)' }}>
                  {pendingIdempotencyKey}
                </span>
              </div>
            </div>

            <p className="text-[11px] font-sans leading-relaxed" style={{ color: 'var(--text-muted)' }}>
              This queues a dry-run test command via Cloudflare Worker for your Windows MT5 <strong style={{ color: 'var(--text-bright)' }}>TshepoBridgeConnector</strong> EA to receive and validate. No live or demo orders will be opened during this phase.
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
