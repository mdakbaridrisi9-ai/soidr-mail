import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Pool, type PoolClient } from 'pg';

export type DbDialect = 'postgresql' | 'sqlite';

export interface QueryResult<T = Record<string, unknown>> {
  rows: T[];
  rowCount: number;
}

export interface DbClient {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<QueryResult<T>>;
}

function expandSqlForSqlite(sql: string, params: unknown[]): { sql: string; params: unknown[] } {
  const expandedParams: unknown[] = [];
  const normalizedSql = sql.replace(/\$(\d+)/g, (_match, indexStr: string) => {
    const idx = Number(indexStr) - 1;
    expandedParams.push(idx >= 0 && idx < params.length ? params[idx] : null);
    return '?';
  });
  return { sql: normalizedSql, params: expandedParams };
}

function normalizeParamForSqlite(value: unknown): string | number | bigint | Uint8Array | null {
  if (value === undefined || value === null) return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'number' || typeof value === 'bigint' || typeof value === 'string') {
    return value;
  }
  if (value instanceof Uint8Array) return value;
  return JSON.stringify(value);
}

const SQLITE_SCHEMA_SQL = `
PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user',
  status TEXT NOT NULL DEFAULT 'active',
  email_verified INTEGER NOT NULL DEFAULT 0,
  totp_secret TEXT,
  totp_enabled INTEGER NOT NULL DEFAULT 0,
  backup_codes_json TEXT NOT NULL DEFAULT '[]',
  storage_quota_bytes INTEGER NOT NULL DEFAULT 5368709120,
  failed_login_attempts INTEGER NOT NULL DEFAULT 0,
  locked_until TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS profiles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  display_name TEXT NOT NULL,
  avatar_data_url TEXT,
  recovery_email TEXT,
  recovery_phone TEXT,
  bio TEXT DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS devices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_name TEXT NOT NULL,
  browser TEXT NOT NULL,
  os TEXT NOT NULL,
  ip_address TEXT,
  last_active_at TEXT NOT NULL DEFAULT (datetime('now')),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_id INTEGER REFERENCES devices(id) ON DELETE SET NULL,
  token_hash TEXT NOT NULL UNIQUE,
  ip_address TEXT,
  user_agent TEXT,
  expires_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL DEFAULT (datetime('now')),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS login_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  username_attempted TEXT NOT NULL,
  ip_address TEXT,
  user_agent TEXT,
  success INTEGER NOT NULL DEFAULT 0,
  reason TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS verification_tokens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_type TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  otp_code TEXT,
  target TEXT,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS user_settings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  theme TEXT NOT NULL DEFAULT 'light',
  accent_color TEXT NOT NULL DEFAULT '#1D4ED8',
  layout_density TEXT NOT NULL DEFAULT 'comfortable',
  language TEXT NOT NULL DEFAULT 'en',
  signature TEXT NOT NULL DEFAULT '',
  default_reply_mode TEXT NOT NULL DEFAULT 'reply',
  notifications_enabled INTEGER NOT NULL DEFAULT 1,
  notification_sound INTEGER NOT NULL DEFAULT 1,
  read_receipts INTEGER NOT NULL DEFAULT 0,
  block_remote_images INTEGER NOT NULL DEFAULT 1,
  vacation_enabled INTEGER NOT NULL DEFAULT 0,
  vacation_subject TEXT NOT NULL DEFAULT '',
  vacation_body TEXT NOT NULL DEFAULT '',
  auto_forward_to TEXT NOT NULL DEFAULT '',
  ai_enabled INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS folders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  slug TEXT NOT NULL,
  name TEXT NOT NULL,
  is_system INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 100,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(user_id, slug)
);

CREATE TABLE IF NOT EXISTS labels (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  color TEXT NOT NULL DEFAULT '#1D4ED8',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(user_id, name)
);

CREATE TABLE IF NOT EXISTS emails (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  thread_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  in_reply_to TEXT,
  references_header TEXT,
  folder_slug TEXT NOT NULL DEFAULT 'inbox',
  category TEXT NOT NULL DEFAULT 'primary',
  direction TEXT NOT NULL DEFAULT 'inbound',
  from_name TEXT NOT NULL DEFAULT '',
  from_address TEXT NOT NULL,
  to_json TEXT NOT NULL DEFAULT '[]',
  cc_json TEXT NOT NULL DEFAULT '[]',
  bcc_json TEXT NOT NULL DEFAULT '[]',
  subject TEXT NOT NULL DEFAULT '(No Subject)',
  body_html TEXT NOT NULL DEFAULT '',
  body_text TEXT NOT NULL DEFAULT '',
  snippet TEXT NOT NULL DEFAULT '',
  is_read INTEGER NOT NULL DEFAULT 0,
  is_starred INTEGER NOT NULL DEFAULT 0,
  is_important INTEGER NOT NULL DEFAULT 0,
  is_draft INTEGER NOT NULL DEFAULT 0,
  snoozed_until TEXT,
  scheduled_at TEXT,
  undo_until TEXT,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  ai_priority TEXT,
  ai_phishing_risk TEXT,
  ai_phishing_reason TEXT,
  delivery_status TEXT NOT NULL DEFAULT 'delivered',
  spf_result TEXT,
  dkim_result TEXT,
  dmarc_result TEXT,
  auth_results_summary TEXT,
  spoofing_warning INTEGER NOT NULL DEFAULT 0,
  spam_score INTEGER NOT NULL DEFAULT 0,
  delivery_evidence TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS email_recipients (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email_id INTEGER NOT NULL REFERENCES emails(id) ON DELETE CASCADE,
  recipient_type TEXT NOT NULL,
  address TEXT NOT NULL,
  display_name TEXT NOT NULL DEFAULT '',
  delivery_status TEXT NOT NULL DEFAULT 'queued',
  smtp_response TEXT,
  error_message TEXT,
  delivered_at TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS email_attachments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email_id INTEGER NOT NULL REFERENCES emails(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  filename TEXT NOT NULL,
  content_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  storage_provider TEXT NOT NULL DEFAULT 'db',
  storage_key TEXT,
  content_id TEXT,
  is_inline INTEGER NOT NULL DEFAULT 0,
  content_base64 TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS email_labels (
  email_id INTEGER NOT NULL REFERENCES emails(id) ON DELETE CASCADE,
  label_id INTEGER NOT NULL REFERENCES labels(id) ON DELETE CASCADE,
  PRIMARY KEY(email_id, label_id)
);

CREATE TABLE IF NOT EXISTS contact_groups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(user_id, name)
);

CREATE TABLE IF NOT EXISTS contacts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  group_id INTEGER REFERENCES contact_groups(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  company TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  is_blocked INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS filters (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  match_field TEXT NOT NULL,
  match_value TEXT NOT NULL,
  action_type TEXT NOT NULL,
  action_value TEXT NOT NULL DEFAULT '',
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email_id INTEGER REFERENCES emails(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  is_read INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS spam_reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  reporter_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email_id INTEGER REFERENCES emails(id) ON DELETE SET NULL,
  sender_address TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS delivery_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  email_id INTEGER REFERENCES emails(id) ON DELETE SET NULL,
  direction TEXT NOT NULL,
  sender_address TEXT NOT NULL,
  recipient_address TEXT NOT NULL,
  message_id TEXT,
  status TEXT NOT NULL,
  smtp_response TEXT,
  error_message TEXT,
  attempts INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS email_queue (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email_id INTEGER NOT NULL REFERENCES emails(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  recipient_address TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 3,
  next_retry_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_emails_owner_folder ON emails(owner_user_id, folder_slug, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_emails_thread ON emails(owner_user_id, thread_id);
CREATE INDEX IF NOT EXISTS idx_emails_message_id ON emails(message_id);
CREATE INDEX IF NOT EXISTS idx_sessions_token ON sessions(token_hash);
CREATE INDEX IF NOT EXISTS idx_contacts_user_email ON contacts(user_id, email);
CREATE INDEX IF NOT EXISTS idx_queue_status_retry ON email_queue(status, next_retry_at);
CREATE INDEX IF NOT EXISTS idx_delivery_logs_created ON delivery_logs(created_at DESC);
`;

