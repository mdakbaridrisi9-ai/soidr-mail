import { Router } from 'express';
import QRCode from 'qrcode';
import { db, toBool } from '../db.ts';
import { sendVerificationOrResetEmail } from '../mailEngine.ts';
import { type AuthenticatedRequest, requireAuth } from '../middleware/auth.ts';
import {
  clearSessionCookie,
  generateBackupCodes,
  generateOtpCode,
  generateToken,
  generateTotpSecret,
  generateTotpUri,
  hashPassword,
  hashToken,
  isValidEmailAddress,
  MAIL_DOMAIN,
  parseDeviceInfo,
  setSessionCookie,
  validatePasswordStrength,
  validateUsername,
  verifyPassword,
  verifyTotpCode,
} from '../security.ts';

const router = Router();
const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 14; // 14 days

const DEFAULT_FOLDERS: Array<{ slug: string; name: string; sortOrder: number }> = [
  { slug: 'inbox', name: 'Inbox', sortOrder: 1 },
  { slug: 'primary', name: 'Primary', sortOrder: 2 },
  { slug: 'social', name: 'Social', sortOrder: 3 },
  { slug: 'promotions', name: 'Promotions', sortOrder: 4 },
  { slug: 'updates', name: 'Updates', sortOrder: 5 },
  { slug: 'forums', name: 'Forums', sortOrder: 6 },
  { slug: 'starred', name: 'Starred', sortOrder: 7 },
  { slug: 'important', name: 'Important', sortOrder: 8 },
  { slug: 'snoozed', name: 'Snoozed', sortOrder: 9 },
  { slug: 'scheduled', name: 'Scheduled', sortOrder: 10 },
  { slug: 'sent', name: 'Sent', sortOrder: 11 },
  { slug: 'drafts', name: 'Drafts', sortOrder: 12 },
  { slug: 'spam', name: 'Spam', sortOrder: 13 },
  { slug: 'trash', name: 'Trash', sortOrder: 14 },
  { slug: 'archive', name: 'Archive', sortOrder: 15 },
  { slug: 'all', name: 'All Mail', sortOrder: 16 },
];

