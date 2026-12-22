// UI Tests: the users of one run. A scenario can need several (an employee sends a request, a manager approves it): each
// has a name in the scenario (label), a login of its own, or none (a visitor), and a browser session of its own.
// The first user is the run's `credentials` as before; the others travel in credentials.others, so everything that
// carries the login (parts of a split run, self-heal, replays) carries them too. A run with one user has no labels.
const MAX = 4;
const SWITCH = 'browser_switch_user';

const cut = (v) => String(v || '').slice(0, 200);
const cleanLabel = (v) => String(v || '').replace(/[\[\]"<>`\\]/g, '').replace(/\s+/g, ' ').trim().slice(0, 30);
const same = (a, b) => String(a || '').toLowerCase() === String(b || '').toLowerCase();

/**
 * The login fields of a request: { username, password, userLabel, users: [{ label, username, password }] }.
 * Returns { credentials (null when there is none), error }.
 */
function parse(b) {
  const first = { username: cut(b && b.username), password: cut(b && b.password) };
  const rows = (Array.isArray(b && b.users) ? b.users : []).filter((u) => u && typeof u === 'object')
    .map((u) => ({ label: cleanLabel(u.label), username: cut(u.username), password: cut(u.password) }))
    .filter((u) => u.label || u.username || u.password);
  if (!rows.length) return { credentials: first.username || first.password ? first : null, error: '' };
  if (rows.length > MAX - 1) return { credentials: null, error: `A scenario can have at most ${MAX} users.` };
  const all = [{ label: cleanLabel(b.userLabel), ...first }, ...rows].map((u, i) => ({ ...u, label: u.label || `user ${i + 1}` }));
  for (const u of all) {
    if (!!u.username !== !!u.password) return { credentials: null, error: `"${u.label}" needs both a user name and a password, or neither (a visitor who is not signed in).` };
    if (all.filter((x) => same(x.label, u.label)).length > 1) return { credentials: null, error: `Two users are called "${u.label}". Give each user of the scenario a different name.` };
  }
  return { credentials: { ...all[0], others: all.slice(1) }, error: '' };
}

/** Every user of a run with several, first one first; [] when the run has one. */
const list = (cred) => (cred && cred.others && cred.others.length ? [cred, ...cred.others].map((u, i) => ({ label: u.label || `user ${i + 1}`, username: u.username || '', password: u.password || '', n: i + 1 })) : []);
const labels = (cred) => list(cred).map((u) => u.label);
const everyone = (cred) => (cred ? [cred, ...(cred.others || [])] : []);
const suffix = (i) => (i ? `_${i + 1}` : '');
const hasLogin = (cred) => everyone(cred).some((u) => u.username || u.password);
/** Names of the browser's secrets store: UI_PASSWORD, UI_PASSWORD_2, ... */
const secrets = (cred) => Object.fromEntries(everyone(cred).map((u, i) => [`UI_PASSWORD${suffix(i)}`, u.password]).filter(([, v]) => v));
/** The passwords to hide in texts, the longest first: one may be a part of another. */
const passwords = (cred) => [...new Set(everyone(cred).map((u) => u.password).filter(Boolean))].sort((a, b) => b.length - a.length);
/** What the generated Playwright tests read: E2E_USERNAME / E2E_PASSWORD, E2E_USERNAME_2 / E2E_PASSWORD_2, ... */
const env = (cred) => Object.fromEntries(everyone(cred).flatMap((u, i) => [[`E2E_USERNAME${suffix(i)}`, u.username], [`E2E_PASSWORD${suffix(i)}`, u.password]]).filter(([, v]) => v));

/** The user a report line speaks of ("[a2] FAIL — manager: ..."), or ''. */
function lineUser(line, names) {
  const t = String(line || '').replace(/^\s*\[[sa]\d+\]\s*(PASS|FAIL)\b[\s:—–-]*/i, '').toLowerCase();
  return (names || []).filter((n) => t.startsWith(n.toLowerCase()) && /^\s*[:,(—–-]/.test(t.slice(n.length))).sort((a, b) => b.length - a.length)[0] || '';
}
/**
 * The replayed page texts a report line is judged by: those of its own user, when it names one. What the manager saw is
 * no evidence of what a visitor sees. who: the user of each text ('' in a run with one user, and for an e-mail).
 */
const textsFor = (line, texts, who) => { const u = lineUser(line, [...new Set((who || []).filter(Boolean))]); return u ? texts.filter((_, i) => !who[i] || same(who[i], u)) : texts; };

/** The tool the browser proxy adds to the browser's own (mcp/ui-budget-proxy.js). */
const tool = (names) => ({
  name: SWITCH,
  description: `Choose which user of the scenario acts next. Every user has a separate browser with its own session; the other browser tools work in the browser of the user chosen last. The run starts as "${names[0]}". Costs no browser action.`,
  inputSchema: { type: 'object', properties: { user: { type: 'string', enum: names, description: 'The user who acts next' } }, required: ['user'], additionalProperties: false },
});

/** The USERS block of the agent's prompt. sessions: [{ label, signedIn }] of the pre-flight; byHand: the first one was signed in by the tester. */
function promptText(cred, { sessions = [], byHand = false } = {}) {
  const all = list(cred);
  const state = (u) => sessions.find((s) => same(s.label, u.label)) || {};
  const line = (u, i) => {
    if (!i && byHand && state(u).signedIn) return `- ${u.label}: the tester signed in by hand; do not sign this user out, the session is shared with the next runs.`;
    if (!u.username) return `- ${u.label}: a visitor without an account; never sign in as this user.`;
    return `- ${u.label}: user name ${u.username}, password ${u.password} (${state(u).signedIn ? 'already signed in by the app; use the credentials only if a login form still appears' : 'not signed in yet: sign in through the login form when the page asks'})`;
  };
  return `USERS: this scenario has ${all.length} users. Each has a separate browser with a session of its own, so nobody signs out to let another one in.
${all.map(line).join('\n')}
You start as ${all[0].label}. Call ${SWITCH} before a step of another user; it costs no browser action. After it every browser tool works in that user's browser, on the page where you left it (empty the first time: open the page).
- The passwords are also in the browser secrets store, so the tools hide them in their answers. Never write one in a note or in the report, and never use one user's login for another.
- An element ref (e12) belongs to the browser it was read in. After a switch read the page before you click by ref.
- A page does not refresh because another user changed something. To check what a user sees now, open or reload the page as that user first. Do not reload only when the scenario says the change must show by itself.
- What a user may NOT see or do is part of the scenario when it speaks of roles or approval: check it in the browser of that user, by the control that is missing and by the address of the page.
- Two users changing the same record: open it as both before either one saves, then save as one and as the other, and check what each one is told and what is stored.
- In the report start the text of every step and check with the user: "[s3] PASS — ${all[1].label}: button "..." → ...". The checks say who sees the fact.

`;
}

/** The LOGIN part of the instructions for the test writer. names: the labels kept with the run. */
function testText(names) {
  return `USERS: the scenario has ${names.length} users, each with a session of its own: ${names.map((l, i) => `${l} (E2E_USERNAME${suffix(i)}, E2E_PASSWORD${suffix(i)})`).join('; ')}. Read these environment variables, never write a login into a file; a user whose variables are empty is a visitor who is not signed in. `
    + 'Log each user in once in a Playwright setup project and save one storageState file per user. A test opens one browser context per user it needs (browser.newContext({ storageState })), with a page of its own, and closes them at the end; no test signs out to change the user. '
    + 'After one user changes something, the page of the other is opened or reloaded before its assertion, unless the scenario says the change shows by itself. In the list of actions below every line starts with the user who did it.';
}

module.exports = { MAX, SWITCH, env, hasLogin, labels, lineUser, list, parse, passwords, promptText, same, secrets, testText, textsFor, tool };
