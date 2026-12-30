// Autotest stability: why a saved API test failed, and a quarantine for tests that fail for no reason of the change.
//  - classify(message): the kind of a pytest failure from its message, without a model. "environment" (the service did
//    not answer), "auth" (login or token refused), "contract" (the response no longer has the shape the test reads),
//    "test-code" (the test itself is broken), "assertion" (a value differs: the product or the test is wrong), "unknown".
//  - A quarantined test still runs and its result is still shown, but its failure does not turn a push red. Quarantine
//    is the user's decision: the app only suggests tests that changed their result between runs with no change.
//  - A test saved for a confirmed defect fails until the fix, so it waits in quarantine too (defect: true). When it
//    passes, the defect looks fixed and the test has to be released: until then its failure counts for nothing.
const fs = require('fs');
const path = require('path');

const KINDS = {
  environment: 'The environment did not answer (connection, timeout, 502/503/504) or limited the pace of the requests (429): not a defect of the change',
  auth: 'Login or token refused (401/403): check the test account and its secrets',
  contract: 'The response no longer has the shape the test reads (missing field, other type, not JSON): the API changed, or the test is out of date',
  'test-code': 'The test itself is broken (import, name, fixture or syntax error)',
  assertion: 'A value differs from what the test expects: a defect, or the test is out of date',
  unknown: 'Not recognised: read the message',
};

function classify(message) {
  const t = String(message || '');
  if (!t.trim()) return 'unknown';
  if (require('./pace').inOutput(t) || /limits the pace of the requests \(HTTP 429\)/.test(t)) return 'environment';
  if (/ConnectionError|ConnectTimeout|ReadTimeout|Max retries exceeded|Name or service not known|nodename nor servname|Temporary failure in name resolution|Connection (?:refused|reset|aborted)|RemoteDisconnected|timed out|TimeoutError|\b(?:502|503|504)\b|Bad Gateway|Service Unavailable|Gateway Time-?out/i.test(t)) return 'environment';
  if (/\b(?:ImportError|ModuleNotFoundError|NameError|SyntaxError|IndentationError)\b|fixture '[^']+' not found|TypeError: \w+\(\) (?:missing|got an unexpected)/.test(t)) return 'test-code';
  if (/assert (?:401|403) ==|== (?:401|403)\b|\b(?:401|403)\b (?:Unauthorized|Forbidden)|Unauthorized|Forbidden|invalid[_ ]token|token (?:expired|invalid)/i.test(t)) return 'auth';
  if (/\bKeyError\b|JSONDecodeError|Expecting value: line|jsonschema|ValidationError|is a required property|is not of type|has no attribute|TypeError: '?(?:NoneType|list|dict|str)'? object is not (?:subscriptable|iterable)|list indices must be/i.test(t)) return 'contract';
  if (/AssertionError|\bassert\b|Expected|!=|==/.test(t)) return 'assertion';
  return 'unknown';
}

/** Stored quarantine: { id: { reason, at } } in <data>/suite-quarantine.json. */
/** @param {{ dataDir?: string, now?: () => number }} [opts] */
function create({ dataDir, now = () => Date.now() } = {}) {
  const file = path.join(dataDir, 'suite-quarantine.json');
  const read = () => { try { const v = JSON.parse(fs.readFileSync(file, 'utf8')); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; } catch (_) { return {}; } };
  const write = (v) => { const tmp = file + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(v, null, 1), { mode: 0o600 }); fs.renameSync(tmp, file); };
  const okId = (id) => typeof id === 'string' && /^tests\/[\w\-/.]+\.py(::[^\n]{1,300})?$/.test(id) && !id.includes('..');
  return {
    list: () => Object.entries(read()).map(([id, v]) => ({ id, reason: v.reason || '', at: v.at || null, ...(v.defect ? { defect: true } : {}) })).sort((a, b) => (b.at || 0) - (a.at || 0)),
    has: (id) => Object.prototype.hasOwnProperty.call(read(), id),
    add(id, reason = '') { return this.addAll([{ id, reason }]); },
    /** Several at once, all or none. @param {{ id: string, reason?: string, defect?: boolean }[]} items */
    addAll(items) {
      if (!items.every((x) => okId(x.id))) throw Object.assign(new Error('Not a test in autotests/tests'), { code: 400 });
      const v = read();
      for (const x of items) v[x.id] = { reason: String(x.reason || '').slice(0, 300), at: now(), ...(x.defect ? { defect: true } : {}) };
      write(v); return this.list();
    },
    remove(id) { const v = read(); delete v[id]; write(v); return this.list(); },
  };
}

/** Tests worth quarantining: unstable (changed result at least twice, or marked flaky by a re-run) and not in it yet. */
function suggest(health, quarantined = []) {
  const q = new Set(quarantined.map((x) => x.id || x));
  return ((health && health.flaky) || []).filter((f) => !q.has(f.id) && (f.flips >= 2 || f.fails >= 2)).map((f) => ({ id: f.id, why: `failed ${f.fails} of ${f.runs} runs, changed result ${f.flips} times` }));
}

/**
 * The quarantine with passing: true on every entry whose tests all passed since it was made (an entry is a test or a whole file).
 * @param {any[]} list @param {Record<string, { outcome: string, at?: number }>} last the last result of each test
 */
function withPassing(list, last) {
  return list.map((x) => {
    const own = Object.entries(last || {}).filter(([id, v]) => (id === x.id || id.split('::')[0] === x.id) && (v.at || 0) > (x.at || 0));
    return own.length && own.every(([, v]) => v.outcome === 'passed') ? { ...x, passing: true } : x;
  });
}

/**
 * Splits failures into those that count and those of quarantined tests, and says what kind each is.
 * failures: [{test, why}] -> { counted:[{test, why, kind}], quarantined:[...], kinds:{kind:n}, allEnvironment }
 */
/** @param {any[]} failures @param {(test: string) => boolean} [isQuarantined] */
function judge(failures, isQuarantined = () => false) {
  const counted = [], quarantined = [], kinds = {};
  for (const f of failures || []) {
    const x = { ...f, kind: classify(f.why) };
    if (isQuarantined(f.test)) { quarantined.push(x); continue; }
    counted.push(x); kinds[x.kind] = (kinds[x.kind] || 0) + 1;
  }
  return { counted, quarantined, kinds, allEnvironment: counted.length > 0 && counted.every((x) => x.kind === 'environment') };
}

module.exports = { classify, create, suggest, judge, withPassing, KINDS };
