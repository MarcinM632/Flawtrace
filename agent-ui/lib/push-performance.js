// The performance test of a push rule (lib/push-checks.js): the settings and the result of a finished test are kept in the
// rule as the reference, and the test runs again after each push. It is compared with the reference, not with the previous
// push: otherwise a slowdown would be reported once and be normal from then on. What looks slower is measured a second
// time, and only what shows both times counts.
const err = (m, status = 400) => Object.assign(new Error(m), { status, code: status });
const { MIN_ANSWERS } = require('./load');
const users = (n) => `${n} user${n === 1 ? '' : 's'}`;
const ms = (n) => (n >= 1000 ? `${Math.round(n / 100) / 10} s` : `${Math.round(n)} ms`);
const top = (steps) => steps[steps.length - 1];
const what = (p) => (p.scenario ? `scenario of ${p.scenario.steps.length} step${p.scenario.steps.length === 1 ? '' : 's'} (${p.scenario.steps.map((s) => s.name).join(', ')})` : p.paths.length === 1 ? p.paths[0] : `${p.paths.length} paths (${p.paths.join(', ')})`);

const GOAL = '\0goal'; // no step or path has this name

/** Of a run only what a comparison needs. */
const measured = (r) => ({ id: r.id, at: r.at, holds: r.result.holds, steps: r.steps.map((s) => ({ users: s.users, requests: s.requests, failed: s.failed, p95: s.p95, range: s.range, paths: (s.paths || []).map((p) => ({ path: p.path, requests: p.requests, failed: p.failed, p95: p.p95, range: p.range })) })) });
const enough = (steps) => steps.some((s) => s.requests - s.failed >= MIN_ANSWERS);

