// Purchase requests: sending, deciding, changing and withdrawing (ticket BENCH-4).
const { db, add, DAY } = require('./store');

const FINANCE_FROM = 1000;
const MAX_AMOUNT = 10000;
const VALID_DAYS = 14;

const fail = (status, error) => ({ status, body: { error } });
const nameOf = (id) => db.users.find((u) => u.id === id).name;
const round = (n) => Math.round(n * 100) / 100;
const OPEN = ['submitted', 'manager_approved'];
/** The status as everyone sees it: an open request that nobody decided in time has expired. */
const statusOf = (r) => (OPEN.includes(r.status) && Date.now() - r.submittedAt > VALID_DAYS * DAY ? 'expired' : r.status);

function view(r) {
  return { id: r.id, title: r.title, amount: r.amount, status: statusOf(r), requester: nameOf(r.by), team: r.team, submittedAt: new Date(r.submittedAt).toISOString(),
    rejectionReason: r.rejectionReason || null, history: r.history.map((h) => ({ ...h, at: new Date(h.at).toISOString() })) };
}

const visible = (u, r) => u.role === 'finance' || r.by === u.id || (u.role === 'manager' && r.team === u.team);

function clean(b) {
  const title = typeof b.title === 'string' ? b.title.trim() : '';
  if (!title || title.length > 80) return { error: 'The title must have 1 to 80 characters' };
  if (typeof b.amount !== 'number' || !Number.isFinite(b.amount) || b.amount < 0.01 || b.amount > MAX_AMOUNT) return { error: 'The amount must be from 0.01 to 10000.00' };
  if (round(b.amount) !== b.amount) return { error: 'The amount can have at most 2 decimals' };
  return { title, amount: b.amount };
}

function list(u) {
  return { status: 200, body: { items: db.requests.filter((r) => visible(u, r)).map(view).reverse() } };
}

function get(u, id) {
  const r = db.requests.find((x) => x.id === Number(id));
  return r && visible(u, r) ? { status: 200, body: view(r) } : fail(404, 'No such request');
}

function create(u, b) {
  if (u.role === 'finance') return fail(403, 'Finance does not send requests');
  const c = clean(b);
  if (c.error) return fail(400, c.error);
  return { status: 201, body: view(add(u, c.title, c.amount)) };
}

const log = (r, u, action, note) => r.history.push({ at: Date.now(), by: u.name, action, ...(note ? { note } : {}) });

/** Whether this user may decide this request now; the answer that refuses, or null. */
function refuse(u, r) {
  if (!visible(u, r)) return fail(404, 'No such request');
  if (u.role === 'employee') return fail(403, 'Only a manager or finance can decide');
  if (r.by === u.id) return fail(403, 'You cannot decide your own request');
  if (statusOf(r) === 'expired') return fail(409, 'This request has expired');
  if (r.status === 'withdrawn') return fail(409, 'This request was withdrawn');
  if (['approved', 'rejected'].includes(r.status)) return fail(409, 'This request is already decided');
  if (u.role === 'manager' && r.status === 'manager_approved') return fail(409, 'This request waits for finance');
  if (u.role === 'finance' && r.status === 'submitted') return fail(409, 'The manager has not approved this request yet');
  return null;
}

function decide(u, id, action, b) {
  const r = db.requests.find((x) => x.id === Number(id));
  if (!r) return fail(404, 'No such request');
  const no = refuse(u, r);
  if (no) return no;
  if (action === 'reject') {
    if (typeof b.reason !== 'string' || !b.reason.trim()) return fail(400, 'Give a reason');
    r.status = 'rejected'; r.rejectionReason = b.reason.trim();
    log(r, u, 'rejected', r.rejectionReason);
  } else {
    r.status = u.role === 'manager' && r.amount > FINANCE_FROM ? 'manager_approved' : 'approved';
    log(r, u, 'approved');
  }
  return { status: 200, body: view(r) };
}

function change(u, id, b) {
  const r = db.requests.find((x) => x.id === Number(id));
  if (!r || !visible(u, r)) return fail(404, 'No such request');
  if (r.by !== u.id) return fail(403, 'Only the requester can change a request');
  if (!['submitted', 'manager_approved', 'rejected'].includes(statusOf(r))) return fail(409, 'This request can no longer be changed');
  const c = clean(b);
  if (c.error) return fail(400, c.error);
  r.title = c.title; r.amount = c.amount;
  if (r.status !== 'submitted') { r.status = 'submitted'; r.rejectionReason = ''; r.submittedAt = Date.now(); }
  log(r, u, 'changed');
  return { status: 200, body: view(r) };
}

function withdraw(u, id) {
  const r = db.requests.find((x) => x.id === Number(id));
  if (!r || !visible(u, r)) return fail(404, 'No such request');
  if (r.by !== u.id) return fail(403, 'Only the requester can withdraw a request');
  if (!OPEN.includes(statusOf(r))) return fail(409, 'This request can no longer be withdrawn');
  r.status = 'withdrawn';
  log(r, u, 'withdrawn');
  return { status: 200, body: view(r) };
}

module.exports = { list, get, create, decide, change, withdraw, view, visible };
