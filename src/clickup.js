// Import the ClickUp "AI Tool Registry" list into the app database.
// Fills IT fields (status, vendor, data/privacy, licensing, links, notes) by matching ClickUp task id.
// Staff dashboard fields (public name, description, role access) are never overwritten.

const { FIELDS, STATUSES, cleanToolInput } = require('./fields');

const IMPORT_KEYS = ['name', 'status', 'it_notes', ...FIELDS.filter((f) => f.clickup).map((f) => f.key)];

function toPacificDate(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return null;
  return new Date(n).toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });
}

function readCustomField(cf) {
  const v = cf.value;
  if (v === undefined || v === null || v === '') return null;
  const opts = cf.type_config?.options || [];
  switch (cf.type) {
    case 'drop_down': {
      // Newer dropdowns store the option id; older ones store the option's orderindex.
      const byId = opts.find((o) => o.id === v);
      if (byId) return byId.name;
      const byIndex = opts.find((o) => Number(o.orderindex) === Number(v));
      return byIndex ? byIndex.name : null;
    }
    case 'labels':
      return (Array.isArray(v) ? v : []).map((id) => opts.find((o) => o.id === id)?.label).filter(Boolean);
    case 'date':
      return toPacificDate(v);
    case 'currency':
    case 'number':
      return Number.isFinite(Number(v)) ? Number(v) : null;
    default:
      return typeof v === 'string' ? v : String(v);
  }
}

function normalizeStatus(s) {
  if (!s) return null;
  return STATUSES.find((x) => x.toLowerCase() === String(s).trim().toLowerCase()) || null;
}

// Map one ClickUp API v2 task to tool column values.
function mapTask(task) {
  const out = { name: task.name };
  const byName = Object.fromEntries((task.custom_fields || []).map((cf) => [cf.name.trim(), cf]));
  for (const f of FIELDS) {
    if (!f.clickup) continue;
    const cf = byName[f.clickup];
    if (!cf) continue;
    let v = readCustomField(cf);
    if (f.type === 'multi') v = (v || []).filter((x) => f.options.includes(x));
    if (f.type === 'select' && v !== null && !f.options.includes(v)) v = null;
    out[f.key] = v ?? (f.type === 'multi' ? [] : null);
  }
  out.status = normalizeStatus(task.status?.status) || normalizeStatus(byName['Approval Status'] && readCustomField(byName['Approval Status'])) || 'Unverified';
  const notes = task.markdown_description || task.text_content || task.description || '';
  out.it_notes = notes.trim() || null;
  return cleanToolInput(out, { partial: true });
}

async function fetchListTasks({ token, listId, fetchImpl = fetch }) {
  const tasks = [];
  for (let page = 0; page < 50; page++) {
    const url = `https://api.clickup.com/api/v2/list/${encodeURIComponent(listId)}/task?include_closed=true&subtasks=true&include_markdown_description=true&page=${page}`;
    const res = await fetchImpl(url, { headers: { Authorization: token, accept: 'application/json' } });
    if (!res.ok) throw new Error(`ClickUp API returned ${res.status} for list ${listId}`);
    const body = await res.json();
    tasks.push(...(body.tasks || []));
    if (body.last_page !== false || !(body.tasks || []).length) break;
  }
  return tasks;
}

async function importTasks(db, registry, tasks, user) {
  const summary = { created: 0, updated: 0, unchanged: 0, names: [] };
  await registry.withTx(async (client) => {
    for (const task of tasks) {
      const values = mapTask(task);
      const { rows: [existing] } = await client.query('SELECT * FROM tools WHERE clickup_id = $1', [task.id]);
      const cols = IMPORT_KEYS.filter((k) => k in values);
      if (!existing) {
        await client.query(
          `INSERT INTO tools (clickup_id, ${cols.join(',')}, updated_by) VALUES ($1, ${cols.map((_, i) => `$${i + 2}`).join(',')}, $${cols.length + 2})`,
          [task.id, ...cols.map((c) => values[c]), user]
        );
        summary.created++;
        summary.names.push(`+ ${values.name}`);
        continue;
      }
      const changed = cols.filter((c) => JSON.stringify(existing[c] ?? null) !== JSON.stringify(values[c] ?? null));
      if (!changed.length) { summary.unchanged++; continue; }
      await client.query(
        `UPDATE tools SET ${changed.map((c, i) => `${c} = $${i + 1}`).join(', ')}, updated_at = now(), updated_by = $${changed.length + 1} WHERE id = $${changed.length + 2}`,
        [...changed.map((c) => values[c]), user, existing.id]
      );
      summary.updated++;
      summary.names.push(`~ ${values.name} (${changed.join(', ')})`);
    }
    await registry.audit(client, user, 'import', 'tool', null,
      `ClickUp import: ${summary.created} added, ${summary.updated} updated, ${summary.unchanged} unchanged`, { details: summary.names });
  });
  if (summary.created || summary.updated) await db.notifyChanged('import');
  return summary;
}

async function importFromClickUp(db, registry, { token, listId, user, fetchImpl }) {
  if (!token || !listId) throw new Error('CLICKUP_API_TOKEN and CLICKUP_LIST_ID must be set to import');
  const tasks = await fetchListTasks({ token, listId, fetchImpl });
  return importTasks(db, registry, tasks, user);
}

module.exports = { mapTask, importTasks, importFromClickUp, fetchListTasks, readCustomField };
