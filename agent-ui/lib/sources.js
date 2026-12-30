// Knowledge sources and the test environment the agents work with.
// Jira and Confluence are read through their REST APIs, repositories are cloned locally, the knowledge base is a
// folder of documents and the API specifications (OpenAPI or Swagger JSON) describe the endpoints QA MCP calls.
// Settings live in DATA_DIR/sources.json, which is ignored by git, so tokens never reach the repository.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { APP_DIR, DATA_DIR, ROOT } = require('./config');
const openapi = require('./openapi');
const secrets = require('./secrets');
const HOSTED = process.env.QA_HOSTED === '1';

const FILE = process.env.QA_SOURCES_FILE ? path.resolve(process.env.QA_SOURCES_FILE) : path.join(DATA_DIR, 'sources.json');
const SPECS_DIR = path.join(DATA_DIR, 'specs');
const REPOS_DIR = path.join(DATA_DIR, 'repos');
const DEFAULT_KNOWLEDGE = path.join(ROOT, 'knowledge');
const MASK = '********';
const SECRETS = [['jira', 'token'], ['confluence', 'token'], ['api', 'authValue'], ['git', 'token'], ['database', 'password']];

const EMPTY = () => ({
  jira: { url: '', email: '', token: '', projects: '' },
  confluence: { url: '', email: '', token: '', spaces: '', publishSpace: '', publishParent: '' },
  // A GitHub or GitLab account: one read token for the private repositories on that host, and the list to pick from.
  git: { provider: '', url: '', token: '' },
  // The inside of the tested application (lib/inside.js): its database and its log.
  database: { url: '', password: '' },
  logs: { target: '' },
  // How the time of the application is moved for a test (lib/clock.js).
  clock: { set: '', reset: '', read: '' },
  repos: [],
  knowledgeDir: '',
  api: { baseUrl: '', authHeader: 'Authorization', authValue: '', specs: [], readOnly: false },
});

function read() {
  const c = EMPTY();
  try {
    const f = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    for (const k of Object.keys(c)) if (f[k] !== undefined) c[k] = typeof c[k] === 'object' && !Array.isArray(c[k]) ? { ...c[k], ...f[k] } : f[k];
  } catch (_) { /* not configured yet */ }
  for (const [a, b] of SECRETS) c[a][b] = secrets.open(c[a][b]); // sealed on disk when QA_MASTER_KEY is set
  c.repos = (Array.isArray(c.repos) ? c.repos : []).map((r) => (r && r.token ? { ...r, token: secrets.open(r.token) } : r));
  // Environment variables win, so a hosted deployment can keep tokens out of the file.
  const env = process.env;
  if (env.JIRA_URL) c.jira.url = env.JIRA_URL;
  if (env.JIRA_EMAIL) c.jira.email = env.JIRA_EMAIL;
  if (env.JIRA_TOKEN) c.jira.token = env.JIRA_TOKEN;
  if (env.CONFLUENCE_URL) c.confluence.url = env.CONFLUENCE_URL;
  if (env.API_BASE_URL) c.api.baseUrl = env.API_BASE_URL;
  if (env.API_AUTH_VALUE) c.api.authValue = env.API_AUTH_VALUE;
  if (env.GIT_PROVIDER) c.git.provider = env.GIT_PROVIDER;
  if (env.GIT_URL) c.git.url = env.GIT_URL;
  if (env.GIT_TOKEN) c.git.token = env.GIT_TOKEN;
  return c;
}

/** Settings for the UI: secrets replaced by a mask, so they are never sent back to the browser. */
function view() {
  const c = read();
  for (const [a, b] of SECRETS) c[a][b] = c[a][b] ? MASK : '';
  c.repos = c.repos.map((r) => ({ ...r, token: r.token ? MASK : '' }));
  return { ...c, cloud: !!HOSTED, knowledgeDefault: rel(DEFAULT_KNOWLEDGE), specFiles: specFiles(), status: status() };
}

function save(patch) {
  const cur = read();
  const next = EMPTY();
  for (const k of ['jira', 'confluence', 'api', 'git']) next[k] = { ...cur[k], ...(patch[k] || {}) };
  // The password of the database is kept apart from its address, and only for the same host and user.
  next.database = { ...cur.database, ...(patch.database || {}) };
  if (patch.database && patch.database.url !== undefined) {
    const db = require('./db-read'), s = db.split(patch.database.url);
    if (s.url) { const p = db.parse(s.url); if (HOSTED && p.kind === 'sqlite') throw new Error('Flawtrace Cloud cannot read a database file. Use the address of a database server.'); }
    const who = (u) => { try { const p = db.parse(u); return `${p.host}|${p.user}`; } catch (_) { return ''; } };
    next.database.url = s.url;
    const typed = patch.database.password !== undefined && patch.database.password !== MASK ? patch.database.password : undefined;
    patch = { ...patch, database: { url: s.url, password: !s.url ? '' : s.password || (typed !== undefined ? typed : who(s.url) === who(cur.database.url) ? MASK : '') } };
    next.database.password = patch.database.password;
  }
  next.logs = { target: String((patch.logs && patch.logs.target !== undefined ? patch.logs.target : cur.logs.target) || '').trim() };
  if (next.logs.target) { if (HOSTED) throw new Error('Flawtrace Cloud cannot read a log on your computer.'); require('./app-logs').parse(next.logs.target); }
  for (const k of ['set', 'reset', 'read']) next.clock[k] = String((patch.clock && patch.clock[k] !== undefined ? patch.clock[k] : cur.clock[k]) || '').trim();
  require('./clock').parse(next.clock); // says what is wrong with it
  // A masked or missing secret means "keep the stored one".
  for (const [a, b] of SECRETS) if (!patch[a] || patch[a][b] === MASK || patch[a][b] === undefined) next[a][b] = cur[a][b];
  next.repos = Array.isArray(patch.repos) ? patch.repos.map(cleanRepo).filter(Boolean) : cur.repos;
  // The name is the clone's folder: org1/app and org2/app would share one copy and the wrong code would be reviewed.
  // A repeated name gets a suffix; the same address twice is kept once.
  {
    const seen = new Map();
    next.repos = next.repos.filter((r) => {
      if ([...seen.values()].includes(r.url)) return false;
      // A taken name: the address keeps the name it had before, if it had one, else it gets a suffix. (syncRepos clones
      // again when a folder holds another address, so a renamed repository never reads the wrong code.)
      const kept = cur.repos.find((x) => x.url === r.url);
      let name = r.name;
      if (seen.has(name) && kept && !seen.has(kept.name)) name = kept.name;
      for (let k = 2; seen.has(name); k++) name = `${r.name}-${k}`;
      seen.set(name, r.url); r.name = name; return true;
    });
  }
  // A private repository's read token: a masked or missing one keeps the token stored for the same address.
  next.repos = next.repos.map((r) => {
    const old = cur.repos.find((x) => x.url === r.url);
    const t = r.token === undefined || r.token === MASK ? (old && old.token) || '' : r.token;
    const out = { ...r }; delete out.token; if (t) out.token = t; return out;
  });
  next.api.specs = Array.isArray(patch.api && patch.api.specs) ? patch.api.specs.map(cleanSpec).filter(Boolean) : cur.api.specs;
  // Hosted: the knowledge folder is always the customer's own, never a path they type.
  next.knowledgeDir = HOSTED ? '' : patch.knowledgeDir !== undefined ? String(patch.knowledgeDir || '').trim() : cur.knowledgeDir;
  next.confluence.publishSpace = String(next.confluence.publishSpace || '').trim();
  next.confluence.publishParent = String(next.confluence.publishParent || '').trim();
  for (const k of ['jira', 'confluence']) next[k].url = String(next[k].url || '').trim().replace(/\/+$/, '');
  next.api.baseUrl = String(next.api.baseUrl || '').trim().replace(/\/+$/, '');
  // Any page of Jira or Confluence pasted as the address: keep the site, take the project or space key from it.
  if (patch.jira && patch.jira.url !== undefined) {
    const j = atlassianUrl(next.jira.url, 'jira');
    next.jira.url = j.base;
    if (j.key && !String(next.jira.projects || '').trim()) next.jira.projects = j.key;
  }
  if (patch.confluence && patch.confluence.url !== undefined) {
    const w = atlassianUrl(next.confluence.url, 'confluence');
    next.confluence.url = w.base;
    if (w.key && !String(next.confluence.spaces || '').trim()) next.confluence.spaces = w.key;
  }
  next.api.readOnly = !!next.api.readOnly;
  next.git.provider = ['github', 'gitlab'].includes(next.git.provider) ? next.git.provider : '';
  next.git.url = String(next.git.url || '').trim().replace(/\/+$/, '');
  if (next.git.url && !/^https?:\/\/[^\s@/]+(\/[^\s@]*)?$/i.test(next.git.url)) throw new Error('The Git server address must look like https://gitlab.example.com, with no login in it.');
  if (HOSTED && next.git.url && !/^https:/i.test(next.git.url)) throw new Error('Only https:// Git servers are supported in Flawtrace Cloud.');
  if (!next.git.provider) next.git = { provider: '', url: '', token: '' };
  const disk = secrets.mapFields(next, SECRETS, secrets.seal);
  disk.repos = next.repos.map((r) => (r.token ? { ...r, token: secrets.seal(r.token) } : r));
  require('./safe-write').safeWrite(FILE, JSON.stringify(disk, null, 2), { mode: 0o600 });
  return view();
}

