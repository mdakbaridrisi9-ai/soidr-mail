import crypto from 'node:crypto';
import { authenticate } from 'mailauth';
import { MAIL_DOMAIN } from './security.ts';

const DANGEROUS_EXTENSIONS = new Set([
  'exe',
  'bat',
  'cmd',
  'com',
  'msi',
  'msp',
  'scr',
  'pif',
  'vbs',
  'vbe',
  'js',
  'jse',
  'wsf',
  'wsh',
  'ps1',
  'psm1',
  'hta',
  'cpl',
  'jar',
  'reg',
  'lnk',
  'iso',
  'img',
  'dll',
  'sys',
  'drv',
  'apk',
  'sh',
  'bash',
]);

const DANGEROUS_MIME_TYPES = new Set([
  'application/x-msdownload',
  'application/x-msdos-program',
  'application/x-executable',
  'application/x-dosexec',
  'application/x-sh',
  'application/x-bat',
  'application/vnd.microsoft.portable-executable',
  'application/java-archive',
]);

export const MAX_ATTACHMENT_BYTES = 15 * 1024 * 1024;
export const MAX_TOTAL_MESSAGE_BYTES = 25 * 1024 * 1024;

export interface ScannedAttachment {
  filename: string;
  contentType: string;
  sizeBytes: number;
  contentBase64: string;
  contentId?: string | null;
  isInline?: boolean;
}

export function sanitizeHeaderValue(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').replace(/"/g, "'").trim();
}

export function inspectAttachmentSafety(att: ScannedAttachment): { safe: boolean; reason?: string } {
  const filename = (att.filename || 'attachment').trim();
  const lowerName = filename.toLowerCase();
  const extMatch = lowerName.match(/\.([a-z0-9]{1,10})$/);
  const ext = extMatch?.[1] || '';

  if (DANGEROUS_EXTENSIONS.has(ext)) {
    return { safe: false, reason: `Blocked potentially dangerous file extension (.${ext}): ${filename}` };
  }

  // Catch double extensions like report.pdf.exe or photo.jpg.scr
  const parts = lowerName.split('.');
  if (parts.length >= 3) {
    const lastExt = parts[parts.length - 1];
    if (DANGEROUS_EXTENSIONS.has(lastExt)) {
      return { safe: false, reason: `Blocked disguised double-extension file: ${filename}` };
    }
  }

  const lowerMime = (att.contentType || '').toLowerCase().split(';')[0].trim();
  if (DANGEROUS_MIME_TYPES.has(lowerMime)) {
    return { safe: false, reason: `Blocked dangerous MIME type (${lowerMime}): ${filename}` };
  }

  const buf = Buffer.from(att.contentBase64 || '', 'base64');
  if (buf.length > MAX_ATTACHMENT_BYTES) {
    return { safe: false, reason: `Attachment "${filename}" exceeds the 15 MB per-file limit.` };
  }

  // Check executable magic headers: Windows PE ("MZ"), Linux ELF (\x7fELF)
  if (buf.length >= 4) {
    if (buf[0] === 0x4d && buf[1] === 0x5a) {
      return { safe: false, reason: `Blocked executable binary payload (MZ header) in ${filename}` };
    }
    if (buf[0] === 0x7f && buf[1] === 0x45 && buf[2] === 0x4c && buf[3] === 0x46) {
      return { safe: false, reason: `Blocked ELF binary payload in ${filename}` };
    }
  }

  return { safe: true };
}

export function filterInboundAttachments(attachments: ScannedAttachment[]): {
  safeAttachments: ScannedAttachment[];
  blockedWarnings: string[];
} {
  const safeAttachments: ScannedAttachment[] = [];
  const blockedWarnings: string[] = [];

  for (const att of attachments) {
    const check = inspectAttachmentSafety(att);
    if (check.safe) {
      safeAttachments.push(att);
    } else {
      blockedWarnings.push(check.reason || `Blocked unsafe attachment: ${att.filename}`);
    }
  }

  return { safeAttachments, blockedWarnings };
}

export interface EmailAuthVerification {
  spfResult: string;
  dkimResult: string;
  dmarcResult: string;
  authSummary: string;
}

