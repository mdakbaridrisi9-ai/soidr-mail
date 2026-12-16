import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import { ImapFlow } from 'imapflow';
import { type ParsedMail, simpleParser } from 'mailparser';
import nodemailer, { type Transporter } from 'nodemailer';
import { db, toBool } from './db.ts';
import {
  type EmailAuthVerification,
  evaluateInboundSpamAndSpoofing,
  filterInboundAttachments,
  sanitizeHeaderValue,
  type ScannedAttachment,
  verifyInboundAuthentication,
} from './mailSecurity.ts';
import { pushToUser } from './realtime.ts';
import { MAIL_DOMAIN, sanitizeEmailHtml, stripHtmlToText } from './security.ts';

export interface EmailRecipientInput {
  address: string;
  name?: string;
}

export type AttachmentInput = ScannedAttachment;

export type DeliveryStatus =
  | 'draft'
  | 'queued'
  | 'scheduled'
  | 'sent_to_server'
  | 'delivered'
  | 'bounced'
  | 'failed'
  | 'partially_failed';

export function isSmtpConfigured(): boolean {
  return Boolean(
    (process.env.SMTP_HOST?.trim() && process.env.SMTP_USER?.trim() && process.env.SMTP_PASS?.trim()) ||
      process.env.SMTP_DIRECT_MX === 'true'
  );
}

export function isSmtpRelayConfigured(): boolean {
  return Boolean(process.env.SMTP_HOST?.trim() && process.env.SMTP_USER?.trim() && process.env.SMTP_PASS?.trim());
}

export function isDirectMxEnabled(): boolean {
  return process.env.SMTP_DIRECT_MX === 'true';
}

export function isImapConfigured(): boolean {
  return Boolean(process.env.IMAP_HOST?.trim() && process.env.IMAP_USER?.trim() && process.env.IMAP_PASS?.trim());
}

function getDkimConfig() {
  const dkimKey = process.env.DKIM_PRIVATE_KEY?.replace(/\\n/g, '\n')?.trim();
  const dkimDomain = process.env.DKIM_DOMAIN?.trim() || MAIL_DOMAIN;
  const dkimSelector = process.env.DKIM_SELECTOR?.trim() || 'soidr';
  if (!dkimKey) return undefined;
  return {
    domainName: dkimDomain,
    keySelector: dkimSelector,
    privateKey: dkimKey,
  };
}

function createSmtpTransport() {
  const host = process.env.SMTP_HOST!.trim();
  const port = Number(process.env.SMTP_PORT || 587);
  const secure = process.env.SMTP_SECURE === 'true' || port === 465;
  const dkim = getDkimConfig();

  return nodemailer.createTransport({
    host,
    port,
    secure,
    name: process.env.SMTP_HELO_DOMAIN?.trim() || `mail.${MAIL_DOMAIN}`,
    auth: {
      user: process.env.SMTP_USER!.trim(),
      pass: process.env.SMTP_PASS!.trim(),
    },
    ...(dkim ? { dkim } : {}),
  });
}

async function createDirectMxTransport(recipientDomain: string) {
  const mxRecords = await dns.resolveMx(recipientDomain);
  if (!mxRecords || mxRecords.length === 0) {
    throw new Error(`No MX records found for recipient domain "${recipientDomain}"`);
  }
  const sorted = mxRecords.sort((a, b) => a.priority - b.priority);
  const mxHost = sorted[0].exchange;
  const dkim = getDkimConfig();

  const transport = nodemailer.createTransport({
    host: mxHost,
    port: 25,
    secure: false,
    name: process.env.SMTP_HELO_DOMAIN?.trim() || `mail.${MAIL_DOMAIN}`,
    tls: {
      rejectUnauthorized: false,
    },
    connectionTimeout: 12_000,
    greetingTimeout: 10_000,
    ...(dkim ? { dkim } : {}),
  });

  return { transport, mxHost };
}

export function generateMessageId(): string {
  return `<${crypto.randomUUID()}@${MAIL_DOMAIN}>`;
}

export function isInternalAddress(address: string): boolean {
  return address.trim().toLowerCase().endsWith(`@${MAIL_DOMAIN}`);
}

export function normalizeMessageIdToken(id: string): string {
  const trimmed = id.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('<') && trimmed.endsWith('>')) return trimmed;
  return `<${trimmed.replace(/^<+|>+$/g, '')}>`;
}

export function extractReferenceMessageIds(inReplyTo?: string | null, referencesHeader?: string | null): string[] {
  const seen = new Set<string>();
  const addFromText = (raw?: string | null) => {
    if (!raw) return;
    const matches = raw.match(/<[^>]+>/g);
    if (matches && matches.length > 0) {
      for (const m of matches) {
        seen.add(m.trim());
      }
    } else {
      for (const part of raw.split(/\s+/)) {
        const norm = normalizeMessageIdToken(part);
        if (norm.includes('@')) seen.add(norm);
      }
    }
  };
  addFromText(inReplyTo);
  addFromText(referencesHeader);
  return Array.from(seen);
}

export async function resolveThreadIdForRecipient(params: {
  userId: number;
  inReplyTo?: string | null;
  referencesHeader?: string | null;
  explicitThreadId?: string | null;
}): Promise<string> {
  if (params.explicitThreadId) {
    return params.explicitThreadId;
  }

  const candidateIds = extractReferenceMessageIds(params.inReplyTo, params.referencesHeader);
  if (candidateIds.length > 0) {
    const bareIds = candidateIds.map((id) => id.replace(/^<|>$/g, ''));
    const allForms = Array.from(new Set([...candidateIds, ...bareIds]));
    const placeholders = allForms.map((_, i) => `$${i + 2}`).join(',');
    const matchRes = await db.query<{ thread_id: string }>(
      `SELECT thread_id FROM emails
       WHERE owner_user_id = $1 AND message_id IN (${placeholders})
       ORDER BY created_at ASC, id ASC
       LIMIT 1`,
      [params.userId, ...allForms]
    );
    if (matchRes.rows[0]?.thread_id) {
      return matchRes.rows[0].thread_id;
    }
  }

  return crypto.randomUUID();
}

export async function sendVerificationOrResetEmail(params: {
  to: string;
  subject: string;
  html: string;
  text: string;
}): Promise<{ delivered: boolean; sentToServer: boolean; messageId?: string; error?: string }> {
  if (!isSmtpRelayConfigured()) {
    return {
      delivered: false,
      sentToServer: false,
      error: 'SMTP server not configured. Verification/reset token generated in database.',
    };
  }
  try {
    const transport = createSmtpTransport();
    const info = await transport.sendMail({
      from: { name: 'Soidr Mail Security', address: `noreply@${MAIL_DOMAIN}` },
      to: params.to,
      subject: params.subject,
      text: params.text,
      html: params.html,
    });
    return { delivered: false, sentToServer: true, messageId: info.messageId };
  } catch (err) {
    return {
      delivered: false,
      sentToServer: false,
      error: err instanceof Error ? err.message : 'Failed to send system email',
    };
  }
}

