// Environment readiness before Full tests runs the agents: is the test environment up, does the sign-in work, and is the
// version under test the one deployed. No model call: a few plain HTTP requests (and one browser sign-in when a login is
// given), seconds instead of a whole agent run that would only find out the environment is down.
//
// The result: { status: 'ok' | 'failed' | 'old-version', reason, checks: [{ name, ok, warn?, detail }], version: { value, where } | null }
//   failed       the environment cannot be tested now (down, 5xx, page not found, sign-in or API key refused)
//   old-version  it answers, but reports a different version than the one expected (the deploy has not landed yet)

const VERSION_PATHS = ['/version', '/api/version', '/version.json', '/build-info.json', '/actuator/info', '/health', '/api/health'];
const VERSION_HEADERS = ['x-app-version', 'x-version', 'x-build', 'x-build-version', 'x-commit', 'x-git-commit', 'x-revision', 'x-release'];
const clip = (s, n) => { const t = String(s == null ? '' : s); return t.length > n ? t.slice(0, n - 1) + '…' : t; };

async function probe(url, { headers = {}, timeoutMs = 10000, fetchImpl = fetch } = {}) {
  const t0 = Date.now();
  try {
    const r = await fetchImpl(url, { method: 'GET', headers, redirect: 'follow', signal: AbortSignal.timeout(timeoutMs) });
    let text = '';
    try { text = (await r.text()).slice(0, 200000); } catch (_) { /* a body cut off is still an answer */ }
    const h = {}; r.headers.forEach((v, k) => { h[k.toLowerCase()] = v; });
    return { status: r.status, headers: h, text, ms: Date.now() - t0, url: r.url || url };
  } catch (e) {
    const cause = (e && e.cause && (e.cause.code || e.cause.message)) || (e && e.name === 'TimeoutError' ? 'no answer in ' + Math.round(timeoutMs / 1000) + ' s' : (e && e.message) || String(e));
    return { status: 0, error: clip(cause, 160), ms: Date.now() - t0, url };
  }
}

