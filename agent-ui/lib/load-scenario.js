// A scenario of a performance test: the steps every user goes through (sign in, search, order), checked and drafted from
// the specification. What sends it: lib/load-flow.js, in the measuring process.
const model = require('./app-model');
const plan = require('./test-data-plan');
const tech = require('./test-techniques');
const { howOf } = require('./schema');
const { SECRET_FIELD } = require('./secrets');

const MAX_STEPS = 20, MAX_PAUSE_S = 30, MAX_ACCOUNTS = 100, MAX_RECORDS = 5000;
const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
const NAME = /^[A-Za-z0-9_-]{1,40}$/, RESERVED = /^(unique|n|now|today|user|password)$/, GIVEN = /^(unique|n|now|today([+-]\d{1,4})?|user|password)$/;
const err = (m, status = 400, code = '') => Object.assign(new Error(m), { status, ...(code ? { code } : {}) });
const lastWord = (p) => model.segs(p.split('?')[0]).filter((x) => !model.isParam(x)).pop() || '';
const isSession = (p) => plan.SESSION.test(lastWord(p));

/** "user password" or "user:password", one account per line. */
function accountsOf(text) {
  const list = String(text || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((l, i) => {
    const m = l.match(/^(\S+?)(?:\s+|:)(\S.*)$/);
    if (!m) throw err(`Account ${i + 1}: write the user and the password in one line, with a space between them.`);
    return { user: m[1], password: m[2] };
  });
  if (list.length > MAX_ACCOUNTS) throw err(`At most ${MAX_ACCOUNTS} accounts.`);
  return list;
}

/** What a step does in this specification: { e, creates: resource | null, session }. */
function role(ix, endpoints, method, path) {
  const e = plan.match(endpoints, method, path.replace(plan.PLACE, 'x')), session = method === 'POST' && isSession(path);
  const r = e && ix.creates.get(e);
  return { e, creates: r && ix.creatable(r) ? r : null, session };
}

/**
 * The scenario as it is kept with the result, or an error that says which step and what is wrong.
 * @returns {{ steps: any[], pauseS: number, auth: string, own: boolean, writes: boolean, stay: string[] }}
 * own: every user signs in as itself; stay: steps whose records the API cannot delete.
 */
function check(b, endpoints, accounts = 0) {
  b = b || {};
  const given = Array.isArray(b.steps) ? b.steps : [];
  if (!given.length) throw err('Add at least one step.');
  if (given.length > MAX_STEPS) throw err(`At most ${MAX_STEPS} steps in one scenario.`);
  const ix = plan.index(endpoints), made = new Set(), names = new Map(), stay = /** @type {string[]} */ ([]);
  let writes = false, own = false;
  // What a user does once comes first, whatever the order on the page.
  const steps = [...given.filter((s) => s && s.once), ...given.filter((s) => !(s && s.once))].map((s, i) => {
    s = s || {};
    const name = String(s.name || '').trim(), once = !!s.once, bad = (m) => err(`Step ${i + 1}${name ? ` (${name.slice(0, 40)})` : ''}: ${m}`);
    if (!NAME.test(name) || RESERVED.test(name)) throw bad('give it a short name of letters, digits, "-" or "_", other than unique, n, now, today, user and password.');
    if (names.has(name)) throw bad('another step has this name.');
    const method = String(s.method || '').toUpperCase(), path = String(s.path || '').trim(), problem = plan.pathProblem(path);
    if (!METHODS.includes(method)) throw bad('choose GET, POST, PUT, PATCH or DELETE.');
    if (problem) throw bad(problem);
    let body = null; if (method !== 'GET' && method !== 'DELETE') try { body = plan.bodyFrom(s.body); } catch (x) { throw bad(x.message); }
    const { e, creates, session } = role(ix, endpoints, method, path);
    if (!e && method !== 'GET' && !session) throw bad(`the specification has no ${method} ${path.slice(0, 80)}, so what it creates could not be deleted.`);
    for (const p of [...plan.placeholders(path), ...plan.placeholders(body)]) {
      if (/^(user|password)$/.test(p)) { if (!accounts) throw bad(`{{${p}}} needs at least one account.`); own = true; }
      if (GIVEN.test(p) || names.has(p.split('.')[0])) continue;
      throw bad(given.some((x) => x && x.name === p.split('.')[0]) ? `{{${p}}} must come from an earlier step${once ? ' that also runs once' : ''}.` : `{{${p.slice(0, 40)}}} is not known. Use the name of an earlier step, user, password, unique, n, now or today+3.`);
    }
    if (session) for (const [k, v] of Object.entries(body || {})) if (SECRET_FIELD.test(k) && typeof v === 'string' && v && !plan.placeholders(v).length && !/^(client_id|grant_type)$/i.test(k)) throw bad(`write {{password}} as "${k}" and put the real one under Accounts, where it is not saved.`);
    if (method !== 'GET' && !creates && !session) {
      // Only records of the scenario may change: what other people have on the environment stays as it is.
      const own1 = (x) => { const m = x.match(/^\{\{\s*([^{}]*?)\s*\}\}$/); return !!m && made.has(m[1]); };
      const at = model.segs(path.split('?')[0]), ids = model.segs(e.path).map((x, k) => (model.isParam(x) ? at[k] : '')).filter(Boolean);
      if (!ids.every(own1) || (method === 'DELETE' && !ids.length)) throw bad(`${method} ${e.path} ${method === 'DELETE' ? 'deletes' : 'changes'} a record that exists. In a performance test it must be one this scenario creates: use {{step name}} in the path.`);
    }
    if (method !== 'GET' && !session) writes = true;
    if (creates) { made.add(name); if (!ix.item(creates, 'delete')) stay.push(name); }
    names.set(name, once);
    return { name, method, path, body, once };
  });
  if (steps.every((s) => s.once)) throw err('Add a step that every user repeats, not only the ones that run once.');
  const auth = String(b.auth || '').trim();
  if (/[\r\n]/.test(auth) || auth.length > 500) throw err('The authorization of a user must be one short line.');
  if (auth) {
    const refs = plan.placeholders(auth);
    if (!refs.length) throw err('The authorization of a user must take a value from the sign-in, such as Bearer {{login.token}}. A fixed one belongs in Sources.');
    for (const p of refs) if (!names.get(p.split('.')[0])) throw err(`Authorization: {{${p.slice(0, 40)}}} must come from a step that runs once per user.`);
    own = true;
  }
  const pause = Number(b.pauseS);
  return { steps, pauseS: b.pauseS === '' || b.pauseS === undefined || b.pauseS === null || !Number.isFinite(pause) ? 1 : Math.max(0, Math.min(MAX_PAUSE_S, Math.round(pause * 10) / 10)), auth, own, writes, stay };
}

/** The steps for the measuring process: how a body is written, which values of an answer are needed, where a new record is. */
function forWorker(scenario, endpoints) {
  const ix = plan.index(endpoints), refs = scenario.steps.flatMap((s) => [...plan.placeholders(s.path), ...plan.placeholders(s.body)]).concat(plan.placeholders(scenario.auth));
  return scenario.steps.map((s) => {
    const { e, creates: r, session } = role(ix, endpoints, s.method, s.path), del = r && ix.item(r, 'delete');
    return { ...s, how: howOf(e), session, need: [...new Set(refs.filter((p) => p.split('.')[0] === s.name))], creates: r ? { name: r.name, param: del ? del.param : '', items: { del, read: ix.item(r, 'read') } } : null };
  });
}

/* ------------------------------------------------ draft ------------------------------------------------ */
const TOKEN = /^(access_?token|auth_?token|id_?token|token|jwt)$/i;
/** Where the answer of a sign-in holds its token: "token", "data.accessToken", or ''. */
function tokenIn(op) {
  if (!op) return '';
  const r = Object.entries(op.op.responses || {}).filter(([k]) => /^2/.test(k)).map(([, x]) => tech.flat(op.doc, x))[0], c = r && r.content;
  const look = (raw, depth) => {
    const props = Object.entries(tech.flat(op.doc, raw || {}).properties || {}), hit = props.find(([k]) => TOKEN.test(k));
    if (hit) return hit[0];
    if (depth < 2) for (const [k, v] of props) { const x = look(v, depth + 1); if (x) return `${k}.${x}`; }
    return '';
  };
  return look(r && (r.schema || (c && (c['application/json'] || Object.values(c)[0] || {}).schema)), 0);
}

/**
 * The steps for one more request of the specification, with what it needs first. want: "POST /orders"; have: the steps so far.
 * @returns {{ steps: any[], notes: string[], auth: string }} only the new steps
 */
function draft(docs, endpoints, want, have = []) {
  const m = String(want || '').trim().match(/^([A-Za-z]+)\s+(\/\S*)$/), method = m ? m[1].toUpperCase() : '', path = m ? m[2] : '';
  if (!METHODS.includes(method)) throw err('Choose a request, such as GET /orders.');
  const e = endpoints.find((x) => x.method === method && x.path === path), taken = new Set(have.map((s) => s.name)), notes = /** @type {string[]} */ ([]);
  const named = (base) => { let b = base.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 34) || 'step', n = b; for (let i = 2; taken.has(n) || RESERVED.test(n); i++) n = `${b}-${i}`; taken.add(n); return n; };
  if (!e) {
    if (method !== 'GET' && !isSession(path)) throw err(`The specification has no ${method} ${path.slice(0, 80)}.`);
    const session = method !== 'GET';
    return { steps: [{ name: named(lastWord(path) || 'open'), method, path, body: session ? { username: '{{user}}', password: '{{password}}' } : null, once: session }], notes: session ? ['This sign-in is not in the specification: check the names of its fields.'] : [], auth: '' };
  }
  if (method === 'POST' && isSession(path)) {
    const d = plan.draft(docs, endpoints, [{ endpoint: want }], []), s = d.steps[d.steps.length - 1], body = s.body && !Array.isArray(s.body) ? s.body : {};
    for (const k of Object.keys(body)) if (/pass(word|wd)?$|^pwd$/i.test(k)) body[k] = '{{password}}'; else if (/^(user(_?name)?|login|e-?mail)$/i.test(k)) body[k] = '{{user}}';
    const o = tech.operations(docs).find((x) => x.method === e.method && x.path === e.path), account = plan.placeholders(body);
    if (!account.includes('password')) notes.push(`${want}: write {{user}} and {{password}} where the account belongs.`);
    // A specification that marks nothing as required: a made-up one-time code or option would only spoil the sign-in.
    else if (account.includes('user') && !tech.endpointFields(o).some((f) => f.in === 'body' && f.required)) for (const [k, v] of Object.entries(body)) if (!plan.placeholders(v).some((x) => /^(user|password)$/.test(x)) && !/^(client|grant|scope|tenant|realm|audience|organi[sz]ation|domain)/i.test(k)) delete body[k];
    const name = named(s.name), token = tokenIn(o);
    if (!token) notes.push(`If the answer of ${want} holds a token, write it as the authorization of each user: Bearer {{${name}.token}}. A sign-in with cookies needs nothing more.`);
    return { steps: [{ name, method, path, body: s.body ? body : { username: '{{user}}', password: '{{password}}' }, once: true }], notes, auth: token ? `Bearer {{${name}.${token}}}` : '' };
  }
  const ix = plan.index(endpoints);
  if (method !== 'GET' && method !== 'DELETE') {
    const d = plan.draft(docs, endpoints, [{ endpoint: `${method} ${e.path}` }], have.filter((s) => s.method !== 'GET' && s.method !== 'DELETE'));
    // A name a reading step already has: the new step gets another one, and so do the places that use it.
    const again = new Map(); for (const s of d.steps) { const n = named(s.name); if (n !== s.name) again.set(s.name, n); }
    const swap = (v) => (again.size ? JSON.parse(JSON.stringify(v), (_, x) => (typeof x === 'string' ? x.replace(plan.PLACE, (all, k) => (again.has(k) ? `{{${again.get(k)}}}` : all)) : x)) : v);
    const made = d.steps.map((s) => ({ name: again.get(s.name) || s.name, method: s.method, path: swap(s.path), body: swap(s.body), once: false })), lists = /** @type {any[]} */ ([]);
    // An id of something the scenario only reads (productId): the record a step has found, or the first one of its list.
    const found = (word) => {
      const list = endpoints.find((x) => x.method === 'GET' && !/[{}]/.test(x.path) && model.singular(model.words(lastWord(x.path)).join('')) === word && !x.params.some((p) => p.required && p.in === 'query'));
      if (!list) return '';
      const from = [...have, ...lists].reverse().find((s) => { const h = s.method === 'GET' && plan.match(endpoints, 'GET', String(s.path).replace(plan.PLACE, 'x')); return h && (h.path === list.path || (h.path.startsWith(list.path + '/{') && /^[^/]*$/.test(h.path.slice(list.path.length + 1)))); });
      if (from) return `{{${from.name}}}`;
      const name = named(lastWord(list.path) + '-list'); lists.push({ name, method: 'GET', path: list.path, body: null, once: false });
      return `{{${name}}}`;
    };
    const missing = new Set(d.notes.map((n) => (n.match(/^\S+ \S+: "([^"]+)" needs the id of a record/) || [])[1]).filter(Boolean)), solved = new Set();
    const walk = (v) => { if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { const w = missing.has(k) && k.match(/^(.+?)(?:_id|Id|ID)$/), ref = w && !plan.placeholders(x).length ? found(model.singular(model.words(w[1]).join(''))) : ''; if (ref) { v[k] = ref; solved.add(k); } else walk(x); } };
    for (const s of made) walk(s.body);
    return { steps: [...lists, ...made], notes: d.notes.filter((n) => ![...solved].some((k) => n.includes(`"${k}" needs the id of a record`))), auth: '' };
  }
  // Reading or deleting one record: one the scenario makes, or for reading one that a list of it shows.
  const steps = /** @type {any[]} */ ([]), segs = model.segs(e.path);
  const at = '/' + segs.map((x, i) => {
    if (!model.isParam(x)) return x;
    const list = '/' + segs.slice(0, i).join('/'), shape = list.replace(/\{[^}]*\}/g, '{}');
    const from = [...have, ...steps].reverse().find((s) => { const h = plan.match(endpoints, s.method, String(s.path).replace(plan.PLACE, 'x')); return h && h.path.replace(/\{[^}]*\}/g, '{}') === shape && (s.method === 'GET' ? method === 'GET' : ix.creates.has(h)); });
    if (from) return `{{${from.name}}}`;
    // /tasks/{id} reads what PUT /projects/{id}/tasks has made in an earlier step.
    const word = i && !model.isParam(segs[i - 1]) ? segs[i - 1] : '', same = (x) => !!x && x.path !== list && model.singular(x.name) === model.singular(word);
    const made = word && !/[{}]/.test(list) && [...have, ...steps].reverse().find((s) => s.method !== 'GET' && same(ix.creates.get(plan.match(endpoints, s.method, String(s.path).replace(plan.PLACE, 'x')))));
    if (made) return `{{${made.name}}}`;
    const r = ix.res.get(list), all = endpoints.find((y) => y.method === 'GET' && y.path === list);
    if (method === 'GET' && all && !/[{}]/.test(list) && !all.params.some((p) => p.required && p.in === 'query')) { const name = named(lastWord(list) + '-list'); steps.push({ name, method: 'GET', path: list, body: null, once: false }); return `{{${name}}}`; }
    const by = method === 'DELETE' && !/[{}]/.test(list) ? (r && ix.creatable(r) ? r : word && ix.maker(word)) : null;
    if (by) { const d = draft(docs, endpoints, `${by.ops.create[0].method} ${by.ops.create[0].path}`, [...have, ...steps]); d.steps.forEach((s) => taken.add(s.name)); steps.push(...d.steps); notes.push(...d.notes); return `{{${d.steps[d.steps.length - 1].name}}}`; }
    notes.push(`${method} ${e.path}: put a real value in place of ${x}.`);
    return x;
  }).join('/');
  const asked = e.params.filter((p) => p.in === 'query' && p.required);
  if (asked.length) notes.push(`${method} ${e.path}: give a value to ${asked.map((p) => p.name).join(', ')}.`);
  const name = named((method === 'DELETE' ? 'delete-' : '') + (/\{[^}]*\}$/.test(e.path) ? model.singular(lastWord(e.path)) : lastWord(e.path)));
  return { steps: [...steps, { name, method, path: at + (asked.length ? '?' + asked.map((p) => `${encodeURIComponent(p.name)}=`).join('&') : ''), body: null, once: false }], notes, auth: '' };
}

module.exports = { MAX_RECORDS, accountsOf, check, draft, forWorker, tokenIn };
