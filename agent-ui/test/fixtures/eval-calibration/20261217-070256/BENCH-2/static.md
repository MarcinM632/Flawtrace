BENCH-2 — Product search and pagination
Repo/mode: shop (branch develop), static
Sources: BENCH-2 task text (description, acceptance criteria), knowledge base (test-process.md, performance-testing.md, how-we-test.md), API contract search_products, files src/catalogue.js, src/config.js, src/store.js, server.js, public/app.js, openapi.json. Jira comments, subtasks and Confluence are not connected.
Review: static, checklist-based + scenario-based + role-based | requirements: 16 | findings: 6 | scenarios: 10 | code files read: 6

## Requirements
R1 [functional] "Customers search the catalogue by product name and page through the results." (src: BENCH-2 description) | varies: flow
R2 [business rule] "The results are sorted by popularity by default." (src: BENCH-2 description) | varies: set of values
R3 [non-functional] "Search should feel instant." (src: BENCH-2 description) | varies: performance
R4 [business rule] "q matches any part of the product name and ignores letter case" (src: BENCH-2 acceptance criteria) | varies: format
R5 [business rule] "A q shorter than 2 characters is ignored: all products are listed." (src: BENCH-2 acceptance criteria) | varies: ordered domain
R6 [business rule] "pageSize is 10 by default and at most 50" (src: BENCH-2 acceptance criteria) | varies: ordered domain
R7 [business rule] "a larger or smaller value returns 400" (src: BENCH-2 acceptance criteria) | varies: ordered domain
R8 [business rule] "page starts at 1; page 0 returns 400" (src: BENCH-2 acceptance criteria) | varies: ordered domain
R9 [data] "total is the number of products that match q (not the size of the whole catalogue)." (src: BENCH-2 acceptance criteria) | varies: calculation
R10 [business rule] "Results are sorted by name from A to Z, ignoring letter case." (src: BENCH-2 acceptance criteria) | varies: ordered domain
R11 [functional] "prices are shown with two decimals and the currency" (src: BENCH-2 acceptance criteria) | varies: calculation, format
R12 [functional] "No products found" (src: BENCH-2 acceptance criteria) | varies: none
R13 [functional] "Page X of Y" (src: BENCH-2 acceptance criteria) | varies: calculation
R14 [functional] "disabled on the first page" (src: BENCH-2 acceptance criteria, Previous) | varies: life cycle
R15 [functional] "is disabled on the last page" (src: BENCH-2 acceptance criteria, Next) | varies: life cycle
R16 [constraint] "the page shows nothing for it" (src: BENCH-2 out of scope, GET /api/recommendations, "404 until then") | varies: interface

## Existing logic
- Product has id, name, price, stock; there is no popularity field. (src: src/store.js:17)
- Default page size is 10, maximum is 100. (src: src/config.js:9)
- q is trimmed, then filtered case-sensitively. (src: src/catalogue.js:14)
- Sort compares raw names, case-sensitive. (src: src/catalogue.js:15)
- total is the size of the whole catalogue. (src: src/catalogue.js:17)
- page below 1 or pageSize outside 1..maximum returns 400; page above the last page returns 200 with empty items. (src: src/catalogue.js:12)
- Price text is the number plus " PLN", used on the catalogue and on the cart. (src: public/app.js:13)
- Empty result renders an empty list; Next is disabled only when page is above the page count. (src: public/app.js:41)
- GET /api/recommendations has no route and returns 404; the page shows a heading only when the call is ok. (src: server.js:50)
- The API contract says maximum 50, A to Z case-insensitive, total is the number of matches. (src: openapi.json:44)

## Findings
1. [Inconsistency] [Critical] Two incompatible default orders
Requirement: R2
Task says: "The results are sorted by popularity by default." (src: BENCH-2 description) and "Results are sorted by name from A to Z, ignoring letter case." (src: BENCH-2 acceptance criteria)
System or source says: a product has only id, name, price and stock, so popularity cannot be computed `products: PRODUCTS.map(([name, price], i) => ({ id: i + 1, name, price, stock: 25 })),` (src: src/store.js:17); the API contract says "sorted by name A to Z (case-insensitive)" (src: openapi.json:51).
Why it matters: both rules apply to the same list with no q; a builder must pick one, and popularity needs data and a definition that do not exist.
Question for the author: Which order is the default, popularity or name? If popularity, what defines it (orders, views) and where is it stored?
Suggested wording: "Results are sorted by name from A to Z, ignoring letter case." and delete the popularity sentence from the description.

2. [Untestable] [Minor] "Instant" has no measurable limit
Requirement: R3
Task says: "Search should feel instant." (src: BENCH-2 description)
System or source says: the knowledge base asks for objectives in numbers, for example "95% of searches answer within 800 ms at 200 concurrent users" (src: performance-testing.md). The task gives no number.
Why it matters: nobody can decide pass or fail.
Question for the author: What response time, at which percentile and load, counts as instant?
Suggested wording: "GET /api/products answers within <n> ms for 95% of requests at <m> concurrent users."

3. [Impact] [Major] Task presents as new what exists, and changes it without saying so
Requirement: R4, R6, R9, R10, R12, R15
Task says: "q matches any part of the product name and ignores letter case" and "total is the number of products that match q (not the size of the whole catalogue)." (src: BENCH-2 acceptance criteria)
System or source says: search already exists and differs: `p.name.includes(q)` is case-sensitive (src: src/catalogue.js:14); `a.name < b.name` is case-sensitive (src: src/catalogue.js:15); `total: db.products.length` (src: src/catalogue.js:17); `MAX_PAGE_SIZE: 100` (src: src/config.js:9); no text "No products found" (src: public/app.js:39); `page > pages` leaves Next enabled on the last page (src: public/app.js:41).
Why it matters: the task reads as a new feature, so these are changes of existing behaviour. Lowering the maximum from 100 to 50 turns requests with pageSize 51 to 100 from 200 into 400, and the task does not say whether such clients exist.
Question for the author: Is BENCH-2 a correction of the existing search? Is any client known to use pageSize above 50?
Suggested wording: "Change the existing GET /api/products: maximum pageSize 100 becomes 50, total counts matches, q and sort ignore letter case."