/** A version string from an answer: a version header, a JSON field, or a <meta> tag. '' when the answer names none. */
function versionOf(res) {
  if (!res || !res.status || res.status >= 400) return '';
  for (const k of VERSION_HEADERS) if (res.headers && res.headers[k]) return clip(res.headers[k].trim(), 80);
  const text = String(res.text || '');
  const ct = String((res.headers && res.headers['content-type']) || '');
  if (/json/i.test(ct) || /^\s*\{/.test(text)) {
    let j = null; try { j = JSON.parse(text); } catch (_) { /* not JSON after all */ }
    if (j && typeof j === 'object') {
      const pick = (o, depth = 0) => {
        if (!o || typeof o !== 'object' || depth > 3) return '';
        for (const k of ['commit', 'sha', 'gitCommit', 'git_commit', 'revision', 'version', 'build', 'buildVersion', 'release']) {
          const v = o[k];
          if (typeof v === 'string' || typeof v === 'number') { const s = String(v).trim(); if (s) return s; }
          if (v && typeof v === 'object' && typeof v.id === 'string') return v.id; // Spring: git.commit.id
          if (v && typeof v === 'object') { const s = pick(v, depth + 1); if (s) return s; }
        }
        for (const k of ['git', 'build', 'app', 'info', 'data']) { const s = pick(o[k], depth + 1); if (s) return s; }
        return '';
      };
      const v = pick(j); if (v) return clip(v, 80);
    }
  }
  if (/<meta/i.test(text)) {
    for (const m of text.matchAll(/<meta\b[^>]*>/gi)) {
      const tag = m[0];
      const name = (tag.match(/\b(?:name|property)\s*=\s*["']([^"']+)["']/i) || [])[1];
      const content = (tag.match(/\bcontent\s*=\s*["']([^"']*)["']/i) || [])[1];
      if (name && content.trim() && /(?:^|[:._-])(?:version|commit|revision|build|release)$/i.test(name) && !/^(?:og|twitter):/i.test(name)) return clip(content.trim(), 80);
    }
  }
  return '';
}

/** True when the version found is the one expected. commit: a git sha (a 7-character prefix is enough either way). */
function matches(found, { commit = '', version = '' } = {}) {
  const f = String(found || '').trim().toLowerCase();
  if (!f) return null;
  const c = String(commit || '').trim().toLowerCase();
  if (c) {
    if (f.includes(c.slice(0, 7))) return true;
    const hex = (f.match(/[0-9a-f]{7,40}/g) || []);
    if (hex.some((h) => c.startsWith(h))) return true;
    if (!version) return false;
  }
  const v = String(version || '').trim().toLowerCase().replace(/^v(?=\d)/, '');
  if (v) return f.replace(/^v(?=\d)/, '') === v || f.includes(v);
  return null;
}

const origin = (u) => { try { return new URL(u).origin; } catch (_) { return ''; } };
const join = (base, p) => String(base).replace(/\/+$/, '') + p;
const statusText = (r) => r.status ? 'HTTP ' + r.status : 'no answer (' + r.error + ')';

/**
 * opts: {
 *   api: { baseUrl, headers, probes: ['/path', ...] } | null   the API track's environment (probes: GET endpoints without path parameters)
 *   ui: { url } | null                                         the UI track's start page
 *   login: { username, password } | null, loginCheck: async ({ url, username, password }) => { ok, note }
 *   expect: { commit, version }                                the version that should be deployed
 *   timeoutMs, fetchImpl
 * }
 */
async function check(opts = {}) {
  const { api = null, ui = null, login = null, loginCheck = null, expect = {}, timeoutMs = 10000, fetchImpl = fetch } = opts;
  const checks = [];
  const add = (name, ok, detail, warn = false) => { checks.push({ name, ok: !!ok, ...(warn ? { warn: true } : {}), detail: clip(detail, 300) }); return ok; };
  const P = (url, headers) => probe(url, { headers, timeoutMs, fetchImpl });
  /** @type {any} */
  let version = null;
  const note = (res, where) => { if (!version) { const v = versionOf(res); if (v) version = { value: v, where }; } };

  if (ui && ui.url) {
    const r = await P(ui.url, {});
    if (!r.status) add('UI: the page answers', false, `${ui.url}: ${statusText(r)}. The environment looks down or the address is wrong.`);
    else if (r.status >= 500) add('UI: the page answers', false, `${ui.url}: ${statusText(r)}: the application fails on its start page.`);
    else if (r.status === 404 || r.status === 410) add('UI: the page answers', false, `${ui.url}: ${statusText(r)}: page not found, check the address.`);
    else {
      const html = /html/i.test(String(r.headers['content-type'] || '')) || /<html|<!doctype html/i.test(r.text);
      add('UI: the page answers', true, `${statusText(r)} in ${r.ms} ms${html ? '' : ', but the answer is not an HTML page'}`, !html);
      note(r, 'the start page');
    }
    // Every user of the scenario (lib/ui-users.js) at the same time: four sign-ins take as long as the slowest one.
    const several = require('./ui-users').list(login);
    const signIns = checks[checks.length - 1].ok && loginCheck ? (several.length ? several : [login]).filter((u) => u && u.username && u.password) : [];
    /** @type {any[]} */
    const answers = await Promise.all(signIns.map((u) => Promise.resolve().then(() => loginCheck({ url: ui.url, username: u.username, password: u.password })).then((l) => ({ l }), (e) => ({ e }))));
    answers.forEach(({ l, e }, i) => {
      const name = several.length ? `UI: sign-in of ${signIns[i].label}` : 'UI: sign-in';
      if (e) add(name, true, 'could not be checked: ' + clip((e && e.message) || e, 160), true);
      else if (l && l.warn) add(name, true, l.note || 'could not be checked', true);
      else add(name, !!(l && l.ok), l && l.ok ? 'the test user signs in' : (l && l.note) || 'the sign-in did not succeed with the given user: the password field is still on the page');
    });
  }

  if (api && api.baseUrl) {
    const headers = api.headers || {};
    const hasAuth = Object.keys(headers).length > 0;
    const r = await P(api.baseUrl, headers);
    if (!r.status) add('API: the environment answers', false, `${api.baseUrl}: ${statusText(r)}. The environment looks down or the address is wrong.`);
    else if (r.status >= 500 && r.status !== 501) add('API: the environment answers', false, `${api.baseUrl}: ${statusText(r)}: the service fails.`);
    else {
      add('API: the environment answers', true, `${statusText(r)} in ${r.ms} ms`);
      note(r, 'the API address');
      // The key: one read endpoint without parameters says whether it is accepted (the base address alone often needs none).
      const paths = (api.probes || []).slice(0, 2);
      let authSeen = false;
      for (const p of paths) {
        const pr = await P(join(api.baseUrl, p), headers);
        // Without a key under Sources a 401 is no stop: many APIs want a user's sign-in, which the agent does itself.
        if ((pr.status === 401 || pr.status === 403) && !hasAuth) { add('API: the key is accepted', true, `GET ${p}: ${statusText(pr)}: the API asks for a sign-in and no key is set under Sources, so the agent has to sign in through the API itself.`, true); authSeen = true; break; }
        if (pr.status === 401 || pr.status === 403) { add('API: the key is accepted', false, `GET ${p}: ${statusText(pr)}: the key or token under Sources is refused (expired?).`); authSeen = true; break; }
        if (pr.status && pr.status < 500) { add('API: the key is accepted', true, `GET ${p}: ${statusText(pr)}`); authSeen = true; note(pr, 'GET ' + p); break; }
        if (pr.status >= 500) { add('API: the key is accepted', false, `GET ${p}: ${statusText(pr)}: the service fails on a plain read.`); authSeen = true; break; }
      }
      if (!authSeen && (r.status === 401 || r.status === 403) && hasAuth) add('API: the key is accepted', false, `${api.baseUrl}: ${statusText(r)}: the key or token under Sources is refused (expired?).`);
    }
  }

  // The version: asked only when there is one to compare with, from the usual places, until one answers.
  const want = expect && (expect.commit || expect.version);
  if (want && !checks.some((x) => !x.ok)) {
    const bases = [...new Set([ui && ui.url ? origin(ui.url) : '', api && api.baseUrl ? String(api.baseUrl).replace(/\/+$/, '') : '', api && api.baseUrl ? origin(api.baseUrl) : ''].filter(Boolean))];
    outer: for (const b of bases) {
      for (const p of VERSION_PATHS) {
        if (version) break outer;
        const r = await P(join(b, p), api && api.baseUrl && b.startsWith(origin(api.baseUrl)) ? api.headers || {} : {});
        note(r, join(b, p));
      }
    }
    const exp = expect.commit ? 'commit ' + String(expect.commit).slice(0, 7) : 'version ' + expect.version;
    const m = matches(version && version.value, expect);
    if (m === true) add('Version under test', true, `${exp} is deployed (${version.where} reports ${version.value})`);
    else if (m === false) add('Version under test', false, `${version.where} reports ${version.value}, expected ${exp}: the deploy has not landed yet.`);
    else add('Version under test', true, `the application reports no version (tried ${VERSION_PATHS.join(', ')}, the version headers and <meta> tags), so ${exp} cannot be confirmed`, true);
  }

  const bad = checks.filter((x) => !x.ok);
  const oldVersion = bad.length && bad.every((x) => x.name === 'Version under test');
  return {
    status: !bad.length ? 'ok' : oldVersion ? 'old-version' : 'failed',
    reason: bad.map((x) => x.name + ': ' + x.detail).join(' '),
    checks, version,
  };
}

/** GET endpoints without path parameters, from parsed OpenAPI documents: the cheapest calls that still need the key. */
function readProbes(endpoints, max = 3) {
  return (endpoints || []).filter((e) => e && e.method === 'GET' && !/[{:]/.test(e.path) && !(e.params || []).some((p) => p && p.required))
    .sort((a, b) => a.path.length - b.path.length).slice(0, max).map((e) => e.path);
}

const text = (r) => !r ? '' : [r.status === 'ok' ? 'Environment ready.' : r.status === 'old-version' ? 'The environment answers, but runs another version.' : 'The environment is not ready.', ...r.checks.map((c) => `- ${c.ok ? (c.warn ? '!' : 'ok') : 'FAIL'} ${c.name}: ${c.detail}`)].join('\n');

module.exports = { check, probe, versionOf, matches, readProbes, text, VERSION_PATHS };
