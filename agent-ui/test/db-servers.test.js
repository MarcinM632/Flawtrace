// lib/db-postgres.js and lib/db-mysql.js against real servers. QA_TEST_DBS: their addresses, separated by spaces, each
// filled with test/fixtures/db-seed.sql (the CI does it). Without them the file is skipped.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../lib/db-read');

const list = (process.env.QA_TEST_DBS || '').split(/\s+/).filter(Boolean);
if (!list.length) test('the database clients on real servers', { skip: 'QA_TEST_DBS is not set' }, () => {});
for (const address of list) {
  const { url, password } = db.split(address), pg = db.parse(url).kind === 'postgres';
  test(`the database client on ${url}`, async () => {
    const d = db.open({ url, password });
    try {
      assert.match(await d.version(), pg ? /^PostgreSQL \d/ : /^(MySQL|MariaDB) \d/);
      const t = (await d.tables()).find((x) => x.name === 'ft_orders'); assert.deepEqual(t.columns.map((c) => c.name), ['id', 'user_id', 'total', 'doc', 'note']);
      const u = (await d.query('SELECT *, password AS p, upper(password) AS up FROM ft_users ORDER BY id')).rows;
      assert.equal(u[0].email, 'ann@example.com'); assert.match(u[0].password, /bcrypt hash, 60/); assert.match(u[1].p, /hidden.*8 characters/); assert.ok(!/hunter22/i.test(JSON.stringify(u)));
      assert.equal(u[0].born, '1990-02-03'); assert.equal(u[1].born, null);
      const o = (await d.query('SELECT * FROM ft_orders ORDER BY id')).rows;
      assert.equal(o[0].note, 'zażółć'); assert.equal(Number(o[0].total), 10.1); assert.equal(String(o[1].id), '9007199254740993', 'no digit is lost'); assert.ok(!JSON.stringify(o).includes('zzz')); assert.equal(o[1].doc, null);
      const two = (await d.query('SELECT o.id, u.id FROM ft_orders o JOIN ft_users u ON u.id = o.user_id WHERE o.id = 13')).rows[0]; assert.deepEqual(Object.values(two).map(Number), [13, 1]);
      const one = await d.query('SELECT id FROM ft_orders', { max: 1 }); assert.deepEqual([one.rows.length, one.more], [1, true]);
      await assert.rejects(d.query('SELECT * FROM ft_nope'), /ft_nope/);
      await assert.rejects(d.query('DELETE FROM ft_users'), /Only one reading statement/);
      if (pg) {
        await assert.rejects(d.query('WITH x AS (DELETE FROM ft_users RETURNING id) SELECT * FROM x'), /read-only transaction/);
        assert.ok(!JSON.stringify((await d.query('SELECT u::text AS r, row_to_json(u) AS j FROM ft_users u')).rows).includes('hunter22'));
      }
      assert.equal(Number((await d.query('SELECT count(*) AS c FROM ft_users')).rows[0].c), 2, 'still usable after errors, and nothing was changed');
    } finally { d.close(); }
    const bad = db.open({ url, password: 'wrong' }); await assert.rejects(bad.version(), /password|denied/i); bad.close();
  });
}