class DatabaseManager {
  public readonly dialect: DbDialect;
  private pgPool: Pool | null = null;
  private sqliteDb: DatabaseSync | null = null;
  private initialized = false;

  constructor() {
    const hasPostgres = Boolean(process.env.DATABASE_URL || process.env.PGHOST);
    this.dialect = hasPostgres ? 'postgresql' : 'sqlite';
  }

  async init(): Promise<void> {
    if (this.initialized) return;

    if (this.dialect === 'postgresql') {
      const connectionString = process.env.DATABASE_URL;
      this.pgPool = connectionString
        ? new Pool({
            connectionString,
            ssl: process.env.PGSSLMODE === 'disable' ? false : { rejectUnauthorized: false },
            max: 15,
            connectionTimeoutMillis: 10000,
          })
        : new Pool({
            host: process.env.PGHOST,
            port: Number(process.env.PGPORT || 5432),
            user: process.env.PGUSER,
            password: process.env.PGPASSWORD,
            database: process.env.PGDATABASE,
            max: 15,
            connectionTimeoutMillis: 10000,
          });

      const migrationPath = path.resolve(process.cwd(), 'db/migrations/001_initial_schema.sql');
      const migrationSql = fs.readFileSync(migrationPath, 'utf-8');
      await this.pgPool.query(migrationSql);
    } else {
      const customPath = process.env.SQLITE_DB_PATH;
      if (customPath === ':memory:') {
        this.sqliteDb = new DatabaseSync(':memory:');
      } else {
        const dbPath = customPath || path.resolve(process.cwd(), 'data/soidr-mail.db');
        fs.mkdirSync(path.dirname(dbPath), { recursive: true });
        this.sqliteDb = new DatabaseSync(dbPath);
      }
      this.sqliteDb.exec(SQLITE_SCHEMA_SQL);

      const ensureColumn = (table: string, col: string, ddl: string) => {
        const cols = this.sqliteDb!.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
        if (!cols.some((c) => c.name === col)) {
          this.sqliteDb!.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${ddl}`);
        }
      };

      ensureColumn('emails', 'spf_result', 'TEXT');
      ensureColumn('emails', 'dkim_result', 'TEXT');
      ensureColumn('emails', 'dmarc_result', 'TEXT');
      ensureColumn('emails', 'auth_results_summary', 'TEXT');
      ensureColumn('emails', 'spoofing_warning', 'INTEGER NOT NULL DEFAULT 0');
      ensureColumn('emails', 'spam_score', 'INTEGER NOT NULL DEFAULT 0');
      ensureColumn('emails', 'delivery_evidence', 'TEXT');

      ensureColumn('email_recipients', 'delivery_status', "TEXT NOT NULL DEFAULT 'queued'");
      ensureColumn('email_recipients', 'smtp_response', 'TEXT');
      ensureColumn('email_recipients', 'error_message', 'TEXT');
      ensureColumn('email_recipients', 'delivered_at', 'TEXT');
      ensureColumn('email_recipients', 'updated_at', 'TEXT');

      ensureColumn('email_attachments', 'content_id', 'TEXT');
      ensureColumn('email_attachments', 'is_inline', 'INTEGER NOT NULL DEFAULT 0');
    }

    this.initialized = true;
  }

  async query<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<QueryResult<T>> {
    await this.init();

    if (this.dialect === 'postgresql' && this.pgPool) {
      const res = await this.pgPool.query(sql, params);
      return {
        rows: res.rows as T[],
        rowCount: res.rowCount ?? res.rows.length,
      };
    }

    if (!this.sqliteDb) {
      throw new Error('Database not initialized');
    }

    const expanded = expandSqlForSqlite(sql, params);
    const normalizedParams = expanded.params.map(normalizeParamForSqlite);
    const stmt = this.sqliteDb.prepare(expanded.sql);

    if (/^\s*(SELECT|WITH|PRAGMA)/i.test(expanded.sql) || /\bRETURNING\b/i.test(expanded.sql)) {
      const rows = stmt.all(...normalizedParams) as T[];
      return { rows, rowCount: rows.length };
    }

    const info = stmt.run(...normalizedParams);
    return {
      rows: [],
      rowCount: Number(info.changes ?? 0),
    };
  }

  async transaction<T>(fn: (client: DbClient) => Promise<T>): Promise<T> {
    await this.init();

    if (this.dialect === 'postgresql' && this.pgPool) {
      const pgClient: PoolClient = await this.pgPool.connect();
      try {
        await pgClient.query('BEGIN');
        const wrapper: DbClient = {
          query: async <R = Record<string, unknown>>(sql: string, params: unknown[] = []) => {
            const res = await pgClient.query(sql, params);
            return { rows: res.rows as R[], rowCount: res.rowCount ?? res.rows.length };
          },
        };
        const result = await fn(wrapper);
        await pgClient.query('COMMIT');
        return result;
      } catch (error) {
        await pgClient.query('ROLLBACK');
        throw error;
      } finally {
        pgClient.release();
      }
    }

    if (!this.sqliteDb) {
      throw new Error('Database not initialized');
    }

    this.sqliteDb.exec('BEGIN IMMEDIATE');
    try {
      const wrapper: DbClient = {
        query: <R = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
          this.query<R>(sql, params),
      };
      const result = await fn(wrapper);
      this.sqliteDb.exec('COMMIT');
      return result;
    } catch (error) {
      this.sqliteDb.exec('ROLLBACK');
      throw error;
    }
  }

  async checkHealth(): Promise<{ ok: boolean; dialect: DbDialect; error?: string }> {
    try {
      await this.query('SELECT 1 AS ok');
      return { ok: true, dialect: this.dialect };
    } catch (err) {
      return {
        ok: false,
        dialect: this.dialect,
        error: err instanceof Error ? err.message : 'Database health check failed',
      };
    }
  }

  async close(): Promise<void> {
    if (this.pgPool) {
      await this.pgPool.end();
      this.pgPool = null;
    }
    if (this.sqliteDb) {
      this.sqliteDb.close();
      this.sqliteDb = null;
    }
    this.initialized = false;
  }
}

export const db = new DatabaseManager();

export function toBool(value: unknown): boolean {
  return value === true || value === 1 || value === '1' || value === 'true';
}
