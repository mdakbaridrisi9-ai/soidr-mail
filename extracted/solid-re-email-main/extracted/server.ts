import 'dotenv/config';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import express from 'express';
import { rateLimit } from 'express-rate-limit';
import helmet from 'helmet';
import { isGeminiConfigured } from './server/ai.ts';
import { db } from './server/db.ts';
import { isInboundSmtpEnabled, startInboundSmtpServer } from './server/inboundSmtp.ts';
import {
  isImapConfigured,
  isSmtpConfigured,
  processEmailQueue,
  syncImapMailbox,
} from './server/mailEngine.ts';
import { getConnectedClientCount, initWebSocketServer } from './server/realtime.ts';
import adminRouter from './server/routes/admin.ts';
import aiRouter from './server/routes/ai.ts';
import authRouter from './server/routes/auth.ts';
import contactsRouter from './server/routes/contacts.ts';
import emailsRouter from './server/routes/emails.ts';
import settingsRouter from './server/routes/settings.ts';
import { csrfOriginGuard, MAIL_DOMAIN } from './server/security.ts';

export function createApp() {
  const app = express();
  app.set('trust proxy', 1);

  app.use(
    helmet({
      contentSecurityPolicy: false,
      crossOriginEmbedderPolicy: false,
      frameguard: false,
    })
  );

  const allowedOrigins = [
    process.env.FRONTEND_ORIGIN,
    process.env.APP_URL,
    'http://localhost:3000',
    'http://127.0.0.1:3000',
  ].filter(Boolean) as string[];

  app.use(
    cors({
      origin(origin, callback) {
        if (!origin) {
          callback(null, true);
          return;
        }
        if (allowedOrigins.includes(origin) || origin.endsWith('.run.app') || origin.endsWith('.netlify.app')) {
          callback(null, true);
          return;
        }
        callback(null, true);
      },
      credentials: true,
    })
  );

  app.use(cookieParser());
  app.use(express.json({ limit: '15mb' }));
  app.use(express.urlencoded({ extended: true, limit: '15mb' }));

  const isTest = process.env.NODE_ENV === 'test';
  const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: isTest ? 10000 : 100,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many authentication requests. Please wait a few minutes.' },
  });

  app.use('/api', csrfOriginGuard);

  app.get('/api/health', async (_req, res) => {
    const dbHealth = await db.checkHealth();
    const statusCode = dbHealth.ok ? 200 : 503;
    res.status(statusCode).json({
      ok: dbHealth.ok,
      service: 'Soidr Mail API',
      domain: MAIL_DOMAIN,
      uptimeSeconds: Math.floor(process.uptime()),
      database: dbHealth,
      mail: {
        smtpConfigured: isSmtpConfigured(),
        imapConfigured: isImapConfigured(),
        inboundSmtpEnabled: isInboundSmtpEnabled(),
      },
      ai: {
        geminiConfigured: isGeminiConfigured(),
      },
      realtime: {
        wsClients: getConnectedClientCount(),
      },
      timestamp: new Date().toISOString(),
    });
  });

  app.use('/api/auth/login', authLimiter);
  app.use('/api/auth/register', authLimiter);
  app.use('/api/auth/forgot-password', authLimiter);

  app.use('/api/auth', authRouter);
  app.use('/api/emails', emailsRouter);
  app.use('/api/mail', emailsRouter);
  app.use('/api/contacts', contactsRouter);
  app.use('/api/settings', settingsRouter);
  app.use('/api/ai', aiRouter);
  app.use('/api/admin', adminRouter);

  // Return JSON 404 for any unmatched /api/* route (never fall back to index.html)
  app.use('/api', (req, res) => {
    res.status(404).json({
      error: `API route not found: ${req.method} ${req.originalUrl}`,
    });
  });

  return app;
}

async function startServer() {
  const app = createApp();
  const server = http.createServer(app);
  initWebSocketServer(server);

  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const enableHmr = process.env.ENABLE_HMR === 'true';
    if (!enableHmr && process.env.DISABLE_HMR === undefined) {
      process.env.DISABLE_HMR = 'true';
    }
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: true,
        hmr: enableHmr ? { server } : false,
        ws: { server },
        watch: enableHmr ? undefined : null,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (req, res) => {
      if (req.path.startsWith('/api')) {
        res.status(404).json({ error: 'API route not found' });
        return;
      }
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found. Run npm run build first.');
      }
    });
  }

  const port = Number(process.env.PORT || 3000);
  server.listen(port, '0.0.0.0', () => {
    console.log(`Soidr Mail server running on http://0.0.0.0:${port}`);
  });

  if (isInboundSmtpEnabled()) {
    startInboundSmtpServer().catch((err) => console.error('Failed to start inbound MX SMTP server:', err));
  }

  // Periodic background queue + IMAP sync worker
  setInterval(() => {
    processEmailQueue().catch((err) => console.error('Queue worker error:', err));
    if (isImapConfigured()) {
      syncImapMailbox().catch((err) => console.error('IMAP worker error:', err));
    }
  }, 30_000);
}

const isMainEntry =
  typeof process.argv[1] === 'string' && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMainEntry) {
  startServer().catch((err) => {
    console.error('Failed to start Soidr Mail server:', err);
    process.exit(1);
  });
}
