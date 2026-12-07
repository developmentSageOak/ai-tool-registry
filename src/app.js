const path = require('path');
const crypto = require('crypto');
const express = require('express');
const session = require('express-session');
const PgSession = require('connect-pg-simple')(session);
const helmet = require('helmet');

const { createDb } = require('./db');
const { createRegistry } = require('./registry');
const { createAuth } = require('./auth');
const { importFromClickUp, importTasks, parseExportFile } = require('./clickup');
const { FIELDS, STATUSES, ValidationError } = require('./fields');

function loadConfig(env = process.env) {
  const production = env.NODE_ENV === 'production';
  const baseUrl = (env.BASE_URL || (env.RAILWAY_PUBLIC_DOMAIN ? `https://${env.RAILWAY_PUBLIC_DOMAIN}` : `http://localhost:${env.PORT || 3000}`)).replace(/\/$/, '');
  const sessionSecret = env.SESSION_SECRET || (production ? null : 'dev-only-secret-change-me');
  if (!sessionSecret || sessionSecret.length < 32 && production) throw new Error('SESSION_SECRET must be set (32+ random characters) in production');
  const dashboardAccess = (env.DASHBOARD_ACCESS || 'public').toLowerCase();
  if (!['public', 'google', 'admin'].includes(dashboardAccess)) throw new Error('DASHBOARD_ACCESS must be public, google or admin');
  const google = {
    clientId: env.GOOGLE_CLIENT_ID || '',
    clientSecret: env.GOOGLE_CLIENT_SECRET || '',
    allowedDomains: (env.GOOGLE_ALLOWED_DOMAINS || 'sageoak.education').split(',').map((d) => d.trim().toLowerCase()).filter(Boolean),
  };
  google.enabled = !!(google.clientId && google.clientSecret);
  if (dashboardAccess === 'google' && !google.enabled) throw new Error('DASHBOARD_ACCESS=google needs GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET');
  return {
    production,
    port: Number(env.PORT || 3000),
    baseUrl,
    databaseUrl: env.DATABASE_URL,
    sessionSecret,
    adminEmail: env.ADMIN_EMAIL,
    adminPassword: env.ADMIN_PASSWORD,
    dashboardAccess,
    google,
    clickup: { token: env.CLICKUP_API_TOKEN || '', listId: env.CLICKUP_LIST_ID || '1600650000003043' },
  };
}

