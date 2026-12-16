import React, { useMemo, useState } from 'react';
import {
  Archive,
  ArrowLeft,
  Clock,
  Download,
  FileText,
  FolderInput,
  Forward,
  ImageOff,
  Mail,
  Paperclip,
  Printer,
  Reply,
  ReplyAll,
  ShieldAlert,
  Sparkles,
  Star,
  Trash2,
} from 'lucide-react';
import { apiFetch, ApiError, buildApiUrl } from '../lib/api.ts';
import type { EmailDetail, FolderItem, UserSettings } from '../types/mail.ts';
import type { ComposeInitialData } from './ComposeModal.tsx';

interface EmailReaderProps {
  email: EmailDetail;
  thread: EmailDetail[];
  folders: FolderItem[];
  settings: UserSettings;
  userEmail: string;
  onBack: () => void;
  onCompose: (data: ComposeInitialData) => void;
  onRefresh: () => void;
}

export function formatDeliveryStatusLabel(status: string): string {
  switch (status) {
    case 'draft':
      return 'Draft';
    case 'queued':
      return 'Queued';
    case 'scheduled':
      return 'Scheduled';
    case 'sent_to_server':
    case 'sent':
      return 'Sent to mail server';
    case 'delivered':
      return 'Delivered';
    case 'bounced':
      return 'Bounced';
    case 'failed':
      return 'Failed';
    case 'partially_failed':
      return 'Partially failed';
    default:
      return status;
  }
}

