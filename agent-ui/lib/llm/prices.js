// What one turn of the agent loop cost, in USD, from the tokens the provider reported. Only list prices that are
// published for the model are used; for any other model (OpenAI, Gemini, a local or custom endpoint) the cost is
// unknown (null), and the run says so instead of counting $0. Prices are per million tokens, Anthropic first-party API,
// as published on 2026-11-03. Update them here when the price list changes.
const ANTHROPIC = {
  'claude-fable-5-2': { in: 8, out: 40, read: 0.2 },
  'claude-mythos-5-2': { in: 8, out: 40, read: 0.2 },
  'claude-fable-5-1': { in: 10, out: 50 },
  'claude-mythos-5-1': { in: 10, out: 50 },
  'claude-fable-5': { in: 10, out: 50 },
  'claude-opus-5-5': { in: 4, out: 20, read: 0.2 },
  'claude-opus-5': { in: 5, out: 25 },
  'claude-opus-4-8': { in: 5, out: 25 },
  'claude-opus-4-7': { in: 5, out: 25 },
  'claude-opus-4-6': { in: 5, out: 25 },
  'claude-sonnet-5-5': { in: 2, out: 10, read: 0.1 },
  'claude-sonnet-5': { in: 2, out: 10 },
  'claude-sonnet-4-6': { in: 3, out: 15 },
  'claude-haiku-5-5': { in: 0.1, out: 0.5 }, // prompts up to 100K tokens; agent turns stay below that after trimming
  'claude-haiku-4-5': { in: 1, out: 5 },
};
const WRITE = 1.25; // a 5-minute cache write costs 1.25x the input price
const READ = 0.1; // a cache read: 0.1x the input price, unless the model lists its own

/** The price row of a model, or null. A dated or suffixed id (claude-sonnet-4-6-20260101) uses its base id. */
function priceOf(provider, model) {
  if (provider !== 'anthropic') return null;
  const m = String(model || '').toLowerCase();
  if (ANTHROPIC[m]) return ANTHROPIC[m];
  const base = Object.keys(ANTHROPIC).sort((a, b) => b.length - a.length).find((k) => m.startsWith(k + '-') || m.startsWith(k + '@'));
  return base ? ANTHROPIC[base] : null;
}

/** usage: { input (all input tokens, cache reads and writes included), output, cached (reads), written (cache writes) }. */
function costOf(provider, model, usage) {
  const p = priceOf(provider, model);
  if (!p || !usage) return null;
  const read = usage.cached || 0, written = usage.written || 0;
  const fresh = Math.max(0, (usage.input || 0) - read - written);
  return (fresh * p.in + written * p.in * WRITE + read * (p.read != null ? p.read : p.in * READ) + (usage.output || 0) * p.out) / 1e6;
}

module.exports = { costOf, priceOf };
