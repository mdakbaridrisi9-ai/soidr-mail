export interface UserProfile {
  id: number;
  username: string;
  email: string;
  role: 'user' | 'admin';
  status: string;
  emailVerified: boolean;
  totpEnabled: boolean;
  storageQuotaBytes: number;
  createdAt?: string;
  displayName: string;
  avatarDataUrl: string | null;
  recoveryEmail: string | null;
  recoveryPhone: string | null;
  bio?: string;
}

export interface UserSettings {
  theme: 'light' | 'dark' | 'system';
  accentColor: string;
  layoutDensity: 'comfortable' | 'compact';
  language: string;
  signature: string;
  defaultReplyMode: 'reply' | 'reply_all';
  notificationsEnabled: boolean;
  notificationSound: boolean;
  readReceipts: boolean;
  blockRemoteImages: boolean;
  vacationEnabled: boolean;
  vacationSubject: string;
  vacationBody: string;
  autoForwardTo: string;
  aiEnabled: boolean;
}

export interface FolderItem {
  id: number;
  slug: string;
  name: string;
  isSystem: boolean;
  sortOrder: number;
  unreadCount?: number;
}

export interface EmailRecipient {
  address: string;
  name?: string;
}

export interface AttachmentMeta {
  id: number;
  emailId?: number;
  filename: string;
  contentType: string;
  sizeBytes: number;
  isInline?: boolean;
  createdAt?: string;
  subject?: string;
}

export interface RecipientDeliveryStatus {
  address: string;
  recipientType: string;
  deliveryStatus: string;
  smtpResponse: string | null;
  errorMessage: string | null;
  deliveredAt: string | null;
}

export interface EmailSummary {
  id: number;
  threadId: string;
  messageId: string;
  folderSlug: string;
  category: string;
  direction: string;
  fromName: string;
  fromAddress: string;
  to: EmailRecipient[];
  cc: EmailRecipient[];
  subject: string;
  snippet: string;
  isRead: boolean;
  isStarred: boolean;
  isImportant: boolean;
  isDraft: boolean;
  snoozedUntil: string | null;
  scheduledAt: string | null;
  aiPriority: string | null;
  aiPhishingRisk: string | null;
  deliveryStatus: string;
  createdAt: string;
  attachmentCount: number;
}

export interface EmailDetail extends EmailSummary {
  inReplyTo: string | null;
  referencesHeader: string | null;
  bcc: EmailRecipient[];
  bodyHtml: string;
  bodyText: string;
  spfResult?: string | null;
  dkimResult?: string | null;
  dmarcResult?: string | null;
  authResultsSummary?: string | null;
  spoofingWarning?: boolean;
  spamScore?: number;
  deliveryEvidence?: string | null;
  recipientsStatus?: RecipientDeliveryStatus[];
  attachments: AttachmentMeta[];
}

export interface ContactGroup {
  id: number;
  name: string;
  created_at?: string;
}

export interface ContactItem {
  id: number;
  groupId: number | null;
  groupName: string | null;
  name: string;
  email: string;
  phone: string;
  company: string;
  notes: string;
  isBlocked: boolean;
  createdAt: string;
}

export interface FilterRule {
  id: number;
  name: string;
  matchField: 'from' | 'to' | 'subject' | 'body';
  matchValue: string;
  actionType: 'move_folder' | 'mark_read' | 'star' | 'mark_spam' | 'archive' | 'delete';
  actionValue: string;
  isActive: boolean;
}

export interface NotificationItem {
  id: number;
  emailId: number | null;
  title: string;
  body: string;
  isRead: boolean;
  createdAt: string;
}

export interface DeliveryLogItem {
  id: number;
  email_id: number | null;
  direction: string;
  sender_address: string;
  recipient_address: string;
  message_id: string | null;
  status: string;
  smtp_response: string | null;
  error_message: string | null;
  attempts: number;
  created_at: string;
}

export interface DnsReport {
  domain: string;
  checkedAt: string;
  mx: { ok: boolean; records: Array<{ exchange: string; priority: number }>; error?: string };
  spf: { ok: boolean; record?: string; error?: string };
  dmarc: { ok: boolean; record?: string; error?: string };
  dkim: { ok: boolean; selector: string; record?: string; error?: string };
  smtpConfigured: boolean;
  smtpRelayConfigured?: boolean;
  directMxEnabled?: boolean;
  imapConfigured: boolean;
  inboundSmtpEnabled?: boolean;
  dkimKeyConfigured?: boolean;
  readyForExternalMail: boolean;
}

export interface StoredAccountSession {
  email: string;
  displayName: string;
  sessionToken: string;
}