async function applyUserFilters(
  userId: number,
  fromAddress: string,
  toList: EmailRecipientInput[],
  subject: string,
  bodyText: string
): Promise<{ folderSlug: string; markRead: boolean; markStarred: boolean }> {
  const res = await db.query<{
    match_field: string;
    match_value: string;
    action_type: string;
    action_value: string;
  }>('SELECT match_field, match_value, action_type, action_value FROM filters WHERE user_id = $1 AND is_active = $2', [
    userId,
    true,
  ]);

  let folderSlug = 'inbox';
  let markRead = false;
  let markStarred = false;

  const toJoined = toList.map((t) => t.address.toLowerCase()).join(', ');

  for (const f of res.rows) {
    const needle = f.match_value.toLowerCase();
    let matched = false;
    if (f.match_field === 'from') matched = fromAddress.toLowerCase().includes(needle);
    else if (f.match_field === 'to') matched = toJoined.includes(needle);
    else if (f.match_field === 'subject') matched = subject.toLowerCase().includes(needle);
    else if (f.match_field === 'body') matched = bodyText.toLowerCase().includes(needle);

    if (matched) {
      if (f.action_type === 'move_folder' && f.action_value) folderSlug = f.action_value;
      else if (f.action_type === 'mark_spam') folderSlug = 'spam';
      else if (f.action_type === 'archive') folderSlug = 'archive';
      else if (f.action_type === 'delete') folderSlug = 'trash';
      else if (f.action_type === 'mark_read') markRead = true;
      else if (f.action_type === 'star') markStarred = true;
    }
  }

  return { folderSlug, markRead, markStarred };
}

function resolveInlineCidImages(html: string, attachments: AttachmentInput[]): string {
  if (!html || attachments.length === 0) return html;
  let result = html;
  for (const att of attachments) {
    if (!att.contentId) continue;
    const cleanCid = att.contentId.replace(/^<|>$/g, '');
    if (!cleanCid) continue;
    if (att.contentType.startsWith('image/') && att.sizeBytes <= 2 * 1024 * 1024) {
      const dataUrl = `data:${att.contentType};base64,${att.contentBase64}`;
      const escapedCid = cleanCid.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      result = result.replace(new RegExp(`cid:${escapedCid}`, 'gi'), dataUrl);
    }
  }
  return result;
}

