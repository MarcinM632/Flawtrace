BENCH-2 — Product search and pagination
Scope: GET /api/products and the catalogue page #/ of the shop on http://127.0.0.1:46615; seed catalogue of 23 products, read-only checks, no data is created.
Business cases: BC1 Search "MUG"→§1 | BC2 Browse A-Z→§2 | BC3 Page size and page→§3 | BC4 Read prices→§4 | BC5 Pager and empty result→§5 | BC6 Default order→To confirm
Trigger: no rule to fire; every check uses the 23 seed products (src: src/store.js:6-13).
Bug patterns: none for shop
Sources: BENCH-2; static-review.md; src/catalogue.js; src/config.js; src/store.js; public/app.js; GET /api/products

## 1. Customer searches "MUG" and sees only matching products [none]
- 1) GET /api/products?q=MUG 2) GET /api/products?q=mug => both: items = Ceramic mug black, Ceramic mug white, Glass mug double wall, Mug coaster set, Mug warmer, Tea mug with lid, Thermal mug 0.5 l, Travel mug steel; field total = 8 (8 of 23 names contain "mug" ignoring case; Espresso cup set does not) (src: BENCH-2; src/catalogue.js:14,17)
- GET /api/products?q=m (1 character) => 200, total = 23, items = first 10 of all products, the search is ignored (src: BENCH-2; src/catalogue.js:14)
- GET /api/products?q=xyz => 200, items = [], total = 0 (no name contains "xyz") (src: BENCH-2; src/catalogue.js:17)
- 1) GET /api/products?q=ZE 2) GET /api/products?q=ECO => 1: items = [Zebra notebook], total = 1; 2: items = [eco bag], total = 1 (upper-case q finds lower-case text) (src: BENCH-2; src/catalogue.js:14)
Not covered: q with spaces (no source states it).

## 2. Customer browses all products A to Z, ignoring letter case [none]
- GET /api/products (no params) => pageSize = 10 and total = 23. Page 1 items in order: Apron, Backpack 20 l, Ceramic mug black, Ceramic mug white, Coffee grinder, Desk lamp, eco bag, Espresso cup set, Fountain pen, Glass mug double wall (src: BENCH-2; src/config.js:8)
- 1) GET /api/products?page=2 2) GET /api/products?page=3 => page 2: Kitchen scale, Lunch box, Mug coaster set, Mug warmer, Notebook A4 lined, Notebook A5 dotted, Pencil set, Pour-over kettle, Tea mug with lid, Thermal mug 0.5 l; page 3: Travel mug steel, Water bottle 0.7 l, Zebra notebook (3 items); "eco bag" is 7th on page 1, not last (src: BENCH-2; src/catalogue.js:15; static #2)
- GET /api/products?q=mug&pageSize=3&page=3 => items = Thermal mug 0.5 l, Travel mug steel (matches 7 and 8 of 8); total = 8 (src: BENCH-2; src/catalogue.js:16)
Not covered: the popularity order (see To confirm).

## 3. Client asks for a page size and a page number [none]
- GET /api/products?pageSize=50 / pageSize=51 / pageSize=0 => 200 with 23 items and total 23 / 400 / 400; body for 400 is {"error":"pageSize must be a whole number from 1 to 50"} (src: BENCH-2; src/catalogue.js:13; src/config.js:9)
- GET /api/products?page=0 => 400, error "page must be a whole number from 1" (only page is invalid, pageSize is the default) (src: BENCH-2; src/catalogue.js:12)
- GET /api/products?page=1&pageSize=1 => items = [Apron], page = 1, pageSize = 1 (src: BENCH-2; src/catalogue.js:17)
Not covered: pageSize 1 and 49; non-numeric values (no source states them).

## 4. Customer reads the price of a product [none]
- 1) Open #/ 2) read the line of "Notebook A5 dotted" (price 12.5) => the text shows "12.50 PLN" (src: BENCH-2; src/store.js:8; public/app.js:13)
- On the same page read "Ceramic mug black" (24.9) and "Apron" (54) => "24.90 PLN" and "54.00 PLN" (src: BENCH-2; public/app.js:13)
- GET /api/products/8 => field price stays the number 12.5; the formatting is only on the page (src: GET /api/products/{id}; src/store.js:8)

## 5. Customer pages through results and gets an empty result [none]
- 1) Open #/ 2) read the pager => "Page 1 of 3", Previous disabled, Next enabled; 3) click Next twice => "Page 3 of 3", Next disabled, Previous enabled (ceil(23/10) = 3) (src: BENCH-2; public/app.js:40-41)
- 1) Type "mug" in the search field 2) click Search => 8 results, "Page 1 of 1", both Previous and Next disabled (ceil(8/10) = 1, the search returns to page 1) (src: BENCH-2; src/catalogue.js:17; public/app.js:30)
- 1) Search "xyz" => the list shows the text "No products found" (src: BENCH-2; public/app.js:39)
Not covered: page after the last page (see To confirm).

## Summary
1 Search "MUG" | none | 4 | high
2 Browse A-Z | none | 3 | high
3 Page size and page | none | 3 | medium
4 Price format | none | 3 | medium
5 Pager and empty text | none | 3 | high

## To confirm
- static #1: the default order is popularity (description) or name A-Z (criteria)? Products have no popularity data (src/store.js:17); checks follow the criteria.
- static #2: is BENCH-2 a fix of the existing code or a new build? The code today differs: case-sensitive search, MAX_PAGE_SIZE 100 (src/config.js:9), total = whole catalogue (src/catalogue.js:17).
- static #3: what must the API return for page 4 of 3 (code: 200, empty items)? What must the pager show for no matches? Not designed.
- "Search should feel instant": no response-time limit is given.