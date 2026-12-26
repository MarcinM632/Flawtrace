// The result of a Full test as a comment where the team already looks: on the Jira issue of the tested ticket and on
// the pull request (GitHub) or merge request (GitLab) of the change. Built from the data, with no model call. Nothing
// is posted until the tester clicks; posting to a pull request again edits the comment posted before, not a new one.
const fs = require('fs');
const path = require('path');
const L = require('./report-lang');

const clip = (s, n) => { const t = String(s || ''); return t.length > n ? t.slice(0, n - 1).trimEnd() + '…' : t; };
const err = (message, status = 400) => Object.assign(new Error(message), { status });
const PHASES = [['static', 'Static review'], ['whitebox', 'Whitebox'], ['analysis', 'Test analysis'], ['design', 'Test design'], ['api', 'API track'], ['ui', 'UI track']];
const JIRA_KEY = /^\s*([A-Z][A-Z0-9_]+-\d+)\b/;

/**
 * A pull / merge request address: github.com/o/r/pull/12 (and GitHub Enterprise), host/group/project/-/merge_requests/7.
 * Returns { provider, host, web, api, repo, number } or null.
 */
function parsePr(input) {
  let u; try { u = new URL(String(input || '').trim()); } catch (_) { return null; }
  if (u.protocol !== 'https:' || u.username || u.password) return null;
  const p = u.pathname.replace(/\/+$/, '');
  let m = p.match(/^\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)(?:\/.*)?$/);
  if (m) {
    const gh = u.hostname === 'github.com';
    return { provider: 'github', host: u.hostname, web: u.origin, api: gh ? 'https://api.github.com' : u.origin + '/api/v3', repo: `${m[1]}/${m[2]}`, number: Number(m[3]) };
  }
  m = p.match(/^\/(.+?)\/-\/merge_requests\/(\d+)(?:\/.*)?$/);
  if (m) return { provider: 'gitlab', host: u.hostname, web: u.origin, api: u.origin + '/api/v4', repo: m[1], number: Number(m[2]) };
  return null;
}

/** The verdict in a few words, from the case and its confirmed defects. */
function verdictOf(v, defects) {
  const holes = (v.gaps || []).length;
  if (v.status === 'done' && holes && !defects.length) return `Incomplete: nothing failed in what was tested, but ${holes} part${holes === 1 ? ' was' : 's were'} not tested`;
  if (v.status === 'done' && v.outcome === 'reviewed') return 'Reviewed: no test was executed';
  if (v.status === 'done' && v.confirm && v.confirm.auto) return 'Passed: nothing failed';
  if (v.status === 'done') return defects.length ? `${defects.length} confirmed defect${defects.length === 1 ? '' : 's'}` : 'Passed: the results were checked, no defect confirmed';
  if (v.status === 'waiting') return 'Results found, waiting for the tester to confirm them';
  if (v.status === 'paused') return 'Stopped halfway: ' + clip((v.pause && v.pause.reason) || 'it needs a decision', 160);
  if (v.status === 'running') return 'Still running';
  return v.status === 'cancelled' ? 'Stopped before the end' : 'Did not finish';
}

/**
 * The comment. flavor 'md' (GitHub, GitLab) or 'jira' (Jira wiki markup of API v2). Plain lists and one bold head:
 * both read well even where the markup is not rendered.
 */
function summary(v, { defects = [], link = '', flavor = 'md' } = {}) {
  const b = (t) => (flavor === 'jira' ? `*${t}*` : `**${t}**`);
  const out = [`${b('Flawtrace Full test')}: ${verdictOf(v, defects)}`, ''];
  for (const [k, name] of PHASES) {
    const s = v.stages[k];
    if (!s || s.status === 'skipped' || s.status === 'pending') continue;
    out.push(`- ${name}: ${s.status}${s.note ? ', ' + clip(L.english(String(s.note)), 160) : ''}${s.reused ? ' (kept from an earlier test)' : ''}`);
  }
  if (defects.length) {
    out.push('', b('Confirmed defects'));
    for (const d of defects.slice(0, 15)) {
      const where = d.jira ? ` (${d.jira.key})` : '';
      const state = d.state === 'fixed' ? ', no longer reproduces' : d.state === 'reproduces' ? ', still reproduces' : '';
      out.push(`- [${String(d.layer).toUpperCase()}] ${clip(d.title, 200)}${where}${state}`);
    }
    if (defects.length > 15) out.push(`- and ${defects.length - 15} more`);
  }
  const rejected = ((v.confirm && v.confirm.items) || []).filter((i) => i.decision === 'not-defect').length;
  if (rejected) out.push('', `${rejected} result${rejected === 1 ? ' was' : 's were'} judged by the tester as not a defect.`);
  if ((v.gaps || []).length) out.push('', b('Not tested'), ...v.gaps.slice(0, 10).map((g) => `- ${g.what}: ${clip(g.why, 200)}`), ...(v.gaps.length > 10 ? [`- and ${v.gaps.length - 10} more`] : []));
  if (v.options && v.options.rerunOf) out.push('', 'This was a run again from ' + v.options.rerunOf.from + '; the earlier phases were kept.');
  if (link) out.push('', `Details: ${link}`);
  return out.join('\n');
}

