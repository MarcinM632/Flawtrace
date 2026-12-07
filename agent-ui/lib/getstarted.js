'use strict';
// "Get started": the five-minute setup on one page. This module only reads what the rest of the app already keeps
// (AI provider, Quick test jobs, sources, onboarding) and says which step is done, so the page can be left and resumed
// at any time. The one thing it writes is a document the user drops on the page, into the knowledge folder, where the
// onboarding reads it like any other team document.
const fs = require('fs');
const path = require('path');

const DOC_EXT = /\.(md|markdown|txt|csv|json|ya?ml|feature)$/i;
const MAX_DOC = 1024 * 1024;
const MAX_DOCS = 20;
const DOCS_DIR = 'docs';

/** A file name that is safe in the knowledge folder and keeps the user's own name readable. */
function docName(name) {
  const raw = String(name || '').split(/[\\/]/).pop().trim();
  let ext = (raw.match(DOC_EXT) || [''])[0].toLowerCase();
  if (ext === '.markdown') ext = '.md';
  const base = raw.replace(DOC_EXT, '').normalize('NFKD').replace(/\p{M}/gu, '').replace(/ł/g, 'l').replace(/Ł/g, 'L').replace(/[^\w.-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 60).toLowerCase();
  return (base || 'notes') + (ext || '.md');
}

/** Writes the given documents to <knowledge>/docs/. Text only: binary files are refused with a clear message. */
function saveDocs(knowledgeDir, files) {
  if (!Array.isArray(files) || !files.length) throw Object.assign(new Error('Add at least one document.'), { status: 400 });
  if (files.length > MAX_DOCS) throw Object.assign(new Error(`At most ${MAX_DOCS} documents at a time.`), { status: 400 });
  const dir = path.join(knowledgeDir, DOCS_DIR);
  const out = [];
  for (const f of files) {
    const content = String((f && f.content) || '');
    const name = docName(f && f.name);
    if (f && f.name && /\.[a-z0-9]{2,5}$/i.test(f.name) && !DOC_EXT.test(f.name)) throw Object.assign(new Error(`"${String(f.name).slice(0, 80)}" is not a text document. Use Markdown, text, CSV, JSON, YAML or .feature (save a Word or PDF file as text first).`), { status: 400 });
    if (content.trim().length < 80) throw Object.assign(new Error(`"${name}" is empty or too short to teach anything: write at least two or three sentences.`), { status: 400 });
    if (Buffer.byteLength(content) > MAX_DOC) throw Object.assign(new Error(`"${name}" is larger than 1 MB. Split it or keep the important part.`), { status: 400 });
    if (/\u0000/.test(content)) throw Object.assign(new Error(`"${name}" looks like a binary file. Save it as text first.`), { status: 400 });
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, name), content);
    out.push({ path: DOCS_DIR + '/' + name, bytes: Buffer.byteLength(content) });
  }
  return out;
}

function listDocs(knowledgeDir) {
  const dir = path.join(knowledgeDir, DOCS_DIR);
  try { return fs.readdirSync(dir).filter((n) => DOC_EXT.test(n)).map((n) => ({ path: DOCS_DIR + '/' + n, bytes: fs.statSync(path.join(dir, n)).size })); } catch (_) { return []; }
}

function removeDoc(knowledgeDir, rel) {
  const name = String(rel || '').replace(/^docs\//, '');
  if (!/^[\w.-]+$/.test(name) || !DOC_EXT.test(name)) throw Object.assign(new Error('Not a document of this page.'), { status: 400 });
  try { fs.unlinkSync(path.join(knowledgeDir, DOCS_DIR, name)); } catch (_) { throw Object.assign(new Error('No such document.'), { status: 404 }); }
}

/**
 * Where the setup stands. deps: llm (view), quick (Quick test summaries, newest first), sources (status), onboarding
 * (view), docs (list). Pure, so it is tested without a server.
 */
function status({ llm, quick = [], sources = {}, onboarding = {}, docs = [] }) {
  const aiOk = !!(llm && llm.chosen && (llm.keySet || !(llm.providers || []).find((p) => p.id === llm.selected && p.needsKey)));
  const last = quick[0] || null;
  const doneQt = quick.find((q) => q.status === 'done') || null;
  const app = { url: (doneQt || last || {}).url || '', apiBaseUrl: sources.api ? (sources.apiBaseUrl || '') : '', quick: last ? { id: last.id, status: last.status, progress: last.progress, url: last.url, error: last.error || '', pages: last.stats ? last.stats.pages : 0, findings: last.findings || 0 } : null };
  const appOk = !!doneQt || !!sources.api;
  const appRunning = !!last && (last.status === 'running' || last.status === 'queued');
  const connected = { jira: !!sources.jira, confluence: !!sources.confluence, repos: Number(sources.repos) || 0, docs: docs.length };
  const anySource = connected.jira || connected.confluence || connected.repos > 0 || connected.docs > 0;
  const files = (onboarding.files || []).filter((f) => f.generated);
  const ob = { status: onboarding.status || 'idle', running: !!onboarding.running, finishedAt: onboarding.finishedAt || 0, error: onboarding.error || '', steps: onboarding.steps || [], files: files.map((f) => f.path) };
  // Knowledge that is older than the newest source the user added is still "built", the page offers a rebuild.
  const knowledgeOk = ob.status === 'done' && files.length > 0;
  const sourceOk = appOk || anySource;
  const steps = [
    { key: 'ai', done: aiOk },
    { key: 'app', done: appOk, running: appRunning },
    { key: 'sources', done: anySource, optional: true },
    { key: 'teach', done: knowledgeOk, running: ob.running },
  ];
  // Three things are required: the AI, something to learn from (the app or a source) and the knowledge itself.
  const required = [aiOk, sourceOk, knowledgeOk];
  const ready = aiOk && sourceOk && knowledgeOk;
  return {
    steps, app, connected, onboarding: ob, docs,
    ai: llm ? { provider: llm.selected, model: llm.model, chosen: !!llm.chosen, keyHint: llm.keySet ? llm.keyHint : '' } : null,
    done: required.filter(Boolean).length, total: required.length, ready,
    next: ready ? 'test' : !aiOk ? 'ai' : !sourceOk ? 'app' : 'teach',
  };
}

module.exports = { status, saveDocs, listDocs, removeDoc, docName, DOCS_DIR };
