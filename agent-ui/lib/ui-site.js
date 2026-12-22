// Which addresses belong to the site under test. A public site is rarely one origin: example.com answers from
// www.example.com, its data comes from api.example.com and its sign-in may live on another domain. "The site" is the
// registrable domain (example.com, example.co.uk); on a shared host (name.github.io) it is that one name.

// Suffixes under which strangers register names. Not the whole public suffix list: country second levels are handled by
// the rule below, and these are the hosting services test environments really use.
const SHARED = new Set(['github.io', 'gitlab.io', 'vercel.app', 'netlify.app', 'herokuapp.com', 'pages.dev', 'workers.dev', 'web.app', 'firebaseapp.com',
  'azurewebsites.net', 'azurestaticapps.net', 'cloudapp.net', 'cloudfront.net', 'amazonaws.com', 'awsapprunner.com', 'amplifyapp.com', 'onrender.com', 'fly.dev', 'run.app', 'appspot.com', 'surge.sh',
  'ngrok.io', 'ngrok.app', 'ngrok-free.app', 'trycloudflare.com', 'loca.lt', 'myshopify.com', 'wordpress.com', 'blogspot.com', 'repl.co', 'replit.app', 'lovable.app', 'glitch.me',
  'waw.pl', 'krakow.pl', 'wroclaw.pl', 'poznan.pl', 'gdansk.pl', 'lodz.pl', 'katowice.pl', 'szczecin.pl']);
const SECOND = /^(com|co|net|org|gov|edu|ac|info|biz|or|ne|go|gob|gouv|mil|sch|nhs)$/;

const parse = (u) => { try { return new URL(u); } catch (_) { return null; } };
const isIp = (h) => /^\d+(\.\d+){3}$/.test(h) || h.includes(':');

/** The site of a host name: "www.shop.example.co.uk" -> "example.co.uk". An IP address or a one-word name is itself. */
function siteOfHost(host) {
  const h = String(host || '').toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!h || isIp(h)) return h;
  const p = h.split('.');
  if (p.length <= 2) return h;
  // The longest listed suffix wins; amazonaws.com and the like have regions in the name, so everything in front counts.
  for (let i = 1; i < p.length - 1; i++) if (SHARED.has(p.slice(i).join('.'))) return p.slice(i - 1).join('.') === h ? h : /amazonaws\.com$/.test(h) ? h : p.slice(i - 1).join('.');
  const n = p[p.length - 1].length === 2 && SECOND.test(p[p.length - 2]) ? 3 : 2;
  return p.slice(-n).join('.');
}
/** The site of an address, or '' when it is not http(s). */
const siteOf = (url) => { const u = parse(url); return u && /^https?:$/.test(u.protocol) ? siteOfHost(u.hostname) : ''; };
const sameSite = (a, b) => { const x = siteOf(a); return !!x && x === siteOf(b); };

const SIGN_IN_HOST = /(^|[.-])(login|log-?in|signin|sign-in|auth|auth0|sso|idp|id|identity|account|accounts|oauth|oidc|okta|onelogin|pingidentity|microsoftonline|cloudflareaccess|b2clogin|cognito|keycloak)([.-]|$)/i;
const SIGN_IN_PATH = /\/(login|log-in|signin|sign-in|oauth2?|openid|openid-connect|authorize|auth|sso|saml2?|realms|connect|idp|adfs|wsfed)(\/|\.|$)/i;
/** Does the address look like a sign-in page (its own, or an identity provider on another domain)? */
function looksLikeSignIn(url) {
  const u = parse(url);
  return !!u && /^https?:$/.test(u.protocol) && (SIGN_IN_HOST.test(u.hostname) || SIGN_IN_PATH.test(u.pathname));
}
/** Is the browser on another site, and not in the middle of a sign-in? Returns that origin, or ''. */
function strayed(page, base) {
  const u = parse(page);
  if (!u || !/^https?:$/.test(u.protocol) || !base || sameSite(page, base) || looksLikeSignIn(page)) return '';
  return u.origin;
}

module.exports = { looksLikeSignIn, sameSite, siteOf, siteOfHost, strayed };