async function createSessionForUser(params: {
  userId: number;
  ipAddress: string;
  userAgent: string;
}): Promise<{ token: string; sessionId: number; expiresAt: string }> {
  const token = generateToken(32);
  const tokenHash = hashToken(token);
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();
  const deviceInfo = parseDeviceInfo(params.userAgent);

  const devRes = await db.query<{ id: number }>(
    `INSERT INTO devices (user_id, device_name, browser, os, ip_address)
     VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [params.userId, deviceInfo.deviceName, deviceInfo.browser, deviceInfo.os, params.ipAddress]
  );
  const deviceId = Number(devRes.rows[0].id);

  const sessRes = await db.query<{ id: number }>(
    `INSERT INTO sessions (user_id, device_id, token_hash, ip_address, user_agent, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
    [params.userId, deviceId, tokenHash, params.ipAddress, params.userAgent, expiresAt]
  );

  return { token, sessionId: Number(sessRes.rows[0].id), expiresAt };
}

router.get('/check-username', async (req, res) => {
  const raw = String(req.query.username || '');
  const validation = validateUsername(raw);
  if (!validation.valid) {
    res.json({
      available: false,
      valid: false,
      username: validation.normalized,
      email: validation.normalized ? `${validation.normalized}@${MAIL_DOMAIN}` : '',
      reason: validation.error,
    });
    return;
  }

  try {
    const existing = await db.query<{ id: number }>('SELECT id FROM users WHERE username = $1', [
      validation.normalized,
    ]);
    const available = existing.rows.length === 0;
    res.json({
      available,
      valid: true,
      username: validation.normalized,
      email: `${validation.normalized}@${MAIL_DOMAIN}`,
      reason: available ? undefined : 'This username is already taken.',
    });
  } catch (err) {
    console.error('Check username error:', err);
    res.status(500).json({ error: 'Database unavailable while checking username.' });
  }
});

router.post('/register', async (req, res) => {
  const body = (req.body || {}) as {
    username?: string;
    displayName?: string;
    password?: string;
    recoveryEmail?: string;
    recoveryPhone?: string;
  };

  if (!body.username || !body.displayName || !body.password) {
    res.status(400).json({ error: 'Username, display name, and password are required.' });
    return;
  }

  const usernameCheck = validateUsername(body.username);
  if (!usernameCheck.valid) {
    res.status(400).json({ error: usernameCheck.error });
    return;
  }

  const displayName = body.displayName.trim();
  if (displayName.length < 1 || displayName.length > 120) {
    res.status(400).json({ error: 'Display name must be between 1 and 120 characters.' });
    return;
  }

  const passwordCheck = validatePasswordStrength(body.password);
  if (!passwordCheck.valid) {
    res.status(400).json({ error: passwordCheck.error });
    return;
  }

  const recoveryEmail = body.recoveryEmail?.trim() || null;
  if (recoveryEmail && !isValidEmailAddress(recoveryEmail)) {
    res.status(400).json({ error: 'Recovery email format is invalid.' });
    return;
  }
  const recoveryPhone = body.recoveryPhone?.trim() || null;

  const username = usernameCheck.normalized;
  const email = `${username}@${MAIL_DOMAIN}`;
  const passwordHash = hashPassword(body.password);

  try {
    const dup = await db.query<{ id: number }>('SELECT id FROM users WHERE username = $1 OR LOWER(email) = $2', [
      username,
      email.toLowerCase(),
    ]);
    if (dup.rows.length > 0) {
      res.status(409).json({ error: `Username "${username}" (${email}) is already registered.` });
      return;
    }

    const verifyToken = generateToken(24);
    const otpCode = generateOtpCode();
    const verifyExpires = new Date(Date.now() + 1000 * 60 * 60 * 24).toISOString();

    const userId = await db.transaction(async (tx) => {
      const userInsert = await tx.query<{ id: number }>(
        `INSERT INTO users (username, email, password_hash, role, status, email_verified)
         VALUES ($1, $2, $3, 'user', 'active', $4) RETURNING id`,
        [username, email, passwordHash, false]
      );
      const newUserId = Number(userInsert.rows[0].id);

      await tx.query(
        `INSERT INTO profiles (user_id, display_name, recovery_email, recovery_phone)
         VALUES ($1, $2, $3, $4)`,
        [newUserId, displayName, recoveryEmail, recoveryPhone]
      );

      await tx.query(`INSERT INTO user_settings (user_id) VALUES ($1)`, [newUserId]);

      for (const folder of DEFAULT_FOLDERS) {
        await tx.query(
          `INSERT INTO folders (user_id, slug, name, is_system, sort_order)
           VALUES ($1, $2, $3, $4, $5)`,
          [newUserId, folder.slug, folder.name, true, folder.sortOrder]
        );
      }

      await tx.query(
        `INSERT INTO verification_tokens (user_id, token_type, token_hash, otp_code, target, expires_at)
         VALUES ($1, 'email_verify', $2, $3, $4, $5)`,
        [newUserId, hashToken(verifyToken), otpCode, recoveryEmail || email, verifyExpires]
      );

      return newUserId;
    });

    const ipAddress = req.ip || req.socket.remoteAddress || '';
    const userAgent = req.headers['user-agent'] || '';
    const session = await createSessionForUser({ userId, ipAddress, userAgent });

    await db.query(
      `INSERT INTO login_history (user_id, username_attempted, ip_address, user_agent, success, reason)
       VALUES ($1, $2, $3, $4, $5, 'Registration')`,
      [userId, username, ipAddress, userAgent, true]
    );

    let verificationDelivery: { delivered: boolean; error?: string } = { delivered: false };
    if (recoveryEmail) {
      verificationDelivery = await sendVerificationOrResetEmail({
        to: recoveryEmail,
        subject: 'Verify your Soidr Mail account',
        text: `Welcome to Soidr Mail (${email}). Your verification OTP code is: ${otpCode}`,
        html: `<p>Welcome to <strong>Soidr Mail</strong> (${email}).</p><p>Your verification OTP code is: <strong>${otpCode}</strong></p>`,
      });
    }

    setSessionCookie(req, res, session.token, SESSION_TTL_MS);
    res.status(201).json({
      user: {
        id: userId,
        username,
        email,
        displayName,
        role: 'user',
        emailVerified: false,
        totpEnabled: false,
        recoveryEmail,
        recoveryPhone,
      },
      sessionToken: session.token,
      verification: {
        sentTo: recoveryEmail || null,
        deliveredViaSmtp: verificationDelivery.delivered,
      },
    });
  } catch (err) {
    console.error('Registration error:', err);
    res.status(500).json({ error: 'Registration failed due to a server error. Please try again.' });
  }
});

router.post('/login', async (req, res) => {
  const body = (req.body || {}) as { identifier?: string; username?: string; password?: string };
  const rawIdentifier = (body.identifier || body.username || '').trim().toLowerCase();
  const password = body.password || '';

  if (!rawIdentifier || !password) {
    res.status(400).json({ error: 'Username or @idr.ir email and password are required.' });
    return;
  }

  const normalizedUsername = rawIdentifier.includes('@')
    ? rawIdentifier.split('@')[0]
    : rawIdentifier;

  const ipAddress = req.ip || req.socket.remoteAddress || '';
  const userAgent = req.headers['user-agent'] || '';

  try {
    const userRes = await db.query<{
      id: number;
      username: string;
      email: string;
      password_hash: string;
      role: 'user' | 'admin';
      status: string;
      email_verified: unknown;
      totp_enabled: unknown;
      failed_login_attempts: number;
      locked_until: string | null;
    }>(
      `SELECT id, username, email, password_hash, role, status, email_verified, totp_enabled, failed_login_attempts, locked_until
       FROM users
       WHERE username = $1 OR LOWER(email) = $2`,
      [normalizedUsername, rawIdentifier]
    );

    const user = userRes.rows[0];
    if (!user) {
      await db.query(
        `INSERT INTO login_history (user_id, username_attempted, ip_address, user_agent, success, reason)
         VALUES (NULL, $1, $2, $3, $4, 'Unknown account')`,
        [rawIdentifier, ipAddress, userAgent, false]
      );
      res.status(401).json({ error: 'Invalid username/email or password.' });
      return;
    }

    if (user.locked_until && new Date(user.locked_until).getTime() > Date.now()) {
      res.status(429).json({
        error: 'Account temporarily locked due to repeated failed attempts. Try again later.',
      });
      return;
    }

    if (user.status !== 'active') {
      res.status(403).json({ error: 'Account is suspended. Please contact support.' });
      return;
    }

    const ok = verifyPassword(password, user.password_hash);
    if (!ok) {
      const nextFailures = Number(user.failed_login_attempts || 0) + 1;
      const lockedUntil = nextFailures >= 5 ? new Date(Date.now() + 10 * 60_000).toISOString() : null;
      await db.query('UPDATE users SET failed_login_attempts = $1, locked_until = $2 WHERE id = $3', [
        nextFailures,
        lockedUntil,
        user.id,
      ]);
      await db.query(
        `INSERT INTO login_history (user_id, username_attempted, ip_address, user_agent, success, reason)
         VALUES ($1, $2, $3, $4, $5, 'Incorrect password')`,
        [user.id, rawIdentifier, ipAddress, userAgent, false]
      );
      res.status(401).json({ error: 'Invalid username/email or password.' });
      return;
    }

    await db.query('UPDATE users SET failed_login_attempts = 0, locked_until = NULL WHERE id = $1', [user.id]);

    if (toBool(user.totp_enabled)) {
      const tempToken = generateToken(24);
      const expiresAt = new Date(Date.now() + 5 * 60_000).toISOString();
      await db.query(
        `INSERT INTO verification_tokens (user_id, token_type, token_hash, target, expires_at)
         VALUES ($1, '2fa_challenge', $2, $3, $4)`,
        [user.id, hashToken(tempToken), user.email, expiresAt]
      );
      res.json({
        requires2fa: true,
        challengeToken: tempToken,
        email: user.email,
      });
      return;
    }

    const session = await createSessionForUser({ userId: Number(user.id), ipAddress, userAgent });
    await db.query(
      `INSERT INTO login_history (user_id, username_attempted, ip_address, user_agent, success, reason)
       VALUES ($1, $2, $3, $4, $5, 'Password login')`,
      [user.id, rawIdentifier, ipAddress, userAgent, true]
    );

    const profileRes = await db.query<{ display_name: string; avatar_data_url: string | null }>(
      'SELECT display_name, avatar_data_url FROM profiles WHERE user_id = $1',
      [user.id]
    );
    const profile = profileRes.rows[0];

    setSessionCookie(req, res, session.token, SESSION_TTL_MS);
    res.json({
      requires2fa: false,
      sessionToken: session.token,
      user: {
        id: Number(user.id),
        username: user.username,
        email: user.email,
        displayName: profile?.display_name || user.username,
        avatarDataUrl: profile?.avatar_data_url || null,
        role: user.role,
        emailVerified: toBool(user.email_verified),
        totpEnabled: toBool(user.totp_enabled),
      },
    });
  } catch (err) {
    console.error('Login error:', err);
    res.status(500).json({ error: 'Login failed due to a server error.' });
  }
});

router.post('/2fa/verify', async (req, res) => {
  const { challengeToken, code } = (req.body || {}) as { challengeToken?: string; code?: string };
  if (!challengeToken || !code) {
    res.status(400).json({ error: 'Challenge token and 2FA code are required.' });
    return;
  }

  try {
    const tokRes = await db.query<{
      id: number;
      user_id: number;
      expires_at: string;
      used_at: string | null;
    }>(
      `SELECT id, user_id, expires_at, used_at
       FROM verification_tokens
       WHERE token_hash = $1 AND token_type = '2fa_challenge'`,
      [hashToken(challengeToken)]
    );
    const tok = tokRes.rows[0];
    if (!tok || tok.used_at || new Date(tok.expires_at).getTime() <= Date.now()) {
      res.status(401).json({ error: '2FA challenge expired or invalid.' });
      return;
    }

    const userRes = await db.query<{
      id: number;
      username: string;
      email: string;
      role: 'user' | 'admin';
      totp_secret: string | null;
      backup_codes_json: string;
      email_verified: unknown;
    }>('SELECT id, username, email, role, totp_secret, backup_codes_json, email_verified FROM users WHERE id = $1', [
      tok.user_id,
    ]);
    const user = userRes.rows[0];
    if (!user || !user.totp_secret) {
      res.status(400).json({ error: '2FA is not configured for this account.' });
      return;
    }

    let valid = verifyTotpCode(user.totp_secret, code);
    let updatedBackups: string[] | null = null;
    if (!valid) {
      const backups = JSON.parse(user.backup_codes_json || '[]') as string[];
      const candidateHash = hashToken(code.trim().toUpperCase());
      const idx = backups.indexOf(candidateHash);
      if (idx !== -1) {
        valid = true;
        updatedBackups = backups.filter((_, i) => i !== idx);
      }
    }

    if (!valid) {
      res.status(401).json({ error: 'Invalid authenticator or backup recovery code.' });
      return;
    }

    await db.query('UPDATE verification_tokens SET used_at = $1 WHERE id = $2', [
      new Date().toISOString(),
      tok.id,
    ]);
    if (updatedBackups !== null) {
      await db.query('UPDATE users SET backup_codes_json = $1 WHERE id = $2', [
        JSON.stringify(updatedBackups),
        user.id,
      ]);
    }

    const ipAddress = req.ip || req.socket.remoteAddress || '';
    const userAgent = req.headers['user-agent'] || '';
    const session = await createSessionForUser({ userId: Number(user.id), ipAddress, userAgent });
    await db.query(
      `INSERT INTO login_history (user_id, username_attempted, ip_address, user_agent, success, reason)
       VALUES ($1, $2, $3, $4, $5, '2FA login')`,
      [user.id, user.email, ipAddress, userAgent, true]
    );

    const profileRes = await db.query<{ display_name: string; avatar_data_url: string | null }>(
      'SELECT display_name, avatar_data_url FROM profiles WHERE user_id = $1',
      [user.id]
    );

    setSessionCookie(req, res, session.token, SESSION_TTL_MS);
    res.json({
      sessionToken: session.token,
      user: {
        id: Number(user.id),
        username: user.username,
        email: user.email,
        displayName: profileRes.rows[0]?.display_name || user.username,
        avatarDataUrl: profileRes.rows[0]?.avatar_data_url || null,
        role: user.role,
        emailVerified: toBool(user.email_verified),
        totpEnabled: true,
      },
    });
  } catch (err) {
    console.error('2FA verify error:', err);
    res.status(500).json({ error: 'Unable to verify 2FA code.' });
  }
});

router.get('/me', requireAuth, async (req: AuthenticatedRequest, res) => {
  const userId = req.auth!.userId;
  try {
    const userRes = await db.query<{
      id: number;
      username: string;
      email: string;
      role: 'user' | 'admin';
      status: string;
      email_verified: unknown;
      totp_enabled: unknown;
      storage_quota_bytes: number;
      created_at: string;
    }>(
      `SELECT id, username, email, role, status, email_verified, totp_enabled, storage_quota_bytes, created_at
       FROM users WHERE id = $1`,
      [userId]
    );
    const profileRes = await db.query<{
      display_name: string;
      avatar_data_url: string | null;
      recovery_email: string | null;
      recovery_phone: string | null;
      bio: string;
    }>('SELECT display_name, avatar_data_url, recovery_email, recovery_phone, bio FROM profiles WHERE user_id = $1', [
      userId,
    ]);
    const settingsRes = await db.query<Record<string, unknown>>(
      'SELECT * FROM user_settings WHERE user_id = $1',
      [userId]
    );

    const u = userRes.rows[0];
    const p = profileRes.rows[0];
    const s = settingsRes.rows[0] || {};

    res.json({
      user: {
        id: Number(u.id),
        username: u.username,
        email: u.email,
        role: u.role,
        status: u.status,
        emailVerified: toBool(u.email_verified),
        totpEnabled: toBool(u.totp_enabled),
        storageQuotaBytes: Number(u.storage_quota_bytes),
        createdAt: u.created_at,
        displayName: p?.display_name || u.username,
        avatarDataUrl: p?.avatar_data_url || null,
        recoveryEmail: p?.recovery_email || null,
        recoveryPhone: p?.recovery_phone || null,
        bio: p?.bio || '',
      },
      settings: {
        theme: s.theme || 'light',
        accentColor: s.accent_color || '#1D4ED8',
        layoutDensity: s.layout_density || 'comfortable',
        language: s.language || 'en',
        signature: s.signature || '',
        defaultReplyMode: s.default_reply_mode || 'reply',
        notificationsEnabled: toBool(s.notifications_enabled),
        notificationSound: toBool(s.notification_sound),
        readReceipts: toBool(s.read_receipts),
        blockRemoteImages: toBool(s.block_remote_images),
        vacationEnabled: toBool(s.vacation_enabled),
        vacationSubject: s.vacation_subject || '',
        vacationBody: s.vacation_body || '',
        autoForwardTo: s.auto_forward_to || '',
        aiEnabled: toBool(s.ai_enabled),
      },
      sessionId: req.auth!.sessionId,
    });
  } catch (err) {
    console.error('/me error:', err);
    res.status(500).json({ error: 'Unable to load user profile.' });
  }
});

router.post('/logout', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    await db.query('DELETE FROM sessions WHERE id = $1', [req.auth!.sessionId]);
    clearSessionCookie(req, res);
    res.json({ ok: true });
  } catch (err) {
    console.error('Logout error:', err);
    res.status(500).json({ error: 'Failed to log out.' });
  }
});

