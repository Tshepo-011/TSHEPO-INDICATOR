import { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  LogIn,
  Mail,
  UserPlus,
  X,
} from 'lucide-react';
import {
  mapAuthError,
  registerWithEmail,
  sendPasswordReset,
  signInWithEmail,
  signInWithGoogle,
} from '../lib/firebase.ts';

type AuthMode = 'LOGIN' | 'REGISTER' | 'FORGOT';

interface AuthModalProps {
  open: boolean;
  onClose: () => void;
  onAuthenticated?: (message: string) => void;
  reason?: string;
}

export function AuthModal({ open, onClose, onAuthenticated, reason }: AuthModalProps) {
  const [mode, setMode] = useState<AuthMode>('LOGIN');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  if (!open) return null;

  const resetMessages = () => {
    setError(null);
    setSuccess(null);
  };

  const switchMode = (next: AuthMode) => {
    setMode(next);
    resetMessages();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    resetMessages();

    const cleanEmail = email.trim();
    if (!cleanEmail || !cleanEmail.includes('@')) {
      setError('Please enter a valid email address.');
      return;
    }

    if (mode !== 'FORGOT') {
      if (!password || password.length < 6) {
        setError('Password must be at least 6 characters.');
        return;
      }
      if (mode === 'REGISTER' && password !== confirmPassword) {
        setError('Passwords do not match.');
        return;
      }
    }

    setBusy(true);
    try {
      if (mode === 'LOGIN') {
        await signInWithEmail(cleanEmail, password);
        onAuthenticated?.('Signed in successfully');
        onClose();
      } else if (mode === 'REGISTER') {
        await registerWithEmail(cleanEmail, password);
        onAuthenticated?.('Account created and signed in');
        onClose();
      } else {
        await sendPasswordReset(cleanEmail);
        setSuccess('Password reset link sent. Please check your email inbox (and spam folder).');
      }
    } catch (err) {
      setError(mapAuthError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleGoogleSignIn = async () => {
    resetMessages();
    setBusy(true);
    try {
      await signInWithGoogle();
      onAuthenticated?.('Signed in with Google');
      onClose();
    } catch (err) {
      setError(mapAuthError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ backgroundColor: 'rgba(0, 0, 0, 0.86)' }}
      onClick={() => !busy && onClose()}
    >
      <div
        className="terminal-card max-w-md w-full p-5 sm:p-6 space-y-5 accent-border-active"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              {mode === 'LOGIN' && <LogIn className="w-4 h-4" style={{ color: 'var(--accent)' }} />}
              {mode === 'REGISTER' && <UserPlus className="w-4 h-4" style={{ color: 'var(--accent)' }} />}
              {mode === 'FORGOT' && <KeyRound className="w-4 h-4" style={{ color: 'var(--accent)' }} />}
              <h2
                className="text-sm sm:text-base font-bold tracking-[0.1em] uppercase"
                style={{ color: 'var(--accent)' }}
              >
                {mode === 'LOGIN'
                  ? 'SIGN IN'
                  : mode === 'REGISTER'
                    ? 'CREATE ACCOUNT'
                    : 'RESET PASSWORD'}
              </h2>
            </div>
            <p className="text-[11px] font-sans" style={{ color: 'var(--text-muted)' }}>
              {reason || 'Sign in to access demo trade execution and sync your history.'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            aria-label="Close sign in dialog"
            className="app-btn w-8 h-8 flex items-center justify-center cursor-pointer disabled:opacity-50"
            style={{ border: '1px solid var(--border)', color: 'var(--text-muted)' }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Mode Switcher */}
        <div className="grid grid-cols-3 gap-1.5 p-1 rounded-xl border" style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)' }}>
          {([
            { id: 'LOGIN', label: 'LOGIN' },
            { id: 'REGISTER', label: 'REGISTER' },
            { id: 'FORGOT', label: 'FORGOT' },
          ] as { id: AuthMode; label: string }[]).map((item) => {
            const active = mode === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => switchMode(item.id)}
                className="py-2 rounded-lg text-[10px] sm:text-[11px] font-bold tracking-wider uppercase cursor-pointer transition-colors"
                style={
                  active
                    ? { backgroundColor: 'var(--accent)', color: '#000000' }
                    : { backgroundColor: 'transparent', color: 'var(--text-muted)' }
                }
              >
                {item.label}
              </button>
            );
          })}
        </div>

        {/* Form */}
        <form onSubmit={handleSubmit} className="space-y-3.5">
          <label className="block space-y-1">
            <span className="text-[10px] font-bold tracking-[0.1em]" style={{ color: 'var(--text-muted)' }}>
              EMAIL ADDRESS
            </span>
            <div className="relative">
              <Mail
                className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                style={{ color: 'var(--text-muted)' }}
              />
              <input
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                className="theme-input w-full h-11 pl-10 pr-3 text-xs"
              />
            </div>
          </label>

          {mode !== 'FORGOT' && (
            <label className="block space-y-1">
              <span className="text-[10px] font-bold tracking-[0.1em]" style={{ color: 'var(--text-muted)' }}>
                PASSWORD
              </span>
              <div className="relative">
                <Lock
                  className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                  style={{ color: 'var(--text-muted)' }}
                />
                <input
                  type={showPassword ? 'text' : 'password'}
                  required
                  autoComplete={mode === 'LOGIN' ? 'current-password' : 'new-password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="At least 6 characters"
                  className="theme-input w-full h-11 pl-10 pr-10 text-xs"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  className="absolute right-3 top-1/2 -translate-y-1/2 cursor-pointer"
                  style={{ color: 'var(--text-muted)' }}
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </label>
          )}

          {mode === 'REGISTER' && (
            <label className="block space-y-1">
              <span className="text-[10px] font-bold tracking-[0.1em]" style={{ color: 'var(--text-muted)' }}>
                CONFIRM PASSWORD
              </span>
              <div className="relative">
                <Lock
                  className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                  style={{ color: 'var(--text-muted)' }}
                />
                <input
                  type={showPassword ? 'text' : 'password'}
                  required
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Repeat your password"
                  className="theme-input w-full h-11 pl-10 pr-3 text-xs"
                />
              </div>
            </label>
          )}

          {error && (
            <div
              className="rounded-lg border px-3 py-2.5 text-xs font-sans flex items-start gap-2"
              style={{
                borderColor: 'rgba(255, 51, 79, 0.5)',
                backgroundColor: 'rgba(255, 51, 79, 0.1)',
                color: '#FF8A99',
              }}
            >
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" style={{ color: 'var(--negative)' }} />
              <span>{error}</span>
            </div>
          )}

          {success && (
            <div
              className="rounded-lg border px-3 py-2.5 text-xs font-sans flex items-start gap-2"
              style={{
                borderColor: 'var(--border-bright)',
                backgroundColor: 'rgba(0, 255, 85, 0.08)',
                color: 'var(--accent)',
              }}
            >
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{success}</span>
            </div>
          )}

          <button
            type="submit"
            disabled={busy}
            className="app-btn-primary w-full h-11 text-xs font-bold tracking-[0.1em] uppercase cursor-pointer disabled:opacity-60"
          >
            {busy
              ? 'PLEASE WAIT...'
              : mode === 'LOGIN'
                ? 'SIGN IN'
                : mode === 'REGISTER'
                  ? 'CREATE ACCOUNT'
                  : 'SEND RESET LINK'}
          </button>
        </form>

        {/* Google Auth Option */}
        {mode !== 'FORGOT' && (
          <>
            <div className="flex items-center gap-3">
              <div className="flex-1 h-px" style={{ backgroundColor: 'var(--border)' }} />
              <span className="text-[10px] tracking-[0.14em]" style={{ color: 'var(--text-muted)' }}>
                OR
              </span>
              <div className="flex-1 h-px" style={{ backgroundColor: 'var(--border)' }} />
            </div>

            <button
              type="button"
              onClick={handleGoogleSignIn}
              disabled={busy}
              className="app-btn-ghost w-full h-11 text-xs font-bold tracking-wider cursor-pointer disabled:opacity-60"
            >
              CONTINUE WITH GOOGLE
            </button>
          </>
        )}
      </div>
    </div>
  );
}