4. [Ambiguity] [Minor] "Smaller value" has no stated minimum
Requirement: R7
Task says: "pageSize is 10 by default and at most 50; a larger or smaller value returns 400." (src: BENCH-2 acceptance criteria)
System or source says: smaller than what is not stated; the contract gives minimum 1 (src: openapi.json:44) and the code rejects values below 1 `pageSize < 1` (src: src/catalogue.js:13).
Why it matters: a builder or tester can read "smaller" as smaller than 10, which would reject pageSize 5.
Question for the author: Is the valid range 1 to 50?
Suggested wording: "pageSize is a whole number from 1 to 50, default 10; any other value returns 400."

5. [Gap] [Minor] No result for page beyond the last and for the pager with no matches
Requirement: R13
Task says: "The pager shows "Page X of Y"" (src: BENCH-2 acceptance criteria)
System or source says: for 23 products and pageSize 10, page 4 returns 200 with empty items (src: src/catalogue.js:16); with total 0 the page count is forced to 1 `Math.max(1, Math.ceil(total / pageSize))` (src: public/app.js:40). The task defines neither case.
Why it matters: a customer can open a page above Y and sees an empty list, and the text for zero matches is not defined.
Question for the author: Does page 4 of 3 return 400 or an empty page? Does the pager show "Page 1 of 1" when nothing matches, or is it hidden?
Suggested wording: "A page above the last page returns 400. When nothing matches, the pager is hidden."

6. [Impact] [Minor] Price format also changes the cart
Requirement: R11
Task says: "On the page, prices are shown with two decimals and the currency, for example "12.50 PLN"." (src: BENCH-2 acceptance criteria)
System or source says: one function writes all prices `const money = (n) => n + ' PLN';` (src: public/app.js:13) and the cart uses it for line total, subtotal, shipping and total (src: public/app.js:81).
Why it matters: changing it changes the cart and order pages as well, while the task names only the catalogue page.
Question for the author: Is the format meant for the cart and the order confirmation too?
Suggested wording: "On the catalogue page and on the cart page, prices are shown with two decimals and the currency."

## Scenarios
S1 q "MUG", page 1, pageSize 10 | covers: R1, R4, R9 | task expects: 8 matches, total 8 | system gives: no match, total 23 (src: src/catalogue.js:14) | MISMATCH → finding 3
S2 q "m" (1 character) | covers: R5 | task expects: all 23 products, 10 on page 1 | system gives: q shorter than 2 returns all products, 10 items on page 1 (src: src/catalogue.js:14) | MATCH
S3 pageSize 51, then pageSize 50 | covers: R6, R7 | task expects: 51 returns 400, 50 returns 200 | system gives: 51 is not above 100, returns 200 (src: src/config.js:9); 50 returns 200 | MISMATCH → finding 3
S4 page 0, and pageSize 0 | covers: R7, R8 | task expects: 400 for both | system gives: 400 for both (src: src/catalogue.js:12) | MATCH
S5 no q, page 1 | covers: R10 | task expects: "eco bag" is 7th, between Desk lamp and Espresso cup set | system gives: "eco bag" is last on page 3 (src: src/catalogue.js:15) | MISMATCH → finding 3
S6 product "Notebook A5 dotted", price 12.5 | covers: R11 | task expects: "12.50 PLN" | system gives: "12.5 PLN" (src: public/app.js:13) | MISMATCH → finding 3
S7 q "zzz" | covers: R9, R12, R13, R15 | task expects: total 0, text "No products found" | system gives: total 23, no text, "Page 1 of 3" (src: public/app.js:39) | MISMATCH → finding 3
S8 no q, page 3 of 3 (3 items), and page 1 | covers: R13, R14, R15 | task expects: "Page 3 of 3" with Next disabled; on page 1 Previous disabled | system gives: Next enabled because 3 is not above 3 (src: public/app.js:41); Previous disabled on page 1 (src: public/app.js:41) | MISMATCH → finding 3
S9 no q, default order | covers: R2 | task expects: two orders at once, popularity and name | system gives: name order, no popularity data (src: src/store.js:17) | MISMATCH → finding 1
S10 page opens #/ and calls GET /api/recommendations | covers: R16 | task expects: 404, nothing shown | system gives: 404, no heading (src: server.js:50) | MATCH

## Checked and consistent
- R1: covered by S1 and S2; flow matches the existing endpoint and page (src: server.js:32).
- R3: no scenario: non-functional and has no number; see finding 2.
- R5: threshold 2 matches code and contract (src: src/catalogue.js:14, openapi.json:27).
- R8: page minimum 1 matches code and contract (src: src/catalogue.js:12).
- R14: Previous is disabled on page 1 in the code (src: public/app.js:41).
- R16: matches code; the page ignores a failed call (src: public/app.js:32).

## Open questions
- q with spaces, for example " mug": the code trims q before the length check (src: src/catalogue.js:9); the task is silent. Reading A: trim first, so "m " is one character and ignored. Reading B: count raw characters.
- Does "Page X of Y" use the same total as R9 after filtering? Reading A: yes. Reading B: whole catalogue.

## Verdict
STATUS: NEEDS REWORK — Critical finding 1 (popularity and name order contradict each other), Major finding 3 (changes to existing behaviour not stated); findings 2, 4, 5 and 6 are Minor.