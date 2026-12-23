// The users of a scenario (lib/load-scenario.js), in the measuring process of a performance test: each one signs in once,
// then goes through the steps again and again. Every record that is created is told at once, so that it can be deleted.
const { performance } = require('perf_hooks');
const plan = require('./test-data-plan');
const { encode, withBody } = require('./schema');

const CLEAN_AT_ONCE = 10;
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
const say = (e) => String((e && e.message) || e);

/** A value of an answer by its path: "data.token", "items.0.id". Only a plain value can go into a request. */
function valueAt(json, at) {
  let v = json; for (const k of at.split('.')) v = v !== null && typeof v === 'object' && Object.prototype.hasOwnProperty.call(v, k) ? v[k] : undefined;
  return ['string', 'number', 'boolean'].includes(typeof v) && v !== '' ? v : undefined;
}
/** The id of the record an answer shows; of a list the first one. */
function idIn(json) {
  const rows = Array.isArray(json) ? json : null, id = rows ? undefined : plan.idOf(json, {});
  if (id !== undefined) return id;
  const list = rows || (json && typeof json === 'object' ? Object.values(json).find(Array.isArray) || (json.data && typeof json.data === 'object' ? Object.values(json.data).find(Array.isArray) : null) : null) || [];
  return list.length ? plan.idOf(list[0], {}) : undefined;
}
/** Cookies the way a browser keeps them, for one address. */
function keepCookies(jar, headers) {
  for (const c of [headers['set-cookie'] || []].flat()) {
    const [pair, ...rest] = String(c).split(';'), i = pair.indexOf('='); if (i < 1) continue;
    const k = pair.slice(0, i).trim(), v = pair.slice(i + 1).trim(), age = rest.map((x) => x.trim().match(/^max-age=(-?\d+)$/i)).find(Boolean), end = rest.map((x) => x.trim().match(/^expires=(.+)$/i)).find(Boolean);
    if ((age && Number(age[1]) <= 0) || (!age && end && Date.parse(end[1]) < Date.now())) jar.delete(k); else jar.set(k, v);
  }
}

/**
 * p: the plan of lib/load.js with p.flow = { steps, auth, own, accounts, pauseMs, tag, max }.
 * tools: { send(method, path, headers, body, keep), step(users, rows, secs, extra) -> result line, headers, ctl: { stop, alone: the app has ended } }.
 */
