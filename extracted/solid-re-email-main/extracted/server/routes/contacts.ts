import { Router } from 'express';
import { db, toBool } from '../db.ts';
import { type AuthenticatedRequest, requireAuth } from '../middleware/auth.ts';
import { isValidEmailAddress } from '../security.ts';

const router = Router();
router.use(requireAuth);

router.get('/groups', async (req: AuthenticatedRequest, res) => {
  try {
    const groups = await db.query<{ id: number; name: string; created_at: string }>(
      'SELECT id, name, created_at FROM contact_groups WHERE user_id = $1 ORDER BY name ASC',
      [req.auth!.userId]
    );
    res.json({ groups: groups.rows.map((g) => ({ ...g, id: Number(g.id) })) });
  } catch (err) {
    console.error('Contact groups error:', err);
    res.status(500).json({ error: 'Failed to load contact groups.' });
  }
});

router.post('/groups', async (req: AuthenticatedRequest, res) => {
  const { name } = (req.body || {}) as { name?: string };
  if (!name || !name.trim()) {
    res.status(400).json({ error: 'Group name is required.' });
    return;
  }
  try {
    const ins = await db.query<{ id: number; name: string }>(
      'INSERT INTO contact_groups (user_id, name) VALUES ($1, $2) RETURNING id, name',
      [req.auth!.userId, name.trim()]
    );
    res.status(201).json({ group: { ...ins.rows[0], id: Number(ins.rows[0].id) } });
  } catch (err) {
    console.error('Create group error:', err);
    res.status(409).json({ error: 'Contact group already exists or could not be created.' });
  }
});

router.delete('/groups/:id', async (req: AuthenticatedRequest, res) => {
  try {
    await db.query('DELETE FROM contact_groups WHERE id = $1 AND user_id = $2', [
      Number(req.params.id),
      req.auth!.userId,
    ]);
    res.json({ ok: true });
  } catch (err) {
    console.error('Delete group error:', err);
    res.status(500).json({ error: 'Failed to delete group.' });
  }
});

router.get('/', async (req: AuthenticatedRequest, res) => {
  const search = String(req.query.q || '').trim().toLowerCase();
  const groupId = req.query.groupId ? Number(req.query.groupId) : null;

  try {
    const params: unknown[] = [req.auth!.userId];
    let where = 'c.user_id = $1';
    if (groupId) {
      params.push(groupId);
      where += ` AND c.group_id = $${params.length}`;
    }
    if (search) {
      params.push(`%${search}%`);
      const p = `$${params.length}`;
      where += ` AND (LOWER(c.name) LIKE ${p} OR LOWER(c.email) LIKE ${p} OR LOWER(c.company) LIKE ${p})`;
    }

    const rows = await db.query<{
      id: number;
      group_id: number | null;
      group_name: string | null;
      name: string;
      email: string;
      phone: string;
      company: string;
      notes: string;
      is_blocked: unknown;
      created_at: string;
    }>(
      `SELECT c.id, c.group_id, g.name AS group_name, c.name, c.email, c.phone, c.company, c.notes, c.is_blocked, c.created_at
       FROM contacts c
       LEFT JOIN contact_groups g ON g.id = c.group_id
       WHERE ${where}
       ORDER BY c.name ASC`,
      params
    );

    res.json({
      contacts: rows.rows.map((c) => ({
        id: Number(c.id),
        groupId: c.group_id ? Number(c.group_id) : null,
        groupName: c.group_name,
        name: c.name,
        email: c.email,
        phone: c.phone,
        company: c.company,
        notes: c.notes,
        isBlocked: toBool(c.is_blocked),
        createdAt: c.created_at,
      })),
    });
  } catch (err) {
    console.error('Contacts list error:', err);
    res.status(500).json({ error: 'Failed to fetch contacts.' });
  }
});

