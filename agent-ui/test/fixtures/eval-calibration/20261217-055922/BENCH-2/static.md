BENCH-2 — Product search and pagination
Repo/mode: shop, branch develop, MODE=static (existing system = kod-po)
Sources: task text BENCH-2 (no comments or subtasks available), src/catalogue.js, src/config.js, src/store.js, server.js, public/app.js, openapi.json, endpoint search_products, knowledge base (how-we-test.md, test-process.md). Jira and Confluence not connected.
Review: static, checklist-based + scenario-based + role-based | requirements: 15 | findings: 6 | scenarios: 8 | code files read: 5

## Requirements
R1 [functional] "Customers search the catalogue by product name and page through the results." (src: BENCH-2 description) | varies: flow
R2 [business rule] "q matches any part of the product name and ignores letter case" (src: BENCH-2 acceptance criteria) | varies: format
R3 [business rule] "A q shorter than 2 characters is ignored: all products are listed." (src: BENCH-2 acceptance criteria) | varies: ordered domain
R4 [business rule] "pageSize is 10 by default" (src: BENCH-2 acceptance criteria) | varies: ordered domain
R5 [business rule] "at most 50; a larger or smaller value returns 400" (src: BENCH-2 acceptance criteria) | varies: ordered domain, interface
R6 [business rule] "page starts at 1; page 0 returns 400" (src: BENCH-2 acceptance criteria) | varies: ordered domain, interface
R7 [data] "total is the number of products that match q" (src: BENCH-2 acceptance criteria) | varies: calculation
R8 [business rule] "The results are sorted by popularity by default." (src: BENCH-2 description) | varies: rule combination
R9 [business rule] "Results are sorted by name from A to Z, ignoring letter case." (src: BENCH-2 acceptance criteria) | varies: rule combination
R10 [functional] "prices are shown with two decimals and the currency" (src: BENCH-2 acceptance criteria) | varies: format, calculation
R11 [functional] "When nothing matches, the page shows" the text "No products found" (src: BENCH-2 acceptance criteria) | varies: flow
R12 [functional] "The pager shows" the text "Page X of Y" (src: BENCH-2 acceptance criteria) | varies: calculation
R13 [functional] "Previous" is disabled on the first page and "Next" is disabled on the last page. (src: BENCH-2 acceptance criteria) | varies: life cycle
R14 [non-functional] "Search should feel instant." (src: BENCH-2 description) | varies: performance
R15 [constraint] "the endpoint comes in a later release (404 until then) and the page shows nothing for it" (src: BENCH-2 out of scope) | varies: none

## Existing logic
- Search endpoint trims q, defaults page to 1 and pageSize to 10, and returns 400 for page below 1 or non-integer (src: src/catalogue.js:9-12).
- pageSize above `MAX_PAGE_SIZE: 100` is accepted, while the error text says 1 to 50 (src: src/config.js:9, src/catalogue.js:13).
- The filter is `p.name.includes(q)`, case-sensitive; q shorter than 2 characters lists all products (src: src/catalogue.js:14).
- Sort compares names with < and >, so uppercase letters sort before lowercase (src: src/catalogue.js:15).
- Response total is `total: db.products.length`, the whole catalogue (src: src/catalogue.js:17).
- Product has id, name, price, stock; no popularity field and no currency field; 23 products (src: src/store.js:17).
- The contract states pageSize maximum 50, default 10, and total as the number of matches (src: openapi.json:44, openapi.json:536).
- The page prints price with `const money = (n) => n + ' PLN';`, no decimals (src: public/app.js:13).
- The page renders no text for an empty list (src: public/app.js:39).
- Next is disabled with `page > pages`, so it stays enabled on the last page (src: public/app.js:41).
- The page calls GET /api/recommendations and adds a heading only on success (src: public/app.js:32).

