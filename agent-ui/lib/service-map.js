// Service map: what each service of the product is and how the services depend on each other, read from the code and the
// API specifications, never from a model. It is the skeleton the product knowledge is built on:
//
//   - which services exist (every connected repository, or every package of a monorepo, plus the imported API);
//   - what kind each is: a UI (it has screens and routes), an API (it serves endpoints), both, or a worker;
//   - its UI routes, its endpoints, the entities and status/enum values it defines (the product's own words);
//   - who calls whom: docker-compose depends_on, an environment variable or URL naming another service, a UI call to a
//     path another service serves, a message topic two services share.
//
// Every item keeps the file it came from (ref), so a reader, a tester and the grounding checks of onboarding can trace it.
const fs = require('fs');
const path = require('path');

const CODE = /\.(js|jsx|mjs|cjs|ts|tsx|vue|svelte|py|go|java|kt|cs|rb|php|prisma|graphql|gql)$/i;
const CONFIG = /(^|\/)(docker-compose[\w.-]*\.ya?ml|compose\.ya?ml|\.env(\.[\w-]+)?|[\w-]*\.env|application[\w-]*\.(ya?ml|properties)|values[\w-]*\.ya?ml)$/i;
const SKIP = new Set(['node_modules', '.git', 'dist', 'build', 'target', 'out', '.next', '.nuxt', 'vendor', '__pycache__', '.venv', 'venv', 'coverage', '.idea', '.gradle', 'bin', 'obj', '.turbo', '.cache', 'public', 'static', 'assets', 'migrations']);
const TESTISH = /(^|\/)(__tests__|tests?|spec|e2e|cypress|playwright|fixtures?|mocks?|__mocks__|stories)(\/|$)|\.(test|spec|stories)\.\w+$/i;
const MANIFEST = ['package.json', 'pom.xml', 'build.gradle', 'build.gradle.kts', 'go.mod', 'pyproject.toml', 'requirements.txt', 'Gemfile', 'composer.json', 'Dockerfile'];
const UI_DEPS = /^(react|react-dom|vue|@angular\/core|svelte|next|nuxt|@remix-run\/react|solid-js|preact|@sveltejs\/kit)$/;
const API_DEPS = /^(express|fastify|koa|@nestjs\/core|hapi|@hapi\/hapi|restify|apollo-server|@apollo\/server|hono)$/;
const API_PY = /\b(fastapi|flask|django|starlette|aiohttp|sanic)\b/i;
const ACRONYM = new Set(['API', 'UI', 'URL', 'URI', 'ID', 'HTTP', 'HTTPS', 'JSON', 'XML', 'SQL', 'JWT', 'CSV', 'PDF', 'UUID', 'REST', 'CRUD', 'GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HTML', 'CSS', 'TODO', 'FIXME', 'NODE_ENV', 'PORT', 'HOST', 'DEBUG', 'LOG_LEVEL']);

const clip = (s, n) => { const t = String(s == null ? '' : s); return t.length > n ? t.slice(0, n - 1) + '…' : t; };
const rel = (root, abs) => path.relative(root, abs).split(path.sep).join('/');
/** "orders-service", "OrdersAPI", "svc_orders" -> "orders": the part of a name that identifies the service. */
const core = (name) => String(name || '').toLowerCase().replace(/.*\//, '').replace(/[^a-z0-9]+/g, '-')
  .replace(/(^|-)(service|svc|api|app|backend|frontend|server|web|ms|microservice)(?=-|$)/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
/** A path with its parameters made comparable: /orders/:id, /orders/{id} and /orders/${id} are all /orders/*. */
const normPath = (p) => {
  let s = String(p || '').trim();
  s = s.replace(/^https?:\/\/[^/]+/i, '').replace(/^\$\{[^}]*\}/, '').replace(/[?#].*$/, '');
  s = s.replace(/\$\{[^}]*\}|\{[^}]*\}|:[A-Za-z_]\w*|\[[^\]]*\]|<[^>]*>/g, '*');
  s = ('/' + s).replace(/\/+/g, '/').replace(/\/$/, '');
  s = s.split('/').map((seg) => (/^\d+$|^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(seg) ? '*' : seg)).join('/'); // a literal id is a parameter
  return s.toLowerCase() || '/';
};

/* ------------------------------------------------------------ walking ------------------------------------------------------------ */

function listFiles(root, { maxFiles = 4000, maxDepth = 8 } = {}) {
  const out = [];
  const walk = (dir, depth) => {
    if (out.length >= maxFiles || depth > maxDepth) return;
    let ents; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
    for (const e of ents.sort((a, b) => a.name.localeCompare(b.name))) {
      if (out.length >= maxFiles) return;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) { if (!SKIP.has(e.name) && !(e.name.startsWith('.') && e.name !== '.github')) walk(full, depth + 1); continue; }
      const r = rel(root, full);
      if (CODE.test(e.name) || CONFIG.test(r) || MANIFEST.includes(e.name) || /\.ya?ml$/i.test(e.name)) out.push(r);
    }
  };
  walk(root, 0);
  return out;
}
const readSmall = (file, max = 300000) => { try { if (fs.statSync(file).size > max) return null; return fs.readFileSync(file, 'utf8'); } catch (_) { return null; } };
const lineOf = (text, index) => text.slice(0, index).split('\n').length;

/** The packages of a monorepo: folders (up to two levels deep) with their own manifest. One package = the whole repo. */
function packages(root) {
  const found = [];
  const look = (dir, depth) => {
    let ents; try { ents = fs.readdirSync(path.join(root, dir), { withFileTypes: true }); } catch (_) { return; }
    for (const e of ents) {
      if (!e.isDirectory() || SKIP.has(e.name) || e.name.startsWith('.') || TESTISH.test(e.name + '/')) continue;
      const sub = dir ? dir + '/' + e.name : e.name;
      if (MANIFEST.some((m) => fs.existsSync(path.join(root, sub, m)))) found.push(sub);
      else if (depth < 1) look(sub, depth + 1);
    }
  };
  look('', 0);
  return found;
}

/* ------------------------------------------------------------ one service ------------------------------------------------------------ */