router.post('/', async (req: AuthenticatedRequest, res) => {
  const { name, email, phone, company, notes, groupId } = (req.body || {}) as {
    name?: string;
    email?: string;
    phone?: string;
    company?: string;
    notes?: string;
    groupId?: number | null;
  };

  if (!name?.trim() || !email?.trim() || !isValidEmailAddress(email)) {
    res.status(400).json({ error: 'Valid contact name and email address are required.' });
    return;
  }

  try {
    const ins = await db.query<{ id: number }>(
      `INSERT INTO contacts (user_id, group_id, name, email, phone, company, notes)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
      [
        req.auth!.userId,
        groupId || null,
        name.trim(),
        email.trim().toLowerCase(),
        (phone || '').trim(),
        (company || '').trim(),
        (notes || '').trim(),
      ]
    );
    res.status(201).json({ id: Number(ins.rows[0].id) });
  } catch (err) {
    console.error('Create contact error:', err);
    res.status(500).json({ error: 'Failed to create contact.' });
  }
});

router.patch('/:id', async (req: AuthenticatedRequest, res) => {
  const id = Number(req.params.id);
  const { name, email, phone, company, notes, groupId, isBlocked } = (req.body || {}) as {
    name?: string;
    email?: string;
    phone?: string;
    company?: string;
    notes?: string;
    groupId?: number | null;
    isBlocked?: boolean;
  };

  if (email !== undefined && !isValidEmailAddress(email)) {
    res.status(400).json({ error: 'Invalid email address.' });
    return;
  }

  try {
    const existing = await db.query<{ id: number }>('SELECT id FROM contacts WHERE id = $1 AND user_id = $2', [
      id,
      req.auth!.userId,
    ]);
    if (existing.rows.length === 0) {
      res.status(404).json({ error: 'Contact not found.' });
      return;
    }

    await db.query(
      `UPDATE contacts
       SET name = COALESCE($1, name),
           email = COALESCE($2, email),
           phone = COALESCE($3, phone),
           company = COALESCE($4, company),
           notes = COALESCE($5, notes),
           group_id = $6,
           is_blocked = COALESCE($7, is_blocked),
           updated_at = $8
       WHERE id = $9 AND user_id = $10`,
      [
        name?.trim() ?? null,
        email?.trim().toLowerCase() ?? null,
        phone?.trim() ?? null,
        company?.trim() ?? null,
        notes?.trim() ?? null,
        groupId === undefined ? null : groupId,
        isBlocked === undefined ? null : isBlocked,
        new Date().toISOString(),
        id,
        req.auth!.userId,
      ]
    );
    res.json({ ok: true });
  } catch (err) {
    console.error('Update contact error:', err);
    res.status(500).json({ error: 'Failed to update contact.' });
  }
});

router.delete('/:id', async (req: AuthenticatedRequest, res) => {
  try {
    await db.query('DELETE FROM contacts WHERE id = $1 AND user_id = $2', [
      Number(req.params.id),
      req.auth!.userId,
    ]);
    res.json({ ok: true });
  } catch (err) {
    console.error('Delete contact error:', err);
    res.status(500).json({ error: 'Failed to delete contact.' });
  }
});

router.post('/block-sender', async (req: AuthenticatedRequest, res) => {
  const { email, name, blocked } = (req.body || {}) as { email?: string; name?: string; blocked?: boolean };
  if (!email || !isValidEmailAddress(email)) {
    res.status(400).json({ error: 'Valid sender email address is required.' });
    return;
  }
  const cleanEmail = email.trim().toLowerCase();
  const isBlocked = blocked !== false;

  try {
    const existing = await db.query<{ id: number }>(
      'SELECT id FROM contacts WHERE user_id = $1 AND LOWER(email) = $2 LIMIT 1',
      [req.auth!.userId, cleanEmail]
    );
    if (existing.rows.length > 0) {
      await db.query('UPDATE contacts SET is_blocked = $1, updated_at = $2 WHERE id = $3', [
        isBlocked,
        new Date().toISOString(),
        existing.rows[0].id,
      ]);
    } else if (isBlocked) {
      await db.query(
        'INSERT INTO contacts (user_id, name, email, is_blocked) VALUES ($1, $2, $3, $4)',
        [req.auth!.userId, name?.trim() || cleanEmail, cleanEmail, true]
      );
    }
    res.json({ ok: true, isBlocked });
  } catch (err) {
    console.error('Block sender error:', err);
    res.status(500).json({ error: 'Failed to update sender block state.' });
  }
});

router.get('/export/csv', async (req: AuthenticatedRequest, res) => {
  try {
    const rows = await db.query<{ name: string; email: string; phone: string; company: string; notes: string }>(
      'SELECT name, email, phone, company, notes FROM contacts WHERE user_id = $1 ORDER BY name ASC',
      [req.auth!.userId]
    );
    const escapeCsv = (val: string) => `"${String(val || '').replace(/"/g, '""')}"`;
    const lines = ['Name,Email,Phone,Company,Notes'];
    for (const r of rows.rows) {
      lines.push([escapeCsv(r.name), escapeCsv(r.email), escapeCsv(r.phone), escapeCsv(r.company), escapeCsv(r.notes)].join(','));
    }
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="soidr-contacts.csv"');
    res.send(lines.join('\n'));
  } catch (err) {
    console.error('Export CSV error:', err);
    res.status(500).json({ error: 'Failed to export CSV.' });
  }
});