export async function deliverToLocalMailbox(params: {
  recipientAddress: string;
  fromName: string;
  fromAddress: string;
  to: EmailRecipientInput[];
  cc: EmailRecipientInput[];
  subject: string;
  bodyHtml: string;
  bodyText: string;
  messageId: string;
  inReplyTo?: string | null;
  referencesHeader?: string | null;
  threadId?: string | null;
  attachments?: AttachmentInput[];
  category?: string;
  authVerification?: EmailAuthVerification;
  isInternalAuthenticated?: boolean;
}): Promise<{ delivered: boolean; emailId?: number; threadId?: string; bouncedReason?: string; spamDetected?: boolean }> {
  const addr = params.recipientAddress.trim().toLowerCase();
  const userRes = await db.query<{ id: number; email: string; status: string; storage_quota_bytes: number }>(
    'SELECT id, email, status, storage_quota_bytes FROM users WHERE LOWER(email) = $1',
    [addr]
  );

  const recipientUser = userRes.rows[0];
  if (!recipientUser) {
    return {
      delivered: false,
      bouncedReason: `550 5.1.1 <${addr}>: Recipient address does not exist on @${MAIL_DOMAIN}`,
    };
  }
  if (recipientUser.status !== 'active') {
    return {
      delivered: false,
      bouncedReason: `550 5.2.1 <${addr}>: Recipient mailbox is suspended`,
    };
  }

  // Deduplicate by Message-ID per recipient mailbox
  const dupRes = await db.query<{ id: number; thread_id: string }>(
    'SELECT id, thread_id FROM emails WHERE owner_user_id = $1 AND message_id = $2 LIMIT 1',
    [recipientUser.id, params.messageId]
  );
  if (dupRes.rows.length > 0) {
    return {
      delivered: true,
      emailId: Number(dupRes.rows[0].id),
      threadId: dupRes.rows[0].thread_id,
    };
  }

  // Filter dangerous/malicious inbound attachments
  const { safeAttachments, blockedWarnings } = filterInboundAttachments(params.attachments || []);

  const htmlWithInline = resolveInlineCidImages(
    params.bodyHtml || `<p>${stripHtmlToText(params.bodyText)}</p>`,
    safeAttachments
  );
  let sanitizedHtml = sanitizeEmailHtml(htmlWithInline);
  let cleanText = params.bodyText || stripHtmlToText(sanitizedHtml);

  if (blockedWarnings.length > 0) {
    const noticeHtml = `<div style="padding:10px 12px;margin-bottom:12px;border:1px solid #fecaca;background:#fef2f2;color:#991b1b;border-radius:8px;font-size:12px;"><strong>Security Notice:</strong> ${blockedWarnings.join(' | ')}</div>`;
    sanitizedHtml = noticeHtml + sanitizedHtml;
    cleanText = `[SECURITY NOTICE: ${blockedWarnings.join(' | ')}]\n\n${cleanText}`;
  }

  const snippet = cleanText.slice(0, 180);

  // Check if sender is blocked by recipient
  const blockedRes = await db.query<{ id: number }>(
    'SELECT id FROM contacts WHERE user_id = $1 AND LOWER(email) = $2 AND is_blocked = $3',
    [recipientUser.id, params.fromAddress.toLowerCase(), true]
  );
  const isSenderBlocked = blockedRes.rows.length > 0;

  const auth: EmailAuthVerification = params.authVerification || {
    spfResult: params.isInternalAuthenticated ? 'internal' : 'none',
    dkimResult: params.isInternalAuthenticated ? 'internal' : 'none',
    dmarcResult: params.isInternalAuthenticated ? 'internal' : 'none',
    authSummary: params.isInternalAuthenticated
      ? `Internal authenticated @${MAIL_DOMAIN} delivery`
      : 'No authentication metadata provided',
  };

  const securityVerdict = evaluateInboundSpamAndSpoofing({
    fromAddress: params.fromAddress,
    fromName: params.fromName,
    subject: params.subject,
    bodyText: cleanText,
    auth,
    blockedAttachmentCount: blockedWarnings.length,
    isSenderBlocked,
    isInternalAuthenticated: Boolean(params.isInternalAuthenticated),
  });

  const filterOutcome = await applyUserFilters(
    recipientUser.id,
    params.fromAddress,
    params.to,
    params.subject,
    cleanText
  );

  const targetFolder = securityVerdict.shouldRouteToSpam ? 'spam' : filterOutcome.folderSlug;
  const threadId = await resolveThreadIdForRecipient({
    userId: recipientUser.id,
    inReplyTo: params.inReplyTo,
    referencesHeader: params.referencesHeader,
    explicitThreadId: params.threadId,
  });

  const attachmentSize = safeAttachments.reduce((acc, a) => acc + Number(a.sizeBytes || 0), 0);
  const sizeBytes = Buffer.byteLength(sanitizedHtml, 'utf8') + Buffer.byteLength(cleanText, 'utf8') + attachmentSize;
  const deliveryEvidence = `Delivered to ${addr} local mailbox (${auth.authSummary})`;

  const insertedEmailId = await db.transaction(async (tx) => {
    const ins = await tx.query<{ id: number }>(
      `INSERT INTO emails (
        owner_user_id, thread_id, message_id, in_reply_to, references_header,
        folder_slug, category, direction, from_name, from_address,
        to_json, cc_json, bcc_json, subject, body_html, body_text, snippet,
        is_read, is_starred, is_important, is_draft, size_bytes, delivery_status,
        spf_result, dkim_result, dmarc_result, auth_results_summary,
        spoofing_warning, spam_score, delivery_evidence
      ) VALUES (
        $1, $2, $3, $4, $5,
        $6, $7, 'inbound', $8, $9,
        $10, $11, '[]', $12, $13, $14, $15,
        $16, $17, $18, $19, $20, 'delivered',
        $21, $22, $23, $24,
        $25, $26, $27
      ) RETURNING id`,
      [
        recipientUser.id,
        threadId,
        params.messageId,
        params.inReplyTo || null,
        params.referencesHeader || null,
        targetFolder,
        params.category || 'primary',
        params.fromName,
        params.fromAddress.toLowerCase(),
        JSON.stringify(params.to),
        JSON.stringify(params.cc),
        params.subject || '(No Subject)',
        sanitizedHtml,
        cleanText,
        snippet,
        filterOutcome.markRead,
        filterOutcome.markStarred,
        false,
        false,
        sizeBytes,
        auth.spfResult,
        auth.dkimResult,
        auth.dmarcResult,
        auth.authSummary,
        securityVerdict.spoofingWarning,
        securityVerdict.spamScore,
        deliveryEvidence,
      ]
    );

    const emailId = Number(ins.rows[0].id);

    for (const r of params.to) {
      await tx.query(
        `INSERT INTO email_recipients (email_id, recipient_type, address, display_name, delivery_status, delivered_at)
         VALUES ($1, $2, $3, $4, 'delivered', $5)`,
        [emailId, 'to', r.address.toLowerCase(), r.name || '', new Date().toISOString()]
      );
    }
    for (const r of params.cc) {
      await tx.query(
        `INSERT INTO email_recipients (email_id, recipient_type, address, display_name, delivery_status, delivered_at)
         VALUES ($1, $2, $3, $4, 'delivered', $5)`,
        [emailId, 'cc', r.address.toLowerCase(), r.name || '', new Date().toISOString()]
      );
    }
    for (const att of safeAttachments) {
      await tx.query(
        `INSERT INTO email_attachments (email_id, user_id, filename, content_type, size_bytes, storage_provider, content_id, is_inline, content_base64)
         VALUES ($1, $2, $3, $4, $5, 'db', $6, $7, $8)`,
        [
          emailId,
          recipientUser.id,
          att.filename,
          att.contentType,
          att.sizeBytes,
          att.contentId || null,
          Boolean(att.isInline),
          att.contentBase64,
        ]
      );
    }

    if (targetFolder !== 'spam' && targetFolder !== 'trash') {
      await tx.query(
        `INSERT INTO notifications (user_id, email_id, title, body) VALUES ($1, $2, $3, $4)`,
        [
          recipientUser.id,
          emailId,
          `New message from ${params.fromName || params.fromAddress}`,
          params.subject || '(No Subject)',
        ]
      );
    }

    await tx.query(
      `INSERT INTO delivery_logs (user_id, email_id, direction, sender_address, recipient_address, message_id, status, smtp_response)
       VALUES ($1, $2, 'inbound', $3, $4, $5, 'delivered', $6)`,
      [recipientUser.id, emailId, params.fromAddress.toLowerCase(), addr, params.messageId, deliveryEvidence]
    );

    return emailId;
  });

  // Push real-time WebSocket event
  pushToUser(recipientUser.id, 'email:received', {
    emailId: insertedEmailId,
    threadId,
    folderSlug: targetFolder,
    fromName: params.fromName,
    fromAddress: params.fromAddress,
    subject: params.subject,
    snippet,
  });

  // Handle vacation auto-responder & auto-forwarding
  const settingsRes = await db.query<{
    vacation_enabled: unknown;
    vacation_subject: string;
    vacation_body: string;
    auto_forward_to: string;
  }>('SELECT vacation_enabled, vacation_subject, vacation_body, auto_forward_to FROM user_settings WHERE user_id = $1', [
    recipientUser.id,
  ]);
  const settings = settingsRes.rows[0];

  if (
    settings &&
    toBool(settings.vacation_enabled) &&
    targetFolder !== 'spam' &&
    params.fromAddress.toLowerCase() !== addr &&
    !params.fromAddress.toLowerCase().startsWith('mailer-daemon@')
  ) {
    const profileRes = await db.query<{ display_name: string }>('SELECT display_name FROM profiles WHERE user_id = $1', [
      recipientUser.id,
    ]);
    const displayName = profileRes.rows[0]?.display_name || addr;
    const vacSubject = settings.vacation_subject || `Re: ${params.subject}`;
    const vacBody = settings.vacation_body || 'Thank you for your email. I am currently away and will reply soon.';
    const vacMsgId = generateMessageId();

    if (isInternalAddress(params.fromAddress)) {
      await deliverToLocalMailbox({
        recipientAddress: params.fromAddress,
        fromName: displayName,
        fromAddress: addr,
        to: [{ address: params.fromAddress }],
        cc: [],
        subject: vacSubject,
        bodyHtml: `<p>${vacBody}</p>`,
        bodyText: vacBody,
        messageId: vacMsgId,
        inReplyTo: params.messageId,
        referencesHeader: params.messageId,
        isInternalAuthenticated: true,
      });
    } else if (isSmtpRelayConfigured()) {
      const transport = createSmtpTransport();
      await transport
        .sendMail({
          from: { name: sanitizeHeaderValue(displayName), address: addr },
          to: params.fromAddress,
          subject: vacSubject,
          text: vacBody,
          html: `<p>${vacBody}</p>`,
          messageId: vacMsgId,
          inReplyTo: params.messageId,
          references: params.messageId,
        })
        .catch(() => {});
    }
  }

  if (settings?.auto_forward_to && settings.auto_forward_to.includes('@') && targetFolder !== 'spam') {
    const fwdTarget = settings.auto_forward_to.trim().toLowerCase();
    if (fwdTarget !== addr) {
      if (isInternalAddress(fwdTarget)) {
        await deliverToLocalMailbox({
          recipientAddress: fwdTarget,
          fromName: params.fromName,
          fromAddress: params.fromAddress,
          to: [{ address: fwdTarget }],
          cc: [],
          subject: `Fwd: ${params.subject}`,
          bodyHtml: sanitizedHtml,
          bodyText: cleanText,
          messageId: generateMessageId(),
          attachments: safeAttachments,
          isInternalAuthenticated: true,
        }).catch(() => {});
      } else if (isSmtpRelayConfigured()) {
        const transport = createSmtpTransport();
        await transport
          .sendMail({
            from: { name: 'Soidr Mail Forwarder', address: addr },
            replyTo: params.fromAddress,
            to: fwdTarget,
            subject: `Fwd: ${params.subject}`,
            text: cleanText,
            html: sanitizedHtml,
          })
          .catch(() => {});
      }
    }
  }

  return {
    delivered: true,
    emailId: insertedEmailId,
    threadId,
    spamDetected: targetFolder === 'spam',
  };
}

