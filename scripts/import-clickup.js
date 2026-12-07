// One-time (or repeatable) import from the ClickUp list into the database.
// Usage: DATABASE_URL=... CLICKUP_API_TOKEN=... node scripts/import-clickup.js
const { createDb } = require('../src/db');
const { createRegistry } = require('../src/registry');
const { importFromClickUp } = require('../src/clickup');

(async () => {
  const db = createDb(process.env.DATABASE_URL);
  await db.migrate();
  await db.seedIfEmpty();
  const registry = createRegistry(db);
  const summary = await importFromClickUp(db, registry, {
    token: process.env.CLICKUP_API_TOKEN,
    listId: process.env.CLICKUP_LIST_ID || '1600650000003043',
    user: 'clickup-import',
  });
  console.log(`Added ${summary.created}, updated ${summary.updated}, unchanged ${summary.unchanged}`);
  for (const n of summary.names) console.log('  ' + n);
  await db.close();
})().catch((e) => { console.error(e.message); process.exit(1); });
