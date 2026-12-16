import React, { useEffect, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  DatabaseBackup,
  Globe,
  KeyRound,
  RefreshCw,
  Search,
  Send,
  Shield,
  ShieldAlert,
  UserCheck,
  UserX,
} from 'lucide-react';
import { apiFetch, ApiError, buildApiUrl } from '../lib/api.ts';
import type { DeliveryLogItem, DnsReport, UserProfile } from '../types/mail.ts';

interface AdminDashboardProps {
  user: UserProfile;
  onPromoted: () => Promise<void>;
}

export const AdminDashboard: React.FC<AdminDashboardProps> = ({ user, onPromoted }) => {
  const [bootstrapStatus, setBootstrapStatus] = useState<{ hasAdmin: boolean; envSecretConfigured: boolean } | null>(null);
  const [bootstrapSecret, setBootstrapSecret] = useState('');
  const [overview, setOverview] = useState<{
    users: { total: number; active: number; suspended: number; verified: number };
    mail: { totalEmails: number; sentEmails: number; draftEmails: number; spamEmails: number; queuedCount: number; failedCount: number; openSpamReports: number };
    storage: { totalAttachmentBytes: number; totalEmailBytes: number; totalQuotaBytes: number };
    systemHealth: { databaseOk: boolean; databaseDialect: string; smtpConfigured: boolean; imapConfigured: boolean; wsClients: number; uptimeSeconds: number; mailDomain: string };
  } | null>(null);
  const [usersList, setUsersList] = useState<Array<{
    id: number;
    username: string;
    email: string;
    role: string;
    status: string;
    emailVerified: boolean;
    emailCount: number;
    usedBytes: number;
    displayName: string;
  }>>([]);
  const [userSearch, setUserSearch] = useState('');
  const [spamReports, setSpamReports] = useState<Array<{
    id: number;
    reporter_email: string;
    sender_address: string;
    reason: string;
    status: string;
    created_at: string;
  }>>([]);
  const [deliveryLogs, setDeliveryLogs] = useState<DeliveryLogItem[]>([]);
  const [dnsReport, setDnsReport] = useState<DnsReport | null>(null);
  const [transportCheck, setTransportCheck] = useState<{
    smtp: { ok: boolean; mode: string; detail: string };
    imap: { ok: boolean; detail: string };
  } | null>(null);
  const [dkimGenerated, setDkimGenerated] = useState<{
    dnsRecordName: string;
    dnsRecordValue: string;
    privateKeyPem: string;
  } | null>(null);
  const [testToAddress, setTestToAddress] = useState('');
  const [testSendResult, setTestSendResult] = useState<{
    emailId: number;
    messageId: string;
    deliveryStatus: string;
    deliveryEvidence: string | null;
  } | null>(null);
  const [testingSend, setTestingSend] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadAllAdminData = async () => {
    setError(null);
    try {
      const [ov, us, sp, logs] = await Promise.all([
        apiFetch<NonNullable<typeof overview>>('/api/admin/overview'),
        apiFetch<{ users: typeof usersList }>(`/api/admin/users?q=${encodeURIComponent(userSearch)}`),
        apiFetch<{ reports: typeof spamReports }>('/api/admin/spam-reports'),
        apiFetch<{ logs: DeliveryLogItem[] }>('/api/admin/delivery-logs'),
      ]);
      setOverview(ov);
      setUsersList(us.users);
      setSpamReports(sp.reports);
      setDeliveryLogs(logs.logs);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load admin console.');
    }
  };

  useEffect(() => {
    if (user.role === 'admin') {
      loadAllAdminData();
    } else {
      apiFetch<{ hasAdmin: boolean; envSecretConfigured: boolean }>('/api/admin/bootstrap-status')
        .then(setBootstrapStatus)
        .catch(() => {});
    }
  }, [user.role]);

  const handleBootstrapClaim = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await apiFetch('/api/admin/bootstrap', {
        method: 'POST',
        body: JSON.stringify({ secret: bootstrapSecret }),
      });
      await onPromoted();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to claim administrator privileges.');
    }
  };

  const handleDnsCheck = async () => {
    setError(null);
    try {
      const rep = await apiFetch<DnsReport>('/api/admin/dns-check');
      setDnsReport(rep);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'DNS verification failed.');
    }
  };

  const handleVerifyTransport = async () => {
    setError(null);
    try {
      const res = await apiFetch<{
        smtp: { ok: boolean; mode: string; detail: string };
        imap: { ok: boolean; detail: string };
        dns: DnsReport;
      }>('/api/admin/verify-mail-transport', { method: 'POST' });
      setTransportCheck({ smtp: res.smtp, imap: res.imap });
      setDnsReport(res.dns);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Transport verification failed.');
    }
  };

  const handleGenerateDkim = async () => {
    setError(null);
    try {
      const res = await apiFetch<{
        dnsRecordName: string;
        dnsRecordValue: string;
        privateKeyPem: string;
      }>('/api/admin/dkim/generate', { method: 'POST', body: JSON.stringify({ selector: 'soidr' }) });
      setDkimGenerated(res);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to generate DKIM keypair.');
    }
  };

  const handleTestExternalSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!testToAddress.trim()) return;
    setError(null);
    setTestingSend(true);
    try {
      const res = await apiFetch<{
        emailId: number;
        messageId: string;
        deliveryStatus: string;
        deliveryEvidence: string | null;
      }>('/api/admin/test-external-send', {
        method: 'POST',
        body: JSON.stringify({ toAddress: testToAddress.trim() }),
      });
      setTestSendResult(res);
      loadAllAdminData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'External test send failed.');
    } finally {
      setTestingSend(false);
    }
  };

  const handleRetryQueue = async () => {
    setError(null);
    try {
      const res = await apiFetch<{ processed: number; sent: number; failed: number }>('/api/admin/queue/retry', {
        method: 'POST',
      });
      setNotice(`Queue retried: ${res.processed} processed, ${res.sent} sent, ${res.failed} failed.`);
      loadAllAdminData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to retry queue.');
    }
  };

  if (user.role !== 'admin') {
    return (
      <div className="h-full overflow-y-auto p-6 bg-white dark:bg-slate-900">
        <div className="mx-auto max-w-lg rounded-2xl border border-slate-200 p-6 space-y-4 dark:border-slate-800">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-blue-50 text-blue-700 dark:bg-blue-950 dark:text-blue-300">
              <Shield className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-lg font-bold text-slate-900 dark:text-white">Administrator Setup</h1>
              <p className="text-xs text-slate-500">
                Public registrations never grant admin privileges automatically.
              </p>
            </div>
          </div>

          {error && <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-700">{error}</div>}

          {bootstrapStatus && (!bootstrapStatus.hasAdmin || bootstrapStatus.envSecretConfigured) ? (
            <form onSubmit={handleBootstrapClaim} className="space-y-3">
              <p className="text-xs text-slate-600 dark:text-slate-300">
                {bootstrapStatus.envSecretConfigured
                  ? 'Enter ADMIN_BOOTSTRAP_SECRET to elevate your account to Administrator.'
                  : 'No administrator exists yet on this deployment. You can claim the initial Administrator role for this instance.'}
              </p>
              {bootstrapStatus.envSecretConfigured && (
                <input
                  type="password"
                  required
                  value={bootstrapSecret}
                  onChange={(e) => setBootstrapSecret(e.target.value)}
                  placeholder="ADMIN_BOOTSTRAP_SECRET"
                  className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800"
                />
              )}
              <button
                type="submit"
                className="rounded-xl bg-blue-700 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-800"
              >
                Activate Administrator Console
              </button>
            </form>
          ) : (
            <p className="text-xs text-slate-600 dark:text-slate-400">
              An administrator is already configured. Contact your system administrator or configure <code className="font-mono">ADMIN_BOOTSTRAP_SECRET</code> on the server.
            </p>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="h-full overflow-y-auto p-4 sm:p-6 space-y-6 bg-white dark:bg-slate-900">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900 dark:text-white">Soidr Mail Admin Console</h1>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Domain governance, user moderation, spam reports, delivery logs, and live DNS checks
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={handleVerifyTransport}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200"
          >
            <Activity className="h-3.5 w-3.5 text-blue-600" /> Test SMTP & IMAP
          </button>
          <button
            type="button"
            onClick={handleDnsCheck}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200"
          >
            <Globe className="h-3.5 w-3.5 text-blue-600" /> Check idr.ir DNS
          </button>
          <button
            type="button"
            onClick={handleGenerateDkim}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200"
          >
            <KeyRound className="h-3.5 w-3.5 text-blue-600" /> Generate DKIM Key
          </button>
          <a
            href={buildApiUrl('/api/admin/backup')}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200"
          >
            <DatabaseBackup className="h-3.5 w-3.5 text-blue-600" /> Database Backup
          </a>
          <button
            type="button"
            onClick={loadAllAdminData}
            className="inline-flex items-center gap-1.5 rounded-xl bg-blue-700 px-3 py-2 text-xs font-semibold text-white hover:bg-blue-800"
          >
            <RefreshCw className="h-3.5 w-3.5" /> Refresh
          </button>
        </div>
      </div>

      {error && <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-700">{error}</div>}
      {notice && <div className="rounded-xl border border-blue-200 bg-blue-50 p-3 text-xs text-blue-800">{notice}</div>}

      {overview && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="rounded-2xl border border-slate-200 p-4 dark:border-slate-800">
            <div className="text-xs text-slate-500">Users (Total / Active / Verified)</div>
            <div className="mt-1 text-xl font-bold tabular-nums text-slate-900 dark:text-white">
              {overview.users.total} · {overview.users.active} · {overview.users.verified}
            </div>
            <div className="mt-1 text-xs text-slate-500 tabular-nums">Suspended: {overview.users.suspended}</div>
          </div>
          <div className="rounded-2xl border border-slate-200 p-4 dark:border-slate-800">
            <div className="text-xs text-slate-500">Mail Volume (Total / Sent)</div>
            <div className="mt-1 text-xl font-bold tabular-nums text-blue-700 dark:text-blue-400">
              {overview.mail.totalEmails} · {overview.mail.sentEmails}
            </div>
            <div className="mt-1 text-xs text-slate-500 tabular-nums">
              Queued: {overview.mail.queuedCount} · Failed: {overview.mail.failedCount}
            </div>
          </div>
          <div className="rounded-2xl border border-slate-200 p-4 dark:border-slate-800">
            <div className="text-xs text-slate-500">Open Spam Reports</div>
            <div className="mt-1 text-xl font-bold tabular-nums text-amber-600">{overview.mail.openSpamReports}</div>
            <div className="mt-1 text-xs text-slate-500 tabular-nums">Spam folder items: {overview.mail.spamEmails}</div>
          </div>
          <div className="rounded-2xl border border-slate-200 p-4 dark:border-slate-800">
            <div className="flex items-center gap-1.5 text-xs text-slate-500">
              <Activity className="h-3.5 w-3.5 text-emerald-600" /> System Health ({overview.systemHealth.databaseDialect})
            </div>
            <div className="mt-1 text-sm font-semibold text-slate-900 dark:text-white">
              DB: {overview.systemHealth.databaseOk ? 'Healthy' : 'Error'} · SMTP:{' '}
              {overview.systemHealth.smtpConfigured ? 'Configured' : 'Unset'}
            </div>
            <div className="mt-1 text-xs text-slate-500 tabular-nums">
              IMAP: {overview.systemHealth.imapConfigured ? 'Configured' : 'Unset'} · WS Clients: {overview.systemHealth.wsClients}
            </div>
          </div>
        </div>
      )}

      {transportCheck && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
          <div className="rounded-2xl border border-slate-200 p-4 dark:border-slate-800">
            <div className="font-semibold">
              Outbound SMTP ({transportCheck.smtp.mode}):{' '}
              <span className={transportCheck.smtp.ok ? 'text-emerald-700' : 'text-red-600'}>
                {transportCheck.smtp.ok ? 'Connected' : 'Unavailable'}
              </span>
            </div>
            <div className="mt-1 font-mono text-slate-500 break-all">{transportCheck.smtp.detail}</div>
          </div>
          <div className="rounded-2xl border border-slate-200 p-4 dark:border-slate-800">
            <div className="font-semibold">
              Inbound IMAP:{' '}
              <span className={transportCheck.imap.ok ? 'text-emerald-700' : 'text-red-600'}>
                {transportCheck.imap.ok ? 'Connected' : 'Unavailable'}
              </span>
            </div>
            <div className="mt-1 font-mono text-slate-500 break-all">{transportCheck.imap.detail}</div>
          </div>
        </div>
      )}

      {/* Live External Email Test */}
      <div className="rounded-2xl border border-slate-200 p-5 space-y-3 dark:border-slate-800">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
              Two-Way External Delivery Test
            </h2>
            <p className="text-xs text-slate-500">
              Send a real SMTP message from {user.email} to Gmail, Outlook, Yahoo, or another external provider and inspect exact SMTP/delivery evidence.
            </p>
          </div>
        </div>
        <form onSubmit={handleTestExternalSend} className="flex flex-wrap gap-2">
          <input
            type="email"
            required
            value={testToAddress}
            onChange={(e) => setTestToAddress(e.target.value)}
            placeholder="External address (e.g., name@gmail.com)"
            className="min-w-[240px] flex-1 rounded-xl border border-slate-200 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-800"
          />
          <button
            type="submit"
            disabled={testingSend}
            className="inline-flex items-center gap-1.5 rounded-xl bg-blue-700 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-60"
          >
            <Send className="h-3.5 w-3.5" /> {testingSend ? 'Dispatching...' : 'Send Live External Test'}
          </button>
        </form>
        {testSendResult && (
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs space-y-1 dark:border-slate-700 dark:bg-slate-800/50">
            <div>
              <strong>Status:</strong> {testSendResult.deliveryStatus} · <strong>Message-ID:</strong>{' '}
              <code className="font-mono">{testSendResult.messageId}</code>
            </div>
            {testSendResult.deliveryEvidence && (
              <div className="font-mono text-slate-600 dark:text-slate-300 break-all">
                {testSendResult.deliveryEvidence}
              </div>
            )}
          </div>
        )}
      </div>

      {dkimGenerated && (
        <div className="rounded-2xl border border-blue-200 bg-blue-50/40 p-5 space-y-3 text-xs dark:border-slate-800 dark:bg-slate-800/40">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
            Generated 2048-bit DKIM Keypair
          </h2>
          <div>
            <div className="font-semibold text-slate-700 dark:text-slate-300">
              1. Add DNS TXT Record for <code className="font-mono">{dkimGenerated.dnsRecordName}</code>:
            </div>
            <textarea
              readOnly
              rows={3}
              value={dkimGenerated.dnsRecordValue}
              className="mt-1 w-full rounded-lg border border-slate-200 bg-white p-2 font-mono text-[11px] dark:border-slate-700 dark:bg-slate-900"
            />
          </div>
          <div>
            <div className="font-semibold text-slate-700 dark:text-slate-300">
              2. Set <code className="font-mono">DKIM_PRIVATE_KEY</code> in server environment secrets (never commit to Git):
            </div>
            <textarea
              readOnly
              rows={4}
              value={dkimGenerated.privateKeyPem}
              className="mt-1 w-full rounded-lg border border-slate-200 bg-white p-2 font-mono text-[11px] dark:border-slate-700 dark:bg-slate-900"
            />
          </div>
        </div>
      )}

      {dnsReport && (
        <div className="rounded-2xl border border-slate-200 p-5 space-y-3 dark:border-slate-800">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
              Live DNS & Mail Readiness Check ({dnsReport.domain})
            </h2>
            <span
              className={`text-xs font-semibold ${
                dnsReport.readyForExternalMail ? 'text-emerald-700' : 'text-amber-700 dark:text-amber-400'
              }`}
            >
              {dnsReport.readyForExternalMail ? 'Ready for External Mail' : 'Action Required for External Mail'}
            </span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
            <div className="rounded-xl border border-slate-200 p-3 dark:border-slate-800">
              <div className="font-semibold">MX Records: {dnsReport.mx.ok ? 'Verified' : 'Missing'}</div>
              <div className="mt-1 font-mono text-slate-500">
                {dnsReport.mx.ok
                  ? dnsReport.mx.records.map((r) => `${r.priority} ${r.exchange}`).join(', ')
                  : dnsReport.mx.error}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 p-3 dark:border-slate-800">
              <div className="font-semibold">SPF (TXT): {dnsReport.spf.ok ? 'Verified' : 'Missing'}</div>
              <div className="mt-1 font-mono text-slate-500 break-all">{dnsReport.spf.record || dnsReport.spf.error}</div>
            </div>
            <div className="rounded-xl border border-slate-200 p-3 dark:border-slate-800">
              <div className="font-semibold">DMARC: {dnsReport.dmarc.ok ? 'Verified' : 'Missing'}</div>
              <div className="mt-1 font-mono text-slate-500 break-all">{dnsReport.dmarc.record || dnsReport.dmarc.error}</div>
            </div>
            <div className="rounded-xl border border-slate-200 p-3 dark:border-slate-800">
              <div className="font-semibold">DKIM ({dnsReport.dkim.selector}): {dnsReport.dkim.ok ? 'Verified' : 'Missing'}</div>
              <div className="mt-1 font-mono text-slate-500 break-all">{dnsReport.dkim.record || dnsReport.dkim.error}</div>
            </div>
          </div>
        </div>
      )}

      {/* User Directory */}
      <div className="rounded-2xl border border-slate-200 p-5 space-y-4 dark:border-slate-800">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Users ({usersList.length})</h2>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              loadAllAdminData();
            }}
            className="flex gap-2"
          >
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-slate-400" />
              <input
                type="text"
                value={userSearch}
                onChange={(e) => setUserSearch(e.target.value)}
                placeholder="Search @idr.ir user..."
                className="rounded-xl border border-slate-200 pl-8 pr-3 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800"
              />
            </div>
            <button type="submit" className="rounded-xl bg-slate-100 px-3 py-1.5 text-xs font-medium dark:bg-slate-800">
              Search
            </button>
          </form>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 text-slate-500 dark:border-slate-800">
              <tr>
                <th className="py-2 pr-3">Account</th>
                <th className="py-2 pr-3">Role / Status</th>
                <th className="py-2 pr-3">Mail / Storage</th>
                <th className="py-2 text-right">Moderation</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {usersList.map((u) => (
                <tr key={u.id}>
                  <td className="py-2.5 pr-3">
                    <div className="font-medium text-slate-900 dark:text-white">{u.displayName}</div>
                    <div className="font-mono text-slate-500">{u.email}</div>
                  </td>
                  <td className="py-2.5 pr-3">
                    <span>{u.role}</span> ·{' '}
                    <span className={u.status === 'active' ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-600'}>
                      {u.status}
                    </span>
                  </td>
                  <td className="py-2.5 pr-3 tabular-nums text-slate-600 dark:text-slate-400">
                    {u.emailCount} msgs · {Math.ceil(u.usedBytes / 1024)} KB
                  </td>
                  <td className="py-2.5 text-right">
                    {u.id !== user.id &&
                      (u.status === 'active' ? (
                        <button
                          type="button"
                          onClick={async () => {
                            await apiFetch(`/api/admin/users/${u.id}/suspend`, { method: 'POST' });
                            loadAllAdminData();
                          }}
                          className="inline-flex items-center gap-1 rounded-lg border border-red-200 px-2.5 py-1 text-red-600 hover:bg-red-50"
                        >
                          <UserX className="h-3.5 w-3.5" /> Suspend
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={async () => {
                            await apiFetch(`/api/admin/users/${u.id}/reactivate`, { method: 'POST' });
                            loadAllAdminData();
                          }}
                          className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 px-2.5 py-1 text-emerald-700 hover:bg-emerald-50"
                        >
                          <UserCheck className="h-3.5 w-3.5" /> Reactivate
                        </button>
                      ))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Spam Reports & Delivery Logs */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="rounded-2xl border border-slate-200 p-5 space-y-3 dark:border-slate-800">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-white">
            <ShieldAlert className="h-4 w-4 text-amber-600" /> Spam Reports ({spamReports.length})
          </h2>
          {spamReports.length === 0 ? (
            <p className="text-xs text-slate-500">No spam reports filed.</p>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {spamReports.map((r) => (
                <div key={r.id} className="flex items-center justify-between py-2.5 text-xs">
                  <div>
                    <div className="font-medium text-slate-900 dark:text-white">{r.sender_address}</div>
                    <div className="text-slate-500">
                      Reported by {r.reporter_email} · {r.status}
                    </div>
                  </div>
                  {r.status === 'open' && (
                    <button
                      type="button"
                      onClick={async () => {
                        await apiFetch(`/api/admin/spam-reports/${r.id}`, {
                          method: 'PATCH',
                          body: JSON.stringify({ status: 'resolved' }),
                        });
                        loadAllAdminData();
                      }}
                      className="inline-flex items-center gap-1 rounded-lg bg-blue-50 px-2.5 py-1 text-blue-700 hover:bg-blue-100"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" /> Resolve
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="rounded-2xl border border-slate-200 p-5 space-y-3 dark:border-slate-800">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
              Delivery Logs ({deliveryLogs.length})
            </h2>
            <button
              type="button"
              onClick={handleRetryQueue}
              className="rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200"
            >
              Retry Failed Queue
            </button>
          </div>
          {deliveryLogs.length === 0 ? (
            <p className="text-xs text-slate-500">No delivery logs recorded yet.</p>
          ) : (
            <div className="max-h-72 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
              {deliveryLogs.map((log) => (
                <div key={log.id} className="py-2 text-xs">
                  <div className="flex justify-between font-medium">
                    <span className="truncate max-w-[260px]">
                      {log.sender_address} → {log.recipient_address}
                    </span>
                    <span
                      className={
                        log.status === 'delivered' || log.status === 'sent'
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-red-600'
                      }
                    >
                      {log.status}
                    </span>
                  </div>
                  <div className="text-slate-500 truncate">{log.error_message || log.smtp_response}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