export async function recordBounceNotice(params: {
  senderUserId: number;
  senderAddress: string;
  failedRecipient: string;
  originalSubject: string;
  reason: string;
  originalEmailId: number;
}): Promise<void> {
  const bounceMsgId = generateMessageId();
  const bodyHtml = `<p><strong>Delivery has failed to the following recipient:</strong></p>
    <p>Recipient: <code>${params.failedRecipient}</code></p>
    <p>Subject: ${params.originalSubject}</p>
    <p>Diagnostic reason: ${params.reason}</p>`;
  const bodyText = `Delivery failed to ${params.failedRecipient}. Subject: ${params.originalSubject}. Reason: ${params.reason}`;

  await deliverToLocalMailbox({
    recipientAddress: params.senderAddress,
    fromName: 'Mail Delivery Subsystem',
    fromAddress: `mailer-daemon@${MAIL_DOMAIN}`,
    to: [{ address: params.senderAddress }],
    cc: [],
    subject: `Delivery Status Notification (Failure): ${params.originalSubject}`,
    bodyHtml,
    bodyText,
    messageId: bounceMsgId,
    category: 'updates',
    isInternalAuthenticated: true,
  });

  await db.query(
    `UPDATE email_recipients SET delivery_status = 'bounced', error_message = $1, updated_at = $2
     WHERE email_id = $3 AND LOWER(address) = $4`,
    [params.reason, new Date().toISOString(), params.originalEmailId, params.failedRecipient.toLowerCase()]
  );
  await recomputeEmailDeliveryStatus(params.originalEmailId);
}

export async function recomputeEmailDeliveryStatus(emailId: number): Promise<DeliveryStatus> {
  const recRes = await db.query<{
    address: string;
    delivery_status: string;
    smtp_response: string | null;
    error_message: string | null;
  }>('SELECT address, delivery_status, smtp_response, error_message FROM email_recipients WHERE email_id = $1', [
    emailId,
  ]);

  if (recRes.rows.length === 0) return 'sent_to_server';

  const statuses = recRes.rows.map((r) => r.delivery_status);
  let aggregate: DeliveryStatus = 'queued';

  if (statuses.every((s) => s === 'delivered')) {
    aggregate = 'delivered';
  } else if (statuses.every((s) => s === 'bounced')) {
    aggregate = 'bounced';
  } else if (statuses.every((s) => s === 'failed')) {
    aggregate = 'failed';
  } else if (statuses.some((s) => s === 'bounced' || s === 'failed')) {
    aggregate = statuses.some((s) => s === 'delivered' || s === 'sent_to_server')
      ? 'partially_failed'
      : statuses.some((s) => s === 'bounced')
        ? 'bounced'
        : 'failed';
  } else if (statuses.some((s) => s === 'sent_to_server')) {
    aggregate = 'sent_to_server';
  } else if (statuses.every((s) => s === 'scheduled')) {
    aggregate = 'scheduled';
  }

  const evidenceSummary = recRes.rows
    .map((r) => `${r.address}: ${r.delivery_status}${r.smtp_response ? ` (${r.smtp_response})` : r.error_message ? ` (${r.error_message})` : ''}`)
    .join(' | ');

  await db.query(`UPDATE emails SET delivery_status = $1, delivery_evidence = $2, updated_at = $3 WHERE id = $4`, [
    aggregate,
    evidenceSummary.slice(0, 1500),
    new Date().toISOString(),
    emailId,
  ]);

  return aggregate;
}

export async function handleDsnWebhookEvent(params: {
  messageId?: string;
  recipientAddress?: string;
  status: 'delivered' | 'bounced' | 'failed';
  diagnostic?: string;
}): Promise<{ updated: boolean; emailId?: number }> {
  const msgIdVariants = params.messageId
    ? [params.messageId.trim(), normalizeMessageIdToken(params.messageId), params.messageId.trim().replace(/^<|>$/g, '')]
    : [];

  if (msgIdVariants.length === 0) {
    return { updated: false };
  }

  const placeholders = msgIdVariants.map((_, i) => `$${i + 1}`).join(',');
  const emailRes = await db.query<{ id: number; owner_user_id: number; from_address: string; subject: string }>(
    `SELECT id, owner_user_id, from_address, subject FROM emails
     WHERE direction = 'outbound' AND message_id IN (${placeholders})
     LIMIT 1`,
    msgIdVariants
  );

  const original = emailRes.rows[0];
  if (!original) return { updated: false };

  const nowIso = new Date().toISOString();
  const targetAddr = params.recipientAddress?.trim().toLowerCase();

  if (targetAddr) {
    await db.query(
      `UPDATE email_recipients
       SET delivery_status = $1,
           smtp_response = CASE WHEN $1 = 'delivered' THEN $2 ELSE smtp_response END,
           error_message = CASE WHEN $1 != 'delivered' THEN $2 ELSE error_message END,
           delivered_at = CASE WHEN $1 = 'delivered' THEN $3 ELSE delivered_at END,
           updated_at = $3
       WHERE email_id = $4 AND LOWER(address) = $5`,
      [params.status, params.diagnostic || `DSN ${params.status}`, nowIso, original.id, targetAddr]
    );
  } else {
    await db.query(
      `UPDATE email_recipients
       SET delivery_status = $1,
           smtp_response = CASE WHEN $1 = 'delivered' THEN $2 ELSE smtp_response END,
           error_message = CASE WHEN $1 != 'delivered' THEN $2 ELSE error_message END,
           delivered_at = CASE WHEN $1 = 'delivered' THEN $3 ELSE delivered_at END,
           updated_at = $3
       WHERE email_id = $4`,
      [params.status, params.diagnostic || `DSN ${params.status}`, nowIso, original.id]
    );
  }

  const newStatus = await recomputeEmailDeliveryStatus(original.id);
  await db.query(
    `INSERT INTO delivery_logs (user_id, email_id, direction, sender_address, recipient_address, message_id, status, smtp_response, error_message)
     VALUES ($1, $2, 'outbound', $3, $4, $5, $6, $7, $8)`,
    [
      original.owner_user_id,
      original.id,
      original.from_address,
      targetAddr || 'multiple',
      params.messageId,
      params.status,
      params.status === 'delivered' ? params.diagnostic || 'Verified delivered via DSN' : null,
      params.status !== 'delivered' ? params.diagnostic || 'Remote bounce reported via DSN' : null,
    ]
  );

  if (params.status === 'bounced' && targetAddr) {
    await recordBounceNotice({
      senderUserId: original.owner_user_id,
      senderAddress: original.from_address,
      failedRecipient: targetAddr,
      originalSubject: original.subject,
      reason: params.diagnostic || 'Remote recipient rejected the message',
      originalEmailId: original.id,
    });
  }

  pushToUser(original.owner_user_id, 'email:updated', {
    emailId: original.id,
    deliveryStatus: newStatus,
  });

  return { updated: true, emailId: original.id };
}

