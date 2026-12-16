import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Filter,
  Globe,
  KeyRound,
  LogOut,
  Mail,
  Palette,
  Plus,
  Shield,
  Trash2,
  User,
} from 'lucide-react';
import { apiFetch, ApiError } from '../lib/api.ts';
import { LANGUAGE_LABELS, type SupportedLanguage } from '../lib/i18n.ts';
import type { FilterRule, FolderItem, UserProfile, UserSettings } from '../types/mail.ts';
import { PWAInstallButton } from './PWAInstallButton.tsx';

interface SettingsViewProps {
  user: UserProfile;
  settings: UserSettings;
  folders: FolderItem[];
  onReloadMe: () => Promise<void>;
  onLoggedOut: () => void;
}

type SettingsTab = 'account' | 'security' | 'appearance' | 'email';

export const SettingsView: React.FC<SettingsViewProps> = ({
  user,
  settings,
  folders,
  onReloadMe,
  onLoggedOut,
}) => {
  const [tab, setTab] = useState<SettingsTab>('account');
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Account fields
  const [displayName, setDisplayName] = useState(user.displayName);
  const [avatarDataUrl, setAvatarDataUrl] = useState<string | null>(user.avatarDataUrl);
  const [recoveryEmail, setRecoveryEmail] = useState(user.recoveryEmail || '');
  const [recoveryPhone, setRecoveryPhone] = useState(user.recoveryPhone || '');
  const [verifyCode, setVerifyCode] = useState('');
  const [deletePassword, setDeletePassword] = useState('');

  // Security fields
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [totpQr, setTotpQr] = useState<string | null>(null);
  const [totpSecret, setTotpSecret] = useState<string | null>(null);
  const [totpConfirmCode, setTotpConfirmCode] = useState('');
  const [backupCodes, setBackupCodes] = useState<string[]>([]);
  const [disable2faPw, setDisable2faPw] = useState('');
  const [sessions, setSessions] = useState<
    Array<{ id: number; device_name: string | null; ip_address: string; last_seen_at: string; isCurrent: boolean }>
  >([]);
  const [loginHistory, setLoginHistory] = useState<
    Array<{ id: number; username_attempted: string; ip_address: string; success: boolean; reason: string; created_at: string }>
  >([]);

  // Appearance & Language
  const [theme, setTheme] = useState<'light' | 'dark' | 'system'>(settings.theme);
  const [accentColor, setAccentColor] = useState(settings.accentColor);
  const [layoutDensity, setLayoutDensity] = useState<'comfortable' | 'compact'>(settings.layoutDensity);
  const [language, setLanguage] = useState(settings.language);

  // Email Settings & Rules
  const [signature, setSignature] = useState(settings.signature);
  const [defaultReplyMode, setDefaultReplyMode] = useState<'reply' | 'reply_all'>(settings.defaultReplyMode);
  const [notificationsEnabled, setNotificationsEnabled] = useState(settings.notificationsEnabled);
  const [notificationSound, setNotificationSound] = useState(settings.notificationSound);
  const [readReceipts, setReadReceipts] = useState(settings.readReceipts);
  const [blockRemoteImages, setBlockRemoteImages] = useState(settings.blockRemoteImages);
  const [vacationEnabled, setVacationEnabled] = useState(settings.vacationEnabled);
  const [vacationSubject, setVacationSubject] = useState(settings.vacationSubject);
  const [vacationBody, setVacationBody] = useState(settings.vacationBody);
  const [autoForwardTo, setAutoForwardTo] = useState(settings.autoForwardTo);
  const [aiEnabled, setAiEnabled] = useState(settings.aiEnabled);

  // Custom Filter Rules
  const [filters, setFilters] = useState<FilterRule[]>([]);
  const [ruleName, setRuleName] = useState('');
  const [matchField, setMatchField] = useState<'from' | 'to' | 'subject' | 'body'>('from');
  const [matchValue, setMatchValue] = useState('');
  const [actionType, setActionType] = useState<'move_folder' | 'mark_read' | 'star' | 'mark_spam' | 'archive' | 'delete'>('move_folder');
  const [actionValue, setActionValue] = useState('archive');

  const loadSecurityData = async () => {
    try {
      const [sRes, hRes] = await Promise.all([
        apiFetch<{ sessions: typeof sessions }>('/api/auth/sessions'),
        apiFetch<{ history: typeof loginHistory }>('/api/auth/login-history'),
      ]);
      setSessions(sRes.sessions);
      setLoginHistory(hRes.history);
    } catch {
      // ignore
    }
  };

  const loadFilters = async () => {
    try {
      const res = await apiFetch<{ filters: FilterRule[] }>('/api/emails/filters');
      setFilters(res.filters);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    if (tab === 'security') loadSecurityData();
    if (tab === 'email') loadFilters();
  }, [tab]);

  const saveSettings = async (payload: Record<string, unknown>, msg = 'Settings saved.') => {
    setError(null);
    setNotice(null);
    setSaving(true);
    try {
      await apiFetch('/api/settings', {
        method: 'PATCH',
        body: JSON.stringify(payload),
      });
      await onReloadMe();
      setNotice(msg);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to save settings.');
    } finally {
      setSaving(false);
    }
  };

  const handleAvatarUpload = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > 1024 * 1024) {
      setError('Profile photo must be under 1 MB.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => setAvatarDataUrl(String(reader.result || ''));
    reader.readAsDataURL(file);
  };

  const handleVerifyEmail = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await apiFetch('/api/auth/verify-email', {
        method: 'POST',
        body: JSON.stringify({ code: verifyCode }),
      });
      setVerifyCode('');
      await onReloadMe();
      setNotice('Email verified successfully.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Verification failed.');
    }
  };

  const handleResendVerify = async () => {
    setError(null);
    try {
      await apiFetch('/api/auth/resend-verification', { method: 'POST' });
      setNotice('Verification code sent to your recovery email.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to send verification code.');
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await apiFetch('/api/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      setCurrentPassword('');
      setNewPassword('');
      setNotice('Password updated.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to change password.');
    }
  };

  const handleSetup2fa = async () => {
    setError(null);
    try {
      const res = await apiFetch<{ secret: string; qrDataUrl: string }>('/api/auth/2fa/setup', {
        method: 'POST',
      });
      setTotpSecret(res.secret);
      setTotpQr(res.qrDataUrl);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to initialize 2FA.');
    }
  };

  const handleEnable2fa = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      const res = await apiFetch<{ backupCodes: string[] }>('/api/auth/2fa/enable', {
        method: 'POST',
        body: JSON.stringify({ code: totpConfirmCode }),
      });
      setBackupCodes(res.backupCodes);
      setTotpQr(null);
      setTotpSecret(null);
      setTotpConfirmCode('');
      await onReloadMe();
      setNotice('Two-Factor Authentication enabled. Save your backup codes securely.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Invalid TOTP code.');
    }
  };

  const handleDisable2fa = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await apiFetch('/api/auth/2fa/disable', {
        method: 'POST',
        body: JSON.stringify({ password: disable2faPw }),
      });
      setDisable2faPw('');
      await onReloadMe();
      setNotice('Two-Factor Authentication disabled.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to disable 2FA.');
    }
  };

  const handleLogoutAll = async () => {
    await apiFetch('/api/auth/logout-all', { method: 'POST' });
    onLoggedOut();
  };

  const handleDeleteAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await apiFetch('/api/auth/account', {
        method: 'DELETE',
        body: JSON.stringify({ password: deletePassword }),
      });
      onLoggedOut();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to delete account.');
    }
  };

  const handleCreateFilter = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await apiFetch('/api/emails/filters', {
        method: 'POST',
        body: JSON.stringify({ name: ruleName, matchField, matchValue, actionType, actionValue }),
      });
      setRuleName('');
      setMatchValue('');
      loadFilters();
      setNotice('Filter rule created.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to create rule.');
    }
  };

  return (
    <div className="h-full overflow-y-auto p-4 sm:p-6 space-y-6 bg-white dark:bg-slate-900">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900 dark:text-white">Settings</h1>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Manage account security, appearance, language, and @idr.ir mailbox behavior
          </p>
        </div>
        <PWAInstallButton />
      </div>

      <div className="flex flex-wrap gap-1 border-b border-slate-200 dark:border-slate-800">
        {[
          { id: 'account', label: 'Account', icon: User },
          { id: 'security', label: 'Security & 2FA', icon: Shield },
          { id: 'appearance', label: 'Appearance & Language', icon: Palette },
          { id: 'email', label: 'Email, Rules & AI', icon: Mail },
        ].map((item) => {
          const Icon = item.icon;
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                setTab(item.id as SettingsTab);
                setError(null);
                setNotice(null);
              }}
              className={`inline-flex items-center gap-2 border-b-2 px-4 py-2.5 text-xs sm:text-sm font-medium transition-colors whitespace-nowrap ${
                active
                  ? 'border-blue-700 text-blue-700 dark:border-blue-400 dark:text-blue-400'
                  : 'border-transparent text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
              }`}
            >
              <Icon className="h-4 w-4" />
              {item.label}
            </button>
          );
        })}
      </div>

      {error && <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-700">{error}</div>}
      {notice && (
        <div className="flex items-center gap-2 rounded-xl border border-blue-200 bg-blue-50 p-3 text-xs text-blue-800">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      {tab === 'account' && (
        <div className="max-w-2xl space-y-6">
          <div className="rounded-2xl border border-slate-200 p-5 space-y-4 dark:border-slate-800">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Profile Information</h2>

            <div className="flex items-center gap-4">
              {avatarDataUrl ? (
                <img src={avatarDataUrl} alt={user.displayName} className="h-14 w-14 rounded-full object-cover border border-slate-200" />
              ) : (
                <div className="flex h-14 w-14 items-center justify-center rounded-full bg-blue-700 text-lg font-bold text-white">
                  {user.displayName.slice(0, 1).toUpperCase()}
                </div>
              )}
              <div>
                <label className="cursor-pointer rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200">
                  Change Profile Photo
                  <input
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(e) => handleAvatarUpload(e.target.files?.[0])}
                  />
                </label>
                <p className="mt-1 text-xs text-slate-500 font-mono">{user.email}</p>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">Display Name</label>
                <input
                  type="text"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">Username</label>
                <input
                  type="text"
                  disabled
                  value={user.username}
                  className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-500 dark:border-slate-700 dark:bg-slate-800/60"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">Recovery Email</label>
                <input
                  type="email"
                  value={recoveryEmail}
                  onChange={(e) => setRecoveryEmail(e.target.value)}
                  placeholder="recovery@gmail.com"
                  className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">Recovery Phone</label>
                <input
                  type="tel"
                  value={recoveryPhone}
                  onChange={(e) => setRecoveryPhone(e.target.value)}
                  placeholder="+91..."
                  className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                />
              </div>
            </div>

            <button
              type="button"
              disabled={saving}
              onClick={() => saveSettings({ displayName, avatarDataUrl, recoveryEmail, recoveryPhone })}
              className="rounded-xl bg-blue-700 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-800"
            >
              {saving ? 'Saving...' : 'Save Account Profile'}
            </button>
          </div>

          {!user.emailVerified && (
            <form onSubmit={handleVerifyEmail} className="rounded-2xl border border-amber-200 bg-amber-50/40 p-5 space-y-3 dark:border-amber-900/50 dark:bg-amber-950/20">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-white">Verify Your Account</h3>
              <p className="text-xs text-slate-600 dark:text-slate-300">
                Enter the 6-digit verification code sent to your recovery email.
              </p>
              <div className="flex flex-wrap gap-2">
                <input
                  type="text"
                  value={verifyCode}
                  onChange={(e) => setVerifyCode(e.target.value)}
                  placeholder="6-digit OTP"
                  className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-mono dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                />
                <button
                  type="submit"
                  className="rounded-xl bg-blue-700 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-800"
                >
                  Verify Code
                </button>
                <button
                  type="button"
                  onClick={handleResendVerify}
                  className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                >
                  Resend Verification Email
                </button>
              </div>
            </form>
          )}

          <form onSubmit={handleDeleteAccount} className="rounded-2xl border border-red-200 p-5 space-y-3 dark:border-red-900/50">
            <h3 className="text-sm font-semibold text-red-700 dark:text-red-400">Delete Account</h3>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              Permanently deletes your @idr.ir mailbox, emails, attachments, and contacts.
            </p>
            <div className="flex flex-wrap gap-2">
              <input
                type="password"
                required
                value={deletePassword}
                onChange={(e) => setDeletePassword(e.target.value)}
                placeholder="Confirm password"
                className="rounded-xl border border-slate-200 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
              />
              <button
                type="submit"
                className="rounded-xl bg-red-600 px-4 py-2 text-xs font-semibold text-white hover:bg-red-700"
              >
                Delete My Account
              </button>
            </div>
          </form>
        </div>
      )}

      {tab === 'security' && (
        <div className="max-w-3xl space-y-6">
          <form onSubmit={handleChangePassword} className="rounded-2xl border border-slate-200 p-5 space-y-3 dark:border-slate-800">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Change Password</h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <input
                type="password"
                required
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                placeholder="Current password"
                className="rounded-xl border border-slate-200 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
              />
              <input
                type="password"
                required
                minLength={8}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="New strong password"
                className="rounded-xl border border-slate-200 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
              />
            </div>
            <button type="submit" className="rounded-xl bg-blue-700 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-800">
              Update Password
            </button>
          </form>

          <div className="rounded-2xl border border-slate-200 p-5 space-y-4 dark:border-slate-800">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                  Two-Factor Authentication (TOTP)
                </h2>
                <p className="text-xs text-slate-500">
                  Status: {user.totpEnabled ? 'Enabled' : 'Disabled'}
                </p>
              </div>
              {!user.totpEnabled && !totpQr && (
                <button
                  type="button"
                  onClick={handleSetup2fa}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-blue-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-800"
                >
                  <KeyRound className="h-3.5 w-3.5" /> Set Up Authenticator
                </button>
              )}
            </div>

            {totpQr && (
              <form onSubmit={handleEnable2fa} className="space-y-3 border-t border-slate-100 pt-4 dark:border-slate-800">
                <p className="text-xs text-slate-600 dark:text-slate-300">
                  Scan this QR code in Google Authenticator, Authy, or 1Password, then enter the 6-digit code below.
                </p>
                <div className="flex flex-wrap items-center gap-4">
                  <img src={totpQr} alt="2FA QR Code" className="h-36 w-36 rounded-xl border border-slate-200 bg-white p-1" />
                  <div className="space-y-2">
                    <div className="text-xs text-slate-500">Manual secret key:</div>
                    <code className="block rounded-lg bg-slate-100 px-3 py-1.5 text-xs font-mono dark:bg-slate-800">
                      {totpSecret}
                    </code>
                    <div className="flex gap-2 pt-2">
                      <input
                        type="text"
                        required
                        value={totpConfirmCode}
                        onChange={(e) => setTotpConfirmCode(e.target.value)}
                        placeholder="6-digit code"
                        className="w-36 rounded-xl border border-slate-200 px-3 py-2 text-sm font-mono dark:border-slate-700 dark:bg-slate-800"
                      />
                      <button
                        type="submit"
                        className="rounded-xl bg-blue-700 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-800"
                      >
                        Enable 2FA
                      </button>
                    </div>
                  </div>
                </div>
              </form>
            )}

            {backupCodes.length > 0 && (
              <div className="rounded-xl border border-amber-200 bg-amber-50/50 p-4 dark:border-amber-900/50 dark:bg-amber-950/30">
                <p className="text-xs font-semibold text-slate-900 dark:text-white mb-2">
                  Save these single-use backup recovery codes:
                </p>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono text-xs">
                  {backupCodes.map((c) => (
                    <span key={c} className="rounded bg-white px-2 py-1 text-center border border-amber-200 dark:bg-slate-900">
                      {c}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {user.totpEnabled && (
              <form onSubmit={handleDisable2fa} className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3 dark:border-slate-800">
                <input
                  type="password"
                  required
                  value={disable2faPw}
                  onChange={(e) => setDisable2faPw(e.target.value)}
                  placeholder="Password to disable 2FA"
                  className="rounded-xl border border-slate-200 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800"
                />
                <button
                  type="submit"
                  className="rounded-xl border border-red-200 px-3 py-2 text-xs font-semibold text-red-600 hover:bg-red-50"
                >
                  Disable 2FA
                </button>
              </form>
            )}
          </div>

          <div className="rounded-2xl border border-slate-200 p-5 space-y-3 dark:border-slate-800">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Active Devices & Sessions</h2>
              <button
                type="button"
                onClick={handleLogoutAll}
                className="inline-flex items-center gap-1.5 rounded-xl border border-red-200 px-3 py-1.5 text-xs font-semibold text-red-600 hover:bg-red-50"
              >
                <LogOut className="h-3.5 w-3.5" /> Logout All Devices
              </button>
            </div>
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {sessions.map((s) => (
                <div key={s.id} className="flex items-center justify-between py-2.5 text-xs">
                  <div>
                    <div className="font-medium text-slate-900 dark:text-white">
                      {s.device_name || 'Web Session'} {s.isCurrent ? '(Current)' : ''}
                    </div>
                    <div className="text-slate-500 tabular-nums">
                      IP: {s.ip_address || 'unknown'} · Last seen: {new Date(s.last_seen_at).toLocaleString()}
                    </div>
                  </div>
                  {!s.isCurrent && (
                    <button
                      type="button"
                      onClick={async () => {
                        await apiFetch(`/api/auth/sessions/${s.id}`, { method: 'DELETE' });
                        loadSecurityData();
                      }}
                      className="text-red-600 hover:underline"
                    >
                      Revoke
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>

          <div className="rounded-2xl border border-slate-200 p-5 space-y-3 dark:border-slate-800">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Recent Login History</h2>
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {loginHistory.slice(0, 10).map((h) => (
                <div key={h.id} className="flex items-center justify-between py-2 text-xs">
                  <div>
                    <span className={h.success ? 'font-medium text-emerald-700 dark:text-emerald-400' : 'font-medium text-red-600'}>
                      {h.success ? 'Success' : 'Failed'}
                    </span>{' '}
                    · {h.reason} · IP {h.ip_address || 'unknown'}
                  </div>
                  <span className="text-slate-500 tabular-nums">{new Date(h.created_at).toLocaleString()}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {tab === 'appearance' && (
        <div className="max-w-2xl space-y-6 rounded-2xl border border-slate-200 p-5 dark:border-slate-800">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">Theme Mode</label>
              <select
                value={theme}
                onChange={(e) => setTheme(e.target.value as 'light' | 'dark' | 'system')}
                className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
              >
                <option value="light">Light Mode</option>
                <option value="dark">Dark Mode</option>
                <option value="system">Automatic (System)</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">Layout Density</label>
              <select
                value={layoutDensity}
                onChange={(e) => setLayoutDensity(e.target.value as 'comfortable' | 'compact')}
                className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
              >
                <option value="comfortable">Comfortable</option>
                <option value="compact">Compact</option>
              </select>
            </div>
            <div>
              <label className="flex items-center gap-1.5 text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                <Globe className="h-3.5 w-3.5" /> Language
              </label>
              <select
                value={language}
                onChange={(e) => setLanguage(e.target.value)}
                className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
              >
                {Object.entries(LANGUAGE_LABELS).map(([code, label]) => (
                  <option key={code} value={code as SupportedLanguage}>
                    {label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">Accent Color</label>
              <div className="flex items-center gap-2 pt-1">
                {['#1D4ED8', '#0284C7', '#0F766E', '#4338CA'].map((color) => (
                  <button
                    key={color}
                    type="button"
                    onClick={() => setAccentColor(color)}
                    className={`h-7 w-7 rounded-full border-2 ${
                      accentColor === color ? 'border-slate-900 dark:border-white scale-110' : 'border-transparent'
                    }`}
                    style={{ backgroundColor: color }}
                    aria-label={`Select accent ${color}`}
                  />
                ))}
              </div>
            </div>
          </div>

          <button
            type="button"
            disabled={saving}
            onClick={() => saveSettings({ theme, accentColor, layoutDensity, language })}
            className="rounded-xl bg-blue-700 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-800"
          >
            {saving ? 'Saving...' : 'Save Appearance & Language'}
          </button>
        </div>
      )}

      {tab === 'email' && (
        <div className="max-w-3xl space-y-6">
          <div className="rounded-2xl border border-slate-200 p-5 space-y-4 dark:border-slate-800">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Mailbox Preferences</h2>

            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">Email Signature</label>
              <textarea
                rows={3}
                value={signature}
                onChange={(e) => setSignature(e.target.value)}
                placeholder="Best regards,&#10;Your Name"
                className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                  Default Reply Mode
                </label>
                <select
                  value={defaultReplyMode}
                  onChange={(e) => setDefaultReplyMode(e.target.value as 'reply' | 'reply_all')}
                  className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                >
                  <option value="reply">Reply</option>
                  <option value="reply_all">Reply All</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                  Auto-Forward Incoming Mail To
                </label>
                <input
                  type="email"
                  value={autoForwardTo}
                  onChange={(e) => setAutoForwardTo(e.target.value)}
                  placeholder="Optional forwarding email"
                  className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 text-sm">
              {[
                { label: 'Desktop Notifications', checked: notificationsEnabled, set: setNotificationsEnabled },
                { label: 'Notification Sound', checked: notificationSound, set: setNotificationSound },
                { label: 'Block Remote Images', checked: blockRemoteImages, set: setBlockRemoteImages },
                { label: 'Request Read Receipts', checked: readReceipts, set: setReadReceipts },
                { label: 'Enable AI Smart Features', checked: aiEnabled, set: setAiEnabled },
                { label: 'Vacation Auto-Responder', checked: vacationEnabled, set: setVacationEnabled },
              ].map((toggle) => (
                <label key={toggle.label} className="flex items-center gap-2.5 text-xs font-medium text-slate-700 dark:text-slate-300">
                  <input
                    type="checkbox"
                    checked={toggle.checked}
                    onChange={(e) => toggle.set(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                  />
                  {toggle.label}
                </label>
              ))}
            </div>

            {vacationEnabled && (
              <div className="space-y-2 rounded-xl border border-slate-200 p-3 dark:border-slate-700">
                <input
                  type="text"
                  value={vacationSubject}
                  onChange={(e) => setVacationSubject(e.target.value)}
                  placeholder="Out of Office Subject"
                  className="w-full rounded-lg border border-slate-200 px-3 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-800"
                />
                <textarea
                  rows={2}
                  value={vacationBody}
                  onChange={(e) => setVacationBody(e.target.value)}
                  placeholder="Auto-reply message body..."
                  className="w-full rounded-lg border border-slate-200 px-3 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-800"
                />
              </div>
            )}

            <button
              type="button"
              disabled={saving}
              onClick={() =>
                saveSettings({
                  signature,
                  defaultReplyMode,
                  notificationsEnabled,
                  notificationSound,
                  readReceipts,
                  blockRemoteImages,
                  vacationEnabled,
                  vacationSubject,
                  vacationBody,
                  autoForwardTo,
                  aiEnabled,
                })
              }
              className="rounded-xl bg-blue-700 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-800"
            >
              {saving ? 'Saving...' : 'Save Email Preferences'}
            </button>
          </div>

          <div className="rounded-2xl border border-slate-200 p-5 space-y-4 dark:border-slate-800">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-white">
              <Filter className="h-4 w-4 text-blue-600" /> Custom Inbox Filters & Rules
            </div>
            <form onSubmit={handleCreateFilter} className="grid grid-cols-1 sm:grid-cols-5 gap-2">
              <input
                type="text"
                required
                value={ruleName}
                onChange={(e) => setRuleName(e.target.value)}
                placeholder="Rule name"
                className="rounded-xl border border-slate-200 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-800"
              />
              <select
                value={matchField}
                onChange={(e) => setMatchField(e.target.value as 'from' | 'to' | 'subject' | 'body')}
                className="rounded-xl border border-slate-200 px-2.5 py-2 text-xs dark:border-slate-700 dark:bg-slate-800"
              >
                <option value="from">From contains</option>
                <option value="to">To contains</option>
                <option value="subject">Subject contains</option>
                <option value="body">Body contains</option>
              </select>
              <input
                type="text"
                required
                value={matchValue}
                onChange={(e) => setMatchValue(e.target.value)}
                placeholder="Match value..."
                className="rounded-xl border border-slate-200 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-800"
              />
              <select
                value={actionType}
                onChange={(e) => setActionType(e.target.value as typeof actionType)}
                className="rounded-xl border border-slate-200 px-2.5 py-2 text-xs dark:border-slate-700 dark:bg-slate-800"
              >
                <option value="move_folder">Move to folder</option>
                <option value="mark_read">Mark as read</option>
                <option value="star">Star message</option>
                <option value="archive">Archive</option>
                <option value="mark_spam">Mark as spam</option>
                <option value="delete">Move to trash</option>
              </select>
              {actionType === 'move_folder' ? (
                <div className="flex gap-1">
                  <select
                    value={actionValue}
                    onChange={(e) => setActionValue(e.target.value)}
                    className="min-w-0 flex-1 rounded-xl border border-slate-200 px-2 py-2 text-xs dark:border-slate-700 dark:bg-slate-800"
                  >
                    {folders.map((f) => (
                      <option key={f.slug} value={f.slug}>
                        {f.name}
                      </option>
                    ))}
                  </select>
                  <button type="submit" className="rounded-xl bg-blue-700 px-3 text-white hover:bg-blue-800">
                    <Plus className="h-4 w-4" />
                  </button>
                </div>
              ) : (
                <button
                  type="submit"
                  className="inline-flex items-center justify-center gap-1 rounded-xl bg-blue-700 px-3 py-2 text-xs font-semibold text-white hover:bg-blue-800"
                >
                  <Plus className="h-3.5 w-3.5" /> Add Rule
                </button>
              )}
            </form>

            {filters.length > 0 && (
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {filters.map((f) => (
                  <div key={f.id} className="flex items-center justify-between py-2 text-xs">
                    <span>
                      <strong>{f.name}</strong> · If {f.matchField} contains "{f.matchValue}" → {f.actionType}{' '}
                      {f.actionType === 'move_folder' ? `(${f.actionValue})` : ''}
                    </span>
                    <button
                      type="button"
                      onClick={async () => {
                        await apiFetch(`/api/emails/filters/${f.id}`, { method: 'DELETE' });
                        loadFilters();
                      }}
                      className="text-slate-400 hover:text-red-600"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