async function runFlow(p, emit, { send, step: measure, ctl }) {
  const f = p.flow, once = f.steps.filter((s) => s.once), main = f.steps.filter((s) => !s.once), at = new Map(f.steps.map((s, i) => [s, i]));
  const isAuth = (k) => k.toLowerCase() === 'authorization';
  // A user who signs in is nobody else: the Authorization of Sources is left out, another header such as an API key stays.
  const shared = Object.fromEntries(Object.entries(p.headers).filter(([k]) => !(f.own && isAuth(k))));
  let turn = 0, made = 0, maybe = 0, open = 0, over = false, dead = '';
  /** @type {any} */ let rec = null;
  /** @type {Promise<void> | null} */ let gate = null;
  let lift = () => {};
  const ended = () => over || ctl.stop || !!dead;
  const nap = async (ms) => { for (const until = performance.now() + ms; !ended();) { const left = until - performance.now(); if (left <= 0) break; await wait(Math.min(left, 100)); } };
  const newUser = (k) => ({ k, jar: new Map(), ids: /** @type {any} */ ({}), auth: '', in: false, records: /** @type {any[]} */ ([]), ...(f.accounts.length ? { account: f.accounts[k % f.accounts.length] } : {}) });
  const hide = (u, s) => [...Object.values(p.headers), u.auth, ...(u.account ? [u.account.password] : []), ...u.jar.values()].flatMap((x) => [x, ...String(x || '').split(/\s+/).slice(1)]).filter((x) => x && x.length > 3).reduce((t, x) => t.split(x).join('***'), String(s)).replace(/\s+/g, ' ').trim().slice(0, 200);
  const headersOf = (u) => ({ ...shared, accept: 'application/json', ...(u.auth ? { authorization: u.auth } : {}), ...(u.jar.size ? { cookie: [...u.jar].map(([k, v]) => `${k}=${v}`).join('; ') } : {}) });

  /** One request. '' when it went well, 'end' when the test is over, otherwise what went wrong. */
  async function one(u, s, n, ids, spent) {
    const has = { n, tag: f.tag, ids }, path = plan.fill(s.path, has, true), body = s.body === null ? null : plan.fill(s.body, has);
    const enc = encode(body === null ? undefined : body, s.how);
    let bytes = /** @type {any} */ (enc.body), extra = enc.headers;
    if (bytes instanceof FormData) { const r = new Response(bytes); extra = { 'Content-Type': r.headers.get('content-type') }; bytes = Buffer.from(await r.arrayBuffer()); }
    const headers = withBody(headersOf(u), { ...enc, headers: extra });
    while (gate) await gate;
    if (ended()) return 'end';
    if (s.creates && made + open >= f.max) { dead = `the limit of ${f.max} created records for one test was reached`; return 'end'; }
    open++;
    const into = rec, r = await send(s.method, path, headers, bytes, !!(s.need.length || s.creates || s.method === 'POST'));
    const row = [at.get(s), r.ms, r.status, r.why];
    try {
      keepCookies(u.jar, r.headers);
      const ok = r.status >= 200 && r.status < 400;
      if (s.creates && !r.status) maybe++;
      if (!ok) return `answered ${r.status || r.why}${r.text ? ': ' + hide(u, r.text) : ''}`.replace('answered timeout', 'got no answer in time');
      let json = null; try { json = r.text ? JSON.parse(r.text) : null; } catch (_) { /* not JSON */ }
      const c = s.creates, id = c ? plan.idOf(json, { name: c.name, param: c.param, location: String(r.headers.location || '') }) : idIn(json);
      if (c || (r.status === 201 && !s.session && id !== undefined && plan.isNew(id, path, body))) {
        made++;
        const where = c && id !== undefined ? plan.where(c.items, path, id, body) : { del: null, read: null }, x = { step: s.name, n: made, id: id === undefined ? null : id, ...where, about: plan.about(body) };
        u.records.push(x); emit({ made: x });
      }
      if (s.method === 'DELETE') { const gone = path.split('?')[0], i = u.records.findIndex((x) => x.del === gone); if (i >= 0) { u.records.splice(i, 1); emit({ gone }); } }
      for (const k of s.need) {
        const v = k === s.name ? id : valueAt(json, k.slice(s.name.length + 1));
        if (v === undefined) { row[2] = 0; row[3] = k === s.name ? 'no id in the answer' : `no "${k.slice(s.name.length + 1)}" in the answer`; return `answered ${r.status}, but there is ${row[3]}${r.text ? ': ' + hide(u, r.text) : ''}`; }
        ids[k] = [v];
      }
      return '';
    } finally {
      open--; spent.ms += r.ms;
      if (into && into === rec) into.rows.push(row);
    }
  }
  /** All steps of a list once. { ok } or { step, why }. */
  async function pass(u, steps, pauseMs, ids) {
    const n = ++turn, spent = { ms: 0 };
    if (u.account) { ids.user = [u.account.user]; ids.password = [u.account.password]; }
    for (const s of steps) {
      let why; try { why = await one(u, s, n, ids, spent); } catch (e) { why = say(e); }
      if (why) return { ok: false, step: s, why, ms: spent.ms };
      await nap(pauseMs);
    }
    return { ok: true, step: null, why: '', ms: spent.ms };
  }
  async function enter(u, pauseMs) {
    const r = await pass(u, once, pauseMs, u.ids);
    if (r.ok) { if (f.auth) u.auth = plan.fill(f.auth, { n: u.k + 1, tag: f.tag, ids: Object.fromEntries(Object.entries(u.ids).map(([k, v]) => [k, v.map(String)])) }); u.in = true; }
    return r;
  }
  async function live(u, late) {
    await nap(late);
    while (!ended()) {
      if (!u.in) { if (!(await enter(u, f.pauseMs)).ok) await nap(1000); continue; }
      const r = await pass(u, main, f.pauseMs, { ...u.ids });
      if (r.why === 'end') break;
      if (rec) { if (r.ok) rec.flows.push(r.ms); else rec.broken++; }
      if (!r.ok) await nap(Math.max(f.pauseMs, 200));
    }
  }

  // One pass first: a scenario that does not work is not worth loading.
  const users = [newUser(0)], loops = [];
  let first = await enter(users[0], 0);
  if (first.ok) first = await pass(users[0], main, 0, { ...users[0].ids });
  if (!first.ok && first.why !== 'end' && first.step) emit({ error: `The scenario stopped before the load. Step "${first.step.name}": ${first.step.method} ${first.step.path} ${first.why}` });
  else if (!ended()) {
    for (const count of p.steps) {
      const me = rec = { rows: /** @type {any[]} */ ([]), flows: /** @type {number[]} */ ([]), broken: 0 }, t0 = performance.now(), fresh = [];
      if (loops.length < count) { while (users.length < count) users.push(newUser(users.length)); for (let k = loops.length + fresh.length; k < count; k++) fresh.push(users[k]); }
      const close = measure(count, me);
      fresh.forEach((u, i) => loops.push(live(u, (Math.min(p.stepMs / 4, Math.max(200, f.pauseMs)) * i) / fresh.length)));
      const guard = setInterval(() => { const last = me.rows.slice(-50); if (me.rows.length >= 20 && last.filter((r) => !r[2] || r[2] >= 500).length > last.length * 0.8) dead = dead || 'almost every request failed'; }, 500);
      await nap(p.stepMs);
      clearInterval(guard);
      gate = new Promise((ok) => { lift = ok; });
      while (open) await wait(5);
      rec = null;
      emit(close((performance.now() - t0) / 1000));
      if (ended()) break;
      gate = null; lift();
    }
    if (dead) emit({ stopped: dead });
  }
  over = true; gate = null; lift();
  await Promise.all(loops);

  // Each user deletes its own records, the newest first; what stays is deleted by the app (lib/test-data.js). When the app
  // is gone, nobody else knows the last ones, so everything is deleted here.
  if ((f.own || ctl.alone) && users.some((u) => u.records.length)) {
    emit({ cleaning: true });
    let i = 0;
    await Promise.all(Array.from({ length: CLEAN_AT_ONCE }, async () => {
      while (i < users.length) {
        const u = users[i++];
        for (const x of [...u.records].reverse()) {
          if (!x.del) continue;
          const d = await send('DELETE', x.del, headersOf(u), undefined, false), absent = d.status === 404 || d.status === 410;
          if (!(d.status >= 200 && d.status < 300) && !absent) continue;
          const g = x.read ? await send('GET', x.read, headersOf(u), undefined, false) : null;
          if (!g || g.status === 404 || g.status === 410) emit({ gone: x.del });
        }
      }
    }));
  }
  emit({ done: true, maybe });
}

module.exports = { idIn, keepCookies, runFlow, valueAt };