export async function processEmailQueue(): Promise<{ processed: number; sent: number; failed: number }> {
  const nowIso = new Date().toISOString();

  // Promote scheduled emails whose scheduled_at has arrived
  const scheduledRes = await db.query<{
    id: number;
    owner_user_id: number;
    to_json: string;
    cc_json: string;
    bcc_json: string;
  }>(
    `SELECT id, owner_user_id, to_json, cc_json, bcc_json
     FROM emails
     WHERE folder_slug = 'scheduled' AND scheduled_at IS NOT NULL AND scheduled_at <= $1 AND is_draft = $2`,
    [nowIso, false]
  );

  for (const em of scheduledRes.rows) {
    await db.query(`UPDATE emails SET folder_slug = 'sent', scheduled_at = NULL, delivery_status = 'queued' WHERE id = $1`, [
      em.id,
    ]);
    await db.query(`UPDATE email_recipients SET delivery_status = 'queued' WHERE email_id = $1`, [em.id]);
    const toList = JSON.parse(em.to_json || '[]') as EmailRecipientInput[];
    const ccList = JSON.parse(em.cc_json || '[]') as EmailRecipientInput[];
    const bccList = JSON.parse(em.bcc_json || '[]') as EmailRecipientInput[];
    const allRecipients = [...toList, ...ccList, ...bccList];
    for (const r of allRecipients) {
      await db.query(
        `INSERT INTO email_queue (email_id, user_id, recipient_address, payload_json, status)
         VALUES ($1, $2, $3, $4, 'queued')`,
        [em.id, em.owner_user_id, r.address.toLowerCase(), JSON.stringify({ toList, ccList, bccList })]
      );
    }
  }

  // Fetch queued items ready to send (past undo window if any)
  const queueRes = await db.query<{
    queue_id: number;
    email_id: number;
    user_id: number;
    recipient_address: string;
    attempts: number;
    max_attempts: number;
    from_name: string;
    from_address: string;
    to_json: string;
    cc_json: string;
    subject: string;
    body_html: string;
    body_text: string;
    message_id: string;
    thread_id: string;
    in_reply_to: string | null;
    references_header: string | null;
    undo_until: string | null;
  }>(
    `SELECT q.id AS queue_id, q.email_id, q.user_id, q.recipient_address, q.attempts, q.max_attempts,
            e.from_name, e.from_address, e.to_json, e.cc_json, e.subject, e.body_html, e.body_text,
            e.message_id, e.thread_id, e.in_reply_to, e.references_header, e.undo_until
     FROM email_queue q
     JOIN emails e ON e.id = q.email_id
     WHERE q.status = 'queued' AND q.next_retry_at <= $1
     ORDER BY q.id ASC
     LIMIT 25`,
    [nowIso]
  );

  let processed = 0;
  let sent = 0;
  let failed = 0;

  for (const item of queueRes.rows) {
    if (item.undo_until && new Date(item.undo_until).getTime() > Date.now()) {
      continue;
    }

    processed++;
    await db.query(`UPDATE email_queue SET status = 'sending', attempts = attempts + 1, updated_at = $1 WHERE id = $2`, [
      nowIso,
      item.queue_id,
    ]);

    const attRes = await db.query<AttachmentInput>(
      `SELECT filename, content_type AS "contentType", size_bytes AS "sizeBytes", content_base64 AS "contentBase64"
       FROM email_attachments WHERE email_id = $1`,
      [item.email_id]
    );

    const toList = JSON.parse(item.to_json || '[]') as EmailRecipientInput[];
    const ccList = JSON.parse(item.cc_json || '[]') as EmailRecipientInput[];

    if (isInternalAddress(item.recipient_address)) {
      const outcome = await deliverToLocalMailbox({
        recipientAddress: item.recipient_address,
        fromName: item.from_name,
        fromAddress: item.from_address,
        to: toList,
        cc: ccList,
        subject: item.subject,
        bodyHtml: item.body_html,
        bodyText: item.body_text,
        messageId: item.message_id,
        inReplyTo: item.in_reply_to,
        referencesHeader: item.references_header,
        attachments: attRes.rows,
        isInternalAuthenticated: true,
      });

      if (outcome.delivered) {
        sent++;
        const resp = '250 2.0.0 Delivered to local @idr.ir mailbox';
        await db.query(`UPDATE email_queue SET status = 'sent', updated_at = $1 WHERE id = $2`, [
          new Date().toISOString(),
          item.queue_id,
        ]);
        await db.query(
          `UPDATE email_recipients SET delivery_status = 'delivered', smtp_response = $1, delivered_at = $2, updated_at = $2
           WHERE email_id = $3 AND LOWER(address) = $4`,
          [resp, new Date().toISOString(), item.email_id, item.recipient_address.toLowerCase()]
        );
        await recomputeEmailDeliveryStatus(item.email_id);
        await db.query(
          `INSERT INTO delivery_logs (user_id, email_id, direction, sender_address, recipient_address, message_id, status, smtp_response, attempts)
           VALUES ($1, $2, 'outbound', $3, $4, $5, 'delivered', $6, $7)`,
          [item.user_id, item.email_id, item.from_address, item.recipient_address, item.message_id, resp, item.attempts + 1]
        );
      } else {
        failed++;
        const reason = outcome.bouncedReason || 'Recipient mailbox unavailable';
        await db.query(`UPDATE email_queue SET status = 'failed', last_error = $1, updated_at = $2 WHERE id = $3`, [
          reason,
          new Date().toISOString(),
          item.queue_id,
        ]);
        await db.query(
          `INSERT INTO delivery_logs (user_id, email_id, direction, sender_address, recipient_address, message_id, status, error_message, attempts)
           VALUES ($1, $2, 'outbound', $3, $4, $5, 'bounced', $6, $7)`,
          [item.user_id, item.email_id, item.from_address, item.recipient_address, item.message_id, reason, item.attempts + 1]
        );
        await recordBounceNotice({
          senderUserId: item.user_id,
          senderAddress: item.from_address,
          failedRecipient: item.recipient_address,
          originalSubject: item.subject,
          reason,
          originalEmailId: item.email_id,
        });
      }
      pushToUser(item.user_id, 'email:updated', { emailId: item.email_id });
      continue;
    }

    // External email delivery via SMTP Relay or Direct MX (Gmail, Outlook, Yahoo, iCloud, Zoho, etc.)
    if (!isSmtpConfigured()) {
      const configError =
        'External SMTP server is not configured. Set SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS (or SMTP_DIRECT_MX=true) and verify DNS records (MX, SPF, DKIM, DMARC) for idr.ir.';
      failed++;
      await db.query(`UPDATE email_queue SET status = 'failed', last_error = $1, updated_at = $2 WHERE id = $3`, [
        configError,
        new Date().toISOString(),
        item.queue_id,
      ]);
      await db.query(
        `UPDATE email_recipients SET delivery_status = 'failed', error_message = $1, updated_at = $2
         WHERE email_id = $3 AND LOWER(address) = $4`,
        [configError, new Date().toISOString(), item.email_id, item.recipient_address.toLowerCase()]
      );
      await recomputeEmailDeliveryStatus(item.email_id);
      await db.query(
        `INSERT INTO delivery_logs (user_id, email_id, direction, sender_address, recipient_address, message_id, status, error_message, attempts)
         VALUES ($1, $2, 'outbound', $3, $4, $5, 'failed', $6, $7)`,
        [item.user_id, item.email_id, item.from_address, item.recipient_address, item.message_id, configError, item.attempts + 1]
      );
      pushToUser(item.user_id, 'email:updated', { emailId: item.email_id });
      continue;
    }

    try {
      const recipientDomain = item.recipient_address.split('@')[1] || '';
      let transport: Transporter;
      let routeDescription = 'SMTP relay';

      if (isSmtpRelayConfigured()) {
        transport = createSmtpTransport();
      } else {
        const direct = await createDirectMxTransport(recipientDomain);
        transport = direct.transport;
        routeDescription = `Direct MX (${direct.mxHost})`;
      }

      const displayName = sanitizeHeaderValue(item.from_name || item.from_address);
      const formattedTo = toList.map((r) => (r.name ? { name: sanitizeHeaderValue(r.name), address: r.address } : r.address));
      const formattedCc = ccList.map((r) => (r.name ? { name: sanitizeHeaderValue(r.name), address: r.address } : r.address));

      const info = await transport.sendMail({
        from: { name: displayName, address: item.from_address },
        replyTo: item.from_address,
        to: formattedTo.length > 0 ? formattedTo : item.recipient_address,
        ...(formattedCc.length > 0 ? { cc: formattedCc } : {}),
        // Use explicit SMTP envelope so each recipient receives once and BCC remains hidden
        envelope: {
          from: item.from_address,
          to: [item.recipient_address],
        },
        subject: item.subject,
        text: item.body_text,
        html: item.body_html,
        messageId: item.message_id,
        inReplyTo: item.in_reply_to || undefined,
        references: item.references_header || undefined,
        attachments: attRes.rows.map((a) => ({
          filename: a.filename,
          content: Buffer.from(a.contentBase64, 'base64'),
          contentType: a.contentType,
        })),
      });

      const smtpResp = info.response || `250 Accepted by ${routeDescription}`;
      const isDirectMxVerified = !isSmtpRelayConfigured() && isDirectMxEnabled() && smtpResp.startsWith('250');
      const recipientStatus: DeliveryStatus = isDirectMxVerified ? 'delivered' : 'sent_to_server';

      sent++;
      await db.query(`UPDATE email_queue SET status = 'sent', updated_at = $1 WHERE id = $2`, [
        new Date().toISOString(),
        item.queue_id,
      ]);
      await db.query(
        `UPDATE email_recipients SET delivery_status = $1, smtp_response = $2, delivered_at = $3, updated_at = $4
         WHERE email_id = $5 AND LOWER(address) = $6`,
        [
          recipientStatus,
          smtpResp,
          isDirectMxVerified ? new Date().toISOString() : null,
          new Date().toISOString(),
          item.email_id,
          item.recipient_address.toLowerCase(),
        ]
      );
      await recomputeEmailDeliveryStatus(item.email_id);

      await db.query(
        `INSERT INTO delivery_logs (user_id, email_id, direction, sender_address, recipient_address, message_id, status, smtp_response, attempts)
         VALUES ($1, $2, 'outbound', $3, $4, $5, $6, $7, $8)`,
        [
          item.user_id,
          item.email_id,
          item.from_address,
          item.recipient_address,
          info.messageId || item.message_id,
          recipientStatus,
          smtpResp,
          item.attempts + 1,
        ]
      );
    } catch (err) {
      failed++;
      const errMsg = err instanceof Error ? err.message : 'SMTP delivery failed';
      const isHardBounce = /\b5[0-9]{2}\b/.test(errMsg);
      const nextAttempts = item.attempts + 1;
      const shouldRetry = !isHardBounce && nextAttempts < item.max_attempts;
      const backoffMs = Math.pow(2, nextAttempts) * 60_000;
      const nextRetryIso = new Date(Date.now() + backoffMs).toISOString();

      await db.query(
        `UPDATE email_queue SET status = $1, last_error = $2, next_retry_at = $3, updated_at = $4 WHERE id = $5`,
        [shouldRetry ? 'queued' : 'failed', errMsg, nextRetryIso, new Date().toISOString(), item.queue_id]
      );

      if (!shouldRetry) {
        await db.query(
          `UPDATE email_recipients SET delivery_status = $1, error_message = $2, updated_at = $3
           WHERE email_id = $4 AND LOWER(address) = $5`,
          [isHardBounce ? 'bounced' : 'failed', errMsg, new Date().toISOString(), item.email_id, item.recipient_address.toLowerCase()]
        );
        await recordBounceNotice({
          senderUserId: item.user_id,
          senderAddress: item.from_address,
          failedRecipient: item.recipient_address,
          originalSubject: item.subject,
          reason: errMsg,
          originalEmailId: item.email_id,
        });
      }

      await db.query(
        `INSERT INTO delivery_logs (user_id, email_id, direction, sender_address, recipient_address, message_id, status, error_message, attempts)
         VALUES ($1, $2, 'outbound', $3, $4, $5, $6, $7, $8)`,
        [
          item.user_id,
          item.email_id,
          item.from_address,
          item.recipient_address,
          item.message_id,
          shouldRetry ? 'retrying' : isHardBounce ? 'bounced' : 'failed',
          errMsg,
          nextAttempts,
        ]
      );
    }

    pushToUser(item.user_id, 'email:updated', { emailId: item.email_id });
  }

  return { processed, sent, failed };
}

