// Notifications: the tester hears when a Full test needs them (a result to confirm, a paused phase) and when it is done,
// without keeping the page open. Three channels:
//  - the page: a feed the browser polls, shown as a browser notification (when allowed) and a toast;
//  - a team chat: an https "incoming webhook" address (Slack, Microsoft Teams, Discord, Google Chat, or any JSON endpoint),
//    formatted like the push checks' messages (push-checks.chatBody);
//  - e-mail: in Flawtrace Cloud sent by the gateway, and only to members of this workspace (the workspace holds no mail key);
//    self-hosted, through the team's own SMTP server (lib/smtp.js), whose password is sealed like the chat address.
// Settings in DATA_DIR/notify.json; the chat address is sealed (it is a secret: whoever has it can post to the channel).
const fs = require('fs');
const path = require('path');
const secrets = require('./secrets');

const KINDS = ['needs-you', 'done', 'failed'];
const KEEP = 100;
const MASK = '********';
const clip = (s, n) => { const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };

/**
 * @param {{ dataDir: string, publicUrl?: () => string, fetchImpl?: any, mailUrl?: string, mailToken?: string, now?: () => number, smtpSend?: (cfg: any, mail: any) => Promise<any> }} o
 */
function create({ dataDir, publicUrl = () => '', fetchImpl = fetch, mailUrl = process.env.QA_SLOT_URL || '', mailToken = process.env.QA_GATEWAY_TOKEN || '', now = Date.now, smtpSend = require('./smtp').send }) {
  const hosted = () => process.env.QA_HOSTED === '1';
  const file = path.join(dataDir, 'notify.json');
  const DEF = { chatUrl: '', emails: [], on: { 'needs-you': true, done: true, failed: true } };
  const read = () => { try { const f = JSON.parse(fs.readFileSync(file, 'utf8')); return { ...DEF, ...f, on: { ...DEF.on, ...(f.on || {}) } }; } catch (_) { return { ...DEF, on: { ...DEF.on } }; } };
  const feed = [];
  let seq = 0;
  let lastNote = '';

  /** The SMTP server, when this is not Flawtrace Cloud and one is set (its password opened). */
  const smtpOf = (s) => (!hosted() && !mailUrl && s.smtp && s.smtp.host ? { ...s.smtp, pass: s.smtp.pass ? secrets.open(s.smtp.pass) : '' } : null);
  const canMail = (s) => !!mailUrl || !!smtpOf(s);
  /** For the page: the chat address and the SMTP password masked, whether e-mail can be sent from here. */
  function view() {
    const s = read();
    const sm = s.smtp || null;
    return { chatUrl: s.chatUrl ? MASK : '', emails: s.emails, on: s.on, emailAvailable: canMail(s), lastNote,
      smtpOffered: !hosted() && !mailUrl,
      smtp: sm && !hosted() && !mailUrl ? { host: sm.host, port: sm.port, security: sm.security, user: sm.user, from: sm.from, pass: sm.pass ? MASK : '' } : null };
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
    if (patch.smtp !== undefined && !hosted() && !mailUrl) {
      const b = patch.smtp || {};
      if (!String(b.host || '').trim()) next.smtp = null;
      else {
        let c; try { c = require('./smtp').clean({ ...b, pass: '' }); } catch (e) { throw Object.assign(new Error(e.message), { status: 400 }); }
        const old = cur.smtp || {};
        // The kept password goes only to the server it was given for: a new host needs it typed again.
        const pass = b.pass === MASK ? (old.host === c.host ? old.pass || '' : '') : String(b.pass || '') ? secrets.seal(String(b.pass).slice(0, 500)) : '';
        next.smtp = { host: c.host, port: c.port, security: c.security, user: c.user, from: c.from, pass };
      }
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
    const sm = smtpOf(read());
    if (sm) {
      const r = await smtpSend(sm, { to: emails, subject: ev.title, text: [ev.text, ev.link].filter(Boolean).join('\n\n') });
      if (r && r.refused && r.refused.length) throw new Error(`sent, but the server refused ${r.refused.join(', ')}`);
      return;
    }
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
    if (canMail(s) && s.emails.length) await toMail(s.emails, e).catch((x) => errs.push('E-mail: ' + clip(x && x.message, 120)));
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
    if (s.emails.length && !canMail(s) && !s.chatUrl) throw Object.assign(new Error('Set the e-mail server first: the addresses need it.'), { status: 400 });
    if (!s.chatUrl && !(canMail(s) && s.emails.length)) throw Object.assign(new Error('Set a chat address or an e-mail first.'), { status: 400 });
    const e = { id: 0, at: now(), kind: 'done', title: 'Flawtrace: test notification', text: 'Notifications work. You will hear here when a Full test needs you and when it is done.', tab: 'fulltest', link: publicUrl() ? publicUrl() + '/#fulltest' : '' };
    const out = {};
    if (s.emails.length && !canMail(s)) out.email = 'not sent: set the e-mail server first';
    if (s.chatUrl) out.chat = await toChat(secrets.open(s.chatUrl), e).then(() => 'sent', (x) => clip(x && x.message, 160));
    if (canMail(s) && s.emails.length) out.email = await toMail(s.emails, e).then(() => 'sent', (x) => clip(x && x.message, 160));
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
      const all = (c.confirm && c.confirm.items) || [], n = all.filter((i) => !i.decision).length, sure = all.length - n;
      return emit({ kind: 'needs-you', title: `Full test of ${t}: results to confirm`, text: `${n} result${n === 1 ? '' : 's'} to decide on: defect or not.${sure ? ` ${sure} more ${sure === 1 ? 'is' : 'are'} settled already.` : ''} Autotests and the documentation are written after you confirm.`, tab: 'fulltest' });
    }
    if (c.status === 'paused' && c.pause && c.pause.retryAt) return null; // it tries again by itself first
    if (c.status === 'paused') return emit({ kind: 'needs-you', title: `Full test of ${t}: paused`, text: (c.pause && c.pause.reason) || 'It needs your decision to go on.', tab: 'fulltest' });
    if (c.status === 'done') {
      const d = ((c.confirm && c.confirm.items) || []).filter((i) => i.decision === 'defect').length;
      const holes = (c.gaps || []).length;
      if (holes) return emit({ kind: 'done', title: `Full test of ${t}: incomplete`, text: `${d ? `${d} confirmed defect${d === 1 ? '' : 's'}. ` : ''}Not tested: ${c.gaps.slice(0, 3).map((g) => `${g.what} (${g.why})`).join('; ')}${holes > 3 ? `; and ${holes - 3} more` : ''}.`, tab: 'fulltest' });
      return emit({ kind: 'done', title: `Full test of ${t}: done`, text: c.confirm && c.confirm.auto ? 'Nothing failed.' : `${d} confirmed defect${d === 1 ? '' : 's'}.`, tab: 'fulltest' });
    }
    if (c.status === 'failed') return emit({ kind: 'failed', title: `Full test of ${t}: failed`, text: (c.pause && c.pause.reason) || 'The case could not go on.', tab: 'fulltest' });
    return null;
  }

  return { view, save, saveChecked, emit, list, test, fromCase };
}

module.exports = { create, KINDS };