router.post('/logout-all', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    await db.query('DELETE FROM sessions WHERE user_id = $1', [req.auth!.userId]);
    clearSessionCookie(req, res);
    res.json({ ok: true });
  } catch (err) {
    console.error('Logout all error:', err);
    res.status(500).json({ error: 'Failed to log out from all devices.' });
  }
});

router.post('/switch', async (req, res) => {
  const { sessionToken } = (req.body || {}) as { sessionToken?: string };
  if (!sessionToken) {
    res.status(400).json({ error: 'Session token required to switch accounts.' });
    return;
  }
  try {
    const resSess = await db.query<{ user_id: number; expires_at: string }>(
      `SELECT s.user_id, s.expires_at FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = $1 AND u.status = 'active'`,
      [hashToken(sessionToken)]
    );
    const row = resSess.rows[0];
    if (!row || new Date(row.expires_at).getTime() <= Date.now()) {
      res.status(401).json({ error: 'Target account session has expired. Please sign in again.' });
      return;
    }
    setSessionCookie(req, res, sessionToken, SESSION_TTL_MS);
    res.json({ ok: true });
  } catch (err) {
    console.error('Account switch error:', err);
    res.status(500).json({ error: 'Failed to switch account.' });
  }
});

router.post('/forgot-password', async (req, res) => {
  const { identifier } = (req.body || {}) as { identifier?: string };
  if (!identifier || !identifier.trim()) {
    res.status(400).json({ error: 'Username or email is required.' });
    return;
  }
  const needle = identifier.trim().toLowerCase();
  const uname = needle.includes('@') ? needle.split('@')[0] : needle;

  try {
    const userRes = await db.query<{ id: number; email: string; recovery_email: string | null }>(
      `SELECT u.id, u.email, p.recovery_email
       FROM users u
       LEFT JOIN profiles p ON p.user_id = u.id
       WHERE u.username = $1 OR LOWER(u.email) = $2 OR LOWER(p.recovery_email) = $2
       LIMIT 1`,
      [uname, needle]
    );
    const user = userRes.rows[0];
    if (user) {
      const resetToken = generateToken(24);
      const otpCode = generateOtpCode();
      const expiresAt = new Date(Date.now() + 15 * 60_000).toISOString();

      await db.query(
        `INSERT INTO verification_tokens (user_id, token_type, token_hash, otp_code, target, expires_at)
         VALUES ($1, 'password_reset', $2, $3, $4, $5)`,
        [user.id, hashToken(resetToken), otpCode, user.recovery_email || user.email, expiresAt]
      );

      if (user.recovery_email) {
        await sendVerificationOrResetEmail({
          to: user.recovery_email,
          subject: 'Soidr Mail Password Reset Code',
          text: `Your Soidr Mail password reset code is ${otpCode} (valid for 15 minutes).`,
          html: `<p>Your Soidr Mail password reset code for <strong>${user.email}</strong> is:</p><h2>${otpCode}</h2><p>Valid for 15 minutes.</p>`,
        });
      }
    }

    res.json({
      ok: true,
      message: 'If an account matches that address with a recovery email, a reset code has been sent.',
    });
  } catch (err) {
    console.error('Forgot password error:', err);
    res.status(500).json({ error: 'Unable to initiate password reset.' });
  }
});

