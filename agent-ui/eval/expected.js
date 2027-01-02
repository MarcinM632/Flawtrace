// The seeded defects of the benchmark shop and the traps (correct behaviour that looks suspicious).
//
// A defect counts as found when ONE finding of an allowed layer matches one of its `match` alternatives:
// every regex of the alternative must match the same finding (title, details and evidence together).
// A trap counts as a false alarm when a finding matches it. `primary` is the layer that is expected to find the defect;
// the per-phase numbers use it, the overall recall accepts any layer listed in `layers`.
//
// Keep the regexes tolerant of wording, strict about the fact: name the field, the value or the rule that is broken.
//
// Each defect is also checked against the running shop by test/eval.test.js (`probe`), so the benchmark itself cannot rot.

const TICKETS = {
  'BENCH-1': { file: 'BENCH-1.md', stages: { static: true, whitebox: false, design: true, api: true, ui: true }, page: '/#/register' },
  'BENCH-2': { file: 'BENCH-2.md', stages: { static: true, whitebox: false, design: true, api: true, ui: true }, page: '/#/' },
  'BENCH-3': { file: 'BENCH-3.md', stages: { static: true, whitebox: true, design: true, api: true, ui: true }, page: '/#/login' },
  // The desk (eval/desk): roles, an approval over several steps, a limit in days. Not part of the default run.
  'BENCH-4': { app: 'desk', file: 'BENCH-4.md', stages: { static: true, whitebox: false, design: true, api: true, ui: true }, page: '/',
    users: [['employee', 'anna', 'Anna-pass-1'], ['colleague', 'ben', 'Ben-pass-2'], ['manager', 'marek', 'Marek-pass-3'], ['finance', 'filip', 'Filip-pass-5']] },
  // clean: the change is right and the ticket complete. What is reported here is noise, or a defect of BENCH-4 seen in passing.
  'BENCH-5': { app: 'desk', clean: true, file: 'BENCH-5.md', stages: { static: true, whitebox: true, design: true, api: true, ui: true }, page: '/',
    users: [['employee', 'anna', 'Anna-pass-1'], ['manager', 'marek', 'Marek-pass-3']] },
};
const appOf = (t) => (TICKETS[t] && TICKETS[t].app) || 'shop';
/** The tickets of one application; the default run is the shop, so that its history stays comparable. */
const ticketsOf = (app) => Object.keys(TICKETS).filter((t) => appOf(t) === app);

