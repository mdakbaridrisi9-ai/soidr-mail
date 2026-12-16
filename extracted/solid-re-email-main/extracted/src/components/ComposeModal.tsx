import React, { useEffect, useRef, useState } from 'react';
import {
  Bold,
  CalendarClock,
  FileText,
  Italic,
  Languages,
  List,
  Minimize2,
  Maximize2,
  Paperclip,
  Send,
  Sparkles,
  Trash2,
  Underline,
  Wand2,
  X,
} from 'lucide-react';
import { apiFetch, ApiError } from '../lib/api.ts';
import type { ContactItem, UserSettings } from '../types/mail.ts';

export interface ComposeInitialData {
  draftId?: number;
  to?: string;
  cc?: string;
  bcc?: string;
  subject?: string;
  bodyHtml?: string;
  inReplyTo?: string | null;
  referencesHeader?: string | null;
  threadId?: string | null;
}

interface AttachmentDraft {
  filename: string;
  contentType: string;
  sizeBytes: number;
  contentBase64: string;
}

interface ComposeModalProps {
  open: boolean;
  initialData?: ComposeInitialData | null;
  settings: UserSettings;
  contacts: ContactItem[];
  isOnline: boolean;
  onClose: () => void;
  onSent: (result: { id: number; undoUntil: string | null; scheduled: boolean }) => void;
  onDraftSaved: () => void;
}

