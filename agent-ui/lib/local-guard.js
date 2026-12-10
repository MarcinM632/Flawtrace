// @ts-check
// The local app has no login, so the browser must not be able to lend it to another site:
//  - a page on another origin could POST to http://localhost:4317 (start paid runs, change settings): checked by Origin,
//  - a page that rebinds its own name to 127.0.0.1 could read everything, keys included: checked by Host.
// /api/v1 and /api/ci/ are left out: they need the API key or a CI token and is meant to be called through a tunnel. Hosted: the gateway does this.
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);
const nameOf = (host) => { try { return new URL('http://' + host).hostname.toLowerCase(); } catch (_) { return ''; } };
const hostOfUrl = (u) => { try { return new URL(u).host.toLowerCase(); } catch (_) { return ''; } };

/** Why a request must be refused, or '' when it is fine. opts: { bind: listening address, publicUrl, allowedHosts: 'a,b' } */
function refusal(req, p, { bind = '127.0.0.1', publicUrl = '', allowedHosts = '' } = {}) {
  if (!p.startsWith('/api/') || p === '/api/v1' || p.startsWith('/api/v1/') || p.startsWith('/api/ci/')) return '';
  const host = String(req.headers.host || '').toLowerCase();
  const pub = hostOfUrl(publicUrl);
  const extra = new Set(String(allowedHosts).toLowerCase().split(',').map((s) => s.trim()).filter(Boolean));
  // Bound to a network address on purpose (QA_HOST): the names it is reached by are not known here, so only the origin check applies.
  const loopbackOnly = bind === '::1' || LOOPBACK.has(bind);
  const name = nameOf(host);
  if (loopbackOnly && !LOOPBACK.has(name) && host !== pub && !extra.has(name)) {
    return 'This address is not allowed. Open Flawtrace at http://localhost, or set QA_PUBLIC_URL or QA_ALLOWED_HOSTS.';
  }
  const origin = req.headers.origin;
  if (origin !== undefined) {
    const o = hostOfUrl(origin);
    return o && (o === host || o === pub) ? '' : 'Cross-site request refused.';
  }
  // Without an Origin: a browser still says where the request comes from. A plain link to a report (GET navigation) is
  // fine; tools such as curl send neither header and are not a browser that could be tricked.
  const site = req.headers['sec-fetch-site'];
  if (!site || site === 'same-origin' || site === 'none') return '';
  if (req.method === 'GET' && req.headers['sec-fetch-mode'] === 'navigate') return '';
  return 'Cross-site request refused.';
}

module.exports = { refusal };
