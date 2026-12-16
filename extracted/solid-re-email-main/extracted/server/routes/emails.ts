import crypto from 'node:crypto';
import express, { Router } from 'express';
import { db, toBool } from '../db.ts';
import {
  type AttachmentInput,
  deliverToLocalMailbox,
  type EmailRecipientInput,
  generateMessageId,
  handleDsnWebhookEvent,
  ingestRawMimeEmail,
  isInternalAddress,
  processEmailQueue,
  resolveThreadIdForRecipient,
  syncImapMailbox,
} from '../mailEngine.ts';
import { inspectAttachmentSafety, MAX_TOTAL_MESSAGE_BYTES, verifyInboundAuthentication } from '../mailSecurity.ts';
import { type AuthenticatedRequest, requireAuth } from '../middleware/auth.ts';
import { pushToUser } from '../realtime.ts';
import { isValidEmailAddress, sanitizeEmailHtml, stripHtmlToText } from '../security.ts';

const router = Router();

// Public inbound mail webhook (authenticated via INBOUND_WEBHOOK_SECRET header)
router.post('/inbound', async (req, res) => {
  const configuredSecret = process.env.INBOUND_WEBHOOK_SECRET?.trim();
  const providedSecret = String(req.headers['x-inbound-secret'] || '');
  if (!configuredSecret) {
    res.status(503).json({ error: 'Inbound webhook is not configured on this server.' });
    return;
  }
  if (providedSecret !== configuredSecret) {
    res.status(401).json({ error: 'Invalid inbound webhook secret.' });
    return;
  }

  const body = (req.body || {}) as {
    from?: string;
    fromName?: string;
    to?: string[];
    cc?: string[];
    subject?: string;
    html?: string;
    text?: string;
    messageId?: string;
    inReplyTo?: string;
    attachments?: AttachmentInput[];
  };

  if (!body.from || !Array.isArray(body.to) || body.to.length === 0) {
    res.status(400).json({ error: 'from and to[] are required.' });
    return;
  }

  try {
    const toList = body.to.map((addr) => ({ address: addr.trim().toLowerCase() }));
    const ccList = (body.cc || []).map((addr) => ({ address: addr.trim().toLowerCase() }));
    const messageId = body.messageId || generateMessageId();
    const bodyObj = body as typeof body & { references?: string; authResultsHeader?: string; senderIp?: string };
    const authVerification = await verifyInboundAuthentication({
      fromAddress: body.from,
      senderIp: bodyObj.senderIp,
      authResultsHeader: bodyObj.authResultsHeader,
      isInternal: false,
    });
    const results = [];

    for (const r of [...toList, ...ccList]) {
      if (isInternalAddress(r.address)) {
        const result = await deliverToLocalMailbox({
          recipientAddress: r.address,
          fromName: body.fromName || body.from,
          fromAddress: body.from,
          to: toList,
          cc: ccList,
          subject: body.subject || '(No Subject)',
          bodyHtml: body.html || `<p>${body.text || ''}</p>`,
          bodyText: body.text || '',
          messageId,
          inReplyTo: body.inReplyTo || null,
          referencesHeader: bodyObj.references || null,
          attachments: body.attachments || [],
          authVerification,
          isInternalAuthenticated: false,
        });
        results.push({ recipient: r.address, ...result });
      }
    }

    res.json({ ok: true, results });
  } catch (err) {
    console.error('Inbound webhook error:', err);
    res.status(500).json({ error: 'Failed to process inbound email.' });
  }
});

// Raw RFC 822 MIME (.eml) inbound webhook for Postfix / Cloudflare Email Workers / Haraka
router.post(
  '/inbound/raw',
  express.text({ type: ['message/rfc822', 'text/plain'], limit: '25mb' }),
  async (req, res) => {
    const configuredSecret = process.env.INBOUND_WEBHOOK_SECRET?.trim();
    const providedSecret = String(req.headers['x-inbound-secret'] || '');
    if (!configuredSecret) {
      res.status(503).json({ error: 'Inbound webhook is not configured on this server.' });
      return;
    }
    if (providedSecret !== configuredSecret) {
      res.status(401).json({ error: 'Invalid inbound webhook secret.' });
      return;
    }

    const rawMime = typeof req.body === 'string' ? req.body : (req.body as { raw?: string })?.raw;
    if (!rawMime || !rawMime.trim()) {
      res.status(400).json({ error: 'Raw RFC 822 MIME message payload is required.' });
      return;
    }

    const envelopeRcptHeader = String(req.headers['x-envelope-to'] || '');
    const envelopeRecipients = envelopeRcptHeader
      ? envelopeRcptHeader.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)
      : (req.body as { envelopeTo?: string[] })?.envelopeTo || [];

    try {
      const outcome = await ingestRawMimeEmail(rawMime, { envelopeRecipients });
      res.json({ ok: true, ...outcome });
    } catch (err) {
      console.error('Inbound raw MIME error:', err);
      res.status(500).json({ error: 'Failed to parse or deliver raw MIME email.' });
    }
  }
);

// Delivery Status Notification (DSN) webhook for verified external delivery / bounce evidence
router.post('/dsn', async (req, res) => {
  const configuredSecret = process.env.INBOUND_WEBHOOK_SECRET?.trim();
  const providedSecret = String(req.headers['x-inbound-secret'] || '');
  if (!configuredSecret) {
    res.status(503).json({ error: 'DSN webhook secret is not configured on this server.' });
    return;
  }
  if (providedSecret !== configuredSecret) {
    res.status(401).json({ error: 'Invalid DSN webhook secret.' });
    return;
  }

  const { messageId, recipientAddress, status, diagnostic } = (req.body || {}) as {
    messageId?: string;
    recipientAddress?: string;
    status?: 'delivered' | 'bounced' | 'failed';
    diagnostic?: string;
  };

  if (!messageId || !status || !['delivered', 'bounced', 'failed'].includes(status)) {
    res.status(400).json({ error: 'messageId and valid status (delivered, bounced, failed) are required.' });
    return;
  }

  try {
    const result = await handleDsnWebhookEvent({ messageId, recipientAddress, status, diagnostic });
    res.json({ ok: true, ...result });
  } catch (err) {
    console.error('DSN webhook error:', err);
    res.status(500).json({ error: 'Failed to process delivery status notification.' });
  }
});