/** @param {{ load: any, api: () => any, retryMs?: number }} o */
function create({ load, api, retryMs = 15000 }) {
  /** Why a finished test cannot be repeated after pushes; '' when it can. */
  function problem(r) {
    if (r.base !== api().baseUrl) return 'it tested another address than the one in Sources';
    if (r.plan.scenario && r.plan.scenario.stay.length) return `the API cannot delete what ${r.plan.scenario.stay.join(', ')} creates, so every push would leave more records`;
    if (!enough(r.steps)) return `it got fewer than ${MIN_ANSWERS} answers, too few to compare`;
    if (r.result.busy) return 'this computer was busy during it, so its times are too high to compare with';
    return '';
  }
  const brief = (plan, m) => ({ label: what(plan), users: plan.users, seconds: plan.steps.length * plan.stepS, signsIn: !!(plan.scenario && plan.scenario.own), at: m.at });

  /** Finished tests to choose from, the newest of each kind. */
  function list() {
    const seen = new Set(), out = [];
    for (const r of load.list()) if (r.status === 'done' && r.steps.length && r.result && !seen.has(r.key)) { seen.add(r.key); out.push({ id: r.id, ...brief(r.plan, r), problem: problem(r) }); }
    return out.slice(0, 20);
  }
  /** What a rule keeps of the chosen test. */
  function choose(id) {
    const r = load.list().find((x) => x.id === id);
    if (!r || r.status !== 'done') throw err('That performance test is no longer there. Pick another one.', 404);
    const p = problem(r); if (p) throw err(`This performance test cannot run after pushes: ${p}.`);
    return { key: r.key, base: r.base, plan: r.plan, ref: measured(r) };
  }

  const busyWith = (e) => e.code === 'BUSY';
  async function once(perf, accounts, push) {
    const s = perf.plan.scenario;
    load.start({ ...perf.plan, ...(s ? { scenario: { ...s, accounts } } : {}) }, { push, against: perf.ref });
    return load.ended();
  }
  /** Up to how many users it keeps to the goal when only a clear miss counts: a time just around the goal is no news. */
  function clearly(r) {
    let n = 0;
    for (const s of r.steps) { if ((s.failed / Math.max(1, s.requests)) * 100 > r.plan.goalErrors || s.failed === s.requests || (s.range ? s.range[0] : s.p95) > r.plan.goalMs) break; n = s.users; }
    return n;
  }
  /** What is worse than the reference in one run, by name. */
  function worse(r, ref) {
    const out = new Map();
    // What says most comes first: most users at once, then the slow steps or paths.
    const [most, ...rest] = [...r.result.slower].reverse(), level = (x) => out.set(`with ${users(x.users)}`, x);
    if (most) level(most);
    for (const x of r.result.slowerParts) out.set(x.name, x);
    rest.forEach(level);
    const n = clearly(r); if (n < ref.holds) out.set(GOAL, { from: ref.holds, to: n });
    return out;
  }

  /**
   * One push. perf: { base, plan, ref, onSlow } of the rule. Gives { busy } when the environment is in use, else a part of
   * the event: { state: 'passed' | 'warn' | 'failed' | 'error', text, slower: [{ name, from, to }], measured, runId }.
   */
  async function run(perf, { accounts = '', push = null, note = (_) => {} } = {}) {
    const fail = (text) => ({ state: 'error', text: 'Performance: ' + text });
    if (api().baseUrl !== perf.base) return fail('the address in Sources has changed since the reference. Run a test on the new one and choose it in the rule');
    let r;
    try { r = await once(perf, accounts, push); } catch (e) { return busyWith(e) ? { busy: e.message } : fail(e.message); }
    const over = (x) => (x.status === 'cancelled' ? 'the test was stopped in Flawtrace' : x.status !== 'done' ? x.error || 'no result' : '');
    if (over(r)) return { ...fail(over(r)), runId: r.id };
    let bad = worse(r, perf.ref), left = (r.records && r.records.left) || 0, busy = r.result.busy;
    if (bad.size) {
      note('it looks slower than the reference, measuring again');
      const first = r, until = Date.now() + 30 * 60000;
      for (;;) {
        try { r = await once(perf, accounts, push); break; } catch (e) {
          if (!busyWith(e) || Date.now() > until) return { ...fail(`it looked slower than the reference, but the second measurement did not start: ${e.message}`), runId: first.id };
          await new Promise((ok) => setTimeout(ok, retryMs));
        }
      }
      if (over(r)) return { ...fail(`it looked slower than the reference, but the second measurement failed: ${over(r)}`), runId: r.id };
      // Of the two times the better one: it is at least that slow.
      const again = worse(r, perf.ref), both = new Map();
      for (const [k, x] of again) if (bad.has(k)) both.set(k, { from: x.from, to: k === GOAL ? Math.max(x.to, bad.get(k).to) : Math.min(x.to, bad.get(k).to) });
      bad = both; left += (r.records && r.records.left) || 0; busy = busy && r.result.busy;
    }
    const goal = bad.get(GOAL); bad.delete(GOAL);
    const slower = [...bad].map(([name, x]) => ({ name, from: ms(x.from), to: ms(x.to) }));
    const out = { runId: r.id, key: r.key, ...(busy || !enough(r.steps) ? {} : { measured: measured(r) }), slower, faster: r.result.faster.length > 0 && !slower.length && !goal, changed: slower.length > 0 || !!goal || r.result.faster.length > 0 };
    const last = top(r.steps), notes = [];
    if (left) notes.push(`${left} created record${left === 1 ? '' : 's'} could not be deleted, see Test data`);
    if (busy) notes.push('this computer was busy, so the times may be too high');
    if (slower.length || goal) {
      const text = [slower.length ? `slower than the reference: ${slower.slice(0, 3).map((x) => `${x.name} ${x.from} → ${x.to}`).join(', ')}${slower.length > 3 ? ` and ${slower.length - 3} more` : ''}` : '',
        goal ? (goal.to ? `keeps to the goal only up to ${users(goal.to)}, the reference up to ${goal.from}` : 'does not keep to the goal even with one user') : ''].filter(Boolean).join('; ');
      return { ...out, state: perf.onSlow === 'fail' && !busy ? 'failed' : 'warn', text: ['Performance: ' + text, ...notes].join('; ') };
    }
    if (!enough(r.steps)) return { ...out, ...fail(`fewer than ${MIN_ANSWERS} good answers, too few to compare`) };
    return { ...out, state: left ? 'warn' : 'passed', text: [`Performance: ${out.faster ? 'faster than' : 'no slower than'} the reference, 95 % within ${ms(last.p95)} with ${users(last.users)}`, ...(left ? notes.slice(0, 1) : [])].join('; ') };
  }
  return { list, choose, run, brief };
}

module.exports = { create };