function create({ dataDir, fullTests, defects, sources, publicUrl = () => '', fetchImpl = fetch, now = Date.now }) {
  const file = path.join(dataDir, 'case-shares.json');
  /** @type {Record<string, any>} caseId -> { jira: { key, url, at }, pr: { url, commentId, commentUrl, at } } */
  let store = {};
  try { store = JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch (_) { /* none yet */ }
  const save = () => { try { require('./safe-write').safeWrite(file, JSON.stringify(store)); } catch (_) { /* stays in memory */ } };

  const caseOf = (id) => fullTests.view(fullTests.get(id));
  const defectsOf = (id) => defects.list({ caseId: id });
  const linkOf = (id) => { const u = String(publicUrl() || '').replace(/\/+$/, ''); return /^https?:\/\//.test(u) ? `${u}/#fulltest` : ''; };
  const jiraKeyOf = (v) => { const m = String(v.ticket || '').match(JIRA_KEY); return m ? m[1] : ''; };

  /** What can be posted, where, and what was posted before. */
  function view(id) {
    const v = caseOf(id);
    const key = jiraKeyOf(v);
    const jiraOn = !!sources.jiraRest();
    return {
      jira: { key, ready: !!key && jiraOn, reason: !key ? 'The ticket has no Jira key (like PRJ-123) at its start.' : jiraOn ? '' : 'Connect Jira with a token under Sources.' },
      prUrl: (store[id] && store[id].pr && store[id].pr.url) || (v.options && v.options.prUrl) || '',
      posted: store[id] || {},
      preview: summary(v, { defects: defectsOf(id), link: linkOf(id) }),
    };
  }

  async function toJira(id) {
    const v = caseOf(id);
    const key = jiraKeyOf(v);
    if (!key) throw err('The ticket has no Jira key (like PRJ-123) at its start, so there is no issue to comment on.', 409);
    if (!sources.jiraRest()) throw err('Jira is not connected. Add it under Sources.', 409);
    await sources.jiraComment(key, summary(v, { defects: defectsOf(id), link: linkOf(id), flavor: 'jira' }));
    const base = String((sources.read().jira || {}).url || '').replace(/\/+$/, '');
    store[id] = { ...(store[id] || {}), jira: { key, url: base ? `${base}/browse/${key}` : '', at: now() } }; save();
    return store[id].jira;
  }

  async function toPr(id, prUrl) {
    const v = caseOf(id);
    const pr = parsePr(prUrl);
    if (!pr) throw err('Give the address of a pull request (https://github.com/owner/repo/pull/12) or a merge request (https://gitlab.com/group/project/-/merge_requests/7).');
    if (process.env.QA_HOSTED === '1') await require('./net-guard').assertPublicUrl(pr.api, { schemes: ['https:'] });
    const token = sources.gitTokenFor(pr.web + '/' + pr.repo);
    if (!token) throw err(`No token for ${pr.host}. Connect the Git account under Sources (panel 4), or add the repository there with a token.`, 409);
    const body = summary(v, { defects: defectsOf(id), link: linkOf(id) });
    const gh = pr.provider === 'github';
    const headers = gh ? { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'user-agent': 'flawtrace', 'content-type': 'application/json' }
      : { 'private-token': token, 'content-type': 'application/json' };
    const list = gh ? `${pr.api}/repos/${pr.repo}/issues/${pr.number}/comments` : `${pr.api}/projects/${encodeURIComponent(pr.repo)}/merge_requests/${pr.number}/notes`;
    const prev = store[id] && store[id].pr;
    const same = prev && prev.commentId && parsePr(prev.url) && parsePr(prev.url).web + parsePr(prev.url).repo + parsePr(prev.url).number === pr.web + pr.repo + pr.number;
    const ask = (url, method) => fetchImpl(url, { method, headers, body: JSON.stringify({ body }), redirect: 'error', signal: AbortSignal.timeout(20000) });
    let r = same ? await ask(gh ? `${pr.api}/repos/${pr.repo}/issues/comments/${prev.commentId}` : `${list}/${prev.commentId}`, gh ? 'PATCH' : 'PUT') : null;
    let edited = !!r && r.ok;
    if (!r || r.status === 404) { r = await ask(list, 'POST'); edited = false; } // the earlier comment was deleted: post a new one
    if (r.status === 401) throw err('The token is not accepted.', 409);
    if (r.status === 403 || r.status === 404) throw err(gh ? 'The token cannot comment on this pull request. A fine-grained token needs write access to Pull requests (or Issues).' : 'The token cannot comment on this merge request. It needs the api scope.', 409);
    if (!r.ok) throw err(`${gh ? 'GitHub' : 'GitLab'} answered HTTP ${r.status}.`, 502);
    const j = await r.json().catch(() => ({}));
    const commentUrl = j.html_url || (j.id && !gh ? `${prUrl.replace(/[#?].*$/, '')}#note_${j.id}` : prUrl);
    store[id] = { ...(store[id] || {}), pr: { url: String(prUrl).trim(), commentId: j.id || (edited ? prev.commentId : null), commentUrl, at: now(), edited } }; save();
    return store[id].pr;
  }

  /** Posts to the places asked for: { jira: true, pr: 'https://…' }. Each place answers on its own. */
  async function share(id, b = {}) {
    const v = caseOf(id);
    if (v.sample) throw err('This is sample data: there is no result of your product to post.', 409);
    if (v.status === 'running') throw err('The test is still running. Post its result when it ends.', 409);
    if (!b.jira && !b.pr) throw err('Choose where to post: the Jira issue, a pull request, or both.');
    const out = {};
    if (b.jira) { try { out.jira = { ok: true, ...(await toJira(id)) }; } catch (e) { out.jira = { ok: false, error: e.message }; } }
    if (b.pr) { try { out.pr = { ok: true, ...(await toPr(id, b.pr)) }; } catch (e) { out.pr = { ok: false, error: e.message }; } }
    return out;
  }

  return { view, share };
}

module.exports = { create, parsePr, summary, verdictOf };