router.post('/reset-password', async (req, res) => {
  const { identifier, code, newPassword } = (req.body || {}) as {
    identifier?: string;
    code?: string;
    newPassword?: string;
  };
  if (!identifier || !code || !newPassword) {
    res.status(400).json({ error: 'Account identifier, reset code, and new password are required.' });
    return;
  }

  const strength = validatePasswordStrength(newPassword);
  if (!strength.valid) {
    res.status(400).json({ error: strength.error });
    return;
  }

  const needle = identifier.trim().toLowerCase();
  const uname = needle.includes('@') ? needle.split('@')[0] : needle;

  try {
    const tokRes = await db.query<{ id: number; user_id: number; expires_at: string; used_at: string | null }>(
      `SELECT vt.id, vt.user_id, vt.expires_at, vt.used_at
       FROM verification_tokens vt
       JOIN users u ON u.id = vt.user_id
       LEFT JOIN profiles p ON p.user_id = u.id
       WHERE vt.token_type = 'password_reset'
         AND (vt.otp_code = $1 OR vt.token_hash = $2)
         AND (u.username = $3 OR LOWER(u.email) = $4 OR LOWER(p.recovery_email) = $4)
       ORDER BY vt.id DESC
       LIMIT 1`,
      [code.trim(), hashToken(code.trim()), uname, needle]
    );
    const tok = tokRes.rows[0];
    if (!tok || tok.used_at || new Date(tok.expires_at).getTime() <= Date.now()) {
      res.status(400).json({ error: 'Invalid or expired reset code.' });
      return;
    }

    const newHash = hashPassword(newPassword);
    await db.transaction(async (tx) => {
      await tx.query('UPDATE users SET password_hash = $1, updated_at = $2 WHERE id = $3', [
        newHash,
        new Date().toISOString(),
        tok.user_id,
      ]);
      await tx.query('UPDATE verification_tokens SET used_at = $1 WHERE id = $2', [
        new Date().toISOString(),
        tok.id,
      ]);
      await tx.query('DELETE FROM sessions WHERE user_id = $1', [tok.user_id]);
    });

    res.json({ ok: true, message: 'Password has been reset. You may now sign in.' });
  } catch (err) {
    console.error('Reset password error:', err);
    res.status(500).json({ error: 'Failed to reset password.' });
  }
});