function extractRecipientAddressesFromParsed(parsed: ParsedMail, envelopeRecipients: string[] = []): string[] {
  const candidates = new Set<string>();

  for (const addr of envelopeRecipients) {
    if (addr && isInternalAddress(addr)) candidates.add(addr.trim().toLowerCase());
  }

  const addFromAddressObj = (obj: ParsedMail['to']) => {
    const arr = Array.isArray(obj) ? obj : obj ? [obj] : [];
    for (const group of arr) {
      for (const entry of group.value || []) {
        if (entry.address && isInternalAddress(entry.address)) {
          candidates.add(entry.address.trim().toLowerCase());
        }
      }
    }
  };
  addFromAddressObj(parsed.to);
  addFromAddressObj(parsed.cc);

  // Extract BCC / forwarding targets from standard delivery headers
  for (const hdrName of ['delivered-to', 'x-original-to', 'envelope-to', 'x-envelope-to', 'x-forwarded-to']) {
    const val = parsed.headers.get(hdrName);
    if (!val) continue;
    const rawList = Array.isArray(val) ? val : [val];
    for (const item of rawList) {
      const str = typeof item === 'string' ? item : String((item as { text?: string })?.text || '');
      const matches = str.match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi) || [];
      for (const m of matches) {
        if (isInternalAddress(m)) candidates.add(m.toLowerCase());
      }
    }
  }

  return Array.from(candidates);
}