export async function verifyInboundAuthentication(params: {
  rawSource?: Buffer | string | null;
  fromAddress: string;
  senderIp?: string;
  heloHost?: string;
  authResultsHeader?: string;
  isInternal?: boolean;
}): Promise<EmailAuthVerification> {
  if (params.isInternal) {
    return {
      spfResult: 'internal',
      dkimResult: 'internal',
      dmarcResult: 'internal',
      authSummary: `Internal authenticated @${MAIL_DOMAIN} delivery`,
    };
  }

  // Fallback header parsing if raw MIME source is unavailable (e.g. JSON webhook)
  const parseExistingHeader = (): EmailAuthVerification => {
    const h = (params.authResultsHeader || '').toLowerCase();
    const extract = (key: string) => {
      const m = h.match(new RegExp(`${key}=([a-z0-9_-]+)`));
      return m ? m[1] : 'none';
    };
    const spf = extract('spf');
    const dkim = extract('dkim');
    const dmarc = extract('dmarc');
    return {
      spfResult: spf,
      dkimResult: dkim,
      dmarcResult: dmarc,
      authSummary: params.authResultsHeader
        ? `Header Auth: SPF=${spf}, DKIM=${dkim}, DMARC=${dmarc}`
        : 'Unverified external webhook payload (no raw MIME authentication headers)',
    };
  };

  if (!params.rawSource || process.env.NODE_ENV === 'test') {
    return parseExistingHeader();
  }

  try {
    const authPromise = authenticate(params.rawSource, {
      sender: params.fromAddress,
      ip: params.senderIp,
      helo: params.heloHost,
      trustReceived: !params.senderIp,
      minBitLength: 1024,
      maxElapsedTime: 4000,
    });

    const timeoutPromise = new Promise<null>((resolve) => setTimeout(() => resolve(null), 5000));
    const result = await Promise.race([authPromise, timeoutPromise]);

    if (!result) {
      return parseExistingHeader();
    }

    const spfResult = result.spf && typeof result.spf === 'object' ? result.spf.status?.result || 'none' : 'none';
    const dkimResults = result.dkim?.results || [];
    const dkimResult =
      dkimResults.find((r) => r.status?.result === 'pass')?.status?.result ||
      dkimResults[0]?.status?.result ||
      'none';
    const dmarcResult =
      result.dmarc && typeof result.dmarc === 'object' ? result.dmarc.status?.result || 'none' : 'none';

    return {
      spfResult,
      dkimResult,
      dmarcResult,
      authSummary: `SPF=${spfResult}, DKIM=${dkimResult}, DMARC=${dmarcResult}`,
    };
  } catch {
    return parseExistingHeader();
  }
}

export function evaluateInboundSpamAndSpoofing(params: {
  fromAddress: string;
  fromName: string;
  subject: string;
  bodyText: string;
  auth: EmailAuthVerification;
  blockedAttachmentCount: number;
  isSenderBlocked: boolean;
  isInternalAuthenticated: boolean;
}): {
  spamScore: number;
  spoofingWarning: boolean;
  shouldRouteToSpam: boolean;
  reason?: string;
} {
  if (params.isSenderBlocked) {
    return {
      spamScore: 100,
      spoofingWarning: false,
      shouldRouteToSpam: true,
      reason: 'Sender is on user blocklist',
    };
  }

  if (params.isInternalAuthenticated) {
    return {
      spamScore: 0,
      spoofingWarning: false,
      shouldRouteToSpam: false,
    };
  }

  let spamScore = 0;
  let spoofingWarning = false;
  const reasons: string[] = [];

  const fromLower = params.fromAddress.trim().toLowerCase();
  const fromDomain = fromLower.split('@')[1] || '';

  // Anti-spoofing: external message claiming @idr.ir without valid DKIM+DMARC or SPF+DMARC pass
  if (fromDomain === MAIL_DOMAIN && !params.isInternalAuthenticated) {
    const hasPass =
      params.auth.dmarcResult === 'pass' ||
      (params.auth.dkimResult === 'pass' && params.auth.spfResult === 'pass');
    if (!hasPass) {
      spoofingWarning = true;
      spamScore += 75;
      reasons.push(`External message claims @${MAIL_DOMAIN} without valid SPF/DKIM/DMARC authentication`);
    }
  }

  if (params.auth.dmarcResult === 'fail') {
    spoofingWarning = true;
    spamScore += 60;
    reasons.push('DMARC verification failed');
  }
  if (params.auth.spfResult === 'fail') {
    spamScore += 30;
    reasons.push('SPF check failed');
  }
  if (params.auth.dkimResult === 'fail') {
    spamScore += 30;
    reasons.push('DKIM signature invalid');
  }

  // Display name spoofing detection (e.g. display name contains an @email from another domain)
  const displayEmailMatch = params.fromName.match(/[a-z0-9._%+-]+@([a-z0-9.-]+\.[a-z]{2,})/i);
  if (displayEmailMatch && displayEmailMatch[1].toLowerCase() !== fromDomain) {
    spoofingWarning = true;
    spamScore += 45;
    reasons.push('Display name contains a mismatched email domain');
  }

  if (params.blockedAttachmentCount > 0) {
    spamScore += 45;
    reasons.push(`${params.blockedAttachmentCount} potentially malicious attachment(s) stripped`);
  }

  const combinedText = `${params.subject} ${params.bodyText}`.toLowerCase();
  const suspiciousPhrases = [
    'verify your bank account immediately',
    'urgent wire transfer',
    'claim your lottery prize',
    'account suspended click here',
    'bitcoin wallet seed phrase',
  ];
  for (const phrase of suspiciousPhrases) {
    if (combinedText.includes(phrase)) {
      spamScore += 25;
      reasons.push(`Matched spam/phishing signature: "${phrase}"`);
    }
  }

  return {
    spamScore: Math.min(100, spamScore),
    spoofingWarning,
    shouldRouteToSpam: spamScore >= 60,
    reason: reasons.join('; ') || undefined,
  };
}

export function generateDkimKeyPair(selector = 'soidr', domain = MAIL_DOMAIN): {
  selector: string;
  domain: string;
  dnsRecordName: string;
  dnsRecordValue: string;
  privateKeyPem: string;
} {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });

  const base64Pub = publicKey
    .replace('-----BEGIN PUBLIC KEY-----', '')
    .replace('-----END PUBLIC KEY-----', '')
    .replace(/\s+/g, '');

  return {
    selector,
    domain,
    dnsRecordName: `${selector}._domainkey.${domain}`,
    dnsRecordValue: `v=DKIM1; k=rsa; p=${base64Pub}`,
    privateKeyPem: privateKey,
  };
}