router.use(requireAuth);

async function getUserStorageUsage(userId: number): Promise<{
  quotaBytes: number;
  emailBytes: number;
  attachmentBytes: number;
  usedBytes: number;
}> {
  const uRes = await db.query<{ storage_quota_bytes: number }>(
    'SELECT storage_quota_bytes FROM users WHERE id = $1',
    [userId]
  );
  const attRes = await db.query<{ total: number }>(
    'SELECT COALESCE(SUM(size_bytes), 0) AS total FROM email_attachments WHERE user_id = $1',
    [userId]
  );
  const emRes = await db.query<{ total: number }>(
    'SELECT COALESCE(SUM(size_bytes), 0) AS total FROM emails WHERE owner_user_id = $1',
    [userId]
  );

  const quotaBytes = Number(uRes.rows[0]?.storage_quota_bytes || 5368709120);
  const attachmentBytes = Number(attRes.rows[0]?.total || 0);
  const totalEmailBytes = Number(emRes.rows[0]?.total || 0);
  const emailBytes = Math.max(0, totalEmailBytes - attachmentBytes);
  const usedBytes = emailBytes + attachmentBytes;

  return { quotaBytes, emailBytes, attachmentBytes, usedBytes };
}

router.get('/counts', async (req: AuthenticatedRequest, res) => {
  const userId = req.auth!.userId;
  try {
    // Unsnooze any emails whose snooze time has elapsed
    await db.query(
      `UPDATE emails SET folder_slug = 'inbox', snoozed_until = NULL
       WHERE owner_user_id = $1 AND folder_slug = 'snoozed' AND snoozed_until IS NOT NULL AND snoozed_until <= $2`,
      [userId, new Date().toISOString()]
    );

    const foldersRes = await db.query<{ id: number; slug: string; name: string; is_system: unknown; sort_order: number }>(
      'SELECT id, slug, name, is_system, sort_order FROM folders WHERE user_id = $1 ORDER BY sort_order ASC, id ASC',
      [userId]
    );

    const unreadByFolder = await db.query<{ folder_slug: string; cnt: number }>(
      `SELECT folder_slug, COUNT(*) AS cnt
       FROM emails
       WHERE owner_user_id = $1 AND is_read = $2 AND is_draft = $3
       GROUP BY folder_slug`,
      [userId, false, false]
    );

    const categoryCounts = await db.query<{ category: string; cnt: number }>(
      `SELECT category, COUNT(*) AS cnt
       FROM emails
       WHERE owner_user_id = $1 AND folder_slug = 'inbox' AND is_read = $2
       GROUP BY category`,
      [userId, false]
    );

    const draftsCount = await db.query<{ cnt: number }>(
      `SELECT COUNT(*) AS cnt FROM emails WHERE owner_user_id = $1 AND folder_slug = 'drafts'`,
      [userId]
    );

    const starredCount = await db.query<{ cnt: number }>(
      `SELECT COUNT(*) AS cnt FROM emails WHERE owner_user_id = $1 AND is_starred = $2 AND is_read = $3 AND folder_slug NOT IN ('trash', 'spam')`,
      [userId, true, false]
    );

    const importantCount = await db.query<{ cnt: number }>(
      `SELECT COUNT(*) AS cnt FROM emails WHERE owner_user_id = $1 AND is_important = $2 AND is_read = $3 AND folder_slug NOT IN ('trash', 'spam')`,
      [userId, true, false]
    );

    const countMap: Record<string, number> = {};
    for (const row of unreadByFolder.rows) {
      countMap[row.folder_slug] = Number(row.cnt);
    }
    for (const row of categoryCounts.rows) {
      countMap[row.category] = Number(row.cnt);
    }
    countMap.drafts = Number(draftsCount.rows[0]?.cnt || 0);
    countMap.starred = Number(starredCount.rows[0]?.cnt || 0);
    countMap.important = Number(importantCount.rows[0]?.cnt || 0);

    res.json({
      folders: foldersRes.rows.map((f) => ({
        id: Number(f.id),
        slug: f.slug,
        name: f.name,
        isSystem: toBool(f.is_system),
        sortOrder: Number(f.sort_order),
        unreadCount: countMap[f.slug] || 0,
      })),
      counts: countMap,
    });
  } catch (err) {
    console.error('Counts error:', err);
    res.status(500).json({ error: 'Failed to load folder counts.' });
  }
});

