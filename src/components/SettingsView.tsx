import { useCallback, useEffect, useState } from 'react';
import {
  Calendar,
  Check,
  ChevronRight,
  Lock,
  RefreshCw,
  Save,
  ShieldCheck,
} from 'lucide-react';
import {
  ALL_STRATEGIES,
  TRADING_STYLES,
} from '../shared/themes.ts';
import type { TerminalPreferences } from '../lib/firestoreService.ts';

interface BridgeStatus {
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

interface SettingsViewProps {
  prefs: TerminalPreferences;
  connectionStatus: 'CONNECTED' | 'DISCONNECTED' | 'CONNECTING';
  lastUpdated: string | null;
  isAuthenticated: boolean;
  userEmail: string | null;
  userName: string | null;
  onUpdatePrefs: (partial: Partial<TerminalPreferences>) => void;
  onSavePrefsToCloud: () => Promise<void>;
  onSignIn: () => void;
  onSignOut: () => void;
  onNotify: (msg: string, tone?: 'green' | 'red') => void;
  onOpenFundamentals?: () => void;
}

export function SettingsView({
  prefs,
  isAuthenticated,
  onUpdatePrefs,
  onSavePrefsToCloud,
  onNotify,
  onOpenFundamentals,
}: SettingsViewProps) {
  const [saving, setSaving] = useState(false);
  const [savedOk, setSavedOk] = useState(false);
  const [saveErr, setSaveErr] = useState<string | null>(null);

  // DEMO-only Cloudflare Trading Bridge Status
  const [bridgeStatus, setBridgeStatus] = useState<BridgeStatus | null>(null);
  const [bridgeLoading, setBridgeLoading] = useState(false);

  const checkBridgeStatus = useCallback(
    async (notifyUser = false) => {
      setBridgeLoading(true);
      try {
        const res = await fetch('/api/bridge/status', { cache: 'no-store' });
        const data = (await res.json()) as BridgeStatus;
        setBridgeStatus(data);
        if (notifyUser) {
          onNotify(
            data.reachable
              ? `Bridge online · Trading gate: ${String(data.trading || 'disabled').toUpperCase()}`
              : 'Bridge offline or unreachable',
            data.reachable ? 'green' : 'red'
          );
        }
      } catch (err) {
        setBridgeStatus({
          reachable: false,
          bridgeUrl: 'https://tshepo-trading-bridge.tshepoclipping730.workers.dev',
          service: 'Tshepo Trading Bridge',
          status: 'offline',
          database: 'unknown',
          trading: 'disabled',
          mt5Connected: null,
          mt5AccountMode: null,
          demoOnly: true,
          bridgeSecretConfigured: false,
          checkedAt: new Date().toISOString(),
          error: err instanceof Error ? err.message : 'Unable to reach backend bridge status',
        });
        if (notifyUser) onNotify('Unable to check bridge status', 'red');
      } finally {
        setBridgeLoading(false);
      }
    },
    [onNotify]
  );

  useEffect(() => {
    void checkBridgeStatus(false);
  }, [checkBridgeStatus]);

  const handleSavePrefs = async () => {
    setSaving(true);
    setSaveErr(null);
    setSavedOk(false);
    try {
      await onSavePrefsToCloud();
      setSavedOk(true);
      window.setTimeout(() => setSavedOk(false), 2500);
    } catch (err) {
      setSaveErr(err instanceof Error ? err.message : 'Unable to save settings');
    } finally {
      setSaving(false);
    }
  };

  const toggleStrategy = (name: string) => {
    const exists = prefs.selectedStrategies.includes(name);
    const toggled = exists
      ? prefs.selectedStrategies.filter((s) => s !== name)
      : [...prefs.selectedStrategies, name].slice(0, 11);
    const next = toggled.length > 0 ? toggled : ['AI Strategy'];
    onUpdatePrefs({ selectedStrategies: next });
  };

  return (
    <div className="space-y-5">
      {/* Header */}
      <div
        className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between border-b pb-4"
        style={{ borderColor: 'var(--border)' }}
      >
        <div className="space-y-1">
          <h1
            className="text-2xl sm:text-3xl font-bold tracking-tight accent-text-glow"
            style={{ color: 'var(--accent)' }}
          >
            SETTINGS
          </h1>
          <p className="text-xs font-sans" style={{ color: 'var(--text-muted)' }}>
            Trading style, strategy engine, fundamentals, and DEMO-only Cloudflare bridge status.
          </p>
        </div>

        {isAuthenticated && (
          <button
            type="button"
            onClick={handleSavePrefs}
            disabled={saving}
            className="app-btn-primary inline-flex items-center gap-2 px-5 py-2.5 min-h-[42px] text-xs font-bold tracking-wider cursor-pointer disabled:opacity-60 self-start sm:self-auto"
          >
            {savedOk ? <Check className="w-4 h-4" /> : <Save className="w-4 h-4" />}
            {savedOk ? 'SAVED' : saving ? 'SAVING...' : 'SAVE SETTINGS'}
          </button>
        )}
      </div>

      {saveErr && (
        <div className="terminal-card p-3 text-xs" style={{ borderColor: 'var(--negative)', color: 'var(--negative)' }}>
          {saveErr}
        </div>
      )}

      {/* D. TRADING STYLE */}
      <section className="terminal-card p-5 space-y-4">
        <h2 className="text-xs font-bold tracking-[0.14em]" style={{ color: 'var(--accent)' }}>
          TRADING STYLE
        </h2>
        <div className="flex flex-wrap gap-2">
          {TRADING_STYLES.map((style) => {
            const active = prefs.tradingStyle === style;
            return (
              <button
                key={style}
                type="button"
                onClick={() => onUpdatePrefs({ tradingStyle: style })}
                className={`px-4 py-2.5 min-h-[40px] text-xs font-bold tracking-wider cursor-pointer ${
                  active ? 'app-btn-primary' : 'app-btn-ghost'
                }`}
              >
                {style}
              </button>
            );
          })}
        </div>
      </section>

      {/* E. STRATEGIES (Multi-select) */}
      <section className="terminal-card p-5 space-y-4">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <h2 className="text-xs font-bold tracking-[0.14em]" style={{ color: 'var(--accent)' }}>
            STRATEGIES
          </h2>
          <span className="text-[11px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
            {prefs.selectedStrategies.length} selected · Used by AI Analysis
          </span>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
          {ALL_STRATEGIES.map((strategy) => {
            const active = prefs.selectedStrategies.includes(strategy);
            return (
              <button
                key={strategy}
                type="button"
                onClick={() => toggleStrategy(strategy)}
                className="app-btn px-3.5 py-2.5 min-h-[42px] text-xs font-semibold text-left flex items-center justify-between gap-2 cursor-pointer"
                style={
                  active
                    ? {
                        backgroundColor: 'var(--card-hover)',
                        border: '1px solid var(--accent)',
                        color: 'var(--accent)',
                        boxShadow: '0 0 12px var(--glow-color)',
                      }
                    : {
                        backgroundColor: 'var(--bg)',
                        border: '1px solid var(--border)',
                        color: 'var(--text-muted)',
                      }
                }
              >
                <span className="truncate flex items-center gap-1.5">
                  <span className="truncate">{strategy}</span>
                  {strategy === 'AI Strategy' && (
                    <span
                      className="text-[9px] font-bold tracking-wider px-1.5 py-0.5 rounded shrink-0 border"
                      style={{
                        borderColor: active ? 'var(--accent)' : 'var(--border-bright)',
                        color: active ? 'var(--accent)' : 'var(--text-muted)',
                      }}
                    >
                      DEFAULT
                    </span>
                  )}
                </span>
                {active && <Check className="w-3.5 h-3.5 shrink-0" />}
              </button>
            );
          })}
        </div>
      </section>

      {/* FUNDAMENTALS QUICK ACCESS */}
      {onOpenFundamentals && (
        <button
          type="button"
          onClick={onOpenFundamentals}
          className="terminal-card terminal-card-interactive w-full p-4 sm:p-5 flex items-center justify-between gap-4 text-left cursor-pointer"
          style={{ borderColor: 'var(--border-bright)' }}
        >
          <div className="flex items-center gap-3.5 min-w-0">
            <div
              className="w-11 h-11 rounded-xl border flex items-center justify-center shrink-0"
              style={{
                borderColor: 'rgba(0, 255, 85, 0.4)',
                backgroundColor: 'rgba(0, 255, 85, 0.08)',
                color: 'var(--accent)',
              }}
            >
              <Calendar className="w-5 h-5" />
            </div>
            <div className="min-w-0 space-y-0.5">
              <h2
                className="text-xs sm:text-sm font-bold tracking-[0.14em] uppercase"
                style={{ color: 'var(--accent)' }}
              >
                FUNDAMENTALS
              </h2>
              <p className="text-[11px] sm:text-xs font-sans truncate" style={{ color: 'var(--text-muted)' }}>
                Live market sessions &amp; this week&apos;s economic calendar
              </p>
            </div>
          </div>

          <span
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border text-[10px] sm:text-[11px] font-bold tracking-wider uppercase whitespace-nowrap shrink-0"
            style={{
              borderColor: 'rgba(0, 255, 85, 0.45)',
              backgroundColor: 'rgba(0, 255, 85, 0.08)',
              color: 'var(--accent)',
            }}
          >
            OPEN
            <ChevronRight className="w-3.5 h-3.5" />
          </span>
        </button>
      )}

      {/* F. DEMO BRIDGE STATUS (Read-only — no broker credentials stored) */}
      <section className="terminal-card p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-sm font-bold tracking-[0.12em]" style={{ color: 'var(--accent)' }}>
                DEMO BRIDGE STATUS
              </h2>
              <span
                className="px-2 py-0.5 rounded text-[10px] font-bold tracking-wider border"
                style={{
                  borderColor: 'var(--accent-2)',
                  color: 'var(--accent)',
                  backgroundColor: 'var(--bg)',
                }}
              >
                HEADWAY MT5 DEMO
              </span>
              <span
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold tracking-wider border"
                style={{
                  borderColor: 'rgba(0, 255, 85, 0.45)',
                  backgroundColor: 'rgba(0, 255, 85, 0.08)',
                  color: 'var(--accent)',
                }}
              >
                <Lock className="w-2.5 h-2.5" />
                DEMO ONLY
              </span>
            </div>
            <p className="text-xs font-sans" style={{ color: 'var(--text-muted)' }}>
              Live health status of the secure Cloudflare Trading Bridge used by the Scanner Execution Panel.
            </p>
          </div>

          <button
            type="button"
            onClick={() => void checkBridgeStatus(true)}
            disabled={bridgeLoading}
            className="app-btn-ghost inline-flex items-center gap-1.5 px-3 py-2 min-h-[38px] text-[10px] font-bold tracking-wider cursor-pointer disabled:opacity-60 self-start"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${bridgeLoading ? 'animate-spin' : ''}`} />
            {bridgeLoading ? 'CHECKING...' : 'REFRESH STATUS'}
          </button>
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-3 gap-2.5">
          {[
            {
              label: 'BRIDGE REACHABLE',
              value: bridgeStatus ? (bridgeStatus.reachable ? 'ONLINE' : 'OFFLINE') : 'CHECKING',
              tone: bridgeStatus?.reachable ? 'accent' : 'negative',
            },
            {
              label: 'DATABASE',
              value: bridgeStatus ? String(bridgeStatus.database || 'UNKNOWN').toUpperCase() : '—',
              tone: bridgeStatus?.database === 'connected' ? 'accent' : 'muted',
            },
            {
              label: 'TRADING GATE',
              value: bridgeStatus ? String(bridgeStatus.trading || 'DISABLED').toUpperCase() : '—',
              tone: bridgeStatus?.trading === 'enabled' ? 'accent' : 'warn',
            },
            {
              label: 'MT5 TERMINAL',
              value:
                bridgeStatus?.mt5Connected === true
                  ? 'CONNECTED'
                  : bridgeStatus?.mt5Connected === false
                    ? 'OFFLINE'
                    : 'NOT REPORTED',
              tone:
                bridgeStatus?.mt5Connected === true
                  ? 'accent'
                  : bridgeStatus?.mt5Connected === false
                    ? 'negative'
                    : 'muted',
            },
            {
              label: 'ACCOUNT MODE',
              value: bridgeStatus?.mt5AccountMode || 'NOT VERIFIED',
              tone:
                bridgeStatus?.mt5AccountMode === 'DEMO'
                  ? 'accent'
                  : bridgeStatus?.mt5AccountMode
                    ? 'negative'
                    : 'muted',
            },
            {
              label: 'BRIDGE SECRET',
              value: bridgeStatus
                ? bridgeStatus.bridgeSecretConfigured
                  ? 'CONFIGURED'
                  : 'MISSING'
                : '—',
              tone: bridgeStatus?.bridgeSecretConfigured ? 'accent' : 'warn',
            },
          ].map((item) => {
            const color =
              item.tone === 'accent'
                ? 'var(--accent)'
                : item.tone === 'negative'
                  ? 'var(--negative)'
                  : item.tone === 'warn'
                    ? '#F5B942'
                    : 'var(--text-muted)';
            return (
              <div
                key={item.label}
                className="rounded-xl border p-3 space-y-1"
                style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)' }}
              >
                <div className="text-[10px] font-bold tracking-[0.1em]" style={{ color: 'var(--text-muted)' }}>
                  {item.label}
                </div>
                <div className="text-xs sm:text-sm font-bold tracking-wide" style={{ color }}>
                  {item.value}
                </div>
              </div>
            );
          })}
        </div>

        {bridgeStatus?.error && (
          <div
            className="p-3 rounded-lg border text-xs font-sans"
            style={{
              backgroundColor: 'rgba(255, 51, 79, 0.08)',
              borderColor: 'rgba(255, 51, 79, 0.45)',
              color: '#FF8A99',
            }}
          >
            {bridgeStatus.error}
          </div>
        )}

        <div
          className="p-3.5 rounded-xl border flex items-start gap-2.5 text-xs font-sans"
          style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)', color: 'var(--text-muted)' }}
        >
          <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5" style={{ color: 'var(--accent)' }} />
          <div className="space-y-1">
            <p style={{ color: 'var(--text-bright)' }}>
              Safety enforced: DEMO accounts only · Fixed 0.01 lot per order · Max 10 orders (0.10 total volume) · Confirmation required before every execution request.
            </p>
            <p className="text-[11px]" style={{ color: 'var(--text-dim)' }}>
              No MT5 passwords, broker logins, live-trading toggles, or bridge secrets are collected in this website or stored in Firebase.
              {bridgeStatus?.checkedAt
                ? ` Last checked: ${new Date(bridgeStatus.checkedAt).toLocaleTimeString()}`
                : ''}
            </p>
          </div>
        </div>
      </section>
    </div>
  );
}
