import { useEffect, useState } from 'react';
import { Globe, Lock, LogIn, LogOut, ShieldCheck, X } from 'lucide-react';

interface TopHeaderProps {
  isAuthenticated: boolean;
  userEmail: string | null;
  onSignIn: () => void;
  onSignOut: () => void;
}

interface SessionDef {
  name: string;
  openHourUtc: number;
  closeHourUtc: number;
  hoursLabel: string;
}

const FOREX_SESSIONS: SessionDef[] = [
  { name: 'SYDNEY', openHourUtc: 22, closeHourUtc: 7, hoursLabel: '22:00 – 07:00 UTC' },
  { name: 'TOKYO', openHourUtc: 0, closeHourUtc: 9, hoursLabel: '00:00 – 09:00 UTC' },
  { name: 'LONDON', openHourUtc: 8, closeHourUtc: 17, hoursLabel: '08:00 – 17:00 UTC' },
  { name: 'NEW YORK', openHourUtc: 13, closeHourUtc: 22, hoursLabel: '13:00 – 22:00 UTC' },
];

function isSessionOpen(session: SessionDef, now: Date): boolean {
  const day = now.getUTCDay(); // 0=Sun, 5=Fri, 6=Sat
  const hour = now.getUTCHours();

  // Global FX market closed from Friday 22:00 UTC to Sunday 22:00 UTC
  if (day === 6) return false;
  if (day === 5 && hour >= 22) return false;
  if (day === 0 && hour < 22) return false;

  if (session.openHourUtc > session.closeHourUtc) {
    return hour >= session.openHourUtc || hour < session.closeHourUtc;
  }
  return hour >= session.openHourUtc && hour < session.closeHourUtc;
}

function getActiveSessions(now: Date): SessionDef[] {
  return FOREX_SESSIONS.filter((s) => isSessionOpen(s, now));
}