router.get('/', async (req: AuthenticatedRequest, res) => {
  const userId = req.auth!.userId;
  const folder = String(req.query.folder || 'inbox').trim().toLowerCase();
  const q = String(req.query.q || '').trim().toLowerCase();
  const fromFilter = String(req.query.from || '').trim().toLowerCase();
  const toFilter = String(req.query.to || '').trim().toLowerCase();
  const subjectFilter = String(req.query.subject || '').trim().toLowerCase();
  const unreadOnly = req.query.unread === '1' || req.query.unread === 'true';
  const starredOnly = req.query.starred === '1' || req.query.starred === 'true';
  const hasAttachment = req.query.hasAttachment === '1' || req.query.hasAttachment === 'true';
  const dateFrom = String(req.query.dateFrom || '').trim();
  const dateTo = String(req.query.dateTo || '').trim();
  const limit = Math.min(100, Math.max(1, Number(req.query.limit || 50)));
  const offset = Math.max(0, Number(req.query.offset || 0));

  try {
    const params: unknown[] = [userId];
    const conditions: string[] = ['e.owner_user_id = $1'];

    if (!q && !fromFilter && !toFilter && !subjectFilter) {
      if (folder === 'starred') {
        params.push(true);
        conditions.push(`e.is_starred = $${params.length} AND e.folder_slug NOT IN ('trash', 'spam')`);
      } else if (folder === 'important') {
        params.push(true);
        conditions.push(`e.is_important = $${params.length} AND e.folder_slug NOT IN ('trash', 'spam')`);
      } else if (folder === 'all') {
        conditions.push(`e.folder_slug NOT IN ('trash', 'spam')`);
      } else if (['primary', 'social', 'promotions', 'updates', 'forums'].includes(folder)) {
        params.push(folder);
        conditions.push(`e.folder_slug = 'inbox' AND e.category = $${params.length}`);
      } else {
        params.push(folder);
        conditions.push(`e.folder_slug = $${params.length}`);
      }
    }

    if (unreadOnly) {
      params.push(false);
      conditions.push(`e.is_read = $${params.length}`);
    }
    if (starredOnly) {
      params.push(true);
      conditions.push(`e.is_starred = $${params.length}`);
    }
    if (fromFilter) {
      params.push(`%${fromFilter}%`);
      conditions.push(`(LOWER(e.from_address) LIKE $${params.length} OR LOWER(e.from_name) LIKE $${params.length})`);
    }
    if (toFilter) {
      params.push(`%${toFilter}%`);
      conditions.push(`LOWER(e.to_json) LIKE $${params.length}`);
    }
    if (subjectFilter) {
      params.push(`%${subjectFilter}%`);
      conditions.push(`LOWER(e.subject) LIKE $${params.length}`);
    }
    if (q) {
      params.push(`%${q}%`);
      const p = `$${params.length}`;
      conditions.push(
        `(LOWER(e.subject) LIKE ${p} OR LOWER(e.body_text) LIKE ${p} OR LOWER(e.from_name) LIKE ${p} OR LOWER(e.from_address) LIKE ${p} OR LOWER(e.to_json) LIKE ${p})`
      );
    }
    if (dateFrom) {
      params.push(dateFrom);
      conditions.push(`e.created_at >= $${params.length}`);
    }
    if (dateTo) {
      params.push(`${dateTo}T23:59:59.999Z`);
      conditions.push(`e.created_at <= $${params.length}`);
    }
    if (hasAttachment) {
      conditions.push(`EXISTS (SELECT 1 FROM email_attachments ea WHERE ea.email_id = e.id)`);
    }

    params.push(limit);
    const limitParam = `$${params.length}`;
    params.push(offset);
    const offsetParam = `$${params.length}`;

    const rows = await db.query<{
      id: number;
      thread_id: string;
      message_id: string;
      folder_slug: string;
      category: string;
      direction: string;
      from_name: string;
      from_address: string;
      to_json: string;
      cc_json: string;
      subject: string;
      snippet: string;
      is_read: unknown;
      is_starred: unknown;
      is_important: unknown;
      is_draft: unknown;
      snoozed_until: string | null;
      scheduled_at: string | null;
      ai_priority: string | null;
      ai_phishing_risk: string | null;
      delivery_status: string;
      created_at: string;
      attachment_count: number;
    }>(
      `SELECT e.id, e.thread_id, e.message_id, e.folder_slug, e.category, e.direction,
              e.from_name, e.from_address, e.to_json, e.cc_json, e.subject, e.snippet,
              e.is_read, e.is_starred, e.is_important, e.is_draft, e.snoozed_until, e.scheduled_at,
              e.ai_priority, e.ai_phishing_risk, e.delivery_status, e.created_at,
              (SELECT COUNT(*) FROM email_attachments ea WHERE ea.email_id = e.id) AS attachment_count
       FROM emails e
       WHERE ${conditions.join(' AND ')}
       ORDER BY e.created_at DESC, e.id DESC
       LIMIT ${limitParam} OFFSET ${offsetParam}`,
      params
    );

    res.json({
      emails: rows.rows.map((e) => ({
        id: Number(e.id),
        threadId: e.thread_id,
        messageId: e.message_id,
        folderSlug: e.folder_slug,
        category: e.category,
        direction: e.direction,
        fromName: e.from_name,
        fromAddress: e.from_address,
        to: JSON.parse(e.to_json || '[]'),
        cc: JSON.parse(e.cc_json || '[]'),
        subject: e.subject,
        snippet: e.snippet,
        isRead: toBool(e.is_read),
        isStarred: toBool(e.is_starred),
        isImportant: toBool(e.is_important),
        isDraft: toBool(e.is_draft),
        snoozedUntil: e.snoozed_until,
        scheduledAt: e.scheduled_at,
        aiPriority: e.ai_priority,
        aiPhishingRisk: e.ai_phishing_risk,
        deliveryStatus: e.delivery_status,
        createdAt: e.created_at,
        attachmentCount: Number(e.attachment_count || 0),
      })),
    });
  } catch (err) {
    console.error('List emails error:', err);
    res.status(500).json({ error: 'Failed to load emails.' });
  }
});

router.get('/storage', async (req: AuthenticatedRequest, res) => {
  try {
    const usage = await getUserStorageUsage(req.auth!.userId);
    const atts = await db.query<{
      id: number;
      email_id: number;
      filename: string;
      content_type: string;
      size_bytes: number;
      created_at: string;
      subject: string;
    }>(
      `SELECT ea.id, ea.email_id, ea.filename, ea.content_type, ea.size_bytes, ea.created_at, e.subject
       FROM email_attachments ea
       JOIN emails e ON e.id = ea.email_id
       WHERE ea.user_id = $1
       ORDER BY ea.created_at DESC`,
      [req.auth!.userId]
    );
    res.json({
      ...usage,
      attachments: atts.rows.map((a) => ({
        id: Number(a.id),
        emailId: Number(a.email_id),
        filename: a.filename,
        contentType: a.content_type,
        sizeBytes: Number(a.size_bytes),
        createdAt: a.created_at,
        subject: a.subject,
      })),
    });
  } catch (err) {
    console.error('Storage stats error:', err);
    res.status(500).json({ error: 'Failed to load storage metrics.' });
  }
});

