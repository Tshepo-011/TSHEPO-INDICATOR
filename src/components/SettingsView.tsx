import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Link2,
  Save,
  ShieldCheck,
  Unplug,
  X,
} from 'lucide-react';
import { auth } from '../lib/firebase.ts';
import {
  ALL_STRATEGIES,
  TRADING_STYLES,
} from '../shared/themes.ts';
import type { TerminalPreferences } from '../lib/firestoreService.ts';

interface Mt5ConnectionState {
  configured: boolean;
  connected: boolean;
  status: string;
  broker: string;
  server: string;
  loginMasked: string;
  accountType: 'DEMO' | 'LIVE';
  riskPercent: number;
  autoTrade: boolean;
  bridgeConfigured: boolean;
  updatedAt: string | null;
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
}

const DEFAULT_MT5: Mt5ConnectionState = {
  configured: false,
  connected: false,
  status: 'NOT CONNECTED',
  broker: 'HFM',
  server: 'HFMarketsSA-Demo',
  loginMasked: '',
  accountType: 'DEMO',
  riskPercent: 1,
  autoTrade: false,
  bridgeConfigured: false,
  updatedAt: null,
};

export function SettingsView({
  prefs,
  connectionStatus,
  lastUpdated,
  isAuthenticated,
  userEmail,
  userName,
  onUpdatePrefs,
  onSavePrefsToCloud,
  onSignIn,
  onSignOut,
  onNotify,
}: SettingsViewProps) {
  const [saving, setSaving] = useState(false);
  const [savedOk, setSavedOk] = useState(false);
  const [saveErr, setSaveErr] = useState<string | null>(null);

  // MT5 Broker Bridge State
  const [mt5State, setMt5State] = useState<Mt5ConnectionState>(DEFAULT_MT5);
  const [broker, setBroker] = useState('HFM');
  const [server, setServer] = useState('HFMarketsSA-Demo');
  const [login, setLogin] = useState('');
  const [password, setPassword] = useState('');
  const [riskPercent, setRiskPercent] = useState('1.0');
  const [accountType, setAccountType] = useState<'DEMO' | 'LIVE'>('DEMO');
  const [autoTradeDraft, setAutoTradeDraft] = useState(false);
  const [mt5Busy, setMt5Busy] = useState(false);
  const [mt5Message, setMt5Message] = useState<string | null>(null);
  const [showAutoConfirm, setShowAutoConfirm] = useState(false);

  // Load encrypted MT5 metadata if authenticated
  useEffect(() => {
    if (!isAuthenticated || !auth.currentUser) {
      setMt5State(DEFAULT_MT5);
      return;
    }
    let active = true;
    auth.currentUser
      .getIdToken()
      .then((token) =>
        fetch('/api/mt5/connection', {
          headers: { Authorization: `Bearer ${token}` },
        })
      )
      .then((r) => r.json())
      .then((d: Mt5ConnectionState) => {
        if (!active || !d || !('status' in d)) return;
        setMt5State(d);
        setBroker(d.broker || 'HFM');
        setServer(d.server || 'HFMarketsSA-Demo');
        setAccountType(d.accountType || 'DEMO');
        setRiskPercent(String(d.riskPercent ?? 1));
        setAutoTradeDraft(Boolean(d.autoTrade));
      })
      .catch(() => {
        // Leave default NOT CONNECTED state
      });
    return () => {
      active = false;
    };
  }, [isAuthenticated]);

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

  const handleToggleAutoTrade = () => {
    if (!autoTradeDraft) {
      setShowAutoConfirm(true);
    } else {
      setAutoTradeDraft(false);
    }
  };

  const handleSaveMt5 = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAuthenticated || !auth.currentUser) {
      onSignIn();
      return;
    }
    setMt5Busy(true);
    setMt5Message(null);
    try {
      const token = await auth.currentUser.getIdToken();
      const res = await fetch('/api/mt5/connection', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          broker,
          server,
          login,
          password,
          accountType,
          riskPercent: Number(riskPercent),
          autoTrade: autoTradeDraft,
          autoTradeConfirmed: autoTradeDraft,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setMt5Message(data.error || 'Failed to save broker connection');
        onNotify(data.error || 'Failed to save broker connection', 'red');
        return;
      }
      setMt5State(data);
      setPassword(''); // Never retain broker password in client state
      setLogin('');
      setMt5Message(data.message || 'Encrypted connection saved on backend.');
      onNotify('Broker credentials encrypted on backend');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to reach secure backend';
      setMt5Message(msg);
      onNotify(msg, 'red');
    } finally {
      setMt5Busy(false);
    }
  };

  const handleDisconnectMt5 = async () => {
    if (!auth.currentUser) return;
    setMt5Busy(true);
    setMt5Message(null);
    try {
      const token = await auth.currentUser.getIdToken();
      const res = await fetch('/api/mt5/connection', {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      setMt5State(data);
      setAutoTradeDraft(false);
      setLogin('');
      setPassword('');
      setMt5Message('Broker connection cleared from backend vault.');
      onNotify('Broker disconnected');
    } finally {
      setMt5Busy(false);
    }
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
            Themes, button shapes, strategy engine, and encrypted MT5 bridge configuration.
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

      {/* F. MT5 BROKER CONNECTION */}
      <section className="terminal-card p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-sm font-bold tracking-[0.12em]" style={{ color: 'var(--accent)' }}>
                MT5 BROKER CONNECTION
              </h2>
              <span
                className="px-2 py-0.5 rounded text-[10px] font-bold tracking-wider border"
                style={{
                  borderColor: accountType === 'LIVE' ? 'var(--negative)' : 'var(--accent-2)',
                  color: accountType === 'LIVE' ? 'var(--negative)' : 'var(--accent)',
                  backgroundColor: accountType === 'LIVE' ? 'rgba(255, 51, 79, 0.1)' : 'var(--bg)',
                }}
              >
                HFM MT5 {accountType}
              </span>
            </div>
            <p className="text-xs font-sans" style={{ color: 'var(--text-muted)' }}>
              Connect your broker so signals can be automatically executed by the TSHEPO INDICATOR bridge.
            </p>
          </div>

          <span
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[10px] font-bold tracking-wider border whitespace-nowrap self-start"
            style={{
              borderColor: mt5State.connected ? 'var(--accent)' : 'var(--border-bright)',
              color: mt5State.connected ? 'var(--accent)' : 'var(--text-muted)',
              backgroundColor: 'var(--bg)',
            }}
          >
            <Link2 className="w-3 h-3" />
            {mt5State.status}
          </span>
        </div>

        <form onSubmit={handleSaveMt5} className="space-y-4">
          {/* Demo / Live Account Toggle */}
          <div className="flex gap-2">
            {(['DEMO', 'LIVE'] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                onClick={() => setAccountType(mode)}
                className="app-btn px-4 py-2 text-xs font-bold tracking-wider cursor-pointer"
                style={
                  accountType === mode
                    ? {
                        backgroundColor: mode === 'LIVE' ? 'var(--negative)' : 'var(--accent)',
                        color: '#000000',
                        border: `1px solid ${mode === 'LIVE' ? 'var(--negative)' : 'var(--accent)'}`,
                      }
                    : {
                        backgroundColor: 'var(--bg)',
                        color: 'var(--text-muted)',
                        border: '1px solid var(--border)',
                      }
                }
              >
                {mode} ACCOUNT
              </button>
            ))}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block space-y-1">
              <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>Broker</span>
              <input
                type="text"
                value={broker}
                onChange={(e) => setBroker(e.target.value)}
                placeholder="HFM"
                className="theme-input w-full h-11 px-3 text-xs"
              />
            </label>

            <label className="block space-y-1">
              <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>Server</span>
              <input
                type="text"
                value={server}
                onChange={(e) => setServer(e.target.value)}
                placeholder="HFMarketsSA-Demo"
                className="theme-input w-full h-11 px-3 text-xs"
              />
            </label>

            <label className="block space-y-1">
              <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                Login {mt5State.loginMasked ? `(Saved: ${mt5State.loginMasked})` : ''}
              </span>
              <input
                type="text"
                value={login}
                onChange={(e) => setLogin(e.target.value)}
                placeholder={mt5State.loginMasked || 'Enter MT5 login ID'}
                className="theme-input w-full h-11 px-3 text-xs tabular-nums"
              />
            </label>

            <label className="block space-y-1">
              <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>Password</span>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="new-password"
                placeholder="Encrypted server-side only"
                className="theme-input w-full h-11 px-3 text-xs"
              />
            </label>

            <label className="block space-y-1 sm:col-span-2">
              <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>Risk per trade (%)</span>
              <input
                type="number"
                min="0.1"
                max="10"
                step="0.1"
                value={riskPercent}
                onChange={(e) => setRiskPercent(e.target.value)}
                className="theme-input w-full h-11 px-3 text-xs tabular-nums"
              />
            </label>
          </div>

          {/* AUTO-TRADE Toggle */}
          <div
            className="p-3.5 rounded-xl border flex items-center justify-between gap-4"
            style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)' }}
          >
            <div>
              <div className="text-xs font-bold" style={{ color: 'var(--text-bright)' }}>
                AUTO-TRADE
              </div>
              <p className="text-[11px] font-sans" style={{ color: 'var(--text-muted)' }}>
                Execute every published signal automatically.
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={autoTradeDraft}
              onClick={handleToggleAutoTrade}
              className="w-11 h-6 rounded-full p-0.5 transition-colors shrink-0 flex items-center cursor-pointer"
              style={{
                backgroundColor: autoTradeDraft ? 'var(--accent)' : 'var(--border)',
                justifyContent: autoTradeDraft ? 'flex-end' : 'flex-start',
              }}
            >
              <span
                className="w-5 h-5 rounded-full"
                style={{ backgroundColor: autoTradeDraft ? '#000000' : 'var(--text-muted)' }}
              />
            </button>
          </div>

          {mt5Message && (
            <div
              className="p-3 rounded-lg border text-xs font-sans flex items-start gap-2"
              style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border-bright)', color: 'var(--text-bright)' }}
            >
              <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5" style={{ color: 'var(--accent)' }} />
              <span>{mt5Message}</span>
            </div>
          )}

          <div className="flex flex-col sm:flex-row gap-2.5">
            <button
              type="submit"
              disabled={mt5Busy}
              className="app-btn-primary flex-1 h-12 px-5 text-xs font-bold tracking-[0.1em] cursor-pointer disabled:opacity-60"
            >
              {mt5Busy ? 'ENCRYPTING...' : 'SAVE BROKER CONNECTION'}
            </button>

            {mt5State.configured && (
              <button
                type="button"
                onClick={handleDisconnectMt5}
                disabled={mt5Busy}
                className="app-btn-ghost h-12 px-4 inline-flex items-center justify-center gap-2 text-xs font-bold cursor-pointer"
                style={{ borderColor: 'var(--negative)', color: 'var(--negative)' }}
              >
                <Unplug className="w-4 h-4" />
                DISCONNECT
              </button>
            )}
          </div>

          <p className="text-[11px] font-sans" style={{ color: 'var(--text-dim)' }}>
            Security notice: Browser apps cannot connect directly to MetaTrader 5. Passwords are AES-256-GCM encrypted in backend memory only, never saved in Firestore, and live execution requires an authenticated external bridge (`MT5_BRIDGE_URL`).
          </p>
        </form>
      </section>

      {/* Auto-Trade Confirmation Modal */}
      {showAutoConfirm && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ backgroundColor: 'rgba(0, 0, 0, 0.86)' }}
          onClick={() => setShowAutoConfirm(false)}
        >
          <div
            className="terminal-card max-w-md w-full p-5 space-y-4 accent-border-active"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <AlertTriangle className="w-5 h-5" style={{ color: 'var(--negative)' }} />
                <h3 className="text-sm font-bold tracking-wider" style={{ color: 'var(--negative)' }}>
                  CONFIRM AUTO-TRADE
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setShowAutoConfirm(false)}
                className="app-btn w-8 h-8 flex items-center justify-center cursor-pointer"
                style={{ border: '1px solid var(--border)', color: 'var(--text-muted)' }}
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs font-sans leading-relaxed" style={{ color: 'var(--text-bright)' }}>
              Enabling automated execution authorizes the external TSHEPO INDICATOR MT5 bridge (when connected) to place {accountType} orders at {riskPercent}% risk per trade on published BUY/SELL signals. Automated trading carries significant financial risk.
            </p>
            <div className="flex gap-2.5">
              <button
                type="button"
                onClick={() => setShowAutoConfirm(false)}
                className="app-btn-ghost flex-1 py-2.5 text-xs font-bold cursor-pointer"
              >
                CANCEL
              </button>
              <button
                type="button"
                onClick={() => {
                  setAutoTradeDraft(true);
                  setShowAutoConfirm(false);
                }}
                className="app-btn-primary flex-1 py-2.5 text-xs font-bold cursor-pointer"
              >
                I UNDERSTAND, ENABLE
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
