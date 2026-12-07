// Admin area. Plain JS, hash routing. User-entered text is always set with textContent or form values.
(() => {
  const $ = (id) => document.getElementById(id);
  const el = (tag, attrs = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class') n.className = v;
      else if (k === 'text') n.textContent = v;
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else if (k === 'value') n.value = v;
      else if (k === 'checked') n.checked = !!v;
      else n.setAttribute(k, v === true ? '' : v);
    }
    for (const k of kids.flat()) if (k != null && k !== false) n.append(k);
    return n;
  };
  const view = $('view');
  let meta = null;
  let roles = [];

  async function api(path, opts = {}) {
    const res = await fetch(`/api/admin${path}`, {
      method: opts.method || 'GET',
      headers: { 'content-type': 'application/json', 'x-requested-with': 'fetch' },
      body: opts.body ? JSON.stringify(opts.body) : undefined,
      credentials: 'same-origin',
    });
    if (res.status === 401) { location.href = '/login?next=/admin'; throw new Error('Signed out'); }
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || `Request failed (${res.status})`);
    return body;
  }

  let toastTimer;
  function toast(msg, err = false) {
    const t = $('toast');
    t.textContent = msg; t.className = `toast${err ? ' err' : ''}`; t.hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, err ? 6000 : 2500);
  }
  const isAdmin = () => meta?.user?.role === 'admin';
  const slug = (s) => String(s).toLowerCase().replace(/[^a-z]+/g, '-');
  const pill = (s) => el('span', { class: `pill s-${slug(s)}`, text: s });
  const fmtDate = (d) => (d ? new Date(`${String(d).slice(0, 10)}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '');
  const fmtTime = (d) => new Date(d).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

  // ---------- Tools list ----------
  async function toolsView() {
    const tools = await api('/tools');
    const q = el('input', { type: 'search', placeholder: 'Search name or vendor', 'aria-label': 'Search' });
    const st = el('select', { 'aria-label': 'Filter by status' }, el('option', { value: '', text: 'All statuses' }), ...meta.statuses.map((s) => el('option', { value: s, text: s })));
    const tbody = el('tbody');
    const draw = () => {
      const term = q.value.trim().toLowerCase();
      const rows = tools.filter((t) => (!st.value || t.status === st.value) && (!term || `${t.name} ${t.vendor || ''} ${t.public_name || ''}`.toLowerCase().includes(term)));
      tbody.replaceChildren(...rows.map((t) => el('tr', { class: 'click', onclick: () => { location.hash = `#/tools/${t.id}`; } },
        el('td', {}, el('a', { href: `#/tools/${t.id}`, text: t.name }), t.public_name && t.public_name !== t.name ? el('div', { class: 'muted', text: `Staff see: ${t.public_name}` }) : null),
        el('td', {}, pill(t.status)),
        el('td', { text: t.show_on_dashboard ? 'Yes' : '' }),
        el('td', { text: t.vendor || '' }),
        el('td', { text: fmtDate(t.renewal_date) }),
        el('td', { class: 'muted', text: `${fmtTime(t.updated_at)}${t.updated_by ? ` · ${t.updated_by}` : ''}` }))));
      count.textContent = `${rows.length} of ${tools.length}`;
    };
    const count = el('span', { class: 'muted' });
    q.addEventListener('input', draw); st.addEventListener('change', draw);
    view.replaceChildren(
      el('div', { class: 'row' }, el('h1', { class: 'grow', text: 'Tools' }), el('a', { class: 'btn primary', href: '#/tools/new', text: 'Add tool' })),
      el('div', { class: 'panel' },
        el('div', { class: 'row' }, el('div', { class: 'grow' }, q), st, count),
        el('div', { class: 'scroll' }, el('table', {},
          el('thead', {}, el('tr', {}, ...['Tool', 'Status', 'On dashboard', 'Vendor', 'Renews', 'Last change'].map((h) => el('th', { text: h })))),
          tbody))));
    draw();
  }

  // ---------- Tool editor ----------
  function input(f, value) {
    const id = `f-${f.key}`;
    let ctl;
    switch (f.type) {
      case 'textarea': ctl = el('textarea', { id, name: f.key, rows: f.rows || 3, value: value ?? '' }); break;
      case 'select': ctl = el('select', { id, name: f.key }, f.required ? null : el('option', { value: '', text: '—' }), ...f.options.map((o) => el('option', { value: o, text: o }))); ctl.value = value ?? ''; break;
      case 'bool': return el('label', { class: 'checks' }, el('input', { type: 'checkbox', id, name: f.key, checked: !!value }), f.label);
      case 'multi': {
        const set = new Set(value || []);
        return el('div', {}, el('label', { text: f.label }), el('div', { class: 'checks', 'data-multi': f.key },
          ...f.options.map((o) => el('label', {}, el('input', { type: 'checkbox', value: o, checked: set.has(o) }), o))));
      }
      case 'date': ctl = el('input', { id, name: f.key, type: 'date', value: value ? String(value).slice(0, 10) : '' }); break;
      case 'money': ctl = el('input', { id, name: f.key, inputmode: 'decimal', value: value ?? '' }); break;
      case 'int': ctl = el('input', { id, name: f.key, type: 'number', step: '1', value: value ?? 100 }); break;
      case 'url': ctl = el('input', { id, name: f.key, type: 'url', value: value ?? '', placeholder: 'https://' }); break;
      default: ctl = el('input', { id, name: f.key, value: value ?? '', required: f.required });
    }
    return el('label', { for: id }, f.label, f.hint ? el('span', { class: 'hint', text: ` ${f.hint}` }) : null, ctl);
  }

  function accessEditor(access) {
    const grid = el('div', { class: 'access' }, ...['Role', 'Access', 'Label staff see', 'Ends on'].map((h) => el('div', { class: 'h', text: h })));
    for (const r of roles) {
      const a = access[r.id] || { level: 'no' };
      const lvl = el('select', { 'data-role': r.id, 'data-k': 'level', 'aria-label': `${r.name} access` },
        el('option', { value: 'yes', text: 'Yes' }), el('option', { value: 'limited', text: 'Limited' }), el('option', { value: 'no', text: 'Not available' }));
      lvl.value = a.level;
      grid.append(el('div', { text: r.name }), lvl,
        el('input', { 'data-role': r.id, 'data-k': 'label', value: a.label || '', placeholder: 'Default: Yes / Limited', 'aria-label': `${r.name} label` }),
        el('input', { 'data-role': r.id, 'data-k': 'until_date', type: 'date', value: a.until_date || '', 'aria-label': `${r.name} access ends` }));
    }
    return grid;
  }

  async function toolView(id) {
    const isNew = id === 'new';
    const tool = isNew ? { status: 'Unverified', sort: 100, access: {}, who_may_use: [] } : await api(`/tools/${id}`);
    const groups = [];
    for (const f of meta.fields) {
      let g = groups.find((x) => x.name === f.group);
      if (!g) groups.push(g = { name: f.group, fields: [] });
      g.fields.push(f);
    }
    const form = el('form', { novalidate: true });
    for (const g of groups) {
      const grid = el('div', { class: 'formgrid' });
      for (const f of g.fields) {
        const node = input(f, tool[f.key]);
        if (['textarea', 'multi', 'bool'].includes(f.type)) node.classList.add('wide');
        grid.append(node);
      }
      const panel = el('section', { class: 'panel' }, el('h2', { text: g.name }), grid);
      if (g.name === 'Staff dashboard') {
        panel.append(el('h3', { text: 'Access by role', class: 'mt' }),
          el('p', { class: 'muted', text: 'Used when the status is Approved: these set the role tabs and the matrix on the dashboard. "Ends on" switches the role to Not available after that date.' }),
          accessEditor(tool.access || {}));
      }
      if (g.name === 'Licensing and cost') panel.append(el('p', { class: 'muted', text: 'IT only. These fields never appear on the staff dashboard.' }));
      form.append(panel);
    }
    const err = el('p', { class: 'error', role: 'alert' });
    const save = el('button', { class: 'primary', type: 'submit', text: isNew ? 'Add tool' : 'Save changes' });
    const actions = el('div', { class: 'row' }, save, el('a', { class: 'btn', href: '#/tools', text: 'Back to list' }));
    if (!isNew && isAdmin()) {
      actions.append(el('span', { class: 'grow' }), el('button', { type: 'button', class: 'danger', text: 'Delete tool', onclick: async () => {
        if (!confirm(`Delete "${tool.name}"? This removes it from the registry and the dashboard. The activity log keeps a copy.`)) return;
        try { await api(`/tools/${id}`, { method: 'DELETE' }); toast('Deleted'); location.hash = '#/tools'; } catch (e) { toast(e.message, true); }
      } }));
    }
    form.append(err, actions);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      err.textContent = '';
      const body = {};
      for (const f of meta.fields) {
        if (f.type === 'multi') body[f.key] = [...form.querySelectorAll(`[data-multi="${f.key}"] input:checked`)].map((x) => x.value);
        else if (f.type === 'bool') body[f.key] = form.elements[f.key].checked;
        else body[f.key] = form.elements[f.key].value;
      }
      body.access = {};
      for (const r of roles) {
        const get = (k) => form.querySelector(`[data-role="${r.id}"][data-k="${k}"]`).value;
        body.access[r.id] = { level: get('level'), label: get('label'), until_date: get('until_date') };
      }
      save.disabled = true;
      try {
        const saved = isNew ? await api('/tools', { method: 'POST', body }) : await api(`/tools/${id}`, { method: 'PUT', body });
        toast(isNew ? 'Tool added. The dashboard has been updated.' : 'Saved. The dashboard has been updated.');
        if (isNew) location.hash = `#/tools/${saved.id}`; else render();
      } catch (e2) { err.textContent = e2.message; } finally { save.disabled = false; }
    });
    const head = el('div', { class: 'row' }, el('h1', { class: 'grow', text: isNew ? 'Add tool' : tool.name }), isNew ? null : pill(tool.status));
    if (tool.clickup_id) head.append(el('a', { href: `https://app.clickup.com/t/${encodeURIComponent(tool.clickup_id)}`, target: '_blank', rel: 'noopener', text: 'ClickUp task ↗' }));
    const sub = isNew ? null : el('p', { class: 'muted', text: `Last changed ${fmtTime(tool.updated_at)}${tool.updated_by ? ` by ${tool.updated_by}` : ''}` });
    view.replaceChildren(head, sub || '', form);
  }

  // ---------- Page text ----------
  const SETTING_LABELS = {
    page_title: 'Page title', intro: 'Intro', badge: 'Badge (top right, blank to hide)',
    data_ok: 'Data rule: OK in approved tools', data_redact: 'Data rule: remove identifying details first', data_never: 'Data rule: never enter',
    data_note: 'Note under the data rules', embedded_title: 'Heading for AI inside existing tools', embedded_note: 'Note for AI inside existing tools',
    request_steps: 'Ask for a new tool: steps (one per line)', request_note: 'Note under the steps',
    limited_intro: 'Intro for "Approved for specific groups"', footer: 'Footer',
  };
  async function pageView() {
    const s = await api('/settings');
    const form = el('form', { class: 'panel' });
    const grid = el('div', { class: 'formgrid' });
    for (const key of Object.keys(SETTING_LABELS).filter((k) => k in s).concat(Object.keys(s).filter((k) => !(k in SETTING_LABELS)))) {
      const long = (s[key] || '').length > 80 || key === 'request_steps';
      grid.append(el('label', { class: long ? 'wide' : '' }, SETTING_LABELS[key] || key,
        long ? el('textarea', { name: key, rows: key === 'request_steps' ? 4 : 3, value: s[key] }) : el('input', { name: key, value: s[key] })));
    }
    const err = el('p', { class: 'error', role: 'alert' });
    form.append(grid, err, el('button', { class: 'primary', type: 'submit', text: 'Save page text' }));
    form.addEventListener('submit', async (e) => {
      e.preventDefault(); err.textContent = '';
      const body = Object.fromEntries([...new FormData(form).entries()]);
      try { await api('/settings', { method: 'PUT', body }); toast('Saved. The dashboard has been updated.'); } catch (e2) { err.textContent = e2.message; }
    });
    view.replaceChildren(el('h1', { text: 'Page text' }), el('p', { class: 'muted', text: 'Wording on the staff dashboard outside the tool lists.' }), form);
  }

  // ---------- Roles ----------
  async function rolesView() {
    let list = (await api('/roles')).map((r) => ({ ...r, _saved: true }));
    const wrap = el('div', { class: 'panel' });
    const err = el('p', { class: 'error', role: 'alert' });
    const draw = () => {
      wrap.replaceChildren(...list.map((r, i) => el('div', { class: 'formgrid', style: 'border-bottom:1px solid var(--line);padding-bottom:14px;margin-bottom:14px' },
        el('label', {}, 'Tab name', el('input', { value: r.name, oninput: (e) => { r.name = e.target.value; } })),
        el('label', {}, 'Id (used in links, e.g. #teachers)', el('input', { value: r.id, readonly: r._saved, oninput: (e) => { r.id = e.target.value; } })),
        el('label', { class: 'wide' }, 'Who this covers', el('input', { value: r.who || '', oninput: (e) => { r.who = e.target.value; } })),
        el('label', { class: 'wide' }, 'Summary under the pass', el('textarea', { rows: 2, value: r.note || '', oninput: (e) => { r.note = e.target.value; } })),
        el('div', { class: 'row wide' },
          el('button', { type: 'button', text: 'Move up', disabled: i === 0, onclick: () => { [list[i - 1], list[i]] = [list[i], list[i - 1]]; draw(); } }),
          el('button', { type: 'button', text: 'Move down', disabled: i === list.length - 1, onclick: () => { [list[i + 1], list[i]] = [list[i], list[i + 1]]; draw(); } }),
          el('button', { type: 'button', class: 'danger', text: 'Remove', onclick: () => { if (confirm(`Remove the ${r.name} role? Its access settings on every tool are deleted when you save.`)) { list.splice(i, 1); draw(); } } })))));
    };
    draw();
    view.replaceChildren(el('h1', { text: 'Roles' }),
      el('p', { class: 'muted', text: 'The role tabs on the dashboard. A role\'s id is fixed once saved. New roles start as Not available on every tool until you set their access.' }),
      wrap, err,
      el('div', { class: 'row' },
        el('button', { type: 'button', text: 'Add role', onclick: () => { list.push({ id: '', name: '', who: '', note: '' }); draw(); } }),
        el('button', { type: 'button', class: 'primary', text: 'Save roles', onclick: async () => {
          err.textContent = '';
          try { roles = await api('/roles', { method: 'PUT', body: { roles: list } }); list = roles.map((r) => ({ ...r, _saved: true })); draw(); toast('Roles saved. The dashboard has been updated.'); } catch (e) { err.textContent = e.message; }
        } })));
  }

  // ---------- Users ----------
  async function usersView() {
    const users = await api('/users');
    const err = el('p', { class: 'error', role: 'alert' });
    const tbody = el('tbody', {}, ...users.map((u) => el('tr', {},
      el('td', {}, el('div', { text: u.email }), el('div', { class: 'muted', text: u.name || '' })),
      el('td', {}, (() => { const s = el('select', { 'aria-label': 'Role', onchange: async (e) => { try { await api(`/users/${u.id}`, { method: 'PUT', body: { role: e.target.value } }); toast('Role updated'); } catch (x) { toast(x.message, true); usersView(); } } },
        el('option', { value: 'admin', text: 'Admin' }), el('option', { value: 'editor', text: 'Editor' })); s.value = u.role; return s; })()),
      el('td', { text: u.active ? 'Active' : 'Off' }),
      el('td', { class: 'muted', text: u.last_login_at ? fmtTime(u.last_login_at) : 'Never' }),
      el('td', {},
        el('button', { type: 'button', class: 'link', text: u.active ? 'Turn off' : 'Turn on', onclick: async () => { try { await api(`/users/${u.id}`, { method: 'PUT', body: { active: !u.active } }); usersView(); } catch (x) { toast(x.message, true); } } }),
        ' · ',
        el('button', { type: 'button', class: 'link', text: 'Reset password', onclick: async () => {
          const pw = prompt(`New password for ${u.email} (12+ characters):`); if (!pw) return;
          try { await api(`/users/${u.id}`, { method: 'PUT', body: { password: pw } }); toast('Password reset'); } catch (x) { toast(x.message, true); }
        } })))));
    const form = el('form', { class: 'formgrid' },
      el('label', {}, 'Email', el('input', { name: 'email', type: 'email', required: true })),
      el('label', {}, 'Name', el('input', { name: 'name' })),
      el('label', {}, 'Role', el('select', { name: 'role' }, el('option', { value: 'editor', text: 'Editor: edit tools and page text' }), el('option', { value: 'admin', text: 'Admin: also roles, users, import, delete' }))),
      el('label', {}, 'Temporary password (12+ characters)', el('input', { name: 'password', type: 'password', autocomplete: 'new-password' })),
      el('div', { class: 'wide' }, err, el('button', { class: 'primary', type: 'submit', text: 'Add user' })));
    form.addEventListener('submit', async (e) => {
      e.preventDefault(); err.textContent = '';
      try { await api('/users', { method: 'POST', body: Object.fromEntries(new FormData(form).entries()) }); toast('User added'); usersView(); } catch (x) { err.textContent = x.message; }
    });
    view.replaceChildren(el('h1', { text: 'Users' }),
      el('div', { class: 'panel scroll' }, el('table', {}, el('thead', {}, el('tr', {}, ...['User', 'Role', 'Status', 'Last sign-in', ''].map((h) => el('th', { text: h })))), tbody)),
      el('div', { class: 'panel' }, el('h2', { text: 'Add an admin or editor' }), form));
  }

  // ---------- Activity ----------
  async function activityView() {
    const rows = await api('/audit?limit=200');
    view.replaceChildren(el('h1', { text: 'Activity' }), el('p', { class: 'muted', text: 'Every change made in the admin area, newest first.' }),
      el('div', { class: 'panel scroll' }, el('table', {},
        el('thead', {}, el('tr', {}, ...['When', 'Who', 'What', ''].map((h) => el('th', { text: h })))),
        el('tbody', {}, ...rows.map((r) => {
          const details = r.changes ? el('details', {}, el('summary', { text: 'Details' }), el('pre', { text: JSON.stringify(r.changes, null, 2) })) : '';
          const link = r.entity === 'tool' && r.entity_id && r.action !== 'delete' ? el('a', { href: `#/tools/${r.entity_id}`, text: r.summary || r.action }) : el('span', { text: r.summary || `${r.action} ${r.entity}` });
          return el('tr', {}, el('td', { class: 'muted', text: fmtTime(r.at) }), el('td', { text: r.user_email || '' }), el('td', {}, link), el('td', {}, details));
        })))));
  }

  // ---------- Import ----------
  function importResult(out, r) {
    out.replaceChildren(el('p', { text: `Added ${r.created}, updated ${r.updated}, unchanged ${r.unchanged}.` }), el('pre', { text: r.names.join('\n') || 'No changes.' }));
  }

  async function importView() {
    const fileOut = el('div');
    const fileInput = el('input', { type: 'file', accept: '.json,application/json', id: 'importFile' });
    const fileBtn = el('button', { class: 'primary', type: 'button', text: 'Import file', onclick: async () => {
      const f = fileInput.files[0];
      if (!f) return toast('Choose the export file first', true);
      if (f.size > 5 * 1024 * 1024) return toast('That file is larger than 5 MB', true);
      let body;
      try { body = JSON.parse(await f.text()); } catch { return toast('That file is not valid JSON', true); }
      const count = Array.isArray(body) ? body.length : (body?.tasks || []).length;
      if (!confirm(`Import ${count} ClickUp tasks from ${f.name}? IT fields (status, vendor, data and privacy, licensing, links, notes) will be overwritten with the file's values. Staff dashboard fields and role access are not touched.`)) return;
      fileBtn.disabled = true; fileOut.replaceChildren(el('p', { class: 'muted', text: 'Importing…' }));
      try { importResult(fileOut, await api('/import/file', { method: 'POST', body })); }
      catch (e) { fileOut.replaceChildren(el('p', { class: 'error', text: e.message })); }
      finally { fileBtn.disabled = false; }
    } });

    const out = el('div');
    const btn = el('button', { type: 'button', text: 'Import from ClickUp now', disabled: !meta.clickupImport, onclick: async () => {
      if (!confirm('Pull every task from the ClickUp AI Tool Registry list? IT fields (status, vendor, data and privacy, licensing, links, notes) will be overwritten with ClickUp values. Staff dashboard fields and role access are not touched.')) return;
      btn.disabled = true; out.replaceChildren(el('p', { class: 'muted', text: 'Importing…' }));
      try { importResult(out, await api('/import/clickup', { method: 'POST' })); }
      catch (e) { out.replaceChildren(el('p', { class: 'error', text: e.message })); } finally { btn.disabled = false; }
    } });

    view.replaceChildren(el('h1', { text: 'Import from ClickUp' }),
      el('div', { class: 'panel' },
        el('h2', { text: 'From a file' }),
        el('p', { text: 'Upload a ClickUp export file (.json). Tools are matched on their ClickUp task. New tasks are added as hidden from the dashboard until you turn them on. No ClickUp connection is needed.' }),
        el('p', {}, el('label', { for: 'importFile', class: 'sr-only', text: 'Export file' }), fileInput),
        fileBtn, fileOut),
      el('div', { class: 'panel' },
        el('h2', { text: 'Directly from ClickUp' }),
        el('p', { text: 'Pulls the list straight from ClickUp. Needs CLICKUP_API_TOKEN set in Railway.' }),
        meta.clickupImport ? null : el('p', { class: 'muted', text: 'Off: no ClickUp token is set. Use the file import above.' }),
        btn, out));
  }

  // ---------- Router ----------
  async function render() {
    const parts = location.hash.replace(/^#\/?/, '').split('/');
    const v = parts[0] || 'tools';
    for (const a of $('nav').querySelectorAll('a')) a.classList.toggle('on', a.dataset.v === v);
    try {
      if (v === 'tools' && parts[1]) await toolView(parts[1]);
      else if (v === 'page') await pageView();
      else if (v === 'roles' && isAdmin()) await rolesView();
      else if (v === 'users' && isAdmin()) await usersView();
      else if (v === 'activity') await activityView();
      else if (v === 'import' && isAdmin()) await importView();
      else await toolsView();
    } catch (e) {
      view.replaceChildren(el('p', { class: 'error', text: e.message }));
    }
    window.scrollTo(0, 0);
  }

  $('logout').addEventListener('click', async () => {
    await fetch('/api/logout', { method: 'POST', headers: { 'x-requested-with': 'fetch', 'content-type': 'application/json' } });
    location.href = '/login';
  });

  (async () => {
    meta = await api('/meta');
    roles = await api('/roles');
    $('me').textContent = `${meta.user.email} (${meta.user.role})`;
    if (!isAdmin()) for (const a of document.querySelectorAll('[data-admin]')) a.hidden = true;
    window.addEventListener('hashchange', render);
    render();
  })().catch((e) => { view.textContent = e.message; });
})();
