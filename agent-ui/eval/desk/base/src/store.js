// Data in memory: users, teams and requests. Starts fresh with every start of the server.
const crypto = require('crypto');

const DAY = 24 * 3600 * 1000;
const hash = (p) => crypto.createHash('sha256').update('desk:' + p).digest('hex');
const user = (id, username, name, role, team, password) => ({ id, username, name, role, team, passwordHash: hash(password) });

const db = {
  users: [
    user(1, 'anna', 'Anna Nowak', 'employee', 'Design', 'Anna-pass-1'),
    user(2, 'ben', 'Ben Lis', 'employee', 'Design', 'Ben-pass-2'),
    user(3, 'marek', 'Marek Zych', 'manager', 'Design', 'Marek-pass-3'),
    user(4, 'olga', 'Olga Wrona', 'manager', 'Sales', 'Olga-pass-4'),
    user(5, 'filip', 'Filip Kos', 'finance', 'Finance', 'Filip-pass-5'),
    user(6, 'sara', 'Sara Bak', 'employee', 'Sales', 'Sara-pass-6'),
  ],
  requests: [],
  tokens: new Map(),
  seq: 0,
};

/** A new request of a user, `ageDays` old (0: now). */
function add(by, title, amount, ageDays = 0) {
  const at = Date.now() - ageDays * DAY;
  const r = { id: ++db.seq, title, amount, by: by.id, team: by.team, status: 'submitted', submittedAt: at, history: [{ at, by: by.name, action: 'submitted' }] };
  db.requests.push(r);
  return r;
}

const [anna, ben, , , , sara] = db.users;
add(anna, 'Drawing tablet', 850, 20);
add(ben, 'Standing desk', 640, 15);
add(anna, 'Office chair', 480, 13);
add(sara, 'Conference ticket', 1250, 3);
add(ben, 'Colour printer', 2300, 2);
add(sara, 'Headset', 199.99, 1);

module.exports = { db, hash, add, DAY };