router.get('/folders', async (req: AuthenticatedRequest, res) => {
  try {
    const rows = await db.query<{ id: number; slug: string; name: string; is_system: unknown; sort_order: number }>(
      'SELECT id, slug, name, is_system, sort_order FROM folders WHERE user_id = $1 ORDER BY sort_order ASC, id ASC',
      [req.auth!.userId]
    );
    res.json({
      folders: rows.rows.map((f) => ({
        id: Number(f.id),
        slug: f.slug,
        name: f.name,
        isSystem: toBool(f.is_system),
        sortOrder: Number(f.sort_order),
      })),
    });
  } catch (err) {
    console.error('Folders list error:', err);
    res.status(500).json({ error: 'Failed to load folders.' });
  }
});

router.post('/folders', async (req: AuthenticatedRequest, res) => {
  const { name } = (req.body || {}) as { name?: string };
  if (!name || !name.trim()) {
    res.status(400).json({ error: 'Folder name is required.' });
    return;
  }
  const cleanName = name.trim().slice(0, 60);
  const slug = `custom-${cleanName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'folder'}`;

  try {
    const ins = await db.query<{ id: number; slug: string; name: string }>(
      'INSERT INTO folders (user_id, slug, name, is_system, sort_order) VALUES ($1, $2, $3, $4, 200) RETURNING id, slug, name',
      [req.auth!.userId, slug, cleanName, false]
    );
    res.status(201).json({ folder: { ...ins.rows[0], id: Number(ins.rows[0].id), isSystem: false } });
  } catch (err) {
    console.error('Create folder error:', err);
    res.status(409).json({ error: 'A folder with that name already exists.' });
  }
});

router.delete('/folders/:id', async (req: AuthenticatedRequest, res) => {
  const folderId = Number(req.params.id);
  try {
    const existing = await db.query<{ slug: string; is_system: unknown }>(
      'SELECT slug, is_system FROM folders WHERE id = $1 AND user_id = $2',
      [folderId, req.auth!.userId]
    );
    if (existing.rows.length === 0) {
      res.status(404).json({ error: 'Folder not found.' });
      return;
    }
    if (toBool(existing.rows[0].is_system)) {
      res.status(400).json({ error: 'System folders cannot be deleted.' });
      return;
    }
    await db.transaction(async (tx) => {
      await tx.query(`UPDATE emails SET folder_slug = 'archive' WHERE owner_user_id = $1 AND folder_slug = $2`, [
        req.auth!.userId,
        existing.rows[0].slug,
      ]);
      await tx.query('DELETE FROM folders WHERE id = $1 AND user_id = $2', [folderId, req.auth!.userId]);
    });
    res.json({ ok: true });
  } catch (err) {
    console.error('Delete folder error:', err);
    res.status(500).json({ error: 'Failed to delete folder.' });
  }
});

router.get('/filters', async (req: AuthenticatedRequest, res) => {
  try {
    const rows = await db.query<{
      id: number;
      name: string;
      match_field: string;
      match_value: string;
      action_type: string;
      action_value: string;
      is_active: unknown;
    }>('SELECT id, name, match_field, match_value, action_type, action_value, is_active FROM filters WHERE user_id = $1 ORDER BY id DESC', [
      req.auth!.userId,
    ]);
    res.json({
      filters: rows.rows.map((f) => ({
        id: Number(f.id),
        name: f.name,
        matchField: f.match_field,
        matchValue: f.match_value,
        actionType: f.action_type,
        actionValue: f.action_value,
        isActive: toBool(f.is_active),
      })),
    });
  } catch (err) {
    console.error('Filters error:', err);
    res.status(500).json({ error: 'Failed to load filters.' });
  }
});