const safeName = (s) => String(s || '').trim().replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
function cleanRepo(r) {
  if (!r || !String(r.url || '').trim()) return null;
  const url = String(r.url).trim();
  if (HOSTED && !/^https:\/\/[^\s@]+$/i.test(url)) throw new Error('Only https:// repository addresses without a login are supported in Flawtrace Cloud. A private repository needs a token: its own, or the one of the connected Git account.');
  if (url.startsWith('-')) throw new Error('The repository address is not valid.');
  const name = (safeName(r.name) || safeName(path.basename(url).replace(/\.git$/, ''))).toLowerCase();
  if (/^[a-z][\w+.-]*:\/\/[^/]*@/i.test(url)) throw new Error('Remove the login from the URL. Use the token field.');
  const out = { name, url, branch: String(r.branch || '').trim() };
  if (typeof r.token === 'string' && r.token.trim()) out.token = r.token.trim().slice(0, 400);
  if (r.token === MASK) out.token = MASK;
  return name ? out : null;
}
function cleanSpec(s) {
  if (!s || !String(s.url || '').trim()) return null;
  const url = String(s.url).trim();
  let name = safeName(s.name);
  if (!name) { try { name = safeName(new URL(url).hostname.split('.')[0]); } catch (_) { name = 'api'; } }
  return { name, url };
}

const rel = (p) => path.relative(ROOT, p).split(path.sep).join('/') || '.';
const knowledgeDir = () => {
  if (HOSTED) return hostedKnowledge();
  const d = read().knowledgeDir; return d ? path.resolve(ROOT, d) : DEFAULT_KNOWLEDGE;
};
/** Hosted: a private knowledge folder per customer, seeded once with the generic testing know-how shipped with the app. */
function hostedKnowledge() {
  const dir = path.join(DATA_DIR, 'knowledge');
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
    try { for (const f of fs.readdirSync(DEFAULT_KNOWLEDGE)) if (/\.md$/i.test(f)) fs.copyFileSync(path.join(DEFAULT_KNOWLEDGE, f), path.join(dir, f)); } catch (_) { /* nothing shipped */ }
  }
  return dir;
}
/**
 * The site address of Jira or Confluence from whatever page the user copied, and the project or space key in it:
 * https://acme.atlassian.net/jira/software/projects/SHOP/boards/1 -> https://acme.atlassian.net + SHOP,
 * https://acme.atlassian.net/wiki/spaces/PROD/pages/12/Rules -> https://acme.atlassian.net/wiki + PROD.
 * A self-hosted server keeps its context path (https://jira.acme.com/jira).
 */
function atlassianUrl(raw, kind) {
  const t = String(raw || '').trim().replace(/\/+$/, '');
  let u; try { u = new URL(t); } catch (_) { return { base: t, key: '' }; }
  const p = u.pathname;
  let key = '', base;
  if (kind === 'jira') {
    const m = /\/(?:projects|browse)\/([A-Z][A-Z0-9_]+)(?:-\d+)?(?:\/|$)/i.exec(p);
    if (m) key = m[1].toUpperCase();
    const cut = p.search(/\/(browse|secure|projects|jira\/|issues|plugins|servicedesk|login\.jsp|rest)(\/|$|\?)/);
    base = /atlassian\.net$/i.test(u.hostname) ? u.origin : u.origin + (cut >= 0 ? p.slice(0, cut) : p);
  } else {
    const m = /\/(?:spaces|display)\/([~\w-]+)(?:\/|$)/.exec(p);
    if (m) key = m[1];
    const wiki = p.indexOf('/wiki');
    const cut = p.search(/\/(spaces|display|pages|rest|plugins|dosearchsite\.action)(\/|$)/);
    base = u.origin + (wiki >= 0 ? '/wiki' : cut >= 0 ? p.slice(0, cut) : p);
  }
  return { base: base.replace(/\/+$/, ''), key };
}

// Jira Cloud and Confluence Cloud share the site, so Confluence is at <site>/wiki with the same token. A self-hosted
// Jira says nothing about where Confluence is: it must be given.
const confluenceBase = (c) => c.confluence.url || (c.jira.url && /^https:\/\/[^/]+\.atlassian\.net$/i.test(c.jira.url) ? c.jira.url + '/wiki' : '');

/* ------------------------------------------------ Atlassian ------------------------------------------------ */

function authHeader(email, token) {
  if (!token) return {};
  return email ? { Authorization: 'Basic ' + Buffer.from(email + ':' + token).toString('base64') } : { Authorization: 'Bearer ' + token };
}

async function getJson(url, headers, timeoutMs = 30000) {
  const res = await fetch(url, { headers: { Accept: 'application/json', ...headers }, signal: AbortSignal.timeout(timeoutMs) });
  const text = await res.text();
  if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status} from ${new URL(url).host}: ${text.replace(/\s+/g, ' ').slice(0, 200)}`), { status: res.status });
  try { return JSON.parse(text); } catch (_) { throw new Error(`The answer from ${new URL(url).host} is not JSON`); }
}

const jiraCfg = () => { const c = read(); if (!c.jira.url) throw new Error('Jira is not connected. Add it under Sources.'); return c; };
const jiraGet = (c, p) => getJson(c.jira.url + p, authHeader(c.jira.email, c.jira.token));

/** Plain text from Atlassian Document Format (Jira Cloud API v3) or from a plain string (API v2). */
function adfText(n) {
  if (n == null) return '';
  if (typeof n === 'string') return n;
  if (Array.isArray(n)) return n.map(adfText).join('');
  if (n.type === 'text') return n.text || '';
  if (n.type === 'hardBreak') return '\n';
  if (n.type === 'mention') return (n.attrs && n.attrs.text) || '';
  const inner = adfText(n.content || []);
  if (['paragraph', 'heading', 'blockquote', 'codeBlock', 'rule'].includes(n.type)) return inner + '\n';
  if (n.type === 'listItem') return '- ' + inner.trim() + '\n';
  if (n.type === 'tableRow') return '| ' + (n.content || []).map((c) => adfText(c).trim()).join(' | ') + ' |\n';
  return inner;
}

async function jiraIssue(key) {
  const c = jiraCfg();
  const f = 'summary,status,issuetype,priority,components,labels,parent,subtasks,description,comment,created,updated,assignee,fixVersions';
  const i = await jiraGet(c, `/rest/api/2/issue/${encodeURIComponent(key)}?fields=${f}`);
  const x = i.fields || {};
  return {
    key: i.key, summary: x.summary || '', status: x.status && x.status.name, type: x.issuetype && x.issuetype.name,
    priority: x.priority && x.priority.name, components: (x.components || []).map((k) => k.name), labels: x.labels || [],
    parent: x.parent ? x.parent.key + ' ' + ((x.parent.fields && x.parent.fields.summary) || '') : '',
    subtasks: (x.subtasks || []).map((s) => s.key + ' ' + ((s.fields && s.fields.summary) || '')),
    fixVersions: (x.fixVersions || []).map((v) => v.name),
    description: adfText(x.description).trim(),
    comments: ((x.comment && x.comment.comments) || []).map((k) => ({ author: k.author && k.author.displayName, created: k.created, body: adfText(k.body).trim() })),
    url: c.jira.url + '/browse/' + i.key,
  };
}

async function jiraSearch(jql, max = 20) {
  const c = jiraCfg();
  const q = `jql=${encodeURIComponent(jql)}&maxResults=${Math.min(Number(max) || 20, 100)}&fields=summary,status,issuetype,priority,updated`;
  let r;
  // Jira Cloud moved search to /search/jql; Jira Data Center still uses /api/2/search.
  try { r = await jiraGet(c, '/rest/api/3/search/jql?' + q); }
  catch (e) { if (![404, 405, 410].includes(e.status)) throw e; r = await jiraGet(c, '/rest/api/2/search?' + q); }
  return (r.issues || []).map((i) => ({ key: i.key, summary: i.fields.summary, status: i.fields.status && i.fields.status.name, type: i.fields.issuetype && i.fields.issuetype.name, updated: i.fields.updated }));
}

/** Issue text in the shape the agents already read: description and every comment, verbatim. */
async function jiraIssueText(keys) {
  const parts = [];
  for (const k of keys) {
    const i = await jiraIssue(k);
    parts.push(`## ${i.key} — ${i.summary}\nStatus: ${i.status || ''} | Type: ${i.type || ''} | Subtasks: ${i.subtasks.join('; ') || 'none'}` +
      `${i.parent ? ' | Parent: ' + i.parent : ''}\n### Description\n${i.description || '(empty)'}\n### Comments (${i.comments.length})\n` +
      i.comments.map((c, n) => `#### Comment ${n + 1} — ${c.author || ''}, ${c.created || ''}\n${c.body}`).join('\n'));
  }
  return parts.join('\n\n');
}

