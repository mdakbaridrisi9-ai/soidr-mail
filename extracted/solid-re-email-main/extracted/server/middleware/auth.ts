import type { NextFunction, Request, Response } from 'express';
import { db, toBool } from '../db.ts';
import { hashToken, SESSION_COOKIE_NAME } from '../security.ts';

export interface AuthContext {
  userId: number;
  sessionId: number;
  username: string;
  email: string;
  role: 'user' | 'admin';
  status: string;
  emailVerified: boolean;
}

export interface AuthenticatedRequest extends Request {
  auth?: AuthContext;
  rawSessionToken?: string;
}

export function extractSessionToken(req: Request): string | null {
  const cookieToken = req.cookies?.[SESSION_COOKIE_NAME];
  if (typeof cookieToken === 'string' && cookieToken.trim().length > 0) {
    return cookieToken.trim();
  }
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice('Bearer '.length).trim();
    if (token) return token;
  }
  return null;
}

export async function requireAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  const token = extractSessionToken(req);
  if (!token) {
    res.status(401).json({ error: 'Authentication required. Please sign in.' });
    return;
  }

  try {
    const tokenHash = hashToken(token);
    const result = await db.query<{
      session_id: number;
      expires_at: string;
      user_id: number;
      username: string;
      email: string;
      role: 'user' | 'admin';
      status: string;
      email_verified: unknown;
    }>(
      `SELECT s.id AS session_id, s.expires_at, u.id AS user_id, u.username, u.email, u.role, u.status, u.email_verified
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = $1`,
      [tokenHash]
    );

    const row = result.rows[0];
    if (!row) {
      res.status(401).json({ error: 'Invalid or expired session. Please sign in again.' });
      return;
    }

    if (new Date(row.expires_at).getTime() <= Date.now()) {
      await db.query('DELETE FROM sessions WHERE id = $1', [row.session_id]);
      res.status(401).json({ error: 'Session expired. Please sign in again.' });
      return;
    }

    if (row.status !== 'active') {
      res.status(403).json({ error: 'Your account has been suspended. Contact an administrator.' });
      return;
    }

    await db.query('UPDATE sessions SET last_seen_at = $1 WHERE id = $2', [
      new Date().toISOString(),
      row.session_id,
    ]);

    req.auth = {
      userId: Number(row.user_id),
      sessionId: Number(row.session_id),
      username: row.username,
      email: row.email,
      role: row.role,
      status: row.status,
      emailVerified: toBool(row.email_verified),
    };
    req.rawSessionToken = token;
    next();
  } catch (err) {
    console.error('Auth verification error:', err);
    res.status(500).json({ error: 'Unable to verify authentication session.' });
  }
}

export function requireAdmin(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  if (!req.auth) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  if (req.auth.role !== 'admin') {
    res.status(403).json({ error: 'Administrator privileges required.' });
    return;
  }
  next();
}
