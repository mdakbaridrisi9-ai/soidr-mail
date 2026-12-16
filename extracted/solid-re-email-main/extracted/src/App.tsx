import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  Bell,
  Clock,
  Edit3,
  FileText,
  Folder,
  FolderPlus,
  HardDrive,
  Inbox,
  LogOut,
  Mail,
  Menu,
  Paperclip,
  RefreshCw,
  Search,
  Send,
  Settings,
  Shield,
  SlidersHorizontal,
  Sparkles,
  Star,
  Trash2,
  UserPlus,
  Users,
  WifiOff,
  X,
} from 'lucide-react';
import { AdminDashboard } from './components/AdminDashboard.tsx';
import { AuthScreen } from './components/AuthScreen.tsx';
import { type ComposeInitialData, ComposeModal } from './components/ComposeModal.tsx';
import { ContactsView } from './components/ContactsView.tsx';
import { EmailReader, formatDeliveryStatusLabel } from './components/EmailReader.tsx';
import { PWAInstallButton } from './components/PWAInstallButton.tsx';
import { SettingsView } from './components/SettingsView.tsx';
import { SoidrLogo } from './components/SoidrLogo.tsx';
import { SplashScreen } from './components/SplashScreen.tsx';
import { StorageView } from './components/StorageView.tsx';
import { useOnlineStatus } from './hooks/useOnlineStatus.ts';
import { apiFetch, getWebSocketUrl, setInMemorySessionToken } from './lib/api.ts';
import { t } from './lib/i18n.ts';
import type {
  ContactItem,
  EmailDetail,
  EmailSummary,
  FolderItem,
  NotificationItem,
  StoredAccountSession,
  UserProfile,
  UserSettings,
} from './types/mail.ts';

type ActiveSection = 'mail' | 'contacts' | 'storage' | 'settings' | 'admin';

const DEFAULT_SETTINGS: UserSettings = {
  theme: 'light',
  accentColor: '#1D4ED8',
  layoutDensity: 'comfortable',
  language: 'en',
  signature: '',
  defaultReplyMode: 'reply',
  notificationsEnabled: true,
  notificationSound: true,
  readReceipts: false,
  blockRemoteImages: true,
  vacationEnabled: false,
  vacationSubject: '',
  vacationBody: '',
  autoForwardTo: '',
  aiEnabled: true,
};

function playNotificationTone() {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(660, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(880, ctx.currentTime + 0.12);
    gain.gain.setValueAtTime(0.06, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.25);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.25);
  } catch {
    // Ignore audio context autoplay restriction
  }
}

