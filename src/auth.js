const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { ValidationError } = require('./fields');

const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 12);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Simple in-memory brute-force guard: 10 failed logins per email+IP per 15 minutes.
const failures = new Map();
function tooManyFailures(key) {
  const now = Date.now();
  const list = (failures.get(key) || []).filter((t) => now - t < 15 * 60 * 1000);
  failures.set(key, list);
  return list.length >= 10;
}
function recordFailure(key) {
  (failures.get(key) || failures.set(key, []).get(key)).push(Date.now());
}

function createAuth(db, registry, config) {
  const { pool } = db;

  async function ensureBootstrapAdmin() {
    const { rows } = await pool.query('SELECT count(*)::int AS n FROM users');
    if (rows[0].n > 0) return null;
    const email = (config.adminEmail || '').trim().toLowerCase();
    const password = config.adminPassword || '';
    if (!email || !password) {
      console.warn('No users exist. Set ADMIN_EMAIL and ADMIN_PASSWORD to create the first admin.');
      return null;
    }
    if (password.length < 12) throw new Error('ADMIN_PASSWORD must be at least 12 characters');
    const hash = await bcrypt.hash(password, 12);
    await pool.query(`INSERT INTO users (email, name, password_hash, role) VALUES ($1,$2,$3,'admin')`, [email, 'Administrator', hash]);
    console.log(`Created first admin account for ${email}`);
    return email;
  }

  function publicUser(u) {
    return { id: u.id, email: u.email, name: u.name, role: u.role };
  }

  async function login(email, password, ip) {
    email = String(email || '').trim().toLowerCase();
    const key = `${email}|${ip}`;
    if (tooManyFailures(key)) return { error: 'Too many attempts. Try again in 15 minutes.', status: 429 };
    const { rows } = await pool.query('SELECT * FROM users WHERE email = $1 AND active', [email]);
    const u = rows[0];
    // Compare against a dummy hash when the user doesn't exist so timing doesn't reveal accounts.
    const ok = await bcrypt.compare(String(password || ''), u?.password_hash || DUMMY_HASH);
    if (!u || !u.password_hash || !ok) {
      recordFailure(key);
      return { error: 'Email or password is incorrect.', status: 401 };
    }
    failures.delete(key);
    await pool.query('UPDATE users SET last_login_at = now() WHERE id = $1', [u.id]);
    return { user: publicUser(u) };
  }

  // ---- Middleware ----
  function requireEditor(req, res, next) {
    if (req.session?.user && (req.session.user.role === 'admin' || req.session.user.role === 'editor')) return next();
    res.status(401).json({ error: 'Sign in required' });
  }
  function requireAdmin(req, res, next) {
    if (req.session?.user?.role === 'admin') return next();
    res.status(req.session?.user ? 403 : 401).json({ error: 'Admin access required' });
  }
  // Viewer access for the staff dashboard.
  //   public : anyone with the link
  //   google : any signed-in Google account in GOOGLE_ALLOWED_DOMAINS (or any admin/editor)
  //   admin  : admins and editors only
  function canViewDashboard(req) {
    if (config.dashboardAccess === 'public') return true;
    const u = req.session?.user;
    if (u && (u.role === 'admin' || u.role === 'editor')) return true;
    if (config.dashboardAccess === 'google' && req.session?.viewer) return true;
    return false;
  }

  // ---- User management ----
  async function listUsers() {
    const { rows } = await pool.query(
      'SELECT id, email, name, role, active, (password_hash IS NOT NULL) AS has_password, created_at, last_login_at FROM users ORDER BY email');
    return rows;
  }

  async function createUser({ email, name, role, password }, actor) {
    email = String(email || '').trim().toLowerCase();
    if (!EMAIL_RE.test(email)) throw new ValidationError('Enter a valid email address');
    if (!['admin', 'editor'].includes(role)) throw new ValidationError('Role must be admin or editor');
    let hash = null;
    if (password) {
      if (String(password).length < 12) throw new ValidationError('Passwords must be at least 12 characters');
      hash = await bcrypt.hash(String(password), 12);
    } else if (!config.google.enabled) {
      throw new ValidationError('Set a password (Google sign-in is not turned on yet)');
    }
    try {
      const { rows: [u] } = await pool.query(
        'INSERT INTO users (email, name, role, password_hash) VALUES ($1,$2,$3,$4) RETURNING id', [email, String(name || '').trim() || null, role, hash]);
      await registry.audit(pool, actor, 'create', 'user', u.id, `Added ${role} ${email}`);
      return u.id;
    } catch (e) {
      if (e.code === '23505') throw new ValidationError('That email already has an account');
      throw e;
    }
  }

  async function updateUser(id, { role, active, password, name }, actor) {
    const { rows: [u] } = await pool.query('SELECT * FROM users WHERE id = $1', [id]);
    if (!u) return false;
    const sets = [];
    const vals = [];
    const notes = [];
    if (role !== undefined) {
      if (!['admin', 'editor'].includes(role)) throw new ValidationError('Role must be admin or editor');
      sets.push(`role = $${vals.push(role)}`); notes.push(`role ${role}`);
    }
    if (active !== undefined) { sets.push(`active = $${vals.push(!!active)}`); notes.push(active ? 'activated' : 'deactivated'); }
    if (name !== undefined) { sets.push(`name = $${vals.push(String(name).trim() || null)}`); notes.push('name'); }
    if (password) {
      if (String(password).length < 12) throw new ValidationError('Passwords must be at least 12 characters');
      sets.push(`password_hash = $${vals.push(await bcrypt.hash(String(password), 12))}`); notes.push('password reset');
    }
    if (!sets.length) return true;
    // Never leave the system with no active admin.
    if ((role === 'editor' || active === false) && u.role === 'admin') {
      const { rows } = await pool.query(`SELECT count(*)::int AS n FROM users WHERE role = 'admin' AND active AND id <> $1`, [id]);
      if (rows[0].n === 0) throw new ValidationError('There must be at least one active admin');
    }
    vals.push(id);
    await pool.query(`UPDATE users SET ${sets.join(', ')} WHERE id = $${vals.length}`, vals);
    if (active === false || role !== undefined || password) {
      // Sign the user out everywhere so the change takes effect now.
      await pool.query(`DELETE FROM "session" WHERE (sess->'user'->>'id')::int = $1`, [id]);
    }
    await registry.audit(pool, actor, 'update', 'user', id, `${u.email}: ${notes.join(', ')}`);
    return true;
  }

  // ---- Google OAuth (OpenID Connect), off until GOOGLE_CLIENT_ID is set ----
  function googleStart(req, res) {
    if (!config.google.enabled) return res.status(404).send('Google sign-in is not configured');
    const state = crypto.randomBytes(24).toString('hex');
    const nonce = crypto.randomBytes(24).toString('hex');
    const next = typeof req.query.next === 'string' && req.query.next.startsWith('/') && !req.query.next.startsWith('//') ? req.query.next : '/';
    req.session.oauth = { state, nonce, next };
    const params = new URLSearchParams({
      client_id: config.google.clientId,
      redirect_uri: `${config.baseUrl}/auth/google/callback`,
      response_type: 'code',
      scope: 'openid email profile',
      state,
      nonce,
      prompt: 'select_account',
    });
    if (config.google.allowedDomains.length === 1) params.set('hd', config.google.allowedDomains[0]);
    req.session.save(() => res.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params}`));
  }

  async function googleCallback(req, res) {
    const saved = req.session.oauth;
    delete req.session.oauth;
    if (!config.google.enabled) return res.status(404).send('Google sign-in is not configured');
    if (!saved || typeof req.query.state !== 'string' || req.query.state !== saved.state || typeof req.query.code !== 'string') {
      return res.status(400).send('Sign-in expired. Go back and try again.');
    }
    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code: req.query.code,
        client_id: config.google.clientId,
        client_secret: config.google.clientSecret,
        redirect_uri: `${config.baseUrl}/auth/google/callback`,
        grant_type: 'authorization_code',
      }),
    });
    if (!tokenRes.ok) return res.status(502).send('Google sign-in failed. Try again.');
    const tok = await tokenRes.json();
    // The ID token came straight from Google's token endpoint over TLS, so its claims can be read
    // without a separate signature check (OpenID Connect Core 3.1.3.7). Still check aud, iss, exp and nonce.
    const claims = JSON.parse(Buffer.from(String(tok.id_token).split('.')[1] || '', 'base64url').toString('utf8') || '{}');
    const email = String(claims.email || '').toLowerCase();
    const domain = email.split('@')[1] || '';
    const valid = claims.aud === config.google.clientId
      && ['accounts.google.com', 'https://accounts.google.com'].includes(claims.iss)
      && claims.exp * 1000 > Date.now()
      && claims.nonce === saved.nonce
      && claims.email_verified === true
      && config.google.allowedDomains.includes(domain)
      && claims.hd === domain;
    if (!valid) return res.status(403).send('Sign in with your Sage Oak Google account.');

    // An admin or editor signing in with Google gets their admin role; everyone else is a viewer.
    const { rows } = await pool.query('SELECT * FROM users WHERE email = $1 AND active', [email]);
    req.session.regenerate((err) => {
      if (err) return res.status(500).send('Session error');
      if (rows[0]) {
        req.session.user = publicUser(rows[0]);
        pool.query('UPDATE users SET last_login_at = now() WHERE id = $1', [rows[0].id]).catch(() => {});
      }
      req.session.viewer = { email, name: claims.name || email };
      req.session.save(() => res.redirect(saved.next || '/'));
    });
  }

  return {
    ensureBootstrapAdmin, login, requireEditor, requireAdmin, canViewDashboard,
    listUsers, createUser, updateUser, googleStart, googleCallback,
  };
}

module.exports = { createAuth };
