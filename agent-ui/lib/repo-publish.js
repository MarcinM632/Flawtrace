// @ts-check
// Autotests into the team's git repository, the way a colleague would add them: a new branch with one commit that
// puts the files in the agreed folder, and a pull request (GitHub) or merge request (GitLab) for review.
// Only the REST APIs are used (no git binary, no clone), so it works the same locally and in Flawtrace Cloud.
// The write token is kept encrypted at rest (lib/secrets) and is never written into the repository or returned.
const fs = require('fs');
const path = require('path');
const secrets = require('./secrets');
const { DATA_DIR } = require('./config');

const FILE = path.join(DATA_DIR, 'ci', 'publish.json');
const MAX_FILES = 300;
const MAX_BYTES = 8 * 1024 * 1024;

const read = () => { try { return JSON.parse(fs.readFileSync(FILE, 'utf8')) || {}; } catch (_) { return {}; } };
const write = (c) => { fs.mkdirSync(path.dirname(FILE), { recursive: true }); const tmp = FILE + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(c, null, 1), { mode: 0o600 }); fs.renameSync(tmp, FILE); };
const err = (msg, code = 400) => Object.assign(new Error(msg), { code });

/** A folder or file path inside the repository: relative, forward slashes, no "..", no ".git". */
function safeRel(p, what = 'path') {
  const s = String(p || '').trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').replace(/\/{2,}/g, '/');
  if (s.split('/').some((x) => x === '..' || x === '.' || x === '.git') || /[\0:*?"<>|]/.test(s)) throw err(`The ${what} "${p}" is not a safe path inside the repository.`);
  return s;
}

/** "owner/name" from what people paste: https://github.com/o/n(.git), git@github.com:o/n.git, o/n; GitLab groups nest. */
function repoPath(input) {
  let s = String(input || '').trim().replace(/\.git$/, '').replace(/\/+$/, '');
  const ssh = /^git@[^:]+:(.+)$/.exec(s);
  if (ssh) s = ssh[1];
  else { try { const u = new URL(s); s = u.pathname.replace(/^\/+/, '').replace(/\/-\/.*$/, ''); } catch (_) { /* already a path */ } }
  if (!/^[A-Za-z0-9_.-]+(\/[A-Za-z0-9_.-]+)+$/.test(s)) throw err('Give the repository as owner/name or its web address.');
  return s;
}

function view() {
  const c = read();
  const tok = c.token ? secrets.open(c.token) : '';
  return { configured: !!(c.provider && c.repo && tok), provider: c.provider || 'github', repo: c.repo || '', apiUrl: c.apiUrl || '', baseBranch: c.baseBranch || '',
    folder: c.folder || 'tests/flawtrace', pipeline: c.pipeline !== false, tokenSet: !!tok, tokenHint: tok ? '…' + tok.slice(-4) : '', last: c.last || null };
}

/** The configured repository as a comparison key (owner/name, lower case, no .git), or '' when none is set. */
function configuredRepo() {
  return String(read().repo || '').toLowerCase().replace(/\.git$/, '');
}

/** The configured provider: 'github' or 'gitlab'. */
function configuredProvider() {
  return read().provider || 'github';
}

async function update(b) {
  const c = read();
  if (b.provider !== undefined) { if (!['github', 'gitlab'].includes(b.provider)) throw err('Provider is github or gitlab.'); c.provider = b.provider; }
  if (b.repo !== undefined) c.repo = b.repo ? repoPath(b.repo) : '';
  if (b.folder !== undefined) c.folder = safeRel(b.folder || 'tests/flawtrace', 'folder') || 'tests/flawtrace';
  if (b.baseBranch !== undefined) { const v = String(b.baseBranch || '').trim(); if (v && !/^[A-Za-z0-9._\/-]{1,120}$/.test(v)) throw err('That branch name is not valid.'); c.baseBranch = v; }
  if (b.apiUrl !== undefined) {
    const v = String(b.apiUrl || '').trim().replace(/\/+$/, '');
    if (v) {
      let u; try { u = new URL(v); } catch (_) { throw err('The GitLab address is not a valid URL.'); }
      if (u.protocol !== 'https:' || u.username || u.password) throw err('The GitLab address must be https and without a user name or password in it.');
      if (require('./hosted').HOSTED) await require('./net-guard').assertPublicUrl(v, { schemes: ['https:'] });
      c.apiUrl = /\/api\/v4$/.test(u.pathname) ? v : v + '/api/v4';
    } else c.apiUrl = '';
  }
  if (b.pipeline !== undefined) c.pipeline = !!b.pipeline;
  if (typeof b.token === 'string' && b.token.trim()) c.token = secrets.seal(b.token.trim().slice(0, 400));
  if (b.token === null) delete c.token;
  write(c);
  return view();
}

/* -------------------------------------------------- providers -------------------------------------------------- */
function client(c, fetchImpl) {
  const token = c.token ? secrets.open(c.token) : '';
  if (!token) throw err('Add a token with write access to the repository first (CI/CD > Tests in your repository).', 409);
  const gh = c.provider !== 'gitlab';
  const base = gh ? 'https://api.github.com' : (c.apiUrl || 'https://gitlab.com/api/v4');
  const headers = gh ? { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', 'user-agent': 'flawtrace' } : { 'private-token': token };
  return async function call(method, p, body, { ok404 = false } = {}) {
    const r = await fetchImpl(base + p, { method, headers: { ...headers, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined, redirect: 'error', signal: AbortSignal.timeout(30000) });
    if (ok404 && r.status === 404) return null;
    const text = await r.text();
    let j = null; try { j = JSON.parse(text); } catch (_) { /* not JSON */ }
    if (!r.ok) {
      let m = (j && (j.message || j.error || (Array.isArray(j.errors) && j.errors.map((e) => e.message || e).join('; ')))) || text.slice(0, 200) || r.statusText;
      if (typeof m !== 'string') m = JSON.stringify(m);
      m = m.split(token).join('***');
      if (r.status === 401) throw err(`The ${gh ? 'GitHub' : 'GitLab'} token was refused (401). Check that it is valid.`, 409);
      if (r.status === 403) throw err(`The token may not do this (403): ${m}. It needs ${gh ? '"Contents" and "Pull requests" write access' : 'the "api" scope and at least Developer role'}.`, 409);
      if (r.status === 404) throw err(`${gh ? 'GitHub' : 'GitLab'} did not find it (404): ${m}. Check the repository name and that the token can see it.`, 409);
      throw err(`${gh ? 'GitHub' : 'GitLab'} answered ${r.status}: ${m}`, 502);
    }
    return j;
  };
}

async function test({ fetchImpl = globalThis.fetch } = {}) {
  const c = read();
  if (!c.repo) throw err('Choose the repository first.');
  const call = client(c, fetchImpl);
  if (c.provider === 'gitlab') {
    const p = await call('GET', `/projects/${encodeURIComponent(c.repo)}`);
    const level = Math.max((p.permissions && p.permissions.project_access && p.permissions.project_access.access_level) || 0, (p.permissions && p.permissions.group_access && p.permissions.group_access.access_level) || 0);
    return { ok: true, name: p.path_with_namespace, defaultBranch: p.default_branch, canWrite: level ? level >= 30 : null, url: p.web_url };
  }
  const p = await call('GET', `/repos/${c.repo}`);
  return { ok: true, name: p.full_name, defaultBranch: p.default_branch, canWrite: p.permissions ? !!p.permissions.push : null, url: p.html_url };
}

/**
 * publish({ files:[{path, content}], title, body, branchHint }) → { url, number, branch, files }
 * Paths are relative to the configured folder. Always a NEW branch: nothing on an existing branch is changed.
 */
async function publish({ files, title, body = '', branchHint = 'tests', extraFiles = [], rootPaths = false, base: baseOverride = '' }, { fetchImpl = globalThis.fetch, now = new Date() } = {}) {
  const c = read();
  if (!c.repo) throw err('Choose the repository first (CI/CD > Tests in your repository).', 409);
  const call = client(c, fetchImpl);
  const folder = safeRel(c.folder || 'tests/flawtrace', 'folder');
  if (!Array.isArray(files) || !files.length) throw err('There are no test files to send.', 409);
  if (files.length > MAX_FILES) throw err(`At most ${MAX_FILES} files at once.`);
  let bytes = 0;
  // files go into the tests folder; extraFiles (and every file with rootPaths) are paths from the repository root.
  const list = [
    ...files.map((f) => { const rel = safeRel(f.path, 'file path'); bytes += Buffer.byteLength(String(f.content)); return { path: folder && !rootPaths ? `${folder}/${rel}` : rel, content: String(f.content) }; }),
    ...(extraFiles || []).map((f) => { const rel = safeRel(f.path, 'file path'); bytes += Buffer.byteLength(String(f.content)); return { path: rel, content: String(f.content) }; }),
  ];
  if (baseOverride && !/^[A-Za-z0-9._\/-]{1,200}$/.test(baseOverride)) throw err('That branch name is not valid.');
  if (bytes > MAX_BYTES) throw err('The files are too large to send at once.');
  const stamp = now.toISOString().slice(0, 16).replace(/[-:T]/g, '');
  const branch = `flawtrace/${String(branchHint).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'tests'}-${stamp}`;
  const msg = String(title || 'Add Flawtrace tests').slice(0, 200);
  let out;
  if (c.provider === 'gitlab') {
    const id = encodeURIComponent(c.repo);
    const base = baseOverride || c.baseBranch || (await call('GET', `/projects/${id}`)).default_branch;
    const actions = [];
    for (const f of list) {
      const exists = await call('GET', `/projects/${id}/repository/files/${encodeURIComponent(f.path)}?ref=${encodeURIComponent(base)}`, null, { ok404: true });
      actions.push({ action: exists ? 'update' : 'create', file_path: f.path, content: f.content });
    }
    await call('POST', `/projects/${id}/repository/commits`, { branch, start_branch: base, commit_message: msg, actions });
    const mr = await call('POST', `/projects/${id}/merge_requests`, { source_branch: branch, target_branch: base, title: msg, description: body, remove_source_branch: true });
    out = { url: mr.web_url, number: mr.iid, branch, base, files: list.map((f) => f.path) };
  } else {
    const base = baseOverride || c.baseBranch || (await call('GET', `/repos/${c.repo}`)).default_branch;
    const ref = await call('GET', `/repos/${c.repo}/git/ref/heads/${base.split('/').map(encodeURIComponent).join('/')}`);
    const parent = ref.object.sha;
    const commit = await call('GET', `/repos/${c.repo}/git/commits/${parent}`);
    const tree = await call('POST', `/repos/${c.repo}/git/trees`, { base_tree: commit.tree.sha, tree: list.map((f) => ({ path: f.path, mode: '100644', type: 'blob', content: f.content })) });
    const made = await call('POST', `/repos/${c.repo}/git/commits`, { message: msg, tree: tree.sha, parents: [parent] });
    await call('POST', `/repos/${c.repo}/git/refs`, { ref: `refs/heads/${branch}`, sha: made.sha });
    const pr = await call('POST', `/repos/${c.repo}/pulls`, { title: msg, head: branch, base, body });
    out = { url: pr.html_url, number: pr.number, branch, base, files: list.map((f) => f.path) };
  }
  c.last = { at: Date.now(), url: out.url, branch, count: list.length, title: msg };
  write(c);
  return out;
}

/* --------------------------------------------- what can be sent --------------------------------------------- */
const SKIP = new Set(['node_modules', 'target', '.git', 'test-results', 'playwright-report', '.idea', '__pycache__', '.pytest_cache', '.venv', 'venv', 'allure-results']);
const SECRET_FILE = /(^|\/)(\.env(\..*)?|.*\.pem|.*\.key|id_rsa.*|credentials\.json|\.netrc|storageState\.json|auth\.json)$/i;

/** Every file under a folder that belongs in a repository (no dependencies, reports, caches or secrets). */
function filesUnder(root, { prefix = '' } = {}) {
  const out = [];
  const walk = (dir) => {
    let ents = [];
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
    for (const e of ents) {
      if (SKIP.has(e.name)) continue;
      const p = path.join(dir, e.name);
      const rel = path.relative(root, p).split(path.sep).join('/');
      if (e.isDirectory()) walk(p);
      else if (e.isFile() && !SECRET_FILE.test(rel) && out.length < MAX_FILES) {
        const st = fs.statSync(p);
        if (st.size > 1024 * 1024) continue;
        const buf = fs.readFileSync(p);
        if (buf.includes(0)) continue; // binary
        out.push({ path: (prefix ? prefix + '/' : '') + rel, content: buf.toString('utf8') });
      }
    }
  };
  walk(root);
  return out;
}

/** The saved token, for other server-side uses on the same repository (commit statuses of push checks). Never sent to the browser. */
const rawToken = () => { const c = read(); return c.token ? secrets.open(c.token) : ''; };

/**
 * Pliki, bez których wysłane testy pytest nie ruszą w CI zespołu: pytest.ini (markery, opcje), conftest.py i __init__.py
 * na drodze do każdego testu, utils/ (helpery, które testy importują) i requirements.txt. Dokładane z `root` (repo
 * autotestów albo jego kopia robocza), tylko gdy są i nie ma ich już w `files`.
 */
function withPythonScaffold(root, files) {
  const tests = files.filter((f) => /^tests\/.+\.py$/.test(f.path));
  if (!tests.length) return files;
  const have = new Set(files.map((f) => f.path));
  const out = [...files];
  const add = (rel) => {
    if (have.has(rel)) return;
    const full = path.join(root, rel);
    if (!full.startsWith(root + path.sep) || !fs.existsSync(full) || !fs.statSync(full).isFile()) return;
    have.add(rel); out.push({ path: rel, content: fs.readFileSync(full, 'utf8') });
  };
  for (const n of ['pytest.ini', 'conftest.py', 'requirements.txt', 'pyproject.toml']) add(n);
  for (const t of tests) {
    const parts = t.path.split('/').slice(0, -1);
    for (let k = 1; k <= parts.length; k++) { const d = parts.slice(0, k).join('/'); add(d + '/conftest.py'); add(d + '/__init__.py'); }
  }
  for (const f of filesUnder(path.join(root, 'utils'), { prefix: 'utils' })) if (!have.has(f.path)) { have.add(f.path); out.push(f); }
  return out;
}

module.exports = { withPythonScaffold, view, configuredRepo, configuredProvider, update, test, publish, filesUnder, repoPath, safeRel, rawToken, FILE };
