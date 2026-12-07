(() => {
  const params = new URLSearchParams(location.search);
  const raw = params.get('next') || '/admin';
  const next = raw.startsWith('/') && !raw.startsWith('//') ? raw : '/admin';
  fetch('/api/me').then((r) => r.json()).then((me) => {
    if (me.google) {
      const g = document.getElementById('google');
      g.href = `/auth/google?next=${encodeURIComponent(next)}`;
      g.hidden = false;
      document.getElementById('or').hidden = false;
    }
  }).catch(() => {});
  document.getElementById('form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const err = document.getElementById('error');
    err.textContent = '';
    const res = await fetch('/api/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-requested-with': 'fetch' },
      body: JSON.stringify({ email: f.get('email'), password: f.get('password') }),
    });
    if (res.ok) { location.href = next; return; }
    const body = await res.json().catch(() => ({}));
    err.textContent = body.error || 'Sign-in failed.';
  });
})();