export function TopHeader({
  isAuthenticated,
  userEmail,
  onSignIn,
  onSignOut,
}: TopHeaderProps) {
  const [showSecurity, setShowSecurity] = useState(false);
  const [showSessions, setShowSessions] = useState(false);
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const activeSessions = getActiveSessions(now);
  const activeLabel =
    activeSessions.length === 0
      ? 'CLOSED'
      : activeSessions.length === 1
        ? activeSessions[0].name
        : activeSessions.map((s) => (s.name === 'NEW YORK' ? 'NY' : s.name)).join(' · ');

  const utcTime = now.toISOString().slice(11, 16) + ' UTC';

  return (
    <>
      <header
        className="fixed top-0 left-0 right-0 z-50 h-14 backdrop-blur-md border-b"
        style={{
          backgroundColor: 'rgba(0, 0, 0, 0.94)',
          borderColor: 'var(--border)',
        }}
      >
        <div className="relative max-w-7xl mx-auto h-full px-3 sm:px-6 flex items-center justify-between gap-2 sm:gap-4">
          {/* Left: Original TSHEPO INDICATOR Logo + Title */}
          <div className="flex items-center gap-2 min-w-0 shrink">
            <div
              className="w-8 h-8 flex items-center justify-center shrink-0 border"
              style={{
                borderRadius: 'var(--btn-radius)',
                borderColor: 'var(--accent)',
                backgroundColor: 'var(--card)',
                boxShadow: '0 0 12px var(--glow-color)',
              }}
              aria-hidden="true"
            >
              <svg
                viewBox="0 0 24 24"
                className="w-5 h-5"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
                style={{ color: 'var(--accent)' }}
              >
                <path d="M5 17V9" />
                <path d="M5 6V4" />
                <path d="M12 19V7" />
                <path d="M12 4V3" />
                <path d="M19 15V5" />
                <path d="M4 13l4-3 4 4 4-6 4 2" />
              </svg>
            </div>
            <span
              className="text-xs sm:text-base font-bold tracking-[0.1em] sm:tracking-[0.14em] whitespace-nowrap accent-text-glow"
              style={{ color: 'var(--accent)' }}
            >
              TSHEPO<span className="hidden sm:inline"> INDICATOR</span>
            </span>
          </div>

          {/* Center: Live Market Session Pill */}
          <button
            type="button"
            onClick={() => setShowSessions(true)}
            aria-label="Active forex market sessions"
            title={`Market Sessions (${utcTime})`}
            className="absolute left-1/2 -translate-x-1/2 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border text-[10px] sm:text-[11px] font-bold tracking-[0.1em] whitespace-nowrap shrink-0 cursor-pointer transition-all hover:brightness-110"
            style={{
              borderColor: activeSessions.length > 0 ? 'var(--accent-2)' : 'var(--border-bright)',
              backgroundColor: 'var(--card)',
              color: activeSessions.length > 0 ? 'var(--accent)' : 'var(--text-muted)',
              boxShadow: activeSessions.length > 0 ? '0 0 12px var(--glow-color)' : 'none',
            }}
          >
            <span
              className={`w-1.5 h-1.5 rounded-full shrink-0 ${activeSessions.length > 0 ? 'animate-pulse' : ''}`}
              style={{
                backgroundColor: activeSessions.length > 0 ? 'var(--accent)' : 'var(--text-muted)',
              }}
            />
            {activeLabel}
          </button>

          {/* Right: Security + Logout/Login icons */}
          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setShowSecurity(true)}
              aria-label="Security & encryption status"
              title="Security"
              className="app-btn w-9 h-9 sm:w-10 sm:h-10 flex items-center justify-center cursor-pointer"
              style={{
                backgroundColor: 'var(--card)',
                border: '1px solid var(--border)',
                color: 'var(--accent)',
                boxShadow: '0 0 10px var(--glow-color)',
              }}
            >
              <ShieldCheck className="w-[17px] h-[17px] sm:w-[18px] sm:h-[18px]" />
            </button>

            {isAuthenticated ? (
              <button
                type="button"
                onClick={onSignOut}
                aria-label="Sign out"
                title="Logout"
                className="app-btn w-9 h-9 sm:w-10 sm:h-10 flex items-center justify-center cursor-pointer"
                style={{
                  backgroundColor: 'var(--card)',
                  border: '1px solid var(--border)',
                  color: 'var(--accent)',
                }}
              >
                <LogOut className="w-[17px] h-[17px] sm:w-[18px] sm:h-[18px]" />
              </button>
            ) : (
              <button
                type="button"
                onClick={onSignIn}
                aria-label="Sign in"
                title="Sign In"
                className="app-btn w-9 h-9 sm:w-10 sm:h-10 flex items-center justify-center cursor-pointer"
                style={{
                  backgroundColor: 'var(--card)',
                  border: '1px solid var(--border)',
                  color: 'var(--accent)',
                }}
              >
                <LogIn className="w-[17px] h-[17px] sm:w-[18px] sm:h-[18px]" />
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Live Forex Sessions Modal */}
      {showSessions && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ backgroundColor: 'rgba(0, 0, 0, 0.82)' }}
          onClick={() => setShowSessions(false)}
        >
          <div
            className="terminal-card max-w-sm w-full p-5 space-y-4 accent-border-active"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Globe className="w-4 h-4" style={{ color: 'var(--accent)' }} />
                <h2 className="text-sm font-bold tracking-wider" style={{ color: 'var(--accent)' }}>
                  MARKET SESSIONS
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setShowSessions(false)}
                aria-label="Close sessions modal"
                className="app-btn w-8 h-8 flex items-center justify-center cursor-pointer"
                style={{ border: '1px solid var(--border)', color: 'var(--text-muted)' }}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="text-[11px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
              Current time: <span style={{ color: 'var(--text-bright)' }}>{utcTime}</span>
            </div>

            <div className="space-y-2">
              {FOREX_SESSIONS.map((session) => {
                const open = isSessionOpen(session, now);
                return (
                  <div
                    key={session.name}
                    className="p-3 rounded-xl border flex items-center justify-between gap-3"
                    style={{
                      backgroundColor: open ? 'var(--card-hover)' : 'var(--bg)',
                      borderColor: open ? 'var(--accent-2)' : 'var(--border)',
                    }}
                  >
                    <div>
                      <div
                        className="text-xs font-bold tracking-wider"
                        style={{ color: open ? 'var(--accent)' : 'var(--text-muted)' }}
                      >
                        {session.name}
                      </div>
                      <div className="text-[10px] tabular-nums mt-0.5" style={{ color: 'var(--text-dim)' }}>
                        {session.hoursLabel}
                      </div>
                    </div>

                    <span
                      className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[10px] font-bold tracking-wider border"
                      style={{
                        borderColor: open ? 'var(--accent)' : 'var(--border)',
                        color: open ? 'var(--accent)' : 'var(--text-muted)',
                        backgroundColor: 'var(--bg)',
                      }}
                    >
                      <span
                        className={`w-1.5 h-1.5 rounded-full ${open ? 'animate-pulse' : ''}`}
                        style={{ backgroundColor: open ? 'var(--accent)' : 'var(--text-dim)' }}
                      />
                      {open ? 'OPEN' : 'CLOSED'}
                    </span>
                  </div>
                );
              })}
            </div>

            <button
              type="button"
              onClick={() => setShowSessions(false)}
              className="app-btn-primary w-full py-2.5 text-xs font-bold tracking-wider cursor-pointer"
            >
              CLOSE
            </button>
          </div>
        </div>
      )}

      {/* Security Info Modal */}
      {showSecurity && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ backgroundColor: 'rgba(0, 0, 0, 0.82)' }}
          onClick={() => setShowSecurity(false)}
        >
          <div
            className="terminal-card max-w-md w-full p-5 space-y-4 accent-border-active"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Lock className="w-4 h-4" style={{ color: 'var(--accent)' }} />
                <h2 className="text-sm font-bold tracking-wider" style={{ color: 'var(--accent)' }}>
                  TERMINAL SECURITY
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setShowSecurity(false)}
                aria-label="Close security modal"
                className="app-btn w-8 h-8 flex items-center justify-center cursor-pointer"
                style={{ border: '1px solid var(--border)', color: 'var(--text-muted)' }}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-2.5 text-xs font-sans" style={{ color: 'var(--text-bright)' }}>
              <div className="p-3 rounded-lg border" style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)' }}>
                <div className="font-mono font-bold text-[11px]" style={{ color: 'var(--accent)' }}>
                  SESSION
                </div>
                <p className="mt-0.5" style={{ color: 'var(--text-muted)' }}>
                  {isAuthenticated ? `Authenticated as ${userEmail}` : 'Guest mode — sign in to sync trade history and settings.'}
                </p>
              </div>
              <div className="p-3 rounded-lg border" style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)' }}>
                <div className="font-mono font-bold text-[11px]" style={{ color: 'var(--accent)' }}>
                  BROKER & API PROTECTION
                </div>
                <p className="mt-0.5" style={{ color: 'var(--text-muted)' }}>
                  API keys stay strictly server-side. MT5 broker passwords are encrypted with AES-256-GCM on the backend and are never saved in Firestore or sent back to the browser.
                </p>
              </div>
              <div className="p-3 rounded-lg border" style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)' }}>
                <div className="font-mono font-bold text-[11px]" style={{ color: 'var(--accent)' }}>
                  DATA ISOLATION
                </div>
                <p className="mt-0.5" style={{ color: 'var(--text-muted)' }}>
                  Firestore security rules strictly isolate each user&apos;s trade history and configuration to their verified account UID.
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setShowSecurity(false)}
              className="app-btn-primary w-full py-2.5 text-xs font-bold tracking-wider cursor-pointer"
            >
              CLOSE
            </button>
          </div>
        </div>
      )}
    </>
  );
}
