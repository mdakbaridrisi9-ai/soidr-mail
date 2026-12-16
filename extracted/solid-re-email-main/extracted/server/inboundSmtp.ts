import fs from 'node:fs';
import { SMTPServer } from 'smtp-server';
import { db } from './db.ts';
import { ingestRawMimeEmail, isInternalAddress } from './mailEngine.ts';
import { MAX_TOTAL_MESSAGE_BYTES } from './mailSecurity.ts';
import { MAIL_DOMAIN } from './security.ts';

let activeSmtpServer: SMTPServer | null = null;

export function isInboundSmtpEnabled(): boolean {
  return process.env.INBOUND_SMTP_ENABLED === 'true';
}

export async function startInboundSmtpServer(): Promise<SMTPServer | null> {
  if (!isInboundSmtpEnabled()) {
    return null;
  }
  if (activeSmtpServer) {
    return activeSmtpServer;
  }

  const port = Number(process.env.INBOUND_SMTP_PORT || 2525);
  const host = process.env.INBOUND_SMTP_HOST?.trim() || '0.0.0.0';
  const tlsKeyPath = process.env.INBOUND_SMTP_TLS_KEY?.trim();
  const tlsCertPath = process.env.INBOUND_SMTP_TLS_CERT?.trim();
  const hasTls = Boolean(tlsKeyPath && tlsCertPath && fs.existsSync(tlsKeyPath) && fs.existsSync(tlsCertPath));

  const server = new SMTPServer({
    name: process.env.SMTP_HELO_DOMAIN?.trim() || `mail.${MAIL_DOMAIN}`,
    authOptional: true,
    disabledCommands: ['AUTH'],
    size: MAX_TOTAL_MESSAGE_BYTES,
    ...(hasTls
      ? {
          key: fs.readFileSync(tlsKeyPath!),
          cert: fs.readFileSync(tlsCertPath!),
        }
      : {
          hideSTARTTLS: true,
        }),

    async onRcptTo(address, _session, callback) {
      const target = address.address.trim().toLowerCase();
      if (!isInternalAddress(target)) {
        const err = Object.assign(new Error(`550 5.7.1 Relaying denied for <${target}>`), {
          responseCode: 550,
        });
        callback(err);
        return;
      }

      try {
        const userRes = await db.query<{ id: number; status: string }>(
          'SELECT id, status FROM users WHERE LOWER(email) = $1 LIMIT 1',
          [target]
        );
        const user = userRes.rows[0];
        if (!user) {
          const err = Object.assign(new Error(`550 5.1.1 <${target}>: Recipient address rejected: User unknown`), {
            responseCode: 550,
          });
          callback(err);
          return;
        }
        if (user.status !== 'active') {
          const err = Object.assign(new Error(`550 5.2.1 <${target}>: Mailbox disabled`), {
            responseCode: 550,
          });
          callback(err);
          return;
        }
        callback();
      } catch {
        const err = Object.assign(new Error('451 4.3.0 Temporary local error'), {
          responseCode: 451,
        });
        callback(err);
      }
    },

    onData(stream, session, callback) {
      const chunks: Buffer[] = [];
      let totalLength = 0;

      stream.on('data', (chunk: Buffer) => {
        totalLength += chunk.length;
        if (totalLength <= MAX_TOTAL_MESSAGE_BYTES) {
          chunks.push(chunk);
        }
      });

      stream.on('end', async () => {
        if (totalLength > MAX_TOTAL_MESSAGE_BYTES) {
          const err = Object.assign(new Error('552 5.3.4 Message size exceeds fixed maximum message size'), {
            responseCode: 552,
          });
          callback(err);
          return;
        }

        try {
          const rawBuffer = Buffer.concat(chunks);
          const envelopeRecipients = session.envelope.rcptTo.map((r) => r.address.trim().toLowerCase());
          const envelopeSender =
            session.envelope.mailFrom && typeof session.envelope.mailFrom !== 'boolean'
              ? session.envelope.mailFrom.address
              : undefined;

          await ingestRawMimeEmail(rawBuffer, {
            envelopeRecipients,
            envelopeSender,
            senderIp: session.remoteAddress,
            heloHost: session.clientHostname,
          });

          callback();
        } catch (err) {
          console.error('Inbound SMTP processing error:', err);
          const smtpErr = Object.assign(new Error('451 4.3.0 Failed to process incoming MIME message'), {
            responseCode: 451,
          });
          callback(smtpErr);
        }
      });
    },
  });

  server.on('error', (err) => {
    console.error('Inbound SMTP server error:', err);
  });

  await new Promise<void>((resolve, reject) => {
    server.listen(port, host, () => {
      console.log(`Soidr Mail Inbound MX SMTP listening on ${host}:${port}`);
      resolve();
    });
    server.once('error', reject);
  });

  activeSmtpServer = server;
  return server;
}
