import React, { useEffect, useState } from 'react';
import { Download, Eye, FileText, HardDrive, Trash2, X } from 'lucide-react';
import { apiFetch, buildApiUrl } from '../lib/api.ts';
import type { AttachmentMeta } from '../types/mail.ts';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export const StorageView: React.FC = () => {
  const [data, setData] = useState<{
    quotaBytes: number;
    emailBytes: number;
    attachmentBytes: number;
    usedBytes: number;
    attachments: AttachmentMeta[];
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [previewAtt, setPreviewAtt] = useState<AttachmentMeta | null>(null);

  const loadStorage = async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{
        quotaBytes: number;
        emailBytes: number;
        attachmentBytes: number;
        usedBytes: number;
        attachments: AttachmentMeta[];
      }>('/api/emails/storage');
      setData(res);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadStorage();
  }, []);

  const handleDeleteAttachment = async (emailId: number, attId: number) => {
    await apiFetch(`/api/emails/${emailId}/attachments/${attId}`, { method: 'DELETE' });
    loadStorage();
  };

  if (loading || !data) {
    return (
      <div className="p-6 text-sm text-slate-500 dark:text-slate-400">
        Loading mailbox storage metrics...
      </div>
    );
  }

  const availableBytes = Math.max(0, data.quotaBytes - data.usedBytes);
  const pct = Math.min(100, (data.usedBytes / data.quotaBytes) * 100);

  return (
    <div className="h-full overflow-y-auto p-4 sm:p-6 space-y-6 bg-white dark:bg-slate-900">
      <div>
        <h1 className="text-xl font-bold text-slate-900 dark:text-white">Storage & Attachments</h1>
        <p className="text-xs text-slate-500 dark:text-slate-400">
          Real-time quota usage across messages and file attachments
        </p>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-2xl border border-slate-200 p-4 dark:border-slate-800">
          <div className="text-xs text-slate-500">Total Quota</div>
          <div className="mt-1 text-xl font-bold tabular-nums text-slate-900 dark:text-white">
            {formatBytes(data.quotaBytes)}
          </div>
        </div>
        <div className="rounded-2xl border border-slate-200 p-4 dark:border-slate-800">
          <div className="text-xs text-slate-500">Used Storage</div>
          <div className="mt-1 text-xl font-bold tabular-nums text-blue-700 dark:text-blue-400">
            {formatBytes(data.usedBytes)}
          </div>
        </div>
        <div className="rounded-2xl border border-slate-200 p-4 dark:border-slate-800">
          <div className="text-xs text-slate-500">Available Storage</div>
          <div className="mt-1 text-xl font-bold tabular-nums text-emerald-700 dark:text-emerald-400">
            {formatBytes(availableBytes)}
          </div>
        </div>
        <div className="rounded-2xl border border-slate-200 p-4 dark:border-slate-800">
          <div className="text-xs text-slate-500">Email / Attachment Split</div>
          <div className="mt-1 text-sm font-semibold tabular-nums text-slate-900 dark:text-white">
            {formatBytes(data.emailBytes)} · {formatBytes(data.attachmentBytes)}
          </div>
        </div>
      </div>

      <div className="rounded-2xl border border-slate-200 p-4 dark:border-slate-800">
        <div className="flex items-center justify-between text-xs font-medium text-slate-700 dark:text-slate-300 mb-2">
          <span className="inline-flex items-center gap-1.5">
            <HardDrive className="h-4 w-4 text-blue-600" /> Mailbox Capacity
          </span>
          <span className="tabular-nums">{pct.toFixed(2)}% used</span>
        </div>
        <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
          <div className="h-full rounded-full bg-blue-700 transition-all" style={{ width: `${Math.max(1, pct)}%` }} />
        </div>
      </div>

      <div>
        <h2 className="text-sm font-semibold text-slate-900 dark:text-white mb-3">
          Stored Attachments ({data.attachments.length})
        </h2>

        {data.attachments.length === 0 ? (
          <div className="rounded-2xl border border-slate-200 p-8 text-center text-xs text-slate-500 dark:border-slate-800">
            No file attachments stored in your mailbox yet.
          </div>
        ) : (
          <div className="overflow-x-auto rounded-2xl border border-slate-200 dark:border-slate-800">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600 dark:border-slate-800 dark:bg-slate-800/50 dark:text-slate-300">
                <tr>
                  <th className="px-4 py-3">File Name</th>
                  <th className="px-4 py-3">Email Subject</th>
                  <th className="px-4 py-3">Size</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {data.attachments.map((att) => (
                  <tr key={att.id} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/30">
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2">
                        <FileText className="h-4 w-4 text-blue-600 shrink-0" />
                        <span className="font-medium text-slate-900 dark:text-white truncate max-w-[200px]">
                          {att.filename}
                        </span>
                      </div>
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-600 dark:text-slate-400 truncate max-w-[220px]">
                      {att.subject || '(No Subject)'}
                    </td>
                    <td className="px-4 py-3 text-xs tabular-nums text-slate-600 dark:text-slate-400">
                      {formatBytes(att.sizeBytes)}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex justify-end gap-1">
                        {(att.contentType.startsWith('image/') || att.contentType === 'application/pdf' || att.contentType.startsWith('text/')) && (
                          <button
                            type="button"
                            onClick={() => setPreviewAtt(att)}
                            className="rounded-lg p-1.5 text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
                            title="Preview file"
                          >
                            <Eye className="h-4 w-4" />
                          </button>
                        )}
                        <a
                          href={buildApiUrl(`/api/emails/${att.emailId}/attachments/${att.id}`)}
                          download={att.filename}
                          className="rounded-lg p-1.5 text-blue-700 hover:bg-blue-50 dark:text-blue-400 dark:hover:bg-blue-950"
                          title="Download"
                        >
                          <Download className="h-4 w-4" />
                        </a>
                        <button
                          type="button"
                          onClick={() => att.emailId && handleDeleteAttachment(att.emailId, att.id)}
                          className="rounded-lg p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600"
                          title="Delete attachment"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {previewAtt && previewAtt.emailId && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4">
          <div className="w-full max-w-3xl rounded-2xl bg-white p-4 shadow-2xl dark:bg-slate-900">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3 dark:border-slate-800">
              <span className="text-sm font-semibold text-slate-900 dark:text-white">{previewAtt.filename}</span>
              <button
                type="button"
                onClick={() => setPreviewAtt(null)}
                className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="mt-4 max-h-[70vh] overflow-auto flex justify-center">
              {previewAtt.contentType.startsWith('image/') ? (
                <img
                  src={buildApiUrl(`/api/emails/${previewAtt.emailId}/attachments/${previewAtt.id}?inline=1`)}
                  alt={previewAtt.filename}
                  className="max-h-[65vh] rounded-lg object-contain"
                />
              ) : (
                <iframe
                  title={previewAtt.filename}
                  src={buildApiUrl(`/api/emails/${previewAtt.emailId}/attachments/${previewAtt.id}?inline=1`)}
                  className="h-[65vh] w-full rounded-lg border border-slate-200"
                />
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
