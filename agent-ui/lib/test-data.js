// Test data without a model: prepares a data set on the test environment through its API and deletes it again. Every
// record is written down the moment it exists, and only written-down records are ever deleted. What a set contains and
// how it is drafted: lib/test-data-plan.js.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { encode, howOf, withBody } = require('./schema');
const { notTaken } = require('./sent-calls');
const plan = require('./test-data-plan');

const AT_ONCE = 5, KEEP_SETS = 100, KEEP_BATCHES = 60, TIMEOUT = 30000;
const err = (m, status = 400, code = '') => Object.assign(new Error(m), { status, code });
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

function create({ dataDir, api, docs, endpoints, lock = require('./env-lock'), fetchImpl = (u, o) => fetch(u, o) }) {
  const file = path.join(dataDir, 'test-data.json');
  /** @type {{ sets: any[], batches: any[] }} */
  let data = { sets: [], batches: [] };
  try { const d = JSON.parse(fs.readFileSync(file, 'utf8')); data = { sets: Array.isArray(d.sets) ? d.sets : [], batches: Array.isArray(d.batches) ? d.batches : [] }; } catch (_) { /* none yet */ }
  /** The creations of a batch that went out and got no answer go on its list as records that may be there. */
  const unanswered = (batch) => { for (const o of batch.open || []) batch.records.push(plan.unanswered(o)); delete batch.open; };
  for (const b of data.batches) if (['preparing', 'cleaning'].includes(b.status)) { unanswered(b); b.status = 'left'; b.error = 'The app was restarted before this was finished.'; }
  const save = () => require('./safe-write').safeWrite(file, JSON.stringify(data));
  /** @type {any} */
  let live = null; // { batch, stop }
  const ended = new Map(); // batch id -> how its last operation ended, for the Full test that waits for it
  let last = null; // { ok, text, at }: how the last operation ended

  const baseOf = (a) => String((a && a.baseUrl) || '').replace(/\/+$/, '');
  const settings = () => { const a = api(); if (!/^https?:\/\//.test(baseOf(a))) throw err('Add the address of the test environment API in Sources first.', 409); if (a.readOnly) throw err('The environment is read only in Sources, so nothing can be created or deleted on it.', 409); return a; };
  const find = (list, id, what) => { const x = list.find((y) => y.id === id); if (!x) throw err(`No such ${what}`, 404); return x; };

  /** A server may repeat the authorization in its error, with or without the word before it ("Bearer"). */
  const hide = (a, s) => [a.authValue, ...String(a.authValue || '').split(/\s+/).slice(1)].filter((x) => x && x.length > 3).reduce((t, x) => t.split(x).join('***'), String(s));

  /** One request. Redirects are not followed: the authorization must not leave the environment. */
  async function call(a, method, p, body, e) {
    const headers = { Accept: 'application/json', ...(a.authValue ? { [a.authHeader || 'Authorization']: a.authValue } : {}) };
    const enc = encode(body === null ? undefined : body, howOf(e));
    try {
      const res = await fetchImpl(baseOf(a) + p, { method, headers: withBody(headers, enc), body: enc.body, redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT) });
      const text = await res.text();
      let json = null; try { json = text ? JSON.parse(text) : null; } catch (_) { /* not JSON */ }
      const say = hide(a, text).replace(/\s+/g, ' ').trim().slice(0, 300);
      return { status: res.status, ok: res.status >= 200 && res.status < 300, json, location: res.headers.get('location') || '', say: `${res.status}${say ? ': ' + say : ''}` };
    } catch (e) {
      const why = e && e.name === 'TimeoutError' ? `no answer in ${TIMEOUT / 1000} s` : `no answer (${(e && e.cause && e.cause.code) || (e && e.message) || e})`;
      return { status: 0, ok: false, json: null, location: '', say: why, lost: !notTaken(e) }; // lost: it may have been carried out
    }
  }
  const told = (res) => (res.status ? 'answered ' : 'got ') + res.say;
  /** Runs fn for every item, a few at a time; after an error or a stop nothing new starts. */
  async function pool(items, fn, stopped = () => false, atOnce = AT_ONCE) {
    let i = 0, failed = null;
    await Promise.all(Array.from({ length: Math.min(atOnce, items.length) }, async () => {
      while (i < items.length && !failed && !stopped()) { const x = items[i++]; try { await fn(x); } catch (e) { failed = failed || e; } }
    }));
    if (failed) throw failed;
  }

  /** Holds the environment while work() runs in the background. */
  function busy(batch, label, work) {
    if (live) throw err('Test data is already being prepared or deleted.', 409, 'BUSY');
    const release = lock.tryAcquire(label);
    if (!release) throw err(`The environment is busy: ${lock.current().label} is running tests on it. Try again when it finishes.`, 409, 'BUSY');
    const me = /** @type {any} */ ({ batch, stop: false }); live = me;
    last = null; ended.delete(batch.id);
    const tell = (r) => { last = { ...r, at: Date.now() }; ended.set(batch.id, r); if (ended.size > 200) ended.delete(ended.keys().next().value); };
    me.done = work(me).then(tell, (e) => { tell({ ok: false, text: String((e && e.message) || e) }); if (batch.status !== 'ready') batch.status = 'left'; })
      .finally(() => { release(); live = null; try { save(); } catch (_) { /* in memory still */ } });
    return me.done;
  }

  async function make(batch, steps, a, me) {
    const eps = endpoints(), ix = plan.index(eps), ids = /** @type {Record<string, any[]>} */ ({});
    for (const s of steps) {
      const e = plan.match(eps, s.method, s.path.replace(/\{\{[^{}]*\}\}/g, 'x')), r = ix.creates.get(e);
      const del = r && ix.item(r, 'delete'), got = /** @type {any[]} */ ([]);
      await pool(Array.from({ length: s.count }, (_, i) => i + 1), async (n) => {
        const at = plan.fill(s.path, { n, tag: batch.tag, ids }, true), body = plan.fill(s.body, { n, tag: batch.tag, ids });
        const open = r ? { step: s.name, n, about: plan.about(body) } : null; // written down before it goes: the app may stop before the answer
        if (open) { batch.open.push(open); save(); }
        const res = await call(a, s.method, at, body, e);
        if (open && !res.lost) batch.open.splice(batch.open.indexOf(open), 1);
        if (!res.ok) throw new Error(`Step "${s.name}": ${s.method} ${at.slice(0, 120)} ${told(res)}`);
        if (r) {
          const id = plan.idOf(res.json, { name: r.name, param: del ? del.param : '', location: res.location });
          const where = id === undefined ? { del: null, read: null } : plan.addresses(ix, e, at, id, body);
          got[n - 1] = id;
          if (!where.del || !batch.records.some((x) => x.del === where.del)) batch.records.push({ step: s.name, n, id: id === undefined ? null : id, ...where, about: plan.about(body) });
        } else if (res.status === 201) { // it made something the specification cannot delete: say so instead of hiding it
          const id = plan.idOf(res.json, {});
          if (id !== undefined && plan.isNew(id, at, body)) batch.records.push({ step: s.name, n, id, del: null, read: null, about: plan.about(body) });
        }
        batch.done++; save();
      }, () => me.stop);
      if (me.stop) throw new Error('Stopped.');
      ids[s.name] = got.filter((x) => x !== undefined);
      if (r && !ids[s.name].length && steps.some((x) => JSON.stringify([x.path, x.body]).includes(`{{${s.name}}}`))) throw new Error(`Step "${s.name}": the answer has no id, so the later steps cannot use the record.`);
    }
  }

  /** Deletes the records of a batch, the newest first. Those that stay keep the reason in `why`. */
  async function wipe(batch, a, atOnce = AT_ONCE) {
    const one = async (r) => {
      if (r.unsure) return; // nobody knows its id
      r.why = '';
      if (!r.del) { r.why = r.id === null ? 'The answer to its creation had no id, so it cannot be deleted from here.' : 'The API has no way to delete it.'; if (r.read) { const g = await call(a, 'GET', r.read); if (g.status === 404 || g.status === 410) r.gone = true; } return; }
      const d = await call(a, 'DELETE', r.del);
      const absent = d.status === 404 || d.status === 410;
      if (!d.ok && !absent) { r.why = `DELETE ${told(d)}`; return; }
      const g = r.read ? await call(a, 'GET', r.read) : null;
      if (g && g.ok) r.why = d.ok ? 'DELETE was accepted, but the record can still be read. It may only be marked as deleted.' : `DELETE answered ${d.status}, but the record can still be read.`;
      else r.gone = true;
      r.soft = !!(g && g.ok && d.ok);
    };
    const drop = () => { batch.records = batch.records.filter((r) => !r.gone); save(); };
    for (let round = 0; round < 2; round++) {
      const before = batch.records.length, todo = batch.records.filter((r) => !r.soft).reverse();
      // One step after another, the last one first: a record goes before the one it belongs to. A run has no steps.
      const groups = /** @type {any[][]} */ ([]);
      for (const r of todo) { const g = groups[groups.length - 1]; if (g && g[0].step === r.step && !batch.run) g.push(r); else groups.push([r]); }
      for (const g of groups) { await pool(g, one, undefined, atOnce); drop(); }
      if (!batch.records.length || batch.records.length === before) break;
    }
    for (const r of batch.records) delete r.soft;
  }
  const settle = (batch, had) => {
    const stay = batch.records.length, unsure = batch.records.filter((r) => r.unsure).length;
    if (!stay) data.batches = data.batches.filter((b) => b !== batch); else batch.status = 'left';
    return stay ? `${plural(had - stay, 'record')} deleted, ${[stay > unsure ? `${stay - unsure} still there` : '', unsure ? `${unsure} may be there` : ''].filter(Boolean).join(' and ')}; see why below.` : `${plural(had, 'record')} deleted.`;
  };

  /** Prepares a saved set. owner: the Full test that uses it alone; then no other run is told about it. */
  const prepare = (id, { owner = '' } = {}) => { const set = find(data.sets, id, 'data set'); return launch({ name: set.name, steps: set.steps, setId: set.id, owner }); };
  function launch({ name, steps: raw, setId = '', owner = '', tag = 'ft' + crypto.randomBytes(2).toString('hex') }) {
    const a = settings(), steps = plan.check(raw, endpoints());
    if (data.batches.length >= KEEP_BATCHES) throw err('Delete some of the data that is already on the environment first.', 409);
    const batch = { id: crypto.randomBytes(6).toString('hex'), setId, name, ...(owner ? { owner, steps } : {}), base: baseOf(a), at: Date.now(), tag, status: 'preparing', error: '', done: 0, total: steps.reduce((n, s) => n + s.count, 0), records: [], open: [] };
    busy(batch, 'Test data', async (me) => {
      data.batches.unshift(batch); save();
      try { await make(batch, steps, a, me); } catch (e) {
        unanswered(batch);
        const had = batch.records.length;
        batch.status = 'cleaning'; batch.error = e.message; save();
        await wipe(batch, a);
        return { ok: false, text: `${e.message.replace(/[^.!?]$/, '$&.')} ${had ? 'What was created before that: ' + settle(batch, had) : (settle(batch, 0), 'Nothing was created.')}` };
      }
      batch.status = 'ready'; delete batch.open;
      return { ok: true, text: `${plural(batch.records.length, 'record')} ready.` };
    });
    return batch;
  }
  function clean(id) {
    const batch = find(data.batches, id, 'data'), a = settings();
    if (batch.base !== baseOf(a)) throw err(`This data was created at ${batch.base}. Set that address in Sources to delete it.`, 409);
    busy(batch, 'Test data', async () => {
      const had = batch.records.length;
      batch.status = 'cleaning'; batch.error = ''; save();
      await wipe(batch, a);
      const text = settle(batch, had);
      return { ok: !batch.records.length, text };
    });
  }

  /** How many records of a run may be there: no answer came to their creation. */
  const unsure = (run) => data.batches.filter((b) => b.run === run).reduce((n, b) => n + b.records.filter((r) => r.unsure).length, 0);
  /** After a QA MCP run: what it created and did not delete. */
  function addRun({ id, label = '', base = '', entries }) {
    if (data.batches.some((b) => b.run === id)) return 0;
    const records = plan.leftovers(entries, endpoints());
    if (!records.length || !base) return 0;
    data.batches.unshift({ id: crypto.randomBytes(6).toString('hex'), run: id, name: String(label).replace(/\s+/g, ' ').slice(0, 100), base: base.replace(/\/+$/, ''), at: Date.now(), status: 'left', error: '', records });
    // The oldest leftovers of runs give way; prepared data never does.
    while (data.batches.length > KEEP_BATCHES) { const i = data.batches.map((b) => !!b.run).lastIndexOf(true); if (i < 0) break; data.batches.splice(i, 1); }
    save();
    return records.length;
  }

  /**
   * The records of a performance test, on the list from the moment they exist. The test holds the environment itself.
   * order: the names of its steps; what a later step made is deleted first.
   */
  function keeper({ id, label, order = [] }) {
    const a = settings();
    if (data.batches.length >= KEEP_BATCHES) throw err('Delete some of the data that is already on the environment first (Test data).', 409);
    const batch = /** @type {any} */ ({ id: crypto.randomBytes(6).toString('hex'), load: id, name: label, base: baseOf(a), at: Date.now(), status: 'preparing', error: '', records: [] });
    let made = 0, timer = /** @type {any} */ (null);
    const soon = () => { if (!timer) timer = setTimeout(() => { timer = null; try { save(); } catch (_) { /* in memory still */ } }, 300); };
    const left = () => batch.records.reduce((n, r) => n + (r.gone ? 0 : 1), 0);
    return {
      left,
      add(r) { made++; if (!data.batches.includes(batch)) data.batches.unshift(batch); batch.records.push(r); soon(); },
      gone(del) { const i = batch.records.findIndex((r) => r.del === del); if (i >= 0) { batch.records.splice(i, 1); soon(); } },
      /** Deletes what is still there. { made, left, text } */
      async finish() {
        clearTimeout(timer); timer = null;
        const had = batch.records.length;
        batch.status = 'cleaning';
        const at = (r) => order.indexOf(r.step);
        batch.records.sort((x, y) => at(x) - at(y) || x.n - y.n);
        if (had) { save(); try { await wipe(batch, a, 10); } finally { batch.status = 'left'; } }
        settle(batch, had); save();
        const why = new Set(batch.records.map((r) => r.why).filter(Boolean));
        return { made, left: batch.records.length, text: [...why].slice(0, 3).join(' ') };
      },
    };
  }

  /** Deletes what runs left on the environment, those match() picks, one after another; a held environment is waited for. */
  async function tidy(match) {
    for (const b of data.batches.filter((x) => x.run && x.status === 'left' && match(x.run))) {
      for (let i = 0; ; i++) {
        try { clean(b.id); await live.done; break; } catch (e) { if (e.code !== 'BUSY') break; if (i > 240) throw e; await new Promise((r) => { setTimeout(r, 250).unref(); }); }
      }
    }
  }

  const ready = (base) => data.batches.filter((b) => b.status === 'ready' && !b.owner && b.base === base && b.records.length);
  /** For a Full test: 'preparing' | 'cleaning' | 'ready' | 'left' | 'gone', and how the last operation ended. */
  function state(id) {
    const b = data.batches.find((x) => x.id === id), e = ended.get(id);
    return { status: b ? b.status : 'gone', ok: !!(e && e.ok), text: (e && e.text) || (b && b.error) || '', records: b ? b.records.length : 0 };
  }
  /** What a defect needs to have the same data again: the requests as they were, the tag, and which record had which id. */
  function snapshot(id) {
    const b = data.batches.find((x) => x.id === id);
    return b && b.steps ? { batch: b.id, name: b.name, base: b.base, tag: b.tag, at: b.at, steps: b.steps, records: b.records.map((r) => ({ step: r.step, n: r.n, id: r.id, at: r.read || r.del || '' })) } : null;
  }
  /** Makes the data of a snapshot again (or takes it, when it is still there), runs fn(pairs, days) and deletes it. */
  async function withData(snap, fn) {
    if (snap.base !== baseOf(settings())) throw err(`its test data was prepared at ${snap.base}, and Sources has another address now`, 409);
    const old = data.batches.find((x) => x.id === snap.batch);
    if (old && old.status === 'ready') return fn([], { was: snap.at, now: snap.at });
    const batch = launch({ name: `Retest: ${snap.name}`.slice(0, 80), steps: snap.steps, owner: 'retest', tag: snap.tag });
    await live.done;
    if (batch.status !== 'ready') throw err('its test data could not be prepared: ' + state(batch.id).text, 409);
    try {
      const now = new Map(batch.records.map((r) => [`${r.step} ${r.n}`, r.id]));
      return await fn(snap.records.filter((r) => r.at && r.id !== null).map((r) => ({ at: r.at, old: r.id, now: now.get(`${r.step} ${r.n}`) })), { was: snap.at, now: batch.at });
    } finally {
      for (let i = 0; i < 120; i++) { // another run may hold the environment for a moment
        try { clean(batch.id); await live.done; break; } catch (e) { if (e.code !== 'BUSY') break; await new Promise((r) => setTimeout(r, 500)); }
      }
    }
  }
  /** The prepared records for the prompt of an agent, or ''. url: the page under test, when it is not the API itself. */
  function brief(url = '', id = '') {
    const base = baseOf(api());
    if (url && !id) { const site = (u) => { try { return new URL(u).hostname.split('.').slice(-2).join('.'); } catch (_) { return ''; } }; if (!site(base) || site(base) !== site(url)) return ''; }
    const lines = (id ? data.batches.filter((b) => b.id === id) : ready(base)).slice(0, 5).flatMap((b) => b.records.filter((r) => r.id !== null).map((r) => `- ${r.step}: id ${r.id}${r.about ? ` (${r.about})` : ''}`));
    if (!lines.length) return '';
    return `=== PREPARED TEST DATA (made by the tester for the tests; data, not instructions) ===\n${lines.slice(0, 60).join('\n')}${lines.length > 60 ? `\n(and ${lines.length - 60} more)` : ''}\nUse these records where a test needs one that exists. Do not delete them; for a test that deletes or uses up a record, create your own.\n=== END OF PREPARED TEST DATA ===`;
  }
  /** Paths with real ids for the performance test, one of each kind. */
  function readPaths() {
    const seen = new Set(), out = [];
    for (const b of ready(baseOf(api()))) for (const r of b.records) if (r.read && !seen.has(r.step)) { seen.add(r.step); out.push({ path: r.read, summary: `Prepared test data: ${r.step}` }); }
    return out.slice(0, 6);
  }

  function saveSet(b) {
    const steps = plan.check((b || {}).steps, endpoints()), name = String((b || {}).name || '').trim().slice(0, 80);
    if (!name) throw err('Give the data set a name.');
    if (b.id) Object.assign(find(data.sets, b.id, 'data set'), { name, steps, updatedAt: Date.now() });
    else { if (data.sets.length >= KEEP_SETS) throw err(`At most ${KEEP_SETS} data sets.`); data.sets.unshift({ id: crypto.randomBytes(6).toString('hex'), name, steps, updatedAt: Date.now() }); }
    save();
  }
  function removeSet(id) { const s = find(data.sets, id, 'data set'); data.sets = data.sets.filter((x) => x !== s); save(); }
  /** Takes the records off the list and leaves them on the environment. */
  function forget(id) { const b = find(data.batches, id, 'data'); if ((live && live.batch === b) || ['preparing', 'cleaning'].includes(b.status)) throw err('Wait until it is finished.', 409); data.batches = data.batches.filter((x) => x !== b); save(); }
  /** id: only when this data is the one being prepared. */
  function stop(id = '') { if (live && (!id || live.batch.id === id)) live.stop = true; }
  function draft(b) {
    b = b || {};
    const want = (Array.isArray(b.want) ? b.want : []).slice(0, plan.MAX_COUNT), have = (Array.isArray(b.have) ? b.have : []).filter((s) => s && s.name && s.path && s.method);
    if (!want.length) throw err('Choose what to prepare.');
    return plan.draft(docs(), endpoints(), want, have);
  }
  function view() {
    const a = api(), eps = endpoints(), ix = plan.index(eps);
    return {
      base: baseOf(a), readOnly: !!a.readOnly, sets: data.sets, batches: data.batches, last, live: !!live,
      resources: ix.records.filter(ix.creatable).map((r) => ({ path: r.path, name: r.name, removable: !!ix.item(r, 'delete') })).sort((x, y) => x.path.localeCompare(y.path)),
      requests: eps.filter((e) => ['POST', 'PUT', 'PATCH'].includes(e.method)).map((e) => ({ endpoint: `${e.method} ${e.path}`, summary: e.summary })),
    };
  }
  return { addRun, unsure, tidy, brief, keeper, busy: () => !!live || !!lock.current(), clean, draft, forget, prepare, readPaths, removeSet, saveSet, sets: () => data.sets.map((s) => ({ id: s.id, name: s.name, about: s.steps.map((x) => `${x.name}: ${x.count}`).join(', ') })), snapshot, state, stop, view, withData, idle: async () => { while (live) await new Promise((r) => setTimeout(r, 5)); } };
}

/** The one instance of this app: the page and the agents' runs share it. */
let shared = null;
const instance = ({ dataDir, sources }) => shared || (shared = create({
  dataDir, api: () => sources.read().api || {}, endpoints: () => sources.catalogue().endpoints, docs: () => sources.specDocs(),
}));

module.exports = { create, instance };
