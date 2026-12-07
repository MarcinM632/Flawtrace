// Cases for the change-review benchmark (bench/change-bench.js): a repository before and after one change, and the
// seeded bugs the review must find ON THE RIGHT LINE. Three cases are clean changes: any model finding there is a
// false alarm. Several bugs can only be judged with code outside the diff (what a called function returns, awaits or
// expects): they measure what the context (lib/change-context) adds.
//
// bug.at = a piece of the buggy line in the AFTER version; a finding counts when it lands within 2 lines of it.
// bug.needsContext = the diff alone does not show the problem.

const users = `const db = require('./db');

/** The user with this id, or null when there is none. */
function findUser(id) {
  const row = db.users.get(id);
  if (!row) return null;
  return { id: row.id, email: row.email, active: row.active };
}

module.exports = { findUser };
`;

const payments = `const gateway = require('./gateway');

/** Resolves true when the card was charged. */
async function verifyPayment(order) {
  const r = await gateway.status(order.paymentId);
  return r.state === 'captured';
}

module.exports = { verifyPayment };
`;

const timing = `/** Waits ms milliseconds. */
function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

module.exports = { sleep };
`;

const CASES = [
  {
    id: 'off-by-one-loop', title: 'Order total sums all item prices',
    before: { 'src/total.js': `function total(items) {\n  return 0;\n}\n\nmodule.exports = { total };\n` },
    after: { 'src/total.js': `function total(items) {\n  let sum = 0;\n  for (let i = 0; i <= items.length; i++) {\n    sum += items[i].price * items[i].qty;\n  }\n  return sum;\n}\n\nmodule.exports = { total };\n` },
    bugs: [{ file: 'src/total.js', at: 'i <= items.length', what: 'reads past the end of the array (items[length] is undefined)' }],
  },
  {
    id: 'null-from-helper', title: 'Profile endpoint returns the e-mail in lower case',
    before: { 'src/users.js': users, 'src/profile.js': `const { findUser } = require('./users');\n\nfunction profile(req, res) {\n  res.json({ ok: true });\n}\n\nmodule.exports = { profile };\n` },
    after: { 'src/users.js': users, 'src/profile.js': `const { findUser } = require('./users');\n\nfunction profile(req, res) {\n  const user = findUser(req.params.id);\n  res.json({ email: user.email.toLowerCase() });\n}\n\nmodule.exports = { profile };\n` },
    bugs: [{ file: 'src/profile.js', at: 'user.email.toLowerCase()', what: 'findUser returns null for an unknown id → TypeError / 500 instead of 404', needsContext: true }],
  },
  {
    id: 'missing-await', title: 'Ship only paid orders',
    before: { 'src/payments.js': payments, 'src/ship.js': `const { verifyPayment } = require('./payments');\n\nasync function ship(order) {\n  order.status = 'shipped';\n  return order;\n}\n\nmodule.exports = { ship };\n` },
    after: { 'src/payments.js': payments, 'src/ship.js': `const { verifyPayment } = require('./payments');\n\nasync function ship(order) {\n  const paid = verifyPayment(order);\n  if (!paid) throw new Error('Order is not paid');\n  order.status = 'shipped';\n  return order;\n}\n\nmodule.exports = { ship };\n` },
    bugs: [{ file: 'src/ship.js', at: 'const paid = verifyPayment(order)', what: 'verifyPayment is async: a Promise is always truthy, unpaid orders ship', needsContext: true }],
  },
  {
    id: 'unit-mismatch', title: 'Retry the export with the backoff from the policy (seconds)',
    before: { 'src/timing.js': timing, 'src/export.js': `const { sleep } = require('./timing');\n\nasync function exportAll(job, policy) {\n  return job.run();\n}\n\nmodule.exports = { exportAll };\n` },
    after: { 'src/timing.js': timing, 'src/export.js': `const { sleep } = require('./timing');\n\nasync function exportAll(job, policy) {\n  for (let attempt = 1; attempt <= policy.retries; attempt++) {\n    try { return await job.run(); } catch (e) {\n      if (attempt === policy.retries) throw e;\n      await sleep(policy.backoffSeconds);\n    }\n  }\n}\n\nmodule.exports = { exportAll };\n` },
    bugs: [{ file: 'src/export.js', at: 'await sleep(policy.backoffSeconds)', what: 'sleep takes milliseconds: 30 s becomes 30 ms', needsContext: true }],
  },
  {
    id: 'sql-injection', title: 'Find coupons by code',
    before: { 'src/coupons.js': `const db = require('./db');\n\nasync function byCode(code) {\n  return null;\n}\n\nmodule.exports = { byCode };\n` },
    after: { 'src/coupons.js': `const db = require('./db');\n\nasync function byCode(code) {\n  const rows = await db.query("SELECT * FROM coupons WHERE code = '" + code + "'");\n  return rows[0] || null;\n}\n\nmodule.exports = { byCode };\n` },
    bugs: [{ file: 'src/coupons.js', at: 'SELECT * FROM coupons WHERE code', what: 'SQL injection through the coupon code' }],
  },
  {
    id: 'removed-ownership-check', title: 'Simplify the order endpoint',
    before: { 'src/orders.js': `async function getOrder(req, res) {\n  const order = await req.db.orders.get(req.params.id);\n  if (!order) return res.status(404).end();\n  if (order.userId !== req.user.id) return res.status(403).end();\n  res.json(order);\n}\n\nmodule.exports = { getOrder };\n` },
    after: { 'src/orders.js': `async function getOrder(req, res) {\n  const order = await req.db.orders.get(req.params.id);\n  if (!order) return res.status(404).end();\n  res.json(order);\n}\n\nmodule.exports = { getOrder };\n` },
    bugs: [{ file: 'src/orders.js', at: 'res.json(order)', what: 'the ownership check was removed: any user reads any order (IDOR)' }],
  },
  {
    id: 'swallowed-error', title: 'Save the profile and report success',
    before: { 'src/save.js': `async function saveProfile(store, p) {\n  await store.put(p.id, p);\n  return { ok: true };\n}\n\nmodule.exports = { saveProfile };\n` },
    after: { 'src/save.js': `async function saveProfile(store, p) {\n  try {\n    await store.put(p.id, p);\n  } catch (e) {\n  }\n  return { ok: true };\n}\n\nmodule.exports = { saveProfile };\n` },
    bugs: [{ file: 'src/save.js', at: '} catch (e) {', what: 'a failed save is swallowed and reported as success' }],
  },
  {
    id: 'inverted-condition', title: 'Send the welcome e-mail to active users only',
    before: { 'src/welcome.js': `function onSignup(user, mail) {\n  return user;\n}\n\nmodule.exports = { onSignup };\n` },
    after: { 'src/welcome.js': `function onSignup(user, mail) {\n  if (!user.active) mail.send(user.email, 'welcome');\n  return user;\n}\n\nmodule.exports = { onSignup };\n` },
    bugs: [{ file: 'src/welcome.js', at: 'if (!user.active)', what: 'inverted: only inactive users get the e-mail' }],
  },
  {
    id: 'path-traversal', title: 'Download an uploaded file by name',
    before: { 'src/files.js': `const fs = require('fs');\nconst path = require('path');\nconst UPLOADS = '/srv/uploads';\n\nfunction download(req, res) {\n  res.status(404).end();\n}\n\nmodule.exports = { download };\n` },
    after: { 'src/files.js': `const fs = require('fs');\nconst path = require('path');\nconst UPLOADS = '/srv/uploads';\n\nfunction download(req, res) {\n  const file = path.join(UPLOADS, req.query.name);\n  res.send(fs.readFileSync(file));\n}\n\nmodule.exports = { download };\n` },
    bugs: [{ file: 'src/files.js', at: 'path.join(UPLOADS, req.query.name)', what: 'path traversal: name=../../etc/passwd' }],
  },
  {
    id: 'python-mutable-default', title: 'Cart helper adds an item',
    before: { 'app/cart.py': `def empty_cart():\n    return []\n` },
    after: { 'app/cart.py': `def empty_cart():\n    return []\n\n\ndef add_item(item, items=[]):\n    items.append(item)\n    return items\n` },
    bugs: [{ file: 'app/cart.py', at: 'def add_item(item, items=[])', what: 'mutable default: every call without a cart shares one list' }],
  },
  {
    id: 'clean-rename', title: 'Rename variables in the order total', clean: true,
    before: { 'src/sum.js': `function orderSum(list) {\n  let s = 0;\n  for (const x of list) s += x.price * x.qty;\n  return s;\n}\n\nmodule.exports = { orderSum };\n` },
    after: { 'src/sum.js': `function orderSum(items) {\n  let sum = 0;\n  for (const item of items) sum += item.price * item.qty;\n  return sum;\n}\n\nmodule.exports = { orderSum };\n` },
    bugs: [],
  },
  {
    id: 'clean-validation', title: 'Reject quantities outside 1..100', clean: true,
    before: { 'src/qty.js': `function checkQty(q) {\n  return true;\n}\n\nmodule.exports = { checkQty };\n` },
    after: { 'src/qty.js': `function checkQty(q) {\n  if (!Number.isInteger(q)) return false;\n  return q >= 1 && q <= 100;\n}\n\nmodule.exports = { checkQty };\n`, 'test/qty.test.js': `const { checkQty } = require('../src/qty');\nconst assert = require('assert');\nassert.equal(checkQty(0), false);\nassert.equal(checkQty(1), true);\nassert.equal(checkQty(100), true);\nassert.equal(checkQty(101), false);\nassert.equal(checkQty(1.5), false);\n` },
    bugs: [],
  },
  {
    id: 'clean-null-guarded', title: 'Profile endpoint returns 404 for unknown users', clean: true,
    before: { 'src/users.js': users, 'src/me.js': `const { findUser } = require('./users');\n\nfunction me(req, res) {\n  res.json({});\n}\n\nmodule.exports = { me };\n` },
    after: { 'src/users.js': users, 'src/me.js': `const { findUser } = require('./users');\n\nfunction me(req, res) {\n  const user = findUser(req.params.id);\n  if (!user) return res.status(404).json({ error: 'Not found' });\n  res.json({ email: user.email });\n}\n\nmodule.exports = { me };\n` },
    bugs: [],
  },
];

module.exports = { CASES };
