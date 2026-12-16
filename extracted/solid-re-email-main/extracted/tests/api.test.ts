import { SMTPServer } from 'smtp-server';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// Use isolated in-memory SQLite for fast deterministic integration tests
process.env.NODE_ENV = 'test';
process.env.SQLITE_DB_PATH = ':memory:';
process.env.ADMIN_BOOTSTRAP_SECRET = 'test-bootstrap-secret';
process.env.INBOUND_WEBHOOK_SECRET = 'test-inbound-secret';

import { createApp } from '../server.ts';
import { db } from '../server/db.ts';

describe('Soidr Mail Full-Stack API Integration Tests', () => {
  const app = createApp();
  let aliceToken = '';
  let bobToken = '';
  let aliceEmailId = 0;

  beforeAll(async () => {
    await db.init();
  });

  afterAll(async () => {
    await db.close();
  });

  it('GET /api/health returns actual backend and database status', async () => {
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.domain).toBe('idr.ir');
    expect(res.body.database.ok).toBe(true);
  });

  it('returns JSON 404 for unmatched /api/* routes (never HTML)', async () => {
    const res = await request(app).get('/api/does-not-exist');
    expect(res.status).toBe(404);
    expect(res.headers['content-type']).toMatch(/application\/json/);
    expect(res.body.error).toContain('API route not found');
  });

  it('validates registration inputs and prevents invalid or duplicate @idr.ir accounts', async () => {
    // Missing fields
    const missing = await request(app).post('/api/auth/register').send({ username: 'alice' });
    expect(missing.status).toBe(400);

    // Invalid username
    const invalidUser = await request(app).post('/api/auth/register').send({
      username: 'ab',
      displayName: 'Short',
      password: 'Password123',
    });
    expect(invalidUser.status).toBe(400);

    // Weak password
    const weakPw = await request(app).post('/api/auth/register').send({
      username: 'alice',
      displayName: 'Alice',
      password: 'password',
    });
    expect(weakPw.status).toBe(400);

    // Valid registration for Alice
    const regAlice = await request(app).post('/api/auth/register').send({
      username: 'alice',
      displayName: 'Alice Rahman',
      password: 'Password123!',
      recoveryEmail: 'alice.recovery@example.com',
    });
    expect(regAlice.status).toBe(201);
    expect(regAlice.body.user.email).toBe('alice@idr.ir');
    expect(regAlice.body.user.role).toBe('user'); // Never auto-admin
    expect(regAlice.body.sessionToken).toBeTruthy();
    aliceToken = regAlice.body.sessionToken;

    // Duplicate registration rejected
    const dup = await request(app).post('/api/auth/register').send({
      username: 'alice',
      displayName: 'Alice Clone',
      password: 'Password123!',
    });
    expect(dup.status).toBe(409);

    // Check username availability endpoint
    const checkTaken = await request(app).get('/api/auth/check-username?username=alice');
    expect(checkTaken.status).toBe(200);
    expect(checkTaken.body.available).toBe(false);

    const checkFree = await request(app).get('/api/auth/check-username?username=bob');
    expect(checkFree.status).toBe(200);
    expect(checkFree.body.available).toBe(true);
    expect(checkFree.body.email).toBe('bob@idr.ir');
  });

  it('supports login by username or @idr.ir email, rejects invalid credentials, and supports logout', async () => {
    // Register Bob
    const regBob = await request(app).post('/api/auth/register').send({
      username: 'bob',
      displayName: 'Bob Azad',
      password: 'BobPassword99!',
    });
    expect(regBob.status).toBe(201);
    bobToken = regBob.body.sessionToken;

    // Wrong password
    const badPw = await request(app).post('/api/auth/login').send({
      identifier: 'bob@idr.ir',
      password: 'WrongPassword1',
    });
    expect(badPw.status).toBe(401);

    // Unknown user
    const unknown = await request(app).post('/api/auth/login').send({
      identifier: 'nobody@idr.ir',
      password: 'Password123!',
    });
    expect(unknown.status).toBe(401);

    // Login using full @idr.ir email
    const loginBob = await request(app).post('/api/auth/login').send({
      identifier: 'bob@idr.ir',
      password: 'BobPassword99!',
    });
    expect(loginBob.status).toBe(200);
    expect(loginBob.body.user.email).toBe('bob@idr.ir');
    const tempToken = loginBob.body.sessionToken;

    // Logout revokes token
    const logoutRes = await request(app)
      .post('/api/auth/logout')
      .set('Authorization', `Bearer ${tempToken}`);
    expect(logoutRes.status).toBe(200);

    const afterLogout = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${tempToken}`);
    expect(afterLogout.status).toBe(401);
  });

  it('delivers internal @idr.ir emails, supports drafts, attachments, search, spam, archive, and delete', async () => {
    // Save a draft
    const draftRes = await request(app)
      .post('/api/emails/draft')
      .set('Authorization', `Bearer ${aliceToken}`)
      .send({
        to: [{ address: 'bob@idr.ir' }],
        subject: 'Draft Project Notes',
        bodyHtml: '<p>Draft content</p>',
      });
    expect(draftRes.status).toBe(201);
    const draftId = draftRes.body.draftId;

    // Send email with attachment from Alice to Bob
    const attachmentBase64 = Buffer.from('Hello Soidr Attachment').toString('base64');
    const sendRes = await request(app)
      .post('/api/emails/send')
      .set('Authorization', `Bearer ${aliceToken}`)
      .send({
        draftId,
        to: [{ address: 'bob@idr.ir' }],
        subject: 'Q4 Soidr Launch Plan',
        bodyHtml: '<p>Hi Bob, please review the launch plan.</p><script>alert(1)</script>',
        skipUndo: true,
        attachments: [
          {
            filename: 'plan.txt',
            contentType: 'text/plain',
            sizeBytes: 22,
            contentBase64: attachmentBase64,
          },
        ],
      });
    expect(sendRes.status).toBe(201);
    expect(sendRes.body.queueSummary.sent).toBe(1);

    // Bob checks Inbox and sees sanitized email + attachment
    const bobInbox = await request(app)
      .get('/api/emails?folder=inbox')
      .set('Authorization', `Bearer ${bobToken}`);
    expect(bobInbox.status).toBe(200);
    expect(bobInbox.body.emails.length).toBe(1);
    const bobMsg = bobInbox.body.emails[0];
    expect(bobMsg.subject).toBe('Q4 Soidr Launch Plan');
    expect(bobMsg.fromAddress).toBe('alice@idr.ir');
    expect(bobMsg.attachmentCount).toBe(1);

    // Bob reads email (script tag must be sanitized!)
    const bobRead = await request(app)
      .get(`/api/emails/${bobMsg.id}`)
      .set('Authorization', `Bearer ${bobToken}`);
    expect(bobRead.status).toBe(200);
    expect(bobRead.body.email.bodyHtml).not.toContain('<script>');
    expect(bobRead.body.email.attachments.length).toBe(1);

    // Search email by subject
    const searchRes = await request(app)
      .get('/api/emails?q=Launch')
      .set('Authorization', `Bearer ${bobToken}`);
    expect(searchRes.status).toBe(200);
    expect(searchRes.body.emails.length).toBe(1);

    // Archive and move to Trash
    await request(app)
      .patch(`/api/emails/${bobMsg.id}`)
      .set('Authorization', `Bearer ${bobToken}`)
      .send({ folderSlug: 'archive', isStarred: true });

    const archiveList = await request(app)
      .get('/api/emails?folder=archive')
      .set('Authorization', `Bearer ${bobToken}`);
    expect(archiveList.body.emails.length).toBe(1);

    // Inbound webhook delivers external Gmail message to Alice
    const inboundRes = await request(app)
      .post('/api/mail/inbound')
      .set('X-Inbound-Secret', 'test-inbound-secret')
      .send({
        from: 'partner@gmail.com',
        fromName: 'External Partner',
        to: ['alice@idr.ir'],
        subject: 'External Inquiry from Gmail',
        text: 'Hello Alice on idr.ir!',
      });
    expect(inboundRes.status).toBe(200);

    const aliceInbox = await request(app)
      .get('/api/emails?folder=inbox')
      .set('Authorization', `Bearer ${aliceToken}`);
    expect(aliceInbox.body.emails.length).toBe(1);
    aliceEmailId = aliceInbox.body.emails[0].id;
    expect(aliceInbox.body.emails[0].fromAddress).toBe('partner@gmail.com');
  });

  it('supports undo-send within undo window', async () => {
    const sendRes = await request(app)
      .post('/api/emails/send')
      .set('Authorization', `Bearer ${aliceToken}`)
      .send({
        to: [{ address: 'bob@idr.ir' }],
        subject: 'Accidental Send',
        bodyText: 'Wait!',
        skipUndo: false,
      });
    expect(sendRes.status).toBe(201);
    const id = sendRes.body.id;

    const undoRes = await request(app)
      .post(`/api/emails/${id}/undo-send`)
      .set('Authorization', `Bearer ${aliceToken}`);
    expect(undoRes.status).toBe(200);
    expect(undoRes.body.restoredToDraftId).toBe(id);
  });

  it('manages contacts, CSV/vCard export, and enforces admin RBAC', async () => {
    const createContact = await request(app)
      .post('/api/contacts')
      .set('Authorization', `Bearer ${aliceToken}`)
      .send({ name: 'Bob Azad', email: 'bob@idr.ir', company: 'Soidr' });
    expect(createContact.status).toBe(201);

    const csvExport = await request(app)
      .get('/api/contacts/export/csv')
      .set('Authorization', `Bearer ${aliceToken}`);
    expect(csvExport.status).toBe(200);
    expect(csvExport.text).toContain('bob@idr.ir');

    // Non-admin blocked from admin routes
    const denied = await request(app)
      .get('/api/admin/overview')
      .set('Authorization', `Bearer ${aliceToken}`);
    expect(denied.status).toBe(403);

    // Bootstrap admin with valid secret
    const boot = await request(app)
      .post('/api/admin/bootstrap')
      .set('Authorization', `Bearer ${aliceToken}`)
      .send({ secret: 'test-bootstrap-secret' });
    expect(boot.status).toBe(200);

    // Now Alice can access admin overview & report spam
    const overview = await request(app)
      .get('/api/admin/overview')
      .set('Authorization', `Bearer ${aliceToken}`);
    expect(overview.status).toBe(200);
    expect(overview.body.users.total).toBe(2);

    // Spam report check
    const spamRes = await request(app)
      .post(`/api/emails/${aliceEmailId}/report-spam`)
      .set('Authorization', `Bearer ${aliceToken}`)
      .send({ reason: 'Unsolicited' });
    expect(spamRes.status).toBe(200);

    const adminSpam = await request(app)
      .get('/api/admin/spam-reports')
      .set('Authorization', `Bearer ${aliceToken}`);
    expect(adminSpam.status).toBe(200);
    expect(adminSpam.body.reports.length).toBe(1);
  });

  it('blocks malicious executable attachments, rejects spoofed @idr.ir inbound mail, and fails honestly when SMTP is unconfigured', async () => {
    // 1. Malicious .exe outbound attachment blocked
    const maliciousSend = await request(app)
      .post('/api/emails/send')
      .set('Authorization', `Bearer ${aliceToken}`)
      .send({
        to: [{ address: 'bob@idr.ir' }],
        subject: 'Invoice',
        bodyText: 'See attached',
        attachments: [
          {
            filename: 'invoice.pdf.exe',
            contentType: 'application/octet-stream',
            sizeBytes: 4,
            contentBase64: Buffer.from('MZ\x90\x00').toString('base64'),
          },
        ],
      });
    expect(maliciousSend.status).toBe(400);

    // 2. External send without SMTP configured fails honestly (never faked as delivered!)
    const unconfiguredSend = await request(app)
      .post('/api/emails/send')
      .set('Authorization', `Bearer ${aliceToken}`)
      .send({
        to: [{ address: 'abdulrahman@gmail.com' }],
        subject: 'No SMTP Test',
        bodyText: 'Should fail cleanly without SMTP config',
        skipUndo: true,
      });
    expect(unconfiguredSend.status).toBe(201);
    const failedRead = await request(app)
      .get(`/api/emails/${unconfiguredSend.body.id}`)
      .set('Authorization', `Bearer ${aliceToken}`);
    expect(failedRead.body.email.deliveryStatus).toBe('failed');

    // 3. Unauthenticated spoof claiming From: alice@idr.ir routes to spam with spoofingWarning
    const spoofRes = await request(app)
      .post('/api/mail/inbound')
      .set('X-Inbound-Secret', 'test-inbound-secret')
      .send({
        from: 'alice@idr.ir',
        fromName: 'Alice Spoof',
        to: ['bob@idr.ir'],
        subject: 'Urgent Password Reset',
        text: 'Send me money now',
      });
    expect(spoofRes.status).toBe(200);
    expect(spoofRes.body.results[0].spamDetected).toBe(true);
  });

  it('executes real two-way SMTP + MIME communication: To/CC/BCC delivery, DSN verification, and external reply threading', async () => {
    const receivedOverSmtp: Array<{ envelopeTo: string[]; raw: string }> = [];

    const smtpServer = new SMTPServer({
      authOptional: false,
      disabledCommands: ['STARTTLS'],
      onAuth(auth, _session, callback) {
        if (auth.username === 'smtp-user' && auth.password === 'smtp-pass') {
          callback(null, { user: 'smtp-user' });
        } else {
          callback(new Error('Invalid SMTP credentials'));
        }
      },
      onData(stream, session, callback) {
        const chunks: Buffer[] = [];
        stream.on('data', (c: Buffer) => chunks.push(c));
        stream.on('end', () => {
          receivedOverSmtp.push({
            envelopeTo: session.envelope.rcptTo.map((r) => r.address),
            raw: Buffer.concat(chunks).toString('utf8'),
          });
          callback();
        });
      },
    });

    await new Promise<void>((resolve) => smtpServer.listen(0, '127.0.0.1', resolve));
    const addr = smtpServer.server.address() as { port: number };

    process.env.SMTP_HOST = '127.0.0.1';
    process.env.SMTP_PORT = String(addr.port);
    process.env.SMTP_SECURE = 'false';
    process.env.SMTP_USER = 'smtp-user';
    process.env.SMTP_PASS = 'smtp-pass';

    try {
      // Scenario 2: Alice (alice@idr.ir) sends to abdulrahman@gmail.com with CC & BCC + attachment
      const sendExternal = await request(app)
        .post('/api/emails/send')
        .set('Authorization', `Bearer ${aliceToken}`)
        .send({
          to: [{ address: 'abdulrahman@gmail.com', name: 'Abdulrahman' }],
          cc: [{ address: 'team@outlook.com' }],
          bcc: [{ address: 'secret-audit@yahoo.com' }],
          subject: 'Two-Way SMTP Test Subject',
          bodyHtml: '<p>Hello from <strong>Alice Rahman</strong> on Soidr Mail!</p>',
          bodyText: 'Hello from Alice Rahman on Soidr Mail!',
          skipUndo: true,
          attachments: [
            {
              filename: 'summary.txt',
              contentType: 'text/plain',
              sizeBytes: 17,
              contentBase64: Buffer.from('Real SMTP payload').toString('base64'),
            },
          ],
        });

      expect(sendExternal.status).toBe(201);
      expect(sendExternal.body.queueSummary.sent).toBe(3);

      // SMTP server actually received 3 separate envelopes (To, CC, BCC)
      expect(receivedOverSmtp.length).toBe(3);
      const envelopes = receivedOverSmtp.flatMap((m) => m.envelopeTo);
      expect(envelopes).toContain('abdulrahman@gmail.com');
      expect(envelopes).toContain('team@outlook.com');
      expect(envelopes).toContain('secret-audit@yahoo.com');
      // Verify RFC 5322 From header formatting & BCC confidentiality
      expect(receivedOverSmtp[0].raw).toContain('Alice Rahman <alice@idr.ir>');
      expect(receivedOverSmtp[0].raw).toContain('abdulrahman@gmail.com');
      expect(receivedOverSmtp[0].raw).toContain('team@outlook.com');
      expect(receivedOverSmtp[0].raw).not.toContain('Bcc: secret-audit@yahoo.com');

      // Honest status: sent_to_server (NOT delivered yet until DSN verification)
      const beforeDsn = await request(app)
        .get(`/api/emails/${sendExternal.body.id}`)
        .set('Authorization', `Bearer ${aliceToken}`);
      expect(beforeDsn.body.email.deliveryStatus).toBe('sent_to_server');

      // DSN delivery confirmation upgrades status to 'delivered'
      for (const rcpt of ['abdulrahman@gmail.com', 'team@outlook.com', 'secret-audit@yahoo.com']) {
        const dsnRes = await request(app)
          .post('/api/mail/dsn')
          .set('X-Inbound-Secret', 'test-inbound-secret')
          .send({
            messageId: sendExternal.body.messageId,
            recipientAddress: rcpt,
            status: 'delivered',
            diagnostic: '250 2.0.0 OK MX delivered',
          });
        expect(dsnRes.status).toBe(200);
        expect(dsnRes.body.updated).toBe(true);
      }

      const afterDsn = await request(app)
        .get(`/api/emails/${sendExternal.body.id}`)
        .set('Authorization', `Bearer ${aliceToken}`);
      expect(afterDsn.body.email.deliveryStatus).toBe('delivered');

      // Scenario 3: Gmail user replies via raw RFC 822 MIME with In-Reply-To & References
      const rawReplyMime = [
        'From: Abdulrahman <abdulrahman@gmail.com>',
        'To: Alice Rahman <alice@idr.ir>',
        'Subject: Re: Two-Way SMTP Test Subject',
        `Message-ID: <gmail-reply-12345@mail.gmail.com>`,
        `In-Reply-To: ${sendExternal.body.messageId}`,
        `References: ${sendExternal.body.messageId}`,
        'MIME-Version: 1.0',
        'Content-Type: text/plain; charset=utf-8',
        '',
        'Hi Alice, got your message in Gmail! Replying back to idr.ir.',
      ].join('\r\n');

      const rawInboundRes = await request(app)
        .post('/api/mail/inbound/raw')
        .set('X-Inbound-Secret', 'test-inbound-secret')
        .set('Content-Type', 'message/rfc822')
        .send(rawReplyMime);

      expect(rawInboundRes.status).toBe(200);
      expect(rawInboundRes.body.deliveredCount).toBe(1);

      // Verify reply is in Alice's Inbox AND grouped in the EXACT same threadId!
      const aliceRead = await request(app)
        .get(`/api/emails/${rawInboundRes.body.recipients[0].emailId}`)
        .set('Authorization', `Bearer ${aliceToken}`);
      expect(aliceRead.status).toBe(200);
      expect(aliceRead.body.email.fromAddress).toBe('abdulrahman@gmail.com');
      expect(aliceRead.body.email.threadId).toBe(sendExternal.body.threadId);
      expect(aliceRead.body.thread.length).toBe(2);
    } finally {
      delete process.env.SMTP_HOST;
      delete process.env.SMTP_PORT;
      delete process.env.SMTP_SECURE;
      delete process.env.SMTP_USER;
      delete process.env.SMTP_PASS;
      await new Promise<void>((resolve) => smtpServer.close(() => resolve()));
    }
  });
});