export default function App() {
  const isOnline = useOnlineStatus();

  const [bootReady, setBootReady] = useState(false);
  const [user, setUser] = useState<UserProfile | null>(null);
  const [settings, setSettings] = useState<UserSettings>(DEFAULT_SETTINGS);
  const [accounts, setAccounts] = useState<StoredAccountSession[]>([]);
  const [showAddAccount, setShowAddAccount] = useState(false);

  const [section, setSection] = useState<ActiveSection>('mail');
  const [activeFolder, setActiveFolder] = useState<string>('inbox');
  const [folders, setFolders] = useState<FolderItem[]>([]);
  const [emails, setEmails] = useState<EmailSummary[]>([]);
  const [loadingEmails, setLoadingEmails] = useState(false);
  const [selectedEmail, setSelectedEmail] = useState<{ email: EmailDetail; thread: EmailDetail[] } | null>(null);

  const [contacts, setContacts] = useState<ContactItem[]>([]);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [showNotifications, setShowNotifications] = useState(false);
  const [showAccountMenu, setShowAccountMenu] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  // Search & Advanced filters
  const [searchQuery, setSearchQuery] = useState('');
  const [showAdvancedSearch, setShowAdvancedSearch] = useState(false);
  const [advFrom, setAdvFrom] = useState('');
  const [advTo, setAdvTo] = useState('');
  const [advSubject, setAdvSubject] = useState('');
  const [advDateFrom, setAdvDateFrom] = useState('');
  const [advDateTo, setAdvDateTo] = useState('');
  const [advUnreadOnly, setAdvUnreadOnly] = useState(false);
  const [advStarredOnly, setAdvStarredOnly] = useState(false);
  const [advHasAtt, setAdvHasAtt] = useState(false);

  // Custom folder modal
  const [newFolderName, setNewFolderName] = useState('');
  const [showNewFolderInput, setShowNewFolderInput] = useState(false);

  // Compose & Undo Send
  const [composeOpen, setComposeOpen] = useState(false);
  const [composeData, setComposeData] = useState<ComposeInitialData | null>(null);
  const [undoState, setUndoState] = useState<{ emailId: number; scheduled: boolean } | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [bannerMsg, setBannerMsg] = useState<string | null>(null);

  const wsRef = useRef<WebSocket | null>(null);

  // Theme application on <html>
  useEffect(() => {
    const applyTheme = () => {
      const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
      const shouldDark = settings.theme === 'dark' || (settings.theme === 'system' && prefersDark);
      document.documentElement.classList.toggle('dark', shouldDark);
    };
    applyTheme();
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    mq.addEventListener('change', applyTheme);
    return () => mq.removeEventListener('change', applyTheme);
  }, [settings.theme]);

  const loadMe = useCallback(async () => {
    try {
      const res = await apiFetch<{ user: UserProfile; settings: UserSettings }>('/api/auth/me');
      setUser(res.user);
      setSettings(res.settings);
      return true;
    } catch {
      setUser(null);
      return false;
    }
  }, []);

  const loadCountsAndFolders = useCallback(async () => {
    try {
      const res = await apiFetch<{ folders: FolderItem[] }>('/api/emails/counts');
      setFolders(res.folders);
    } catch {
      // ignore when offline
    }
  }, []);

  const loadEmails = useCallback(async () => {
    if (!user) return;
    setLoadingEmails(true);
    try {
      const qs = new URLSearchParams({ folder: activeFolder });
      if (searchQuery.trim()) qs.set('q', searchQuery.trim());
      if (advFrom.trim()) qs.set('from', advFrom.trim());
      if (advTo.trim()) qs.set('to', advTo.trim());
      if (advSubject.trim()) qs.set('subject', advSubject.trim());
      if (advDateFrom) qs.set('dateFrom', advDateFrom);
      if (advDateTo) qs.set('dateTo', advDateTo);
      if (advUnreadOnly) qs.set('unread', '1');
      if (advStarredOnly) qs.set('starred', '1');
      if (advHasAtt) qs.set('hasAttachment', '1');

      const res = await apiFetch<{ emails: EmailSummary[] }>(`/api/emails?${qs.toString()}`);
      setEmails(res.emails);
      localStorage.setItem(`soidr_cache_${user.id}_${activeFolder}`, JSON.stringify(res.emails));
    } catch {
      const cached = localStorage.getItem(`soidr_cache_${user.id}_${activeFolder}`);
      if (cached) {
        setEmails(JSON.parse(cached) as EmailSummary[]);
      }
    } finally {
      setLoadingEmails(false);
    }
  }, [
    user,
    activeFolder,
    searchQuery,
    advFrom,
    advTo,
    advSubject,
    advDateFrom,
    advDateTo,
    advUnreadOnly,
    advStarredOnly,
    advHasAtt,
  ]);

  const loadContacts = useCallback(async () => {
    if (!user) return;
    try {
      const res = await apiFetch<{ contacts: ContactItem[] }>('/api/contacts');
      setContacts(res.contacts);
    } catch {
      // ignore
    }
  }, [user]);

  const loadNotifications = useCallback(async () => {
    if (!user) return;
    try {
      const res = await apiFetch<{ notifications: NotificationItem[] }>('/api/emails/notifications');
      setNotifications(res.notifications);
    } catch {
      // ignore
    }
  }, [user]);

  // Initial session hydration
  useEffect(() => {
    loadMe().finally(() => setBootReady(true));
  }, [loadMe]);

  useEffect(() => {
    if (!user) return;
    loadCountsAndFolders();
    loadEmails();
    loadContacts();
    loadNotifications();
  }, [user, loadCountsAndFolders, loadEmails, loadContacts, loadNotifications]);

  // WebSocket real-time subscription with auto-reconnect
  useEffect(() => {
    if (!user || !isOnline) return;

    let closed = false;
    let reconnectDelay = 1500;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const connect = () => {
      if (closed) return;
      const ws = new WebSocket(getWebSocketUrl());
      wsRef.current = ws;

      ws.onmessage = (evt) => {
        try {
          const msg = JSON.parse(evt.data) as {
            type: string;
            payload?: { subject?: string; fromName?: string; fromAddress?: string };
          };
          if (msg.type === 'email:received') {
            loadCountsAndFolders();
            loadEmails();
            loadNotifications();
            if (settings.notificationSound) {
              playNotificationTone();
            }
            if (
              settings.notificationsEnabled &&
              typeof Notification !== 'undefined' &&
              Notification.permission === 'granted'
            ) {
              new Notification(`New email from ${msg.payload?.fromName || msg.payload?.fromAddress || 'Sender'}`, {
                body: msg.payload?.subject || '(No Subject)',
                icon: '/pwa-192x192.png',
              });
            }
          } else if (msg.type === 'email:updated') {
            loadCountsAndFolders();
            loadEmails();
          }
        } catch {
          // ignore
        }
      };

      ws.onopen = () => {
        reconnectDelay = 1500;
      };

      ws.onclose = () => {
        if (closed) return;
        timer = setTimeout(() => {
          reconnectDelay = Math.min(30000, reconnectDelay * 1.5);
          connect();
        }, reconnectDelay);
      };
    };

    connect();

    return () => {
      closed = true;
      if (timer) clearTimeout(timer);
      wsRef.current?.close();
    };
  }, [
    user,
    isOnline,
    settings.notificationsEnabled,
    settings.notificationSound,
    loadCountsAndFolders,
    loadEmails,
    loadNotifications,
  ]);

  const handleAuthenticated = async (authedUser: UserProfile, sessionToken: string) => {
    setShowAddAccount(false);
    setAccounts((prev) => {
      const filtered = prev.filter((a) => a.email !== authedUser.email);
      return [{ email: authedUser.email, displayName: authedUser.displayName, sessionToken }, ...filtered];
    });
    await loadMe();
  };

  const handleSwitchAccount = async (acc: StoredAccountSession) => {
    setShowAccountMenu(false);
    try {
      await apiFetch('/api/auth/switch', {
        method: 'POST',
        body: JSON.stringify({ sessionToken: acc.sessionToken }),
      });
      setInMemorySessionToken(acc.sessionToken);
      setSelectedEmail(null);
      setSection('mail');
      setActiveFolder('inbox');
      await loadMe();
    } catch {
      setShowAddAccount(true);
    }
  };

  const handleLogout = async () => {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // ignore
    }
    setInMemorySessionToken(null);
    if (user) {
      setAccounts((prev) => prev.filter((a) => a.email !== user.email));
    }
    setUser(null);
    setSelectedEmail(null);
  };

  const handleOpenEmail = async (em: EmailSummary) => {
    if (em.isDraft) {
      try {
        const res = await apiFetch<{ email: EmailDetail }>(`/api/emails/${em.id}?markRead=false`);
        setComposeData({
          draftId: res.email.id,
          to: res.email.to.map((r) => r.address).join(', '),
          cc: res.email.cc.map((r) => r.address).join(', '),
          bcc: res.email.bcc.map((r) => r.address).join(', '),
          subject: res.email.subject,
          bodyHtml: res.email.bodyHtml,
          inReplyTo: res.email.inReplyTo,
          threadId: res.email.threadId,
        });
        setComposeOpen(true);
      } catch {
        // ignore
      }
      return;
    }

    try {
      const res = await apiFetch<{ email: EmailDetail; thread: EmailDetail[] }>(`/api/emails/${em.id}`);
      setSelectedEmail(res);
      setEmails((prev) => prev.map((row) => (row.id === em.id ? { ...row, isRead: true } : row)));
      loadCountsAndFolders();
    } catch {
      // ignore
    }
  };

  const handleSync = async () => {
    setSyncing(true);
    setBannerMsg(null);
    try {
      const res = await apiFetch<{
        queue: { processed: number; sent: number; failed: number };
        imap: { synced: number; configured: boolean; error?: string };
      }>('/api/emails/sync', { method: 'POST' });
      await Promise.all([loadCountsAndFolders(), loadEmails()]);
      if (res.imap.configured && res.imap.error) {
        setBannerMsg(`IMAP sync note: ${res.imap.error}`);
      } else if (res.imap.synced > 0 || res.queue.processed > 0) {
        setBannerMsg(`Synced ${res.imap.synced} incoming message(s) and processed ${res.queue.processed} queued item(s).`);
      }
    } finally {
      setSyncing(false);
    }
  };

  const handleCreateCustomFolder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newFolderName.trim()) return;
    try {
      await apiFetch('/api/emails/folders', {
        method: 'POST',
        body: JSON.stringify({ name: newFolderName.trim() }),
      });
      setNewFolderName('');
      setShowNewFolderInput(false);
      loadCountsAndFolders();
    } catch {
      // ignore
    }
  };

  const handleUndoSend = async () => {
    if (!undoState) return;
    try {
      await apiFetch(`/api/emails/${undoState.emailId}/undo-send`, { method: 'POST' });
      setUndoState(null);
      loadCountsAndFolders();
      loadEmails();
      setBannerMsg('Send cancelled. Message moved back to Drafts.');
    } catch {
      setUndoState(null);
    }
  };

  const unreadNotificationsCount = useMemo(
    () => notifications.filter((n) => !n.isRead).length,
    [notifications]
  );

  const folderIcons: Record<string, React.ComponentType<{ className?: string }>> = {
    inbox: Inbox,
    primary: Inbox,
    social: Users,
    promotions: Sparkles,
    updates: Bell,
    forums: Mail,
    starred: Star,
    important: AlertTriangle,
    snoozed: Clock,
    scheduled: Clock,
    sent: Send,
    drafts: FileText,
    spam: Shield,
    trash: Trash2,
    archive: Archive,
    all: Mail,
  };

  const lang = settings.language || 'en';

  if (!bootReady) {
    return <SplashScreen ready={false} />;
  }

  if (!user || showAddAccount) {
    return (
      <>
        <SplashScreen ready={bootReady} />
        <AuthScreen onAuthenticated={handleAuthenticated} />
      </>
    );
  }

  return (
    <div className="flex h-screen w-full flex-col bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      <SplashScreen ready={bootReady} />

      {!isOnline && (
        <div className="no-print flex items-center justify-center gap-2 bg-amber-600 px-4 py-1.5 text-xs font-medium text-white">
          <WifiOff className="h-3.5 w-3.5" />
          <span>Offline Mode — Showing cached messages. Drafts save locally; sending requires internet.</span>
        </div>
      )}

      {/* Top Header */}
      <header className="no-print flex h-14 shrink-0 items-center justify-between gap-3 border-b border-slate-200 bg-white px-3 sm:px-5 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
            className="lg:hidden rounded-lg p-2 text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
            aria-label="Toggle navigation"
          >
            <Menu className="h-5 w-5" />
          </button>
          <SoidrLogo size="sm" />
        </div>

        {/* Search Bar */}
        <div className="relative flex-1 max-w-xl">
          <div className="flex items-center rounded-xl border border-slate-200 bg-slate-50 px-3 focus-within:border-blue-600 focus-within:bg-white dark:border-slate-700 dark:bg-slate-800 dark:focus-within:bg-slate-900">
            <Search className="h-4 w-4 text-slate-400 shrink-0" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setSection('mail');
              }}
              placeholder={t(lang, 'searchPlaceholder')}
              className="w-full bg-transparent px-2.5 py-1.5 text-xs sm:text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none dark:text-white"
            />
            <button
              type="button"
              onClick={() => setShowAdvancedSearch(!showAdvancedSearch)}
              className={`rounded-lg p-1 ${
                showAdvancedSearch ? 'text-blue-700 bg-blue-50' : 'text-slate-400 hover:text-slate-700'
              }`}
              title="Advanced search filters"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
            </button>
          </div>

          {showAdvancedSearch && (
            <div className="absolute left-0 right-0 top-full z-30 mt-1.5 rounded-2xl border border-slate-200 bg-white p-4 shadow-xl space-y-3 dark:border-slate-700 dark:bg-slate-900">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                <input
                  type="text"
                  value={advFrom}
                  onChange={(e) => setAdvFrom(e.target.value)}
                  placeholder="From sender..."
                  className="rounded-lg border border-slate-200 px-2.5 py-1.5 dark:border-slate-700 dark:bg-slate-800"
                />
                <input
                  type="text"
                  value={advTo}
                  onChange={(e) => setAdvTo(e.target.value)}
                  placeholder="To recipient..."
                  className="rounded-lg border border-slate-200 px-2.5 py-1.5 dark:border-slate-700 dark:bg-slate-800"
                />
                <input
                  type="text"
                  value={advSubject}
                  onChange={(e) => setAdvSubject(e.target.value)}
                  placeholder="Subject contains..."
                  className="rounded-lg border border-slate-200 px-2.5 py-1.5 dark:border-slate-700 dark:bg-slate-800"
                />
                <div className="flex gap-1.5">
                  <input
                    type="date"
                    value={advDateFrom}
                    onChange={(e) => setAdvDateFrom(e.target.value)}
                    className="w-1/2 rounded-lg border border-slate-200 px-2 py-1.5 dark:border-slate-700 dark:bg-slate-800"
                  />
                  <input
                    type="date"
                    value={advDateTo}
                    onChange={(e) => setAdvDateTo(e.target.value)}
                    className="w-1/2 rounded-lg border border-slate-200 px-2 py-1.5 dark:border-slate-700 dark:bg-slate-800"
                  />
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-4 text-xs">
                <label className="flex items-center gap-1.5">
                  <input type="checkbox" checked={advUnreadOnly} onChange={(e) => setAdvUnreadOnly(e.target.checked)} />
                  Unread only
                </label>
                <label className="flex items-center gap-1.5">
                  <input type="checkbox" checked={advStarredOnly} onChange={(e) => setAdvStarredOnly(e.target.checked)} />
                  Starred only
                </label>
                <label className="flex items-center gap-1.5">
                  <input type="checkbox" checked={advHasAtt} onChange={(e) => setAdvHasAtt(e.target.checked)} />
                  Has attachment
                </label>
                <button
                  type="button"
                  onClick={() => {
                    setAdvFrom('');
                    setAdvTo('');
                    setAdvSubject('');
                    setAdvDateFrom('');
                    setAdvDateTo('');
                    setAdvUnreadOnly(false);
                    setAdvStarredOnly(false);
                    setAdvHasAtt(false);
                    setSearchQuery('');
                  }}
                  className="ml-auto text-blue-700 hover:underline"
                >
                  Clear all
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Right Actions */}
        <div className="flex items-center gap-1.5 sm:gap-2">
          <div className="hidden md:block">
            <PWAInstallButton label={t(lang, 'installApp')} compact />
          </div>

          <button
            type="button"
            onClick={handleSync}
            disabled={syncing}
            className="rounded-lg p-2 text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
            title={t(lang, 'syncMail')}
          >
            <RefreshCw className={`h-4 w-4 ${syncing ? 'animate-spin text-blue-700' : ''}`} />
          </button>

          {/* Notifications */}
          <div className="relative">
            <button
              type="button"
              onClick={() => {
                setShowNotifications(!showNotifications);
                if (!showNotifications && typeof Notification !== 'undefined' && Notification.permission === 'default') {
                  Notification.requestPermission().catch(() => {});
                }
              }}
              className="relative rounded-lg p-2 text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
              aria-label="Notifications"
            >
              <Bell className="h-4 w-4" />
              {unreadNotificationsCount > 0 && (
                <span className="absolute right-1 top-1 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-blue-700 px-1 text-[10px] font-bold text-white tabular-nums">
                  {unreadNotificationsCount}
                </span>
              )}
            </button>

            {showNotifications && (
              <div className="absolute right-0 top-full z-30 mt-2 w-80 rounded-2xl border border-slate-200 bg-white p-3 shadow-xl dark:border-slate-700 dark:bg-slate-900">
                <div className="flex items-center justify-between border-b border-slate-100 pb-2 dark:border-slate-800">
                  <span className="text-xs font-semibold">Notifications</span>
                  <button
                    type="button"
                    onClick={async () => {
                      await apiFetch('/api/emails/notifications/read-all', { method: 'POST' });
                      loadNotifications();
                    }}
                    className="text-xs text-blue-700 hover:underline"
                  >
                    Mark all read
                  </button>
                </div>
                <div className="mt-2 max-h-72 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
                  {notifications.length === 0 ? (
                    <p className="py-6 text-center text-xs text-slate-500">No notifications yet.</p>
                  ) : (
                    notifications.map((n) => (
                      <div key={n.id} className={`py-2 text-xs ${n.isRead ? 'opacity-65' : 'font-medium'}`}>
                        <div className="text-slate-900 dark:text-white">{n.title}</div>
                        <div className="text-slate-500 truncate">{n.body}</div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Account Switcher */}
          <div className="relative">
            <button
              type="button"
              onClick={() => setShowAccountMenu(!showAccountMenu)}
              className="flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800"
            >
              {user.avatarDataUrl ? (
                <img src={user.avatarDataUrl} alt={user.displayName} className="h-6 w-6 rounded-full object-cover" />
              ) : (
                <span className="flex h-6 w-6 items-center justify-center rounded-full bg-blue-700 text-[11px] font-bold text-white">
                  {user.displayName.slice(0, 1).toUpperCase()}
                </span>
              )}
              <span className="hidden sm:inline max-w-[130px] truncate">{user.email}</span>
            </button>

            {showAccountMenu && (
              <div className="absolute right-0 top-full z-30 mt-2 w-72 rounded-2xl border border-slate-200 bg-white p-3 shadow-xl space-y-2 dark:border-slate-700 dark:bg-slate-900">
                <div className="border-b border-slate-100 pb-2 dark:border-slate-800">
                  <div className="text-sm font-semibold text-slate-900 dark:text-white">{user.displayName}</div>
                  <div className="font-mono text-xs text-blue-700 dark:text-blue-400">{user.email}</div>
                </div>

                {accounts.length > 1 && (
                  <div className="space-y-1 border-b border-slate-100 pb-2 dark:border-slate-800">
                    <div className="text-[11px] font-semibold text-slate-400">Switch Account</div>
                    {accounts
                      .filter((a) => a.email !== user.email)
                      .map((acc) => (
                        <button
                          key={acc.email}
                          type="button"
                          onClick={() => handleSwitchAccount(acc)}
                          className="flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-left text-xs hover:bg-slate-100 dark:hover:bg-slate-800"
                        >
                          <span className="truncate font-medium">{acc.displayName}</span>
                          <span className="font-mono text-slate-500">{acc.email}</span>
                        </button>
                      ))}
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => {
                    setShowAccountMenu(false);
                    setShowAddAccount(true);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  <UserPlus className="h-3.5 w-3.5" /> Add Another @idr.ir Account
                </button>
                <button
                  type="button"
                  onClick={handleLogout}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-xs font-medium text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40"
                >
                  <LogOut className="h-3.5 w-3.5" /> {t(lang, 'signOut')}
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      {/* Main Workspace */}
      <div className="flex flex-1 min-h-0 overflow-hidden">
        {/* Sidebar */}
        <aside
          className={`no-print ${
            mobileMenuOpen ? 'fixed inset-y-14 left-0 z-40 flex' : 'hidden'
          } lg:static lg:flex w-64 shrink-0 flex-col border-r border-slate-200 bg-white p-3 overflow-y-auto dark:border-slate-800 dark:bg-slate-900`}
        >
          <button
            type="button"
            onClick={() => {
              setComposeData(null);
              setComposeOpen(true);
              setMobileMenuOpen(false);
            }}
            className="mb-4 flex w-full items-center justify-center gap-2 rounded-xl bg-blue-700 py-2.5 px-4 text-sm font-semibold text-white shadow-sm hover:bg-blue-800 transition-colors"
          >
            <Edit3 className="h-4 w-4" />
            <span>{t(lang, 'compose')}</span>
          </button>

          <nav className="flex-1 space-y-0.5">
            {folders.map((f) => {
              const Icon = folderIcons[f.slug] || Folder;
              const isActive = section === 'mail' && activeFolder === f.slug;
              return (
                <div key={f.slug} className="group flex items-center">
                  <button
                    type="button"
                    onClick={() => {
                      setSection('mail');
                      setActiveFolder(f.slug);
                      setSelectedEmail(null);
                      setMobileMenuOpen(false);
                    }}
                    className={`flex flex-1 items-center justify-between rounded-xl px-3 py-2 text-xs sm:text-sm font-medium transition-colors ${
                      isActive
                        ? 'bg-blue-50 text-blue-800 dark:bg-blue-950/60 dark:text-blue-300'
                        : 'text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800/70'
                    }`}
                  >
                    <span className="flex items-center gap-2.5 truncate">
                      <Icon className={`h-4 w-4 shrink-0 ${isActive ? 'text-blue-700 dark:text-blue-400' : 'text-slate-400'}`} />
                      <span className="truncate">{f.isSystem ? t(lang, f.slug) : f.name}</span>
                    </span>
                    {Number(f.unreadCount || 0) > 0 && (
                      <span className="text-xs font-semibold tabular-nums text-blue-700 dark:text-blue-400">
                        {f.unreadCount}
                      </span>
                    )}
                  </button>
                  {!f.isSystem && (
                    <button
                      type="button"
                      onClick={async () => {
                        await apiFetch(`/api/emails/folders/${f.id}`, { method: 'DELETE' });
                        loadCountsAndFolders();
                        if (activeFolder === f.slug) setActiveFolder('inbox');
                      }}
                      className="hidden group-hover:inline-flex p-1 text-slate-400 hover:text-red-600"
                      title="Delete folder"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              );
            })}

            <div className="pt-2">
              {showNewFolderInput ? (
                <form onSubmit={handleCreateCustomFolder} className="flex gap-1 px-1">
                  <input
                    type="text"
                    value={newFolderName}
                    onChange={(e) => setNewFolderName(e.target.value)}
                    placeholder="Folder name..."
                    autoFocus
                    className="min-w-0 flex-1 rounded-lg border border-slate-200 px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-800"
                  />
                  <button type="submit" className="rounded-lg bg-blue-700 px-2 py-1 text-xs text-white">
                    Add
                  </button>
                </form>
              ) : (
                <button
                  type="button"
                  onClick={() => setShowNewFolderInput(true)}
                  className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-xs font-medium text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
                >
                  <FolderPlus className="h-4 w-4" /> Create Folder
                </button>
              )}
            </div>
          </nav>

          {/* Bottom Module Nav */}
          <div className="mt-4 border-t border-slate-200 pt-3 space-y-1 dark:border-slate-800">
            {[
              { id: 'contacts', label: t(lang, 'contacts'), icon: Users },
              { id: 'storage', label: t(lang, 'storage'), icon: HardDrive },
              { id: 'settings', label: t(lang, 'settings'), icon: Settings },
              { id: 'admin', label: t(lang, 'admin'), icon: Shield },
            ].map((nav) => {
              const Icon = nav.icon;
              const active = section === nav.id;
              return (
                <button
                  key={nav.id}
                  type="button"
                  onClick={() => {
                    setSection(nav.id as ActiveSection);
                    setSelectedEmail(null);
                    setMobileMenuOpen(false);
                  }}
                  className={`flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-xs sm:text-sm font-medium transition-colors ${
                    active
                      ? 'bg-blue-50 text-blue-800 dark:bg-blue-950/60 dark:text-blue-300'
                      : 'text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
                  }`}
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  <span>{nav.label}</span>
                </button>
              );
            })}
            <div className="pt-2 md:hidden">
              <PWAInstallButton label={t(lang, 'installApp')} />
            </div>
          </div>
        </aside>

        {mobileMenuOpen && (
          <div
            className="fixed inset-0 z-30 bg-slate-900/40 lg:hidden"
            onClick={() => setMobileMenuOpen(false)}
          />
        )}

        {/* Content Area */}
        <main className="flex-1 min-w-0 flex flex-col overflow-hidden bg-white dark:bg-slate-900">
          {bannerMsg && (
            <div className="no-print flex items-center justify-between border-b border-blue-200 bg-blue-50 px-4 py-2 text-xs text-blue-800 dark:border-blue-900 dark:bg-blue-950/50 dark:text-blue-300">
              <span>{bannerMsg}</span>
              <button type="button" onClick={() => setBannerMsg(null)} className="p-0.5 hover:opacity-75">
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {section === 'mail' && selectedEmail && (
            <EmailReader
              email={selectedEmail.email}
              thread={selectedEmail.thread}
              folders={folders}
              settings={settings}
              userEmail={user.email}
              onBack={() => setSelectedEmail(null)}
              onCompose={(data) => {
                setComposeData(data);
                setComposeOpen(true);
              }}
              onRefresh={() => {
                loadEmails();
                loadCountsAndFolders();
              }}
            />
          )}

          {section === 'mail' && !selectedEmail && (
            <div className="flex h-full flex-col">
              {/* Folder Bar */}
              <div className="flex items-center justify-between border-b border-slate-200 px-4 py-2.5 dark:border-slate-800">
                <div className="flex items-center gap-2">
                  <h1 className="text-sm sm:text-base font-bold capitalize text-slate-900 dark:text-white">
                    {folders.find((f) => f.slug === activeFolder)?.isSystem
                      ? t(lang, activeFolder)
                      : folders.find((f) => f.slug === activeFolder)?.name || activeFolder}
                  </h1>
                  <span className="text-xs text-slate-500 tabular-nums">({emails.length})</span>
                </div>
                {activeFolder === 'inbox' && (
                  <div className="hidden sm:flex items-center gap-1 rounded-lg bg-slate-100 p-0.5 text-xs dark:bg-slate-800">
                    {['inbox', 'primary', 'social', 'promotions', 'updates'].map((tabSlug) => (
                      <button
                        key={tabSlug}
                        type="button"
                        onClick={() => setActiveFolder(tabSlug)}
                        className={`rounded-md px-2.5 py-1 font-medium capitalize transition-colors ${
                          activeFolder === tabSlug
                            ? 'bg-white text-blue-700 shadow-xs dark:bg-slate-900 dark:text-blue-400'
                            : 'text-slate-600 hover:text-slate-900 dark:text-slate-400'
                        }`}
                      >
                        {t(lang, tabSlug)}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* Email Rows */}
              <div className="flex-1 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
                {loadingEmails ? (
                  <div className="p-8 space-y-3">
                    {[1, 2, 3, 4].map((i) => (
                      <div key={i} className="h-12 animate-pulse rounded-xl bg-slate-100 dark:bg-slate-800" />
                    ))}
                  </div>
                ) : emails.length === 0 ? (
                  <div className="flex h-full flex-col items-center justify-center p-8 text-center">
                    <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-blue-50 text-blue-700 dark:bg-blue-950 dark:text-blue-400 mb-3">
                      <Mail className="h-6 w-6" />
                    </div>
                    <p className="text-sm font-semibold text-slate-900 dark:text-white">{t(lang, 'noMessages')}</p>
                    <p className="mt-1 text-xs text-slate-500 max-w-xs">
                      Messages sent to or from <span className="font-mono">{user.email}</span> will appear here.
                    </p>
                    <button
                      type="button"
                      onClick={() => {
                        setComposeData(null);
                        setComposeOpen(true);
                      }}
                      className="mt-4 rounded-xl bg-blue-700 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-800"
                    >
                      {t(lang, 'compose')}
                    </button>
                  </div>
                ) : (
                  emails.map((em) => (
                    <div
                      key={em.id}
                      onClick={() => handleOpenEmail(em)}
                      className={`flex cursor-pointer items-center gap-3 px-4 transition-colors hover:bg-blue-50/40 dark:hover:bg-slate-800/40 ${
                        settings.layoutDensity === 'compact' ? 'py-2' : 'py-3.5'
                      } ${!em.isRead ? 'bg-blue-50/25 dark:bg-blue-950/15' : ''}`}
                    >
                      <button
                        type="button"
                        onClick={async (e) => {
                          e.stopPropagation();
                          await apiFetch(`/api/emails/${em.id}`, {
                            method: 'PATCH',
                            body: JSON.stringify({ isStarred: !em.isStarred }),
                          });
                          loadEmails();
                        }}
                        className="text-slate-400 hover:text-amber-500 shrink-0"
                        aria-label="Star email"
                      >
                        <Star className={`h-4 w-4 ${em.isStarred ? 'fill-amber-400 text-amber-500' : ''}`} />
                      </button>

                      <div className="min-w-0 flex-1 grid grid-cols-1 sm:grid-cols-12 sm:items-center gap-1 sm:gap-3">
                        <div className="sm:col-span-3 truncate text-xs sm:text-sm">
                          <span className={!em.isRead ? 'font-bold text-slate-900 dark:text-white' : 'font-medium text-slate-700 dark:text-slate-300'}>
                            {em.direction === 'outbound'
                              ? `To: ${em.to.map((r) => r.address).join(', ') || 'Draft'}`
                              : em.fromName || em.fromAddress}
                          </span>
                        </div>

                        <div className="sm:col-span-7 truncate text-xs sm:text-sm">
                          <span className={!em.isRead ? 'font-semibold text-slate-900 dark:text-white' : 'text-slate-800 dark:text-slate-200'}>
                            {em.subject}
                          </span>
                          {em.snippet && (
                            <span className="ml-2 text-slate-500 dark:text-slate-400">— {em.snippet}</span>
                          )}
                        </div>

                        <div className="sm:col-span-2 flex items-center justify-end gap-2 text-xs text-slate-500 tabular-nums">
                          {em.direction === 'outbound' && !em.isDraft && (
                            <span
                              className={`hidden md:inline text-[11px] font-medium ${
                                em.deliveryStatus === 'delivered'
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : em.deliveryStatus === 'bounced' || em.deliveryStatus === 'failed' || em.deliveryStatus === 'partially_failed'
                                    ? 'text-red-600 dark:text-red-400'
                                    : 'text-blue-700 dark:text-blue-400'
                              }`}
                            >
                              {formatDeliveryStatusLabel(em.deliveryStatus)}
                            </span>
                          )}
                          {em.attachmentCount > 0 && <Paperclip className="h-3.5 w-3.5 text-slate-400 shrink-0" />}
                          <span>
                            {new Date(em.createdAt).toLocaleDateString(undefined, {
                              month: 'short',
                              day: 'numeric',
                            })}
                          </span>
                        </div>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {section === 'contacts' && (
            <ContactsView
              contacts={contacts}
              onRefresh={loadContacts}
              onComposeTo={(toEmail) => {
                setComposeData({ to: toEmail });
                setComposeOpen(true);
              }}
            />
          )}

          {section === 'storage' && <StorageView />}

          {section === 'settings' && (
            <SettingsView
              user={user}
              settings={settings}
              folders={folders}
              onReloadMe={async () => {
                await loadMe();
              }}
              onLoggedOut={() => setUser(null)}
            />
          )}

          {section === 'admin' && (
            <AdminDashboard
              user={user}
              onPromoted={async () => {
                await loadMe();
              }}
            />
          )}
        </main>
      </div>

      <ComposeModal
        open={composeOpen}
        initialData={composeData}
        settings={settings}
        contacts={contacts}
        isOnline={isOnline}
        onClose={() => setComposeOpen(false)}
        onDraftSaved={() => {
          loadCountsAndFolders();
          if (activeFolder === 'drafts') loadEmails();
        }}
        onSent={(res) => {
          loadCountsAndFolders();
          loadEmails();
          if (res.scheduled) {
            setBannerMsg('Email scheduled for future delivery.');
          } else if (res.undoUntil) {
            setUndoState({ emailId: res.id, scheduled: false });
            setTimeout(() => {
              setUndoState((curr) => (curr?.emailId === res.id ? null : curr));
              setTimeout(() => {
                loadCountsAndFolders();
                loadEmails();
              }, 800);
            }, 5000);
          }
        }}
      />

      {/* Undo Send Toast */}
      {undoState && (
        <div className="no-print fixed bottom-4 left-4 z-50 flex items-center gap-3 rounded-xl bg-slate-900 px-4 py-2.5 text-xs font-medium text-white shadow-xl">
          <span>Message queued for delivery...</span>
          <button
            type="button"
            onClick={handleUndoSend}
            className="font-bold text-blue-400 hover:text-blue-300"
          >
            Undo Send
          </button>
        </div>
      )}
    </div>
  );
}