router.post('/filters', async (req: AuthenticatedRequest, res) => {
  const { name, matchField, matchValue, actionType, actionValue } = (req.body || {}) as {
    name?: string;
    matchField?: string;
    matchValue?: string;
    actionType?: string;
    actionValue?: string;
  };
  if (!name?.trim() || !matchField || !matchValue?.trim() || !actionType) {
    res.status(400).json({ error: 'Filter name, match criteria, and action are required.' });
    return;
  }
  try {
    const ins = await db.query<{ id: number }>(
      `INSERT INTO filters (user_id, name, match_field, match_value, action_type, action_value, is_active)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
      [req.auth!.userId, name.trim(), matchField, matchValue.trim(), actionType, actionValue || '', true]
    );
    res.status(201).json({ id: Number(ins.rows[0].id) });
  } catch (err) {
    console.error('Create filter error:', err);
    res.status(500).json({ error: 'Failed to create filter rule.' });
  }
});

router.delete('/filters/:id', async (req: AuthenticatedRequest, res) => {
  try {
    await db.query('DELETE FROM filters WHERE id = $1 AND user_id = $2', [
      Number(req.params.id),
      req.auth!.userId,
    ]);
    res.json({ ok: true });
  } catch (err) {
    console.error('Delete filter error:', err);
    res.status(500).json({ error: 'Failed to delete filter rule.' });
  }
});

router.get('/notifications', async (req: AuthenticatedRequest, res) => {
  try {
    const rows = await db.query<{
      id: number;
      email_id: number | null;
      title: string;
      body: string;
      is_read: unknown;
      created_at: string;
    }>(
      'SELECT id, email_id, title, body, is_read, created_at FROM notifications WHERE user_id = $1 ORDER BY id DESC LIMIT 30',
      [req.auth!.userId]
    );
    res.json({
      notifications: rows.rows.map((n) => ({
        id: Number(n.id),
        emailId: n.email_id ? Number(n.email_id) : null,
        title: n.title,
        body: n.body,
        isRead: toBool(n.is_read),
        createdAt: n.created_at,
      })),
    });
  } catch (err) {
    console.error('Notifications error:', err);
    res.status(500).json({ error: 'Failed to load notifications.' });
  }
});

router.post('/notifications/read-all', async (req: AuthenticatedRequest, res) => {
  try {
    await db.query('UPDATE notifications SET is_read = $1 WHERE user_id = $2', [true, req.auth!.userId]);
    res.json({ ok: true });
  } catch (err) {
    console.error('Mark notifications error:', err);
    res.status(500).json({ error: 'Failed to update notifications.' });
  }
});

router.get('/delivery-logs', async (req: AuthenticatedRequest, res) => {
  try {
    const rows = await db.query<Record<string, unknown>>(
      `SELECT id, email_id, direction, sender_address, recipient_address, message_id, status, smtp_response, error_message, attempts, created_at
       FROM delivery_logs WHERE user_id = $1 ORDER BY id DESC LIMIT 50`,
      [req.auth!.userId]
    );
    res.json({ logs: rows.rows });
  } catch (err) {
    console.error('Delivery logs error:', err);
    res.status(500).json({ error: 'Failed to load delivery logs.' });
  }
});

router.post('/sync', async (_req: AuthenticatedRequest, res) => {
  try {
    const queueResult = await processEmailQueue();
    const imapResult = await syncImapMailbox();
    res.json({ queue: queueResult, imap: imapResult });
  } catch (err) {
    console.error('Sync error:', err);
    res.status(500).json({ error: 'Failed to sync mailbox.' });
  }
});

router.post('/draft', async (req: AuthenticatedRequest, res) => {
  const body = (req.body || {}) as {
    draftId?: number;
    to?: EmailRecipientInput[];
    cc?: EmailRecipientInput[];
    bcc?: EmailRecipientInput[];
    subject?: string;
    bodyHtml?: string;
    bodyText?: string;
    inReplyTo?: string | null;
    threadId?: string | null;
    attachments?: AttachmentInput[];
  };

  const userId = req.auth!.userId;
  const sanitizedHtml = sanitizeEmailHtml(body.bodyHtml || '');
  const cleanText = body.bodyText || stripHtmlToText(sanitizedHtml);
  const snippet = cleanText.slice(0, 180);
  const nowIso = new Date().toISOString();

  try {
    const profileRes = await db.query<{ display_name: string }>('SELECT display_name FROM profiles WHERE user_id = $1', [
      userId,
    ]);
    const fromName = profileRes.rows[0]?.display_name || req.auth!.username;

    if (body.draftId) {
      const check = await db.query<{ id: number }>(
        `SELECT id FROM emails WHERE id = $1 AND owner_user_id = $2 AND is_draft = $3`,
        [body.draftId, userId, true]
      );
      if (check.rows.length > 0) {
        await db.query(
          `UPDATE emails
           SET to_json = $1, cc_json = $2, bcc_json = $3, subject = $4, body_html = $5, body_text = $6, snippet = $7, updated_at = $8
           WHERE id = $9`,
          [
            JSON.stringify(body.to || []),
            JSON.stringify(body.cc || []),
            JSON.stringify(body.bcc || []),
            body.subject || '(No Subject)',
            sanitizedHtml,
            cleanText,
            snippet,
            nowIso,
            body.draftId,
          ]
        );
        res.json({ draftId: body.draftId });
        return;
      }
    }

    const messageId = generateMessageId();
    const threadId = body.threadId || crypto.randomUUID();
    const ins = await db.query<{ id: number }>(
      `INSERT INTO emails (
        owner_user_id, thread_id, message_id, in_reply_to, folder_slug, category, direction,
        from_name, from_address, to_json, cc_json, bcc_json, subject, body_html, body_text, snippet,
        is_read, is_draft, delivery_status
      ) VALUES (
        $1, $2, $3, $4, 'drafts', 'primary', 'draft',
        $5, $6, $7, $8, $9, $10, $11, $12, $13,
        $14, $15, 'draft'
      ) RETURNING id`,
      [
        userId,
        threadId,
        messageId,
        body.inReplyTo || null,
        fromName,
        req.auth!.email,
        JSON.stringify(body.to || []),
        JSON.stringify(body.cc || []),
        JSON.stringify(body.bcc || []),
        body.subject || '(No Subject)',
        sanitizedHtml,
        cleanText,
        snippet,
        true,
        true,
      ]
    );
    res.status(201).json({ draftId: Number(ins.rows[0].id) });
  } catch (err) {
    console.error('Save draft error:', err);
    res.status(500).json({ error: 'Failed to save draft.' });
  }
});

router.post('/send', async (req: AuthenticatedRequest, res) => {
  const body = (req.body || {}) as {
    draftId?: number;
    to?: EmailRecipientInput[];
    cc?: EmailRecipientInput[];
    bcc?: EmailRecipientInput[];
    subject?: string;
    bodyHtml?: string;
    bodyText?: string;
    inReplyTo?: string | null;
    referencesHeader?: string | null;
    threadId?: string | null;
    attachments?: AttachmentInput[];
    scheduledAt?: string | null;
    skipUndo?: boolean;
  };

  const toList = (body.to || []).filter((r) => r.address?.trim());
  const ccList = (body.cc || []).filter((r) => r.address?.trim());
  const bccList = (body.bcc || []).filter((r) => r.address?.trim());
  const allRecipients = [...toList, ...ccList, ...bccList];

  if (allRecipients.length === 0) {
    res.status(400).json({ error: 'At least one recipient email address is required.' });
    return;
  }

  for (const r of allRecipients) {
    if (!isValidEmailAddress(r.address)) {
      res.status(400).json({ error: `Invalid recipient email address: ${r.address}` });
      return;
    }
  }

  const userId = req.auth!.userId;
  const attachments = body.attachments || [];

  for (const att of attachments) {
    const safety = inspectAttachmentSafety(att);
    if (!safety.safe) {
      res.status(400).json({ error: safety.reason || `Attachment "${att.filename}" blocked by security policy.` });
      return;
    }
  }

  const sanitizedHtml = sanitizeEmailHtml(body.bodyHtml || `<p>${body.bodyText || ''}</p>`);
  const cleanText = body.bodyText || stripHtmlToText(sanitizedHtml);
  const snippet = cleanText.slice(0, 180);
  const attachmentSize = attachments.reduce((sum, a) => sum + Number(a.sizeBytes || 0), 0);
  const totalSize = Buffer.byteLength(sanitizedHtml, 'utf8') + Buffer.byteLength(cleanText, 'utf8') + attachmentSize;

  if (totalSize > MAX_TOTAL_MESSAGE_BYTES) {
    res.status(413).json({ error: 'Total email size (including attachments) exceeds the 25 MB limit.' });
    return;
  }

  try {
    const usage = await getUserStorageUsage(userId);
    if (usage.usedBytes + totalSize > usage.quotaBytes) {
      res.status(413).json({ error: 'Storage quota exceeded. Delete older attachments before sending.' });
      return;
    }

    const profileRes = await db.query<{ display_name: string }>('SELECT display_name FROM profiles WHERE user_id = $1', [
      userId,
    ]);
    const fromName = profileRes.rows[0]?.display_name || req.auth!.username;
    const messageId = generateMessageId();
    const threadId = await resolveThreadIdForRecipient({
      userId,
      inReplyTo: body.inReplyTo,
      referencesHeader: body.referencesHeader,
      explicitThreadId: body.threadId,
    });
    const isScheduled = Boolean(body.scheduledAt && new Date(body.scheduledAt).getTime() > Date.now());
    const undoUntil = !isScheduled && !body.skipUndo ? new Date(Date.now() + 5000).toISOString() : null;

    const sentEmailId = await db.transaction(async (tx) => {
      if (body.draftId) {
        await tx.query('DELETE FROM emails WHERE id = $1 AND owner_user_id = $2 AND is_draft = $3', [
          body.draftId,
          userId,
          true,
        ]);
      }

      const ins = await tx.query<{ id: number }>(
        `INSERT INTO emails (
          owner_user_id, thread_id, message_id, in_reply_to, references_header,
          folder_slug, category, direction, from_name, from_address,
          to_json, cc_json, bcc_json, subject, body_html, body_text, snippet,
          is_read, is_draft, scheduled_at, undo_until, size_bytes, delivery_status
        ) VALUES (
          $1, $2, $3, $4, $5,
          $6, 'primary', 'outbound', $7, $8,
          $9, $10, $11, $12, $13, $14, $15,
          $16, $17, $18, $19, $20, $21
        ) RETURNING id`,
        [
          userId,
          threadId,
          messageId,
          body.inReplyTo || null,
          body.referencesHeader || null,
          isScheduled ? 'scheduled' : 'sent',
          fromName,
          req.auth!.email,
          JSON.stringify(toList),
          JSON.stringify(ccList),
          JSON.stringify(bccList),
          body.subject || '(No Subject)',
          sanitizedHtml,
          cleanText,
          snippet,
          true,
          false,
          isScheduled ? body.scheduledAt : null,
          undoUntil,
          totalSize,
          isScheduled ? 'scheduled' : 'queued',
        ]
      );

      const newId = Number(ins.rows[0].id);

      const rcptStatus = isScheduled ? 'scheduled' : 'queued';
      for (const r of toList) {
        await tx.query(
          'INSERT INTO email_recipients (email_id, recipient_type, address, display_name, delivery_status) VALUES ($1, $2, $3, $4, $5)',
          [newId, 'to', r.address.toLowerCase(), r.name || '', rcptStatus]
        );
      }
      for (const r of ccList) {
        await tx.query(
          'INSERT INTO email_recipients (email_id, recipient_type, address, display_name, delivery_status) VALUES ($1, $2, $3, $4, $5)',
          [newId, 'cc', r.address.toLowerCase(), r.name || '', rcptStatus]
        );
      }
      for (const r of bccList) {
        await tx.query(
          'INSERT INTO email_recipients (email_id, recipient_type, address, display_name, delivery_status) VALUES ($1, $2, $3, $4, $5)',
          [newId, 'bcc', r.address.toLowerCase(), r.name || '', rcptStatus]
        );
      }
      for (const att of attachments) {
        await tx.query(
          `INSERT INTO email_attachments (email_id, user_id, filename, content_type, size_bytes, storage_provider, content_base64)
           VALUES ($1, $2, $3, $4, $5, 'db', $6)`,
          [newId, userId, att.filename, att.contentType, att.sizeBytes, att.contentBase64]
        );
      }

      if (!isScheduled) {
        for (const r of allRecipients) {
          await tx.query(
            `INSERT INTO email_queue (email_id, user_id, recipient_address, payload_json, status)
             VALUES ($1, $2, $3, $4, 'queued')`,
            [newId, userId, r.address.toLowerCase(), JSON.stringify({ toList, ccList, bccList })]
          );
        }
      }

      return newId;
    });

    let queueSummary = { processed: 0, sent: 0, failed: 0 };
    if (!isScheduled) {
      if (body.skipUndo) {
        queueSummary = await processEmailQueue();
      } else {
        setTimeout(() => {
          processEmailQueue().catch((e) => console.error('Deferred queue error:', e));
        }, 5200);
      }
    }

    res.status(201).json({
      id: sentEmailId,
      messageId,
      threadId,
      status: isScheduled ? 'scheduled' : 'queued',
      undoUntil,
      queueSummary,
    });
  } catch (err) {
    console.error('Send email error:', err);
    res.status(500).json({ error: 'Failed to send email.' });
  }
});

router.post('/:id/undo-send', async (req: AuthenticatedRequest, res) => {
  const emailId = Number(req.params.id);
  try {
    const emRes = await db.query<{ id: number; undo_until: string | null }>(
      `SELECT id, undo_until FROM emails WHERE id = $1 AND owner_user_id = $2 AND folder_slug = 'sent'`,
      [emailId, req.auth!.userId]
    );
    const em = emRes.rows[0];
    if (!em || !em.undo_until || new Date(em.undo_until).getTime() <= Date.now()) {
      res.status(409).json({ error: 'Undo window has expired and the message has already been dispatched.' });
      return;
    }

    await db.transaction(async (tx) => {
      await tx.query(`UPDATE email_queue SET status = 'cancelled' WHERE email_id = $1 AND status = 'queued'`, [emailId]);
      await tx.query(
        `UPDATE emails SET folder_slug = 'drafts', is_draft = $1, undo_until = NULL, delivery_status = 'draft' WHERE id = $2`,
        [true, emailId]
      );
    });

    res.json({ ok: true, restoredToDraftId: emailId });
  } catch (err) {
    console.error('Undo send error:', err);
    res.status(500).json({ error: 'Failed to undo send.' });
  }
});

router.get('/:id', async (req: AuthenticatedRequest, res) => {
  const emailId = Number(req.params.id);
  if (!Number.isFinite(emailId)) {
    res.status(400).json({ error: 'Invalid email ID.' });
    return;
  }

  try {
    const emRes = await db.query<Record<string, unknown>>(
      'SELECT * FROM emails WHERE id = $1 AND owner_user_id = $2',
      [emailId, req.auth!.userId]
    );
    const e = emRes.rows[0];
    if (!e) {
      res.status(404).json({ error: 'Email not found.' });
      return;
    }

    if (!toBool(e.is_read) && req.query.markRead !== 'false') {
      await db.query('UPDATE emails SET is_read = $1 WHERE id = $2', [true, emailId]);
      pushToUser(req.auth!.userId, 'email:updated', { emailId, isRead: true });
    }

    const threadRes = await db.query<Record<string, unknown>>(
      `SELECT id, thread_id, message_id, in_reply_to, references_header, folder_slug, category, direction,
              from_name, from_address, to_json, cc_json, bcc_json, subject, body_html, body_text,
              is_read, is_starred, is_important, is_draft, delivery_status,
              spf_result, dkim_result, dmarc_result, auth_results_summary, spoofing_warning, spam_score, delivery_evidence,
              created_at
       FROM emails
       WHERE owner_user_id = $1 AND thread_id = $2 AND folder_slug != 'trash'
       ORDER BY created_at ASC, id ASC`,
      [req.auth!.userId, e.thread_id]
    );

    const threadIds = threadRes.rows.map((m) => Number(m.id));
    const allEmailIds = Array.from(new Set([emailId, ...threadIds]));
    const attsMap: Record<number, Array<{ id: number; filename: string; contentType: string; sizeBytes: number; isInline: boolean }>> = {};
    const rcptStatusMap: Record<
      number,
      Array<{ address: string; recipientType: string; deliveryStatus: string; smtpResponse: string | null; errorMessage: string | null; deliveredAt: string | null }>
    > = {};

    if (allEmailIds.length > 0) {
      const idPlaceholders = allEmailIds.map((_, i) => `$${i + 2}`).join(',');
      const attRes = await db.query<{
        id: number;
        email_id: number;
        filename: string;
        content_type: string;
        size_bytes: number;
        is_inline: unknown;
      }>(
        `SELECT id, email_id, filename, content_type, size_bytes, is_inline
         FROM email_attachments
         WHERE user_id = $1 AND email_id IN (${idPlaceholders})`,
        [req.auth!.userId, ...allEmailIds]
      );
      for (const a of attRes.rows) {
        const eid = Number(a.email_id);
        if (!attsMap[eid]) attsMap[eid] = [];
        attsMap[eid].push({
          id: Number(a.id),
          filename: a.filename,
          contentType: a.content_type,
          sizeBytes: Number(a.size_bytes),
          isInline: toBool(a.is_inline),
        });
      }

      const rcptPlaceholders = allEmailIds.map((_, i) => `$${i + 1}`).join(',');
      const rcptRes = await db.query<{
        email_id: number;
        address: string;
        recipient_type: string;
        delivery_status: string;
        smtp_response: string | null;
        error_message: string | null;
        delivered_at: string | null;
      }>(
        `SELECT email_id, address, recipient_type, delivery_status, smtp_response, error_message, delivered_at
         FROM email_recipients
         WHERE email_id IN (${rcptPlaceholders})`,
        allEmailIds
      );
      for (const r of rcptRes.rows) {
        const eid = Number(r.email_id);
        if (!rcptStatusMap[eid]) rcptStatusMap[eid] = [];
        rcptStatusMap[eid].push({
          address: r.address,
          recipientType: r.recipient_type,
          deliveryStatus: r.delivery_status,
          smtpResponse: r.smtp_response,
          errorMessage: r.error_message,
          deliveredAt: r.delivered_at,
        });
      }
    }

    const formatEmail = (row: Record<string, unknown>) => ({
      id: Number(row.id),
      threadId: row.thread_id as string,
      messageId: row.message_id as string,
      inReplyTo: row.in_reply_to as string | null,
      referencesHeader: row.references_header as string | null,
      folderSlug: row.folder_slug as string,
      category: row.category as string,
      direction: row.direction as string,
      fromName: row.from_name as string,
      fromAddress: row.from_address as string,
      to: JSON.parse((row.to_json as string) || '[]'),
      cc: JSON.parse((row.cc_json as string) || '[]'),
      bcc: JSON.parse((row.bcc_json as string) || '[]'),
      subject: row.subject as string,
      bodyHtml: row.body_html as string,
      bodyText: row.body_text as string,
      isRead: true,
      isStarred: toBool(row.is_starred),
      isImportant: toBool(row.is_important),
      isDraft: toBool(row.is_draft),
      deliveryStatus: row.delivery_status as string,
      spfResult: (row.spf_result as string | null) || null,
      dkimResult: (row.dkim_result as string | null) || null,
      dmarcResult: (row.dmarc_result as string | null) || null,
      authResultsSummary: (row.auth_results_summary as string | null) || null,
      spoofingWarning: toBool(row.spoofing_warning),
      spamScore: Number(row.spam_score || 0),
      deliveryEvidence: (row.delivery_evidence as string | null) || null,
      recipientsStatus: rcptStatusMap[Number(row.id)] || [],
      createdAt: row.created_at as string,
      attachments: attsMap[Number(row.id)] || [],
    });

    res.json({
      email: formatEmail(e),
      thread: threadRes.rows.map(formatEmail),
    });
  } catch (err) {
    console.error('Get email error:', err);
    res.status(500).json({ error: 'Failed to load email.' });
  }
});

router.get('/:id/attachments/:attachmentId', async (req: AuthenticatedRequest, res) => {
  const emailId = Number(req.params.id);
  const attachmentId = Number(req.params.attachmentId);

  try {
    const attRes = await db.query<{
      filename: string;
      content_type: string;
      content_base64: string;
    }>(
      `SELECT filename, content_type, content_base64
       FROM email_attachments
       WHERE id = $1 AND email_id = $2 AND user_id = $3`,
      [attachmentId, emailId, req.auth!.userId]
    );
    const att = attRes.rows[0];
    if (!att) {
      res.status(404).json({ error: 'Attachment not found.' });
      return;
    }

    const buf = Buffer.from(att.content_base64, 'base64');
    res.setHeader('Content-Type', att.content_type || 'application/octet-stream');
    const disposition = req.query.inline === '1' ? 'inline' : 'attachment';
    res.setHeader('Content-Disposition', `${disposition}; filename="${att.filename.replace(/"/g, '')}"`);
    res.send(buf);
  } catch (err) {
    console.error('Download attachment error:', err);
    res.status(500).json({ error: 'Failed to download attachment.' });
  }
});