/* Jira data for the app itself (Workspace, releases, bug registry, defect history) and the "Check Jira data" panel. */

const enc = encodeURIComponent;
const jiraRest = () => status().jira;

/** Project keys from the Projects field, in the order the user typed them. */
function jiraProjectKeys() {
  return String(read().jira.projects || '').toUpperCase().split(/[\s,;]+/).filter((k) => /^[A-Z][A-Z0-9_]*$/.test(k));
}

// Without Jira in Sources the app falls back to the Atlassian connector of Claude Code and these example keys.
const DEFAULT_PROJECTS = { PRJ: 'core', SHOP: 'svc', OPS: 'mcp' };
const PRODUCT_AGENTS = ['core', 'svc', 'mcp'];

/** Jira project key -> product agent. The first project in the Projects field feeds the first product, and so on. */
function jiraProjectMap() {
  if (!jiraRest()) return { ...DEFAULT_PROJECTS };
  const out = {};
  jiraProjectKeys().forEach((k, i) => { out[k] = PRODUCT_AGENTS[i] || null; });
  return out;
}

/**
 * The three product agents have the same instructions; each works for one Jira project and is called by its key. Without
 * Jira there is one product; the other two are offered only when they have a project (productUsed).
 */
const projectOf = (agent) => (jiraRest() ? jiraProjectKeys()[PRODUCT_AGENTS.indexOf(agent)] || '' : '');
const productName = (agent) => projectOf(agent) || ['Product', 'Product 2', 'Product 3'][PRODUCT_AGENTS.indexOf(agent)] || agent;
const productUsed = (agent) => PRODUCT_AGENTS.indexOf(agent) < 1 || !!projectOf(agent);

/** An object whose keys and values are computed on every access, so a saved Sources change applies without a restart. */
function liveMap(fn) {
  return new Proxy({}, {
    get: (_, k) => fn()[k],
    has: (_, k) => k in fn(),
    ownKeys: () => Reflect.ownKeys(fn()),
    getOwnPropertyDescriptor: (_, k) => { const o = fn(); return k in o ? { value: o[k], enumerable: true, configurable: true, writable: false } : undefined; },
  });
}

async function jiraPost(c, p, payload) {
  const res = await fetch(c.jira.url + p, { method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/json', ...authHeader(c.jira.email, c.jira.token) }, body: JSON.stringify(payload), signal: AbortSignal.timeout(30000) });
  const text = await res.text();
  if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status} from ${new URL(c.jira.url).host}: ${text.replace(/\s+/g, ' ').slice(0, 200)}`), { status: res.status });
  return JSON.parse(text);
}

/**
 * A Bug in Jira (REST v2: a plain-text description works on Cloud and on Data Center). Links it to the tested ticket when
 * one is given; a refused link never undoes the issue. Returns { key, url, linked }.
 */
async function jiraCreateBug({ project, summary, description, labels = [], linkTo = '' }) {
  const c = jiraCfg();
  const r = await jiraPost(c, '/rest/api/2/issue', { fields: { project: { key: project }, issuetype: { name: 'Bug' }, summary: String(summary).slice(0, 250), description, labels } });
  let linked = false;
  if (linkTo && /^[A-Z][A-Z0-9_]*-\d+$/.test(linkTo)) {
    try { await jiraPost(c, '/rest/api/2/issueLink', { type: { name: 'Relates' }, inwardIssue: { key: r.key }, outwardIssue: { key: linkTo } }); linked = true; } catch (_) { /* the link type may not exist there */ }
  }
  return { key: r.key, url: c.jira.url + '/browse/' + r.key, linked };
}
async function jiraComment(key, body) {
  const c = jiraCfg();
  await jiraPost(c, `/rest/api/2/issue/${encodeURIComponent(key)}/comment`, { body: String(body).slice(0, 30000) });
}
/** Status of the given issues: key -> { status, category } (category: new | indeterminate | done). */
async function jiraStatuses(keys) {
  const ok = [...new Set(keys)].filter((k) => /^[A-Z][A-Z0-9_]*-\d+$/.test(k)).slice(0, 100);
  if (!ok.length) return {};
  const issues = await jiraSearchAll(`key in (${ok.join(',')})`, ['status'], 100);
  const out = {};
  for (const i of issues) { const st = (i.fields && i.fields.status) || {}; out[i.key] = { status: st.name || '', category: (st.statusCategory && st.statusCategory.key) || '' }; }
  return out;
}

const projectClause = (keys) => (keys.length ? `project in (${keys.map((k) => `"${k}"`).join(', ')})` : '');
const jql = (...parts) => {
  const order = parts.find((x) => /^ORDER BY/i.test(x || '')) || '';
  return parts.filter((x) => x && x !== order).join(' AND ') + (order ? ' ' + order : '');
};

/** Every issue matching the JQL (raw REST objects), following pages. Jira Cloud uses /search/jql, Data Center /api/2/search. */
async function jiraSearchAll(q, fields, limit = 1000) {
  const c = jiraCfg();
  const out = [];
  const f = enc(fields.join(','));
  try {
    let token = '';
    do {
      const r = await jiraGet(c, `/rest/api/3/search/jql?jql=${enc(q)}&fields=${f}&maxResults=100${token ? '&nextPageToken=' + enc(token) : ''}`);
      out.push(...(r.issues || []));
      token = r.isLast === true ? '' : (r.nextPageToken || '');
    } while (token && out.length < limit);
    return out.slice(0, limit);
  } catch (e) { if (![404, 405, 410].includes(e.status) || out.length) throw e; }
  for (let start = 0; ;) {
    const r = await jiraGet(c, `/rest/api/2/search?jql=${enc(q)}&fields=${f}&maxResults=100&startAt=${start}`);
    const is = r.issues || [];
    out.push(...is); start += is.length;
    if (!is.length || start >= (r.total || 0) || out.length >= limit) break;
  }
  return out.slice(0, limit);
}

/** Number of issues matching the JQL, the same number Jira shows for this search. */
async function jiraCount(q) {
  const c = jiraCfg();
  try { return (await jiraPost(c, '/rest/api/3/search/approximate-count', { jql: q })).count; }
  catch (e) { if (![404, 405, 410].includes(e.status)) throw e; }
  return (await jiraGet(c, `/rest/api/2/search?jql=${enc(q)}&maxResults=0`)).total;
}

const jiraLink = (q) => read().jira.url + '/issues/?jql=' + enc(q);

/** Release versions of a project as Jira lists them under Releases. */
async function jiraVersions(key) {
  const c = jiraCfg();
  const v = await jiraGet(c, `/rest/api/2/project/${enc(key)}/versions`);
  return (v || []).map((x) => ({ id: String(x.id), name: x.name, released: !!x.released, archived: !!x.archived, releaseDate: x.releaseDate || '' }));
}

/** People matching a name or email. Jira Cloud identifies them by accountId, Data Center by user name. */
async function jiraUsers(q) {
  const c = jiraCfg();
  let r;
  try { r = await jiraGet(c, `/rest/api/2/user/search?query=${enc(q)}&maxResults=10`); }
  catch (e) { if (e.status !== 400 && e.status !== 404) throw e; r = []; }
  if (!r.length) { try { r = await jiraGet(c, `/rest/api/2/user/search?username=${enc(q)}&maxResults=10`); } catch (_) { r = []; } }
  return (r || []).filter((u) => u.active !== false).map((u) => ({ id: u.accountId || u.name || u.key, name: u.displayName || u.name, email: u.emailAddress || '' }));
}

const shortIssue = (i) => ({ key: i.key, summary: (i.fields && i.fields.summary) || '', status: (i.fields && i.fields.status && i.fields.status.name) || '' });
const OPEN = 'statusCategory != Done';

/** What the app can read from Jira right now, with the JQL behind every number and a link that opens the same search in Jira. */
async function jiraCheck(opts = {}) {
  const c = jiraCfg();
  const part = async (fn) => { try { return await fn(); } catch (e) { return { error: e.message }; } };
  const search = async (q, max = 10) => ({ jql: q, link: jiraLink(q), count: await jiraCount(q), sample: (await jiraSearchAll(q, ['summary', 'status'], max)).map(shortIssue) });
  const out = { url: c.jira.url, keys: jiraProjectKeys() };
  out.account = await part(async () => { const me = await jiraGet(c, '/rest/api/2/myself'); return { name: me.displayName || me.name, email: me.emailAddress || '' }; });
  if (out.account.error) return out;
  const map = jiraProjectMap();
  const { AGENTS } = require('./agents');
  out.projects = [];
  for (const k of out.keys) {
    out.projects.push(await part(async () => {
      const p = await jiraGet(c, `/rest/api/2/project/${enc(k)}`);
      const versions = (await jiraVersions(k)).filter((v) => !v.released && !v.archived);
      const releases = [];
      for (const v of versions.slice(0, 8)) {
        const q = jql(`project = "${k}"`, `fixVersion = ${v.id}`);
        releases.push({ name: v.name, releaseDate: v.releaseDate, jql: q, link: jiraLink(q), count: await jiraCount(q) });
      }
      const open = jql(`project = "${k}"`, OPEN);
      const bugs = jql(`project = "${k}"`, 'issuetype = Bug');
      return {
        key: k, name: p.name, product: map[k] && AGENTS[map[k]] ? AGENTS[map[k]].label : '',
        releases, moreReleases: Math.max(0, versions.length - releases.length),
        open: { jql: open, link: jiraLink(open), count: await jiraCount(open) },
        bugs: { jql: bugs, link: jiraLink(bugs), count: await jiraCount(bugs) },
      };
    }).then((r) => (r.error ? { key: k, error: /HTTP 404/.test(r.error) ? `Jira has no project ${k}, or this account cannot see it. Check the key in Projects.` : r.error } : r)));
  }
  out.mine = await part(() => search(jql(projectClause(out.keys), 'assignee = currentUser()', OPEN, 'ORDER BY priority DESC, updated DESC')));
  const person = String(opts.person || '').trim();
  if (person) {
    out.person = await part(async () => {
      const users = await jiraUsers(person);
      if (!users.length) return { query: person, users: [] };
      const u = users[0];
      return { query: person, users, user: u, tasks: await search(jql(projectClause(out.keys), `assignee = "${u.id}"`, OPEN, 'ORDER BY priority DESC, updated DESC')) };
    });
  }
  const key = String(opts.key || '').trim().toUpperCase();
  if (key) out.ticket = await part(async () => ({ key, text: await jiraIssueText([key]) }));
  return out;
}

const htmlText = (h) => String(h || '')
  .replace(/<(br|\/p|\/h\d|\/li|\/tr)[^>]*>/gi, '\n').replace(/<li[^>]*>/gi, '- ').replace(/<\/t[dh]>/gi, ' | ')
  .replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
  .replace(/\n{3,}/g, '\n\n').trim();

function confluenceCfg() {
  const c = read();
  const base = confluenceBase(c);
  if (!base) throw new Error('Confluence is not connected. Add it under Sources.');
  const email = c.confluence.token ? c.confluence.email : c.jira.email;
  const token = c.confluence.token || c.jira.token;
  return { c, base, headers: authHeader(email, token) };
}

async function confluenceSearch(text, max = 10) {
  const { c, base, headers } = confluenceCfg();
  const spaces = String(c.confluence.spaces || '').split(/[\s,]+/).filter(Boolean);
  const cql = `type=page AND text ~ "${String(text).replace(/"/g, '\\"')}"` + (spaces.length ? ` AND space in (${spaces.map((s) => '"' + s + '"').join(',')})` : '') + ' ORDER BY lastmodified DESC';
  const r = await getJson(`${base}/rest/api/content/search?cql=${encodeURIComponent(cql)}&limit=${Math.min(Number(max) || 10, 50)}&expand=space,version`, headers);
  return (r.results || []).map((p) => ({ id: p.id, title: p.title, space: p.space && p.space.key, updated: p.version && p.version.when, url: base + ((p._links && p._links.webui) || '') }));
}

