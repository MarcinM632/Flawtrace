// Notifications: the tester hears when a Full test needs them (a result to confirm, a paused phase) and when it is done,
// without keeping the page open. Three channels:
//  - the page: a feed the browser polls, shown as a browser notification (when allowed) and a toast;
//  - a team chat: an https "incoming webhook" address (Slack, Microsoft Teams, Discord, Google Chat, or any JSON endpoint),
//    formatted like the push checks' messages (push-checks.chatBody);
//  - e-mail, in Flawtrace Cloud: sent by the gateway, and only to members of this workspace (the workspace holds no mail key).
// Settings in DATA_DIR/notify.json; the chat address is sealed (it is a secret: whoever has it can post to the channel).
const fs = require('fs');
const path = require('path');
const secrets = require('./secrets');

const KINDS = ['needs-you', 'done', 'failed'];
const KEEP = 100;
const MASK = '********';
const clip = (s, n) => { const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };

/**
 * @param {{ dataDir: string, publicUrl?: () => string, fetchImpl?: any, mailUrl?: string, mailToken?: string, now?: () => number }} o
 */
function create({ dataDir, publicUrl = () => '', fetchImpl = fetch, mailUrl = process.env.QA_SLOT_URL || '', mailToken = process.env.QA_GATEWAY_TOKEN || '', now = Date.now }) {
  const file = path.join(dataDir, 'notify.json');
  const DEF = { chatUrl: '', emails: [], on: { 'needs-you': true, done: true, failed: true } };
  const read = () => { try { const f = JSON.parse(fs.readFileSync(file, 'utf8')); return { ...DEF, ...f, on: { ...DEF.on, ...(f.on || {}) } }; } catch (_) { return { ...DEF, on: { ...DEF.on } }; } };
  const feed = [];
  let seq = 0;
  let lastNote = '';

  /** For the page: the chat address masked, whether e-mail can be sent from here. */
  function view() {
    const s = read();
    return { chatUrl: s.chatUrl ? MASK : '', emails: s.emails, on: s.on, emailAvailable: !!mailUrl, lastNote };
  }
  /** save() after the address check that needs the network (hosted: a public https address only). */
  async function saveChecked(patch = {}) {
    if (process.env.QA_HOSTED === '1' && patch.chatUrl && patch.chatUrl !== MASK) {
      try { await require('./net-guard').assertPublicUrl(String(patch.chatUrl).trim(), { schemes: ['https:'] }); } catch (e) { throw Object.assign(new Error('The chat address: ' + e.message), { status: 400 }); }
    }
    return save(patch);
  }
  function save(patch = {}) {
    const cur = read();
    const next = { ...cur, on: { ...cur.on } };
    if (patch.chatUrl !== undefined && patch.chatUrl !== MASK) {
      const u = String(patch.chatUrl || '').trim();
      if (u && !/^https:\/\/[^\s@/]+\/\S*$/i.test(u)) throw Object.assign(new Error('The chat address must be an https:// incoming webhook address.'), { status: 400 });
      next.chatUrl = u ? secrets.seal(u) : '';
    }
    if (Array.isArray(patch.emails)) {
      const list = patch.emails.map((e) => String(e || '').trim().toLowerCase()).filter(Boolean);
      for (const e of list) if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) throw Object.assign(new Error(`Not an e-mail address: ${e}`), { status: 400 });
      next.emails = [...new Set(list)].slice(0, 10);
    }
    if (patch.on && typeof patch.on === 'object') for (const k of KINDS) if (patch.on[k] !== undefined) next.on[k] = !!patch.on[k];
    fs.mkdirSync(dataDir, { recursive: true });
    require('./safe-write').safeWrite(file, JSON.stringify(next, null, 1), { mode: 0o600 });
    return view();
  }

  async function toChat(url, ev) {
    // Hosted: a customer's address never reaches the server's own network (checked again at each send: DNS can change).
    if (process.env.QA_HOSTED === '1') await require('./net-guard').assertPublicUrl(url, { schemes: ['https:'] });
    const { chatBody } = require('./push-checks');
    const lines = [ev.text, ev.link].filter(Boolean);
    const body = chatBody(url, { text: [ev.title, ...lines].join('\n'), title: ev.title, lines, verdict: ev.kind === 'done' ? 'pass' : ev.kind === 'failed' ? 'fail' : 'warn', link: ev.link, summary: ev.text });
    const r = await fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw new Error(`the chat refused it (HTTP ${r.status})`);
  }
  async function toMail(emails, ev) {
    const r = await fetchImpl(mailUrl + '/slot', { method: 'POST', headers: { 'content-type': 'application/json', 'x-flawtrace-gateway': mailToken },
      body: JSON.stringify({ op: 'mail', to: emails, subject: ev.title, lines: [ev.text], link: ev.link }), signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw new Error(`the mail was not sent (HTTP ${r.status})`);
  }

  /**
   * A thing the tester should hear about. ev: { kind: needs-you|done|failed, title, text, tab?, key? }.
   * Always in the page feed; to the chat and by e-mail when that kind is switched on. Never throws.
   */
  async function emit(ev) {
    if (!KINDS.includes(ev.kind)) return null;
    const base = publicUrl();
    const e = { id: ++seq, at: now(), kind: ev.kind, title: clip(ev.title, 140), text: clip(ev.text, 400), tab: ev.tab || '', link: base && ev.tab ? `${base}/#${ev.tab}` : '' };
    feed.push(e); if (feed.length > KEEP) feed.shift();
    const s = read();
    if (!s.on[e.kind]) return e;
    const errs = [];
    const chat = s.chatUrl ? secrets.open(s.chatUrl) : '';
    if (chat) await toChat(chat, e).catch((x) => errs.push('Chat: ' + clip(x && x.message, 120)));
    if (mailUrl && s.emails.length) await toMail(s.emails, e).catch((x) => errs.push('E-mail: ' + clip(x && x.message, 120)));
    lastNote = errs.join(' ');
    return e;
  }
  /** The page's feed: events after `since` (an id); the latest id when since is not given, so a new page starts quiet. */
  function list(since) {
    if (since == null || since === '') return { last: seq, events: [] };
    const n = Number(since) || 0;
    return { last: seq, events: feed.filter((e) => e.id > n) };
  }
  /** A test message on every channel that is set, so the addresses can be checked. */
  async function test() {
    const s = read();
    if (!s.chatUrl && !(mailUrl && s.emails.length)) throw Object.assign(new Error('Set a chat address or an e-mail first.'), { status: 400 });
    const e = { id: 0, at: now(), kind: 'done', title: 'Flawtrace: test notification', text: 'Notifications work. You will hear here when a Full test needs you and when it is done.', tab: 'fulltest', link: publicUrl() ? publicUrl() + '/#fulltest' : '' };
    const out = {};
    if (s.chatUrl) out.chat = await toChat(secrets.open(s.chatUrl), e).then(() => 'sent', (x) => clip(x && x.message, 160));
    if (mailUrl && s.emails.length) out.email = await toMail(s.emails, e).then(() => 'sent', (x) => clip(x && x.message, 160));
    return out;
  }

  /**
   * What a Full test case moving from one status to another tells the tester. prev: the status before. Returns the
   * event (or null), for pipeline's onStatus.
   */
  function fromCase(c, prev) {
    if (!c || c.sample || c.status === prev) return null;
    const t = clip(c.ticket, 80);
    if (c.status === 'waiting') {
      const n = ((c.confirm && c.confirm.items) || []).length;
      return emit({ kind: 'needs-you', title: `Full test of ${t}: results to confirm`, text: `${n} result${n === 1 ? '' : 's'} to decide on: defect or not. Autotests and the documentation are written after you confirm.`, tab: 'fulltest' });
    }
    if (c.status === 'paused') return emit({ kind: 'needs-you', title: `Full test of ${t}: paused`, text: (c.pause && c.pause.reason) || 'It needs your decision to go on.', tab: 'fulltest' });
    if (c.status === 'done') {
      const d = ((c.confirm && c.confirm.items) || []).filter((i) => i.decision === 'defect').length;
      return emit({ kind: 'done', title: `Full test of ${t}: done`, text: c.confirm && c.confirm.auto ? 'Nothing failed.' : `${d} confirmed defect${d === 1 ? '' : 's'}.`, tab: 'fulltest' });
    }
    if (c.status === 'failed') return emit({ kind: 'failed', title: `Full test of ${t}: failed`, text: (c.pause && c.pause.reason) || 'The case could not go on.', tab: 'fulltest' });
    return null;
  }

  return { view, save, saveChecked, emit, list, test, fromCase };
}

module.exports = { create, KINDS };
