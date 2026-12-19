#!/usr/bin/env node
// Flawtrace Cloud gateway. One small HTTP server that
//   - serves the public site (landing, pricing, legal) on SITE_HOST,
//   - serves sign-up, sign-in, account and billing pages on APP_HOST under /_gw/,
//   - and, for a signed-in customer with a valid trial or subscription, forwards every other request on APP_HOST to that
//     customer's own Flawtrace process (cloud/tenants.js), after adding the gateway secret that process insists on.
// No dependencies: node:sqlite for the database, fetch for Stripe and e-mail.
const http = require('http');
const fs = require('fs');
const path = require('path');
const cfg = require('./config');
const db = require('./db');
const auth = require('./auth');
const mailer = require('./mailer');
const billing = require('./billing');
const slots = require('./slots');
const oob = require('./oob');
const plans = require('./plans');
const tenants = require('./tenants');
// The shared demo shop on DEMO_HOST: every workspace can test it before connecting its own product.
const demoShop = cfg.DEMO_HOST ? require('./demo-shop').create({ dataDir: cfg.DATA, resetHours: cfg.DEMO_RESET_HOURS, memoryMb: cfg.DEMO_MEMORY_MB, uid: cfg.TENANT_ISOLATION === 'uid' ? cfg.DEMO_UID : null, log: (m) => console.log(m) }) : null;
const tar = require('./tar');
const sso = require('./sso');
// The SSO client secrets are sealed with a key only the gateway can derive (not a workspace process).
sso.setKeySource((orgId) => tenants.keyFor('sso:' + orgId));

const SITE_DIR = path.join(__dirname, 'site');
const COOKIE = cfg.SECURE ? '__Host-ft_session' : 'ft_session';
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml', '.json': 'application/json', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json' };
const CSP = "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";

