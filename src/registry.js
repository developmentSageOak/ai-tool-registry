const { FIELDS, cleanToolInput, cleanAccessInput, ValidationError } = require('./fields');

const TOOL_COLUMNS = FIELDS.map((f) => f.key);
const ROLE_ID_RE = /^[a-z0-9-]{2,40}$/;

function pacificToday() {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });
}

function diff(before, after, keys) {
  const changes = {};
  for (const k of keys) {
    const a = before ? before[k] : undefined;
    const b = after[k];
    if (JSON.stringify(a ?? null) !== JSON.stringify(b ?? null)) changes[k] = { from: a ?? null, to: b ?? null };
  }
  return changes;
}

function createRegistry(db) {
  const { pool } = db;

  async function audit(client, user, action, entity, entityId, summary, changes) {
    await client.query(
      `INSERT INTO audit_log (user_email, action, entity, entity_id, summary, changes) VALUES ($1,$2,$3,$4,$5,$6)`,
      [user || null, action, entity, entityId == null ? null : String(entityId), summary || null, changes ? JSON.stringify(changes) : null]
    );
  }

  async function withTx(fn) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const r = await fn(client);
      await client.query('COMMIT');
      return r;
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  }

  async function roleIds(client = pool) {
    const { rows } = await client.query('SELECT id FROM roles ORDER BY sort, name');
    return rows.map((r) => r.id);
  }

  async function accessFor(client, toolIds) {
    if (!toolIds.length) return {};
    const { rows } = await client.query(
      'SELECT tool_id, role_id, level, label, until_date FROM role_access WHERE tool_id = ANY($1)', [toolIds]);
    const map = {};
    for (const r of rows) (map[r.tool_id] ||= {})[r.role_id] = { level: r.level, label: r.label, until_date: r.until_date };
    return map;
  }

  // ---- Admin reads ----
  async function listTools() {
    const { rows } = await pool.query(
      `SELECT id, clickup_id, name, status, show_on_dashboard, public_name, vendor, lane, tool_type, sort,
              renewal_date, next_review_date, updated_at, updated_by
         FROM tools ORDER BY CASE status WHEN 'Approved' THEN 1 WHEN 'Approved - Limited' THEN 2 WHEN 'Under Review' THEN 3
                                         WHEN 'Unverified' THEN 4 WHEN 'Not Approved' THEN 5 ELSE 6 END, sort, name`);
    return rows;
  }

  async function getTool(id, client = pool) {
    const { rows } = await client.query('SELECT * FROM tools WHERE id = $1', [id]);
    if (!rows[0]) return null;
    const access = await accessFor(client, [rows[0].id]);
    return { ...rows[0], access: access[rows[0].id] || {} };
  }

  // ---- Admin writes ----
  async function writeAccess(client, toolId, accessInput) {
    if (accessInput === undefined) return null;
    const ids = await roleIds(client);
    const rows = cleanAccessInput(accessInput, ids);
    await client.query('DELETE FROM role_access WHERE tool_id = $1', [toolId]);
    for (const r of rows) {
      await client.query('INSERT INTO role_access (tool_id, role_id, level, label, until_date) VALUES ($1,$2,$3,$4,$5)',
        [toolId, r.role_id, r.level, r.label, r.until_date]);
    }
    return rows;
  }

  async function createTool(input, user) {
    const values = cleanToolInput(input);
    const id = await withTx(async (client) => {
      const cols = Object.keys(values);
      const { rows: [row] } = await client.query(
        `INSERT INTO tools (${cols.join(',')}, updated_by) VALUES (${cols.map((_, i) => `$${i + 1}`).join(',')}, $${cols.length + 1}) RETURNING id`,
        [...cols.map((c) => values[c]), user]
      );
      await writeAccess(client, row.id, input.access);
      await audit(client, user, 'create', 'tool', row.id, `Added ${values.name}`, values);
      return row.id;
    });
    await db.notifyChanged('tool');
    return getTool(id);
  }

  async function updateTool(id, input, user) {
    const values = cleanToolInput(input, { partial: true });
    const result = await withTx(async (client) => {
      const before = await getTool(id, client);
      if (!before) return null;
      const cols = Object.keys(values);
      if (cols.length) {
        await client.query(
          `UPDATE tools SET ${cols.map((c, i) => `${c} = $${i + 1}`).join(', ')}, updated_at = now(), updated_by = $${cols.length + 1}
            WHERE id = $${cols.length + 2}`,
          [...cols.map((c) => values[c]), user, id]
        );
      }
      const changes = diff(before, values, cols);
      if (input.access !== undefined) {
        const newAccess = await writeAccess(client, id, input.access);
        const after = Object.fromEntries(newAccess.map((r) => [r.role_id, { level: r.level, label: r.label, until_date: r.until_date }]));
        if (JSON.stringify(after) !== JSON.stringify(before.access)) changes.access = { from: before.access, to: after };
        if (!cols.length) await client.query('UPDATE tools SET updated_at = now(), updated_by = $1 WHERE id = $2', [user, id]);
      }
      if (Object.keys(changes).length) {
        await audit(client, user, 'update', 'tool', id, `Edited ${values.name || before.name}: ${Object.keys(changes).join(', ')}`, changes);
      }
      return { changed: Object.keys(changes).length > 0 };
    });
    if (!result) return null;
    if (result.changed) await db.notifyChanged('tool');
    return getTool(id);
  }

  async function deleteTool(id, user) {
    const ok = await withTx(async (client) => {
      const before = await getTool(id, client);
      if (!before) return false;
      await client.query('DELETE FROM tools WHERE id = $1', [id]);
      await audit(client, user, 'delete', 'tool', id, `Deleted ${before.name}`, before);
      return true;
    });
    if (ok) await db.notifyChanged('tool');
    return ok;
  }

  // ---- Roles ----
  async function listRoles() {
    const { rows } = await pool.query('SELECT id, name, who, note, sort FROM roles ORDER BY sort, name');
    return rows;
  }

  async function saveRoles(list, user) {
    if (!Array.isArray(list) || !list.length) throw new ValidationError('At least one role is required');
    const seen = new Set();
    const clean = list.map((r, i) => {
      const id = String(r.id || '').trim().toLowerCase();
      const name = String(r.name || '').trim();
      if (!ROLE_ID_RE.test(id)) throw new ValidationError(`Role id "${id}" must be 2-40 lowercase letters, numbers or dashes`);
      if (!name) throw new ValidationError('Every role needs a name');
      if (seen.has(id)) throw new ValidationError(`Duplicate role id "${id}"`);
      seen.add(id);
      return { id, name, who: String(r.who || '').trim() || null, note: String(r.note || '').trim() || null, sort: i + 1 };
    });
    await withTx(async (client) => {
      const before = await listRoles();
      const keep = clean.map((r) => r.id);
      await client.query('DELETE FROM roles WHERE NOT (id = ANY($1))', [keep]);
      for (const r of clean) {
        await client.query(
          `INSERT INTO roles (id, name, who, note, sort) VALUES ($1,$2,$3,$4,$5)
           ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, who = EXCLUDED.who, note = EXCLUDED.note, sort = EXCLUDED.sort, updated_at = now()`,
          [r.id, r.name, r.who, r.note, r.sort]
        );
      }
      await audit(client, user, 'update', 'role', null, 'Edited roles', { from: before, to: clean });
    });
    await db.notifyChanged('roles');
    return listRoles();
  }

  // ---- Page text ----
  async function getSettings() {
    const { rows } = await pool.query('SELECT key, value FROM settings');
    return Object.fromEntries(rows.map((r) => [r.key, r.value]));
  }

  async function saveSettings(input, user) {
    const current = await getSettings();
    const changes = {};
    await withTx(async (client) => {
      for (const key of Object.keys(current)) {
        if (!(key in input)) continue;
        const value = String(input[key] ?? '').slice(0, 5000);
        if (value === current[key]) continue;
        changes[key] = { from: current[key], to: value };
        await client.query('UPDATE settings SET value = $1, updated_at = now() WHERE key = $2', [value, key]);
      }
      if (Object.keys(changes).length) await audit(client, user, 'update', 'settings', null, `Edited page text: ${Object.keys(changes).join(', ')}`, changes);
    });
    if (Object.keys(changes).length) await db.notifyChanged('settings');
    return getSettings();
  }

  // ---- Audit ----
  async function listAudit(limit = 100) {
    const { rows } = await pool.query(
      'SELECT id, at, user_email, action, entity, entity_id, summary, changes FROM audit_log ORDER BY at DESC, id DESC LIMIT $1',
      [Math.min(Math.max(1, limit | 0), 500)]);
    return rows;
  }

  // ---- Public dashboard ----
  // Only staff-safe fields leave this function. No cost, licensing, vendor terms, DPA or IT notes.
  async function getDashboard() {
    const [roles, settings, toolsRes, lastRes] = await Promise.all([
      listRoles(),
      getSettings(),
      pool.query(
        `SELECT id, COALESCE(NULLIF(public_name,''), name) AS name, status, public_description AS description,
                limited_group, tool_type, sort
           FROM tools WHERE show_on_dashboard AND status <> 'Retired' ORDER BY sort, name`),
      pool.query(`SELECT GREATEST(
                    (SELECT max(updated_at) FROM tools), (SELECT max(updated_at) FROM roles),
                    (SELECT max(updated_at) FROM settings)) AS at`),
    ]);
    const tools = toolsRes.rows;
    const access = await accessFor(pool, tools.filter((t) => t.status === 'Approved').map((t) => t.id));
    const today = pacificToday();

    const byStatus = (s) => tools.filter((t) => t.status === s);
    const approved = byStatus('Approved').map((t) => ({
      name: t.name,
      description: t.description,
      access: Object.fromEntries(roles.map((r) => {
        const a = (access[t.id] || {})[r.id];
        if (!a || a.level === 'no' || (a.until_date && a.until_date < today)) return [r.id, { level: 'no', label: 'Not available' }];
        return [r.id, { level: a.level, label: a.label || (a.level === 'yes' ? 'Yes' : 'Limited') }];
      })),
    }));
    const underReview = byStatus('Under Review').map((t) => ({ name: t.name, description: t.description }));
    const unverified = byStatus('Unverified');
    const embedded = unverified.filter((t) => t.tool_type === 'Embedded AI feature').map((t) => t.name);
    const otherUnverified = unverified.filter((t) => t.tool_type !== 'Embedded AI feature').map((t) => ({ name: t.name, description: t.description }));

    return {
      updated_at: lastRes.rows[0].at,
      settings,
      roles,
      approved,
      limited: byStatus('Approved - Limited').map((t) => ({ name: t.name, who: t.limited_group, description: t.description })),
      not_approved: byStatus('Not Approved').map((t) => ({ name: t.name, description: t.description })),
      reviewing: [...underReview, ...otherUnverified],
      embedded,
    };
  }

  return {
    listTools, getTool, createTool, updateTool, deleteTool,
    listRoles, saveRoles, getSettings, saveSettings, listAudit, getDashboard, audit, withTx,
  };
}

module.exports = { createRegistry, TOOL_COLUMNS };