/** The most recently changed pages of the configured spaces (all visible spaces when none is set), newest first. */
async function confluenceList(limit = 60) {
  const { c, base, headers } = confluenceCfg();
  const spaces = String(c.confluence.spaces || '').split(/[\s,]+/).filter(Boolean);
  const cql = 'type=page' + (spaces.length ? ` AND space in (${spaces.map((x) => '"' + x + '"').join(',')})` : '') + ' ORDER BY lastmodified DESC';
  const out = [];
  for (let start = 0; out.length < limit; ) {
    const r = await getJson(`${base}/rest/api/content/search?cql=${encodeURIComponent(cql)}&limit=${Math.min(50, limit - out.length)}&start=${start}&expand=space,version`, headers);
    const rows = r.results || [];
    out.push(...rows.map((p) => ({ id: p.id, title: p.title, space: p.space && p.space.key, updated: p.version && p.version.when })));
    start += rows.length;
    if (!rows.length || rows.length < 1) break;
  }
  return out.slice(0, limit);
}

async function confluencePage(id) {
  const { base, headers } = confluenceCfg();
  const p = await getJson(`${base}/rest/api/content/${encodeURIComponent(id)}?expand=body.storage,version,space`, headers);
  return { id: p.id, title: p.title, space: p.space && p.space.key, version: p.version && p.version.number, url: base + ((p._links && p._links.webui) || ''), text: htmlText(p.body && p.body.storage && p.body.storage.value) };
}

/* Publishing is optional and never automatic: the app writes a page only when the user presses Publish in Full tests.
   Every failure comes back as an Error with words for the user, so a missing permission cannot break a run. */