router.post('/verify-email', requireAuth, async (req: AuthenticatedRequest, res) => {
  const { code } = (req.body || {}) as { code?: string };
  if (!code) {
    res.status(400).json({ error: 'Verification code is required.' });
    return;
  }

  try {
    const tokRes = await db.query<{ id: number; expires_at: string; used_at: string | null }>(
      `SELECT id, expires_at, used_at
       FROM verification_tokens
       WHERE user_id = $1 AND token_type = 'email_verify' AND (otp_code = $2 OR token_hash = $3)
       ORDER BY id DESC LIMIT 1`,
      [req.auth!.userId, code.trim(), hashToken(code.trim())]
    );
    const tok = tokRes.rows[0];
    if (!tok || tok.used_at || new Date(tok.expires_at).getTime() <= Date.now()) {
      res.status(400).json({ error: 'Invalid or expired verification code.' });
      return;
    }

    await db.transaction(async (tx) => {
      await tx.query('UPDATE users SET email_verified = $1 WHERE id = $2', [true, req.auth!.userId]);
      await tx.query('UPDATE verification_tokens SET used_at = $1 WHERE id = $2', [
        new Date().toISOString(),
        tok.id,
      ]);
    });

    res.json({ ok: true, emailVerified: true });
  } catch (err) {
    console.error('Verify email error:', err);
    res.status(500).json({ error: 'Unable to verify email.' });
  }
});