export const ComposeModal: React.FC<ComposeModalProps> = ({
  open,
  initialData,
  settings,
  contacts,
  isOnline,
  onClose,
  onSent,
  onDraftSaved,
}) => {
  const [draftId, setDraftId] = useState<number | undefined>(initialData?.draftId);
  const [toField, setToField] = useState(initialData?.to || '');
  const [ccField, setCcField] = useState(initialData?.cc || '');
  const [bccField, setBccField] = useState(initialData?.bcc || '');
  const [showCcBcc, setShowCcBcc] = useState(Boolean(initialData?.cc || initialData?.bcc));
  const [subject, setSubject] = useState(initialData?.subject || '');
  const [attachments, setAttachments] = useState<AttachmentDraft[]>([]);
  const [scheduledAt, setScheduledAt] = useState('');
  const [showSchedule, setShowSchedule] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [sending, setSending] = useState(false);
  const [savingDraft, setSavingDraft] = useState(false);
  const [draftStatus, setDraftStatus] = useState('');
  const [error, setError] = useState<string | null>(null);

  // AI Writing Assist state
  const [showAiPanel, setShowAiPanel] = useState(false);
  const [aiPrompt, setAiPrompt] = useState('');
  const [aiLanguage, setAiLanguage] = useState('Hindi');
  const [aiTone, setAiTone] = useState('professional');
  const [aiLoading, setAiLoading] = useState(false);

  const editorRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setDraftId(initialData?.draftId);
    setToField(initialData?.to || '');
    setCcField(initialData?.cc || '');
    setBccField(initialData?.bcc || '');
    setShowCcBcc(Boolean(initialData?.cc || initialData?.bcc));
    setSubject(initialData?.subject || '');
    setAttachments([]);
    setScheduledAt('');
    setShowSchedule(false);
    setError(null);
    setDraftStatus('');

    if (editorRef.current) {
      const sigBlock =
        !initialData?.draftId && settings.signature.trim()
          ? `<br/><br/><div data-soidr-sig="1" style="color:#475569;font-size:13px;">${settings.signature.replace(/\n/g, '<br/>')}</div>`
          : '';
      editorRef.current.innerHTML = (initialData?.bodyHtml || '') + sigBlock;
    }
  }, [open, initialData, settings.signature]);

  if (!open) return null;

  const parseAddressList = (raw: string) =>
    raw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((address) => ({ address }));

  const handleSaveDraft = async (silent = false) => {
    const bodyHtml = editorRef.current?.innerHTML || '';
    const bodyText = editorRef.current?.innerText || '';

    if (!isOnline) {
      const offlineKey = 'soidr_offline_drafts';
      const existing = JSON.parse(localStorage.getItem(offlineKey) || '[]') as Array<Record<string, unknown>>;
      existing.unshift({
        to: toField,
        cc: ccField,
        bcc: bccField,
        subject,
        bodyHtml,
        savedAt: new Date().toISOString(),
      });
      localStorage.setItem(offlineKey, JSON.stringify(existing.slice(0, 10)));
      setDraftStatus('Saved offline to device');
      return;
    }

    if (!silent) setSavingDraft(true);
    try {
      const res = await apiFetch<{ draftId: number }>('/api/emails/draft', {
        method: 'POST',
        body: JSON.stringify({
          draftId,
          to: parseAddressList(toField),
          cc: parseAddressList(ccField),
          bcc: parseAddressList(bccField),
          subject,
          bodyHtml,
          bodyText,
          inReplyTo: initialData?.inReplyTo || null,
          threadId: initialData?.threadId || null,
        }),
      });
      setDraftId(res.draftId);
      setDraftStatus('Draft saved');
      onDraftSaved();
    } catch (err) {
      if (!silent) {
        setError(err instanceof ApiError ? err.message : 'Failed to save draft.');
      }
    } finally {
      if (!silent) setSavingDraft(false);
    }
  };

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!isOnline) {
      setError('You are offline. Emails cannot be sent without an internet connection. Save as draft instead.');
      return;
    }

    const toList = parseAddressList(toField);
    if (toList.length === 0) {
      setError('Please enter at least one recipient in the To field.');
      return;
    }

    setSending(true);
    try {
      const bodyHtml = editorRef.current?.innerHTML || '';
      const bodyText = editorRef.current?.innerText || '';
      const res = await apiFetch<{ id: number; undoUntil: string | null; status: string }>('/api/emails/send', {
        method: 'POST',
        body: JSON.stringify({
          draftId,
          to: toList,
          cc: parseAddressList(ccField),
          bcc: parseAddressList(bccField),
          subject: subject || '(No Subject)',
          bodyHtml,
          bodyText,
          inReplyTo: initialData?.inReplyTo || null,
          referencesHeader: initialData?.referencesHeader || null,
          threadId: initialData?.threadId || null,
          attachments,
          scheduledAt: showSchedule && scheduledAt ? new Date(scheduledAt).toISOString() : null,
        }),
      });
      onSent({
        id: res.id,
        undoUntil: res.undoUntil,
        scheduled: res.status === 'scheduled',
      });
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to send email.');
    } finally {
      setSending(false);
    }
  };

  const handleFilesSelected = async (files: FileList | null) => {
    if (!files) return;
    const loaded: AttachmentDraft[] = [];
    for (const file of Array.from(files)) {
      if (file.size > 10 * 1024 * 1024) {
        setError(`Attachment "${file.name}" exceeds the 10 MB limit.`);
        continue;
      }
      const base64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          const result = String(reader.result || '');
          const commaIdx = result.indexOf(',');
          resolve(commaIdx !== -1 ? result.slice(commaIdx + 1) : result);
        };
        reader.onerror = reject;
        reader.readAsDataURL(file);
      });
      loaded.push({
        filename: file.name,
        contentType: file.type || 'application/octet-stream',
        sizeBytes: file.size,
        contentBase64: base64,
      });
    }
    setAttachments((prev) => [...prev, ...loaded]);
  };

  const execFormat = (cmd: string, value?: string) => {
    editorRef.current?.focus();
    document.execCommand(cmd, false, value);
  };

  const runAiAssist = async (action: 'grammar' | 'write' | 'translate' | 'tone') => {
    setError(null);
    setAiLoading(true);
    try {
      const currentText = editorRef.current?.innerText || '';
      const res = await apiFetch<{ text: string }>('/api/ai/assist', {
        method: 'POST',
        body: JSON.stringify({
          action,
          text: currentText,
          subject,
          prompt: aiPrompt,
          targetLanguage: aiLanguage,
          tone: aiTone,
        }),
      });
      if (editorRef.current && res.text) {
        editorRef.current.innerHTML = res.text
          .split('\n')
          .map((line) => `<p>${line.replace(/</g, '&lt;').replace(/>/g, '&gt;') || '<br/>'}</p>`)
          .join('');
      }
      setShowAiPanel(false);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'AI assistant request failed.');
    } finally {
      setAiLoading(false);
    }
  };

  const toQuery = toField.split(',').pop()?.trim().toLowerCase() || '';
  const suggestedContacts =
    toQuery.length >= 1
      ? contacts
          .filter(
            (c) =>
              !c.isBlocked &&
              (c.name.toLowerCase().includes(toQuery) || c.email.toLowerCase().includes(toQuery))
          )
          .slice(0, 4)
      : [];

  const applySuggestedContact = (email: string) => {
    const parts = toField.split(',');
    parts[parts.length - 1] = ` ${email}`;
    setToField(parts.join(',').replace(/^,\s*/, '').trim() + ', ');
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center sm:p-4 bg-slate-900/40"
      role="dialog"
      aria-modal="true"
      aria-label="Compose Email"
    >
      <form
        onSubmit={handleSend}
        className={`flex flex-col bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden transition-all ${
          expanded
            ? 'w-full h-full sm:max-w-5xl sm:h-[90vh] sm:rounded-2xl'
            : 'w-full h-[92vh] sm:h-auto sm:max-h-[88vh] sm:max-w-2xl sm:rounded-2xl'
        }`}
      >
        <div className="flex items-center justify-between gap-3 bg-blue-700 px-4 py-3 text-white">
          <div className="flex items-center gap-2 min-w-0">
            <span className="font-display font-semibold text-sm truncate">New Message</span>
            {draftStatus && <span className="text-xs text-blue-100">{draftStatus}</span>}
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setExpanded(!expanded)}
              className="hidden sm:inline-flex rounded-lg p-1.5 hover:bg-blue-600"
              aria-label={expanded ? 'Restore size' : 'Expand composer'}
            >
              {expanded ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1.5 hover:bg-blue-600"
              aria-label="Close composer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {error && (
          <div className="bg-red-50 border-b border-red-200 px-4 py-2 text-xs text-red-700 dark:bg-red-950/40 dark:border-red-900 dark:text-red-300">
            {error}
          </div>
        )}

        <div className="divide-y divide-slate-100 dark:divide-slate-800 px-4">
          <div className="relative flex items-center gap-2 py-2">
            <span className="w-12 text-xs font-medium text-slate-500">To</span>
            <input
              type="text"
              value={toField}
              onChange={(e) => setToField(e.target.value)}
              placeholder="recipient@idr.ir, example@gmail.com"
              className="min-w-0 flex-1 bg-transparent text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none dark:text-white"
            />
            <button
              type="button"
              onClick={() => setShowCcBcc(!showCcBcc)}
              className="text-xs font-medium text-blue-700 hover:underline dark:text-blue-400"
            >
              CC/BCC
            </button>
            {suggestedContacts.length > 0 && (
              <div className="absolute left-12 top-full z-20 w-72 rounded-xl border border-slate-200 bg-white shadow-lg dark:border-slate-700 dark:bg-slate-800">
                {suggestedContacts.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => applySuggestedContact(c.email)}
                    className="flex w-full items-center justify-between px-3 py-2 text-left text-xs hover:bg-blue-50 dark:hover:bg-slate-700"
                  >
                    <span className="font-medium text-slate-900 dark:text-white">{c.name}</span>
                    <span className="font-mono text-slate-500 dark:text-slate-400">{c.email}</span>
                  </button>
                ))}
              </div>
            )}
          </div>

          {showCcBcc && (
            <>
              <div className="flex items-center gap-2 py-2">
                <span className="w-12 text-xs font-medium text-slate-500">CC</span>
                <input
                  type="text"
                  value={ccField}
                  onChange={(e) => setCcField(e.target.value)}
                  placeholder="cc@example.com"
                  className="min-w-0 flex-1 bg-transparent text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none dark:text-white"
                />
              </div>
              <div className="flex items-center gap-2 py-2">
                <span className="w-12 text-xs font-medium text-slate-500">BCC</span>
                <input
                  type="text"
                  value={bccField}
                  onChange={(e) => setBccField(e.target.value)}
                  placeholder="bcc@example.com"
                  className="min-w-0 flex-1 bg-transparent text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none dark:text-white"
                />
              </div>
            </>
          )}

          <div className="flex items-center gap-2 py-2">
            <span className="w-12 text-xs font-medium text-slate-500">Subject</span>
            <input
              type="text"
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              placeholder="Email subject"
              className="min-w-0 flex-1 bg-transparent text-sm font-medium text-slate-900 placeholder:text-slate-400 focus:outline-none dark:text-white"
            />
          </div>
        </div>

        {/* Rich Text Toolbar */}
        <div className="flex flex-wrap items-center gap-1 border-y border-slate-100 bg-slate-50/70 px-3 py-1.5 dark:border-slate-800 dark:bg-slate-800/40">
          <button
            type="button"
            onClick={() => execFormat('bold')}
            className="rounded p-1.5 text-slate-600 hover:bg-slate-200/70 dark:text-slate-300 dark:hover:bg-slate-700"
            title="Bold"
          >
            <Bold className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => execFormat('italic')}
            className="rounded p-1.5 text-slate-600 hover:bg-slate-200/70 dark:text-slate-300 dark:hover:bg-slate-700"
            title="Italic"
          >
            <Italic className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => execFormat('underline')}
            className="rounded p-1.5 text-slate-600 hover:bg-slate-200/70 dark:text-slate-300 dark:hover:bg-slate-700"
            title="Underline"
          >
            <Underline className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => execFormat('insertUnorderedList')}
            className="rounded p-1.5 text-slate-600 hover:bg-slate-200/70 dark:text-slate-300 dark:hover:bg-slate-700"
            title="Bullet List"
          >
            <List className="h-3.5 w-3.5" />
          </button>

          {settings.aiEnabled && (
            <button
              type="button"
              onClick={() => setShowAiPanel(!showAiPanel)}
              className="ml-auto inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1 text-xs font-medium text-blue-700 hover:bg-blue-100 dark:border-blue-800 dark:bg-blue-950/60 dark:text-blue-300"
            >
              <Sparkles className="h-3.5 w-3.5" /> AI Writing Tools
            </button>
          )}
        </div>

        {showAiPanel && settings.aiEnabled && (
          <div className="border-b border-blue-100 bg-blue-50/50 p-3 space-y-2.5 dark:border-slate-800 dark:bg-slate-800/60">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={aiLoading}
                onClick={() => runAiAssist('grammar')}
                className="inline-flex items-center gap-1 rounded-lg bg-white border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:bg-slate-900 dark:border-slate-700 dark:text-slate-200"
              >
                <Wand2 className="h-3 w-3 text-blue-600" /> Fix Grammar
              </button>

              <div className="inline-flex items-center gap-1">
                <select
                  value={aiTone}
                  onChange={(e) => setAiTone(e.target.value)}
                  className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                >
                  <option value="professional">Professional</option>
                  <option value="friendly">Friendly</option>
                  <option value="concise">Concise</option>
                  <option value="formal">Formal</option>
                </select>
                <button
                  type="button"
                  disabled={aiLoading}
                  onClick={() => runAiAssist('tone')}
                  className="rounded-lg bg-white border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:bg-slate-900 dark:border-slate-700 dark:text-slate-200"
                >
                  Adjust Tone
                </button>
              </div>

              <div className="inline-flex items-center gap-1">
                <select
                  value={aiLanguage}
                  onChange={(e) => setAiLanguage(e.target.value)}
                  className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                >
                  <option value="Hindi">Hindi</option>
                  <option value="English">English</option>
                  <option value="Spanish">Spanish</option>
                  <option value="French">French</option>
                  <option value="Arabic">Arabic</option>
                </select>
                <button
                  type="button"
                  disabled={aiLoading}
                  onClick={() => runAiAssist('translate')}
                  className="inline-flex items-center gap-1 rounded-lg bg-white border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:bg-slate-900 dark:border-slate-700 dark:text-slate-200"
                >
                  <Languages className="h-3 w-3 text-blue-600" /> Translate
                </button>
              </div>
            </div>

            <div className="flex gap-2">
              <input
                type="text"
                value={aiPrompt}
                onChange={(e) => setAiPrompt(e.target.value)}
                placeholder="Describe what you want to write (e.g., polite project status follow-up)..."
                className="flex-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs focus:border-blue-600 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-white"
              />
              <button
                type="button"
                disabled={aiLoading || !aiPrompt.trim()}
                onClick={() => runAiAssist('write')}
                className="rounded-lg bg-blue-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-50"
              >
                {aiLoading ? 'Working...' : 'Draft Email'}
              </button>
            </div>
          </div>
        )}

        {/* Editor Body */}
        <div
          ref={editorRef}
          contentEditable
          suppressContentEditableWarning
          onBlur={() => {
            if (subject || toField || (editorRef.current?.innerText.trim() || '')) {
              handleSaveDraft(true);
            }
          }}
          className="flex-1 min-h-[220px] max-h-[420px] overflow-y-auto p-4 text-sm text-slate-800 focus:outline-none dark:text-slate-100"
        />

        {/* Attachments list */}
        {attachments.length > 0 && (
          <div className="flex flex-wrap gap-2 border-t border-slate-100 px-4 py-2 dark:border-slate-800">
            {attachments.map((att, idx) => (
              <div
                key={`${att.filename}-${idx}`}
                className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
              >
                <FileText className="h-3.5 w-3.5 text-blue-600" />
                <span className="max-w-[160px] truncate">{att.filename}</span>
                <span className="text-slate-400 tabular-nums">{Math.ceil(att.sizeBytes / 1024)} KB</span>
                <button
                  type="button"
                  onClick={() => setAttachments((prev) => prev.filter((_, i) => i !== idx))}
                  className="text-slate-400 hover:text-red-600"
                  aria-label="Remove attachment"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}

        {showSchedule && (
          <div className="flex items-center gap-2 border-t border-slate-100 bg-slate-50 px-4 py-2 dark:border-slate-800 dark:bg-slate-800/50">
            <CalendarClock className="h-4 w-4 text-blue-600" />
            <span className="text-xs font-medium text-slate-700 dark:text-slate-300">Schedule send for:</span>
            <input
              type="datetime-local"
              value={scheduledAt}
              onChange={(e) => setScheduledAt(e.target.value)}
              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs dark:border-slate-700 dark:bg-slate-900 dark:text-white"
            />
          </div>
        )}

        {/* Footer actions */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 px-4 py-3 dark:border-slate-800">
          <div className="flex items-center gap-2">
            <button
              type="submit"
              disabled={sending}
              className="inline-flex items-center gap-2 rounded-xl bg-blue-700 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-60 transition-colors"
            >
              <Send className="h-4 w-4" />
              <span>{sending ? 'Sending...' : showSchedule && scheduledAt ? 'Schedule Send' : 'Send'}</span>
            </button>

            <button
              type="button"
              onClick={() => handleSaveDraft(false)}
              disabled={savingDraft}
              className="rounded-xl border border-slate-200 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              {savingDraft ? 'Saving...' : 'Save Draft'}
            </button>
          </div>

          <div className="flex items-center gap-1.5">
            <input
              ref={fileInputRef}
              type="file"
              multiple
              className="hidden"
              onChange={(e) => handleFilesSelected(e.target.files)}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 hover:text-slate-800 dark:text-slate-400 dark:hover:bg-slate-800"
              title="Attach files"
            >
              <Paperclip className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => setShowSchedule(!showSchedule)}
              className={`rounded-lg p-2 transition-colors ${
                showSchedule
                  ? 'bg-blue-50 text-blue-700 dark:bg-blue-950 dark:text-blue-300'
                  : 'text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800'
              }`}
              title="Schedule send"
            >
              <CalendarClock className="h-4 w-4" />
            </button>
          </div>
        </div>
      </form>
    </div>
  );
};
