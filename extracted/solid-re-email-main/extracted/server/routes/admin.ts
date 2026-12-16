import crypto from 'node:crypto';
import { Router } from 'express';
import { db, toBool } from '../db.ts';
import {
  checkDomainDns,
  generateMessageId,
  isImapConfigured,
  isSmtpConfigured,
  processEmailQueue,
  verifyImapConnection,
  verifySmtpConnection,
} from '../mailEngine.ts';
import { generateDkimKeyPair } from '../mailSecurity.ts';
import { type AuthenticatedRequest, requireAdmin, requireAuth } from '../middleware/auth.ts';
import { getConnectedClientCount } from '../realtime.ts';
import { isValidEmailAddress, MAIL_DOMAIN } from '../security.ts';

const router = Router();
router.use(requireAuth);

// Secure one-time administrator bootstrap (never granted on public registration)
router.get('/bootstrap-status', async (_req: AuthenticatedRequest, res) => {
  try {
    const adminRes = await db.query<{ cnt: number }>(`SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin'`);
    const hasAdmin = Number(adminRes.rows[0]?.cnt || 0) > 0;
    const envSecretConfigured = Boolean(process.env.ADMIN_BOOTSTRAP_SECRET?.trim());
    res.json({ hasAdmin, envSecretConfigured });
  } catch (err) {
    console.error('Bootstrap status error:', err);
    res.status(500).json({ error: 'Failed to check admin bootstrap status.' });
  }
});

router.post('/bootstrap', async (req: AuthenticatedRequest, res) => {
  const { secret } = (req.body || {}) as { secret?: string };
  const configuredSecret = process.env.ADMIN_BOOTSTRAP_SECRET?.trim();

  try {
    const adminRes = await db.query<{ cnt: number }>(`SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin'`);
    const hasAdmin = Number(adminRes.rows[0]?.cnt || 0) > 0;

    if (configuredSecret) {
      const provided = Buffer.from(String(secret || ''), 'utf8');
      const expected = Buffer.from(configuredSecret, 'utf8');
      if (provided.length !== expected.length || !crypto.timingSafeEqual(provided, expected)) {
        res.status(403).json({ error: 'Invalid administrator bootstrap secret.' });
        return;
      }
    } else if (hasAdmin) {
      res.status(403).json({
        error: 'An administrator already exists and ADMIN_BOOTSTRAP_SECRET is not set.',
      });
      return;
    }

    await db.query(`UPDATE users SET role = 'admin', updated_at = $1 WHERE id = $2`, [
      new Date().toISOString(),
      req.auth!.userId,
    ]);
    res.json({ ok: true, role: 'admin' });
  } catch (err) {
    console.error('Admin bootstrap error:', err);
    res.status(500).json({ error: 'Failed to promote administrator.' });
  }
});

router.use(requireAdmin);