async function processInboundDsnIfApplicable(parsed: ParsedMail, rawTextFallback: string): Promise<boolean> {
  const contentType = String(parsed.headers.get('content-type') || '').toLowerCase();
  const fromAddr = parsed.from?.value?.[0]?.address?.toLowerCase() || '';
  const isDsn =
    contentType.includes('delivery-status') ||
    contentType.includes('multipart/report') ||
    fromAddr.startsWith('mailer-daemon@') ||
    fromAddr.startsWith('postmaster@');

  if (!isDsn) return false;

  const fullBody = `${parsed.text || ''}\n${rawTextFallback}`;
  const origMsgIdMatch =
    fullBody.match(/Original-Message-ID:\s*(<[^>]+>)/i) ||
    fullBody.match(/Message-ID:\s*(<[^>]+>)/i);
  const finalRcptMatch = fullBody.match(/Final-Recipient:\s*(?:rfc822;)?\s*([^\s<>]+@[^\s<>]+)/i);
  const actionMatch = fullBody.match(/Action:\s*(failed|delivered|delayed|relayed)/i);
  const diagMatch = fullBody.match(/Diagnostic-Code:\s*([^\r\n]+)/i);

  const origMessageId = parsed.inReplyTo || origMsgIdMatch?.[1];
  if (!origMessageId) return false;

  const action = actionMatch?.[1]?.toLowerCase();
  const status: 'delivered' | 'bounced' | 'failed' =
    action === 'delivered' ? 'delivered' : 'bounced';

  const result = await handleDsnWebhookEvent({
    messageId: origMessageId,
    recipientAddress: finalRcptMatch?.[1],
    status,
    diagnostic: diagMatch?.[1] || parsed.subject || 'DSN report received',
  });

  return result.updated;
}

export async function ingestRawMimeEmail(
  rawSource: Buffer | string,
  options?: {
    envelopeRecipients?: string[];
    envelopeSender?: string;
    senderIp?: string;
    heloHost?: string;
  }
): Promise<{ deliveredCount: number; messageId: string; recipients: Array<{ recipient: string; delivered: boolean; emailId?: number; bouncedReason?: string }> }> {
  const parsed = await simpleParser(rawSource);
  const messageId = normalizeMessageIdToken(parsed.messageId || '') || generateMessageId();

  const rawString = typeof rawSource === 'string' ? rawSource : rawSource.toString('utf8');
  await processInboundDsnIfApplicable(parsed, rawString);

  const toList: EmailRecipientInput[] = [];
  const toVal = Array.isArray(parsed.to) ? parsed.to : parsed.to ? [parsed.to] : [];
  for (const group of toVal) {
    for (const entry of group.value || []) {
      if (entry.address) {
        toList.push({ address: entry.address.toLowerCase(), name: entry.name });
      }
    }
  }

  const ccList: EmailRecipientInput[] = [];
  const ccVal = Array.isArray(parsed.cc) ? parsed.cc : parsed.cc ? [parsed.cc] : [];
  for (const group of ccVal) {
    for (const entry of group.value || []) {
      if (entry.address) {
        ccList.push({ address: entry.address.toLowerCase(), name: entry.name });
      }
    }
  }

  const fromEntry = parsed.from?.value?.[0];
  const fromAddress = (fromEntry?.address || options?.envelopeSender || 'unknown@external').toLowerCase();
  const fromName = fromEntry?.name || fromAddress;

  const attachments: AttachmentInput[] = (parsed.attachments || []).map((att) => ({
    filename: att.filename || 'attachment',
    contentType: att.contentType || 'application/octet-stream',
    sizeBytes: att.size || att.content.length,
    contentBase64: att.content.toString('base64'),
    contentId: att.contentId || null,
    isInline: att.contentDisposition === 'inline',
  }));

  const authResultsHeader = String(parsed.headers.get('authentication-results') || '');
  const authVerification = await verifyInboundAuthentication({
    rawSource,
    fromAddress,
    senderIp: options?.senderIp,
    heloHost: options?.heloHost,
    authResultsHeader,
    isInternal: false,
  });

  const targets = extractRecipientAddressesFromParsed(parsed, options?.envelopeRecipients);
  const results: Array<{ recipient: string; delivered: boolean; emailId?: number; bouncedReason?: string }> = [];
  let deliveredCount = 0;

  for (const targetAddr of targets) {
    const res = await deliverToLocalMailbox({
      recipientAddress: targetAddr,
      fromName,
      fromAddress,
      to: toList.length > 0 ? toList : [{ address: targetAddr }],
      cc: ccList,
      subject: parsed.subject || '(No Subject)',
      bodyHtml: typeof parsed.html === 'string' ? parsed.html : `<pre>${parsed.text || ''}</pre>`,
      bodyText: parsed.text || '',
      messageId,
      inReplyTo: parsed.inReplyTo || null,
      referencesHeader: Array.isArray(parsed.references)
        ? parsed.references.join(' ')
        : parsed.references || null,
      attachments,
      authVerification,
      isInternalAuthenticated: false,
    });
    results.push({ recipient: targetAddr, delivered: res.delivered, emailId: res.emailId, bouncedReason: res.bouncedReason });
    if (res.delivered) deliveredCount++;
  }

  return { deliveredCount, messageId, recipients: results };
}

export async function syncImapMailbox(): Promise<{ synced: number; configured: boolean; foldersChecked: string[]; error?: string }> {
  if (!isImapConfigured()) {
    return {
      synced: 0,
      configured: false,
      foldersChecked: [],
      error: 'IMAP server not configured. Set IMAP_HOST, IMAP_PORT, IMAP_USER, IMAP_PASS in server environment.',
    };
  }

  const client = new ImapFlow({
    host: process.env.IMAP_HOST!.trim(),
    port: Number(process.env.IMAP_PORT || 993),
    secure: process.env.IMAP_TLS !== 'false',
    auth: {
      user: process.env.IMAP_USER!.trim(),
      pass: process.env.IMAP_PASS!.trim(),
    },
    logger: false,
  });

  const folderNames = (process.env.IMAP_SYNC_FOLDERS || 'INBOX')
    .split(',')
    .map((f) => f.trim())
    .filter(Boolean);

  let synced = 0;
  const foldersChecked: string[] = [];

  try {
    await client.connect();

    for (const folderName of folderNames) {
      let lock;
      try {
        lock = await client.getMailboxLock(folderName);
      } catch {
        continue; // Folder may not exist on remote IMAP server (e.g. Spam vs Junk)
      }

      foldersChecked.push(folderName);
      try {
        const uids = await client.search({ seen: false }, { uid: true });
        if (Array.isArray(uids) && uids.length > 0) {
          for await (const msg of client.fetch(uids, { source: true, uid: true }, { uid: true })) {
            if (!msg.source) continue;
            const ingestRes = await ingestRawMimeEmail(msg.source);
            synced += ingestRes.deliveredCount;
            await client.messageFlagsAdd({ uid: msg.uid }, ['\\Seen'], { uid: true });
          }
        }
      } finally {
        lock.release();
      }
    }

    await client.logout();
    return { synced, configured: true, foldersChecked };
  } catch (err) {
    return {
      synced,
      configured: true,
      foldersChecked,
      error: err instanceof Error ? err.message : 'IMAP sync failed',
    };
  }
}

