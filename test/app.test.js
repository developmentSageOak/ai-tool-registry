// Integration tests against a real Postgres. Set TEST_DATABASE_URL (the database is wiped).
const test = require('node:test');
const assert = require('node:assert/strict');
const { Client } = require('pg');
const { createApp, loadConfig } = require('../src/app');
const { mapTask } = require('../src/clickup');

const DB = process.env.TEST_DATABASE_URL;
const ADMIN = { email: 'admin@sageoak.education', password: 'correct-horse-battery' };

let ctx, server, base;

async function req(path, { method = 'GET', body, cookie, headers = {} } = {}) {
  const res = await fetch(base + path, {
    method,
    redirect: 'manual',
    headers: {
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(method !== 'GET' ? { 'x-requested-with': 'fetch' } : {}),
      ...(cookie ? { cookie } : {}),
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json; try { json = JSON.parse(text); } catch { json = null; }
  return { status: res.status, json, text, headers: res.headers };
}

async function login() {
  const r = await req('/api/login', { method: 'POST', body: ADMIN });
  assert.equal(r.status, 200);
  return r.headers.get('set-cookie').split(';')[0];
}

test.before(async () => {
  if (!DB) throw new Error('Set TEST_DATABASE_URL');
  const c = new Client({ connectionString: DB });
  await c.connect();
  await c.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await c.end();
  const config = loadConfig({ DATABASE_URL: DB, ADMIN_EMAIL: ADMIN.email, ADMIN_PASSWORD: ADMIN.password, PORT: '0' });
  ctx = await createApp(config);
  server = ctx.app.listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  config.baseUrl = base;
});

test.after(async () => {
  server.close();
  await ctx.close();
});

test('public dashboard shows seeded data and hides IT-only fields', async () => {
  const r = await req('/api/dashboard');
  assert.equal(r.status, 200);
  const d = r.json;
  assert.deepEqual(d.roles.map((x) => x.id), ['teachers', 'support', 'leadership', 'directors']);
  assert.deepEqual(d.approved.map((t) => t.name), ['Gemini', 'MagicSchool', 'Claude', 'ChatGPT Business']);
  const chatgpt = d.approved.find((t) => t.name === 'ChatGPT Business');
  assert.deepEqual(chatgpt.access.leadership, { level: 'limited', label: 'Until January' });
  assert.equal(chatgpt.access.teachers.level, 'no');
  assert.deepEqual(d.limited.map((t) => t.name), ['ClickUp Brain', 'Gamma']);
  assert.deepEqual(d.embedded, ['Canvas', 'Canva', 'Wayground', 'Amira', 'Scout', 'Mr. D']);
  assert.ok(d.reviewing.some((t) => t.name === 'Knowt'));
  assert.ok(!d.reviewing.some((t) => t.name === 'Airia'), 'hidden tools stay off the dashboard');
  for (const bad of ['annual_cost', 'licensing_seats', 'vendor_terms_link', 'it_notes', 'dpa_link', 'conditions']) {
    assert.ok(!r.text.includes(bad), `${bad} must not be public`);
  }
});

test('admin API refuses anonymous and cross-site requests', async () => {
  assert.equal((await req('/api/admin/tools')).status, 401);
  const cookie = await login();
  const noHeader = await fetch(`${base}/api/admin/settings`, { method: 'PUT', headers: { cookie, 'content-type': 'application/json' }, body: '{}' });
  assert.equal(noHeader.status, 403);
  const evil = await req('/api/admin/settings', { method: 'PUT', cookie, body: {}, headers: { origin: 'https://evil.example' } });
  assert.equal(evil.status, 403);
  const page = await req('/admin');
  assert.equal(page.status, 302);
});

test('wrong password is rejected', async () => {
  const r = await req('/api/login', { method: 'POST', body: { email: ADMIN.email, password: 'nope-nope-nope' } });
  assert.equal(r.status, 401);
});

test('an admin edit reaches open dashboards over the live stream', async () => {
  const cookie = await login();
  const tools = (await req('/api/admin/tools', { cookie })).json;
  const claude = tools.find((t) => t.name === 'Claude (organizational)');

  // Open the event stream like a dashboard does.
  const ac = new AbortController();
  const stream = await fetch(`${base}/api/events`, { signal: ac.signal });
  const reader = stream.body.getReader();
  const got = (async () => {
    let buf = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return buf;
      buf += new TextDecoder().decode(value);
      if (buf.includes('event: changed')) return buf;
    }
  })();
  await new Promise((r) => setTimeout(r, 100));

  const full = (await req(`/api/admin/tools/${claude.id}`, { cookie })).json;
  const access = { ...full.access, teachers: { level: 'yes', label: 'Pilot only', until_date: '' } };
  const u = await req(`/api/admin/tools/${claude.id}`, { method: 'PUT', cookie, body: { public_description: 'Updated text', access } });
  assert.equal(u.status, 200);

  const text = await Promise.race([got, new Promise((_, rej) => setTimeout(() => rej(new Error('no event within 3s')), 3000))]);
  assert.match(text, /event: changed/);
  ac.abort();

  const d = (await req('/api/dashboard')).json;
  const c = d.approved.find((t) => t.name === 'Claude');
  assert.equal(c.description, 'Updated text');
  assert.deepEqual(c.access.teachers, { level: 'yes', label: 'Pilot only' });

  const audit = (await req('/api/admin/audit', { cookie })).json;
  assert.match(audit[0].summary, /Claude \(organizational\).*public_description.*access/);
});

test('access past its end date shows Not available', async () => {
  const cookie = await login();
  const tools = (await req('/api/admin/tools', { cookie })).json;
  const id = tools.find((t) => t.name === 'ChatGPT Business').id;
  const full = (await req(`/api/admin/tools/${id}`, { cookie })).json;
  await req(`/api/admin/tools/${id}`, { method: 'PUT', cookie, body: { access: { ...full.access, leadership: { level: 'limited', label: 'Until January', until_date: '2020-01-31' } } } });
  const d = (await req('/api/dashboard')).json;
  assert.deepEqual(d.approved.find((t) => t.name === 'ChatGPT Business').access.leadership, { level: 'no', label: 'Not available' });
});

test('validation rejects bad input', async () => {
  const cookie = await login();
  const bad = await req('/api/admin/tools', { method: 'POST', cookie, body: { name: 'X', status: 'Totally fine' } });
  assert.equal(bad.status, 400);
  const badUrl = await req('/api/admin/tools', { method: 'POST', cookie, body: { name: 'X', status: 'Unverified', dpa_link: 'javascript:alert(1)' } });
  assert.equal(badUrl.status, 400);
  const ok = await req('/api/admin/tools', { method: 'POST', cookie, body: { name: '<img src=x onerror=alert(1)>', status: 'Not Approved', show_on_dashboard: true } });
  assert.equal(ok.status, 201);
  const del = await req(`/api/admin/tools/${ok.json.id}`, { method: 'DELETE', cookie });
  assert.equal(del.status, 200);
});

test('cannot remove the last admin', async () => {
  const cookie = await login();
  const users = (await req('/api/admin/users', { cookie })).json;
  const r = await req(`/api/admin/users/${users[0].id}`, { method: 'PUT', cookie, body: { role: 'editor' } });
  assert.equal(r.status, 400);
});

test('editors can edit tools but not users or roles', async () => {
  const cookie = await login();
  await req('/api/admin/users', { method: 'POST', cookie, body: { email: 'editor@sageoak.education', role: 'editor', password: 'editor-password-123' } });
  const e = await req('/api/login', { method: 'POST', body: { email: 'editor@sageoak.education', password: 'editor-password-123' } });
  const ec = e.headers.get('set-cookie').split(';')[0];
  assert.equal((await req('/api/admin/users', { cookie: ec })).status, 403);
  assert.equal((await req('/api/admin/roles', { method: 'PUT', cookie: ec, body: { roles: [] } })).status, 403);
  assert.equal((await req('/api/admin/tools', { cookie: ec })).status, 200);
});

test('ClickUp task mapping reads dropdowns, labels, dates and money', () => {
  const task = {
    id: 'abc', name: 'Claude (organizational)', status: { status: 'approved' }, markdown_description: '**Why**: test',
    custom_fields: [
      { name: 'Vendor', type: 'short_text', value: 'Anthropic' },
      { name: 'Lane', type: 'drop_down', type_config: { options: [{ id: 'op', name: 'Operational', orderindex: 0 }, { id: 'in', name: 'Instructional', orderindex: 1 }] }, value: 1 },
      { name: 'ZDR Status', type: 'drop_down', type_config: { options: [{ id: 'z1', name: 'ZDR in place', orderindex: 0 }, { id: 'z2', name: 'Not offered', orderindex: 2 }] }, value: 'z2' },
      { name: 'Who May Use', type: 'labels', type_config: { options: [{ id: 'l1', label: 'Licensed users only' }, { id: 'l2', label: 'IT' }] }, value: ['l1'] },
      { name: 'Renewal Date', type: 'date', value: '1802952000000' },
      { name: 'Annual Cost', type: 'currency', value: '6000' },
      { name: 'Vendor Terms Link', type: 'url', value: 'https://example.com/terms' },
    ],
  };
  const m = mapTask(task);
  assert.equal(m.status, 'Approved');
  assert.equal(m.vendor, 'Anthropic');
  assert.equal(m.lane, 'Instructional');
  assert.equal(m.zdr_status, 'Not offered');
  assert.deepEqual(m.who_may_use, ['Licensed users only']);
  assert.equal(m.renewal_date, '2027-02-18');
  assert.equal(m.annual_cost, 6000);
  assert.equal(m.it_notes, '**Why**: test');
});

test('ClickUp import updates IT fields and leaves staff fields alone', async () => {
  const { importTasks } = require('../src/clickup');
  const tasks = [
    { id: '1dft1faphgf', name: 'Claude (organizational)', status: { status: 'approved' }, markdown_description: 'Imported notes',
      custom_fields: [{ name: 'Annual Cost', type: 'currency', value: '12345' }] },
    { id: 'newtask', name: 'Brand New Tool', status: { status: 'unverified' }, custom_fields: [] },
  ];
  const s = await importTasks(ctx.db, ctx.registry, tasks, 'test');
  assert.equal(s.created, 1);
  assert.equal(s.updated, 1);
  const { rows } = await ctx.db.pool.query(`SELECT annual_cost, it_notes, public_description FROM tools WHERE clickup_id = '1dft1faphgf'`);
  assert.equal(rows[0].annual_cost, 12345);
  assert.equal(rows[0].it_notes, 'Imported notes');
  assert.equal(rows[0].public_description, 'Updated text');
  const { rows: n } = await ctx.db.pool.query(`SELECT show_on_dashboard FROM tools WHERE clickup_id = 'newtask'`);
  assert.equal(n[0].show_on_dashboard, false);
});

test('file import reads exported tasks, checks the file and needs an admin', async () => {
  const cookie = await login();
  const exported = { source: 'clickup', tasks: [
    { id: '1dft1faphgh', name: 'ChatGPT Business', status: 'approved', markdown_description: 'Exported notes',
      custom_fields: [
        { name: 'Lane', type: 'drop_down', value: { id: 'x', name: 'Operational', orderindex: 0 } },
        { name: 'Who May Use', type: 'labels', value: [{ id: 'y', label: 'ELT/Cabinet' }] },
        { name: 'Annual Cost', type: 'currency', value: '18300' },
        { name: 'Renewal Date', type: 'date', value: '1800187200000' },
      ] },
  ] };
  assert.equal((await req('/api/admin/import/file', { method: 'POST', body: exported })).status, 401);
  assert.equal((await req('/api/admin/import/file', { method: 'POST', cookie, body: { tasks: [] } })).status, 400);
  assert.equal((await req('/api/admin/import/file', { method: 'POST', cookie, body: { tasks: [{ id: 'bad id!', name: 'x' }] } })).status, 400);
  const r = await req('/api/admin/import/file', { method: 'POST', cookie, body: exported });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.updated, 1);
  const { rows } = await ctx.db.pool.query(`SELECT lane, who_may_use, annual_cost, renewal_date, it_notes, status FROM tools WHERE clickup_id = '1dft1faphgh'`);
  assert.equal(rows[0].lane, 'Operational');
  assert.deepEqual(rows[0].who_may_use, ['ELT/Cabinet']);
  assert.equal(rows[0].annual_cost, 18300);
  assert.equal(rows[0].renewal_date, '2027-01-17');
  assert.equal(rows[0].it_notes, 'Exported notes');
  assert.equal(rows[0].status, 'Approved');
  const again = await req('/api/admin/import/file', { method: 'POST', cookie, body: exported });
  assert.equal(again.json.unchanged, 1);
});