router.get('/overview', async (_req: AuthenticatedRequest, res) => {
  try {
    const userStats = await db.query<{
      total: number;
      active: number;
      suspended: number;
      verified: number;
    }>(
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) AS active,
              SUM(CASE WHEN status = 'suspended' THEN 1 ELSE 0 END) AS suspended,
              SUM(CASE WHEN email_verified = $1 THEN 1 ELSE 0 END) AS verified
       FROM users`,
      [true]
    );

    const mailStats = await db.query<{
      total_emails: number;
      sent_emails: number;
      draft_emails: number;
      spam_emails: number;
    }>(
      `SELECT COUNT(*) AS total_emails,
              SUM(CASE WHEN direction = 'outbound' AND is_draft = $1 THEN 1 ELSE 0 END) AS sent_emails,
              SUM(CASE WHEN is_draft = $2 THEN 1 ELSE 0 END) AS draft_emails,
              SUM(CASE WHEN folder_slug = 'spam' THEN 1 ELSE 0 END) AS spam_emails
       FROM emails`,
      [false, true]
    );

    const storageStats = await db.query<{
      total_attachment_bytes: number;
      total_email_bytes: number;
      total_quota_bytes: number;
    }>(
      `SELECT (SELECT COALESCE(SUM(size_bytes), 0) FROM email_attachments) AS total_attachment_bytes,
              (SELECT COALESCE(SUM(size_bytes), 0) FROM emails) AS total_email_bytes,
              (SELECT COALESCE(SUM(storage_quota_bytes), 0) FROM users) AS total_quota_bytes`
    );

    const openSpamRes = await db.query<{ cnt: number }>(
      `SELECT COUNT(*) AS cnt FROM spam_reports WHERE status = 'open'`
    );
    const queueRes = await db.query<{ queued: number; failed: number }>(
      `SELECT SUM(CASE WHEN status = 'queued' THEN 1 ELSE 0 END) AS queued,
              SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed
       FROM email_queue`
    );

    const dbHealth = await db.checkHealth();

    res.json({
      users: {
        total: Number(userStats.rows[0]?.total || 0),
        active: Number(userStats.rows[0]?.active || 0),
        suspended: Number(userStats.rows[0]?.suspended || 0),
        verified: Number(userStats.rows[0]?.verified || 0),
      },
      mail: {
        totalEmails: Number(mailStats.rows[0]?.total_emails || 0),
        sentEmails: Number(mailStats.rows[0]?.sent_emails || 0),
        draftEmails: Number(mailStats.rows[0]?.draft_emails || 0),
        spamEmails: Number(mailStats.rows[0]?.spam_emails || 0),
        queuedCount: Number(queueRes.rows[0]?.queued || 0),
        failedCount: Number(queueRes.rows[0]?.failed || 0),
        openSpamReports: Number(openSpamRes.rows[0]?.cnt || 0),
      },
      storage: {
        totalAttachmentBytes: Number(storageStats.rows[0]?.total_attachment_bytes || 0),
        totalEmailBytes: Number(storageStats.rows[0]?.total_email_bytes || 0),
        totalQuotaBytes: Number(storageStats.rows[0]?.total_quota_bytes || 0),
      },
      systemHealth: {
        databaseOk: dbHealth.ok,
        databaseDialect: dbHealth.dialect,
        smtpConfigured: isSmtpConfigured(),
        imapConfigured: isImapConfigured(),
        wsClients: getConnectedClientCount(),
        uptimeSeconds: Math.floor(process.uptime()),
        mailDomain: MAIL_DOMAIN,
      },
    });
  } catch (err) {
    console.error('Admin overview error:', err);
    res.status(500).json({ error: 'Failed to load admin overview.' });
  }
});

router.get('/users', async (req: AuthenticatedRequest, res) => {
  const q = String(req.query.q || '').trim().toLowerCase();
  try {
    const params: unknown[] = [];
    let where = '1=1';
    if (q) {
      params.push(`%${q}%`);
      where = `(LOWER(u.username) LIKE $1 OR LOWER(u.email) LIKE $1 OR LOWER(p.display_name) LIKE $1)`;
    }

    const rows = await db.query<{
      id: number;
      username: string;
      email: string;
      role: string;
      status: string;
      email_verified: unknown;
      totp_enabled: unknown;
      storage_quota_bytes: number;
      created_at: string;
      display_name: string;
      recovery_email: string | null;
      email_count: number;
      used_bytes: number;
    }>(
      `SELECT u.id, u.username, u.email, u.role, u.status, u.email_verified, u.totp_enabled,
              u.storage_quota_bytes, u.created_at, p.display_name, p.recovery_email,
              (SELECT COUNT(*) FROM emails e WHERE e.owner_user_id = u.id) AS email_count,
              (SELECT COALESCE(SUM(size_bytes), 0) FROM emails e WHERE e.owner_user_id = u.id) AS used_bytes
       FROM users u
       LEFT JOIN profiles p ON p.user_id = u.id
       WHERE ${where}
       ORDER BY u.id DESC
       LIMIT 100`,
      params
    );

    res.json({
      users: rows.rows.map((u) => ({
        id: Number(u.id),
        username: u.username,
        email: u.email,
        role: u.role,
        status: u.status,
        emailVerified: toBool(u.email_verified),
        totpEnabled: toBool(u.totp_enabled),
        storageQuotaBytes: Number(u.storage_quota_bytes),
        usedBytes: Number(u.used_bytes || 0),
        emailCount: Number(u.email_count || 0),
        displayName: u.display_name,
        recoveryEmail: u.recovery_email,
        createdAt: u.created_at,
      })),
    });
  } catch (err) {
    console.error('Admin users list error:', err);
    res.status(500).json({ error: 'Failed to load users.' });
  }
});

router.post('/users/:id/suspend', async (req: AuthenticatedRequest, res) => {
  const targetId = Number(req.params.id);
  if (targetId === req.auth!.userId) {
    res.status(400).json({ error: 'You cannot suspend your own administrator account.' });
    return;
  }
  try {
    await db.transaction(async (tx) => {
      await tx.query(`UPDATE users SET status = 'suspended', updated_at = $1 WHERE id = $2`, [
        new Date().toISOString(),
        targetId,
      ]);
      await tx.query(`DELETE FROM sessions WHERE user_id = $1`, [targetId]);
    });
    res.json({ ok: true, status: 'suspended' });
  } catch (err) {
    console.error('Suspend user error:', err);
    res.status(500).json({ error: 'Failed to suspend account.' });
  }
});

router.post('/users/:id/reactivate', async (req: AuthenticatedRequest, res) => {
  const targetId = Number(req.params.id);
  try {
    await db.query(`UPDATE users SET status = 'active', failed_login_attempts = 0, locked_until = NULL, updated_at = $1 WHERE id = $2`, [
      new Date().toISOString(),
      targetId,
    ]);
    res.json({ ok: true, status: 'active' });
  } catch (err) {
    console.error('Reactivate user error:', err);
    res.status(500).json({ error: 'Failed to reactivate account.' });
  }
});

router.get('/spam-reports', async (_req: AuthenticatedRequest, res) => {
  try {
    const rows = await db.query<{
      id: number;
      reporter_user_id: number;
      reporter_email: string;
      email_id: number | null;
      sender_address: string;
      reason: string;
      status: string;
      created_at: string;
    }>(
      `SELECT sr.id, sr.reporter_user_id, u.email AS reporter_email, sr.email_id,
              sr.sender_address, sr.reason, sr.status, sr.created_at
       FROM spam_reports sr
       LEFT JOIN users u ON u.id = sr.reporter_user_id
       ORDER BY sr.id DESC
       LIMIT 100`
    );
    res.json({ reports: rows.rows });
  } catch (err) {
    console.error('Spam reports error:', err);
    res.status(500).json({ error: 'Failed to load spam reports.' });
  }
});

router.patch('/spam-reports/:id', async (req: AuthenticatedRequest, res) => {
  const { status } = (req.body || {}) as { status?: 'open' | 'resolved' | 'dismissed' };
  if (!status || !['open', 'resolved', 'dismissed'].includes(status)) {
    res.status(400).json({ error: 'Valid spam report status is required.' });
    return;
  }
  try {
    await db.query('UPDATE spam_reports SET status = $1 WHERE id = $2', [status, Number(req.params.id)]);
    res.json({ ok: true });
  } catch (err) {
    console.error('Update spam report error:', err);
    res.status(500).json({ error: 'Failed to update spam report.' });
  }
});

router.get('/delivery-logs', async (_req: AuthenticatedRequest, res) => {
  try {
    const rows = await db.query<Record<string, unknown>>(
      `SELECT id, user_id, email_id, direction, sender_address, recipient_address, message_id,
              status, smtp_response, error_message, attempts, created_at
       FROM delivery_logs
       ORDER BY id DESC
       LIMIT 100`
    );
    res.json({ logs: rows.rows });
  } catch (err) {
    console.error('Admin delivery logs error:', err);
    res.status(500).json({ error: 'Failed to load delivery logs.' });
  }
});

router.post('/queue/retry', async (_req: AuthenticatedRequest, res) => {
  try {
    await db.query(
      `UPDATE email_queue SET status = 'queued', attempts = 0, next_retry_at = $1 WHERE status = 'failed'`,
      [new Date().toISOString()]
    );
    const result = await processEmailQueue();
    res.json({ ok: true, ...result });
  } catch (err) {
    console.error('Retry queue error:', err);
    res.status(500).json({ error: 'Failed to retry failed queue items.' });
  }
});

router.get('/dns-check', async (req: AuthenticatedRequest, res) => {
  const domain = String(req.query.domain || MAIL_DOMAIN).trim().toLowerCase();
  try {
    const report = await checkDomainDns(domain);
    res.json(report);
  } catch (err) {
    console.error('DNS check error:', err);
    res.status(500).json({ error: 'Failed to run live DNS verification.' });
  }
});

router.post('/verify-mail-transport', async (_req: AuthenticatedRequest, res) => {
  try {
    const [smtp, imap, dnsReport] = await Promise.all([
      verifySmtpConnection(),
      verifyImapConnection(),
      checkDomainDns(MAIL_DOMAIN),
    ]);
    res.json({ smtp, imap, dns: dnsReport });
  } catch (err) {
    console.error('Verify mail transport error:', err);
    res.status(500).json({ error: 'Failed to verify SMTP/IMAP connections.' });
  }
});

router.post('/dkim/generate', async (req: AuthenticatedRequest, res) => {
  const selector = String((req.body as { selector?: string })?.selector || process.env.DKIM_SELECTOR || 'soidr')
    .trim()
    .replace(/[^a-z0-9_-]/gi, '');
  if (!selector) {
    res.status(400).json({ error: 'Valid DKIM selector is required.' });
    return;
  }
  const pair = generateDkimKeyPair(selector, MAIL_DOMAIN);
  res.json(pair);
});

router.post('/test-external-send', async (req: AuthenticatedRequest, res) => {
  const { toAddress, subject, text } = (req.body || {}) as {
    toAddress?: string;
    subject?: string;
    text?: string;
  };
  if (!toAddress || !isValidEmailAddress(toAddress)) {
    res.status(400).json({ error: 'A valid target email address is required.' });
    return;
  }

  try {
    const profileRes = await db.query<{ display_name: string }>('SELECT display_name FROM profiles WHERE user_id = $1', [
      req.auth!.userId,
    ]);
    const fromName = profileRes.rows[0]?.display_name || req.auth!.username;
    const messageId = generateMessageId();
    const threadId = crypto.randomUUID();
    const cleanSubject = subject?.trim() || `Soidr Mail External Delivery Test (${new Date().toISOString()})`;
    const cleanText =
      text?.trim() ||
      `Hello,\n\nThis is a real-world SMTP delivery test from ${fromName} <${req.auth!.email}> on Soidr Mail.\nReply to this email to verify two-way conversation threading.`;
    const bodyHtml = `<p>${cleanText.replace(/\n/g, '<br/>')}</p>`;

    const emailId = await db.transaction(async (tx) => {
      const ins = await tx.query<{ id: number }>(
        `INSERT INTO emails (
          owner_user_id, thread_id, message_id, folder_slug, category, direction,
          from_name, from_address, to_json, cc_json, bcc_json, subject, body_html, body_text, snippet,
          is_read, is_draft, size_bytes, delivery_status
        ) VALUES (
          $1, $2, $3, 'sent', 'primary', 'outbound',
          $4, $5, $6, '[]', '[]', $7, $8, $9, $10,
          $11, $12, $13, 'queued'
        ) RETURNING id`,
        [
          req.auth!.userId,
          threadId,
          messageId,
          fromName,
          req.auth!.email,
          JSON.stringify([{ address: toAddress.trim().toLowerCase() }]),
          cleanSubject,
          bodyHtml,
          cleanText,
          cleanText.slice(0, 180),
          true,
          false,
          Buffer.byteLength(cleanText, 'utf8'),
        ]
      );
      const newId = Number(ins.rows[0].id);
      await tx.query(
        `INSERT INTO email_recipients (email_id, recipient_type, address, display_name, delivery_status)
         VALUES ($1, 'to', $2, '', 'queued')`,
        [newId, toAddress.trim().toLowerCase()]
      );
      await tx.query(
        `INSERT INTO email_queue (email_id, user_id, recipient_address, payload_json, status)
         VALUES ($1, $2, $3, $4, 'queued')`,
        [newId, req.auth!.userId, toAddress.trim().toLowerCase(), '{}']
      );
      return newId;
    });

    const queueSummary = await processEmailQueue();
    const updatedRes = await db.query<{ delivery_status: string; delivery_evidence: string | null }>(
      'SELECT delivery_status, delivery_evidence FROM emails WHERE id = $1',
      [emailId]
    );

    res.json({
      emailId,
      messageId,
      threadId,
      deliveryStatus: updatedRes.rows[0]?.delivery_status || 'queued',
      deliveryEvidence: updatedRes.rows[0]?.delivery_evidence || null,
      queueSummary,
    });
  } catch (err) {
    console.error('External test send error:', err);
    res.status(500).json({ error: 'Failed to execute external test email.' });
  }
});

router.get('/backup', async (_req: AuthenticatedRequest, res) => {
  try {
    const users = await db.query(
      'SELECT id, username, email, role, status, email_verified, storage_quota_bytes, created_at FROM users'
    );
    const profiles = await db.query('SELECT id, user_id, display_name, recovery_email, recovery_phone FROM profiles');
    const folders = await db.query('SELECT id, user_id, slug, name, is_system FROM folders');
    const emails = await db.query(
      'SELECT id, owner_user_id, thread_id, message_id, folder_slug, direction, from_address, to_json, subject, delivery_status, created_at FROM emails'
    );
    const contacts = await db.query('SELECT id, user_id, name, email, phone, company, is_blocked FROM contacts');

    const payload = {
      exportedAt: new Date().toISOString(),
      dialect: db.dialect,
      tables: {
        users: users.rows,
        profiles: profiles.rows,
        folders: folders.rows,
        emails: emails.rows,
        contacts: contacts.rows,
      },
    };
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Content-Disposition', `attachment; filename="soidr-mail-backup-${Date.now()}.json"`);
    res.send(JSON.stringify(payload, null, 2));
  } catch (err) {
    console.error('Admin backup error:', err);
    res.status(500).json({ error: 'Failed to generate database backup.' });
  }
});

export default router;
