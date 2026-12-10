// Direct reads and edits of the gateway database from the gateway tests: the SQLite file in the data folder, or the
// PostgreSQL database of DATABASE_URL when the suite runs against PostgreSQL (see cloud-postgres.test.js).
const path = require('node:path');
const { numbered } = require('../cloud/db');

/** Runs one statement; returns the first row (or null). */
async function sql(dataDir, query, ...args) {
  if (process.env.DATABASE_URL) {
    const pg = require(process.env.QA_PG_MODULE || 'pg');
    const c = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await c.connect();
    try { const r = await c.query(numbered(query), args); return r.rows[0] || null; } finally { await c.end(); }
  }
  const { DatabaseSync } = require('node:sqlite');
  const d = new DatabaseSync(path.join(dataDir, 'gateway.db'));
  try { const st = d.prepare(query); return /^\s*select/i.test(query) ? (st.get(...args) || null) : (st.run(...args), null); } finally { d.close(); }
}
module.exports = { sql };
