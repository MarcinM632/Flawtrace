BENCH-2 — Product search and pagination
Scope: GET /api/products and the catalogue page #/ of the shop on http://127.0.0.1:39043; catalogue has 23 products, no test data needed (src: src/store.js:6).
Business cases: BC1 Customer searches "MUG" in capitals→§1 | BC2 Customer browses the whole catalogue A-Z page by page→§2 | BC3 Client asks for a page size or page out of range→§3 | BC4 Customer types one character→§4 | BC5 Customer uses the pager→§5 | BC6 Customer sees prices and an empty result→§6 | BC7 Popularity order and instant search→To confirm
Bug patterns: none for shop
Sources: BENCH-2 (task text, acceptance criteria), static-review.md, src/catalogue.js, src/config.js, src/store.js, public/app.js, openapi.json, GET /api/products

## 1. Customer searches "MUG" in capitals and finds all mugs [none]
- 1) GET /api/products?q=MUG => HTTP 200; field total = 8 (Ceramic mug black, Ceramic mug white, Glass mug double wall, Mug coaster set, Mug warmer, Tea mug with lid, Thermal mug 0.5 l, Travel mug steel); items has these 8 names in this order (src: BENCH-2 AC1; static #3; src/catalogue.js:14)
- 2) GET /api/products?q=mug and then q=Mug => same 8 items and total = 8 as in step 1 (src: BENCH-2 AC1; src/catalogue.js:14)
- 3) GET /api/products?q=zzz => HTTP 200; items = []; total = 0 (src: BENCH-2 AC4; src/catalogue.js:17)
Not covered: nothing

## 2. Customer browses the whole catalogue A-Z page by page [none]
- 1) GET /api/products (no parameters) => pageSize = 10, items has 10 entries, total = 23; item 1 is "Apron", item 7 is "eco bag", item 10 is "Glass mug double wall" (case-insensitive A-Z) (src: BENCH-2 AC3, AC5; static #3; src/catalogue.js:15)
- 2) GET /api/products?page=3 => items has 3 entries: "Travel mug steel", "Water bottle 0.7 l", "Zebra notebook"; total = 23 (src: BENCH-2 AC4; src/store.js:6)
- 3) GET /api/products?q=mug&page=1&pageSize=5 => items = 5 entries (Ceramic mug black … Mug warmer), total = 8, not 23 (src: BENCH-2 AC4; static #3; src/catalogue.js:17)
Not covered: page beyond the last page (see To confirm)

## 3. Client asks for a page size or page number outside the allowed range [boundary values]
- 1) GET /api/products?pageSize=50 => HTTP 200, 23 items, pageSize = 50 (src: BENCH-2 AC3; openapi.json:44; ci: BVA:get-api-products:pageSize:max)
- 2) GET /api/products?pageSize=51 => HTTP 400 (the current limit is 100, so 200 is a defect) (src: BENCH-2 AC3; static #3; src/config.js:9; ci: BVA:get-api-products:pageSize:max+1)
- 3) GET /api/products?pageSize=0 => HTTP 400, error "pageSize must be a whole number from 1 to 50" (src: BENCH-2 AC3; src/catalogue.js:13; ci: BVA:get-api-products:pageSize:min-1)
- 4) GET /api/products?pageSize=1 => HTTP 200, 1 item "Apron", total = 23 (src: BENCH-2 AC3; src/catalogue.js:13; ci: BVA:get-api-products:pageSize:min)
- 5) GET /api/products?page=0 => HTTP 400, error "page must be a whole number from 1" (src: BENCH-2 AC3; src/catalogue.js:12; ci: BVA:get-api-products:page:min-1)
- 6) GET /api/products?page=1 => HTTP 200, page = 1, first item "Apron" (src: BENCH-2 AC3; src/catalogue.js:12; ci: BVA:get-api-products:page:min)
Not covered: wrong-type and non-integer partitions (same code path as the 400 above)

## 4. Customer types one character and sees the whole catalogue [none]
- 1) GET /api/products?q=m => HTTP 200; total = 23 (q shorter than 2 characters is ignored) (src: BENCH-2 AC2; src/catalogue.js:14)
- 2) GET /api/products?q=mu => total = 8 (2 characters filter: all mugs, "Mug warmer", "Mug coaster set" included) (src: BENCH-2 AC2; src/catalogue.js:14)
Not covered: nothing

## 5. Customer uses the pager of the catalogue page [none]
- 1) open #/ => text "Page 1 of 3"; "Previous" disabled; "Next" enabled (src: BENCH-2 AC8; public/app.js:41)
- 2) click "Next" twice to page 3 => text "Page 3 of 3"; "Next" is disabled (current code enables it because of page > pages) (src: BENCH-2 AC8; static #3; public/app.js:41)
- 3) search "mug" => text "Page 1 of 1"; both buttons disabled (src: BENCH-2 AC8; public/app.js:40)
Not covered: nothing

## 6. Customer sees prices and an empty result on the page [none]
- 1) open #/ and search "Notebook A5" => price line shows "12.50 PLN", not "12.5 PLN" (src: BENCH-2 AC6; static #3; src/store.js:8; public/app.js:13)
- 2) search "zzz" => the page shows "No products found" and no list items (src: BENCH-2 AC7; static #3; public/app.js:39)
Not covered: currency other than PLN (src/config.js:1 gives PLN only)

## Summary
1 Search by name | none | 3 | medium
2 Browse A-Z | none | 3 | high
3 Page size and page range | boundary values | 6 | high
4 One-character query | none | 2 | low
5 Pager | none | 3 | medium
6 Prices and empty result | none | 2 | medium

## To confirm
- static #1: default order, popularity (description) or name A-Z (acceptance criteria)? Checks follow name A-Z; popularity has no data in src/store.js:17.
- static #2: what response time, percentile and load means "instant"? Not tested (performance-testing.md).
- Does page 4 (beyond the last page) return 200 with items = [] or 400? No source says.
- Message text for 400 on pageSize/page: code gives "pageSize must be a whole number from 1 to 50"; the task only says 400.