export async function verifySmtpConnection(): Promise<{ ok: boolean; mode: string; detail: string }> {
  if (isSmtpRelayConfigured()) {
    try {
      const transport = createSmtpTransport();
      await transport.verify();
      return { ok: true, mode: 'relay', detail: `Connected & authenticated to ${process.env.SMTP_HOST}:${process.env.SMTP_PORT || 587}` };
    } catch (err) {
      return { ok: false, mode: 'relay', detail: err instanceof Error ? err.message : 'SMTP verification failed' };
    }
  }
  if (isDirectMxEnabled()) {
    return { ok: true, mode: 'direct_mx', detail: 'Direct MX outbound enabled (resolves recipient MX on port 25)' };
  }
  return { ok: false, mode: 'unconfigured', detail: 'SMTP_HOST/SMTP_USER/SMTP_PASS and SMTP_DIRECT_MX are not configured.' };
}

export async function verifyImapConnection(): Promise<{ ok: boolean; detail: string }> {
  if (!isImapConfigured()) {
    return { ok: false, detail: 'IMAP_HOST/IMAP_USER/IMAP_PASS are not configured.' };
  }
  const client = new ImapFlow({
    host: process.env.IMAP_HOST!.trim(),
    port: Number(process.env.IMAP_PORT || 993),
    secure: process.env.IMAP_TLS !== 'false',
    auth: {
      user: process.env.IMAP_USER!.trim(),
      pass: process.env.IMAP_PASS!.trim(),
    },
    logger: false,
  });
  try {
    await client.connect();
    await client.logout();
    return { ok: true, detail: `Connected & authenticated to ${process.env.IMAP_HOST}:${process.env.IMAP_PORT || 993}` };
  } catch (err) {
    return { ok: false, detail: err instanceof Error ? err.message : 'IMAP connection failed' };
  }
}

export interface DnsVerificationReport {
  domain: string;
  checkedAt: string;
  mx: { ok: boolean; records: Array<{ exchange: string; priority: number }>; error?: string };
  spf: { ok: boolean; record?: string; error?: string };
  dmarc: { ok: boolean; record?: string; error?: string };
  dkim: { ok: boolean; selector: string; record?: string; error?: string };
  smtpConfigured: boolean;
  smtpRelayConfigured: boolean;
  directMxEnabled: boolean;
  imapConfigured: boolean;
  inboundSmtpEnabled: boolean;
  dkimKeyConfigured: boolean;
  readyForExternalMail: boolean;
}

export async function checkDomainDns(domain = MAIL_DOMAIN): Promise<DnsVerificationReport> {
  const selector = process.env.DKIM_SELECTOR || 'soidr';
  const report: DnsVerificationReport = {
    domain,
    checkedAt: new Date().toISOString(),
    mx: { ok: false, records: [] },
    spf: { ok: false },
    dmarc: { ok: false },
    dkim: { ok: false, selector },
    smtpConfigured: isSmtpConfigured(),
    smtpRelayConfigured: isSmtpRelayConfigured(),
    directMxEnabled: isDirectMxEnabled(),
    imapConfigured: isImapConfigured(),
    inboundSmtpEnabled: process.env.INBOUND_SMTP_ENABLED === 'true',
    dkimKeyConfigured: Boolean(getDkimConfig()),
    readyForExternalMail: false,
  };

  try {
    const mx = await dns.resolveMx(domain);
    report.mx.records = mx.sort((a, b) => a.priority - b.priority);
    const hasPublicMx = mx.some((r) => r.exchange && !['localhost', '127.0.0.1', '.'].includes(r.exchange.toLowerCase()));
    report.mx.ok = hasPublicMx;
    if (mx.length > 0 && !hasPublicMx) {
      report.mx.error = 'MX points to localhost/null. Point MX to your public mail server (e.g. 10 mail.idr.ir).';
    }
  } catch (err) {
    report.mx.error = err instanceof Error ? err.message : 'MX lookup failed';
  }

  try {
    const txt = await dns.resolveTxt(domain);
    const flat = txt.map((parts) => parts.join(''));
    const spf = flat.find((r) => r.toLowerCase().startsWith('v=spf1'));
    if (spf) {
      report.spf.record = spf;
      if (spf.replace(/\s+/g, ' ').trim().toLowerCase() === 'v=spf1 -all') {
        report.spf.ok = false;
        report.spf.error = 'SPF is currently "v=spf1 -all" (blocks all outbound mail). Authorize your SMTP server IP/include.';
      } else {
        report.spf.ok = true;
      }
    } else {
      report.spf.error = 'No v=spf1 TXT record found';
    }
  } catch (err) {
    report.spf.error = err instanceof Error ? err.message : 'SPF TXT lookup failed';
  }

  try {
    const dmarcTxt = await dns.resolveTxt(`_dmarc.${domain}`);
    const flat = dmarcTxt.map((parts) => parts.join(''));
    const dmarc = flat.find((r) => r.toLowerCase().startsWith('v=dmarc1'));
    if (dmarc) {
      report.dmarc.ok = true;
      report.dmarc.record = dmarc;
    } else {
      report.dmarc.error = 'No v=DMARC1 TXT record found';
    }
  } catch (err) {
    report.dmarc.error = err instanceof Error ? err.message : 'DMARC TXT lookup failed';
  }

  try {
    const dkimTxt = await dns.resolveTxt(`${selector}._domainkey.${domain}`);
    const flat = dkimTxt.map((parts) => parts.join(''));
    const dkim = flat.find((r) => r.toLowerCase().includes('v=dkim1'));
    if (dkim) {
      report.dkim.ok = true;
      report.dkim.record = dkim;
    } else {
      report.dkim.error = `No v=DKIM1 record found at ${selector}._domainkey.${domain}`;
    }
  } catch (err) {
    report.dkim.error = err instanceof Error ? err.message : 'DKIM TXT lookup failed';
  }

  report.readyForExternalMail =
    report.mx.ok &&
    report.spf.ok &&
    report.dmarc.ok &&
    report.smtpConfigured &&
    (report.imapConfigured || report.inboundSmtpEnabled || Boolean(process.env.INBOUND_WEBHOOK_SECRET));

  return report;
}