const ROUTE_RES = [
  // Express, Koa, Fastify, Hono, restify: app.get('/x'), router.post("/x")
  { re: /\b(?:app|router|server|fastify|api|route|routes|r)\.(get|post|put|patch|delete|all)\(\s*['"`](\/[^'"`\s]*)['"`]/g, m: 1, p: 2 },
  // The path goes through a function first: router.get(wrapPath('/x'), ...)
  { re: /\b(?:app|router|server|api|route|routes|r)\.(get|post|put|patch|delete|all)\(\s*[\w.]+\(\s*['"`](\/[^'"`\s]*)['"`]\s*\)\s*,/g, m: 1, p: 2 },
  // NestJS: @Get('x') with @Controller('prefix')
  { re: /@(Get|Post|Put|Patch|Delete|All)\(\s*['"`]?([^'"`)]*)['"`]?\s*\)/g, m: 1, p: 2, prefix: /@Controller\(\s*(?:\{[^}]*path:\s*)?['"`]([^'"`]*)['"`]/ },
  // Spring: @GetMapping("/x"), @RequestMapping(value = "/x", method = ...)
  { re: /@(Get|Post|Put|Patch|Delete|Request)Mapping\(\s*(?:(?:value|path)\s*=\s*)?\{?\s*"([^"]*)"/g, m: 1, p: 2, prefix: /@RequestMapping\(\s*(?:(?:value|path)\s*=\s*)?\{?\s*"([^"]*)"[^)]*\)\s*(?:@\w+(?:\([^)]*\))?\s*)*(?:public\s+)?(?:abstract\s+)?class/ },
  // Flask, FastAPI, aiohttp: @app.get('/x'), @router.post("/x"), @bp.route('/x')
  { re: /@\w+\.(get|post|put|patch|delete|route|api_route)\(\s*['"](\/[^'"]*)['"]/g, m: 1, p: 2, prefix: /APIRouter\([^)]*prefix\s*=\s*['"]([^'"]+)['"]/ },
  // Go: r.GET("/x"), e.POST("/x"), mux.HandleFunc("/x")
  { re: /\.(GET|POST|PUT|PATCH|DELETE|HandleFunc|Handle)\(\s*"(\/[^"]*)"/g, m: 1, p: 2 },
  // ASP.NET: [HttpGet("x")] with [Route("api/x")]
  { re: /\[Http(Get|Post|Put|Patch|Delete)\(\s*"([^"]*)"\s*\)\]/g, m: 1, p: 2, prefix: /\[Route\(\s*"([^"]*)"\s*\)\]/ },
];
const UI_ROUTE_RES = [
  /<Route\b[^>]*\bpath\s*=\s*\{?\s*['"`]([^'"`]+)['"`]/g, // React Router JSX
  /\bpath\s*:\s*['"`](\/?[\w\-/:*.[\]]*)['"`]\s*,[^}]{0,200}?\b(?:component|element|loadComponent|loadChildren|children|redirectTo|name|lazy|Component)\b/g, // route objects: vue-router, Angular, createBrowserRouter
];
const CALL_RES = [
  /\bfetch\(\s*[`'"]([^`'"]+)[`'"]/g,
  /\b(?:axios|http|api|client|httpClient|this\.http|request|\$http|ky|got)\s*\.\s*(?:get|post|put|patch|delete|request)\s*(?:<[^>]*>)?\(\s*[`'"]([^`'"]+)[`'"]/g,
  /\baxios\(\s*[`'"]([^`'"]+)[`'"]/g,
  /\brequests\.(?:get|post|put|patch|delete)\(\s*f?['"]([^'"]+)['"]/g,
  /\b(?:getForObject|postForObject|exchange|getForEntity|postForEntity)\(\s*"([^"]+)"/g,
  /\.uri\(\s*"([^"]+)"/g,
];
const ENV_RE = /\b([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*_(?:SERVICE_URL|SERVICE_HOST|URL|URI|HOST|ENDPOINT|BASE_URL|API_URL|ADDR|ADDRESS))\b/g;
const URL_RE = /\bhttps?:\/\/([a-z0-9][a-z0-9_-]*)(?::\d+)?(\/[^\s'"`,)]*)?/gi;
const TOPIC_RES = [/@KafkaListener\([^)]*topics?\s*=\s*\{?\s*"([^"]+)"/g, /\btopics?\s*:\s*\[?\s*['"]([\w.\-:]{3,})['"]/g, /@RabbitListener\([^)]*queues\s*=\s*\{?\s*"([^"]+)"/g, /\b(?:subscribe|consume)\(\s*['"]([\w.\-:]{3,})['"]/g];
const ENTITY_DIR = /(^|\/)(models?|entit(y|ies)|domain|schemas?|dto|types|aggregates?)(\/|$)/i;

/** Django: path() and re_path() with the prefixes of the include() calls that lead to the file, and the routers of the REST framework. */
const DJANGO = /\bdjango\.(?:urls|conf\.urls)\b|\brest_framework\b[^\n]*routers|\brouters\.\w*Router\(/;
const djangoPath = (s) => s.replace(/^\^/, '').replace(/\$$/, '').replace(/\(\?P<(\w+)>(?:[^()]|\([^()]*\))*\)/g, '{$1}').replace(/<(?:\w+:)?(\w+)>/g, '{$1}').replace(/\\/g, '');
function djangoIncludes(root, files) {
  const by = {};
  for (const f of files) {
    if (!/\.py$/.test(f)) continue;
    const text = readSmall(path.join(root, f));
    if (!text || !DJANGO.test(text)) continue;
    for (const m of text.matchAll(/\b(?:re_)?(?:path|url)\(\s*r?['"]([^'"]*)['"]\s*,\s*include\(\s*\(?\s*['"]([\w.]+)['"]/g)) by[m[2]] = { prefix: djangoPath(m[1]), from: f };
  }
  const moduleOf = (f) => Object.keys(by).find((k) => ('/' + f).endsWith('/' + k.replace(/\./g, '/') + '.py') || ('/' + f).endsWith('/' + k.replace(/\./g, '/') + '/__init__.py'));
  const prefixOf = (f, depth = 0) => { const k = moduleOf(f); return k && depth < 6 && by[k].from !== f ? prefixOf(by[k].from, depth + 1) + by[k].prefix : ''; };
  return prefixOf;
}
function djangoRoutes(text, prefix) {
  const out = [];
  const add = (p, index) => out.push({ method: 'ANY', path: ('/' + prefix + p).replace(/\/+/g, '/').replace(/(.)\/$/, '$1'), index });
  for (const m of text.matchAll(/(?<![\w.])(?:re_)?(?:path|url)\(\s*r?(['"])(.*?)\1\s*,\s*([^\n]{0,80})/g)) if (!/^include\(|^[\w.]*\burls\b/.test(m[3])) add(djangoPath(m[2]), m.index);
  for (const m of text.matchAll(/\brouter\.register\(\s*r?['"]([^'"]*)['"]/g)) { add(djangoPath(m[1]), m.index); add(djangoPath(m[1]) + '/{id}', m.index); }
  return out;
}

/** A plain Node server compares the method and the path itself: if (req.method === 'GET' && p === '/x'), p.match(/^\/x\/(\d+)$/). */
function nodeRoutes(text) {
  const out = [];
  if (!/\.method\b/.test(text)) return out;
  let index = 0;
  for (const line of text.split('\n')) {
    const ms = [...line.matchAll(/\bmethod\s*===?\s*['"](GET|POST|PUT|PATCH|DELETE)['"]/g)].map((m) => m[1]);
    if (ms.length) {
      const ps = [...line.matchAll(/\b(?:p|path|pathname|url|route)\s*===?\s*['"](\/[^'"\s]*)['"]/g)].map((m) => m[1]);
      for (const m of line.matchAll(/\.match\(\/\^((?:\\.|\[(?:\\.|[^\]\n])*\]|[^/\n[])+)\$\/\w*\)/g)) ps.push(m[1].replace(/\\\//g, '/').replace(/\((?:[^()]|\([^()]*\))*\)/g, '{id}').replace(/\\/g, ''));
      for (const p of ps) for (const method of new Set(ms)) out.push({ method, path: p, index });
    }
    index += line.length + 1;
  }
  return out;
}

/** Flask-AppBuilder: @expose("/x", methods=["GET"]) under the route_base or the resource_name of its class. */
function exposeRoutes(text) {
  const out = [];
  if (!/@expose\(/.test(text)) return out;
  const classes = [...text.matchAll(/^class\s+(\w+)\s*(?:\(([^)]*)\))?/gm)];
  classes.forEach((c, i) => {
    const start = c.index || 0, body = text.slice(start, i + 1 < classes.length ? classes[i + 1].index : undefined);
    const own = (k) => (body.match(new RegExp(`^\\s+${k}\\s*=\\s*['"]([^'"]*)['"]`, 'm')) || [])[1], name = own('resource_name');
    // Without a base of its own a view gets the name of its class in lower case, an API also /api and its version.
    const api = /Api\b/.test(c[2] || ''), base = own('route_base') !== undefined ? own('route_base') : api || name ? `/api/${own('version') || 'v1'}/${name || c[1].toLowerCase()}` : '/' + c[1].toLowerCase();
    for (const m of body.matchAll(/@expose\(\s*f?['"]([^'"]*)['"]\s*(?:,\s*methods\s*=\s*[[(]([^\])]*)[\])])?/g)) {
      const methods = [...String(m[2] || '').matchAll(/['"](\w+)['"]/g)].map((x) => x[1].toUpperCase());
      for (const method of methods.length ? methods : ['GET']) out.push({ method, path: (`${base}/${m[1]}`).replace(/<(?:\w+:)?(\w+)>/g, '{$1}').replace(/\/+/g, '/').replace(/(.)\/$/, '$1'), index: start + (m.index || 0) });
    }
  });
  return out;
}

function analyzeService(root, base, name, files) {
  /** @type {any} */
  const svc = { name, path: base || '.', kind: 'unknown', stack: [], uiRoutes: [], endpoints: [], calls: [], envRefs: [], urls: [], topics: [], entities: [], enums: [], compose: [] };
  const inBase = (f) => !base || f === base || f.startsWith(base + '/');
  const mine = files.filter(inBase);
  const seen = { ep: new Set(), ui: new Set(), call: new Set(), env: new Set(), ent: new Set(), en: new Set(), url: new Set(), topic: new Set() };
  const push = (list, key, set, item) => { if (set.has(key) || list.length >= 400) return; set.add(key); list.push(item); };
  const r = (f) => (base ? f.slice(base.length + 1) : f);

  let prefixOf = null; // read only when the service turns out to be a Django one

  // Stack from the manifests.
  const pkg = (() => { try { return JSON.parse(fs.readFileSync(path.join(root, base || '', 'package.json'), 'utf8')); } catch (_) { return null; } })();
  const deps = pkg ? Object.keys({ ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) }) : [];
  let ui = deps.some((d) => UI_DEPS.test(d)); let apiSide = deps.some((d) => API_DEPS.test(d));
  svc.stack.push(...deps.filter((d) => UI_DEPS.test(d) || API_DEPS.test(d)));
  for (const m of ['pyproject.toml', 'requirements.txt']) { const t = readSmall(path.join(root, base || '', m)); const hit = t && t.match(API_PY); if (hit) { apiSide = true; svc.stack.push(hit[1].toLowerCase()); } }
  { const t = readSmall(path.join(root, base || '', 'composer.json')); const hit = t && t.match(/laravel\/framework|symfony\/framework-bundle|slim\/slim|laminas/i); if (hit) { apiSide = true; svc.stack.push(hit[0].split('/')[0].toLowerCase()); } }
  for (const m of ['pom.xml', 'build.gradle', 'build.gradle.kts']) { const t = readSmall(path.join(root, base || '', m)); if (t && /spring-boot|quarkus|micronaut|ktor/i.test(t)) { apiSide = true; svc.stack.push((t.match(/spring-boot|quarkus|micronaut|ktor/i) || [''])[0].toLowerCase()); } }
  if (pkg && pkg.description) svc.description = clip(pkg.description, 200);

  for (const f of mine) {
    if (TESTISH.test(f)) continue;
    const text = readSmall(path.join(root, f));
    if (text == null) continue;
    const ref = (i) => `${f}:${lineOf(text, i)}`;
    if (CODE.test(f)) {
      // Endpoints the service serves.
      for (const R of ROUTE_RES) {
        R.re.lastIndex = 0;
        const pre = R.prefix ? ((text.match(R.prefix) || [])[1] || '') : '';
        for (const m of text.matchAll(R.re)) {
          let method = m[R.m].toUpperCase(); if (/HANDLE|ROUTE|REQUEST|API_ROUTE|ALL/.test(method)) method = 'ANY';
          const p = ('/' + [pre, m[R.p]].filter(Boolean).join('/')).replace(/\/+/g, '/').replace(/(.)\/$/, '$1');
          if (/\.(js|css|png|svg|ico|html)$/.test(p)) continue;
          push(svc.endpoints, method + ' ' + normPath(p), seen.ep, { method, path: p, ref: ref(m.index) });
        }
      }
      if (/\.py$/.test(f) && DJANGO.test(text)) { prefixOf = prefixOf || djangoIncludes(root, mine); for (const e of djangoRoutes(text, prefixOf(f))) push(svc.endpoints, e.method + ' ' + normPath(e.path), seen.ep, { method: e.method, path: e.path, ref: ref(e.index) }); }
      if (/\.py$/.test(f)) for (const e of exposeRoutes(text)) push(svc.endpoints, e.method + ' ' + normPath(e.path), seen.ep, { method: e.method, path: e.path, ref: ref(e.index) });
      if (/\.[cm]?[jt]s$/.test(f)) for (const e of nodeRoutes(text)) push(svc.endpoints, e.method + ' ' + normPath(e.path), seen.ep, { method: e.method, path: e.path, ref: ref(e.index) });
      if (/\.php$/.test(f) && /Route::/.test(text)) for (const e of laravelRoutes(text, /(^|\/)routes\/api\.php$/.test(f) ? '/api' : '')) push(svc.endpoints, e.method + ' ' + normPath(e.path), seen.ep, { method: e.method, path: e.path, ref: ref(e.index) });
      for (const m of text.matchAll(/#\[Route\(\s*['"]([^'"]+)['"](?:[^\]]*methods:\s*\[\s*['"](\w+)['"])?/g)) push(svc.endpoints, (m[2] || 'ANY').toUpperCase() + ' ' + normPath(m[1]), seen.ep, { method: (m[2] || 'ANY').toUpperCase(), path: m[1], ref: ref(m.index) }); // Symfony
      // UI routes: router config, JSX routes and file-based routing (Next.js, Nuxt, SvelteKit, Remix).
      for (const re of UI_ROUTE_RES) for (const m of text.matchAll(re)) { const p = m[1].startsWith('/') ? m[1] : '/' + m[1]; if (p.length < 60 && !/\.\w{2,4}$/.test(p)) push(svc.uiRoutes, normPath(p), seen.ui, { path: p, ref: ref(m.index) }); }
      const fr = fileRoute(r(f));
      if (fr) { ui = true; push(svc.uiRoutes, normPath(fr), seen.ui, { path: fr, ref: f }); }
      // Calls out of the service.
      const vars = fileVars(text);
      const call = (u, index) => { if (!u || !u.includes('/') || /^(\.|#|mailto:|data:)/.test(u) || /\.(css|svg|png|json|html)$/.test(u)) return; push(svc.calls, normPath(u) + '|' + u, seen.call, { target: u, path: normPath(u), ref: ref(index) }); };
      for (const re of CALL_RES) for (const m of text.matchAll(re)) call(resolve(m[1], vars, true), m.index);
      // A call whose address is built from a variable: this.http.get(`${this.apiURL}/${id}`), get(this.base + '/x'), query(this.apiURL)
      for (const m of text.matchAll(/\.\s*(?:get|post|put|patch|delete|request|query|head)\s*(?:<(?:[^<>()]|<[^<>]*>)*>)?\(\s*((?:this\.)?\w+(?:\s*\+\s*(?:['"`][^'"`]*['"`]|(?:this\.)?\w+))*|`[^`]*\$\{[^`]*`)\s*[,)]/g)) {
        const expr = m[1]; if (!/url|uri|endpoint|api|base|path|resource/i.test(expr)) continue;
        call(resolve(expr, vars, false), m.index);
      }
      // Entities and enums: the product's own words.
      entities(text, f).forEach((e) => push(svc.entities, e.name, seen.ent, { name: e.name, ref: ref(e.index) }));
      enums(text).forEach((e) => push(svc.enums, e.name + '|' + e.values.join(','), seen.en, { name: e.name, values: e.values, ref: ref(e.index) }));
      for (const re of TOPIC_RES) for (const m of text.matchAll(re)) push(svc.topics, m[1], seen.topic, { name: m[1], ref: ref(m.index) });
    }
    if (CODE.test(f) || CONFIG.test(f)) {
      for (const m of text.matchAll(ENV_RE)) if (!ACRONYM.has(m[1])) push(svc.envRefs, m[1], seen.env, { name: m[1], ref: ref(m.index) });
      for (const m of text.matchAll(URL_RE)) { const host = m[1].toLowerCase(); if (/^(localhost|127|www|example|schemas|json-schema|github|gitlab|npmjs|registry|fonts|cdn)/.test(host) || host.includes('.')) continue; push(svc.urls, host + (m[2] || ''), seen.url, { host, path: m[2] || '', ref: ref(m.index) }); }
    }
    if (/(^|\/)(docker-)?compose[\w.-]*\.ya?ml$/i.test(f)) svc.compose.push(...compose(text, f));
    if (/\.prisma$/.test(f)) prisma(text).forEach((e) => (e.values ? push(svc.enums, e.name + '|' + e.values.join(','), seen.en, { name: e.name, values: e.values, ref: ref(e.index) }) : push(svc.entities, e.name, seen.ent, { name: e.name, ref: ref(e.index) })));
  }
  if (svc.endpoints.length) apiSide = true;
  if (svc.uiRoutes.length >= 2 && !apiSide) ui = true;
  svc.kind = ui && apiSide ? 'ui+api' : ui ? 'ui' : apiSide ? 'api' : (svc.topics.length ? 'worker' : 'unknown');
  svc.stack = [...new Set(svc.stack)];
  return svc;
}

/** String constants of a file: const API = '/api', private readonly apiURL = `${environment.apiUrl}/products`. */
function fileVars(text) {
  const v = {};
  for (const m of text.matchAll(/(?:^|[\s;{(,])(?:(?:export|const|let|var|readonly|private|public|protected|static|final)\s+)*(\w+)\s*(?::\s*[\w<>[\]|]+\s*)?=\s*(['"`])((?:(?!\2)[^\n])*)\2/g)) if (!(m[1] in v)) v[m[1]] = m[3];
  return v;
}
/** An address expression with its variables filled in: `${this.apiURL}/${id}` -> "${environment.apiUrl}/products/${id}". */
function resolve(expr, vars, literal) {
  const sub = (s) => s.replace(/\$\{\s*(?:this\.)?(\w+)\s*\}/g, (all, k) => (k in vars ? vars[k] : all));
  if (literal) return sub(String(expr));
  const parts = String(expr).split('+').map((x) => x.trim()).filter(Boolean);
  return parts.map((p) => { const q = /^(['"`])([\s\S]*)\1$/.exec(p); if (q) return sub(q[2]); const k = p.replace(/^this\./, ''); return k in vars ? sub(vars[k]) : '${' + k + '}'; }).join('');
}

/** Laravel routes, with the prefixes of the groups they sit in and the constants used as paths. */
function laravelRoutes(text, base) {
  const consts = {};
  for (const m of text.matchAll(/define\(\s*['"](\w+)['"]\s*,\s*['"]([^'"]*)['"]\s*\)/g)) consts[m[1]] = m[2];
  const val = (raw) => { const q = /^['"]([^'"]*)['"]$/.exec(raw.trim()); return q ? q[1] : (consts[raw.trim()] != null ? consts[raw.trim()] : null); };
  const out = []; const stack = []; let depth = 0, pos = 0;
  const re = /->prefix\(\s*['"]([^'"]*)['"]\s*\)[^;{]*?->group\(\s*function[^{]*\{|Route::prefix\(\s*['"]([^'"]*)['"]\s*\)[^;{]*?->group\(\s*function[^{]*\{|Route::group\(\s*\[[^\]]*['"]prefix['"]\s*=>\s*['"]([^'"]*)['"][^\]]*\]\s*,\s*function[^{]*\{|Route::(get|post|put|patch|delete|any|options)\(\s*([^,]+),|Route::match\(\s*\[([^\]]*)\]\s*,\s*([^,]+),|Route::(?:api)?[Rr]esource\(\s*['"]([^'"]+)['"]/g;
  for (const m of text.matchAll(re)) {
    for (const ch of text.slice(pos, m.index)) { if (ch === '{') depth++; else if (ch === '}') { depth--; while (stack.length && stack[stack.length - 1].depth > depth) stack.pop(); } }
    pos = m.index + m[0].length;
    const prefix = () => [base, ...stack.map((x) => x.prefix)].filter(Boolean).join('/');
    const join = (p) => ('/' + [prefix(), p].filter(Boolean).join('/')).replace(/\/+/g, '/').replace(/(.)\/$/, '$1');
    if (m[1] != null || m[2] != null || m[3] != null) { depth++; stack.push({ prefix: m[1] ?? m[2] ?? m[3], depth }); continue; }
    if (m[4]) { if (m[4] === 'options') continue; const p = val(m[5]); if (p != null) out.push({ method: m[4] === 'any' ? 'ANY' : m[4].toUpperCase(), path: join(p), index: m.index }); continue; }
    if (m[6] != null) { const p = val(m[7]); const meth = (m[6].match(/\w+/g) || []).filter((x) => !/options/i.test(x)); if (p != null) for (const x of meth) out.push({ method: x.toUpperCase(), path: join(p), index: m.index }); continue; }
    if (m[8]) { const b = join(m[8]); const one = b + '/{id}'; for (const [mm, pp] of [['GET', b], ['POST', b], ['GET', one], ['PUT', one], ['DELETE', one]]) out.push({ method: mm, path: pp, index: m.index }); }
  }
  return out;
}

/** "pages/orders/[id].tsx" -> "/orders/[id]"; "app/orders/page.tsx" -> "/orders"; "src/routes/orders/+page.svelte" -> "/orders". */
function fileRoute(f) {
  let m = /(?:^|\/)(?:src\/)?pages\/(.+)\.(?:jsx?|tsx?|vue)$/.exec(f);
  if (m && !/^(_app|_document|_error|api\/)/.test(m[1])) return '/' + m[1].replace(/(^|\/)index$/, '').replace(/\/$/, '');
  m = /(?:^|\/)(?:src\/)?app\/(.*?)\/?page\.(?:jsx?|tsx?)$/.exec(f);
  if (m) return '/' + m[1].replace(/\([^)]*\)\/?/g, '').replace(/\/$/, '');
  m = /(?:^|\/)src\/routes\/(.*?)\/?\+page\.svelte$/.exec(f);
  if (m) return '/' + m[1];
  m = /(?:^|\/)app\/routes\/(.+)\.(?:jsx?|tsx?)$/.exec(f);
  if (m) return '/' + m[1].replace(/\./g, '/').replace(/(^|\/)_index$/, '').replace(/\$(\w+)/g, ':$1');
  return '';
}

function entities(text, file) {
  const out = [];
  const add = (name, index) => { if (name && /^[A-Z][A-Za-z0-9]{2,40}$/.test(name) && !/(Controller|Service|Module|Repository|Router|Handler|Test|Spec|Props|State|Config|Factory|Mapper|Util|Utils|Helper|Exception|Error|Request|Response|Dto|DTO|Impl|Provider|Component|Page|View|Hook|Store|Slice|Context|Client|Api)$/.test(name)) out.push({ name, index }); };
  for (const m of text.matchAll(/@Entity\b[\s\S]{0,300}?\bclass\s+(\w+)/g)) add(m[1], m.index);
  for (const m of text.matchAll(/\bclass\s+(\w+)\s*\(\s*(?:models\.Model|Base|BaseModel|db\.Model|SQLModel|Document)\b/g)) add(m[1], m.index);
  for (const m of text.matchAll(/\b(?:mongoose\.)?model\(\s*['"](\w+)['"]/g)) add(m[1], m.index);
  for (const m of text.matchAll(/@Table\(\s*\{?[^)]*\)\s*(?:export\s+)?class\s+(\w+)/g)) add(m[1], m.index);
  if (ENTITY_DIR.test(file)) for (const m of text.matchAll(/^\s*(?:export\s+)?(?:public\s+)?(?:data\s+|abstract\s+|sealed\s+)?(?:class|interface|record|type)\s+(\w+)/gm)) add(m[1], m.index);
  return out;
}

function enums(text) {
  const out = [];
  const vals = (s) => [...new Set(String(s).split(/[,\n|]/).map((x) => x.replace(/\/\/.*$|\/\*.*?\*\//g, '').replace(/=.*$|\(.*$/, '').replace(/['"`\s;]/g, '')).filter((x) => /^[A-Za-z_][\w-]{0,40}$/.test(x)))].slice(0, 40);
  const add = (name, list, index) => { const v = vals(list); if (v.length >= 2) out.push({ name, values: v, index }); };
  for (const m of text.matchAll(/\benum\s+(?:class\s+)?(\w+)\s*(?::\s*\w+\s*)?\{([^}]*)\}/g)) add(m[1], m[2].split(';')[0], m.index); // TS, Java, Kotlin, C#
  for (const m of text.matchAll(/\btype\s+(\w+)\s*=\s*((?:\s*\|?\s*['"][^'"]+['"]){2,})/g)) add(m[1], m[2], m.index); // TS string unions
  for (const m of text.matchAll(/\b(?:const|let|var)?\s*(\w+)\s*=\s*z\.enum\(\s*\[([^\]]+)\]/g)) add(m[1], m[2], m.index); // zod
  for (const m of text.matchAll(/^class\s+(\w+)\s*\(\s*(?:str\s*,\s*)?(?:Enum|IntEnum|StrEnum|TextChoices|IntegerChoices)\s*\)\s*:\s*\n((?:[ \t]+\w+\s*=.*\n?)+)/gm)) add(m[1], m[2].split('\n').map((l) => l.trim().split('=')[0]).join(','), m.index); // Python
  for (const m of text.matchAll(/\b(?:export\s+)?const\s+([A-Z][A-Za-z0-9_]*(?:STATUS|STATE|TYPE|ROLE|Status|State|Type|Role)S?)\s*=\s*(?:Object\.freeze\()?\{([^}]*)\}/g)) add(m[1], m[2].split(',').map((p) => p.split(':')[0]).join(','), m.index); // JS constant maps
  return out;
}

function prisma(text) {
  const out = [];
  for (const m of text.matchAll(/^model\s+(\w+)\s*\{/gm)) out.push({ name: m[1], index: m.index });
  for (const m of text.matchAll(/^enum\s+(\w+)\s*\{([^}]*)\}/gm)) out.push({ name: m[1], values: m[2].split(/\s+/).filter((x) => /^\w+$/.test(x)), index: m.index });
  return out;
}

/** The services of a docker-compose file and what each depends on (a small indentation reader, enough for compose). */
function compose(text, file) {
  const out = []; const lines = text.split('\n');
  let inServices = false, svcIndent = -1, cur = null, inDeps = false, depsIndent = -1;
  lines.forEach((raw, i) => {
    const line = raw.replace(/\s+#.*$/, ''); if (!line.trim()) return;
    const ind = line.length - line.trimStart().length; const t = line.trim();
    if (ind === 0) { inServices = /^services\s*:/.test(t); cur = null; inDeps = false; return; }
    if (!inServices) return;
    if (svcIndent < 0) svcIndent = ind;
    if (ind === svcIndent && /^[\w.-]+\s*:\s*$/.test(t)) { cur = { service: t.replace(/\s*:.*$/, ''), dependsOn: [], ref: `${file}:${i + 1}` }; out.push(cur); inDeps = false; return; }
    if (!cur) return;
    if (/^depends_on\s*:/.test(t)) { inDeps = true; depsIndent = ind; const inline = /\[([^\]]*)\]/.exec(t); if (inline) { cur.dependsOn.push(...inline[1].split(',').map((x) => x.trim().replace(/['"]/g, '')).filter(Boolean)); inDeps = false; } return; }
    if (inDeps && ind > depsIndent) { const m = /^-\s*['"]?([\w.-]+)['"]?\s*$/.exec(t) || /^['"]?([\w.-]+)['"]?\s*:\s*$/.exec(t); if (m) cur.dependsOn.push(m[1]); return; }
    if (ind <= depsIndent) inDeps = false;
  });
  return out;
}

/* ------------------------------------------------------------ the API specification ------------------------------------------------------------ */

/** Entities and enum values from imported OpenAPI files: components.schemas names, and the enums of their properties. */
function apiVocabulary(specsDir) {
  const entities = [], enumsOut = [];
  let files = []; try { files = fs.readdirSync(specsDir).filter((f) => f.endsWith('.json') && f !== 'sources.json'); } catch (_) { return { entities, enums: enumsOut }; }
  for (const f of files) {
    let doc; try { doc = JSON.parse(fs.readFileSync(path.join(specsDir, f), 'utf8')); } catch (_) { continue; }
    const schemas = (doc.components && doc.components.schemas) || doc.definitions || {};
    for (const [name, s] of Object.entries(schemas).slice(0, 300)) {
      if (s && s.enum) { enumsOut.push({ name, values: s.enum.slice(0, 40).map(String), ref: `${f}#/schemas/${name}` }); continue; }
      entities.push({ name, ref: `${f}#/schemas/${name}` });
      for (const [prop, p] of Object.entries((s && s.properties) || {})) if (p && Array.isArray(p.enum)) enumsOut.push({ name: `${name}.${prop}`, values: p.enum.slice(0, 40).map(String), ref: `${f}#/schemas/${name}` });
    }
  }
  return { entities, enums: enumsOut };
}

/* ------------------------------------------------------------ the whole map ------------------------------------------------------------ */

/**
 * build({ repos:[{name, path}], api?:{ title, endpoints:[{method,path}] }, specsDir? })
 * -> { services:[...], edges:[{from,to,via,detail,refs:[]}], shared:[{term,services:[]}], vocabulary:[{term,kind,services,refs}] }
 */
function build({ repos = [], api = null, specsDir = '' } = {}) {
  const services = [];
  for (const r of repos) {
    if (!r || !r.path) continue;
    const files = listFiles(r.path);
    const pk = packages(r.path);
    if (pk.length >= 2) {
      for (const p of pk) services.push({ repo: r.name, ...analyzeService(r.path, p, `${r.name}/${p}`, files) });
      // The root can be an application of its own next to its packages (a Python API with frontend/ and docs/).
      const own = files.filter((f) => !pk.some((p) => f.startsWith(p + '/')));
      if (own.some((f) => CODE.test(f) && !TESTISH.test(f))) {
        const rootApp = analyzeService(r.path, '', r.name, own);
        if (rootApp.endpoints.length || rootApp.uiRoutes.length || rootApp.entities.length) services.push({ repo: r.name, ...rootApp });
      }
      // Compose files at the root still describe how the packages run together.
      const rootCompose = files.filter((f) => !f.includes('/') && /compose[\w.-]*\.ya?ml$/i.test(f));
      const rootSvc = rootCompose.length ? rootCompose.flatMap((f) => compose(readSmall(path.join(r.path, f)) || '', f)) : [];
      if (rootSvc.length) services[services.length - 1].compose.push(...rootSvc);
    } else services.push({ repo: r.name, ...analyzeService(r.path, '', r.name, files) });
  }
  if (api && (api.endpoints || []).length) {
    const voc = specsDir ? apiVocabulary(specsDir) : { entities: [], enums: [] };
    services.push({ repo: '', name: 'api', title: api.title || 'API', path: '', kind: 'api', stack: ['openapi'], uiRoutes: [], endpoints: api.endpoints.slice(0, 600).map((e) => ({ method: e.method, path: e.path, ref: 'openapi' })), calls: [], envRefs: [], urls: [], topics: [], entities: voc.entities, enums: voc.enums, compose: [] });
  }

  // The imported API is the same thing as a repository that serves most of its endpoints: say so instead of listing it twice.
  const apiSvc = services.find((s) => s.name === 'api' && s.stack.includes('openapi'));
  if (apiSvc) {
    const want = new Set(apiSvc.endpoints.map((e) => normPath(e.path)));
    let best = null;
    for (const s of services) {
      if (s === apiSvc || !s.endpoints.length) continue;
      const hit = s.endpoints.filter((e) => want.has(normPath(e.path)) || want.has(normPath(e.path).replace(/^\/api(\/v\d+)?/, ''))).length;
      if (hit >= Math.max(2, want.size * 0.4) && (!best || hit > best.hit)) best = { s, hit };
    }
    if (best) apiSvc.sameAs = best.s.name;
  }

  const edges = relations(services);
  const vocabulary = vocabularyOf(services);
  const shared = vocabulary.filter((v) => v.kind === 'entity' && v.services.length > 1).map((v) => ({ term: v.term, services: v.services }));
  return { builtAt: Date.now(), services, edges, shared, sameValues: sameValues(services, edges), vocabulary };
}

/** The same set of values under different names in two services that talk to each other (UI OrderState = API
 *  InvoiceStatus): one concept, two words. Exactly where testers and agents mix things up, so it is spelled out. */
function sameValues(services, edges) {
  const linked = (a, b) => edges.some((e) => (e.from === a && e.to === b) || (e.from === b && e.to === a));
  const out = []; const seen = new Set();
  const key = (e) => e.values.map((v) => v.toLowerCase()).sort().join('|');
  for (const a of services) for (const ea of a.enums) {
    if (ea.values.length < 3) continue;
    for (const b of services) {
      if (b === a || !linked(a.name, b.name)) continue;
      for (const eb of b.enums) {
        if (key(ea) !== key(eb) || ea.name === eb.name) continue;
        const k = [a.name + ':' + ea.name, b.name + ':' + eb.name].sort().join('=');
        if (seen.has(k)) continue; seen.add(k);
        out.push({ a: { service: a.name, name: ea.name, ref: ea.ref }, b: { service: b.name, name: eb.name, ref: eb.ref }, values: ea.values });
      }
    }
  }
  return out;
}

function relations(services) {
  const edges = new Map();
  const add = (from, to, via, detail, ref) => {
    if (!from || !to || from === to) return;
    const k = `${from}>${to}>${via}`;
    const e = edges.get(k) || { from, to, via, details: [], refs: [] };
    if (detail && !e.details.includes(detail) && e.details.length < 12) e.details.push(detail);
    if (ref && !e.refs.includes(ref) && e.refs.length < 6) e.refs.push(ref);
    edges.set(k, e);
  };
  // Names a service is known by: its own name, the core of it, and its compose service names.
  const alias = new Map();
  for (const s of services) {
    const names = new Set([s.name, s.name.split('/').pop(), core(s.name), s.repo, core(s.repo)].filter((x) => x && x.length >= 2));
    for (const c of s.compose) if (core(c.service) === core(s.name) || core(c.service) === core(s.name.split('/').pop())) names.add(c.service);
    alias.set(s.name, names);
  }
  const byName = (word) => {
    const w = String(word || '').toLowerCase(); const c = core(w);
    const hits = services.filter((s) => [...alias.get(s.name)].some((a) => a.toLowerCase() === w || (c.length >= 3 && core(a) === c)));
    return hits.length === 1 ? hits[0] : null;
  };
  for (const s of services) {
    // docker-compose: a service of this repo depends on another one.
    for (const c of s.compose) {
      const from = byName(c.service) || (core(c.service) === core(s.name.split('/').pop()) ? s : null);
      for (const d of c.dependsOn) { const to = byName(d); if (from && to) add(from.name, to.name, 'compose', `${c.service} depends on ${d}`, c.ref); }
    }
    // An environment variable or URL that names another service: ORDERS_SERVICE_URL, http://orders:8080/...
    for (const e of s.envRefs) { const word = e.name.replace(/_(SERVICE_URL|SERVICE_HOST|URL|URI|HOST|ENDPOINT|BASE_URL|API_URL|ADDR|ADDRESS)$/, '').toLowerCase().replace(/_/g, '-'); const to = byName(word); if (to) add(s.name, to.name, 'config', e.name, e.ref); }
    for (const u of s.urls) { const to = byName(u.host); if (to) add(s.name, to.name, 'url', `http://${u.host}${u.path}`, u.ref); }
    // A call to a path that another service serves (a UI calling its backend).
    for (const c of s.calls) {
      const p = c.path; if (!p || p === '/') continue;
      const variants = [p, p.replace(/^\/api(\/v\d+)?/, ''), '/api' + p];
      const owners = services.filter((o) => o !== s && o.endpoints.some((e) => variants.includes(normPath(e.path))));
      const real = owners.filter((o) => !o.sameAs);
      let pick = real.length === 1 ? real[0] : owners.length === 1 ? owners[0] : null;
      if (!pick && real.length > 1) { // several serve it: the nearest one in the same repository (sprint5/UI -> sprint5/API)
        const near = (o) => { if (o.repo !== s.repo) return -1; const a = String(s.path).split('/'), b = String(o.path).split('/'); let i = 0; while (i < a.length && i < b.length && a[i] === b[i]) i++; return i; };
        const best = Math.max(...real.map(near)); const top = real.filter((o) => near(o) === best);
        if (best > 0 && top.length === 1) pick = top[0];
      }
      if (pick) add(s.name, pick.name, 'http', c.target.replace(/\$\{[^}]*\}/g, '…'), c.ref);
    }
    // A message topic another service also uses.
    for (const t of s.topics) for (const o of services) if (o !== s && o.topics.some((x) => x.name === t.name) && s.name < o.name) add(s.name, o.name, 'topic', t.name, t.ref);
  }
  return [...edges.values()].map((e) => ({ from: e.from, to: e.to, via: e.via, detail: e.details.join('; '), refs: e.refs }));
}

function vocabularyOf(services) {
  const m = new Map();
  const add = (term, kind, svc, ref) => {
    const k = kind + '|' + term.toLowerCase();
    const v = m.get(k) || { term, kind, services: [], refs: [] };
    if (!v.services.includes(svc)) v.services.push(svc);
    if (ref && v.refs.length < 4) v.refs.push(ref);
    m.set(k, v);
  };
  for (const s of services) {
    for (const e of s.entities) add(e.name, 'entity', s.name, e.ref);
    for (const e of s.enums) { add(e.name, 'enum', s.name, e.ref); for (const val of e.values) add(val, 'value', s.name, e.ref); }
  }
  return [...m.values()].sort((a, b) => a.term.localeCompare(b.term));
}

/** Every name the code and the specification use: entities, enums and their values, route and endpoint paths. */
function knownNames(map) {
  const out = new Set();
  for (const v of (map && map.vocabulary) || []) out.add(v.term.toLowerCase());
  for (const s of (map && map.services) || []) {
    out.add(s.name.toLowerCase()); out.add(s.name.split('/').pop().toLowerCase());
    for (const e of s.endpoints) out.add(normPath(e.path));
    for (const r of s.uiRoutes) out.add(normPath(r.path));
    for (const e of s.envRefs) out.add(e.name.toLowerCase());
    for (const t of s.topics) out.add(t.name.toLowerCase());
  }
  return out;
}

const KIND_LABEL = { ui: 'UI', api: 'API', 'ui+api': 'UI and API', worker: 'worker', unknown: 'not recognised' };

/** The map as Markdown: what the agents and the onboarding model read. Deterministic, so it can be diffed. */
function renderMarkdown(map, { limit = 40 } = {}) {
  const out = ['# Service map', '', '> Read from the code and the API specifications, not written by a model. Every item names the file it comes from.', ''];
  if (!map.services.length) return out.concat('_No repository or API specification is connected yet._').join('\n');
  out.push('## Services', '', '| Service | Kind | Stack | UI routes | Endpoints | Entities | Status sets |', '|---|---|---|---|---|---|---|');
  for (const s of map.services) out.push(`| ${s.name}${s.sameAs ? ` (= ${s.sameAs})` : ''} | ${KIND_LABEL[s.kind] || s.kind} | ${s.stack.join(', ') || '-'} | ${s.uiRoutes.length} | ${s.endpoints.length} | ${s.entities.length} | ${s.enums.length} |`);
  out.push('', '## How the services depend on each other', '');
  if (map.edges.length) for (const e of map.edges) out.push(`- **${e.from}** → **${e.to}** (${e.via}): ${clip(e.detail, 220)}${e.refs.length ? ` _(${e.refs.slice(0, 2).join(', ')})_` : ''}`);
  else out.push('_No dependency between the services was found in the code. Do not assume one._');
  if ((map.sameValues || []).length) { out.push('', '## One concept, two names', '', '_The same values under different names in services that talk to each other. Treat them as one thing and say which name you mean._', ''); for (const x of map.sameValues.slice(0, 40)) out.push(`- \`${x.a.name}\` in ${x.a.service} = \`${x.b.name}\` in ${x.b.service}: ${x.values.map((v) => '`' + v + '`').join(', ')}`); }
  if (map.shared.length) { out.push('', '## Concepts defined in more than one service', '', '_The same name in two services may not mean the same thing. Check which service a task is about._', ''); for (const x of map.shared.slice(0, 60)) out.push(`- \`${x.term}\`: ${x.services.join(', ')}`); }
  for (const s of map.services) {
    out.push('', `## ${s.name}`, '');
    if (s.title && s.title !== s.name) out.push(`Title: ${s.title}`);
    if (s.description) out.push(`Description from its manifest: ${s.description}`);
    if (s.sameAs) out.push(`The imported API specification describes the service **${s.sameAs}**.`);
    out.push(`Kind: ${KIND_LABEL[s.kind] || s.kind}${s.path && s.path !== '.' ? `, folder \`${s.path}\`` : ''}${s.repo ? `, repository ${s.repo}` : ''}.`, '');
    if (s.uiRoutes.length) { out.push('**Screens (UI routes)**', ''); for (const r of s.uiRoutes.slice(0, limit)) out.push(`- \`${r.path}\` _(${r.ref})_`); if (s.uiRoutes.length > limit) out.push(`- … ${s.uiRoutes.length - limit} more`); out.push(''); }
    if (s.endpoints.length) { out.push('**Endpoints**', ''); for (const e of s.endpoints.slice(0, limit)) out.push(`- \`${e.method} ${e.path}\`${e.ref !== 'openapi' ? ` _(${e.ref})_` : ''}`); if (s.endpoints.length > limit) out.push(`- … ${s.endpoints.length - limit} more`); out.push(''); }
    if (s.entities.length) out.push('**Entities**: ' + s.entities.slice(0, 80).map((e) => '`' + e.name + '`').join(', '), '');
    if (s.enums.length) { out.push('**Statuses and other fixed values**', ''); for (const e of s.enums.slice(0, limit)) out.push(`- \`${e.name}\`: ${e.values.map((v) => '`' + v + '`').join(', ')} _(${e.ref})_`); out.push(''); }
    const outbound = map.edges.filter((e) => e.from === s.name).map((e) => `${e.to} (${e.via})`);
    const inbound = map.edges.filter((e) => e.to === s.name).map((e) => `${e.from} (${e.via})`);
    if (outbound.length || inbound.length) out.push(`Uses: ${outbound.join(', ') || 'nothing found'}. Used by: ${inbound.join(', ') || 'nothing found'}.`);
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n') + '\n';
}

/** A few lines for the agent's brief: the services, their kind and who calls whom. */
function briefLines(map, max = 12) {
  if (!map || !map.services || !map.services.length) return [];
  const rows = map.services.slice(0, max).map((s) => {
    const uses = map.edges.filter((e) => e.from === s.name).map((e) => e.to);
    return `${s.name} (${KIND_LABEL[s.kind] || s.kind}${s.uiRoutes.length ? `, ${s.uiRoutes.length} screens` : ''}${s.endpoints.length ? `, ${s.endpoints.length} endpoints` : ''})${s.sameAs ? ` = ${s.sameAs}` : ''}${uses.length ? ' → uses ' + [...new Set(uses)].join(', ') : ''}`;
  });
  for (const x of (map.sameValues || []).slice(0, 6)) rows.push(`same concept, two names: ${x.a.name} in ${x.a.service} = ${x.b.name} in ${x.b.service}`);
  return rows;
}

/** Which service a piece of text is about: the single service whose name it mentions (null when none or several). */
function serviceOf(text, map) {
  const t = ' ' + String(text || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ') + ' ';
  const hits = new Set();
  for (const s of (map && map.services) || []) {
    const names = [s.name.split('/').pop(), core(s.name)].filter((n) => n && n.length >= 3 && !/^(api|app|web|ui|core)$/.test(n));
    if (names.some((n) => t.includes(' ' + n.replace(/[^a-z0-9]+/g, ' ') + ' '))) hits.add(s.name);
  }
  return hits.size === 1 ? [...hits][0] : null;
}

/**
 * What a change reaches, from the map: the services whose files changed, the endpoints and screens defined in those
 * files, and the services that depend on them (callers, two steps out). No model: paths and the map's own edges.
 * changed: paths relative to a repository root (git diff --name-only). repo: that repository's name in Sources, to
 * tell apart services of different repositories ('' = any). Files outside every known service are listed apart.
 * -> { services:[{name, kind, files, endpoints, screens}], dependents:[{name, kind, via, through, depth}], unmapped:[], broad }
 */
function impact(changed, map, { repo = '' } = {}) {
  const out = { services: [], dependents: [], unmapped: [], broad: false };
  const services = ((map && map.services) || []).filter((s) => s.repo && (!repo || s.repo === repo));
  if (!services.length) { out.unmapped = [...new Set((changed || []).map(String))]; return out; }
  const norm = (p) => String(p || '').replace(/\\/g, '/').replace(/^\.?\//, '');
  const hit = new Map();
  for (const raw of changed || []) {
    const f = norm(raw); if (!f) continue;
    let best = null;
    for (const s of services) {
      const base = !s.path || s.path === '.' ? '' : norm(s.path).replace(/\/?$/, '/');
      if (base && !f.startsWith(base)) continue;
      if (!best || base.length > best.base.length) best = { s, base };
    }
    if (!best) { out.unmapped.push(f); continue; }
    const h = hit.get(best.s.name) || { s: best.s, files: [], set: new Set() };
    h.files.push(f); h.set.add(f); hit.set(best.s.name, h);
  }
  const inFiles = (list, h) => (list || []).filter((x) => x.ref && h.set.has(String(x.ref).replace(/:\d+$/, '')));
  for (const h of hit.values()) {
    // A changed file at the service's root that builds or configures it (package.json, Dockerfile...) touches all of it.
    const whole = h.files.some((f) => /(^|\/)(package\.json|pom\.xml|build\.gradle(\.kts)?|go\.mod|requirements[^/]*\.txt|Dockerfile|composer\.json|pyproject\.toml)$/i.test(f));
    if (whole) out.broad = true;
    out.services.push({ name: h.s.name, kind: h.s.kind, files: h.files,
      endpoints: inFiles(h.s.endpoints, h).map((e) => `${e.method} ${e.path}`),
      screens: inFiles(h.s.uiRoutes, h).map((u) => u.path), whole });
  }
  // Callers: an edge from -> to means "from" depends on "to", so a change in "to" reaches "from".
  const seen = new Set(out.services.map((s) => s.name));
  let frontier = [...seen];
  for (let depth = 1; depth <= 2 && frontier.length; depth++) {
    const next = [];
    for (const name of frontier) for (const e of (map.edges || []).filter((x) => x.to === name)) {
      const had = out.dependents.find((d) => d.name === e.from && d.through === name);
      if (had) { if (!had.via.split(', ').includes(e.via)) had.via += ', ' + e.via; if (!had.detail && e.detail) had.detail = e.detail; continue; }
      if (seen.has(e.from)) continue;
      seen.add(e.from); next.push(e.from);
      const s = (map.services || []).find((x) => x.name === e.from) || {};
      out.dependents.push({ name: e.from, kind: s.kind || 'unknown', via: e.via, through: name, detail: e.detail || '', depth });
    }
    frontier = next;
  }
  return out;
}

/** Markdown for a task or report: what the change reaches. '' when the map knows nothing of the change. */
function impactMarkdown(im) {
  if (!im || !im.services.length) return '';
  const lines = ['## What this change reaches (from the service map, read from the code)'];
  for (const s of im.services) {
    lines.push(`- **${s.name}** (${KIND_LABEL[s.kind] || s.kind}): ${s.files.length} file(s) changed${s.whole ? ', including its build or configuration: treat the whole service as changed' : ''}.`);
    if (s.endpoints.length) lines.push(`  Endpoints defined in the changed files: ${s.endpoints.slice(0, 15).join(', ')}${s.endpoints.length > 15 ? ' …' : ''}`);
    if (s.screens.length) lines.push(`  Screens defined in the changed files: ${s.screens.slice(0, 15).join(', ')}${s.screens.length > 15 ? ' …' : ''}`);
  }
  if (im.dependents.length) {
    lines.push('Services that depend on it (a regression can show up there, not only in the changed service):');
    for (const d of im.dependents) lines.push(`- **${d.name}** (${KIND_LABEL[d.kind] || d.kind}) calls ${d.through} via ${d.via}${d.detail ? `: ${clip(d.detail, 160)}` : ''}${d.depth > 1 ? ' (indirectly)' : ''}`);
  } else lines.push('No other service is known to depend on it.');
  if (im.unmapped.length) lines.push(`Files outside every known service: ${im.unmapped.slice(0, 10).join(', ')}${im.unmapped.length > 10 ? ' …' : ''}`);
  return lines.join('\n');
}

module.exports = { impact, impactMarkdown, laravelRoutes, fileVars, resolve, build, renderMarkdown, briefLines, serviceOf, knownNames, normPath, core, analyzeService, listFiles, fileRoute, enums, entities, compose, packages, apiVocabulary, KIND_LABEL };
