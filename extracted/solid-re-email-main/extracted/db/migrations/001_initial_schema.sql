-- Soidr Mail PostgreSQL Initial Schema Migration (001_initial_schema.sql)
-- Domain: @idr.ir

CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  username VARCHAR(32) NOT NULL UNIQUE,
  email VARCHAR(128) NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role VARCHAR(20) NOT NULL DEFAULT 'user',
  status VARCHAR(20) NOT NULL DEFAULT 'active',
  email_verified BOOLEAN NOT NULL DEFAULT FALSE,
  totp_secret TEXT,
  totp_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  backup_codes_json TEXT NOT NULL DEFAULT '[]',
  storage_quota_bytes BIGINT NOT NULL DEFAULT 5368709120,
  failed_login_attempts INTEGER NOT NULL DEFAULT 0,
  locked_until TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS profiles (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  display_name VARCHAR(120) NOT NULL,
  avatar_data_url TEXT,
  recovery_email VARCHAR(255),
  recovery_phone VARCHAR(40),
  bio TEXT DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS devices (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_name VARCHAR(160) NOT NULL,
  browser VARCHAR(120) NOT NULL,
  os VARCHAR(120) NOT NULL,
  ip_address VARCHAR(80),
  last_active_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS sessions (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_id INTEGER REFERENCES devices(id) ON DELETE SET NULL,
  token_hash VARCHAR(128) NOT NULL UNIQUE,
  ip_address VARCHAR(80),
  user_agent TEXT,
  expires_at TIMESTAMPTZ NOT NULL,
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS login_history (
  id SERIAL PRIMARY KEY,
  user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  username_attempted VARCHAR(128) NOT NULL,
  ip_address VARCHAR(80),
  user_agent TEXT,
  success BOOLEAN NOT NULL DEFAULT FALSE,
  reason VARCHAR(255),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS verification_tokens (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_type VARCHAR(32) NOT NULL,
  token_hash VARCHAR(128) NOT NULL UNIQUE,
  otp_code VARCHAR(16),
  target VARCHAR(255),
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS user_settings (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  theme VARCHAR(20) NOT NULL DEFAULT 'light',
  accent_color VARCHAR(32) NOT NULL DEFAULT '#1D4ED8',
  layout_density VARCHAR(20) NOT NULL DEFAULT 'comfortable',
  language VARCHAR(16) NOT NULL DEFAULT 'en',
  signature TEXT NOT NULL DEFAULT '',
  default_reply_mode VARCHAR(20) NOT NULL DEFAULT 'reply',
  notifications_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  notification_sound BOOLEAN NOT NULL DEFAULT TRUE,
  read_receipts BOOLEAN NOT NULL DEFAULT FALSE,
  block_remote_images BOOLEAN NOT NULL DEFAULT TRUE,
  vacation_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  vacation_subject VARCHAR(255) NOT NULL DEFAULT '',
  vacation_body TEXT NOT NULL DEFAULT '',
  auto_forward_to VARCHAR(255) NOT NULL DEFAULT '',
  ai_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS folders (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  slug VARCHAR(64) NOT NULL,
  name VARCHAR(80) NOT NULL,
  is_system BOOLEAN NOT NULL DEFAULT FALSE,
  sort_order INTEGER NOT NULL DEFAULT 100,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(user_id, slug)
);

CREATE TABLE IF NOT EXISTS labels (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name VARCHAR(64) NOT NULL,
  color VARCHAR(24) NOT NULL DEFAULT '#1D4ED8',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(user_id, name)
);

CREATE TABLE IF NOT EXISTS emails (
  id SERIAL PRIMARY KEY,
  owner_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  thread_id VARCHAR(128) NOT NULL,
  message_id VARCHAR(255) NOT NULL,
  in_reply_to VARCHAR(255),
  references_header TEXT,
  folder_slug VARCHAR(64) NOT NULL DEFAULT 'inbox',
  category VARCHAR(32) NOT NULL DEFAULT 'primary',
  direction VARCHAR(20) NOT NULL DEFAULT 'inbound',
  from_name VARCHAR(160) NOT NULL DEFAULT '',
  from_address VARCHAR(255) NOT NULL,
  to_json TEXT NOT NULL DEFAULT '[]',
  cc_json TEXT NOT NULL DEFAULT '[]',
  bcc_json TEXT NOT NULL DEFAULT '[]',
  subject TEXT NOT NULL DEFAULT '(No Subject)',
  body_html TEXT NOT NULL DEFAULT '',
  body_text TEXT NOT NULL DEFAULT '',
  snippet TEXT NOT NULL DEFAULT '',
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  is_starred BOOLEAN NOT NULL DEFAULT FALSE,
  is_important BOOLEAN NOT NULL DEFAULT FALSE,
  is_draft BOOLEAN NOT NULL DEFAULT FALSE,
  snoozed_until TIMESTAMPTZ,
  scheduled_at TIMESTAMPTZ,
  undo_until TIMESTAMPTZ,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  ai_priority VARCHAR(32),
  ai_phishing_risk VARCHAR(32),
  ai_phishing_reason TEXT,
  delivery_status VARCHAR(32) NOT NULL DEFAULT 'delivered',
  spf_result VARCHAR(32),
  dkim_result VARCHAR(32),
  dmarc_result VARCHAR(32),
  auth_results_summary TEXT,
  spoofing_warning BOOLEAN NOT NULL DEFAULT FALSE,
  spam_score INTEGER NOT NULL DEFAULT 0,
  delivery_evidence TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS email_recipients (
  id SERIAL PRIMARY KEY,
  email_id INTEGER NOT NULL REFERENCES emails(id) ON DELETE CASCADE,
  recipient_type VARCHAR(10) NOT NULL,
  address VARCHAR(255) NOT NULL,
  display_name VARCHAR(160) NOT NULL DEFAULT '',
  delivery_status VARCHAR(32) NOT NULL DEFAULT 'queued',
  smtp_response TEXT,
  error_message TEXT,
  delivered_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS email_attachments (
  id SERIAL PRIMARY KEY,
  email_id INTEGER NOT NULL REFERENCES emails(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  filename VARCHAR(255) NOT NULL,
  content_type VARCHAR(128) NOT NULL,
  size_bytes INTEGER NOT NULL,
  storage_provider VARCHAR(32) NOT NULL DEFAULT 'db',
  storage_key TEXT,
  content_id TEXT,
  is_inline BOOLEAN NOT NULL DEFAULT FALSE,
  content_base64 TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS email_labels (
  email_id INTEGER NOT NULL REFERENCES emails(id) ON DELETE CASCADE,
  label_id INTEGER NOT NULL REFERENCES labels(id) ON DELETE CASCADE,
  PRIMARY KEY(email_id, label_id)
);

CREATE TABLE IF NOT EXISTS contact_groups (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name VARCHAR(80) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(user_id, name)
);

CREATE TABLE IF NOT EXISTS contacts (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  group_id INTEGER REFERENCES contact_groups(id) ON DELETE SET NULL,
  name VARCHAR(160) NOT NULL,
  email VARCHAR(255) NOT NULL,
  phone VARCHAR(40) NOT NULL DEFAULT '',
  company VARCHAR(120) NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  is_blocked BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS filters (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name VARCHAR(120) NOT NULL,
  match_field VARCHAR(32) NOT NULL,
  match_value VARCHAR(255) NOT NULL,
  action_type VARCHAR(32) NOT NULL,
  action_value VARCHAR(120) NOT NULL DEFAULT '',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS notifications (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email_id INTEGER REFERENCES emails(id) ON DELETE CASCADE,
  title VARCHAR(255) NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS spam_reports (
  id SERIAL PRIMARY KEY,
  reporter_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email_id INTEGER REFERENCES emails(id) ON DELETE SET NULL,
  sender_address VARCHAR(255) NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  status VARCHAR(24) NOT NULL DEFAULT 'open',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS delivery_logs (
  id SERIAL PRIMARY KEY,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  email_id INTEGER REFERENCES emails(id) ON DELETE SET NULL,
  direction VARCHAR(20) NOT NULL,
  sender_address VARCHAR(255) NOT NULL,
  recipient_address VARCHAR(255) NOT NULL,
  message_id VARCHAR(255),
  status VARCHAR(32) NOT NULL,
  smtp_response TEXT,
  error_message TEXT,
  attempts INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS email_queue (
  id SERIAL PRIMARY KEY,
  email_id INTEGER NOT NULL REFERENCES emails(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  recipient_address VARCHAR(255) NOT NULL,
  payload_json TEXT NOT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'queued',
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 3,
  next_retry_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_emails_owner_folder ON emails(owner_user_id, folder_slug, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_emails_thread ON emails(owner_user_id, thread_id);
CREATE INDEX IF NOT EXISTS idx_emails_message_id ON emails(message_id);
CREATE INDEX IF NOT EXISTS idx_sessions_token ON sessions(token_hash);
CREATE INDEX IF NOT EXISTS idx_contacts_user_email ON contacts(user_id, email);
CREATE INDEX IF NOT EXISTS idx_queue_status_retry ON email_queue(status, next_retry_at);
CREATE INDEX IF NOT EXISTS idx_delivery_logs_created ON delivery_logs(created_at DESC);

ALTER TABLE emails ADD COLUMN IF NOT EXISTS spf_result VARCHAR(32);
ALTER TABLE emails ADD COLUMN IF NOT EXISTS dkim_result VARCHAR(32);
ALTER TABLE emails ADD COLUMN IF NOT EXISTS dmarc_result VARCHAR(32);
ALTER TABLE emails ADD COLUMN IF NOT EXISTS auth_results_summary TEXT;
ALTER TABLE emails ADD COLUMN IF NOT EXISTS spoofing_warning BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE emails ADD COLUMN IF NOT EXISTS spam_score INTEGER NOT NULL DEFAULT 0;
ALTER TABLE emails ADD COLUMN IF NOT EXISTS delivery_evidence TEXT;

ALTER TABLE email_recipients ADD COLUMN IF NOT EXISTS delivery_status VARCHAR(32) NOT NULL DEFAULT 'queued';
ALTER TABLE email_recipients ADD COLUMN IF NOT EXISTS smtp_response TEXT;
ALTER TABLE email_recipients ADD COLUMN IF NOT EXISTS error_message TEXT;
ALTER TABLE email_recipients ADD COLUMN IF NOT EXISTS delivered_at TIMESTAMPTZ;
ALTER TABLE email_recipients ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

ALTER TABLE email_attachments ADD COLUMN IF NOT EXISTS content_id TEXT;
ALTER TABLE email_attachments ADD COLUMN IF NOT EXISTS is_inline BOOLEAN NOT NULL DEFAULT FALSE;
