const fs = require('fs');
const path = require('path');
const { Pool, types } = require('pg');
const { EventEmitter } = require('events');

// Return DATE columns as 'YYYY-MM-DD' strings and NUMERIC as numbers.
types.setTypeParser(1082, (v) => v);
types.setTypeParser(1700, (v) => (v === null ? null : Number(v)));

const CHANNEL = 'registry_changed';

function createDb(databaseUrl) {
  if (!databaseUrl) throw new Error('DATABASE_URL is not set');
  const needsSsl = /sslmode=require/.test(databaseUrl);
  const pool = new Pool({ connectionString: databaseUrl, max: 10, ssl: needsSsl ? { rejectUnauthorized: false } : undefined });
  const events = new EventEmitter();
  events.setMaxListeners(0);
  let listener = null;

  async function migrate() {
    const sql = fs.readFileSync(path.join(__dirname, '..', 'db', 'schema.sql'), 'utf8');
    await pool.query(sql);
  }

  async function seedIfEmpty() {
    const { rows } = await pool.query('SELECT count(*)::int AS n FROM tools');
    if (rows[0].n > 0) return false;
    const seed = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'db', 'seed.json'), 'utf8'));
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      for (const r of seed.roles) {
        await client.query(
          `INSERT INTO roles (id, name, who, note, sort) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (id) DO NOTHING`,
          [r.id, r.name, r.who, r.note, r.sort]
        );
      }
      for (const [k, v] of Object.entries(seed.settings)) {
        await client.query(`INSERT INTO settings (key, value) VALUES ($1,$2) ON CONFLICT (key) DO NOTHING`, [k, v]);
      }
      const roleIds = seed.roles.map((r) => r.id);
      for (const t of seed.tools) {
        const { rows: [row] } = await client.query(
          `INSERT INTO tools (clickup_id, name, status, vendor, lane, tool_type, show_on_dashboard, public_name,
                              public_description, limited_group, sort, it_notes, updated_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'seed') RETURNING id`,
          [t.clickup_id, t.name, t.status, t.vendor || null, t.lane || null, t.tool_type || null,
           !!t.show_on_dashboard, t.public_name || null, t.public_description || null, t.limited_group || null,
           t.sort ?? 100, t.it_notes || null]
        );
        if (t.access) {
          for (const roleId of roleIds) {
            const [level, label] = t.access[roleId] || ['no'];
            await client.query(
              `INSERT INTO role_access (tool_id, role_id, level, label) VALUES ($1,$2,$3,$4)`,
              [row.id, roleId, level, label || null]
            );
          }
        }
      }
      await client.query(`INSERT INTO audit_log (user_email, action, entity, summary) VALUES ('system','import','seed',$1)`,
        [`Seeded ${seed.tools.length} tools and ${seed.roles.length} roles`]);
      await client.query('COMMIT');
      return true;
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  }

  // Tell every app instance (and every open dashboard) that data changed.
  async function notifyChanged(what = 'registry') {
    await pool.query('SELECT pg_notify($1, $2)', [CHANNEL, JSON.stringify({ what, at: new Date().toISOString() })]);
  }

  async function listen() {
    listener = await pool.connect();
    listener.on('notification', (msg) => {
      if (msg.channel === CHANNEL) events.emit('changed', msg.payload);
    });
    listener.on('error', (err) => {
      console.error('LISTEN connection error, reconnecting in 5s:', err.message);
      try { listener.release(true); } catch {}
      listener = null;
      setTimeout(() => listen().catch((e) => console.error('LISTEN reconnect failed:', e.message)), 5000);
    });
    await listener.query(`LISTEN ${CHANNEL}`);
  }

  async function close() {
    if (listener) { try { listener.release(true); } catch {} }
    await pool.end();
  }

  return { pool, events, migrate, seedIfEmpty, notifyChanged, listen, close };
}

module.exports = { createDb };
