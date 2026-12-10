// @ts-check
// Tabela tras HTTP: zamiast jednego długiego łańcucha `if (req.method === … && p === …)` w server.js każdy obszar
// (CI/CD, …) rejestruje swoje trasy w osobnym pliku w routes/. Obszar ma prefiks, opcjonalny wspólny warunek
// wejścia (np. token CI), wspólną obsługę błędów i jawną decyzję, czy istnieje w Flawtrace Cloud (`hosted`).
// Brak decyzji = trasa w chmurze nie istnieje (domyślnie zabronione), więc nowa trasa nie wycieknie tam przypadkiem.
//
// Wzorce: '/api/cicd/reviews/:id' (parametr = jeden segment) albo RegExp (grupy trafiają do params jako 0, 1, …).
// Ograniczenie parametru: ':id(hex12)' — nazwy z PARAM_TYPES poniżej.
const PARAM_TYPES = { hex12: '[a-f0-9]{12}', slug40: '[A-Za-z0-9_-]{1,40}', word: '[\\w-]+', any: '[^/]+' };

function compile(pattern) {
  if (pattern instanceof RegExp) return { re: pattern, names: null };
  const names = [];
  const src = pattern.split('/').map((seg) => {
    const m = /^:(\w+)(?:\((\w+)\))?$/.exec(seg);
    if (!m) return seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    names.push(m[1]);
    const t = PARAM_TYPES[m[2] || 'any'];
    if (!t) throw new Error(`Unknown parameter type in route ${pattern}: ${m[2]}`);
    return `(${t})`;
  }).join('/');
  return { re: new RegExp(`^${src}$`), names };
}

function createRouter() {
  const areas = [];

  /**
   * Obszar tras pod jednym prefiksem. opts:
   *  - hosted: true, gdy obszar działa w Flawtrace Cloud; w przeciwnym razie odpowiada tam 403.
   *  - before(req, res, ctx): wspólny warunek; zwraca true, gdy sam już odpowiedział (np. 401).
   *  - status(e): kod HTTP dla wyjątku z trasy (domyślnie e.code || e.status || 500).
   *  - notFound: odpowiedź, gdy prefiks pasuje, a trasa nie (domyślnie 404 'Not found').
   */
  function area(prefix, opts = {}) {
    const a = { prefix: prefix.replace(/\/+$/, ''), opts, routes: [] };
    areas.push(a);
    areas.sort((x, y) => y.prefix.length - x.prefix.length); // najdłuższy prefiks wygrywa (/api/ci/hook przed /api/ci)
    const add = (method) => (pattern, handler) => { a.routes.push({ method, ...compile(pattern), pattern: String(pattern), handler }); return api; };
    const api = { get: add('GET'), post: add('POST'), put: add('PUT'), delete: add('DELETE'), all: add('*') };
    return api;
  }

  const areaFor = (p) => areas.find((a) => p === a.prefix || p.startsWith(a.prefix + '/'));

  /** Obsługuje żądanie, jeśli należy do któregoś obszaru. Zwraca true, gdy odpowiedź poszła (albo idzie). */
  async function dispatch(req, res, ctx) {
    const { p, json, hosted } = ctx;
    const a = areaFor(p);
    if (!a) return false;
    if (hosted && !a.opts.hosted) { json(res, 403, { error: 'This is not available in Flawtrace Cloud.' }); return true; }
    try {
      if (a.opts.before && await a.opts.before(req, res, ctx)) return true;
      for (const r of a.routes) {
        if (r.method !== '*' && r.method !== req.method) continue;
        const m = r.re.exec(p);
        if (!m) continue;
        const params = {};
        m.slice(1).forEach((v, i) => { params[r.names ? r.names[i] : i] = v; });
        await r.handler(req, res, Object.assign(ctx, { params, m }));
        return true;
      }
      const nf = a.opts.notFound || [404, { error: 'Not found' }];
      json(res, nf[0], nf[1]);
    } catch (e) {
      if (res.headersSent) { res.end(); return true; }
      const ok = (s) => Number.isInteger(s) && s >= 400 && s < 600;
      const status = a.opts.status ? a.opts.status(e) : [e.code, e.status].find(ok);
      json(res, ok(status) ? status : 500, { error: e.message });
    }
    return true;
  }

  /** Lista tras (do testów i do przeglądu, co istnieje w chmurze). */
  const list = () => areas.flatMap((a) => a.routes.map((r) => ({ area: a.prefix, hosted: !!a.opts.hosted, method: r.method, pattern: r.pattern })));

  return { area, dispatch, list, areaFor };
}

module.exports = { createRouter, compile };
