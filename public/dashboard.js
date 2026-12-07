// Staff dashboard. Everything is built with textContent, never innerHTML, so admin-entered text can't inject markup.
(() => {
  const $ = (id) => document.getElementById(id);
  const el = (tag, attrs = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'class') n.className = v; else if (k === 'text') n.textContent = v ?? ''; else n.setAttribute(k, v);
    }
    for (const k of kids) if (k != null) n.append(k);
    return n;
  };
  // Logo is optional: drop the brand PNG at public/logo.png. Without it, show the name as text.
  $('logo').addEventListener('error', () => { $('logo').hidden = true; $('logoText').hidden = false; });
  if ($('logo').complete && !$('logo').naturalWidth) { $('logo').hidden = true; $('logoText').hidden = false; }
  let data = null;
  let current = null;

  function setText(id, v) { $(id).textContent = v || ''; }

  function renderStatic() {
    const s = data.settings;
    setText('pageTitle', s.page_title);
    document.title = s.page_title ? `${s.page_title} | Sage Oak` : 'Sage Oak AI Tools';
    setText('intro', s.intro);
    $('badge').hidden = !s.badge; setText('badge', s.badge);
    setText('dataOk', s.data_ok); setText('dataRedact', s.data_redact); setText('dataNever', s.data_never); setText('dataNote', s.data_note);
    setText('requestNote', s.request_note); setText('limitedIntro', s.limited_intro); setText('footer', s.footer);
    if (data.updated_at) setText('updated', `Last updated ${new Date(data.updated_at).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })}.`);

    $('steps').replaceChildren(...(s.request_steps || '').split('\n').filter((x) => x.trim()).map((x) => el('li', {}, el('span', { text: x.trim() }))));

    const item = (t) => el('li', {}, el('b', { text: t.name }), t.description ? el('span', { text: t.description }) : null);
    $('notApproved').replaceChildren(...data.not_approved.map(item));
    const reviewing = data.reviewing.map(item);
    if (data.embedded.length) {
      reviewing.push(el('li', {}, el('b', { text: s.embedded_title || 'AI inside tools we already use' }),
        el('span', { text: `${data.embedded.join(', ')}. ${s.embedded_note || ''}`.trim() })));
    }
    $('reviewing').replaceChildren(...reviewing);

    $('limitedSection').hidden = !data.limited.length;
    $('limited').replaceChildren(...data.limited.map((t) => el('tr', {}, el('th', { text: t.name }), el('td', { text: t.who }), el('td', { text: t.description }))));

    // Role tabs
    $('tabs').replaceChildren(...data.roles.map((r) => el('button', { role: 'tab', id: `tab-${r.id}`, 'data-r': r.id, 'aria-selected': 'false', 'aria-controls': 'pass', text: r.name })));

    // Matrix
    const head = el('thead', {}, el('tr', {}, el('th', { text: 'Role' }), ...data.approved.map((t) => el('th', { class: 'c', text: t.name }))));
    const body = el('tbody', {}, ...data.roles.map((r) => el('tr', { 'data-r': r.id }, el('th', { text: r.name }),
      ...data.approved.map((t) => { const a = t.access[r.id]; return el('td', { class: `c ${a.level}`, text: a.label }); }))));
    $('matrix').replaceChildren(head, body);
  }

  function show(id) {
    const r = data.roles.find((x) => x.id === id) || data.roles[0];
    if (!r) return;
    current = r.id;
    for (const b of $('tabs').querySelectorAll('button')) {
      const on = b.dataset.r === r.id;
      b.setAttribute('aria-selected', on);
      b.tabIndex = on ? 0 : -1;
    }
    setText('passTitle', r.name);
    setText('passWho', r.who);
    $('passTools').replaceChildren(...data.approved.map((t) => {
      const a = t.access[r.id];
      return el('div', { class: 'tool' }, el('b', { text: t.name }), el('span', { text: t.description }), el('em', { class: `badge ${a.level}`, text: a.label }));
    }));
    setText('passNote', r.note);
    for (const tr of document.querySelectorAll('#matrix tbody tr')) tr.classList.toggle('on', tr.dataset.r === r.id);
    try { localStorage.setItem('aiRole', r.id); } catch {}
  }

  async function load() {
    const res = await fetch('/api/dashboard', { credentials: 'same-origin', cache: 'no-store' });
    if (res.status === 401) { location.href = `/login?next=${encodeURIComponent(location.pathname)}`; return false; }
    if (!res.ok) throw new Error(`Dashboard request failed: ${res.status}`);
    data = await res.json();
    renderStatic();
    let start = current || location.hash.slice(1);
    if (!data.roles.some((r) => r.id === start)) { try { start = localStorage.getItem('aiRole'); } catch {} }
    show(start);
    return true;
  }

  $('tabs').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    history.replaceState(null, '', `#${b.dataset.r}`);
    show(b.dataset.r);
  });
  $('tabs').addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    const bs = [...$('tabs').querySelectorAll('button')];
    let i = bs.findIndex((b) => b.getAttribute('aria-selected') === 'true');
    i = (i + (e.key === 'ArrowRight' ? 1 : bs.length - 1)) % bs.length;
    bs[i].focus(); bs[i].click();
  });
  window.addEventListener('hashchange', () => data && show(location.hash.slice(1)));

  // Live updates: the server pushes an event whenever an admin saves a change.
  function liveStatus(text, cls) {
    const l = $('live'); l.className = `live ${cls || ''}`; setText('liveText', text);
  }
  let flashTimer;
  function connect() {
    const es = new EventSource('/api/events');
    es.onopen = () => liveStatus('Live', 'on');
    es.addEventListener('changed', async () => {
      try {
        await load();
        liveStatus('Updated just now', 'on flash');
        clearTimeout(flashTimer);
        flashTimer = setTimeout(() => liveStatus('Live', 'on'), 6000);
      } catch (e) { console.error(e); }
    });
    es.onerror = () => liveStatus('Reconnecting…', '');
  }
  // Safety net if the live connection is blocked by a proxy: refresh every 5 minutes.
  setInterval(() => load().catch(() => {}), 5 * 60 * 1000);

  load().then((ok) => ok && connect()).catch((e) => { console.error(e); liveStatus('Could not load the registry', ''); });
})();