router.delete('/:id/attachments/:attachmentId', async (req: AuthenticatedRequest, res) => {
  try {
    await db.query(
      'DELETE FROM email_attachments WHERE id = $1 AND email_id = $2 AND user_id = $3',
      [Number(req.params.attachmentId), Number(req.params.id), req.auth!.userId]
    );
    res.json({ ok: true });
  } catch (err) {
    console.error('Delete attachment error:', err);
    res.status(500).json({ error: 'Failed to delete attachment.' });
  }
});

router.patch('/:id', async (req: AuthenticatedRequest, res) => {
  const emailId = Number(req.params.id);
  const { isRead, isStarred, isImportant, folderSlug, snoozedUntil } = (req.body || {}) as {
    isRead?: boolean;
    isStarred?: boolean;
    isImportant?: boolean;
    folderSlug?: string;
    snoozedUntil?: string | null;
  };

  try {
    const existing = await db.query<{ id: number }>('SELECT id FROM emails WHERE id = $1 AND owner_user_id = $2', [
      emailId,
      req.auth!.userId,
    ]);
    if (existing.rows.length === 0) {
      res.status(404).json({ error: 'Email not found.' });
      return;
    }

    const updates: string[] = [];
    const params: unknown[] = [];

    if (isRead !== undefined) {
      params.push(isRead);
      updates.push(`is_read = $${params.length}`);
    }
    if (isStarred !== undefined) {
      params.push(isStarred);
      updates.push(`is_starred = $${params.length}`);
    }
    if (isImportant !== undefined) {
      params.push(isImportant);
      updates.push(`is_important = $${params.length}`);
    }
    if (folderSlug !== undefined) {
      params.push(folderSlug);
      updates.push(`folder_slug = $${params.length}`);
    }
    if (snoozedUntil !== undefined) {
      params.push(snoozedUntil);
      updates.push(`snoozed_until = $${params.length}`);
      if (snoozedUntil) {
        params.push('snoozed');
        updates.push(`folder_slug = $${params.length}`);
      }
    }

    if (updates.length > 0) {
      params.push(new Date().toISOString());
      updates.push(`updated_at = $${params.length}`);
      params.push(emailId, req.auth!.userId);
      await db.query(
        `UPDATE emails SET ${updates.join(', ')} WHERE id = $${params.length - 1} AND owner_user_id = $${params.length}`,
        params
      );
    }

    res.json({ ok: true });
  } catch (err) {
    console.error('Update email error:', err);
    res.status(500).json({ error: 'Failed to update email.' });
  }
});