async function createApp(config) {
  const db = createDb(config.databaseUrl);
  await db.migrate();
  await db.seedIfEmpty();
  await db.listen();
  const registry = createRegistry(db);
  const auth = createAuth(db, registry, config);
  await auth.ensureBootstrapAdmin();

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1); // Railway terminates TLS at its proxy

  app.use(helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
        fontSrc: ["'self'", 'https://fonts.gstatic.com'],
        imgSrc: ["'self'", 'data:', 'https://ik.imagekit.io'],
        connectSrc: ["'self'"],
        formAction: ["'self'", 'https://accounts.google.com'],
        frameAncestors: ["'none'"],
        upgradeInsecureRequests: config.production ? [] : null,
      },
    },
    strictTransportSecurity: config.production,
  }));

  app.get('/healthz', async (req, res) => {
    try { await db.pool.query('SELECT 1'); res.json({ ok: true }); } catch { res.status(503).json({ ok: false }); }
  });

  app.use(session({
    store: new PgSession({ pool: db.pool, tableName: 'session', createTableIfMissing: false }),
    name: 'registry.sid',
    secret: config.sessionSecret,
    resave: false,
    saveUninitialized: false,
    rolling: true,
    cookie: { httpOnly: true, sameSite: 'lax', secure: config.production, maxAge: 8 * 60 * 60 * 1000 },
  }));

  // Export files from ClickUp can be larger than a normal admin save.
  const jsonSmall = express.json({ limit: '200kb' });
  const jsonLarge = express.json({ limit: '5mb' });
  app.use((req, res, next) => (req.path === '/api/admin/import/file' ? jsonLarge : jsonSmall)(req, res, next));

  // CSRF guard: every state-changing API call must be a same-origin fetch with a JSON body.
  app.use('/api', (req, res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD') return next();
    if (req.get('x-requested-with') !== 'fetch') return res.status(403).json({ error: 'Missing request header' });
    const origin = req.get('origin');
    if (origin && origin !== config.baseUrl && origin !== `${req.protocol}://${req.get('host')}`) {
      return res.status(403).json({ error: 'Cross-origin request refused' });
    }
    next();
  });

  const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
  const who = (req) => req.session.user.email;
  const idParam = (req) => {
    const id = Number.parseInt(req.params.id, 10);
    if (!Number.isFinite(id) || id < 1) throw new ValidationError('Bad id');
    return id;
  };

  // ---- Auth ----
  app.post('/api/login', wrap(async (req, res) => {
    const r = await auth.login(req.body?.email, req.body?.password, req.ip);
    if (r.error) return res.status(r.status).json({ error: r.error });
    req.session.regenerate((err) => {
      if (err) return res.status(500).json({ error: 'Session error' });
      req.session.user = r.user;
      req.session.save(() => res.json({ user: r.user }));
    });
  }));
  app.post('/api/logout', (req, res) => {
    req.session.destroy(() => { res.clearCookie('registry.sid'); res.json({ ok: true }); });
  });
  app.get('/api/me', (req, res) => {
    res.json({
      user: req.session.user || null,
      viewer: req.session.viewer || null,
      google: config.google.enabled,
      dashboardAccess: config.dashboardAccess,
    });
  });
  app.get('/auth/google', auth.googleStart);
  app.get('/auth/google/callback', wrap(auth.googleCallback));

  // ---- Staff dashboard ----
  const dashboardGate = (req, res, next) => {
    if (auth.canViewDashboard(req)) return next();
    if (req.path.startsWith('/api/')) return res.status(401).json({ error: 'Sign in required' });
    return res.redirect(`/login?next=${encodeURIComponent(req.originalUrl)}`);
  };
  app.get('/api/dashboard', dashboardGate, wrap(async (req, res) => {
    res.set('cache-control', 'no-store');
    res.json(await registry.getDashboard());
  }));

  // Server-sent events: one message each time an admin saves a change.
  const streams = new Set();
  db.events.on('changed', (payload) => {
    for (const s of streams) s.write(`event: changed\ndata: ${payload}\n\n`);
  });
  const heartbeat = setInterval(() => { for (const s of streams) s.write(': ping\n\n'); }, 25000);
  heartbeat.unref();
  app.get('/api/events', dashboardGate, (req, res) => {
    res.set({ 'content-type': 'text/event-stream', 'cache-control': 'no-cache, no-transform', connection: 'keep-alive', 'x-accel-buffering': 'no' });
    res.flushHeaders();
    res.write('retry: 5000\n\n');
    streams.add(res);
    req.on('close', () => streams.delete(res));
  });

  // ---- Admin API ----
  const admin = express.Router();
  admin.use(auth.requireEditor);

  admin.get('/meta', (req, res) => res.json({ fields: FIELDS, statuses: STATUSES, user: req.session.user, clickupImport: !!config.clickup.token }));
  admin.get('/tools', wrap(async (req, res) => res.json(await registry.listTools())));
  admin.get('/tools/:id', wrap(async (req, res) => {
    const t = await registry.getTool(idParam(req));
    t ? res.json(t) : res.status(404).json({ error: 'Not found' });
  }));
  admin.post('/tools', wrap(async (req, res) => res.status(201).json(await registry.createTool(req.body || {}, who(req)))));
  admin.put('/tools/:id', wrap(async (req, res) => {
    const t = await registry.updateTool(idParam(req), req.body || {}, who(req));
    t ? res.json(t) : res.status(404).json({ error: 'Not found' });
  }));
  admin.delete('/tools/:id', auth.requireAdmin, wrap(async (req, res) => {
    (await registry.deleteTool(idParam(req), who(req))) ? res.json({ ok: true }) : res.status(404).json({ error: 'Not found' });
  }));

  admin.get('/roles', wrap(async (req, res) => res.json(await registry.listRoles())));
  admin.put('/roles', auth.requireAdmin, wrap(async (req, res) => res.json(await registry.saveRoles(req.body?.roles, who(req)))));
  admin.get('/settings', wrap(async (req, res) => res.json(await registry.getSettings())));
  admin.put('/settings', wrap(async (req, res) => res.json(await registry.saveSettings(req.body || {}, who(req)))));
  admin.get('/audit', wrap(async (req, res) => res.json(await registry.listAudit(Number(req.query.limit) || 100))));

  admin.post('/import/clickup', auth.requireAdmin, wrap(async (req, res) => {
    const summary = await importFromClickUp(db, registry, { ...config.clickup, user: who(req) });
    res.json(summary);
  }));

  admin.post('/import/file', auth.requireAdmin, wrap(async (req, res) => {
    const tasks = parseExportFile(req.body);
    res.json(await importTasks(db, registry, tasks, who(req), 'ClickUp file import'));
  }));

  admin.get('/users', auth.requireAdmin, wrap(async (req, res) => res.json(await auth.listUsers())));
  admin.post('/users', auth.requireAdmin, wrap(async (req, res) => res.status(201).json({ id: await auth.createUser(req.body || {}, who(req)) })));
  admin.put('/users/:id', auth.requireAdmin, wrap(async (req, res) => {
    (await auth.updateUser(idParam(req), req.body || {}, who(req))) ? res.json({ ok: true }) : res.status(404).json({ error: 'Not found' });
  }));

  app.use('/api/admin', admin);
  app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

  // ---- Pages ----
  const pub = path.join(__dirname, '..', 'public');
  app.get('/login', (req, res) => res.sendFile(path.join(pub, 'login.html')));
  app.get(['/admin', '/admin/'], (req, res) => {
    if (!req.session.user) return res.redirect('/login?next=/admin');
    res.sendFile(path.join(pub, 'admin', 'index.html'));
  });
  app.get('/', dashboardGate, (req, res) => res.sendFile(path.join(pub, 'index.html')));
  app.use(express.static(pub, { index: false, maxAge: config.production ? '1h' : 0 }));

  // ---- Errors ----
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err instanceof ValidationError) return res.status(400).json({ error: err.message });
    if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON' });
    if (err?.type === 'entity.too.large') return res.status(413).json({ error: 'File is too large' });
    const ref = crypto.randomBytes(4).toString('hex');
    console.error(`[${ref}]`, err);
    res.status(500).json({ error: `Something went wrong (ref ${ref})` });
  });

  async function close() {
    clearInterval(heartbeat);
    for (const s of streams) s.end();
    await db.close();
  }

  return { app, db, registry, auth, close };
}

module.exports = { createApp, loadConfig };
