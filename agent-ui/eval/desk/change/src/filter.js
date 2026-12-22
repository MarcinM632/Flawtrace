// The list of requests by status, with the total of the amounts (ticket BENCH-5).
const requests = require('./requests');

const STATUSES = ['submitted', 'manager_approved', 'approved', 'rejected', 'withdrawn', 'expired'];

/** What this user may see, newest first; `status` keeps one status. The total is counted in cents: no rounding errors. */
function list(u, params) {
  const asked = params.getAll('status');
  if (asked.length > 1) return { status: 400, body: { error: 'Give one status' } };
  const status = asked[0] || '';
  if (status && !STATUSES.includes(status)) return { status: 400, body: { error: 'Unknown status. Use: ' + STATUSES.join(', ') } };
  const items = requests.list(u).body.items.filter((r) => !status || r.status === status);
  const cents = items.reduce((n, r) => n + Math.round(r.amount * 100), 0);
  return { status: 200, body: { items, count: items.length, totalAmount: cents / 100 } };
}

module.exports = { list, STATUSES };
