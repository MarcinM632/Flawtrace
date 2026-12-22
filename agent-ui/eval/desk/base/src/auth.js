// Sign-in with a user name and a password; a bearer token for one working day.
const crypto = require('crypto');
const { db, hash } = require('./store');

const publicUser = (u) => ({ id: u.id, username: u.username, name: u.name, role: u.role, team: u.team });

function login(b) {
  const { username, password } = b || {};
  if (typeof username !== 'string' || typeof password !== 'string' || !username || !password) return { status: 400, body: { error: 'User name and password are required' } };
  const u = db.users.find((x) => x.username === username.trim().toLowerCase());
  if (!u || u.passwordHash !== hash(password)) return { status: 401, body: { error: 'Wrong user name or password' } };
  const token = crypto.randomBytes(16).toString('hex');
  db.tokens.set(token, { userId: u.id, expires: Date.now() + 8 * 3600 * 1000 });
  return { status: 200, body: { token, user: publicUser(u) } };
}

/** The signed-in user of a request, or null. */
function userOf(req) {
  const m = String(req.headers.authorization || '').match(/^Bearer\s+(\S+)$/i);
  const t = m && db.tokens.get(m[1]);
  return t && t.expires > Date.now() ? db.users.find((u) => u.id === t.userId) : null;
}

module.exports = { login, userOf, publicUser };