router.post('/resend-verification', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const pRes = await db.query<{ recovery_email: string | null }>(
      'SELECT recovery_email FROM profiles WHERE user_id = $1',
      [req.auth!.userId]
    );
    const recoveryEmail = pRes.rows[0]?.recovery_email;
    const token = generateToken(24);
    const otpCode = generateOtpCode();
    const expiresAt = new Date(Date.now() + 24 * 60 * 60_000).toISOString();

    await db.query(
      `INSERT INTO verification_tokens (user_id, token_type, token_hash, otp_code, target, expires_at)
       VALUES ($1, 'email_verify', $2, $3, $4, $5)`,
      [req.auth!.userId, hashToken(token), otpCode, recoveryEmail || req.auth!.email, expiresAt]
    );

    if (!recoveryEmail) {
      res.status(400).json({
        error: 'Add a recovery email in Account Settings before sending an external verification code.',
      });
      return;
    }

    const delivery = await sendVerificationOrResetEmail({
      to: recoveryEmail,
      subject: 'Your Soidr Mail verification code',
      text: `Your Soidr Mail verification code is: ${otpCode}`,
      html: `<p>Your Soidr Mail verification code for <strong>${req.auth!.email}</strong> is: <strong>${otpCode}</strong></p>`,
    });

    if (!delivery.delivered) {
      res.status(503).json({
        error: delivery.error || 'SMTP server is not configured to send external verification emails.',
      });
      return;
    }

    res.json({ ok: true, sentTo: recoveryEmail });
  } catch (err) {
    console.error('Resend verification error:', err);
    res.status(500).json({ error: 'Unable to resend verification email.' });
  }
});

