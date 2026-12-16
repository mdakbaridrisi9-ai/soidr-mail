import React, { useEffect, useRef, useState } from 'react';
import {
  Ban,
  Download,
  Mail,
  Pencil,
  Plus,
  Search,
  ShieldCheck,
  Trash2,
  Upload,
  UserPlus,
  Users,
} from 'lucide-react';
import { apiFetch, ApiError, buildApiUrl } from '../lib/api.ts';
import type { ContactGroup, ContactItem } from '../types/mail.ts';

interface ContactsViewProps {
  contacts: ContactItem[];
  onRefresh: () => void;
  onComposeTo: (email: string) => void;
}

export const ContactsView: React.FC<ContactsViewProps> = ({ contacts, onRefresh, onComposeTo }) => {
  const [groups, setGroups] = useState<ContactGroup[]>([]);
  const [selectedGroupId, setSelectedGroupId] = useState<number | null>(null);
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<ContactItem | null>(null);
  const [showForm, setShowForm] = useState(false);

  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [company, setCompany] = useState('');
  const [notes, setNotes] = useState('');
  const [groupId, setGroupId] = useState<string>('');
  const [newGroupName, setNewGroupName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const csvInputRef = useRef<HTMLInputElement>(null);
  const vcfInputRef = useRef<HTMLInputElement>(null);

  const loadGroups = async () => {
    try {
      const res = await apiFetch<{ groups: ContactGroup[] }>('/api/contacts/groups');
      setGroups(res.groups);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    loadGroups();
  }, []);

  const openNew = () => {
    setEditing(null);
    setName('');
    setEmail('');
    setPhone('');
    setCompany('');
    setNotes('');
    setGroupId('');
    setShowForm(true);
    setError(null);
  };

  const openEdit = (c: ContactItem) => {
    setEditing(c);
    setName(c.name);
    setEmail(c.email);
    setPhone(c.phone);
    setCompany(c.company);
    setNotes(c.notes);
    setGroupId(c.groupId ? String(c.groupId) : '');
    setShowForm(true);
    setError(null);
  };

  const handleSaveContact = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      if (editing) {
        await apiFetch(`/api/contacts/${editing.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            name,
            email,
            phone,
            company,
            notes,
            groupId: groupId ? Number(groupId) : null,
          }),
        });
      } else {
        await apiFetch('/api/contacts', {
          method: 'POST',
          body: JSON.stringify({
            name,
            email,
            phone,
            company,
            notes,
            groupId: groupId ? Number(groupId) : null,
          }),
        });
      }
      setShowForm(false);
      onRefresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to save contact.');
    }
  };

  const handleDelete = async (id: number) => {
    await apiFetch(`/api/contacts/${id}`, { method: 'DELETE' });
    onRefresh();
  };

  const handleToggleBlock = async (c: ContactItem) => {
    await apiFetch('/api/contacts/block-sender', {
      method: 'POST',
      body: JSON.stringify({ email: c.email, name: c.name, blocked: !c.isBlocked }),
    });
    onRefresh();
  };

  const handleCreateGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newGroupName.trim()) return;
    try {
      await apiFetch('/api/contacts/groups', {
        method: 'POST',
        body: JSON.stringify({ name: newGroupName.trim() }),
      });
      setNewGroupName('');
      loadGroups();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to create group.');
    }
  };

  const handleImportFile = async (file: File | undefined, format: 'csv' | 'vcard') => {
    if (!file) return;
    const text = await file.text();
    try {
      const res = await apiFetch<{ imported: number }>(`/api/contacts/import/${format}`, {
        method: 'POST',
        body: JSON.stringify(format === 'csv' ? { csv: text } : { vcard: text }),
      });
      setNotice(`Imported ${res.imported} contact(s) from ${file.name}.`);
      onRefresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : `Failed to import ${format.toUpperCase()}.`);
    }
  };

  const filtered = contacts.filter((c) => {
    if (selectedGroupId && c.groupId !== selectedGroupId) return false;
    if (search.trim()) {
      const q = search.toLowerCase();
      return (
        c.name.toLowerCase().includes(q) ||
        c.email.toLowerCase().includes(q) ||
        c.company.toLowerCase().includes(q)
      );
    }
    return true;
  });

  return (
    <div className="h-full overflow-y-auto p-4 sm:p-6 space-y-6 bg-white dark:bg-slate-900">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900 dark:text-white">Contacts</h1>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Manage @idr.ir & external address book, groups, imports, and blocked senders
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={csvInputRef}
            type="file"
            accept=".csv,text/csv"
            className="hidden"
            onChange={(e) => handleImportFile(e.target.files?.[0], 'csv')}
          />
          <input
            ref={vcfInputRef}
            type="file"
            accept=".vcf,text/vcard"
            className="hidden"
            onChange={(e) => handleImportFile(e.target.files?.[0], 'vcard')}
          />
          <button
            type="button"
            onClick={() => csvInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200"
          >
            <Upload className="h-3.5 w-3.5" /> Import CSV
          </button>
          <a
            href={buildApiUrl('/api/contacts/export/csv')}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200"
          >
            <Download className="h-3.5 w-3.5" /> Export CSV
          </a>
          <button
            type="button"
            onClick={() => vcfInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200"
          >
            <Upload className="h-3.5 w-3.5" /> Import vCard
          </button>
          <a
            href={buildApiUrl('/api/contacts/export/vcard')}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200"
          >
            <Download className="h-3.5 w-3.5" /> Export vCard
          </a>
          <button
            type="button"
            onClick={openNew}
            className="inline-flex items-center gap-1.5 rounded-xl bg-blue-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-800"
          >
            <UserPlus className="h-3.5 w-3.5" /> Add Contact
          </button>
        </div>
      </div>

      {error && <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-700">{error}</div>}
      {notice && <div className="rounded-xl border border-blue-200 bg-blue-50 p-3 text-xs text-blue-800">{notice}</div>}

      <div className="grid grid-cols-1 lg:grid-cols-4 gap-6">
        <div className="space-y-4">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search contacts..."
              className="w-full rounded-xl border border-slate-200 bg-white pl-9 pr-3 py-2 text-sm focus:border-blue-600 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-white"
            />
          </div>

          <div className="rounded-2xl border border-slate-200 p-3 space-y-2 dark:border-slate-800">
            <div className="flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-300">
              <Users className="h-3.5 w-3.5 text-blue-600" /> Contact Groups
            </div>
            <button
              type="button"
              onClick={() => setSelectedGroupId(null)}
              className={`w-full rounded-lg px-2.5 py-1.5 text-left text-xs font-medium ${
                selectedGroupId === null
                  ? 'bg-blue-50 text-blue-700 dark:bg-blue-950 dark:text-blue-300'
                  : 'text-slate-600 hover:bg-slate-50 dark:text-slate-300 dark:hover:bg-slate-800'
              }`}
            >
              All Contacts ({contacts.length})
            </button>
            {groups.map((g) => (
              <button
                key={g.id}
                type="button"
                onClick={() => setSelectedGroupId(g.id)}
                className={`w-full rounded-lg px-2.5 py-1.5 text-left text-xs font-medium ${
                  selectedGroupId === g.id
                    ? 'bg-blue-50 text-blue-700 dark:bg-blue-950 dark:text-blue-300'
                    : 'text-slate-600 hover:bg-slate-50 dark:text-slate-300 dark:hover:bg-slate-800'
                }`}
              >
                {g.name}
              </button>
            ))}

            <form onSubmit={handleCreateGroup} className="pt-2 flex gap-1.5">
              <input
                type="text"
                value={newGroupName}
                onChange={(e) => setNewGroupName(e.target.value)}
                placeholder="New group..."
                className="min-w-0 flex-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-white"
              />
              <button
                type="submit"
                className="rounded-lg bg-slate-100 p-1.5 text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-200"
                title="Create group"
              >
                <Plus className="h-3.5 w-3.5" />
              </button>
            </form>
          </div>
        </div>

        <div className="lg:col-span-3 space-y-4">
          {showForm && (
            <form
              onSubmit={handleSaveContact}
              className="rounded-2xl border border-blue-200 bg-blue-50/30 p-4 space-y-3 dark:border-slate-700 dark:bg-slate-800/40"
            >
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                {editing ? 'Edit Contact' : 'New Contact'}
              </h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Full Name"
                  className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                />
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="Email Address"
                  className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                />
                <input
                  type="tel"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="Phone (optional)"
                  className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                />
                <input
                  type="text"
                  value={company}
                  onChange={(e) => setCompany(e.target.value)}
                  placeholder="Company (optional)"
                  className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                />
                <select
                  value={groupId}
                  onChange={(e) => setGroupId(e.target.value)}
                  className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                >
                  <option value="">No Group</option>
                  {groups.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name}
                    </option>
                  ))}
                </select>
                <input
                  type="text"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Notes"
                  className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                />
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowForm(false)}
                  className="rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-600 dark:border-slate-700 dark:text-slate-300"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="rounded-xl bg-blue-700 px-4 py-1.5 text-xs font-semibold text-white hover:bg-blue-800"
                >
                  Save Contact
                </button>
              </div>
            </form>
          )}

          {filtered.length === 0 ? (
            <div className="rounded-2xl border border-slate-200 p-10 text-center dark:border-slate-800">
              <p className="text-sm font-medium text-slate-700 dark:text-slate-300">No contacts found</p>
              <p className="mt-1 text-xs text-slate-500">Add a contact or import a CSV / vCard file.</p>
            </div>
          ) : (
            <div className="overflow-x-auto rounded-2xl border border-slate-200 dark:border-slate-800">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600 dark:border-slate-800 dark:bg-slate-800/50 dark:text-slate-300">
                  <tr>
                    <th className="px-4 py-3">Name</th>
                    <th className="px-4 py-3">Email</th>
                    <th className="px-4 py-3 hidden md:table-cell">Phone / Company</th>
                    <th className="px-4 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {filtered.map((c) => (
                    <tr key={c.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30">
                      <td className="px-4 py-3">
                        <div className="font-medium text-slate-900 dark:text-white">{c.name}</div>
                        <div className="text-xs text-slate-500">
                          {c.groupName || 'General'}
                          {c.isBlocked ? ' · Blocked' : ''}
                        </div>
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-slate-700 dark:text-slate-300">{c.email}</td>
                      <td className="px-4 py-3 hidden md:table-cell text-xs text-slate-600 dark:text-slate-400">
                        {[c.phone, c.company].filter(Boolean).join(' · ') || '—'}
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center justify-end gap-1">
                          <button
                            type="button"
                            onClick={() => onComposeTo(c.email)}
                            className="rounded-lg p-1.5 text-blue-700 hover:bg-blue-50 dark:text-blue-400 dark:hover:bg-blue-950"
                            title="Email contact"
                          >
                            <Mail className="h-4 w-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() => openEdit(c)}
                            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                            title="Edit"
                          >
                            <Pencil className="h-4 w-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleToggleBlock(c)}
                            className={`rounded-lg p-1.5 ${
                              c.isBlocked
                                ? 'text-emerald-600 hover:bg-emerald-50'
                                : 'text-amber-600 hover:bg-amber-50'
                            }`}
                            title={c.isBlocked ? 'Unblock sender' : 'Block sender'}
                          >
                            {c.isBlocked ? <ShieldCheck className="h-4 w-4" /> : <Ban className="h-4 w-4" />}
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDelete(c.id)}
                            className="rounded-lg p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600"
                            title="Delete"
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
      </div>
    </div>
  );
};
