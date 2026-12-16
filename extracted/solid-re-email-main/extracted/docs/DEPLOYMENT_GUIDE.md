# Soidr Mail Deployment Guide

Netlify hosts static frontends and cannot run a persistent Express + WebSocket + SMTP/IMAP worker server directly. Deploy Soidr Mail using a split production architecture:

- **Frontend**: Netlify (`dist/` built via `npm run build`)
- **Backend + WebSockets + Queue Worker**: Render, Railway, Fly.io, or a VPS running `npm start`
- **Database**: Managed PostgreSQL (Neon, Supabase, Render Postgres, Railway Postgres, or AWS RDS)

## 1. Provision Managed PostgreSQL

1. Create a PostgreSQL 15+ database.
2. Copy its connection string into `DATABASE_URL` (e.g. `postgresql://user:pass@host:5432/soidr_mail?sslmode=require`).
3. On startup, `server.ts` automatically executes `db/migrations/001_initial_schema.sql` idempotently.

## 2. Deploy Backend (Render / Railway)

1. Connect this repository to Render or Railway as a Node.js Web Service.
2. Build Command: `npm install && npm run build`
3. Start Command: `npm start`
4. Set Environment Variables:
   - `NODE_ENV=production`
   - `PORT=3000` (or platform-assigned port)
   - `DATABASE_URL=<your-postgres-url>`
   - `FRONTEND_ORIGIN=https://your-site.netlify.app`
   - `APP_URL=https://your-backend.onrender.com`
   - `MAIL_DOMAIN=idr.ir`
   - `ADMIN_BOOTSTRAP_SECRET=<strong-random-secret>`
   - `INBOUND_WEBHOOK_SECRET=<strong-random-secret>`
   - `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_SECURE`
   - `IMAP_HOST`, `IMAP_PORT`, `IMAP_USER`, `IMAP_PASS`, `IMAP_TLS`
   - `GEMINI_API_KEY` (optional, for AI features)
5. Verify health endpoint:
   ```bash
   curl https://your-backend.onrender.com/api/health
   ```
   Confirm `"ok": true` and `"dialect": "postgresql"`.

## 3. Deploy Frontend (Netlify)

1. Connect this repository to Netlify.
2. Build command: `npm run build`
3. Publish directory: `dist`
4. Set Netlify Environment Variable:
   - `VITE_API_BASE_URL=https://your-backend.onrender.com`
5. Update `netlify.toml` and `public/_redirects` replacing `YOUR_BACKEND_DOMAIN` with your backend host (if proxying `/api/*` instead of or alongside `VITE_API_BASE_URL`).
6. Deploy and confirm `POST /api/auth/register` returns HTTP `201` JSON (never HTML or 404).
