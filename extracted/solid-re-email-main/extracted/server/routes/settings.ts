import { Router } from 'express';
import { db } from '../db.ts';
import { type AuthenticatedRequest, requireAuth } from '../middleware/auth.ts';
import { isValidEmailAddress } from '../security.ts';

const router = Router();
router.use(requireAuth);

router.patch('/', async (req: AuthenticatedRequest, res) => {
  const userId = req.auth!.userId;
  const body = (req.body || {}) as {
    displayName?: string;
    avatarDataUrl?: string | null;
    recoveryEmail?: string | null;
    recoveryPhone?: string | null;
    bio?: string;
    theme?: 'light' | 'dark' | 'system';
    accentColor?: string;
    layoutDensity?: 'comfortable' | 'compact';
    language?: string;
    signature?: string;
    defaultReplyMode?: 'reply' | 'reply_all';
    notificationsEnabled?: boolean;
    notificationSound?: boolean;
    readReceipts?: boolean;
    blockRemoteImages?: boolean;
    vacationEnabled?: boolean;
    vacationSubject?: string;
    vacationBody?: string;
    autoForwardTo?: string;
    aiEnabled?: boolean;
  };

  if (body.recoveryEmail && !isValidEmailAddress(body.recoveryEmail)) {
    res.status(400).json({ error: 'Recovery email format is invalid.' });
    return;
  }
  if (body.autoForwardTo && body.autoForwardTo.trim() && !isValidEmailAddress(body.autoForwardTo)) {
    res.status(400).json({ error: 'Auto-forwarding address format is invalid.' });
    return;
  }

  try {
    const nowIso = new Date().toISOString();

    await db.transaction(async (tx) => {
      if (
        body.displayName !== undefined ||
        body.avatarDataUrl !== undefined ||
        body.recoveryEmail !== undefined ||
        body.recoveryPhone !== undefined ||
        body.bio !== undefined
      ) {
        await tx.query(
          `UPDATE profiles
           SET display_name = COALESCE($1, display_name),
               avatar_data_url = COALESCE($2, avatar_data_url),
               recovery_email = $3,
               recovery_phone = $4,
               bio = COALESCE($5, bio),
               updated_at = $6
           WHERE user_id = $7`,
          [
            body.displayName?.trim() || null,
            body.avatarDataUrl === undefined ? null : body.avatarDataUrl,
            body.recoveryEmail === undefined ? null : body.recoveryEmail?.trim() || null,
            body.recoveryPhone === undefined ? null : body.recoveryPhone?.trim() || null,
            body.bio === undefined ? null : body.bio,
            nowIso,
            userId,
          ]
        );
      }

      const settingFields: Array<[string, unknown]> = [
        ['theme', body.theme],
        ['accent_color', body.accentColor],
        ['layout_density', body.layoutDensity],
        ['language', body.language],
        ['signature', body.signature],
        ['default_reply_mode', body.defaultReplyMode],
        ['notifications_enabled', body.notificationsEnabled],
        ['notification_sound', body.notificationSound],
        ['read_receipts', body.readReceipts],
        ['block_remote_images', body.blockRemoteImages],
        ['vacation_enabled', body.vacationEnabled],
        ['vacation_subject', body.vacationSubject],
        ['vacation_body', body.vacationBody],
        ['auto_forward_to', body.autoForwardTo?.trim()],
        ['ai_enabled', body.aiEnabled],
      ];

      const sets: string[] = [];
      const vals: unknown[] = [];
      for (const [col, val] of settingFields) {
        if (val !== undefined) {
          vals.push(val);
          sets.push(`${col} = $${vals.length}`);
        }
      }

      if (sets.length > 0) {
        vals.push(nowIso);
        sets.push(`updated_at = $${vals.length}`);
        vals.push(userId);
        await tx.query(`UPDATE user_settings SET ${sets.join(', ')} WHERE user_id = $${vals.length}`, vals);
      }
    });

    res.json({ ok: true });
  } catch (err) {
    console.error('Update settings error:', err);
    res.status(500).json({ error: 'Failed to save settings.' });
  }
});

export default router;