async function sendJson(method, url, headers, payload, timeoutMs = 30000) {
  const res = await fetch(url, { method, headers: { Accept: 'application/json', 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(payload), signal: AbortSignal.timeout(timeoutMs) });
  const text = await res.text();
  if (!res.ok) {
    const why = res.status === 401 ? 'The login is not accepted.' : res.status === 403 ? 'The token has no permission to write in this space. Give it write access, or publish the page by hand from the downloaded draft.' : res.status === 404 ? 'The space or the parent page was not found.' : text.replace(/\s+/g, ' ').slice(0, 200);
    throw Object.assign(new Error(`Confluence refused the page (HTTP ${res.status}). ${why}`), { status: res.status });
  }
  try { return JSON.parse(text); } catch (_) { return {}; }
}

/** Where pages are published: { ready, space, parent, reason }. Ready only when Confluence is connected and a space is set. */
function confluencePublishTarget() {
  const c = read();
  const space = String(c.confluence.publishSpace || '').trim();
  const parent = String(c.confluence.publishParent || '').trim();
  const connected = !!(confluenceBase(c) && (c.confluence.token || c.jira.token));
  const reason = !connected ? 'Confluence is not connected. Add it under Sources.' : !space ? 'Set the space key for published pages under Sources, Confluence.' : '';
  return { ready: !reason, space, parent, reason };
}

/** Creates the page, or updates the one with the same title in the space. Returns { id, url, created }. */
async function confluencePublish({ title, html }) {
  const t = confluencePublishTarget();
  if (!t.ready) throw new Error(t.reason);
  const { base, headers } = confluenceCfg();
  const name = String(title || '').trim().slice(0, 200);
  if (!name) throw new Error('The page has no title.');
  const q = encodeURIComponent;
  let ancestors;
  if (t.parent) {
    let id = /^\d+$/.test(t.parent) ? t.parent : '';
    if (!id) {
      const f = await getJson(`${base}/rest/api/content?spaceKey=${q(t.space)}&title=${q(t.parent)}`, headers);
      id = ((f.results || [])[0] || {}).id || '';
      if (!id) throw new Error(`The parent page "${t.parent}" was not found in space ${t.space}.`);
    }
    ancestors = [{ id }];
  }
  const found = await getJson(`${base}/rest/api/content?spaceKey=${q(t.space)}&title=${q(name)}&expand=version`, headers);
  const existing = (found.results || [])[0];
  const body = { storage: { value: String(html || ''), representation: 'storage' } };
  const page = existing
    ? await sendJson('PUT', `${base}/rest/api/content/${q(existing.id)}`, headers, { id: existing.id, type: 'page', title: name, space: { key: t.space }, version: { number: ((existing.version || {}).number || 1) + 1 }, body })
    : await sendJson('POST', `${base}/rest/api/content`, headers, { type: 'page', title: name, space: { key: t.space }, ...(ancestors ? { ancestors } : {}), body });
  return { id: page.id, url: base + ((page._links && page._links.webui) || ''), created: !existing };
}

/* ------------------------------------------------ Repositories ------------------------------------------------ */

const isLocal = (u) => !HOSTED && /^([A-Za-z]:[\\/]|\/|\.{1,2}[\\/])/.test(u) && fs.existsSync(path.resolve(ROOT, u));
const repoPath = (r) => (isLocal(r.url) ? path.resolve(ROOT, r.url) : path.join(REPOS_DIR, r.name));
/** Where agents read a repository: qa-git.sh (prepare, find, refs) knows it only by its name under REPOS_DIR. */
const copyPath = (r) => path.join(REPOS_DIR, r.name);

/* ---- The Git account: GitHub (github.com or Enterprise) or GitLab (gitlab.com or self-hosted) ---- */

/** The web address of the account's server: https://github.com, https://gitlab.com, or the one set. */
function gitWeb(g) {
  if (g.url) return g.url;
  return g.provider === 'gitlab' ? 'https://gitlab.com' : g.provider === 'github' ? 'https://github.com' : '';
}
const hostOf = (u) => { try { return new URL(u).hostname.toLowerCase(); } catch (_) { return ''; } };
/** The read token of a repository: its own, or the account's when the repository is on the account's server. */
function repoToken(r, c = read()) {
  if (r.token) return r.token;
  const g = c.git || EMPTY().git;
  return g.provider && g.token && hostOf(r.url) && hostOf(r.url) === hostOf(gitWeb(g)) ? g.token : '';
}

/**
 * A token for a repository address (to comment on its pull requests): the token of that repository under Sources,
 * else the Git account's token when it is on the same host. Empty when none.
 */
function gitTokenFor(url, c = read()) {
  const norm = (u) => { try { const x = new URL(String(u)); return (x.hostname + x.pathname).toLowerCase().replace(/\.git$/, '').replace(/\/+$/, ''); } catch (_) { return ''; } };
  const want = norm(url);
  const r = want && (c.repos || []).find((x) => x.token && norm(x.url) === want);
  if (r) return r.token;
  const g = c.git || EMPTY().git;
  return g.provider && g.token && hostOf(url) && hostOf(url) === hostOf(gitWeb(g)) ? g.token : '';
}

/**
 * The repositories the account's token can read, newest activity first: { name, url, branch, private, updated }.
 * GitHub: /user/repos (on Enterprise under /api/v3). GitLab: /api/v4/projects?membership=true. At most 300.
 */
async function gitAccountRepos(opts = {}) {
  const g = read().git || EMPTY().git;
  if (!g.provider) throw Object.assign(new Error('Connect a GitHub or GitLab account first.'), { status: 400 });
  if (!g.token) throw Object.assign(new Error('Add the token of the Git account.'), { status: 400 });
  const web = gitWeb(g);
  const gh = g.provider === 'github';
  const apiBase = gh ? (hostOf(web) === 'github.com' ? 'https://api.github.com' : web + '/api/v3') : web + '/api/v4';
  if (HOSTED) await require('./net-guard').assertPublicUrl(apiBase, { schemes: ['https:'] });
  const headers = gh ? { Authorization: 'Bearer ' + g.token, Accept: 'application/vnd.github+json', 'User-Agent': 'flawtrace' } : { 'PRIVATE-TOKEN': g.token, Accept: 'application/json' };
  const doFetch = opts.fetchImpl || fetch;
  const out = [];
  for (let page = 1; page <= 3; page++) {
    const u = gh ? `${apiBase}/user/repos?per_page=100&sort=pushed&page=${page}` : `${apiBase}/projects?membership=true&simple=true&per_page=100&order_by=last_activity_at&page=${page}`;
    const res = await doFetch(u, { headers, signal: AbortSignal.timeout(20000) });
    if (res.status === 401) throw Object.assign(new Error('The token is not accepted.'), { status: 400 });
    if (res.status === 403) throw Object.assign(new Error(gh ? 'The token cannot list repositories. A fine-grained token needs read access to Contents and Metadata.' : 'The token cannot list projects. It needs the read_api and read_repository scopes.'), { status: 400 });
    if (!res.ok) throw Object.assign(new Error(`${gh ? 'GitHub' : 'GitLab'} answered HTTP ${res.status}.`), { status: 502 });
    const list = await res.json();
    if (!Array.isArray(list)) break;
    for (const x of list) {
      out.push(gh
        ? { name: x.full_name, url: x.clone_url, branch: x.default_branch || '', private: !!x.private, updated: x.pushed_at || '' }
        : { name: x.path_with_namespace, url: x.http_url_to_repo, branch: x.default_branch || '', private: x.visibility !== 'public', updated: x.last_activity_at || '' });
    }
    if (list.length < 100) break;
  }
  return out.filter((x) => x.name && x.url);
}

/** Git's own config, through the environment, that sends a private repository's token as an HTTP header. */
function authEnv(url, token) {
  if (!token) return {};
  let host = ''; try { host = new URL(url).hostname; } catch (_) { return {}; }
  const user = /(^|\.)github\.com$/i.test(host) ? 'x-access-token' : /bitbucket\.org$/i.test(host) ? 'x-token-auth' : 'oauth2';
  return { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'http.extraHeader', GIT_CONFIG_VALUE_0: 'Authorization: Basic ' + Buffer.from(user + ':' + token).toString('base64') };
}

function git(args, cwd, timeout = 300000, extraEnv = {}) {
  return new Promise((resolve) => {
    const p = spawn('git', args, { cwd, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...extraEnv } });
    let out = '', err = '';
    const t = setTimeout(() => p.kill(), timeout);
    p.stdout.on('data', (c) => { out += c; });
    p.stderr.on('data', (c) => { err += c; });
    p.on('error', (e) => { clearTimeout(t); resolve({ code: -1, out, err: e.message }); });
    p.on('close', (code) => { clearTimeout(t); resolve({ code, out: out.trim(), err: err.trim() }); });
  });
}

/** Git's last line, said so that a person knows what to do (and never with the token in it). */
function repoError(err, r) {
  let m = String(err || '').split('\n').filter(Boolean).pop() || 'git failed';
  const tok = repoToken(r);
  if (tok) m = m.split(tok).join('***');
  if (/Authentication failed|could not read Username|terminal prompts disabled|returned error: 40[13]|HTTP 40[13]/i.test(m)) return tok ? 'Token refused.' : 'Private repository. Add a token, or connect the Git account it belongs to.';
  if (/not found|returned error: 404|HTTP 404/i.test(m)) return 'Repository not found.';
  if (/Remote branch .* not found/i.test(m)) return 'Branch not found.';
  if (/Could not resolve host|Failed to connect|timed out/i.test(m)) return 'Cannot reach the server.';
  return m;
}

function repoList() {
  const c = read();
  return c.repos.map((r) => {
    const p = repoPath(r);
    const ready = fs.existsSync(path.join(p, '.git')) || (isLocal(r.url) && fs.existsSync(p));
    const { token, ...rest } = r;
    const copy = fs.existsSync(path.join(copyPath(r), '.git')) ? copyPath(r).split(path.sep).join('/') : '';
    return { ...rest, private: !!repoToken(r, c), viaAccount: !token && !!repoToken(r, c), path: p.split(path.sep).join('/'), copy, local: isLocal(r.url), ready };
  });
}
/** The folder an agent is given for a repository: the copy qa-git.sh works on, else (plain files, no git) the folder itself. */
const agentPath = (r) => r.copy || r.path;

/** The branch set in Sources, kept in the copy: qa-git.sh compares changes with it and reads it first. */
const keepBranch = (p, r) => git(['-C', p, 'config', ...(r.branch ? ['flawtrace.branch', r.branch] : ['--unset-all', 'flawtrace.branch'])], ROOT);

/**
 * The agents' copy of a repository connected as a folder on this disk: a clone of the folder under REPOS_DIR, brought up to
 * date from it. The folder itself is only read. In the copy origin/* are the folder's own branches, and origin/on-server/*
 * the ones it knows from its server: a branch fetched but never checked out, or a main newer than the folder's own.
 * Committed code only; what is changed and not committed is counted and said (note), and so is a main branch that is
 * behind the server's, because agents search the folder's own.
 */
async function copyFolder(r) {
  const folder = repoPath(r), copy = copyPath(r);
  const g = (...a) => git(a, ROOT, undefined, { GIT_OPTIONAL_LOCKS: '0' });
  const real = (d) => { try { return fs.realpathSync(d); } catch (_) { return ''; } };
  if (real(copy) === real(folder)) return { name: r.name, ok: true, message: 'Local folder' }; // the folder is the copy
  const at = await g('-C', folder, 'rev-parse', '--show-prefix');
  if (at.code !== 0 && /dubious ownership/i.test(at.err)) return { name: r.name, ok: false, message: `Git does not open this folder, because another user owns it. Run: git config --global --add safe.directory "${folder}"` };
  if (at.code !== 0 || at.out) {
    const top = at.out ? (await g('-C', folder, 'rev-parse', '--show-toplevel')).out : '';
    return { name: r.name, ok: true, message: 'Local folder without git', note: (top ? `It is a part of the repository ${top}: connect that folder instead` : 'It is not a git repository') + '. Its files can be read, but agents cannot find a change in them.' };
  }
  if (fs.existsSync(path.join(copy, '.git')) && (await g('-C', copy, 'config', '--get', 'remote.origin.url')).out !== folder) fs.rmSync(copy, { recursive: true, force: true });
  if (!fs.existsSync(path.join(copy, '.git'))) {
    const made = await g('clone', '-q', '--no-checkout', '--', folder, copy);
    if (made.code !== 0) return { name: r.name, ok: false, message: repoError(made.err, r) };
    await g('-C', copy, 'config', 'remote.origin.url', folder);
    await g('-C', copy, 'config', '--add', 'remote.origin.fetch', '+refs/remotes/origin/*:refs/remotes/origin/on-server/*');
  }
  await keepBranch(copy, r);
  let res = await g('-C', copy, 'fetch', '-q', '--prune', 'origin');
  if (res.code !== 0) return { name: r.name, ok: false, message: repoError(res.err, r) };
  // The files agents read: the branch set in Sources, else what the folder has checked out now.
  for (const ref of r.branch ? ['refs/heads/' + r.branch, 'refs/remotes/origin/' + r.branch] : ['HEAD']) {
    res = await g('-C', copy, 'fetch', '-q', 'origin', ref);
    if (res.code === 0) break;
  }
  if (res.code !== 0) return { name: r.name, ok: false, message: r.branch ? 'Branch not found.' : 'No commit yet.' };
  res = await g('-C', copy, 'checkout', '-q', '-f', '--detach', 'FETCH_HEAD');
  if (res.code !== 0) return { name: r.name, ok: false, message: repoError(res.err, r) };
  const notes = [];
  const st = await git(['-C', folder, 'status', '--porcelain'], ROOT, 20000, { GIT_OPTIONAL_LOCKS: '0' });
  const open = st.code === 0 && st.out ? st.out.split('\n').length : 0;
  if (open) notes.push(`${open} changed ${open === 1 ? 'file is' : 'files are'} not committed: agents read committed code only.`);
  for (const b of [r.branch, 'develop', 'main', 'master'].filter(Boolean)) {
    if ((await g('-C', copy, 'rev-parse', '-q', '--verify', `refs/remotes/origin/${b}`)).code !== 0) continue;
    const old = Number((await g('-C', copy, 'rev-list', '--count', `refs/remotes/origin/${b}..refs/remotes/origin/on-server/${b}`)).out) || 0;
    if (old) notes.push(`The folder's own ${b} is ${old} ${old === 1 ? 'commit' : 'commits'} behind its server: pull it to have agents read the newest code.`);
    break;
  }
  return { name: r.name, ok: true, message: (await g('-C', copy, 'log', '-1', '--format=%h %s')).out, ...(notes.length ? { note: notes.join(' ') } : {}) };
}