router.delete('/:id', async (req: AuthenticatedRequest, res) => {
  const emailId = Number(req.params.id);
  const permanent = req.query.permanent === '1' || req.query.permanent === 'true';

  try {
    const existing = await db.query<{ id: number; folder_slug: string }>(
      'SELECT id, folder_slug FROM emails WHERE id = $1 AND owner_user_id = $2',
      [emailId, req.auth!.userId]
    );
    if (existing.rows.length === 0) {
      res.status(404).json({ error: 'Email not found.' });
      return;
    }

    if (permanent || existing.rows[0].folder_slug === 'trash' || existing.rows[0].folder_slug === 'drafts') {
      await db.query('DELETE FROM emails WHERE id = $1 AND owner_user_id = $2', [emailId, req.auth!.userId]);
      res.json({ ok: true, deletedPermanently: true });
    } else {
      await db.query(`UPDATE emails SET folder_slug = 'trash', updated_at = $1 WHERE id = $2 AND owner_user_id = $3`, [
        new Date().toISOString(),
        emailId,
        req.auth!.userId,
      ]);
      res.json({ ok: true, movedToTrash: true });
    }
  } catch (err) {
    console.error('Delete email error:', err);
    res.status(500).json({ error: 'Failed to delete email.' });
  }
});

router.post('/:id/report-spam', async (req: AuthenticatedRequest, res) => {
  const emailId = Number(req.params.id);
  const { reason } = (req.body || {}) as { reason?: string };

  try {
    const em = await db.query<{ id: number; from_address: string }>(
      'SELECT id, from_address FROM emails WHERE id = $1 AND owner_user_id = $2',
      [emailId, req.auth!.userId]
    );
    if (em.rows.length === 0) {
      res.status(404).json({ error: 'Email not found.' });
      return;
    }

    await db.transaction(async (tx) => {
      await tx.query(`UPDATE emails SET folder_slug = 'spam', updated_at = $1 WHERE id = $2`, [
        new Date().toISOString(),
        emailId,
      ]);
      await tx.query(
        `INSERT INTO spam_reports (reporter_user_id, email_id, sender_address, reason, status)
         VALUES ($1, $2, $3, $4, 'open')`,
        [req.auth!.userId, emailId, em.rows[0].from_address, reason || 'Reported as spam by user']
      );
    });

    res.json({ ok: true });
  } catch (err) {
    console.error('Report spam error:', err);
    res.status(500).json({ error: 'Failed to report spam.' });
  }
});

export default router;
