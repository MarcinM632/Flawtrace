// Recognises the page a bot protection shows instead of the site (Cloudflare, CloudFront, Akamai, Imperva, DataDome,
// PerimeterX). The app never answers such a check: a person does it in a browser window, or the owner of the site lets
// the test browser in (lib/ui-access.js).
const TEXT = /the request could not be satisfied|request blocked|attention required!? \| cloudflare|just a moment\.\.\.|checking your browser|verify(ing)? you are (a )?human|enable javascript and cookies to continue|access denied[\s\S]{0,80}reference #|incapsula incident|pardon our interruption|px-captcha|captcha-delivery|sorry, you have been blocked/i;
// The title of Cloudflare's challenge page follows the language of the browser.
const TITLE = /^(just a moment|attention required|cierpliwości|chwileczk|jeszcze chwil|einen moment|nur einen moment|un momento|un instant|um momento|please wait|access denied|pardon our interruption|robot check|verify you are human)\b|^(cierpliwości|chwileczkę|just a moment|un instant|un momento)/i;
// Cookies that carry a passed check, without any sign-in: what a signed-out scenario keeps of a session.
const COOKIE = /^(cf_clearance|__cf_bm|_cfuvid|CF_Authorization|aws-waf-token|datadome|_abck|ak_bmsc|bm_sz|bm_sv|bm_mi|_px\w*|incap_ses_\w+|visid_incap_\w+|nlbi_\w+|reese84)$/;

const vendor = (s) => (/cloudflare|cf-|_cf_chl|just a moment|cierpliwo|chwileczk/i.test(s) ? 'Cloudflare' : /could not be satisfied|cloudfront/i.test(s) ? 'CloudFront' : /reference #|akamai/i.test(s) ? 'Akamai' : /incapsula|imperva/i.test(s) ? 'Imperva' : /captcha-delivery|datadome/i.test(s) ? 'DataDome' : /px-captcha|perimeterx/i.test(s) ? 'PerimeterX' : '');

const isWallTitle = (t) => TITLE.test(String(t || '').trim());

/** What one page load says. Returns { by, status } or null. A 403 of the site itself is not a bot check. */
function detect({ status = 0, headers = {}, title = '', text = '', challenge = false }) {
  const h = /** @type {Record<string, string>} */ (headers || {});
  if (/challenge|block/i.test(h['cf-mitigated'] || '') || challenge) return { by: 'Cloudflare', status };
  const refused = status >= 400;
  if (refused && (isWallTitle(title) || TEXT.test(`${title}\n${String(text).slice(0, 3000)}`))) return { by: vendor(`${title}\n${text}\n${h.server || ''}`), status };
  if (isWallTitle(title) && String(text).length < 1500 && TEXT.test(`${title}\n${text}`)) return { by: vendor(`${title}\n${text}`), status };
  return null;
}

/** Runs in the page: the challenge page of Cloudflare defines this object in every language. */
const IN_PAGE = () => ({ title: document.title, text: (document.body && document.body.innerText || '').slice(0, 3000), challenge: typeof (/** @type {any} */ (window))._cf_chl_opt !== 'undefined' && !!document.querySelector('script[src*="/cdn-cgi/challenge-platform/"]') });

/** The state after signing out: only the cookies of a passed check stay. */
const checkOnly = (state) => ({ cookies: ((state && state.cookies) || []).filter((c) => COOKIE.test(c.name)), origins: [] });

module.exports = { IN_PAGE, TEXT, checkOnly, detect, isWallTitle };