// ---------- small helpers ----------
// TRUST_PROXY=N: N proxies of ours stand in front (Caddy: 1). Each appends the address it saw to X-Forwarded-For, so the
// client's address is the N-th entry from the RIGHT. Entries further left were sent by the client and are not trusted
// (taking the first one let anyone pick their own address and step around every per-address limit).
function clientIp(req) {
  const hops = Number(process.env.TRUST_PROXY) || 0;
  if (hops > 0) {
    const list = String(req.headers['x-forwarded-for'] || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (list.length >= hops) return list[list.length - hops];
  }
  return req.socket.remoteAddress || '';
}
const hostOf = (req) => String(req.headers.host || '').toLowerCase();
const wantsHtml = (req) => req.method === 'GET' && String(req.headers.accept || '').includes('text/html');

function baseHeaders(extra = {}) {
  return { 'x-content-type-options': 'nosniff', 'referrer-policy': 'strict-origin-when-cross-origin', 'x-frame-options': 'DENY', 'permissions-policy': 'camera=(), microphone=(), geolocation=()', ...(cfg.SECURE ? { 'strict-transport-security': 'max-age=31536000; includeSubDomains' } : {}), ...extra };
}
function send(res, status, body, type = 'text/plain; charset=utf-8', extra = {}) {
  res.writeHead(status, baseHeaders({ 'content-type': type, 'cache-control': 'no-store', ...extra }));
  res.end(body);
}
const json = (res, status, obj, extra) => send(res, status, JSON.stringify(obj), 'application/json; charset=utf-8', extra);
const redirect = (res, to, extra = {}) => { res.writeHead(302, baseHeaders({ location: to, 'cache-control': 'no-store', ...extra })); res.end(); };

function readBody(req, limit = 100 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []; let n = 0;
    req.on('data', (c) => { n += c.length; if (n > limit) { reject(Object.assign(new Error('The request is too large.'), { code: 413 })); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
async function readJson(req) {
  if (!/^application\/json/i.test(String(req.headers['content-type'] || ''))) throw Object.assign(new Error('Send JSON.'), { code: 415 });
  const raw = await readBody(req);
  try { return JSON.parse(raw.toString('utf8') || '{}'); } catch (_) { throw Object.assign(new Error('Invalid JSON.'), { code: 400 }); }
}

// A malformed value ("x=%", e.g. tossed in from a sibling domain) is skipped: decodeURIComponent would throw and turn
// every request of that browser into a 500.
const decodeCookie = (v) => { try { return decodeURIComponent(v); } catch (_) { return null; } };
function cookies(req) { return Object.fromEntries(String(req.headers.cookie || '').split(';').map((c) => { const i = c.indexOf('='); if (i < 0) return []; const v = decodeCookie(c.slice(i + 1).trim()); return v === null ? [] : [c.slice(0, i).trim(), v]; }).filter((p) => p.length)); }
const sessionCookie = (token, maxAgeSec) => `${COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${cfg.SECURE ? '; Secure' : ''}`;
const sessionOf = (req) => auth.sessionFor(cookies(req)[COOKIE]);

/** A state-changing request must come from our own pages. Browsers tell us with Origin / Sec-Fetch-Site. */
function sameOrigin(req) {
  const o = req.headers.origin;
  if (o) return o === cfg.appUrl;
  const s = req.headers['sec-fetch-site'];
  return !s || s === 'same-origin' || s === 'none';
}

// ---------- static files ----------
const cache = new Map();
function fileFor(rel) {
  const abs = path.resolve(SITE_DIR, rel);
  if (!abs.startsWith(SITE_DIR + path.sep)) return null;
  try { const st = fs.statSync(abs); return st.isFile() ? abs : null; } catch (_) { return null; }
}
const placeholders = () => ({
  GOVERNING_LAW: cfg.GOVERNING_LAW, BACKUP_DAYS: String(cfg.BACKUP_DAYS), COMPANY_NAME: cfg.COMPANY_NAME, COMPANY_ADDRESS: cfg.COMPANY_ADDRESS, COMPANY_ID: cfg.COMPANY_ID, CONTACT_EMAIL: cfg.CONTACT_EMAIL, HOSTING_REGION: cfg.HOSTING_REGION, HOSTING_PROVIDER: cfg.HOSTING_PROVIDER,
  SITE_URL: cfg.siteUrl, APP_URL: cfg.appUrl, TRIAL_DAYS: String(cfg.TRIAL_DAYS), PRICE_LABEL: plans.label(), ...pricePlaceholders(), TRIAL_NOTE: cfg.TRIAL_REQUIRES_CARD ? 'a card is needed to start; the first charge comes after the trial' : 'no card needed', YEAR: String(new Date().getFullYear()), TERMS_VERSION: auth.TERMS_VERSION,
});
// Cennik na stronie: {{P_MONTHLY_PRICE}}, {{P_ANNUAL_PER_MONTH}}, {{P_SEMIANNUAL_SAVE}}…, {{ENT_FROM}}, {{ENT_SEATS}}, {{SEATS}}.
function pricePlaceholders() {
  const out = { CURRENCY: cfg.PRICE_CURRENCY, ENT_FROM: plans.enterprise().fromText, ENT_SEATS: String(plans.enterprise().seats), SEATS: String(cfg.MAX_SEATS) };
  for (const p of plans.PERIODS) { const c = plans.find(p.id); const k = 'P_' + p.id.toUpperCase();
    out[k + '_PRICE'] = c ? c.priceText : ''; out[k + '_PER_MONTH'] = c ? c.perMonthText : ''; out[k + '_SAVE'] = c ? String(c.save) : '0'; }
  return out;
}
// The workspace could not start. A reason meant for the customer (busy, storage full: errors marked `tell`) is told as it is; anything else
// goes to the gateway log and the customer gets a plain page with a way forward, never a raw process error.
function notStarted(req, res, orgId, e) {
  const known = !!(e && e.tell); // reasons tenants.js marks as meant for the customer (busy, storage full, …)
  if (!known) console.error(`workspace ${orgId} did not start: ${e && e.message}`);
  const text = known ? String(e.message) : 'Your workspace did not start. This is on our side, not yours, and your data is safe. Try again in a minute.';
  const status = Number.isInteger(e && e.code) && e.code >= 400 && e.code < 600 ? e.code : 503;
  if (!wantsHtml(req)) return json(res, status, { error: text });
  const esc = (v) => String(v).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
  const contact = /example\.com$/.test(cfg.CONTACT_EMAIL) ? '' : `<p class="sub">If it keeps happening, write to <a href="mailto:${esc(cfg.CONTACT_EMAIL)}">${esc(cfg.CONTACT_EMAIL)}</a>.</p>`;
  return send(res, status, `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Workspace not available · Flawtrace</title><meta name="robots" content="noindex"><link rel="icon" href="/_gw/static/logo.svg" type="image/svg+xml"><link rel="stylesheet" href="/_gw/static/gw.css"></head>
<body><main class="shell"><a class="brand" href="${esc(cfg.siteUrl)}"><img src="/_gw/static/logo.svg" alt="" width="30" height="30">Flawtrace</a>
<div class="panel"><h1>Workspace not available</h1><p class="sub">${esc(text)}</p>${contact}
<div class="row"><a class="btn" href="/">Try again</a><a class="btn ghost" href="/_gw/account">Account</a></div></div></main></body></html>`, 'text/html; charset=utf-8');
}
const partial = (n) => { try { return fs.readFileSync(path.join(SITE_DIR, 'partials', n + '.html'), 'utf8'); } catch (_) { return ''; } };
// Strony i pliki są czytane i składane (nagłówek, stopka, ceny) raz; potem z pamięci, z ETag, więc powtórna wizyta
// to 304 bez treści. Zmiana pliku na dysku (data modyfikacji) unieważnia wpis.
const fileCache = new Map(); // abs|template -> { mtime, body, etag }
function serveFile(res, abs, { template = false, immutable = false, req = null } = {}) {
  const ext = path.extname(abs).toLowerCase();
  const k = abs + (template ? '|t' : '');
  const mt = (f) => { try { return fs.statSync(f).mtimeMs; } catch (_) { return 0; } };
  // Strona składana: ważna, dopóki nie zmieni się plik, nagłówek/stopka ani rok (stopka ma rok).
  const mtime = template ? [mt(abs), mt(path.join(SITE_DIR, 'partials', 'header.html')), mt(path.join(SITE_DIR, 'partials', 'footer.html')), new Date().getFullYear(), require('./site-benchmark').stamp()].join('/') : mt(abs);
  let c = fileCache.get(k);
  if (!c || c.mtime !== mtime) {
    let body = fs.readFileSync(abs);
    if (template && ext === '.html') { let t = body.toString('utf8'); t = t.split('{{HEADER}}').join(partial('header')).split('{{FOOTER}}').join(partial('footer')).split('{{BENCHMARK}}').join(require('./site-benchmark').section()); for (const [k2, v] of Object.entries(placeholders())) t = t.split(`{{${k2}}}`).join(v.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]))); body = Buffer.from(t); }
    c = { mtime, body, etag: '"' + require('crypto').createHash('sha1').update(body).digest('base64url').slice(0, 20) + '"' };
    fileCache.set(k, c);
  }
  const headers = baseHeaders({ 'content-type': TYPES[ext] || 'application/octet-stream', 'content-security-policy': CSP, 'cache-control': ext === '.html' ? 'no-cache' : (immutable ? 'public, max-age=3600' : 'no-cache'), etag: c.etag });
  if (req && req.headers['if-none-match'] === c.etag) { res.writeHead(304, headers); return res.end(); }
  res.writeHead(200, headers);
  res.end(req && req.method === 'HEAD' ? undefined : c.body);
}

// ---------- the public site ----------
const SITE_PAGES = { '/': 'index.html', '/privacy': 'legal/privacy.html', '/terms': 'legal/terms.html', '/dpa': 'legal/dpa.html', '/security': 'legal/security.html', '/subprocessors': 'legal/subprocessors.html', '/cookies': 'legal/cookies.html' };
function serveSite(req, res, p) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed');
  if (p === '/.well-known/security.txt') return send(res, 200, `Contact: mailto:${cfg.CONTACT_EMAIL}
Expires: ${new Date(Date.now() + 365 * 86400000).toISOString()}
Preferred-Languages: en, pl
Canonical: ${cfg.siteUrl}/.well-known/security.txt
Policy: ${cfg.siteUrl}/security
`);
  if (p === '/robots.txt') return send(res, 200, `User-agent: *\nAllow: /\nSitemap: ${cfg.siteUrl}/sitemap.xml\n`);
  if (p === '/sitemap.xml') return send(res, 200, `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${Object.keys(SITE_PAGES).map((u) => `<url><loc>${cfg.siteUrl}${u === '/' ? '' : u}</loc></url>`).join('')}</urlset>`, 'application/xml');
  const page = SITE_PAGES[p.replace(/(.)\/$/, '$1')];
  if (page) { const f = fileFor(page); if (f) return serveFile(res, f, { template: true, req }); }
  if (p.startsWith('/assets/')) { const f = fileFor(p.slice(1)); if (f) return serveFile(res, f, { immutable: true, req }); }
  const nf = fileFor('404.html');
  if (nf) { res.writeHead(404, baseHeaders({ 'content-type': TYPES['.html'], 'content-security-policy': CSP })); return res.end(fs.readFileSync(nf)); }
  send(res, 404, 'Not found');
}

// ---------- the account API (under /_gw/api) ----------
const publicUser = async (s) => {
  const { user, org } = s;
  const members = await db.all('select email, name, role from users where org_id = ? order by created', org.id);
  const invites = user.role === 'owner' ? await db.all('select email, expires from invites where org_id = ? and used = 0 and expires > ? order by created', org.id, db.now()) : [];
  return {
    email: user.email, name: user.name, role: user.role, emailVerified: !!user.email_verified, needsVerification: cfg.REQUIRE_VERIFIED_EMAIL && !user.email_verified,
    org: { name: org.name, status: org.status, created: org.created, trialEnds: org.trial_ends, plan: org.plan, paidUntil: org.paid_until || null },
    access: auth.access(org), billing: { enabled: billing.enabled(), subscribed: !!org.stripe_subscription, priceLabel: cfg.PRICE_LABEL, hasCustomer: !!org.stripe_customer },
    members, invites, seats: auth.seatsOf(org), termsVersion: user.terms_version, admin: cfg.ADMIN_EMAILS.includes(user.email),
  };
};

async function api(req, res, p) {
  const ip = clientIp(req);
  if (req.method === 'POST' && p === '/_gw/stripe/webhook') {
    const raw = (await readBody(req, 1024 * 1024)).toString('utf8');
    if (!billing.verifySignature(raw, req.headers['stripe-signature'])) return json(res, 400, { error: 'bad signature' });
    let ev; try { ev = JSON.parse(raw); } catch (_) { return json(res, 400, { error: 'bad json' }); }
    return json(res, 200, await billing.applyEvent(ev));
  }
  if (req.method === 'GET' && p === '/_gw/api/config') return json(res, 200, { betaCode: !!cfg.BETA_CODE, billing: billing.enabled(), trialDays: cfg.TRIAL_DAYS, trialRequiresCard: cfg.TRIAL_REQUIRES_CARD, siteUrl: cfg.siteUrl, termsVersion: auth.TERMS_VERSION });
  if (req.method === 'GET' && p === '/_gw/api/plan') {
    const s = await sessionOf(req);
    const trialDays = s ? billing.stripeTrialDays(s.org) : (cfg.TRIAL_REQUIRES_CARD ? cfg.TRIAL_DAYS : 0);
    const list = [];
    for (const pl of plans.catalog()) {
      const price = await billing.priceInfo(pl.id);
      const match = billing.matchesCatalog(pl, price);
      if (match === false) console.error(`pricing: the Stripe price of plan "${pl.id}" (${price.amount} ${price.currency}, ${price.intervalCount} ${price.interval}) differs from the price list (${pl.price} ${pl.currency} / ${pl.months} mo)`);
      list.push({ id: pl.id, name: pl.name, months: pl.months, every: pl.every, price: pl.price, priceText: pl.priceText, perMonthText: pl.perMonthText, save: pl.save, currency: pl.currency, sellable: pl.sellable && match !== false, stripe: price, matchesStripe: match });
    }
    const def = plans.defaultPlan();
    return json(res, 200, { billing: billing.enabled(), name: cfg.PLAN_NAME, plans: list, defaultPlan: def && def.id, current: s ? s.org.plan : null, enterprise: plans.enterprise(),
      seats: s ? auth.seatsOf(s.org) : cfg.MAX_SEATS, taxAtCheckout: cfg.STRIPE_TAX, trialDays: cfg.TRIAL_DAYS, trialRequiresCard: cfg.TRIAL_REQUIRES_CARD, stripeTrialDays: trialDays, firstCharge: s ? billing.firstChargeAt(s.org) : null,
      termsVersion: auth.TERMS_VERSION, siteUrl: cfg.siteUrl, contact: cfg.CONTACT_EMAIL });
  }
  if (req.method === 'GET' && p === '/_gw/api/invite-info') { const i = await auth.inviteInfo(new URL(req.url, 'http://x').searchParams.get('token')); return i ? json(res, 200, i) : json(res, 404, { error: 'This invitation is no longer valid.' }); }
  if (req.method === 'GET' && p === '/_gw/api/me') { const s = await sessionOf(req); return s ? json(res, 200, await publicUser(s)) : json(res, 401, { error: 'signin' }); }
  if (req.method !== 'POST' && req.method !== 'GET') return json(res, 405, { error: 'Method not allowed' });
  if (req.method === 'POST' && !sameOrigin(req)) return json(res, 403, { error: 'Cross-site request refused.' });

  if (req.method === 'POST') {
    if (p === '/_gw/api/signup') {
      const b = await readJson(req);
      if (await sso.enforced(b.email)) throw auth.err('Your company uses single sign-on: use "Sign in with SSO" on the sign-in page to join its workspace.', 403);
      const r = await auth.signUp({ ...b, ip });
      if (r.verifyToken) { const u = await db.one('select email from users where id = ?', r.userId); mailer.verifyMail(u.email, r.verifyToken); }
      const token = await auth.makeSession(r.userId, ip, req.headers['user-agent']);
      const org = await db.one('select o.* from orgs o join users u on u.org_id = o.id where u.id = ?', r.userId);
      const pay = billing.enabled() && !auth.access(org).ok && auth.access(org).state === 'payment_required';
      return json(res, 201, { ok: true, next: r.verifyToken ? '/_gw/verify-needed' : pay ? '/_gw/checkout' : '/' }, { 'set-cookie': sessionCookie(token, cfg.SESSION_DAYS * 86400) });
    }
    if (p === '/_gw/api/login') {
      const b = await readJson(req);
      if (await sso.enforced(b.email)) throw auth.err('Your company signs in with single sign-on. Use "Sign in with SSO".', 403);
      const { token } = await auth.signIn({ ...b, ip, agent: req.headers['user-agent'] });
      return json(res, 200, { ok: true }, { 'set-cookie': sessionCookie(token, cfg.SESSION_DAYS * 86400) });
    }
    if (p === '/_gw/api/logout') { await auth.signOut(cookies(req)[COOKIE]); return json(res, 200, { ok: true }, { 'set-cookie': sessionCookie('', 0) }); }
    if (p === '/_gw/api/forgot') {
      const b = await readJson(req);
      const r = await auth.requestReset(b.email, ip);
      if (r) mailer.resetMail(auth.normEmail(b.email), r.token);
      return json(res, 200, { ok: true });
    }
    if (p === '/_gw/api/reset') { const b = await readJson(req); await auth.resetPassword(b.token, b.password); return json(res, 200, { ok: true }); }
  }

  const s = await sessionOf(req);
  if (!s) return json(res, 401, { error: 'signin' });
  const owner = s.user.role === 'owner';
  const needOwner = () => { if (!owner) throw auth.err('Only the owner of the workspace can do this.', 403); };

  // Single sign-on settings (owner) and the activity log of the workspace (owner; ?format=csv to download).
  if (p === '/_gw/api/sso') {
    needOwner();
    if (req.method === 'GET') return json(res, 200, await sso.view(s.org.id));
    return json(res, 200, await sso.configure(s.org.id, await readJson(req), { userId: s.user.id, ip }));
  }
  if (req.method === 'GET' && p === '/_gw/api/audit') {
    needOwner();
    const q = new URL(req.url, 'http://x').searchParams;
    const limit = Math.min(5000, Math.max(1, Number(q.get('limit')) || 200));
    const rows = await db.all('select a.ts, a.type, a.detail, a.ip, u.email from audit a left join users u on u.id = a.user_id where a.org_id = ? order by a.ts desc, a.id desc limit ?', s.org.id, limit);
    if (q.get('format') === 'csv') {
      const cell = (v) => { const t = String(v == null ? '' : v); return /[",\n\r]|^[=+\-@\t]/.test(t) ? '"' + t.replace(/^([=+\-@\t])/, "'$1").replace(/"/g, '""') + '"' : t; };
      const csv = 'time,user,event,detail,ip\n' + rows.map((r) => [new Date(r.ts).toISOString(), r.email, r.type, r.detail, r.ip].map(cell).join(',')).join('\n') + '\n';
      res.writeHead(200, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="flawtrace-activity.csv"', 'cache-control': 'no-store' });
      return res.end(csv);
    }
    return json(res, 200, { rows });
  }

  if (req.method === 'GET' && p === '/_gw/api/export') {
    const data = { exportedAt: new Date().toISOString(), user: { email: s.user.email, name: s.user.name, created: s.user.created, termsAcceptedAt: s.user.terms_at, termsVersion: s.user.terms_version }, workspace: { name: s.org.name, status: s.org.status, created: s.org.created }, members: await db.all('select email, role from users where org_id = ?', s.org.id), activity: await db.all('select ts, type, detail from audit where org_id = ? order by ts desc limit 500', s.org.id) };
    return send(res, 200, JSON.stringify(data, null, 2), 'application/json; charset=utf-8', { 'content-disposition': 'attachment; filename="flawtrace-account.json"' });
  }
  if (req.method === 'GET' && p === '/_gw/api/export-data') {
    const dir = tenants.orgDir(s.org.id);
    const skip = (rel, isDir) => /^(repos|home|specs-backup)(\/|$)/.test(rel) || /(^|\/)work(\/|$)/.test(rel) || /^(llm|sources)\.json$/.test(rel) || /\.(log|lock)$/.test(rel) || (isDir && rel === 'ui-shots-cache');
    const files = tar.listFiles(dir, skip);
    res.writeHead(200, baseHeaders({ 'content-type': 'application/gzip', 'content-disposition': 'attachment; filename="flawtrace-workspace-data.tar.gz"', 'cache-control': 'no-store' }));
    await db.audit('export_data', { user: s.user.id, org: s.org.id, ip });
    return tar.pack(files, res, 'flawtrace-workspace/');
  }
  if (req.method !== 'POST') return json(res, 404, { error: 'Not found' });

  if (p === '/_gw/api/resend-verification') {
    if (!auth.allow('resend:' + s.user.id, 3, 3600000)) throw auth.err('Wait a while before asking again.', 429);
    const t = await auth.resendVerification(s.user.id);
    if (t) mailer.verifyMail(s.user.email, t);
    return json(res, 200, { ok: true, already: !t });
  }
  if (p === '/_gw/api/change-password') { const b = await readJson(req); await auth.changePassword(s.user.id, b.current, b.next, s.hash); return json(res, 200, { ok: true }); }
  if (p === '/_gw/api/invite') {
    needOwner(); const b = await readJson(req);
    const token = await auth.invite(s.org.id, s.user.id, b.email);
    mailer.inviteMail(auth.normEmail(b.email), token, s.user.name || s.user.email, s.org.name);
    return json(res, 200, { ok: true });
  }
  if (p === '/_gw/api/revoke-invite') { needOwner(); const b = await readJson(req); await db.run('update invites set used = 1 where org_id = ? and email = ?', s.org.id, auth.normEmail(b.email)); return json(res, 200, { ok: true }); }
  if (p === '/_gw/api/remove-member') {
    needOwner(); const b = await readJson(req);
    const u = await db.one('select * from users where email = ? and org_id = ?', auth.normEmail(b.email), s.org.id);
    if (!u || u.id === s.user.id) throw auth.err('That member cannot be removed.');
    await db.run('delete from users where id = ?', u.id); await db.audit('member_removed', { user: s.user.id, org: s.org.id, detail: u.email });
    return json(res, 200, { ok: true });
  }
  if (p === '/_gw/api/checkout') {
    needOwner();
    const b = await readJson(req);
    if (!billing.enabled()) return json(res, 400, { error: 'Billing is not switched on: Flawtrace is free during the beta.' });
    if (auth.access(s.org).state === 'active' && s.org.stripe_subscription) return json(res, 409, { error: 'This workspace already has an active subscription. Manage it in the billing portal.' });
    if (b.acceptTerms !== true) return json(res, 400, { error: 'Accept the Terms of Service and the automatic monthly renewal to continue.' });
    const email = String(b.billingEmail || s.user.email).trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200) return json(res, 400, { error: 'Enter a valid billing e-mail address.' });
    const company = String(b.company || '').trim().slice(0, 120);
    if (company) await db.run('update orgs set name = ? where id = ?', company, s.org.id);
    const plan = plans.find(String(b.plan || '') || (plans.defaultPlan() || {}).id);
    if (!plan || !plan.sellable) return json(res, 400, { error: 'Choose an available billing period.' });
    if (billing.matchesCatalog(plan, await billing.priceInfo(plan.id)) === false) return json(res, 503, { error: 'This price is being updated. Try again in a few minutes or choose another period.' });
    const customer = await billing.ensureCustomer(s.org, { email, name: company || s.org.name });
    await db.audit('checkout_started', { user: s.user.id, org: s.org.id, ip, detail: `plan ${plan.id} ${plan.priceText} ${plan.every}; terms ${auth.TERMS_VERSION}; auto-renewal accepted` });
    return json(res, 200, { url: await billing.checkoutUrl({ ...s.org, stripe_customer: customer }, s.user, { customer, plan }) });
  }
  if (p === '/_gw/api/checkout/confirm') {
    needOwner();
    const b = await readJson(req);
    const r = await billing.confirmSession(s.org, b.sessionId);
    const org = await db.one('select * from orgs where id = ?', s.org.id);
    // W trialu (Stripe nic jeszcze nie pobrał) strona sukcesu podaje datę pierwszej płatności.
    const firstCharge = r.trial ? (!cfg.TRIAL_REQUIRES_CARD && org.trial_ends > Date.now() ? org.trial_ends : Date.now() + cfg.TRIAL_DAYS * 86400000) : null;
    return json(res, 200, { ...r, firstCharge, access: auth.access(org) });
  }
  if (p === '/_gw/api/portal') { needOwner(); return json(res, 200, { url: await billing.portalUrl(s.org) }); }
  if (p === '/_gw/api/delete-workspace') {
    needOwner(); const b = await readJson(req);
    if (b.confirm !== 'DELETE') throw auth.err('Type DELETE to confirm.');
    if (!auth.allow('delete:' + s.user.id, 5, 3600000)) throw auth.err('Too many attempts.', 429);
    if (!(await auth.confirmPassword(s.user.id, b.password))) throw auth.err('The password is wrong.', 403);
    await billing.cancelSubscription(s.org);
    await tenants.remove(s.org.id);
    await db.tx(async () => { await db.run('delete from users where org_id = ?', s.org.id); await db.run('delete from invites where org_id = ?', s.org.id); await db.run('delete from orgs where id = ?', s.org.id); });
    await db.audit('workspace_deleted', { org: s.org.id, ip, detail: s.org.name });
    return json(res, 200, { ok: true }, { 'set-cookie': sessionCookie('', 0) });
  }
  return json(res, 404, { error: 'Not found' });
}

// ---------- the product: authenticated reverse proxy to the customer's own process ----------
const HOP = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade', 'host', 'content-length']);
const STRIP_IN = new Set(['cookie', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'forwarded', 'x-real-ip', 'x-flawtrace-gateway', 'origin', 'referer', 'accept-encoding']);
const MAX_UPLOAD = 40 * 1024 * 1024;
// Połączenia do procesów klientów są utrzymywane (keep-alive) zamiast nowego TCP przy każdym pliku i zapytaniu API.
const upstream = new http.Agent({ keepAlive: true, maxSockets: 64, maxFreeSockets: 8, timeout: 60000 });
const GW_TAG = '-gw1'; // dopisek do ETag strony z wstrzykniętym shell.js (inna treść niż u procesu klienta)

function forward(req, res, t, { inject = false, retry = true, orgId }) {
  /** @type {any} */
  const headers = {};
  for (const [k, v] of Object.entries(req.headers)) if (!HOP.has(k) && !STRIP_IN.has(k)) headers[k] = v;
  headers['x-flawtrace-gateway'] = t.token; headers.host = `127.0.0.1:${t.port}`; headers['accept-encoding'] = 'identity';
  if (req.headers['content-length']) headers['content-length'] = req.headers['content-length'];
  // Strona główna z shell.js: przeglądarka trzyma nasz ETag; proces klienta zna swój, więc odpowiada 304 bez treści.
  if (inject && typeof headers['if-none-match'] === 'string') headers['if-none-match'] = headers['if-none-match'].split(GW_TAG).join('');
  let sent = 0;
  const up = http.request({ host: '127.0.0.1', port: t.port, method: req.method, path: req.url, headers, agent: upstream }, (pr) => {
    const out = {};
    for (const [k, v] of Object.entries(pr.headers)) if (!HOP.has(k) || k === 'content-length') out[k] = v;
    delete out['set-cookie']; // the product never sets cookies; the session belongs to the gateway
    Object.assign(out, baseHeaders());
    if (inject && pr.statusCode === 304 && out.etag) out.etag = String(out.etag).replace(/"$/, GW_TAG + '"');
    const isHtml = inject && /text\/html/i.test(String(pr.headers['content-type'] || '')) && pr.statusCode === 200;
    if (isHtml) {
      const chunks = []; pr.on('data', (c) => chunks.push(c));
      pr.on('end', () => {
        let html = Buffer.concat(chunks).toString('utf8');
        const tag = '<script src="/_gw/static/shell.js" defer></script>';
        html = /<\/body>/i.test(html) ? html.replace(/<\/body>/i, tag + '</body>') : html + tag;
        delete out['content-length']; out['cache-control'] = 'private, no-cache';
        if (out.etag) out.etag = String(out.etag).replace(/"$/, GW_TAG + '"'); else out['cache-control'] = 'no-store';
        res.writeHead(200, out); res.end(html);
      });
      return;
    }
    res.writeHead(pr.statusCode, out);
    if (String(pr.headers['content-type'] || '').includes('text/event-stream')) { res.flushHeaders(); pr.on('data', (c) => { res.write(c); }); pr.on('end', () => res.end()); }
    else pr.pipe(res);
  });
  // The browser left (a closed tab ends a live log): close the upstream stream too, or it holds one of the shared
  // upstream sockets until the run ends. Registered before anything is piped, so the close is never missed.
  let clientGone = false, tooLarge = false;
  res.on('close', () => { if (!res.writableFinished) { clientGone = true; up.destroy(); } });
  up.setTimeout(0);
  up.on('error', async (e) => {
    if (clientGone) return;
    if (tooLarge) return; // answered 413 below
    if (res.headersSent) return res.destroy();
    // Only a refused connection means the workspace process is gone. A reset keep-alive socket or a cut-off request is
    // not a reason to stop it: stopping cancels every run of the whole team.
    if (e && /** @type {any} */ (e).code === 'ECONNREFUSED') tenants.stop(orgId);
    if (retry && ['GET', 'HEAD'].includes(req.method)) { try { return forward(req, res, await tenants.ensure(orgId), { inject, retry: false, orgId }); } catch (_) { /* fall through */ } }
    send(res, 502, 'Your workspace is restarting. Reload in a few seconds.');
  });
  req.on('data', (c) => { sent += c.length; if (sent > MAX_UPLOAD && !tooLarge) {
    tooLarge = true; req.unpipe(up); up.destroy();
    if (!res.headersSent) send(res, 413, 'The upload is too large.', 'text/plain; charset=utf-8', { connection: 'close' });
  } });
  req.pipe(up);
}

async function product(req, res, p) {
  const s = await sessionOf(req);
  if (!s) {
    if (wantsHtml(req)) return redirect(res, '/_gw/login' + (p === '/' ? '' : '?next=' + encodeURIComponent(req.url)));
    return json(res, 401, { error: 'signin' });
  }
  if (cfg.REQUIRE_VERIFIED_EMAIL && !s.user.email_verified) return wantsHtml(req) ? redirect(res, '/_gw/verify-needed') : json(res, 403, { error: 'Confirm your e-mail first.' });
  const acc = auth.access(s.org);
  if (!acc.ok) return wantsHtml(req) ? redirect(res, s.user.role === 'owner' && billing.enabled() && acc.state !== 'suspended' ? '/_gw/checkout' : '/_gw/account') : json(res, 402, { error: acc.label, state: acc.state });
  if (req.method !== 'GET' && req.method !== 'HEAD' && !sameOrigin(req)) return json(res, 403, { error: 'Cross-site request refused.' });
  let t;
  try { t = await tenants.ensure(s.org.id); } catch (e) { return notStarted(req, res, s.org.id, e); }
  tenants.touch(s.org.id);
  // Who changed what in the workspace: every request that changes something, recorded here and not by the workspace
  // process, so the log does not depend on the product code. Reads are not logged. Awaited (one insert; db.audit never
  // throws): on PostgreSQL an unawaited row could land after the answer, so the log missed a change it was just shown.
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && p.startsWith('/api/')) await db.audit('action', { user: s.user.id, org: s.org.id, ip: clientIp(req), detail: `${req.method} ${p}`.slice(0, 300) });
  forward(req, res, t, { inject: req.method === 'GET' && (p === '/' || p === '/index.html'), orgId: s.org.id });
}

// ---------- CI/CD: a pipeline calls /api/ci/* with a CI token instead of a browser session ----------
// The token names its workspace (ftci_<org>_<secret>), so the call can be routed here; the workspace process checks
// the secret itself (only it holds the hashes). Nothing else is reachable this way.
async function ciPass(req, res, p) {
  // A GitHub/GitLab webhook (checks on push) names its workspace in the path; the workspace checks the signature itself.
  const hook = /^\/api\/ci\/hook\/([a-f0-9]{24})\/(github|gitlab)$/.exec(p);
  const m = hook || /^Bearer\s+ftci_([a-f0-9]{24})_[A-Za-z0-9_-]{20,}\s*$/.exec(String(req.headers.authorization || ''));
  if (!m) return json(res, 401, { error: 'A valid CI token is required (Authorization: Bearer ftci_…).' });
  if (!auth.allow('ci-ip:' + clientIp(req), 600, 3600000)) return json(res, 429, { error: 'Too many requests.' });
  const org = await db.one('select * from orgs where id = ?', m[1]);
  if (!org) return json(res, 401, { error: 'A valid CI token is required (Authorization: Bearer ftci_…).' });
  const acc = auth.access(org);
  if (!acc.ok) return json(res, 402, { error: acc.label, state: acc.state });
  if (!auth.allow('ci:' + org.id, 900, 3600000)) return json(res, 429, { error: 'Too many requests from this workspace.' });
  if (hook) {
    // The workspace checks the signature, but only once it runs: a call that carries no signature at all is refused
    // here, and waking a sleeping workspace by webhook is limited, so a known workspace id cannot keep it (and room
    // on the server) busy.
    const signed = hook[2] === 'github' ? /^sha256=[a-f0-9]{64}$/.test(String(req.headers['x-hub-signature-256'] || '')) : !!req.headers['x-gitlab-token'];
    if (!signed) return json(res, 401, { error: 'The webhook carries no signature (set the secret in the repository\'s webhook settings).' });
    if (!tenants.tenants.has(org.id) && !auth.allow('hook-wake:' + org.id, 30, 3600000)) return json(res, 429, { error: 'Too many webhook calls for a sleeping workspace.' });
  }
  let t;
  try { t = await tenants.ensure(org.id); } catch (e) { return notStarted(req, res, org.id, e); }
  tenants.touch(org.id);
  forward(req, res, t, { orgId: org.id });
}

// ---------- the app host ----------
async function serveApp(req, res, p) {
  if (p.startsWith('/_gw/static/')) { const f = fileFor('app/' + p.slice('/_gw/static/'.length)); return f ? serveFile(res, f, { immutable: true, req }) : send(res, 404, 'Not found'); }
  const PAGES = { '/_gw/login': 'login', '/_gw/signup': 'signup', '/_gw/forgot': 'forgot', '/_gw/reset': 'reset', '/_gw/account': 'account', '/_gw/verify-needed': 'verify-needed', '/_gw/checkout': 'checkout', '/_gw/checkout/success': 'checkout-success' };
  if (req.method === 'GET' && PAGES[p]) {
    const s = await sessionOf(req);
    if ((p === '/_gw/login' || p === '/_gw/signup') && s && !new URL(req.url, 'http://x').searchParams.get('invite')) return redirect(res, '/');
    if ((p === '/_gw/account' || p === '/_gw/verify-needed') && !s) return redirect(res, '/_gw/login');
    if (p.startsWith('/_gw/checkout') && !s) return redirect(res, '/_gw/login?next=' + encodeURIComponent(req.url));
    const page = fileFor(`app/${PAGES[p]}.html`);
    return page ? serveFile(res, page, { template: true, req }) : send(res, 404, 'Not found');
  }
  if (req.method === 'GET' && p === '/_gw/verify') {
    try { await auth.verifyEmail(new URL(req.url, 'http://x').searchParams.get('token')); return redirect(res, '/_gw/login?verified=1'); }
    catch (e) { return redirect(res, '/_gw/login?error=' + encodeURIComponent(e.message)); }
  }
  return null;
}

const server = http.createServer(async (req, res) => {
  const p = new URL(req.url, 'http://x').pathname;
  try {
    if (p === '/healthz') {
      // The database is part of health: a gateway that cannot reach it cannot sign anybody in.
      try { await db.one('select 1 as ok'); } catch (e) { return json(res, 503, { ok: false, error: 'database unreachable' }); }
      return json(res, 200, { ok: true, tenants: tenants.running(), runs: slots.stats() });
    }
    // Serwer zwrotny pentestu: cel testu odwiedza ten adres (SSRF, ślepe wstrzyknięcia). Zawsze ta sama odpowiedź.
    if (p.startsWith('/_gw/oob/')) {
      oob.hit(p.slice('/_gw/oob/'.length).split('/')[0], { ip: clientIp(req), method: req.method, path: req.url, ua: req.headers['user-agent'] });
      req.resume();
      res.writeHead(200, { 'content-type': 'text/plain', 'cache-control': 'no-store' }); return res.end('ok');
    }
    if (demoShop && hostOf(req) === cfg.DEMO_HOST) return demoShop.proxy(req, res);
    if (hostOf(req) !== cfg.APP_HOST) return serveSite(req, res, p);
    if (req.method === 'GET' && (p === '/_gw/sso/start' || p === '/_gw/sso/callback')) {
      const q = new URL(req.url, 'http://x').searchParams;
      try {
        if (p === '/_gw/sso/start') return redirect(res, await sso.start(q.get('email'), { next: q.get('next') || '/' }));
        const r = await sso.callback({ code: q.get('code'), state: q.get('state'), error: q.get('error'), errorDescription: q.get('error_description') }, { ip: clientIp(req), agent: req.headers['user-agent'] });
        return redirect(res, r.next, { 'set-cookie': sessionCookie(r.token, cfg.SESSION_DAYS * 86400) });
      } catch (e) { return redirect(res, '/_gw/login?sso_error=' + encodeURIComponent(String(e.message).slice(0, 300))); }
    }
    if (p.startsWith('/_gw/api/') || p === '/_gw/stripe/webhook') return await api(req, res, p);
    if (p.startsWith('/_gw/')) { if ((await serveApp(req, res, p)) !== null) return; return send(res, 404, 'Not found'); }
    if (p.startsWith('/api/ci/')) return await ciPass(req, res, p);
    return await product(req, res, p);
  } catch (e) {
    if (res.headersSent) return res.destroy();
    const code = Number.isInteger(e.code) && e.code >= 400 && e.code < 600 ? e.code : 500;
    if (code === 500) console.error('error', req.method, p, e && e.stack || e);
    json(res, code, { error: code === 500 ? 'Something went wrong. Try again.' : e.message });
  }
});
server.requestTimeout = 0; server.headersTimeout = 30000; server.keepAliveTimeout = 65000;

// ---------- start ----------
/** What makes a public (https) start unsafe: { fatal: [...], warn: [...] }. Each fatal one can only be overridden
 * on purpose, for a private test, by the variable its message names. */
function productionProblems(env = process.env) {
  const fatal = [], warn = [];
  if (!cfg.SECURE) return { fatal, warn };
  if (!legalComplete() && env.ALLOW_PLACEHOLDER_LEGAL !== '1') fatal.push('Set COMPANY_NAME, COMPANY_ADDRESS, COMPANY_ID and CONTACT_EMAIL (they appear on the legal pages). For a private test only, set ALLOW_PLACEHOLDER_LEGAL=1.');
  if (cfg.MASTER_SECRET && cfg.MASTER_SECRET.length < 32) fatal.push('CLOUD_MASTER_SECRET is too short: use at least 32 characters (openssl rand -hex 32).');
  if (!cfg.MASTER_SECRET) warn.push('CLOUD_MASTER_SECRET is not set: a random one is kept in the data folder, so a backup of the data carries the key with it. Set it in .env and keep a copy apart from the backups.');
  if (!tenants.isolated() && env.ALLOW_SHARED_TENANT_USER !== '1') fatal.push('Workspaces would run as one OS user and could read each other\'s files: run the gateway as root in its container (TENANT_ISOLATION=uid, as in docker-compose.yml). For a private test only, set ALLOW_SHARED_TENANT_USER=1.');
  if (cfg.STRIPE_SECRET_KEY && !cfg.STRIPE_WEBHOOK_SECRET) warn.push('STRIPE_WEBHOOK_SECRET is not set: every Stripe webhook is refused, so renewals, failed payments and cancellations are not seen.');
  if (cfg.STRIPE_SECRET_KEY && /^sk_test_/.test(cfg.STRIPE_SECRET_KEY)) warn.push('STRIPE_SECRET_KEY is a test key: nobody is really charged.');
  const url = env.DATABASE_URL;
  if (url) {
    let u = null; try { u = new URL(url); } catch (_) { fatal.push('DATABASE_URL is not a valid URL (postgres://user:password@host:5432/name).'); }
    if (u) {
      const local = ['localhost', '127.0.0.1', '::1', '[::1]', 'db', ''].includes(u.hostname);
      if (!local && !/^(require|verify-ca|verify-full)$/.test(u.searchParams.get('sslmode') || '')) warn.push(`The database at ${u.hostname} is reached without TLS: add ?sslmode=require (or verify-full) to DATABASE_URL.`);
      if (!u.password && !local) warn.push('DATABASE_URL has no password.');
    }
  }
  return { fatal, warn };
}

/** The first folder above dir that other users cannot pass through, or ''. Workspace users need o+x on each (dir itself is set to 0711 by tenants.js). */
function closedParent(dir) {
  let real = path.resolve(dir);
  try { real = fs.realpathSync(real); } catch (_) { /* not there yet */ }
  for (let d = path.dirname(real); ; d = path.dirname(d)) {
    try { if (!(fs.statSync(d).mode & 0o001)) return d; } catch (_) { /* not there yet: created later */ }
    if (path.dirname(d) === d) return '';
  }
}

function legalComplete() { return ![cfg.COMPANY_NAME, cfg.COMPANY_ADDRESS, cfg.COMPANY_ID, cfg.HOSTING_REGION, cfg.HOSTING_PROVIDER, cfg.GOVERNING_LAW].some((v) => /^\[/.test(v)) && !/example\.com$/.test(cfg.CONTACT_EMAIL); }

async function start() {
  tenants.init();
  const kind = await db.open(path.join(cfg.DATA, 'gateway.db'));
  console.log(`Database: ${kind === 'postgres' ? 'PostgreSQL (DATABASE_URL)' : 'SQLite ' + path.join(cfg.DATA, 'gateway.db')}`);
  const blocked = tenants.isolated() ? closedParent(cfg.DATA) : '';
  if (blocked) { console.error(`Cannot start: workspaces run as their own users and cannot pass through ${blocked} (it lets only its owner in). Put CLOUD_DATA under a folder others may pass through, e.g. /data, or run: chmod o+x ${blocked}`); process.exit(1); }
  const problems = productionProblems();
  for (const w of problems.warn) console.warn('Warning: ' + w);
  if (problems.fatal.length) {
    for (const f of problems.fatal) console.error('Refusing to start publicly: ' + f);
    process.exit(1);
  }
  if (cfg.SECURE && !cfg.RESEND_API_KEY) console.warn('RESEND_API_KEY is not set: e-mails (confirmation, password reset) are only printed in the log, nobody receives them.');
  if (!cfg.STRIPE_SECRET_KEY) console.warn('STRIPE_SECRET_KEY is not set: billing is off, every workspace is free (closed beta).');
  tenants.startSweeper();
  if (demoShop) demoShop.run();
  setInterval(() => { auth.cleanup().catch(() => { /* next time */ }); }, 3600000).unref();
  return new Promise((ready) => internal.listen(0, '127.0.0.1', () => { tenants.setSlotUrl(`http://127.0.0.1:${/** @type {import('net').AddressInfo} */ (internal.address()).port}`); ready(); }))
    .then(() => new Promise((resolve) => server.listen(cfg.PORT, cfg.HOST, () => {
    console.log(`Flawtrace Cloud gateway: site ${cfg.siteUrl}  app ${cfg.appUrl}  (listening on ${cfg.HOST}:${cfg.PORT})`);
    resolve(server);
  })));
}
/** Notification mails a workspace asked for this hour, per member: { hour, n }. */
const mailCount = new Map();
// ---------- internal: workspace processes ask for run slots (loopback only, never on the public port) ----------
const internal = http.createServer(async (req, res) => {
  try {
    const orgId = tenants.orgByToken(req.headers['x-flawtrace-gateway']);
    if (!orgId) return json(res, 403, { error: 'unknown workspace' });
    if (req.method !== 'POST' || new URL(req.url, 'http://x').pathname !== '/slot') return json(res, 404, { error: 'Not found' });
    const b = await readJson(req);
    const id = String(b.run || '').slice(0, 80);
    if (b.op === 'renew') return json(res, 200, { lost: slots.renew(orgId, (b.runs || []).map(String).slice(0, 50)) });
    if (b.op === 'oob-issue') { try { return json(res, 200, { base: `${cfg.appUrl}/_gw/oob/`, tokens: oob.issue(orgId, b.count) }); } catch (e) { return json(res, e.status || 400, { error: e.message }); } }
    if (b.op === 'oob-hits') return json(res, 200, { hits: oob.hits(orgId, b.tokens) });
    if (b.op === 'mail') {
      // A workspace's notification (lib/notify.js): sent only to members of that workspace, at most 30 a member an hour.
      const members = new Set((await db.all('select email from users where org_id = ?', orgId)).map((u) => String(u.email || '').toLowerCase()));
      const to = [...new Set((Array.isArray(b.to) ? b.to : []).map((x) => String(x || '').trim().toLowerCase()))].filter((x) => members.has(x)).slice(0, 10);
      const hour = Math.floor(Date.now() / 3600000);
      const ok = to.filter((x) => { const k = orgId + '|' + x; const c = mailCount.get(k); const n = c && c.hour === hour ? c.n + 1 : 1; mailCount.set(k, { hour, n }); return n <= 30; });
      const link = typeof b.link === 'string' && b.link.startsWith(cfg.appUrl + '/') ? { label: 'Open in Flawtrace', url: b.link } : undefined;
      const lines = (Array.isArray(b.lines) ? b.lines : []).slice(0, 6).map((l) => String(l).slice(0, 600));
      for (const x of ok) await mailer.send(x, String(b.subject || 'Flawtrace').slice(0, 140), lines, link);
      return json(res, 200, { sent: ok.length, refused: (Array.isArray(b.to) ? b.to.length : 0) - ok.length });
    }
    if (!id) return json(res, 400, { error: 'run' });
    if (b.op === 'release') { slots.release(orgId, id); return json(res, 200, { ok: true }); }
    return json(res, 200, slots.acquire(orgId, id));
  } catch (e) { json(res, 500, { error: String(e && e.message || e) }); }
});

function stop() { if (demoShop) demoShop.stop(); tenants.stopAll(); server.close(); internal.close(); db.close(); }
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { stop(); process.exit(0); });

if (require.main === module) start().catch((e) => { console.error('Cannot start: ' + (e && e.message || e)); process.exit(1); });
module.exports = { clientIp, start, stop, server, legalComplete, productionProblems, closedParent, notStarted };
