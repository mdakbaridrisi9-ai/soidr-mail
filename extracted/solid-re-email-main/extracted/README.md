# Soidr Mail (`@idr.ir`)

Soidr Mail is a full-stack, installable Progressive Web App (PWA) email platform built for `@idr.ir` mailboxes with React, TypeScript, Tailwind CSS, Node.js, Express, WebSockets, PostgreSQL, SMTP/IMAP delivery, and optional Google Gemini AI smart features.

## Features

- **Account & Security**: `@idr.ir` username availability checks, `scrypt` password hashing, HTTP-only session cookies + Bearer tokens, TOTP 2FA with QR setup and backup recovery codes, device/session management, login history, brute-force lockout, and multi-account switching.
- **Complete Mailbox**: Inbox, Primary, Social, Promotions, Updates, Forums, Starred, Important, Snoozed, Scheduled, Sent, Drafts, Spam, Trash, Archive, All Mail, and Custom Folders.
- **Composer & Delivery**: Rich text editor, contact autocomplete, attachments with quota tracking, auto-save drafts, 5-second Undo Send, scheduled sending, internal `@idr.ir` delivery, SMTP outgoing delivery queue with retry & bounce handling, IMAP incoming sync, and inbound mail webhook (`/api/mail/inbound`).
- **Real-Time & Offline PWA**: WebSocket push notifications with auto-reconnect, installable manifest + service worker, offline cached reading, and local draft saving.
- **Contacts & Storage**: Contact groups, CSV and vCard (`.vcf`) import/export, sender blocking, storage breakdown, attachment preview and deletion.
- **Optional AI Smart Features**: Server-side Google Gemini integration for Smart Reply, Thread Summary, Grammar Correction, Writing Assistance, Translation, Tone Adjustment, Phishing Detection, and Priority Classification.
- **Admin Console**: RBAC-protected admin dashboard with one-time bootstrap, user moderation, spam reports, delivery logs, live DNS checker (`MX`, `SPF`, `DKIM`, `DMARC`), and database backup export.

## Quick Start

1. Copy `.env.example` to `.env` and fill in your PostgreSQL, SMTP/IMAP, and optional `GEMINI_API_KEY` values.
2. Install dependencies:
   ```bash
   npm install
   ```
3. Run development server (Express + Vite + WebSockets on port 3000):
   ```bash
   npm run dev
   ```
4. Run automated tests, TypeScript check, and production build:
   ```bash
   npm test
   npm run lint
   npm run build
   ```

## Documentation

- [Deployment Guide (Netlify + Render/Railway + PostgreSQL)](./docs/DEPLOYMENT_GUIDE.md)
- [Mail Server & DNS Setup Guide (`@idr.ir`)](./docs/MAIL_SERVER_SETUP.md)
- [PostgreSQL Schema Migration](./db/migrations/001_initial_schema.sql)