router.post('/change-password', requireAuth, async (req: AuthenticatedRequest, res) => {
  const { currentPassword, newPassword } = (req.body || {}) as {
    currentPassword?: string;
    newPassword?: string;
  };
  if (!currentPassword || !newPassword) {
    res.status(400).json({ error: 'Current password and new password are required.' });
    return;
  }
  const strength = validatePasswordStrength(newPassword);
  if (!strength.valid) {
    res.status(400).json({ error: strength.error });
    return;
  }

  try {
    const uRes = await db.query<{ password_hash: string }>('SELECT password_hash FROM users WHERE id = $1', [
      req.auth!.userId,
    ]);
    if (!uRes.rows[0] || !verifyPassword(currentPassword, uRes.rows[0].password_hash)) {
      res.status(401).json({ error: 'Current password is incorrect.' });
      return;
    }

    await db.query('UPDATE users SET password_hash = $1, updated_at = $2 WHERE id = $3', [
      hashPassword(newPassword),
      new Date().toISOString(),
      req.auth!.userId,
    ]);
    res.json({ ok: true });
  } catch (err) {
    console.error('Change password error:', err);
    res.status(500).json({ error: 'Failed to change password.' });
  }
});

router.post('/2fa/setup', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const secret = generateTotpSecret();
    const uri = generateTotpUri(secret, req.auth!.email);
    const qrDataUrl = await QRCode.toDataURL(uri);

    await db.query('UPDATE users SET totp_secret = $1 WHERE id = $2', [secret, req.auth!.userId]);

    res.json({ secret, uri, qrDataUrl });
  } catch (err) {
    console.error('2FA setup error:', err);
    res.status(500).json({ error: 'Unable to initialize 2FA setup.' });
  }
});

router.post('/2fa/enable', requireAuth, async (req: AuthenticatedRequest, res) => {
  const { code } = (req.body || {}) as { code?: string };
  if (!code) {
    res.status(400).json({ error: 'Authenticator code is required.' });
    return;
  }
  try {
    const uRes = await db.query<{ totp_secret: string | null }>('SELECT totp_secret FROM users WHERE id = $1', [
      req.auth!.userId,
    ]);
    const secret = uRes.rows[0]?.totp_secret;
    if (!secret || !verifyTotpCode(secret, code)) {
      res.status(400).json({ error: 'Invalid 6-digit authenticator code.' });
      return;
    }

    const backup = generateBackupCodes(8);
    await db.query('UPDATE users SET totp_enabled = $1, backup_codes_json = $2 WHERE id = $3', [
      true,
      JSON.stringify(backup.hashed),
      req.auth!.userId,
    ]);

    res.json({ enabled: true, backupCodes: backup.plain });
  } catch (err) {
    console.error('2FA enable error:', err);
    res.status(500).json({ error: 'Unable to enable 2FA.' });
  }
});