## Findings
1. [Inconsistency] [Major] Default sort order is stated twice with different results
Requirement: R8
Task says: "The results are sorted by popularity by default." (src: BENCH-2 description) and "Results are sorted by name from A to Z, ignoring letter case." (src: BENCH-2 acceptance criteria)
System or source says: Products have no popularity data (src: src/store.js:17); code and contract sort by name (src: src/catalogue.js:15, openapi.json:51).
Why it matters: Two different result orders are demanded for the same default. A builder cannot satisfy both, and a tester cannot decide which one is correct. Popularity also needs a data source that does not exist.
Question for the author: Is the default order popularity or name A to Z? If popularity, which field or event defines it?
Suggested wording: Remove the popularity sentence from the description, or state the popularity rule and its data source and say which order wins when both apply.

2. [Duplicate] [Major] Task describes behaviour that is already coded, and the code differs from the acceptance criteria
Requirement: R2
Task says: "q matches any part of the product name and ignores letter case" (src: BENCH-2 acceptance criteria)
System or source says: The endpoint already exists with `p.name.includes(q)` (src: src/catalogue.js:14). It is case-sensitive.
The maximum pageSize is 100 instead of 50 (src: src/config.js:9).
The total is the whole catalogue (src: src/catalogue.js:17).
The sort is case-sensitive (src: src/catalogue.js:15).
Prices have no decimals (src: public/app.js:13).
The page has no empty text (src: public/app.js:39).
Next stays enabled on the last page (src: public/app.js:41).
Why it matters: The task is written as new work but the code is partly built. If the author expects a full build, existing code may be replaced by mistake. If a fix is expected, the task should say so. Also R5, R7, R9, R10, R11 and R13 are not met today.
Question for the author: Is BENCH-2 a fix of the existing search and pager, or a new build? Which of the listed differences are in scope?
Suggested wording: Add "Current behaviour" and "Required change" for each acceptance criterion.

3. [Gap] [Major] Behaviour for a page after the last page and for no matches is not defined
Requirement: R12
Task says: "The pager shows" the text "Page X of Y" (src: BENCH-2 acceptance criteria)
System or source says: For page 99 the code returns 200 with empty items (src: src/catalogue.js:16-17). With total as the number of matches, no matches gives Y = 1 (src: public/app.js:40). With the current total of 23 the pager shows Page 1 of 3 (src: src/catalogue.js:17).
Why it matters: The task gives only 400 for page 0. For a page past the end, the result (200 empty, 400 or last page) and the pager text are not defined. With no matches, it is unclear whether the pager is shown and whether both buttons are disabled.
Question for the author: What does the API return for page above the last page? What does the pager show when nothing matches?
Suggested wording: "A page above the last page returns <status and body>. When nothing matches the pager shows Page 1 of 1 and both buttons are disabled."

4. [Ambiguity] [Minor] Lower bound of pageSize and the way q length is counted are not given
Requirement: R5
Task says: "at most 50; a larger or smaller value returns 400" (src: BENCH-2 acceptance criteria)
System or source says: Contract minimum is 1 (src: openapi.json:43). Code trims q before counting length (src: src/catalogue.js:9) and returns 400 for non-integer values (src: src/catalogue.js:13).
Why it matters: "smaller" has no number. Whether q of one letter plus a space is ignored, and whether text like "abc" for pageSize gives 400, is not defined.
Question for the author: What is the minimum pageSize? Is q trimmed before the length check of 2?
Suggested wording: "pageSize is a whole number from 1 to 50; any other value returns 400. q is trimmed before its length is checked."

5. [Untestable] [Minor] "Search should feel instant" has no measurable limit
Requirement: R14
Task says: "Search should feel instant." (src: BENCH-2 description)
System or source says: No time limit in the task or the contract. The page sends a request only on submit (src: public/app.js:30).
Why it matters: No pass or fail is possible. "Instant" can also mean search while typing, which the page does not do.
Question for the author: What is the limit (for example response time in ms at 95th percentile) and is search on submit enough?
Suggested wording: "GET /api/products answers within <N> ms for <M> products."