export const EmailReader: React.FC<EmailReaderProps> = ({
  email,
  thread,
  folders,
  settings,
  userEmail,
  onBack,
  onCompose,
  onRefresh,
}) => {
  const [allowImages, setAllowImages] = useState(!settings.blockRemoteImages);
  const [showMoveMenu, setShowMoveMenu] = useState(false);
  const [showSnoozeMenu, setShowSnoozeMenu] = useState(false);

  // AI Tools state
  const [aiSummary, setAiSummary] = useState<{ summary: string; actionItems: string[] } | null>(null);
  const [smartReplies, setSmartReplies] = useState<string[]>([]);
  const [phishingInfo, setPhishingInfo] = useState<{
    phishingRisk: string;
    phishingReason: string;
    priority: string;
  } | null>(null);
  const [aiLoading, setAiLoading] = useState<string | null>(null);
  const [aiError, setAiError] = useState<string | null>(null);

  const messages = thread.length > 0 ? thread : [email];

  const handleToggleStar = async () => {
    await apiFetch(`/api/emails/${email.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ isStarred: !email.isStarred }),
    });
    onRefresh();
  };

  const handleMoveFolder = async (folderSlug: string) => {
    setShowMoveMenu(false);
    await apiFetch(`/api/emails/${email.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ folderSlug }),
    });
    onRefresh();
    onBack();
  };

  const handleSnooze = async (hours: number) => {
    setShowSnoozeMenu(false);
    const snoozedUntil = new Date(Date.now() + hours * 3600_000).toISOString();
    await apiFetch(`/api/emails/${email.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ snoozedUntil }),
    });
    onRefresh();
    onBack();
  };

  const handleDelete = async () => {
    await apiFetch(`/api/emails/${email.id}`, { method: 'DELETE' });
    onRefresh();
    onBack();
  };

  const handleReportSpam = async () => {
    await apiFetch(`/api/emails/${email.id}/report-spam`, {
      method: 'POST',
      body: JSON.stringify({ reason: 'User reported spam from reader' }),
    });
    onRefresh();
    onBack();
  };

  const openReply = (all: boolean, targetMsg: EmailDetail = messages[messages.length - 1]) => {
    const isSelf = targetMsg.fromAddress.toLowerCase() === userEmail.toLowerCase();
    const replyToAddr = isSelf ? targetMsg.to[0]?.address || '' : targetMsg.fromAddress;
    const ccAddrs = all
      ? [...targetMsg.to, ...targetMsg.cc]
          .map((r) => r.address)
          .filter((a) => a.toLowerCase() !== userEmail.toLowerCase() && a.toLowerCase() !== replyToAddr.toLowerCase())
      : [];
    const subj = targetMsg.subject.toLowerCase().startsWith('re:') ? targetMsg.subject : `Re: ${targetMsg.subject}`;
    const quote = `<br/><br/><blockquote style="border-left:2px solid #cbd5e1;padding-left:12px;color:#475569;">On ${new Date(
      targetMsg.createdAt
    ).toLocaleString()}, ${targetMsg.fromName || targetMsg.fromAddress} wrote:<br/>${targetMsg.bodyHtml}</blockquote>`;

    onCompose({
      to: replyToAddr,
      cc: ccAddrs.join(', '),
      subject: subj,
      bodyHtml: quote,
      inReplyTo: targetMsg.messageId,
      referencesHeader: targetMsg.referencesHeader
        ? `${targetMsg.referencesHeader} ${targetMsg.messageId}`
        : targetMsg.messageId,
      threadId: targetMsg.threadId,
    });
  };

  const openForward = (targetMsg: EmailDetail = messages[messages.length - 1]) => {
    const subj = targetMsg.subject.toLowerCase().startsWith('fwd:') ? targetMsg.subject : `Fwd: ${targetMsg.subject}`;
    const fwdBlock = `<br/><br/><div>---------- Forwarded message ---------<br/>From: ${targetMsg.fromName} &lt;${targetMsg.fromAddress}&gt;<br/>Subject: ${targetMsg.subject}<br/><br/>${targetMsg.bodyHtml}</div>`;
    onCompose({
      subject: subj,
      bodyHtml: fwdBlock,
    });
  };

  const runAiSummarize = async () => {
    setAiError(null);
    setAiLoading('summarize');
    try {
      const res = await apiFetch<{ summary: string; actionItems: string[] }>('/api/ai/summarize', {
        method: 'POST',
        body: JSON.stringify({ subject: email.subject, bodyText: email.bodyText }),
      });
      setAiSummary(res);
    } catch (err) {
      setAiError(err instanceof ApiError ? err.message : 'AI summary unavailable.');
    } finally {
      setAiLoading(null);
    }
  };

  const runAiSmartReply = async () => {
    setAiError(null);
    setAiLoading('reply');
    try {
      const res = await apiFetch<{ replies: string[] }>('/api/ai/smart-reply', {
        method: 'POST',
        body: JSON.stringify({
          subject: email.subject,
          bodyText: email.bodyText,
          senderName: email.fromName || email.fromAddress,
        }),
      });
      setSmartReplies(res.replies || []);
    } catch (err) {
      setAiError(err instanceof ApiError ? err.message : 'Smart replies unavailable.');
    } finally {
      setAiLoading(null);
    }
  };

  const runAiPhishingScan = async () => {
    setAiError(null);
    setAiLoading('analyze');
    try {
      const res = await apiFetch<{ phishingRisk: string; phishingReason: string; priority: string }>(
        '/api/ai/analyze',
        {
          method: 'POST',
          body: JSON.stringify({
            emailId: email.id,
            fromAddress: email.fromAddress,
            subject: email.subject,
            bodyText: email.bodyText,
          }),
        }
      );
      setPhishingInfo(res);
    } catch (err) {
      setAiError(err instanceof ApiError ? err.message : 'Phishing scan unavailable.');
    } finally {
      setAiLoading(null);
    }
  };

  const hasRemoteImages = useMemo(
    () => messages.some((m) => /<img[^>]+src=["']https?:\/\//i.test(m.bodyHtml || '')),
    [messages]
  );

  const prepareSandboxedDoc = (rawHtml: string) => {
    const processed = allowImages
      ? rawHtml
      : rawHtml.replace(/<img([^>]+)src=["']https?:\/\/[^"']+["']([^>]*)>/gi, '<span style="display:inline-block;padding:4px 8px;background:#f1f5f9;border-radius:4px;font-size:11px;color:#64748b;">[Remote image blocked]</span>');
    return `<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;padding:0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;font-size:14px;line-height:1.6;color:#0f172a;word-break:break-word;}a{color:#1d4ed8;}img{max-width:100%;height:auto;}blockquote{margin:8px 0;padding-left:12px;border-left:2px solid #cbd5e1;color:#475569;}</style></head><body>${processed}</body></html>`;
  };

  return (
    <div className="flex h-full flex-col bg-white dark:bg-slate-900 print-only-area">
      {/* Reader Toolbar */}
      <div className="no-print flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-2.5 dark:border-slate-800">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            <ArrowLeft className="h-4 w-4" /> Back
          </button>

          <button
            type="button"
            onClick={() => handleMoveFolder('archive')}
            className="rounded-lg p-2 text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
            title="Archive"
          >
            <Archive className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={handleReportSpam}
            className="rounded-lg p-2 text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
            title="Report Spam"
          >
            <ShieldAlert className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={handleDelete}
            className="rounded-lg p-2 text-slate-600 hover:bg-red-50 hover:text-red-600 dark:text-slate-300 dark:hover:bg-red-950"
            title="Delete"
          >
            <Trash2 className="h-4 w-4" />
          </button>

          <div className="relative">
            <button
              type="button"
              onClick={() => setShowSnoozeMenu(!showSnoozeMenu)}
              className="rounded-lg p-2 text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
              title="Snooze"
            >
              <Clock className="h-4 w-4" />
            </button>
            {showSnoozeMenu && (
              <div className="absolute left-0 top-full z-20 mt-1 w-44 rounded-xl border border-slate-200 bg-white p-1 shadow-lg dark:border-slate-700 dark:bg-slate-800">
                <button
                  type="button"
                  onClick={() => handleSnooze(3)}
                  className="w-full rounded-lg px-3 py-1.5 text-left text-xs hover:bg-slate-100 dark:hover:bg-slate-700"
                >
                  Later today (3 hours)
                </button>
                <button
                  type="button"
                  onClick={() => handleSnooze(24)}
                  className="w-full rounded-lg px-3 py-1.5 text-left text-xs hover:bg-slate-100 dark:hover:bg-slate-700"
                >
                  Tomorrow (24 hours)
                </button>
                <button
                  type="button"
                  onClick={() => handleSnooze(168)}
                  className="w-full rounded-lg px-3 py-1.5 text-left text-xs hover:bg-slate-100 dark:hover:bg-slate-700"
                >
                  Next week (7 days)
                </button>
              </div>
            )}
          </div>

          <div className="relative">
            <button
              type="button"
              onClick={() => setShowMoveMenu(!showMoveMenu)}
              className="rounded-lg p-2 text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
              title="Move to folder"
            >
              <FolderInput className="h-4 w-4" />
            </button>
            {showMoveMenu && (
              <div className="absolute left-0 top-full z-20 mt-1 max-h-56 w-48 overflow-y-auto rounded-xl border border-slate-200 bg-white p-1 shadow-lg dark:border-slate-700 dark:bg-slate-800">
                {folders
                  .filter((f) => !['starred', 'important', 'all', 'snoozed', 'scheduled'].includes(f.slug))
                  .map((f) => (
                    <button
                      key={f.slug}
                      type="button"
                      onClick={() => handleMoveFolder(f.slug)}
                      className="w-full rounded-lg px-3 py-1.5 text-left text-xs hover:bg-slate-100 dark:hover:bg-slate-700"
                    >
                      {f.name}
                    </button>
                  ))}
              </div>
            )}
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={handleToggleStar}
            className={`rounded-lg p-2 ${email.isStarred ? 'text-amber-500' : 'text-slate-400 hover:text-slate-700'}`}
            title="Star message"
          >
            <Star className={`h-4 w-4 ${email.isStarred ? 'fill-amber-400' : ''}`} />
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="rounded-lg p-2 text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
            title="Print email"
          >
            <Printer className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Scrollable Email Content */}
      <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-6">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white">{email.subject}</h1>
          <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
            <span>Folder: {email.folderSlug}</span>
            <span>·</span>
            <span
              className={`font-semibold ${
                email.deliveryStatus === 'delivered'
                  ? 'text-emerald-700 dark:text-emerald-400'
                  : email.deliveryStatus === 'sent_to_server' || email.deliveryStatus === 'sent'
                    ? 'text-blue-700 dark:text-blue-400'
                    : email.deliveryStatus === 'bounced' || email.deliveryStatus === 'failed' || email.deliveryStatus === 'partially_failed'
                      ? 'text-red-600 dark:text-red-400'
                      : 'text-slate-600 dark:text-slate-300'
              }`}
            >
              Status: {formatDeliveryStatusLabel(email.deliveryStatus)}
            </span>
            {email.aiPriority && (
              <>
                <span>·</span>
                <span>Category: {email.aiPriority}</span>
              </>
            )}
          </div>
          {email.spoofingWarning && (
            <div className="mt-2.5 flex items-center gap-2 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2 text-xs text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
              <ShieldAlert className="h-4 w-4 shrink-0 text-red-600" />
              <span>
                <strong>Security Warning:</strong> This message failed sender authentication or shows signs of spoofing ({email.authResultsSummary || 'unverified sender'}).
              </span>
            </div>
          )}
        </div>

        {hasRemoteImages && !allowImages && (
          <div className="no-print flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs text-slate-700 dark:border-slate-800 dark:bg-slate-800/50 dark:text-slate-300">
            <div className="flex items-center gap-2">
              <ImageOff className="h-4 w-4 text-slate-500" />
              <span>Remote images are blocked to protect your privacy.</span>
            </div>
            <button
              type="button"
              onClick={() => setAllowImages(true)}
              className="font-semibold text-blue-700 hover:underline dark:text-blue-400"
            >
              Show images
            </button>
          </div>
        )}

        {/* AI Smart Controls */}
        {settings.aiEnabled && (
          <div className="no-print rounded-xl border border-blue-100 bg-blue-50/40 p-3.5 space-y-3 dark:border-slate-800 dark:bg-slate-800/40">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-blue-800 dark:text-blue-300">
                <Sparkles className="h-3.5 w-3.5" /> AI Smart Assistant
              </span>
              <button
                type="button"
                disabled={aiLoading !== null}
                onClick={runAiSummarize}
                className="rounded-lg border border-blue-200 bg-white px-2.5 py-1 text-xs font-medium text-blue-700 hover:bg-blue-50 dark:border-slate-700 dark:bg-slate-900 dark:text-blue-300"
              >
                {aiLoading === 'summarize' ? 'Summarizing...' : 'Summarize Thread'}
              </button>
              <button
                type="button"
                disabled={aiLoading !== null}
                onClick={runAiSmartReply}
                className="rounded-lg border border-blue-200 bg-white px-2.5 py-1 text-xs font-medium text-blue-700 hover:bg-blue-50 dark:border-slate-700 dark:bg-slate-900 dark:text-blue-300"
              >
                {aiLoading === 'reply' ? 'Generating...' : 'Smart Replies'}
              </button>
              <button
                type="button"
                disabled={aiLoading !== null}
                onClick={runAiPhishingScan}
                className="rounded-lg border border-blue-200 bg-white px-2.5 py-1 text-xs font-medium text-blue-700 hover:bg-blue-50 dark:border-slate-700 dark:bg-slate-900 dark:text-blue-300"
              >
                {aiLoading === 'analyze' ? 'Scanning...' : 'Phishing & Priority Check'}
              </button>
            </div>

            {aiError && <p className="text-xs text-red-600 dark:text-red-400">{aiError}</p>}

            {aiSummary && (
              <div className="rounded-lg bg-white p-3 text-xs text-slate-700 border border-slate-200 dark:bg-slate-900 dark:border-slate-700 dark:text-slate-200">
                <p className="font-semibold text-slate-900 dark:text-white mb-1">Summary</p>
                <p>{aiSummary.summary}</p>
                {aiSummary.actionItems.length > 0 && (
                  <ul className="mt-2 list-disc pl-4 space-y-0.5 text-slate-600 dark:text-slate-300">
                    {aiSummary.actionItems.map((item, i) => (
                      <li key={i}>{item}</li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            {phishingInfo && (
              <div className="rounded-lg bg-white p-3 text-xs border border-slate-200 dark:bg-slate-900 dark:border-slate-700">
                <span className="font-semibold text-slate-900 dark:text-white">
                  Phishing Risk: {phishingInfo.phishingRisk.toUpperCase()} · Priority: {phishingInfo.priority}
                </span>
                <p className="mt-1 text-slate-600 dark:text-slate-300">{phishingInfo.phishingReason}</p>
              </div>
            )}

            {smartReplies.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {smartReplies.map((replyText, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() =>
                      onCompose({
                        to: email.fromAddress,
                        subject: email.subject.startsWith('Re:') ? email.subject : `Re: ${email.subject}`,
                        bodyHtml: `<p>${replyText}</p>`,
                        inReplyTo: email.messageId,
                        threadId: email.threadId,
                      })
                    }
                    className="rounded-lg border border-blue-200 bg-white px-3 py-1.5 text-xs text-left text-slate-700 hover:border-blue-400 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                  >
                    {replyText}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Thread Messages */}
        <div className="space-y-4">
          {messages.map((msg) => (
            <article
              key={msg.id}
              className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 dark:border-slate-800 dark:bg-slate-900"
            >
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 pb-3.5 dark:border-slate-800">
                <div className="flex items-start gap-3">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-blue-100 text-sm font-bold text-blue-800 dark:bg-blue-950 dark:text-blue-300">
                    {(msg.fromName || msg.fromAddress).slice(0, 1).toUpperCase()}
                  </div>
                  <div>
                    <div className="flex flex-wrap items-baseline gap-1.5">
                      <span className="text-sm font-semibold text-slate-900 dark:text-white">
                        {msg.fromName || msg.fromAddress}
                      </span>
                      <span className="text-xs font-mono text-slate-500 dark:text-slate-400">
                        &lt;{msg.fromAddress}&gt;
                      </span>
                    </div>
                    <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                      To: {msg.to.map((r) => r.address).join(', ') || 'undisclosed'}
                      {msg.cc.length > 0 && ` · CC: ${msg.cc.map((r) => r.address).join(', ')}`}
                    </div>
                  </div>
                </div>

                <div className="text-right text-xs text-slate-500 tabular-nums dark:text-slate-400">
                  <div>{new Date(msg.createdAt).toLocaleString()}</div>
                  {msg.direction === 'inbound' && msg.authResultsSummary && (
                    <div className="mt-0.5 text-[11px] text-slate-400" title={msg.authResultsSummary}>
                      SPF: {msg.spfResult || 'none'} · DKIM: {msg.dkimResult || 'none'} · DMARC: {msg.dmarcResult || 'none'}
                    </div>
                  )}
                  {msg.direction === 'outbound' && (
                    <div className="mt-0.5 text-[11px] font-medium text-slate-600 dark:text-slate-300">
                      {formatDeliveryStatusLabel(msg.deliveryStatus)}
                    </div>
                  )}
                </div>
              </div>

              {msg.direction === 'outbound' && msg.recipientsStatus && msg.recipientsStatus.length > 0 && (
                <div className="mt-3 rounded-xl border border-slate-100 bg-slate-50/70 px-3 py-2 text-[11px] text-slate-600 dark:border-slate-800 dark:bg-slate-800/40 dark:text-slate-300">
                  <div className="flex flex-wrap gap-x-4 gap-y-1">
                    {msg.recipientsStatus.map((rs, i) => (
                      <span key={`${rs.address}-${i}`}>
                        <span className="font-mono">{rs.address}</span>:{' '}
                        <strong
                          className={
                            rs.deliveryStatus === 'delivered'
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : rs.deliveryStatus === 'bounced' || rs.deliveryStatus === 'failed'
                                ? 'text-red-600 dark:text-red-400'
                                : 'text-blue-700 dark:text-blue-400'
                          }
                        >
                          {formatDeliveryStatusLabel(rs.deliveryStatus)}
                        </strong>
                        {(rs.smtpResponse || rs.errorMessage) && (
                          <span className="text-slate-400"> ({rs.errorMessage || rs.smtpResponse})</span>
                        )}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              <div className="mt-4">
                <iframe
                  title={`Email message ${msg.id}`}
                  sandbox="allow-popups allow-popups-to-escape-sandbox"
                  srcDoc={prepareSandboxedDoc(msg.bodyHtml || `<pre>${msg.bodyText}</pre>`)}
                  className="w-full min-h-[180px] border-0 bg-white rounded-lg"
                  onLoad={(e) => {
                    const iframe = e.currentTarget;
                    const doc = iframe.contentDocument;
                    if (doc?.body) {
                      iframe.style.height = `${Math.max(160, doc.body.scrollHeight + 24)}px`;
                    }
                  }}
                />
              </div>

              {msg.attachments && msg.attachments.filter((att) => !att.isInline).length > 0 && (
                <div className="mt-4 border-t border-slate-100 pt-3 dark:border-slate-800">
                  <p className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-slate-300">
                    <Paperclip className="h-3.5 w-3.5" /> Attachments ({msg.attachments.filter((att) => !att.isInline).length})
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {msg.attachments
                      .filter((att) => !att.isInline)
                      .map((att) => (
                        <a
                          key={att.id}
                          href={buildApiUrl(`/api/emails/${msg.id}/attachments/${att.id}`)}
                          download={att.filename}
                          className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-blue-50 hover:border-blue-200 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                        >
                          <FileText className="h-4 w-4 text-blue-600" />
                          <span className="max-w-[180px] truncate">{att.filename}</span>
                          <span className="text-slate-400 tabular-nums">{Math.ceil(att.sizeBytes / 1024)} KB</span>
                          <Download className="h-3.5 w-3.5 text-slate-400" />
                        </a>
                      ))}
                  </div>
                </div>
              )}

              <div className="no-print mt-4 flex flex-wrap gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => openReply(false, msg)}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  <Reply className="h-3.5 w-3.5" /> Reply
                </button>
                <button
                  type="button"
                  onClick={() => openReply(true, msg)}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  <ReplyAll className="h-3.5 w-3.5" /> Reply All
                </button>
                <button
                  type="button"
                  onClick={() => openForward(msg)}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  <Forward className="h-3.5 w-3.5" /> Forward
                </button>
              </div>
            </article>
          ))}
        </div>
      </div>
    </div>
  );
};