router.post('/2fa/disable', requireAuth, async (req: AuthenticatedRequest, res) => {
  const { password } = (req.body || {}) as { password?: string };
  if (!password) {
    res.status(400).json({ error: 'Password is required to disable 2FA.' });
    return;
  }
  try {
    const uRes = await db.query<{ password_hash: string }>('SELECT password_hash FROM users WHERE id = $1', [
      req.auth!.userId,
    ]);
    if (!uRes.rows[0] || !verifyPassword(password, uRes.rows[0].password_hash)) {
      res.status(401).json({ error: 'Incorrect password.' });
      return;
    }
    await db.query(
      'UPDATE users SET totp_enabled = $1, totp_secret = NULL, backup_codes_json = $2 WHERE id = $3',
      [false, '[]', req.auth!.userId]
    );
    res.json({ enabled: false });
  } catch (err) {
    console.error('2FA disable error:', err);
    res.status(500).json({ error: 'Unable to disable 2FA.' });
  }
});

router.get('/sessions', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const rows = await db.query<{
      id: number;
      ip_address: string;
      user_agent: string;
      last_seen_at: string;
      created_at: string;
      device_name: string | null;
      browser: string | null;
      os: string | null;
    }>(
      `SELECT s.id, s.ip_address, s.user_agent, s.last_seen_at, s.created_at,
              d.device_name, d.browser, d.os
       FROM sessions s
       LEFT JOIN devices d ON d.id = s.device_id
       WHERE s.user_id = $1
       ORDER BY s.last_seen_at DESC`,
      [req.auth!.userId]
    );

    res.json({
      sessions: rows.rows.map((r) => ({
        ...r,
        id: Number(r.id),
        isCurrent: Number(r.id) === req.auth!.sessionId,
      })),
    });
  } catch (err) {
    console.error('Sessions fetch error:', err);
    res.status(500).json({ error: 'Failed to load active sessions.' });
  }
});

router.delete('/sessions/:id', requireAuth, async (req: AuthenticatedRequest, res) => {
  const sessionId = Number(req.params.id);
  try {
    await db.query('DELETE FROM sessions WHERE id = $1 AND user_id = $2', [sessionId, req.auth!.userId]);
    res.json({ ok: true });
  } catch (err) {
    console.error('Session revoke error:', err);
    res.status(500).json({ error: 'Failed to revoke session.' });
  }
});

router.get('/login-history', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const rows = await db.query<{
      id: number;
      username_attempted: string;
      ip_address: string;
      user_agent: string;
      success: unknown;
      reason: string;
      created_at: string;
    }>(
      `SELECT id, username_attempted, ip_address, user_agent, success, reason, created_at
       FROM login_history
       WHERE user_id = $1
       ORDER BY id DESC
       LIMIT 30`,
      [req.auth!.userId]
    );

    res.json({
      history: rows.rows.map((h) => ({
        ...h,
        id: Number(h.id),
        success: toBool(h.success),
      })),
    });
  } catch (err) {
    console.error('Login history error:', err);
    res.status(500).json({ error: 'Failed to load login history.' });
  }
});

router.delete('/account', requireAuth, async (req: AuthenticatedRequest, res) => {
  const { password } = (req.body || {}) as { password?: string };
  if (!password) {
    res.status(400).json({ error: 'Password confirmation is required to delete your account.' });
    return;
  }

  try {
    const uRes = await db.query<{ password_hash: string }>('SELECT password_hash FROM users WHERE id = $1', [
      req.auth!.userId,
    ]);
    if (!uRes.rows[0] || !verifyPassword(password, uRes.rows[0].password_hash)) {
      res.status(401).json({ error: 'Incorrect password.' });
      return;
    }

    await db.query('DELETE FROM users WHERE id = $1', [req.auth!.userId]);
    clearSessionCookie(req, res);
    res.json({ ok: true });
  } catch (err) {
    console.error('Delete account error:', err);
    res.status(500).json({ error: 'Failed to delete account.' });
  }
});

export default router;
