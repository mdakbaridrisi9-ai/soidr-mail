# Mail Server & `@idr.ir` DNS Setup Guide

To send and receive real-world emails between `@idr.ir` users and external providers (Gmail, Outlook, Yahoo, iCloud, Proton, Zoho, business domains), you must control the `idr.ir` DNS zone and configure both an SMTP relay/server and an inbound mail path.

## 1. Required DNS Records for `idr.ir`

Configure these DNS records in your domain registrar or DNS provider:

| Type | Host / Name | Value | Purpose |
| :--- | :--- | :--- | :--- |
| `MX` | `@` (`idr.ir`) | `10 mail.idr.ir.` | Routes incoming mail for `*@idr.ir` to your mail server |
| `A` | `mail` (`mail.idr.ir`) | `<YOUR_MAIL_SERVER_PUBLIC_IP>` | Mail server IPv4 address |
| `TXT` | `@` | `v=spf1 mx a ip4:<YOUR_MAIL_SERVER_IP> include:<SMTP_PROVIDER_SPF> -all` | Authorizes sending IPs for `idr.ir` |
| `TXT` | `soidr._domainkey` | `v=DKIM1; k=rsa; p=<YOUR_PUBLIC_KEY>` | Cryptographic DKIM signature verification |
| `TXT` | `_dmarc` | `v=DMARC1; p=quarantine; rua=mailto:dmarc@idr.ir; adkim=r; aspf=r` | Policy & aggregate reporting |
| `PTR` | `<YOUR_MAIL_SERVER_IP>` | `mail.idr.ir.` | Reverse DNS matching HELO/EHLO hostname |

## 2. Outgoing SMTP Configuration

Set these environment variables on your Node.js backend:

```env
MAIL_DOMAIN=idr.ir
SMTP_HOST=smtp.your-mail-provider.com
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=postmaster@idr.ir
SMTP_PASS=<smtp-password>
DKIM_DOMAIN=idr.ir
DKIM_SELECTOR=soidr
DKIM_PRIVATE_KEY="-----BEGIN RSA PRIVATE KEY-----\n...\n-----END RSA PRIVATE KEY-----"
```

Use TLS on port `587` (STARTTLS) or `465` (SMTPS). Soidr Mail sets:
- `From: "Display Name" <username@idr.ir>`
- `Reply-To: <username@idr.ir>`
- Unique `Message-ID: <uuid@idr.ir>`
- `In-Reply-To` and `References` for email threading.

## 3. Incoming Email (Universal Receiving)

You can receive external mail from Gmail, Outlook, Yahoo, and other providers using either method:

### Option A: IMAP Polling (`imapflow`)
Configure a catch-all `@idr.ir` mailbox on your mail server (Postfix/Dovecot or hosted mail server) and set:
```env
IMAP_HOST=imap.your-mail-provider.com
IMAP_PORT=993
IMAP_TLS=true
IMAP_USER=catchall@idr.ir
IMAP_PASS=<imap-password>
```
The backend syncs unseen messages every 30 seconds (and on demand via **Sync Mail**), parses MIME attachments, sanitizes HTML, stores emails in PostgreSQL, and pushes real-time WebSocket notifications to the recipient `@idr.ir` user.

### Option B: Built-in MX Inbound SMTP Listener (`smtp-server`)
Run Soidr Mail on a VPS with port 25 (or Postfix transport relay to port 2525) and enable:
```env
INBOUND_SMTP_ENABLED=true
INBOUND_SMTP_PORT=2525
INBOUND_SMTP_HOST=0.0.0.0
```
Soidr Mail validates recipient `@idr.ir` mailboxes during SMTP `RCPT TO`, parses full MIME + attachments, verifies SPF/DKIM/DMARC via `mailauth`, correlates `In-Reply-To`/`References` threads, and pushes real-time WebSocket notifications.

### Option C: Raw MIME & JSON Inbound Webhooks + DSN Tracking
Route inbound mail from Cloudflare Email Workers, Postfix pipe, Mailgun, or Postmark directly to:
- `POST https://<your-backend>/api/mail/inbound/raw` (`Content-Type: message/rfc822`, Header: `X-Inbound-Secret: <INBOUND_WEBHOOK_SECRET>`)
- `POST https://<your-backend>/api/mail/inbound` (JSON format, Header: `X-Inbound-Secret: <INBOUND_WEBHOOK_SECRET>`)
- `POST https://<your-backend>/api/mail/dsn` (Delivery Status Notification webhook: `{ "messageId": "<...@idr.ir>", "recipientAddress": "user@gmail.com", "status": "delivered", "diagnostic": "250 2.0.0 OK" }`)

## 4. Verification Before Production Launch

1. Sign in as Administrator and open **Admin Console → Test SMTP & IMAP** and **Check idr.ir DNS**.
2. Confirm `MX`, `SPF`, `DKIM`, `DMARC`, `SMTP`, and `IMAP`/inbound transport all report verified.
3. Run **Two-Way External Delivery Test** from the Admin Console to an external Gmail/Outlook/Yahoo inbox and confirm receipt + DKIM/SPF `PASS` in message headers.
4. Reply from Gmail/Outlook/Yahoo → `user@idr.ir` and confirm the reply lands in the Soidr Mail Inbox grouped inside the same thread.
