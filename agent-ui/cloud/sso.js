// Single sign-on with OpenID Connect (Microsoft Entra ID, Google Workspace, Okta, Auth0, Keycloak, any OIDC provider).
// The owner of a workspace sets the provider (issuer, client id and secret) and the company's e-mail domains. A person
// from one of those domains signs in at the provider; a new one joins the workspace as a member (within its seats).
// With "enforce", password sign-in and sign-up are refused for those domains.
//
// The flow is the authorization code flow with PKCE, state and nonce. The id_token is checked here, not trusted: its
// signature against the provider's published keys (RS256 or ES256), the issuer, the audience, the expiry and the nonce.
// No HTTP here; cloud/server.js calls it.
const crypto = require('crypto');
const cfg = require('./config');
const db = require('./db');
const auth = require('./auth');

const err = (message, code = 400) => Object.assign(new Error(message), { code });
const b64u = (b) => Buffer.from(b).toString('base64url');
const DOMAIN = /^(?=.{3,120}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/;
// The provider sends the browser back to the app host: /_gw/* lives there (the site host answers 404) and so does the
// state cookie set by /_gw/sso/start.
const redirectUri = () => `${cfg.appUrl}/_gw/sso/callback`;

// The client secret is stored encrypted with a key of the gateway's master secret (AES-256-GCM).
/** @type {(orgId?: any) => string} */
let keyFn = () => cfg.MASTER_SECRET || 'dev-only';
const setKeySource = (fn) => { keyFn = fn; };
const key = (orgId) => crypto.createHash('sha256').update('flawtrace-sso|' + keyFn(orgId) + '|' + orgId).digest();
function seal(orgId, plain) {
  const iv = crypto.randomBytes(12); const c = crypto.createCipheriv('aes-256-gcm', key(orgId), iv);
  const out = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
  return 'v1:' + b64u(Buffer.concat([iv, c.getAuthTag(), out]));
}
function open(orgId, sealed) {
  const raw = Buffer.from(String(sealed).slice(3), 'base64url');
  const d = crypto.createDecipheriv('aes-256-gcm', key(orgId), raw.subarray(0, 12)); d.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8');
}

// ---------- the provider's documents (cached for 10 minutes) ----------
const cache = new Map();
async function getJson(url, fetchImpl, what) {
  const c = cache.get(url);
  if (c && c.until > Date.now()) return c.value;
  let r;
  try { r = await fetchImpl(url, { headers: { accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(15000) }); } catch (e) { throw err(`The ${what} could not be read: ${e.message}`, 502); }
  if (!r.ok) throw err(`The ${what} answered HTTP ${r.status}.`, 502);
  const value = await r.json();
  cache.set(url, { value, until: Date.now() + 600000 });
  return value;
}
async function discovery(issuer, fetchImpl) {
  const d = await getJson(issuer.replace(/\/+$/, '') + '/.well-known/openid-configuration', fetchImpl, 'provider configuration');
  for (const k of ['issuer', 'authorization_endpoint', 'token_endpoint', 'jwks_uri']) if (!d[k]) throw err(`The provider configuration has no ${k}.`, 502);
  return d;
}

// ---------- settings ----------
function cleanIssuer(v) {
  let u; try { u = new URL(String(v || '').trim()); } catch (_) { throw err('The issuer is not a valid address.'); }
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && !cfg.SECURE)) throw err('The issuer must be an https address.');
  if (u.username || u.password || u.search || u.hash) throw err('Give the issuer without a user name, query or fragment.');
  return u.href.replace(/\/+$/, '');
}
function cleanDomains(v) {
  const list = [...new Set(String(v || '').toLowerCase().split(/[\s,;]+/).map((d) => d.replace(/^@/, '').trim()).filter(Boolean))];
  if (!list.length) throw err('Give at least one e-mail domain of your company, like acme.com.');
  if (list.length > 20) throw err('At most 20 domains.');
  for (const d of list) {
    if (!DOMAIN.test(d)) throw err(`"${d}" is not a domain.`);
    if (/^(gmail|googlemail|outlook|hotmail|live|yahoo|icloud|proton|protonmail|gmx|aol|mail|yandex|wp|o2|onet|interia|op)\.[a-z.]+$/.test(d)) throw err(`"${d}" is a public e-mail service: anyone could join. Use your company's own domain.`);
  }
  return list;
}

const row = (orgId) => db.one('select * from sso where org_id = ?', orgId);
async function view(orgId) {
  const r = await row(orgId);
  return { redirectUri: redirectUri(), configured: !!r, issuer: r ? r.issuer : '', clientId: r ? r.client_id : '', domains: r ? r.domains.split(',') : [], enforce: !!(r && r.enforce), secretSet: !!(r && r.client_secret) };
}

