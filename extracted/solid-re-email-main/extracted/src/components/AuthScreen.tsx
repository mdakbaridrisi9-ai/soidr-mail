import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  Mail,
  Phone,
  ShieldCheck,
  User,
} from 'lucide-react';
import { apiFetch, ApiError, setInMemorySessionToken } from '../lib/api.ts';
import type { UserProfile } from '../types/mail.ts';
import { PWAInstallButton } from './PWAInstallButton.tsx';
import { SoidrLogo } from './SoidrLogo.tsx';

type AuthMode = 'login' | 'register' | 'forgot' | '2fa';

interface AuthScreenProps {
  onAuthenticated: (user: UserProfile, sessionToken: string) => void;
  initialMode?: 'login' | 'register';
}

export const AuthScreen: React.FC<AuthScreenProps> = ({ onAuthenticated, initialMode = 'login' }) => {
  const [mode, setMode] = useState<AuthMode>(initialMode);

  // Login fields
  const [identifier, setIdentifier] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [showLoginPw, setShowLoginPw] = useState(false);

  // 2FA Challenge fields
  const [challengeToken, setChallengeToken] = useState('');
  const [challengeEmail, setChallengeEmail] = useState('');
  const [totpCode, setTotpCode] = useState('');

  // Register fields
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [regPassword, setRegPassword] = useState('');
  const [showRegPw, setShowRegPw] = useState(false);
  const [recoveryEmail, setRecoveryEmail] = useState('');
  const [recoveryPhone, setRecoveryPhone] = useState('');

  const [usernameStatus, setUsernameStatus] = useState<{
    checking: boolean;
    available?: boolean;
    valid?: boolean;
    email?: string;
    reason?: string;
  }>({ checking: false });

  // Forgot / Reset password
  const [forgotIdentifier, setForgotIdentifier] = useState('');
  const [resetSent, setResetSent] = useState(false);
  const [resetCode, setResetCode] = useState('');
  const [newResetPassword, setNewResetPassword] = useState('');

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (mode !== 'register') return;
    const trimmed = username.trim().toLowerCase();
    if (!trimmed) {
      setUsernameStatus({ checking: false });
      return;
    }

    let cancelled = false;
    setUsernameStatus((prev) => ({ ...prev, checking: true }));
    const timer = setTimeout(async () => {
      try {
        const res = await apiFetch<{
          available: boolean;
          valid: boolean;
          username: string;
          email: string;
          reason?: string;
        }>(`/api/auth/check-username?username=${encodeURIComponent(trimmed)}`);
        if (!cancelled) {
          setUsernameStatus({
            checking: false,
            available: res.available,
            valid: res.valid,
            email: res.email,
            reason: res.reason,
          });
        }
      } catch {
        if (!cancelled) {
          setUsernameStatus({ checking: false });
        }
      }
    }, 280);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [username, mode]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setLoading(true);
    try {
      const res = await apiFetch<{
        requires2fa?: boolean;
        challengeToken?: string;
        email?: string;
        sessionToken?: string;
        user?: UserProfile;
      }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ identifier, password: loginPassword }),
      });

      if (res.requires2fa && res.challengeToken) {
        setChallengeToken(res.challengeToken);
        setChallengeEmail(res.email || identifier);
        setMode('2fa');
        return;
      }

      if (res.user && res.sessionToken) {
        setInMemorySessionToken(res.sessionToken);
        onAuthenticated(res.user, res.sessionToken);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to sign in. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  const handleVerify2FA = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const res = await apiFetch<{ sessionToken: string; user: UserProfile }>('/api/auth/2fa/verify', {
        method: 'POST',
        body: JSON.stringify({ challengeToken, code: totpCode }),
      });
      setInMemorySessionToken(res.sessionToken);
      onAuthenticated(res.user, res.sessionToken);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Invalid verification code.');
    } finally {
      setLoading(false);
    }
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setLoading(true);
    try {
      const res = await apiFetch<{ sessionToken: string; user: UserProfile }>('/api/auth/register', {
        method: 'POST',
        body: JSON.stringify({
          username: username.trim().toLowerCase(),
          displayName: displayName.trim(),
          password: regPassword,
          recoveryEmail: recoveryEmail.trim() || undefined,
          recoveryPhone: recoveryPhone.trim() || undefined,
        }),
      });
      setInMemorySessionToken(res.sessionToken);
      onAuthenticated(res.user, res.sessionToken);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Registration failed.');
    } finally {
      setLoading(false);
    }
  };

  const handleForgotSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const res = await apiFetch<{ message: string }>('/api/auth/forgot-password', {
        method: 'POST',
        body: JSON.stringify({ identifier: forgotIdentifier }),
      });
      setResetSent(true);
      setNotice(res.message);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to send reset code.');
    } finally {
      setLoading(false);
    }
  };

  const handleResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const res = await apiFetch<{ message: string }>('/api/auth/reset-password', {
        method: 'POST',
        body: JSON.stringify({
          identifier: forgotIdentifier,
          code: resetCode,
          newPassword: newResetPassword,
        }),
      });
      setNotice(res.message);
      setResetSent(false);
      setMode('login');
      setIdentifier(forgotIdentifier);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to reset password.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col bg-gradient-to-b from-blue-50/70 via-white to-slate-50 dark:from-slate-950 dark:via-slate-950 dark:to-slate-900">
      <header className="flex items-center justify-between gap-4 border-b border-slate-200/80 bg-white/90 px-4 sm:px-8 py-3.5 backdrop-blur dark:border-slate-800 dark:bg-slate-950/90">
        <SoidrLogo size="md" />
        <div className="flex items-center gap-3">
          <PWAInstallButton compact />
          {mode !== 'register' ? (
            <button
              type="button"
              onClick={() => {
                setError(null);
                setNotice(null);
                setMode('register');
              }}
              className="rounded-lg bg-blue-700 px-3.5 py-2 text-xs sm:text-sm font-semibold text-white hover:bg-blue-800 transition-colors whitespace-nowrap shrink-0"
            >
              Create Account
            </button>
          ) : (
            <button
              type="button"
              onClick={() => {
                setError(null);
                setNotice(null);
                setMode('login');
              }}
              className="rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs sm:text-sm font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 whitespace-nowrap shrink-0"
            >
              Sign In
            </button>
          )}
        </div>
      </header>

      <main className="flex-1 flex items-center justify-center px-4 py-8 sm:py-12">
        <div className="w-full max-w-md">
          <div className="rounded-2xl border border-slate-200 bg-white p-6 sm:p-8 shadow-sm dark:border-slate-800 dark:bg-slate-900">
            <div className="mb-6">
              {mode === 'login' && (
                <>
                  <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Sign in to Soidr Mail</h1>
                  <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
                    Access your <span className="font-mono text-blue-700 dark:text-blue-400">@idr.ir</span> mailbox
                  </p>
                </>
              )}
              {mode === 'register' && (
                <>
                  <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Create Soidr Mail Account</h1>
                  <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
                    Claim your personal <span className="font-mono text-blue-700 dark:text-blue-400">@idr.ir</span> email address
                  </p>
                </>
              )}
              {mode === 'forgot' && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      setMode('login');
                      setError(null);
                      setResetSent(false);
                    }}
                    className="mb-3 inline-flex items-center gap-1.5 text-xs font-medium text-blue-700 hover:underline dark:text-blue-400"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" /> Back to sign in
                  </button>
                  <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Reset your password</h1>
                  <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
                    Enter your username or @idr.ir address to receive a recovery code
                  </p>
                </>
              )}
              {mode === '2fa' && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      setMode('login');
                      setError(null);
                    }}
                    className="mb-3 inline-flex items-center gap-1.5 text-xs font-medium text-blue-700 hover:underline dark:text-blue-400"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" /> Back to sign in
                  </button>
                  <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Two-Factor Authentication</h1>
                  <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
                    Enter the 6-digit authenticator code or a backup recovery code for {challengeEmail}
                  </p>
                </>
              )}
            </div>

            {error && (
              <div
                role="alert"
                className="mb-4 flex items-start gap-2.5 rounded-xl border border-red-200 bg-red-50 p-3.5 text-sm text-red-700 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-300"
              >
                <AlertCircle className="h-4 w-4 mt-0.5 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            {notice && (
              <div className="mb-4 flex items-start gap-2.5 rounded-xl border border-blue-200 bg-blue-50 p-3.5 text-sm text-blue-800 dark:border-blue-900/50 dark:bg-blue-950/40 dark:text-blue-300">
                <CheckCircle2 className="h-4 w-4 mt-0.5 shrink-0" />
                <span>{notice}</span>
              </div>
            )}

            {mode === 'login' && (
              <form onSubmit={handleLogin} className="space-y-4">
                <div>
                  <label htmlFor="login-identifier" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                    Username or @idr.ir Email
                  </label>
                  <div className="relative">
                    <Mail className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                    <input
                      id="login-identifier"
                      type="text"
                      required
                      autoComplete="username"
                      value={identifier}
                      onChange={(e) => setIdentifier(e.target.value)}
                      placeholder="rahman or rahman@idr.ir"
                      className="w-full rounded-xl border border-slate-200 bg-white pl-10 pr-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/15 dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                    />
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label htmlFor="login-password" className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                      Password
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        setMode('forgot');
                        setError(null);
                      }}
                      className="text-xs font-medium text-blue-700 hover:underline dark:text-blue-400"
                    >
                      Forgot password?
                    </button>
                  </div>
                  <div className="relative">
                    <Lock className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                    <input
                      id="login-password"
                      type={showLoginPw ? 'text' : 'password'}
                      required
                      autoComplete="current-password"
                      value={loginPassword}
                      onChange={(e) => setLoginPassword(e.target.value)}
                      placeholder="Enter your password"
                      className="w-full rounded-xl border border-slate-200 bg-white pl-10 pr-10 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/15 dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                    />
                    <button
                      type="button"
                      onClick={() => setShowLoginPw(!showLoginPw)}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                      aria-label={showLoginPw ? 'Hide password' : 'Show password'}
                    >
                      {showLoginPw ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={loading}
                  className="w-full rounded-xl bg-blue-700 py-2.5 px-4 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-60 transition-colors"
                >
                  {loading ? 'Signing in...' : 'Sign In'}
                </button>

                <p className="pt-2 text-center text-xs text-slate-500 dark:text-slate-400">
                  New to Soidr Mail?{' '}
                  <button
                    type="button"
                    onClick={() => {
                      setError(null);
                      setMode('register');
                    }}
                    className="font-semibold text-blue-700 hover:underline dark:text-blue-400"
                  >
                    Create Soidr Mail Account
                  </button>
                </p>
              </form>
            )}

            {mode === 'register' && (
              <form onSubmit={handleRegister} className="space-y-4">
                <div>
                  <label htmlFor="reg-username" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                    Desired Username
                  </label>
                  <div className="flex items-stretch rounded-xl border border-slate-200 bg-white focus-within:border-blue-600 focus-within:ring-2 focus-within:ring-blue-600/15 dark:border-slate-700 dark:bg-slate-800">
                    <input
                      id="reg-username"
                      type="text"
                      required
                      value={username}
                      onChange={(e) => setUsername(e.target.value.toLowerCase().replace(/[^a-z0-9._-]/g, ''))}
                      placeholder="rahman"
                      className="min-w-0 flex-1 bg-transparent px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none dark:text-white"
                    />
                    <span className="flex items-center border-l border-slate-200 bg-slate-50 px-3 text-sm font-mono font-medium text-blue-700 rounded-r-xl dark:border-slate-700 dark:bg-slate-900 dark:text-blue-400">
                      @idr.ir
                    </span>
                  </div>
                  {username.trim() && (
                    <div className="mt-1.5 text-xs">
                      {usernameStatus.checking ? (
                        <span className="text-slate-500">Checking availability...</span>
                      ) : usernameStatus.valid === false ? (
                        <span className="text-red-600 dark:text-red-400">{usernameStatus.reason}</span>
                      ) : usernameStatus.available === true ? (
                        <span className="text-emerald-700 dark:text-emerald-400">
                          {usernameStatus.email} is available
                        </span>
                      ) : usernameStatus.available === false ? (
                        <span className="text-red-600 dark:text-red-400">
                          {usernameStatus.reason || 'Username is already taken'}
                        </span>
                      ) : null}
                    </div>
                  )}
                </div>

                <div>
                  <label htmlFor="reg-display" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                    Display Name
                  </label>
                  <div className="relative">
                    <User className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                    <input
                      id="reg-display"
                      type="text"
                      required
                      value={displayName}
                      onChange={(e) => setDisplayName(e.target.value)}
                      placeholder="Rahman Idrisi"
                      className="w-full rounded-xl border border-slate-200 bg-white pl-10 pr-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/15 dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                    />
                  </div>
                </div>

                <div>
                  <label htmlFor="reg-password" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                    Password
                  </label>
                  <div className="relative">
                    <Lock className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                    <input
                      id="reg-password"
                      type={showRegPw ? 'text' : 'password'}
                      required
                      minLength={8}
                      value={regPassword}
                      onChange={(e) => setRegPassword(e.target.value)}
                      placeholder="Minimum 8 chars (letters & numbers)"
                      className="w-full rounded-xl border border-slate-200 bg-white pl-10 pr-10 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/15 dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                    />
                    <button
                      type="button"
                      onClick={() => setShowRegPw(!showRegPw)}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                      aria-label={showRegPw ? 'Hide password' : 'Show password'}
                    >
                      {showRegPw ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="reg-recovery-email" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                      Recovery Email (optional)
                    </label>
                    <div className="relative">
                      <Mail className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                      <input
                        id="reg-recovery-email"
                        type="email"
                        value={recoveryEmail}
                        onChange={(e) => setRecoveryEmail(e.target.value)}
                        placeholder="you@gmail.com"
                        className="w-full rounded-xl border border-slate-200 bg-white pl-9 pr-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                      />
                    </div>
                  </div>
                  <div>
                    <label htmlFor="reg-recovery-phone" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                      Recovery Phone (optional)
                    </label>
                    <div className="relative">
                      <Phone className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                      <input
                        id="reg-recovery-phone"
                        type="tel"
                        value={recoveryPhone}
                        onChange={(e) => setRecoveryPhone(e.target.value)}
                        placeholder="+91 98765..."
                        className="w-full rounded-xl border border-slate-200 bg-white pl-9 pr-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                      />
                    </div>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={loading || usernameStatus.valid === false || usernameStatus.available === false}
                  className="w-full rounded-xl bg-blue-700 py-2.5 px-4 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-60 transition-colors"
                >
                  {loading ? 'Creating Mailbox...' : 'Create Soidr Mail Account'}
                </button>

                <p className="pt-1 text-center text-xs text-slate-500 dark:text-slate-400">
                  Already have an @idr.ir address?{' '}
                  <button
                    type="button"
                    onClick={() => {
                      setError(null);
                      setMode('login');
                    }}
                    className="font-semibold text-blue-700 hover:underline dark:text-blue-400"
                  >
                    Sign In
                  </button>
                </p>
              </form>
            )}

            {mode === 'forgot' && !resetSent && (
              <form onSubmit={handleForgotSubmit} className="space-y-4">
                <div>
                  <label htmlFor="forgot-id" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                    Username, @idr.ir Email, or Recovery Email
                  </label>
                  <input
                    id="forgot-id"
                    type="text"
                    required
                    value={forgotIdentifier}
                    onChange={(e) => setForgotIdentifier(e.target.value)}
                    placeholder="rahman@idr.ir"
                    className="w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-blue-600 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                  />
                </div>
                <button
                  type="submit"
                  disabled={loading}
                  className="w-full rounded-xl bg-blue-700 py-2.5 px-4 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-60"
                >
                  {loading ? 'Sending Reset Code...' : 'Send Reset Code'}
                </button>
              </form>
            )}

            {mode === 'forgot' && resetSent && (
              <form onSubmit={handleResetPassword} className="space-y-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                    6-Digit Reset Code
                  </label>
                  <input
                    type="text"
                    required
                    value={resetCode}
                    onChange={(e) => setResetCode(e.target.value)}
                    placeholder="123456"
                    className="w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm font-mono text-slate-900 focus:border-blue-600 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                    New Password
                  </label>
                  <input
                    type="password"
                    required
                    minLength={8}
                    value={newResetPassword}
                    onChange={(e) => setNewResetPassword(e.target.value)}
                    placeholder="Enter new strong password"
                    className="w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-blue-600 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                  />
                </div>
                <button
                  type="submit"
                  disabled={loading}
                  className="w-full rounded-xl bg-blue-700 py-2.5 px-4 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-60"
                >
                  {loading ? 'Updating Password...' : 'Reset Password'}
                </button>
              </form>
            )}

            {mode === '2fa' && (
              <form onSubmit={handleVerify2FA} className="space-y-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                    Authenticator or Backup Code
                  </label>
                  <div className="relative">
                    <KeyRound className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                    <input
                      type="text"
                      required
                      value={totpCode}
                      onChange={(e) => setTotpCode(e.target.value)}
                      placeholder="123456 or A1B2-C3D4"
                      className="w-full rounded-xl border border-slate-200 bg-white pl-10 pr-3.5 py-2.5 text-sm font-mono text-slate-900 focus:border-blue-600 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                    />
                  </div>
                </div>
                <button
                  type="submit"
                  disabled={loading}
                  className="w-full rounded-xl bg-blue-700 py-2.5 px-4 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-60"
                >
                  {loading ? 'Verifying...' : 'Verify & Sign In'}
                </button>
              </form>
            )}
          </div>

          <div className="mt-5 flex items-center justify-center gap-2 text-xs text-slate-500 dark:text-slate-400">
            <ShieldCheck className="h-4 w-4 text-blue-600" />
            <span>Soidr Mail · Secure @idr.ir Messaging Platform</span>
          </div>
        </div>
      </main>
    </div>
  );
};
