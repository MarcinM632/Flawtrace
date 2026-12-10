// @ts-check
'use strict';
// A model for a key that came without one (the five-minute setup asks only for the key). Model names change every few
// months, so none is written into the app: the provider's own list is read with the key and the newest general model
// is taken. The choice is shown to the user and can be changed in Settings > AI provider.
const VERSION = (id) => { const m = /^gpt-(\d+)(?:\.(\d+))?(?:-([a-z]+))?$/.exec(id); return m ? { major: +m[1], minor: +(m[2] || 0), tier: m[3] || '' } : null; };
// Balanced first: the setup's steps are many short questions, not the hardest work.
const TIERS = ['', 'terra', 'sol', 'astra', 'mini', 'luna'];

/** OpenAI: the newest gpt-N[.M][-tier] without a date, the plain alias or the balanced tier first. */
function pickOpenAI(ids) {
  const c = ids.map((id) => ({ id, v: VERSION(id) })).filter((x) => x.v && TIERS.includes(x.v.tier));
  c.sort((a, b) => b.v.major - a.v.major || b.v.minor - a.v.minor || TIERS.indexOf(a.v.tier) - TIERS.indexOf(b.v.tier));
  return c.length ? c[0].id : '';
}

/** Gemini: Google's own "latest Flash" alias when the key can use it, otherwise the newest stable Flash. */
function pickGemini(ids) {
  const n = ids.map((x) => x.replace(/^models\//, ''));
  if (n.includes('gemini-flash-latest')) return 'gemini-flash-latest';
  const f = n.map((id) => ({ id, m: /^gemini-(\d+)(?:\.(\d+))?-flash$/.exec(id) })).filter((x) => x.m);
  f.sort((a, b) => b.m[1] - a.m[1] || (b.m[2] || 0) - (a.m[2] || 0));
  return f.length ? f[0].id : '';
}

async function pick(provider, key, baseUrl, { fetchImpl = globalThis.fetch } = {}) {
  const base = String(baseUrl || '').replace(/\/+$/, '');
  try {
    if (provider === 'openai') {
      const r = await fetchImpl(base + '/models', { headers: { authorization: 'Bearer ' + key }, signal: AbortSignal.timeout(20000) });
      if (!r.ok) return '';
      return pickOpenAI(((await r.json()).data || []).map((m) => String(m.id)));
    }
    if (provider === 'gemini') {
      const r = await fetchImpl(base + '/models?pageSize=200', { headers: { 'x-goog-api-key': key }, signal: AbortSignal.timeout(20000) });
      if (!r.ok) return '';
      return pickGemini(((await r.json()).models || []).filter((m) => !m.supportedGenerationMethods || m.supportedGenerationMethods.includes('generateContent')).map((m) => String(m.name)));
    }
  } catch (_) { /* the test call that follows reports what is wrong with the key */ }
  return '';
}

module.exports = { pick, pickOpenAI, pickGemini };