/** Saves the settings after reading the provider's configuration (so a typo is caught now, not at the first sign-in). */
/** @param {any} orgId @param {any} b @param {{ userId?: any, ip?: string, fetchImpl?: Function }} [o] */
async function configure(orgId, b, { userId, ip, fetchImpl = fetch } = {}) {
  if (b.remove) { await db.run('delete from sso where org_id = ?', orgId); await db.audit('sso_removed', { user: userId, org: orgId, ip }); return view(orgId); }
  const issuer = cleanIssuer(b.issuer);
  const clientId = String(b.clientId || '').trim();
  if (!clientId || clientId.length > 300) throw err('Give the client id (application id) from the provider.');
  const domains = cleanDomains(b.domains);
  const cur = await row(orgId);
  const secret = String(b.clientSecret || '').trim();
  if (!secret && !cur) throw err('Give the client secret from the provider.');
  for (const d of domains) {
    const other = (await db.all('select org_id, domains from sso where org_id != ?', orgId)).find((x) => x.domains.split(',').includes(d));
    if (other) throw err(`The domain ${d} already signs in to another workspace.`, 409);
  }
  const disc = await discovery(issuer, fetchImpl);
  if (disc.issuer.replace(/\/+$/, '') !== issuer) throw err(`The provider calls itself ${disc.issuer}: use that as the issuer.`);
  const sealed = secret ? seal(orgId, secret.slice(0, 2000)) : cur.client_secret;
  await db.run(`insert into sso(org_id,issuer,client_id,client_secret,domains,enforce,updated) values(?,?,?,?,?,?,?)
    on conflict(org_id) do update set issuer=excluded.issuer, client_id=excluded.client_id, client_secret=excluded.client_secret, domains=excluded.domains, enforce=excluded.enforce, updated=excluded.updated`,
  orgId, issuer, clientId, sealed, domains.join(','), b.enforce ? 1 : 0, db.now());
  await db.audit('sso_configured', { user: userId, org: orgId, ip, detail: `${new URL(issuer).host} for ${domains.join(', ')}${b.enforce ? ', passwords off' : ''}` });
  return view(orgId);
}

const domainOf = (email) => auth.normEmail(email).split('@')[1] || '';
/** The SSO settings that cover this e-mail, or null. */
async function forEmail(email) {
  const d = domainOf(email);
  if (!d) return null;
  return (await db.all('select * from sso')).find((r) => r.domains.split(',').includes(d)) || null;
}
/** True when this e-mail must sign in with SSO (password sign-in and sign-up are refused). */
const enforced = async (email) => { const r = await forEmail(email); return !!(r && r.enforce); };

// ---------- the flow ----------
/** The address to send the browser to. The state, nonce and PKCE verifier are kept for 10 minutes, for one use. */
async function start(email, { next = '/', fetchImpl = fetch } = {}) {
  email = auth.normEmail(email);
  if (!auth.validEmail(email)) throw err('Enter your work e-mail address.');
  const r = await forEmail(email);
  if (!r) throw err('Single sign-on is not set up for this e-mail domain. Sign in with your password, or ask the owner of your workspace.', 404);
  const disc = await discovery(r.issuer, fetchImpl);
  const verifier = b64u(crypto.randomBytes(32));
  const nonce = b64u(crypto.randomBytes(16));
  const state = await auth.makeToken('sso', null, { orgId: r.org_id, nonce, verifier, next: safeNext(next) }, 10 * 60000);
  const q = new URLSearchParams({ response_type: 'code', client_id: r.client_id, redirect_uri: redirectUri(), scope: 'openid email profile', state, nonce, code_challenge: b64u(crypto.createHash('sha256').update(verifier).digest()), code_challenge_method: 'S256', login_hint: email });
  return disc.authorization_endpoint + (disc.authorization_endpoint.includes('?') ? '&' : '?') + q.toString();
}
const safeNext = (n) => (typeof n === 'string' && /^\/(?![/\\])/.test(n) && !n.startsWith('/_gw/sso') ? n.slice(0, 500) : '/');

/** Checks an id_token and returns its claims. */
async function verifyIdToken(idToken, { disc, clientId, nonce, fetchImpl, now = Date.now() }) {
  const parts = String(idToken || '').split('.');
  if (parts.length !== 3) throw err('The provider sent no valid id_token.', 401);
  let head, claims;
  try { head = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8')); claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')); } catch (_) { throw err('The id_token could not be read.', 401); }
  const ALG = { RS256: ['RSA-SHA256', {}], ES256: ['SHA256', { dsaEncoding: 'ieee-p1363' }], PS256: ['RSA-SHA256', { padding: crypto.constants.RSA_PKCS1_PSS_PADDING, saltLength: 32 }] };
  if (!ALG[head.alg]) throw err(`The id_token is signed with ${head.alg}, which is not accepted.`, 401);
  const jwks = await getJson(disc.jwks_uri, fetchImpl, 'provider keys');
  let jwk = (jwks.keys || []).find((k) => k.kid === head.kid && (!k.use || k.use === 'sig'));
  if (!jwk && !head.kid && (jwks.keys || []).length === 1) jwk = jwks.keys[0];
  if (!jwk) { cache.delete(disc.jwks_uri); throw err('The id_token is signed with a key the provider does not publish.', 401); }
  const [hash, opts] = ALG[head.alg];
  const ok = crypto.verify(hash, Buffer.from(parts[0] + '.' + parts[1]), { key: crypto.createPublicKey({ key: jwk, format: 'jwk' }), ...opts }, Buffer.from(parts[2], 'base64url'));
  if (!ok) throw err('The id_token signature is not valid.', 401);
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (claims.iss !== disc.issuer) throw err('The id_token comes from another issuer.', 401);
  if (!aud.includes(clientId) || (aud.length > 1 && claims.azp && claims.azp !== clientId)) throw err('The id_token was issued for another application.', 401);
  if (!(Number(claims.exp) * 1000 > now - 60000)) throw err('The id_token has expired.', 401);
  if (claims.nbf && Number(claims.nbf) * 1000 > now + 60000) throw err('The id_token is not valid yet.', 401);
  if (claims.nonce !== nonce) throw err('The sign-in answer does not belong to this sign-in (nonce).', 401);
  return claims;
}