router.post('/import/csv', async (req: AuthenticatedRequest, res) => {
  const { csv } = (req.body || {}) as { csv?: string };
  if (!csv || !csv.trim()) {
    res.status(400).json({ error: 'CSV content is required.' });
    return;
  }

  try {
    const lines = csv.split(/\r?\n/).filter((l) => l.trim().length > 0);
    let imported = 0;
    for (let i = 0; i < lines.length; i++) {
      const cols = lines[i].split(',').map((c) => c.trim().replace(/^"|"$/g, '').replace(/""/g, '"'));
      if (i === 0 && cols.some((c) => c.toLowerCase() === 'email')) continue;
      const email = cols.find((c) => isValidEmailAddress(c));
      if (!email) continue;
      const name = cols[0] && !isValidEmailAddress(cols[0]) ? cols[0] : email.split('@')[0];
      const phone = cols[2] || '';
      const company = cols[3] || '';
      const notes = cols[4] || '';
      await db.query(
        'INSERT INTO contacts (user_id, name, email, phone, company, notes) VALUES ($1, $2, $3, $4, $5, $6)',
        [req.auth!.userId, name, email.toLowerCase(), phone, company, notes]
      );
      imported++;
    }
    res.json({ imported });
  } catch (err) {
    console.error('Import CSV error:', err);
    res.status(500).json({ error: 'Failed to import CSV contacts.' });
  }
});

router.get('/export/vcard', async (req: AuthenticatedRequest, res) => {
  try {
    const rows = await db.query<{ name: string; email: string; phone: string; company: string }>(
      'SELECT name, email, phone, company FROM contacts WHERE user_id = $1 ORDER BY name ASC',
      [req.auth!.userId]
    );
    const vcards = rows.rows
      .map(
        (r) =>
          `BEGIN:VCARD\nVERSION:3.0\nFN:${r.name}\nEMAIL;TYPE=INTERNET:${r.email}\n${
            r.phone ? `TEL;TYPE=CELL:${r.phone}\n` : ''
          }${r.company ? `ORG:${r.company}\n` : ''}END:VCARD`
      )
      .join('\n');

    res.setHeader('Content-Type', 'text/vcard; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="soidr-contacts.vcf"');
    res.send(vcards);
  } catch (err) {
    console.error('Export vCard error:', err);
    res.status(500).json({ error: 'Failed to export vCard.' });
  }
});

router.post('/import/vcard', async (req: AuthenticatedRequest, res) => {
  const { vcard } = (req.body || {}) as { vcard?: string };
  if (!vcard || !vcard.trim()) {
    res.status(400).json({ error: 'vCard content is required.' });
    return;
  }

  try {
    const cards = vcard.split(/END:VCARD/i);
    let imported = 0;
    for (const card of cards) {
      const fnMatch = card.match(/^FN[^:]*:(.*)$/im);
      const emailMatch = card.match(/^EMAIL[^:]*:(.*)$/im);
      const telMatch = card.match(/^TEL[^:]*:(.*)$/im);
      const orgMatch = card.match(/^ORG[^:]*:(.*)$/im);
      const email = emailMatch?.[1]?.trim();
      if (!email || !isValidEmailAddress(email)) continue;
      const name = fnMatch?.[1]?.trim() || email.split('@')[0];
      await db.query(
        'INSERT INTO contacts (user_id, name, email, phone, company) VALUES ($1, $2, $3, $4, $5)',
        [
          req.auth!.userId,
          name,
          email.toLowerCase(),
          telMatch?.[1]?.trim() || '',
          orgMatch?.[1]?.trim() || '',
        ]
      );
      imported++;
    }
    res.json({ imported });
  } catch (err) {
    console.error('Import vCard error:', err);
    res.status(500).json({ error: 'Failed to import vCard contacts.' });
  }
});

export default router;