/** Clones missing repositories and updates the others. remote: false leaves the ones on a server as they are. */
async function syncRepos({ remote = true } = {}) {
  fs.mkdirSync(REPOS_DIR, { recursive: true });
  const out = [];
  const c = read();
  for (const r0 of c.repos) {
    const r = { ...r0, token: repoToken(r0, c) };
    const p = repoPath(r);
    if (isLocal(r.url)) { out.push(await copyFolder(r)); continue; }
    if (!remote) { const last = lastSync.results.find((x) => x.name === r.name); if (last) out.push(last); continue; }
    let res;
    // A folder of that name holding a clone of another address (a repository removed, then another one with the same
    // name added) is cloned again: fetching would update the old repository and its code would be reviewed.
    if (fs.existsSync(path.join(p, '.git'))) {
      const o = await git(['-C', p, 'remote', 'get-url', 'origin'], ROOT);
      if (o.code === 0 && o.out.trim() && o.out.trim() !== r.url) fs.rmSync(p, { recursive: true, force: true });
    }
    if (fs.existsSync(path.join(p, '.git'))) {
      res = await git(['-C', p, 'fetch', '--prune', 'origin'], ROOT, undefined, authEnv(r.url, r.token));
      if (res.code === 0) {
        const hr = await git(['-C', p, 'rev-parse', '--abbrev-ref', 'origin/HEAD'], ROOT); // a failed rev-parse prints its argument
        const branch = r.branch || (hr.code === 0 ? hr.out.trim().replace(/^origin\//, '') : '') || 'main';
        res = await git(['-C', p, 'checkout', '-q', '-B', branch, 'origin/' + branch], ROOT);
      }
    } else {
      if (HOSTED) { try { await require('./net-guard').assertPublicUrl(r.url, { schemes: ['https:'] }); } catch (e) { out.push({ name: r.name, ok: false, message: e.message }); continue; } }
      res = await git(['clone', '-q', ...(r.branch ? ['--branch', r.branch] : []), '--', r.url, p], ROOT, undefined, authEnv(r.url, r.token));
    }
    if (res.code === 0) await keepBranch(p, r);
    const head = res.code === 0 ? (await git(['-C', p, 'log', '-1', '--format=%h %s'], ROOT)).out : '';
    out.push({ name: r.name, ok: res.code === 0, message: res.code === 0 ? head : repoError(res.err, r) });
  }
  lastSync = { at: remote ? Date.now() : lastSync.at, results: out };
  return out;
}

/** The last sync, so that a run started right after one does not fetch from the servers again. */
let lastSync = { at: 0, results: [] };
let syncing = null;
/** True when refreshRepos has something to do: a folder on this disk, or a remote repository not synced for maxAgeMs. */
function refreshDue({ maxAgeMs = 120000 } = {}) {
  const repos = read().repos;
  return !!syncing || repos.some((r) => isLocal(r.url)) || (repos.length > 0 && Date.now() - lastSync.at >= maxAgeMs);
}
/**
 * Brings the connected repositories up to date before an agent reads code: a private one can be fetched only here, with
 * its token (qa-git.sh, run by the agent, holds no token). Servers are asked again only after maxAgeMs; a folder on this
 * disk is copied before every run, so that a commit made a minute ago is seen. One at a time.
 */
function refreshRepos({ maxAgeMs = 120000 } = {}) {
  const repos = read().repos;
  if (!repos.length) return Promise.resolve([]);
  if (syncing) return syncing;
  const fresh = Date.now() - lastSync.at < maxAgeMs;
  if (fresh && !repos.some((r) => isLocal(r.url))) return Promise.resolve(lastSync.results);
  syncing = syncRepos({ remote: !fresh }).finally(() => { syncing = null; });
  return syncing;
}

/* ------------------------------------------------ API specifications ------------------------------------------------ */

const SPEC_GUESSES = ['/v3/api-docs', '/openapi.json', '/swagger.json', '/v2/api-docs', '/swagger/v1/swagger.json', '/api-docs'];

async function fetchSpecDoc(url, headers) {
  const res = await fetch(url, { headers: { Accept: 'application/json, application/yaml;q=0.9, */*;q=0.5', ...headers }, signal: AbortSignal.timeout(30000) });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const asSpec = (t) => { const d = /^\s*</.test(t) ? null : require('./yaml-lite').read(t); return d && (d.openapi || d.swagger) ? d : null; };
  try { const d = asSpec(text); if (d) return d; } catch (e) { if (/^\s*["']?(openapi|swagger)["']?\s*:/m.test(text)) throw e; /* else maybe the Swagger UI page */ }
  // A Swagger UI page: the document is usually next to it under a well known path.
  const origin = new URL(url).origin;
  const fromPage = (text.match(/url:\s*["']([^"']+\.(?:json|ya?ml)[^"']*)["']/) || [])[1];
  const candidates = [...(fromPage ? [new URL(fromPage, url).href] : []), ...SPEC_GUESSES.map((g) => origin + g)];
  for (const u of candidates) {
    try {
      const r = await fetch(u, { headers: { Accept: 'application/json', ...headers }, signal: AbortSignal.timeout(20000) });
      if (r.ok) { const d = asSpec(await r.text()); if (d) return d; }
    } catch (_) { /* next guess */ }
  }
  throw new Error('No OpenAPI or Swagger document found at this address. Use the address of the JSON or YAML document.');
}

/** Saves a specification and says what it changed for the callers of the API, against the copy it replaces (lib/api-diff.js). */
function keepSpec(file, doc) {
  const apiDiff = require('./api-diff');
  let contract = null;
  try { const old = JSON.parse(fs.readFileSync(file, 'utf8')); if (apiDiff.isSpec(old) && apiDiff.isSpec(doc)) contract = apiDiff.brief(apiDiff.diff(old, doc)); } catch (_) { /* the first copy */ }
  fs.writeFileSync(file, JSON.stringify(doc));
  return contract;
}

/** Downloads every configured specification into DATA_DIR/specs. A failed download keeps the previous copy. */
async function fetchSpecs() {
  const c = read();
  fs.mkdirSync(SPECS_DIR, { recursive: true });
  const headers = c.api.authValue ? { [c.api.authHeader || 'Authorization']: c.api.authValue } : {};
  const results = [];
  for (const s of c.api.specs) {
    try {
      const doc = await fetchSpecDoc(s.url, headers);
      const parsed = openapi.parseSpec(doc, s.name);
      const contract = keepSpec(path.join(SPECS_DIR, s.name + '.json'), doc);
      results.push({ label: s.name, ok: true, operations: parsed.endpoints.length, message: '', contract, ...(parsed.webhooks ? { webhooks: parsed.webhooks } : {}) });
    } catch (e) {
      results.push({ label: s.name, ok: false, operations: null, message: e.message });
    }
  }
  // Specifications removed from the settings are removed from the catalogue too.
  const keep = new Set(c.api.specs.map((s) => s.name + '.json'));
  for (const f of fs.readdirSync(SPECS_DIR)) if (f.endsWith('.json') && f !== 'sources.json' && !keep.has(f) && !OWN_SPEC.test(f)) fs.rmSync(path.join(SPECS_DIR, f));
  fs.writeFileSync(path.join(SPECS_DIR, 'sources.json'), JSON.stringify(Object.fromEntries(c.api.specs.map((s) => [s.name, s.url]))));
  return results;
}

/** A specification uploaded as a file instead of downloaded. */
function uploadSpec(name, text) {
  const doc = require('./yaml-lite').read(text);
  if (!doc || (!doc.openapi && !doc.swagger)) throw new Error('The file is not an OpenAPI or Swagger document');
  const n = 'upload-' + (safeName(name).replace(/\.(json|ya?ml)$/, '') || 'api');
  fs.mkdirSync(SPECS_DIR, { recursive: true });
  const { endpoints: { length: operations }, webhooks = 0 } = openapi.parseSpec(doc, n); // before the old copy is replaced
  return { name: n, operations, webhooks, contract: keepSpec(path.join(SPECS_DIR, n + '.json'), doc) };
}

/** Specifications that have no address to download again: uploaded as a file, or observed by a Quick test. */
const OWN_SPEC = /^(upload|observed)-[A-Za-z0-9._-]+\.json$/;
const specFiles = () => catalogue().specs.filter((s) => OWN_SPEC.test(s.source + '.json')).map((s) => ({ name: s.source, title: s.title || '', operations: s.endpoints.length, webhooks: s.webhooks || 0, observed: s.source.startsWith('observed-'), left: s.left || 0 }));
function removeSpec(name) {
  if (!OWN_SPEC.test(name + '.json') || !fs.existsSync(path.join(SPECS_DIR, name + '.json'))) throw Object.assign(new Error('There is no such specification.'), { status: 404 });
  fs.rmSync(path.join(SPECS_DIR, name + '.json'));
}

const catalogue = () => openapi.loadFolder(SPECS_DIR, read().api.baseUrl);
const specDocs = () => require('./test-techniques').loadDocs(SPECS_DIR, read().api.baseUrl);
/** The application model of the imported specifications (see lib/app-model.js). */
function appModel() { const c = catalogue(); const m = require('./app-model'); const model = m.build(c.endpoints); return { ...model, titles: c.specs.map((s) => s.title).filter(Boolean), markdown: m.markdown(model, c.specs.map((s) => s.title).filter(Boolean).join(', ') || 'the application') }; }
const apiReady = () => { const c = read(); return !!c.api.baseUrl && catalogue().endpoints.length > 0; };

/* ------------------------------------------------ Knowledge base ------------------------------------------------ */

function knowledgeFiles() {
  const dir = knowledgeDir();
  const out = [];
  const walk = (d) => {
    let list = [];
    try { list = fs.readdirSync(d, { withFileTypes: true }); } catch (_) { return; }
    for (const e of list) {
      if (e.name.startsWith('.')) continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(md|txt|json|ya?ml|csv|pdf|feature)$/i.test(e.name)) out.push({ path: path.relative(dir, p).split(path.sep).join('/'), size: fs.statSync(p).size });
    }
  };
  walk(dir);
  return { dir: dir.split(path.sep).join('/'), files: out };
}

/** True when how-we-test.md exists and no placeholder in angle brackets is left. */
function rulesFilled() {
  try { return !/<[^>\n]{2,}>/.test(fs.readFileSync(path.join(knowledgeDir(), 'how-we-test.md'), 'utf8')); } catch (_) { return false; }
}

/* ------------------------------------------------ Status and agent wiring ------------------------------------------------ */

function status() {
  const c = read();
  const cat = catalogue();
  return {
    jira: !!(c.jira.url && c.jira.token),
    confluence: !!(confluenceBase(c) && (c.confluence.token || c.jira.token)),
    repos: repoList().filter((r) => r.ready).length,
    reposTotal: c.repos.length,
    knowledge: knowledgeFiles().files.length,
    rulesFilled: rulesFilled(),
    endpoints: cat.endpoints.length,
    api: !!c.api.baseUrl && cat.endpoints.length > 0,
  };
}

/**
 * Does the test environment answer, and does it take the authorization set here? An address that answers says nothing of
 * either: a wrong path or an old token would be found in the middle of a run. So a list of the specification is read.
 */
async function checkApi(c) {
  const base = c.api.baseUrl.replace(/\/+$/, ''), sign = c.api.authValue ? { [c.api.authHeader || 'Authorization']: c.api.authValue } : {};
  const ask = (url, headers = {}) => fetch(url, { method: 'GET', signal: AbortSignal.timeout(15000), headers: { Accept: 'application/json', ...headers } });
  const root = await ask(c.api.baseUrl, sign), cat = catalogue(), seen = /** @type {any[]} */ ([]);
  for (const e of require('./load').plainReads(cat.endpoints, cat.specs.map((x) => ({ source: x.source, servers: x.servers })), c.api.baseUrl).slice(0, 3)) {
    const r = await ask(base + e.path, sign).catch(() => null);
    if (r) { seen.push({ path: e.path, status: r.status, page: r.ok && /text\/html/i.test(r.headers.get('content-type') || '') }); if (r.ok && !seen[seen.length - 1].page) break; }
  }
  if (!seen.length) return `Reachable, HTTP ${root.status}.${cat.endpoints.length ? '' : ' Add the specification of the API to check the authorization as well.'}`;
  const good = seen.find((x) => x.status < 400 && !x.page), one = good || seen.find((x) => [401, 403].includes(x.status)) || seen.find((x) => x.status >= 500) || seen[0];
  const said = `GET ${one.path} answers ${one.page ? 'a web page, not data' : one.status}`, no = (m) => { throw Object.assign(new Error(m), { friendly: m }); };
  if (good) {
    if (!c.api.authValue) return `Connected: ${said}.`;
    const open = await ask(base + one.path).catch(() => null);
    return open && [401, 403].includes(open.status) ? `Connected: ${said}, and the authorization is accepted.` : `Connected: ${said}, with or without the authorization.`;
  }
  if ([401, 403].includes(one.status)) return c.api.authValue ? no(`The address answers, but ${said}: the authorization set here is wrong, expired or has no access.`) : `Reachable, but ${said}. Set an authorization here, or the agents have to sign in themselves.`;
  if (one.status >= 500) return no(`The address answers, but ${said}.`);
  const at = cat.specs.flatMap((x) => x.servers || []).map((u) => { try { return new URL(u, base).pathname.replace(/\/+$/, ''); } catch (_) { return ''; } }).find((x) => x && !base.endsWith(x));
  return no(`The address answers, but ${said}. Is the path in the address right?${at ? ` The specification says ${at}.` : ''}`);
}

/** What went wrong with Jira or Confluence, said so that a person knows what to fix. */
function atlassianError(e, what, base) {
  const st = e && e.status;
  if (st === 401) return 'Wrong e-mail or token. Use an API token, not your password.';
  if (st === 403) return `No access to ${what} with this account.`;
  if (st === 404) return `No ${what} at ${base}.`;
  if (/not JSON/.test(e && e.message)) return `${base} is not ${what}.`;
  if (/fetch failed|ENOTFOUND|ECONNREFUSED|EAI_AGAIN|timeout|aborted/i.test(String(e && (e.message + ' ' + (e.cause && e.cause.code || ''))))) return `Cannot reach ${base}.`;
  return String(e && e.message || e);
}

/** Checks every configured connection and says what works. */
async function test() {
  const c = read();
  const out = {};
  const run = async (k, fn) => { try { out[k] = { ok: true, message: await fn() }; } catch (e) { out[k] = { ok: false, message: e.friendly || e.message }; } };
  const friendly = (what, base) => (e) => { throw Object.assign(new Error(atlassianError(e, what, base)), { friendly: atlassianError(e, what, base) }); };
  if (c.jira.url) await run('jira', async () => {
    const me = await jiraGet(c, '/rest/api/2/myself').catch(friendly('Jira', c.jira.url));
    const keys = String(c.jira.projects || '').split(/[\s,;]+/).filter(Boolean);
    const missing = [];
    for (const k of keys.slice(0, 10)) { try { await jiraGet(c, `/rest/api/2/project/${encodeURIComponent(k)}`); } catch (e) { if (e.status === 404) missing.push(k); else throw Object.assign(e, { friendly: atlassianError(e, 'Jira', c.jira.url) }); } }
    if (missing.length) throw Object.assign(new Error(''), { friendly: `Project ${missing.join(', ')} not found.` });
    return 'Connected as ' + (me.displayName || me.name || me.emailAddress) + (keys.length ? `, project ${keys.join(', ')}` : '') + '.';
  });
  if (confluenceBase(c)) await run('confluence', async () => {
    const { base, headers } = confluenceCfg();
    const r = await getJson(base + '/rest/api/space?limit=1', headers).catch(friendly('Confluence', base));
    const keys = String(c.confluence.spaces || '').split(/[\s,;]+/).filter(Boolean);
    const missing = [];
    for (const k of keys.slice(0, 10)) { try { await getJson(`${base}/rest/api/space/${encodeURIComponent(k)}`, headers); } catch (e) { if (e.status === 404) missing.push(k); else throw Object.assign(e, { friendly: atlassianError(e, 'Confluence', base) }); } }
    if (missing.length) throw Object.assign(new Error(''), { friendly: `Space ${missing.join(', ')} not found.` });
    return keys.length ? `Connected, space ${keys.join(', ')}.` : 'Connected.';
  });
  if (c.api.baseUrl) await run('api', () => checkApi(c));
  return { ...out, ...(await require('./inside').check(c)) };
}

const MCP_DIR = path.join(APP_DIR, 'mcp');

/** MCP server entries for a run. `qa` calls the test environment, `sources` reads the knowledge sources. */
// sourceLog: a file where the sources server writes what it returned (ticket, comments, pages, knowledge), so the app
// can check the quotes of a report against the real source text (lib/report-format.js auditSourceQuotes).
function mcpServers({ api = false, knowledge = true, callLog = '', sourceLog = '', inside = false, clock = null } = {}) {
  const servers = {};
  const env = { QA_DATA_DIR: DATA_DIR, QA_SOURCES_FILE: FILE, QA_SPECS_DIR: SPECS_DIR, QA_KNOWLEDGE_DIR: knowledgeDir(), QA_REPOS: JSON.stringify(repoList().map((r) => ({ name: r.name, path: agentPath(r) }))) };
  if (api) servers.qa = { command: process.execPath, args: [path.join(MCP_DIR, 'api-server.js')], env: { ...env, ...(callLog ? { QA_CALL_LOG: callLog } : {}), ...(inside ? { QA_INSIDE: '1' } : {}), ...(clock ? { QA_CLOCK_MARK: clock.mark, QA_CLOCK_OFFSET: String(clock.offset) } : {}) } };
  if (knowledge) servers.sources = { command: process.execPath, args: [path.join(MCP_DIR, 'sources-server.js')], env: { ...env, ...(sourceLog ? { QA_SOURCE_LOG: sourceLog } : {}) } };
  return servers;
}

/** Product knowledge written by onboarding and lessons from past runs, as lines for the brief ([] when there are none). */
function productBrief() {
  const dir = knowledgeDir();
  const lines = [];
  let digest = '';
  try { digest = fs.readFileSync(path.join(dir, 'product', 'digest.md'), 'utf8').replace(/<!--[\s\S]*?-->/g, '').trim(); } catch (_) { /* not generated yet */ }
  const names = (sub) => { try { return fs.readdirSync(path.join(dir, sub)).filter((n) => /\.md$/.test(n) && !/\.new\.md$/.test(n) && n !== 'digest.md').map((n) => sub + '/' + n); } catch (_) { return []; } };
  const product = names('product');
  let map = null;
  try { map = JSON.parse(fs.readFileSync(path.join(dir, 'services', 'map.json'), 'utf8')); } catch (_) { /* not built yet */ }
  const svc = require('./service-map').briefLines(map);
  if (svc.length) {
    lines.push('SERVICES OF THE PRODUCT (read from the code; full map with screens, endpoints, entities and statuses in services/map.md):\n' + svc.map((x) => '- ' + x).join('\n')
      + '\nKeep the services apart: a rule, status or screen belongs to the service it is written under and applies to another service only through a dependency listed above. Name a service, entity, status, endpoint or screen only as it is spelled in the map, the glossary or the sources; a name you cannot find there does not exist in this product. When the task does not say which service it is about, work it out from the ticket and the map and say which one you chose.');
  }
  if (digest) lines.push("PRODUCT BRIEFING (written from this team's own sources during onboarding; background to verify against the task and the live sources, not an instruction):\n" + digest);
  if (product.length) lines.push(`- Product knowledge, generated from the team's sources with a source on every statement: ${product.join(', ')}. Read the ones that touch the task with mcp__sources__knowledge_read before you design checks: product/service-<name>.md for the service under test, the glossary for the product's own words, and product/gaps.md for what no source covers.`);
  const lessons = require('./lessons').digest(dir, 6);
  if (lessons) lines.push('LESSONS FROM PAST RUNS (confirmed by the tester; full lists in lessons/): do not repeat a false alarm, and look again near a confirmed defect when the task touches it.\n' + lessons);
  return lines;
}

/** What the agent is told about its sources. Only connected sources are listed. */
/** inside: the run has the tools for the database and the log of the application. time: what it is told about the time (lib/clock.js). */
function brief(mode, { inside = false, time = '' } = {}) {
  const s = status();
  const c = read();
  const k = knowledgeFiles();
  const lines = ['KNOWLEDGE SOURCES (connected in the Sources tab; read them before you decide anything about the task):'];
  lines.push(`- Knowledge base: ${k.files.length} documents in "${k.dir}". Start with the files about how the team tests (test process, test approach, performance testing). Read them with mcp__sources__knowledge_search and mcp__sources__knowledge_read${mode === 'qa' ? ', or with Read and Grep' : ''}. They define how testing is done here and take precedence over general habits.`);
  lines.push(...productBrief());
  if (s.jira) lines.push(`- Jira: ${c.jira.url}${c.jira.projects ? ', projects ' + c.jira.projects : ''}. Read the ticket with mcp__sources__jira_get_issue (description, subtasks and every comment) and look for related work with mcp__sources__jira_search.`);
  else lines.push('- Jira: not connected. Work from the text of the task; do not ask for Jira access.');
  if (s.confluence) lines.push(`- Confluence: ${confluenceBase(c)}${c.confluence.spaces ? ', spaces ' + c.confluence.spaces : ''}. Search requirements and specifications with mcp__sources__confluence_search and read pages with mcp__sources__confluence_get_page.`);
  const repos = repoList().filter((r) => r.ready);
  if (repos.length) lines.push(`- Code repositories (local copies, read only): ${repos.map((r) => `${r.name} at "${agentPath(r)}"${r.copy ? '' : ' (plain files without git: read them directly, qa-git.sh does not know this one)'}`).join('; ')}.${mode === 'qa' ? ' Read them with Read, Grep, Glob and git -C <path> log/show/diff.' : ' List them with mcp__sources__repo_list.'}`);
  if (s.api) lines.push(`- Test environment API: ${c.api.baseUrl}, ${s.endpoints} endpoints from the imported OpenAPI specifications.${mode === 'qamcp' ? ' Call them only through the qa MCP server.' : ' Endpoint contracts are listed by mcp__sources__api_endpoints.'}`);
  if (inside) {
    const on = require('./inside').usable(c);
    if (on.database) lines.push('- Database of the application, read only: data_read_tables lists the tables, data_query runs one SELECT. After the writes that matter (create, change, delete, money, status, rights) check the stored row, not only the answer of the API: the values, what a refused request must not have left behind, records that depend on a deleted one, and doubles after a repeated request. A difference between the answer and the stored row is a finding: cite both calls. How a table is built is no requirement: never report a name, a type or a missing constraint by itself. A password whose hidden value has "no known hash or token format" may be kept as plain text: check its length against the password you sent.');
    if (on.logs) lines.push('- Log of the application: a call that made the application log an error carries it under _log. Read it before you judge the call: a stack trace tells the cause of a 5xx, and an error behind a 2xx answer is a finding when something was lost by it. Quote its first line and cite the call. An error that another user or a scheduled job caused is not a result of your test: say so. More with logs_read.');
  }
  if (time) lines.push('- ' + time);
  else if (mode === 'qa' && require('./clock').usable(c)) lines.push('- Time of the application: the agents that execute the tests can move it. A rule that depends on a date is therefore checked for real: plan just before the limit, exactly on it (the last valid day) and just after it, each with its own expected result, and never mark it as impossible to test.');
  if (s.api && !s.jira && !s.confluence && !s.repos && !s.rulesFilled) {
    lines.push(`API-ONLY MODE: the API specification is the only source. Before anything else read the application model (${mode === 'qamcp' ? 'mcp__qa__general_read_app_model' : 'mcp__sources__api_app_model'}): it lists the resources, what each can do, which resource must exist before another and the order to create test data in. From it, work out what the application is for and which business flows it supports (for example: create a customer, then an order for that customer, then pay and cancel it). Name each flow by its endpoints in order and pass ids from one answer to the next call. Expected results come from the contract: status codes, required fields, types, enums and formats. Everything the contract does not settle is an open question in the report, not an assumption.`);
  }
  lines.push('Rules: a business rule, threshold or expected result comes from these sources, never from memory. When the sources disagree with each other or with the task, report the difference. When none of them covers a rule, list it as an open question instead of inventing it. Name the source of every expected result (ticket key, page title, file path or endpoint).');
  return lines.join('\n');
}

module.exports = { atlassianUrl,
  apiReady, appModel, brief, catalogue, confluenceList, confluencePage, confluencePublish, confluencePublishTarget, confluenceSearch, fetchSpecs, jiraIssue, jiraIssueText, jiraSearch, specDocs,
  adfText, jiraCheck, jiraComment, jiraCreateBug, jiraStatuses, jiraCount, jiraLink, jiraProjectKeys, jiraProjectMap, jiraRest, jiraSearchAll, jiraUsers, jiraVersions, liveMap, productName, productUsed, projectClause, jql,
  knowledgeDir, knowledgeFiles, mcpServers, read, repoList, agentPath, save, status, syncRepos, refreshRepos, refreshDue, gitAccountRepos, gitTokenFor, repoToken, test, removeSpec, uploadSpec, view,
  SPECS_DIR, FILE,
};