/** The provider sent the browser back: code -> tokens -> a checked id_token -> the user (new ones join) -> a session. */
/** @param {any} q @param {{ ip?: string, agent?: string, fetchImpl?: Function }} [o] */
async function callback({ code, state, error, errorDescription }, { ip, agent, fetchImpl = fetch } = {}) {
  const t = await auth.useToken('sso', state);
  if (!t) throw err('This sign-in has expired or was already used. Start again.', 400);
  const { orgId, nonce, verifier, next } = t.data || {};
  if (error) { await db.audit('sso_failed', { org: orgId, ip, detail: `${error}: ${String(errorDescription || '').slice(0, 200)}` }); throw err(`The provider refused the sign-in: ${String(errorDescription || error).slice(0, 200)}`, 401); }
  const r = await row(orgId);
  if (!r) throw err('Single sign-on was turned off for this workspace.', 400);
  const disc = await discovery(r.issuer, fetchImpl);
  const tr = await fetchImpl(disc.token_endpoint, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000), headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code: String(code || ''), redirect_uri: redirectUri(), client_id: r.client_id, client_secret: open(orgId, r.client_secret), code_verifier: verifier }).toString() });
  const tj = await tr.json().catch(() => ({}));
  if (!tr.ok || !tj.id_token) { await db.audit('sso_failed', { org: orgId, ip, detail: `token endpoint HTTP ${tr.status} ${tj.error || ''}` }); throw err(`The provider did not finish the sign-in${tj.error_description ? ': ' + String(tj.error_description).slice(0, 200) : ''}.`, 401); }
  let claims;
  try { claims = await verifyIdToken(tj.id_token, { disc, clientId: r.client_id, nonce, fetchImpl }); } catch (e) { await db.audit('sso_failed', { org: orgId, ip, detail: e.message }); throw e; }
  const email = auth.normEmail(claims.email || claims.preferred_username || claims.upn || '');
  if (!auth.validEmail(email)) throw err('The provider did not say which e-mail address signed in. Add the email claim to the application.', 401);
  if (claims.email_verified === false) throw err('The provider says this e-mail address is not verified.', 401);
  if (!r.domains.split(',').includes(domainOf(email))) { await db.audit('sso_failed', { org: orgId, ip, detail: 'domain not allowed: ' + email }); throw err(`${email} is not in the domains of this workspace.`, 403); }

  let u = await db.one('select * from users where email = ?', email);
  if (u && u.org_id !== orgId) throw err('This e-mail address belongs to another workspace. Contact support.', 409);
  if (u && u.disabled) throw err('This account is disabled. Contact the owner of your workspace.', 403);
  if (!u) {
    const org = await db.one('select * from orgs where id = ?', orgId);
    await db.tx(async () => {
      if ((await db.one('select count(*) n from users where org_id = ?', orgId)).n >= auth.seatsOf(org)) throw err('This workspace has no free seats. Ask its owner.', 402);
      // No password: this person signs in through the provider. The random hash cannot be matched by any password.
      const id = db.id();
      await db.run('insert into users(id,email,name,pass_salt,pass_hash,created,org_id,role,email_verified,terms_at,terms_version) values(?,?,?,?,?,?,?,?,?,?,?)',
        id, email, String(claims.name || '').slice(0, 80), crypto.randomBytes(16).toString('hex'), crypto.randomBytes(64).toString('hex'), db.now(), orgId, 'member', 1, db.now(), auth.TERMS_VERSION);
      u = await db.one('select * from users where id = ?', id);
    });
    await db.audit('sso_joined', { user: u.id, org: orgId, ip, detail: email });
  }
  await db.run('update users set last_login = ?, email_verified = 1 where id = ?', db.now(), u.id);
  await db.audit('sso_login', { user: u.id, org: orgId, ip, detail: new URL(r.issuer).host });
  return { user: u, token: await auth.makeSession(u.id, ip, agent), next: next || '/' };
}

module.exports = { callback, configure, enforced, forEmail, open, seal, setKeySource, start, verifyIdToken, view, redirectUri, _cache: cache };