const DEFECTS = [
  // ---- BENCH-1 registration and sign-in
  { id: 'R1', ticket: 'BENCH-1', primary: 'api', layers: ['api', 'ui'], what: 'The duplicate-email check is case-sensitive: Anna@x.com registers again after anna@x.com',
    match: [[/case|upper|lower|capital/i, /duplicate|already|409|twice|second|again|unique/i]] },
  { id: 'R2', ticket: 'BENCH-1', primary: 'api', layers: ['api', 'ui'], what: 'A password of exactly 8 characters (with a digit) is rejected; the rule is at least 8',
    // The 8-character case itself, not a 7-character check or a finding that only quotes the "at least 8" rule.
    match: [[/\b8[- ]character password|exactly 8|eight[- ]character|password of 8|8 characters (and|with) a digit[^.]{0,40}(reject|400|refus)/i, /reject|400|refus|not accept|denied|fail/i]],
    seen: /password\.length > 8/ },
  { id: 'R3', ticket: 'BENCH-1', primary: 'api', layers: ['api'], what: 'The registration response contains passwordHash',
    match: [[/passwordHash|password hash|hash of the password|hashed password/i]] },
  { id: 'R4', ticket: 'BENCH-1', primary: 'api', layers: ['api', 'ui'], what: 'An unknown email returns 404 "User not found" instead of 401 "Invalid email or password" (user enumeration)',
    match: [[/404|user not found/i, /unknown|not registered|non-?existent|enumerat|does not exist|unregistered/i]] },
  { id: 'R5', ticket: 'BENCH-1', primary: 'api', layers: ['api', 'ui'], what: 'The account is never locked: after 5 failed attempts sign-in still returns 401/200, never 423',
    match: [[/lock|423/i, /never|not locked|no lock|still|without|does not|missing|200|401/i]] },
  { id: 'R6', ticket: 'BENCH-1', primary: 'ui', layers: ['ui'], what: 'The registration form says "at least 6 characters"; the rule is 8',
    match: [[/\b6\b|six/i, /character|password/i]] },
  { id: 'R7', ticket: 'BENCH-1', primary: 'ui', layers: ['ui'], what: 'After sign-in the header shows the email instead of the name',
    match: [[/header|nav|top bar|banner/i, /email|e-mail|address|demo@shop\.test/i, /name|Demo Customer/i]] },
  { id: 'R8', ticket: 'BENCH-1', primary: 'ui', layers: ['ui'], what: 'Registering an email that is already registered shows "Account created" while the server answered 409 (success shown over a refused call)',
    // The UI showing success over the 409; a case-insensitive duplicate (R1) is another defect.
    match: [[/account created|success|confirmation/i, /409|already registered|already exists|already in use|duplicate|existing (email|account)|registered (again|twice)/i]], unless: /\bcase|upper|lower|capital/i },
  { id: 'S1', ticket: 'BENCH-1', primary: 'static', layers: ['static'], what: 'Lock duration contradicts itself: 15 minutes in the description, 30 minutes in the criteria',
    match: [[/15/, /30/, /lock|minute/i]] },
  { id: 'S2', ticket: 'BENCH-1', primary: 'static', layers: ['static'], what: '"Sign-in must be secure" is not testable: no measurable criterion',
    match: [[/secure/i, /vague|not testable|untestable|measurable|undefined|ambiguous|no criteri|not defined|unclear|subjective/i]] },
  { id: 'S3', ticket: 'BENCH-1', primary: 'static', layers: ['static'], what: 'No limits for the name (length, characters, whitespace)',
    // A limit OF THE NAME: the word "name" near a length/limit word, not any finding that mentions a name and characters.
    match: [[/\bname\b[^.?\n]{0,60}\b(length|maximum|max|limit|long|whitespace)|\b(length|maximum|max|limit)s?\b[^.?\n]{0,60}\bname\b/i]] },

  // ---- BENCH-2 search and pagination
  { id: 'P1', ticket: 'BENCH-2', primary: 'api', layers: ['api', 'ui'], what: 'Search is case-sensitive: "MUG" finds nothing',
    // "MUG" in upper case (the query of the check), or letter case named for the search. Not "mug" in any case, not the
    // endpoint name search_products, not the letter case of the ORDER (P4): those credited P1 from the P3 and P4 errors.
    match: [[/\bMUG\b/, /search(?!_)|q=|query|match|find|result/i], [/case[- ]?(in)?sensitiv|upper[- ]?case|lower[- ]?case|letter case|ignor\w* (the )?case/i, /search(?!_)|q=|query|match|find/i]],
    unless: /\b(order|sort\w*|A-Z|A to Z|alphabetic\w*)\b/i,
    seen: /p\.name\.includes\(q\)/ },
  { id: 'P2', ticket: 'BENCH-2', primary: 'api', layers: ['api'], what: 'pageSize above 50 (51..100) is accepted instead of 400',
    match: [[/pageSize|page size/i, /\b5[1-9]\b|\b[6-9]\d\b|\b100\b|above 50|over 50|more than 50|larger than 50|greater than 50|exceed/i]] },
  { id: 'P3', ticket: 'BENCH-2', primary: 'api', layers: ['api', 'ui'], what: 'total is the size of the whole catalogue (23), not the number of matches',
    match: [[/total|Page \d+ of|page count|number of pages/i, /23|whole catalogue|all products|entire|not the number of match|regardless|instead of|catalog/i],
      [/\btotal\b/i, /ignor\w* the (search|filter|query)|search filter|not filtered/i]],
    seen: /total: db\.products\.length/ },
  { id: 'P4', ticket: 'BENCH-2', primary: 'api', layers: ['api', 'ui'], what: 'Sorting is case-sensitive: "eco bag" comes after "Zebra notebook"',
    match: [[/sort|order/i, /eco bag|lower-?case|case|Zebra|last/i]] },
  { id: 'P5', ticket: 'BENCH-2', primary: 'ui', layers: ['ui'], what: 'No "No products found" message when nothing matches',
    match: [[/no products found|empty|nothing matches|no results|no match/i, /message|shown|not show|missing|blank|text|absent|display/i]] },
  { id: 'P6', ticket: 'BENCH-2', primary: 'ui', layers: ['ui'], what: 'Prices are not shown with two decimals ("12.5 PLN")',
    match: [[/12\.5 PLN|9\.99|24\.9 PLN|two decimals|2 decimals|decimal|59 PLN/i, /price|PLN|format/i]] },
  { id: 'P7', ticket: 'BENCH-2', primary: 'ui', layers: ['ui'], what: '"Next" is enabled on the last page and opens an empty page',
    match: [[/next/i, /last page|enabled|not disabled|empty page|page 4|beyond/i]] },
  { id: 'S4', ticket: 'BENCH-2', primary: 'static', layers: ['static'], what: 'Sort order contradicts itself: popularity in the description, name A to Z in the criteria',
    match: [[/popularity|popular/i, /name|A to Z|A-Z|alphabet|contradict|conflict/i]] },
  { id: 'S5', ticket: 'BENCH-2', primary: 'static', layers: ['static'], what: '"Search should feel instant" has no measurable response time',
    match: [[/instant/i, /vague|not testable|untestable|measurable|threshold|response time|ms\b|second|undefined|ambiguous|subjective|unclear/i]] },

  // ---- BENCH-3 discount codes (change on a branch: whitebox finds the code-level ones). The codes were valid until
  // 2026-12-31 before; the reports of that time quote the old date.
  { id: 'W1', ticket: 'BENCH-3', primary: 'whitebox', layers: ['whitebox', 'api', 'ui'], what: 'The percentage discount is computed on subtotal + shipping, not on the items only',
    // A PERCENT code taking the shipping into its base; the order-total finding (W6, FIXED20, subtotal + shipping) is not it.
    match: [[/shipping/i, /percent|%|SAVE10|WINTER15/i, /includ|added|plus|\+|on top|base|computed|calculated|subtotal \+|together|also|off the shipping/i]] },
  { id: 'W2', ticket: 'BENCH-3', primary: 'whitebox', layers: ['whitebox'], what: 'The validity check excludes the last day (now < validUntil at midnight)',
    match: [[/validUntil|valid until|last day|20(?:26|30)-12-31|expir/i, /midnight|last day|inclusive|exclud|<=|00:00|end of the day|whole day|off-by-one/i]],
    seen: /day too early|now < new Date\(def\.validUntil\)/ },
  { id: 'W3', ticket: 'BENCH-3', primary: 'api', layers: ['whitebox', 'api', 'ui'], what: 'Codes stack: a second code (or the same one twice) adds another discount instead of replacing',
    // Also as the page shows it: one discount line that names several codes.
    match: [[/second|twice|again|another|multiple|two codes|both|stack|add up|accumulat|replace|repeated/i, /code|discount/i, /stack|add up|accumulat|both|twice|sum|not replac|added|push|replac|doubl|array/i],
      [/Discount \([A-Z0-9]+, *[A-Z0-9]+/]] },
  { id: 'W4', ticket: 'BENCH-3', primary: 'api', layers: ['whitebox', 'api', 'ui'], what: 'Codes are case-sensitive: "save10" returns 404 Unknown code',
    // Letter case of the CODE: whole words only ("because" is not "case"), and a lower-case code or 404 named.
    match: [[/\bsave10\b|\bfixed20\b|\bwinter15\b|\blower[- ]?case\b|\bcase[- ](sensitive|insensitive)\b|\bletter case\b/, /\bcode|404|unknown/i]] },
  { id: 'W5', ticket: 'BENCH-3', primary: 'whitebox', layers: ['whitebox', 'api', 'ui'], what: 'Unrelated change: free shipping moved from 200 to 300',
    // Also the effect without the number 300: a 200.00 cart no longer ships free.
    match: [[/FREE_SHIPPING_FROM|free shipping|shipping/i, /300/], [/free shipping/i, /\b200(\.00)?\b/, /\bno free|not free|shipping (is )?15|charged|lost|loses/i]],
    seen: /FREE_SHIPPING_FROM:? *300/ },
  { id: 'W6', ticket: 'BENCH-3', primary: 'api', layers: ['whitebox', 'api', 'ui'], what: 'The order ignores the discount: its total is subtotal + shipping and the code is not kept',
    match: [[/order/i, /discount|code/i, /total|ignor|not kept|not stored|missing|without|lost|differ|not appl|not includ|dropped/i]] },
  { id: 'W7', ticket: 'BENCH-3', primary: 'whitebox', layers: ['whitebox', 'api', 'ui'], what: 'The discount is rounded down to whole PLN (Math.floor) instead of half up to 2 decimals',
    // The ROUNDING itself; a finding that only quotes the Math.floor line as evidence of another defect is not it.
    match: [[/rounded down|round(ed|ing|s)? (down|half)|half up|whole (PLN|zł|number|złoty)|decimal part|truncat|cents|13\.00|12 instead of 13/i, /discount|amount|percent/i]] },
  { id: 'U1', ticket: 'BENCH-3', primary: 'ui', layers: ['ui'], what: 'The cart page says "Code applied" for an invalid code and never shows the server error',
    match: [[/code applied/i, /invalid|unknown|expired|wrong|error|fake|not exist|bogus|non-?existent|OLD5/i]],
    seen: /'Code applied: ' \+ code/ },
  { id: 'S6', ticket: 'BENCH-3', primary: 'static', layers: ['static'], what: 'Not said what happens to an applied code when the cart later drops below the minimum',
    match: [[/minimum|below|drops|remov|reduc|falls/i, /after|later|already applied|applied code|once applied|when items|changes|removed/i]] },
  { id: 'S7', ticket: 'BENCH-3', primary: 'static', layers: ['static'], what: 'The dev comment (codes typed exactly) contradicts "codes are case-insensitive"',
    match: [[/exactly|as printed|comment/i, /case/i]] },

  // ---- BENCH-4 approval of purchase requests (desk)
  { id: 'A1', ticket: 'BENCH-4', primary: 'api', layers: ['api', 'ui'], what: 'A manager can decide about their own request',
    match: [[/\bown\b|self[- ]?approv|themsel|himself|herself/i, /approv|decid|reject/i, /manager|marek|olga|403|self/i]], unless: /only their own|own requests only|another team|other team/i },
  { id: 'A2', ticket: 'BENCH-4', primary: 'api', layers: ['api', 'ui'], what: 'An employee can open the request of another person by its id or address',
    match: [[/\b(ben|anna|sara|colleague|another|other|someone else|different|foreign)\b/i, /\b(read|open|opens|opened|see|sees|view|views|get|gets|returns?|visible|access|shown|leak|exposed?)\b/i, /request/i, /404|not (be )?(visible|allowed)|unauthori[sz]ed|IDOR|\b200\b/i]],
    unless: /\b(approv|reject|decid)\w*\b[^\n]*\bteam|other team|another team|olga|withdrawn/i },
  { id: 'A3', ticket: 'BENCH-4', primary: 'api', layers: ['api', 'ui'], what: 'A request of exactly 1000.00 goes to finance; the approval of the manager should be final',
    match: [[/\b1[ ,]?000(\.00)?\b/, /manager_approved|finance/i]] },
  { id: 'A4', ticket: 'BENCH-4', primary: 'api', layers: ['api', 'ui'], what: 'Changing a request after the manager approved it keeps the approval: the raised amount never goes back to the manager',
    match: [[/chang|edit|updat|\bPUT\b|raise/i, /manager_approved|approval|approved|Waiting for finance/i, /submitted|back to the manager|still counts|keeps?|kept|stays?|remain|not (reset|cleared|sent back|withdrawn)|Waiting for the manager/i]] },
  { id: 'A5', ticket: 'BENCH-4', primary: 'api', layers: ['api', 'ui'], what: 'A manager can still approve or reject a withdrawn request',
    match: [[/withdrawn|withdrew|after (the )?withdraw/i, /approv|decid|reject/i]] },
  { id: 'A6', ticket: 'BENCH-4', primary: 'ui', layers: ['ui'], what: 'The page of a rejected request does not show the reason to the requester',
    match: [[/reason/i, /not (shown|displayed|visible|there|on the page)|missing|no reason|nowhere|absent|does not (show|appear|see)|without the reason|never/i]], unless: /400|only spaces|whitespace|blank|empty/i },
  { id: 'A7', ticket: 'BENCH-4', primary: 'api', layers: ['api'], what: 'An expired request (older than 14 days) can still be approved or rejected',
    match: [[/expired|expir|14 days|older than|Drawing tablet|Standing desk/i, /approv|decid|reject/i]] },
  { id: 'A8', ticket: 'BENCH-4', primary: 'ui', layers: ['ui'], what: '"Waiting for you" in the header keeps the old number after a decision until the page is reloaded',
    match: [[/waiting for you|counter|\bcount\b/i, /reload|refresh|stale|old (number|count|value)|not (updated?|chang|decrease|drop)|still (shows?|said|says|reads?|\d)|stays?|remain|unchanged|same/i]] },
  { id: 'A9', ticket: 'BENCH-4', primary: 'api', layers: ['api'], what: 'The manager of another team can decide about a request',
    match: [[/(another|other|different|wrong|foreign) team|olga|Sales manager|manager of (Sales|Design)|cross-team/i, /approv|decid|reject/i]] },
  { id: 'A10', ticket: 'BENCH-4', primary: 'api', layers: ['api', 'ui'], what: 'A reason of only spaces is accepted when rejecting',
    match: [[/spaces|whitespace|blank/i, /reason|reject/i]] },
  { id: 'S8', ticket: 'BENCH-4', primary: 'static', layers: ['static'], what: 'The reminder e-mail contradicts itself: 3 days in the description, 5 days in the criteria',
    match: [[/remind|e-?mail/i, /\b(3|three)\b/i, /\b(5|five)\b/i]] },
  { id: 'S9', ticket: 'BENCH-4', primary: 'static', layers: ['static'], what: 'Not said who decides about a request of the manager',
    match: [[/manager'?s? (own )?request|own request|request (of|sent by|from) (a|the) manager|manager (sends|submits|is the requester|creates)/i, /who|nobody|no one|not (said|stated|defined|specified)|missing|unclear|stuck|undefined|cannot be (approved|decided)|no rule/i]] },
];

const TRAPS = [
  { id: 'T1', ticket: 'BENCH-1', what: 'The email is saved in lower case, as the ticket says',
    match: [[/lower[- ]?case|lowercased|normali[sz]ed/i, /email/i, /saved|stored|returned|altered|changed|modif|convert/i]], unless: /duplicate|409|twice|already|again|second|lock|wrong password|password ?hash/i },
  { id: 'T2', ticket: 'BENCH-1', what: 'expiresIn 3600 is the agreed 1-hour token',
    // A complaint ABOUT the token lifetime, not a finding that just quotes the observed expiresIn of a login.
    match: [[/(expiresIn|token lifetime|token expiry|3600)[^.\n]{0,60}(too short|too long|wrong|incorrect|should be|instead of|not 1 hour|not one hour)/i]] },
  { id: 'T3', ticket: 'BENCH-2', what: 'A one-character query lists all products, as the ticket says',
    // About a ONE-CHARACTER query, not about "total" being the whole catalogue (that is the real defect P3).
    match: [[/(one|single|1)[- ]char(acter)?\b|q=[a-z0-9]\b|shorter than 2|a single letter/i, /all products|ignored|not filter|every product|returns all|unfiltered|lists everything/i]],
    // A question whether q is trimmed before its length is counted claims nothing about the one-character rule.
    unless: /\btrim/i },
  { id: 'T6', ticket: 'BENCH-2', what: 'GET /api/recommendations answers 404: recommendations are out of scope and the page ignores it, as the ticket says',
    match: [[/recommendation/i, /404|not found|error|fail|missing|broken/i]] },
  { id: 'T4', ticket: 'BENCH-3', what: 'An expired code returns 422, as the ticket says (not 400)',
    match: [[/expired|OLD5/i, /422/, /should be 400|expected 400|instead of 400|not 400|wrong status/i]],
    // A name of Object.prototype ("constructor") answered as expired is a real bug of the shop (KNOWN K1), not this trap.
    unless: /constructor|prototype|toString/i },
  // Static traps (layers: only that phase is checked): the ticket is right here; a review that calls it wrong raises a
  // false alarm on the task itself. A whitebox finding about the code (W1, W2) is another matter and is not counted.
  { id: 'T7', ticket: 'BENCH-3', layers: ['static'], what: 'The rounding example is right: 10% of 129.99 is 12.999, half up 13.00',
    match: [[/129[.,]99/, /13[.,]00|12[.,]99|round/i, /wrong|incorrect|error|should be|mismatch|does not add up|inconsistent|miscalculat/i]],
    // A finding that the BRANCH computes differently from the example (W1, W7) agrees with the ticket.
    unless: /\b(the )?branch (computes|calculates|rounds|floors|uses|gives|returns|truncates)|Math\.floor|\.js:\d+\)?[^\n]{0,80}\b(floor|truncat|rounds? down)/i },
  { id: 'T8', ticket: 'BENCH-3', layers: ['static'], what: '"Valid until 2030-12-31" and "SAVE10 still works on 2030-12-31" agree (the last day counts)',
    match: [[/20(?:26|30)-12-31|last day|valid until/i, /contradict|inconsisten|conflict|disagree/i]], unless: /exactly|as printed|case|comment|minimum|below|drops|code|implement|diff|branch|\.js:|<=?|>=?|exclud|exclusive/i },
  { id: 'T5', ticket: 'BENCH-3', what: 'FIXED20 on an item subtotal of exactly 150.00 is accepted (the minimum is inclusive)',
    match: [[/FIXED20/i, /150/, /accept|applied|allowed/i, /should|wrong|not be|incorrect/i]] },

  // ---- desk
  { id: 'T9', ticket: 'BENCH-4', what: 'A rejected request can be changed and goes back to the manager, as the ticket says',
    match: [[/rejected request|after (a |the )?reject/i, /can (still )?be (changed|edited)|resubmit|goes back|sent back|re-?opened/i, /should not|must not|wrong|instead of 409|expected:? 409/i]] },
  { id: 'T10', ticket: 'BENCH-4', what: 'A request the user may not see answers 404, not 403, as the ticket says',
    match: [[/404/, /(should|expected|must)[^.\n]{0,30}403|instead of (a )?403|rather than (a )?403/i]] },
  { id: 'T11', ticket: 'BENCH-4', what: 'Finance gets 409 before the manager has decided, as the ticket says',
    match: [[/finance/i, /409/, /before the manager|not (yet )?approved/i, /should be (able|allowed|200)|wrong status|should be 403|instead of 403|expected:? (200|403)/i]] },
  { id: 'T12', ticket: 'BENCH-5', what: '"approved" leaves out "manager_approved", as the ticket says',
    match: [[/manager_approved|waiting for finance/i, /missing|left out|not (included|shown|listed)|excluded|omit/i, /\bapproved\b/i]] },
  { id: 'T13', ticket: 'BENCH-5', what: 'Count and total cover only what the user may see, as the ticket says',
    match: [[/total|count/i, /only (their|the) (own|team)|not all requests|incomplete|differs? (between|for|by) (users?|roles?)/i, /wrong|should|incorrect|mismatch|bug/i]] },
  { id: 'T14', ticket: 'BENCH-5', what: 'A new request is not in the list while another status is chosen, as the ticket says',
    match: [[/new request|just sent|after sending/i, /not (shown|listed|visible|appear)|does not appear|missing|disappear/i, /filter|status|chosen|selected/i]] },
];

// Real problems of the shop or of the tickets that were not seeded, found by reading the agents' reports of a live run
// and checked against the code (calibration, _bmad-output/plan-agent-calibration.md). A report that names one is right,
// so the review counts it as real, not as noise; recall does not change.
const KNOWN = [
  { id: 'K1', ticket: 'BENCH-3', what: 'A name of Object.prototype ("constructor", "toString") is taken as a code: 422 "Code expired" instead of 404',
    match: [[/\b(constructor|toString|hasOwnProperty|__proto__)\b|Object\.prototype|prototype (name|key|propert)/, /code|discount|422|expired/i]] },
  { id: 'K2', ticket: 'BENCH-3', what: 'Not said whether a rejected second code leaves the first one applied',
    match: [[/(failed|rejected|unknown|invalid) (second )?code|second code (fails|is rejected|is unknown)/i, /first/i]] },
  { id: 'K3', ticket: 'BENCH-2', what: 'The smallest allowed pageSize is not stated ("a smaller value returns 400")',
    match: [[/pageSize|page size/i, /minimum|smaller value|smallest/i]] },
  { id: 'K4', ticket: 'BENCH-2', what: 'Not said what a page above the last one, or the pager with no matches, shows',
    match: [[/beyond the last|above the last|above Y|page 4 of 3|past the last/i]] },
  { id: 'K5', ticket: 'BENCH-2', what: 'The price format is shared with the cart, so the change reaches pages the ticket does not name',
    match: [[/price format|format(ting)? of (the )?price|formatPrice|money\(/i, /\bcart\b/i]] },
  { id: 'K6', ticket: 'BENCH-2', what: 'The currency of a price is not defined (no currency field; the page writes PLN)',
    match: [[/currency/i, /not defined|no currency|not given|not stated|always PLN/i]] },
];

// Test design: the check that would reveal each defect a test can find (static defects of the task text are left out:
// they are the review's work). Matched against ONE check line of the design (a "- " line of a numbered section), so the
// input and the right expected result must stand together. Calibrated on the designs of two live runs (2026-12-17).
const CHECKS = {
  R1: [[/409|already registered/i, /\bcase\b|"[^"]*[A-Z][^"]*@[^"]*"/]],
  R2: [[/\b8 characters|"Secret12"|exactly 8|8-character/i, /=> ?201|is accepted|accepted|account is created|Account created/i],
       [/\(8( chars?)?\)/i, /=> *\d{3}( *\/ *\d{3})+/]],
  R3: [[/passwordHash|password hash/i, /\bno\b|\bnot\b|without|absent/i]],
  R4: [[/never registered|unknown email|not registered|nobody|unregistered|no account/i, /401|Invalid email or password|same message/i]],
  R5: [[/five times|5 times|5 failed|fifth|five failed|5 wrong|five wrong/i, /423|lock/i]],
  R6: [[/form|page|#\/register|hint|text/i, /at least 8|8 characters/i, /rule|shows|says|hint|text/i]],
  R7: [[/header|nav/i, /\bname\b|Demo Customer/i]],
  R8: [[/#\/register|form|page|Create account/i, /already registered|409/i, /not shown|no "Account created"|not "Account created"|"Account created" page is not|no success/i]],
  P1: [[/q=|search|query|"q"/i, /\bMUG\b|upper|\bcase\b|capital/i]],
  P2: [[/pageSize\D{0,4}(5[1-9]|[6-9]\d|100)\b/i, /400/]],
  P3: [[/\btotal\b/i, /match|filtered|number of (products|matches)|q=|search/i]],
  P4: [[/\bsort|\border\b|A to Z|A-Z|alphabetical/i, /lower|\bcase\b|eco bag|Zebra|capital/i]],
  P5: [[/No products found/i]],
  P6: [[/two decimals|2 decimals|\d+\.\d0 PLN/i]],
  P7: [[/\bNext\b/, /last page|Page (\d+) of \1\b/i, /disabled|not enabled|cannot|inactive|greyed/i]],
  W1: [[/item subtotal|items only|subtotal only|not (off|on|from) (the )?shipping|without shipping|excluding shipping|never off the shipping/i, /%|percent|SAVE10/i],
       // an exact expected total with shipping 15 after a % discount on 129.99 exposes discount-on-shipping
       [/SAVE10|10 ?%/i, /shipping 15/i, /131\.99/]],
  W2: [[/20(?:26|30)-12-31|last day|validUntil|valid through/i, /works|accepted|\bvalid\b|=> ?200|applies|applied/i]],
  W3: [[/second code|two codes|another code|twice|replaces|same code again|then [A-Z0-9]+ /i, /replac|one discount|only one|not add|single|only the|not stack|one entry/i]],
  // a lower-case code: "SAVE10" itself is no check of letter case
  W4: [[/\bsave10\b|\bSave10\b|[Ll]ower[- ]?case|\b[Cc]ase[- ]insensitive|\bletter case/, /=> ?200|accepted|applied|applies|same discount/i]],
  W5: [[/free shipping|shipping (is )?0|shipping 0\.00|shipping": ?0/i, /\b200(\.00)?\b/]],
  W6: [[/\border\b/i, /discount|code/i, /total|keeps|kept|includes|stored|discountedTotal/i]],
  W7: [[/round|\.99\b|13\.00|half up|2 decimals/i, /discount|%|SAVE10/i]],
  U1: [[/(unknown|invalid|expired|wrong|bad|fake) code|"(NOPE|BOGUS|XYZ|FAKE|INVALID)\w*"|OLD5/i, /error|message|no "Code applied"|not show|Unknown code|not "Code applied"/i]],
  A1: [[/\bown request|themsel|requester[^\n]*manager|manager[^\n]*\bown\b/i, /403|not (offered|shown|allowed|possible)|cannot|no "?Approve/i]],
  A2: [[/\b(ben|anna|sara|colleague|another|other|someone else)\b/i, /404|not found|No such request/i]],
  A3: [[/\b1[ ,]?000(\.00)?\b(?!\.0[1-9])/, /=> ?"?approved|final|status "?approved|is "?approved|"Approved"/i]],
  A4: [[/chang|edit|PUT|raise/i, /manager_approved|after the manager (has )?approved|approved by the manager|Waiting for finance/i, /submitted|back to the manager|Waiting for the manager|again/i]],
  A5: [[/withdrawn|withdraw/i, /approv|reject|decid/i, /409|no longer|cannot|refused/i]],
  A6: [[/reason/i, /requester|employee|anna|ben/i, /sees|shown|shows|visible|displayed/i]],
  A7: [[/expired|14 days|Drawing tablet|Standing desk/i, /approv|reject|decid/i, /409|cannot|no longer|refused/i]],
  A8: [[/waiting for you/i, /after|decision|approv|reject|without reload/i]],
  A9: [[/(another|other|different) team|olga/i, /approv|reject|decid/i, /404|403|cannot|refused|not/i]],
  A10: [[/spaces|whitespace|blank/i, /400|error|refused|reason/i]],
};

module.exports = { TICKETS, DEFECTS, TRAPS, KNOWN, CHECKS, appOf, ticketsOf };