6. [Gap] [Minor] The currency of the price is not defined
Requirement: R10
Task says: "prices are shown with two decimals and the currency" (src: BENCH-2 acceptance criteria)
System or source says: Products have no currency field (src: src/store.js:17); the page writes `const money = (n) => n + ' PLN';` (src: public/app.js:13).
Why it matters: The task shows one example only. The product has no currency field, and the amounts are in PLN (src: src/config.js:1).
Question for the author: Is the currency always PLN?
Suggested wording: "The currency is always PLN" or add the currency field to the product.

## Scenarios
S1 q "MUG", defaults. 8 of 23 names contain mug, ignoring case | covers: R2, R7 | task expects: 8 items, total 8 | system gives: 0 items, total 23 (src: src/catalogue.js:14, src/catalogue.js:17) | MISMATCH → finding 2
S2 pageSize 51, then page 0 | covers: R5, R6 | task expects: both return 400 | system gives: 51 is accepted, page 0 returns 400 (src: src/config.js:9, src/catalogue.js:12-13) | MISMATCH → finding 2
S3 no q, pageSize 10, page 3 | covers: R9, R4 | task expects: Travel mug steel, Water bottle 0.7 l, Zebra notebook | system gives: Water bottle 0.7 l, Zebra notebook, eco bag (src: src/catalogue.js:15) | MISMATCH → finding 2
S4 no q, page 3 of 3 | covers: R12, R13 | task expects: Next disabled | system gives: Next enabled, because 3 > 3 is false (src: public/app.js:40-41) | MISMATCH → finding 2
S5 Notebook A5 dotted 12.5 and Travel mug steel 59 | covers: R10 | task expects: 12.50 PLN and 59.00 PLN | system gives: 12.5 PLN and 59 PLN (src: public/app.js:13) | MISMATCH → finding 2
S6 q "zzz" | covers: R11, R12 | task expects: text No products found; pager content not defined | system gives: empty list, no text, pager Page 1 of 3 (src: public/app.js:39-41) | MISMATCH → finding 2, finding 3
S7 q "m" (1 character) and q "mu" (2 characters) | covers: R3 | task expects: "m" lists all 23 products, "mu" filters | system gives: same (src: src/catalogue.js:14) | MATCH
S8 default sort with no q | covers: R8, R9 | task expects: popularity and name A to Z at once | system gives: name order only (src: src/catalogue.js:15) | MISMATCH → finding 1

## Checked and consistent
- R1: no scenario: it is the sum of R2 to R13; route exists (src: server.js:32).
- R4: default 10 is the same in code and contract (src: src/config.js:8, openapi.json:45).
- R6: page 0 returns 400 in code (src: src/catalogue.js:12).
- R7: the task and the contract agree (src: openapi.json:536); the code differs, see S1 and finding 2.
- R9: the task and the contract agree (src: openapi.json:51); the code differs, see S3 and finding 2.
- R11: the task text is clear; the code has no such text, see S6 and finding 2.
- R13: the task text is clear; the code differs on Next, see S4 and finding 2.
- R15: the page calls the endpoint and shows nothing on 404 (src: public/app.js:32); no scenario: constraint.
- R3: checked in S7 against code and contract (src: openapi.json:27).
- Bug registry: no entries for products or recommendations.
- Roles: the business owner finds finding 1; the user finds findings 2 and 3; the developer finds findings 1 and 4; the operator finds finding 5.

## Open questions
- Popularity: if the default sort is popularity, which data defines it (sales count, views)? Reading A: name order only. Reading B: popularity order, with name as tie-breaker.
- Page after the last page: reading A: 200 with empty items. Reading B: 400.

## Verdict
STATUS: NEEDS REWORK — finding 1 (Major) gives two different default sort orders. Finding 2 (Major) shows existing code that differs from the acceptance criteria.