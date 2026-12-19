BENCH-3 — Discount codes in the cart
Scope: black-box checks of POST /api/cart/discount, GET /api/cart, POST /api/orders and page #/cart on the test environment, account demo@shop.test. Start each check with an empty cart (DELETE /api/cart/items/{productId} for every line). Products: id 7 Desk lamp 129.99, id 8 Notebook A5 12.50, id 10 Fountain pen 149.00, id 12 Backpack 199.00, id 15 Kitchen scale 99.00.
Business cases: BC1 Customer applies a valid code and sees the right amounts→§1 | BC2 Customer tries a second code→§2 | BC3 Customer enters a code that cannot be used→§3 | BC4 Customer works on the cart page→§4 | BC5 Customer places the order with a code→§5 | BC6 Code on its last day, cart changes after applying→To confirm
Flow: none (no tester flow in the task)
Bug patterns: none for shop
Sources: BENCH-3 (description, codes, criteria, dev comment); src/cart.js; src/discounts.js; src/orders.js; src/config.js; public/app.js; openapi.json; static-review.md; whitebox-findings.md

## 1. Customer applies a valid code and sees the right amounts [none]
- 1) POST /api/cart/items {productId:7, quantity:1}; 2) POST /api/cart/discount {"code":"SAVE10"}; 3) GET /api/cart => subtotal 129.99, codes ["SAVE10"], discount 13.00 (10% of 129.99 = 12.999, half up), shipping 15.00, total 129.99 - 13.00 + 15.00 = 131.99 (src: BENCH-3 criteria; static #8; src/discounts.js:16)
- 1) add productId 10 quantity 1 and productId 8 quantity 1 (subtotal 161.50); 2) apply "FIXED20"; 3) GET /api/cart => discount 20.00, shipping 15.00, total 161.50 - 20.00 + 15.00 = 156.50 (src: BENCH-3 Codes; src/discounts.js:17)
- 1) add productId 8 quantity 16 (subtotal 200.00); 2) apply "SAVE10"; 3) GET /api/cart => discount 20.00, shipping 0.00 (free from 200.00), total 180.00 (src: BENCH-3 criteria; whitebox #4; src/config.js:4)
- 1) add productId 12 quantity 1 (subtotal 199.00); 2) apply "WINTER15"; 3) GET /api/cart => discount 29.85, shipping 15.00, total 184.15 (src: BENCH-3 Codes; src/config.js:4)
Not covered: nothing

## 2. Customer tries a second code [none]
- 1) add productId 7 quantity 1; 2) apply "SAVE10"; 3) apply "WINTER15"; 4) GET /api/cart => codes ["WINTER15"], discount 19.50 (15% of 129.99 = 19.4985), total 129.99 - 19.50 + 15.00 = 125.49 (src: BENCH-3 criteria; whitebox #2; src/cart.js:43)
- 1) add productId 7 quantity 1; 2) apply "SAVE10" twice; 3) GET /api/cart => codes has one entry, discount 13.00, total 131.99 (src: BENCH-3 criteria; src/cart.js:14)
Not covered: a rejected second code after a valid first one (see To confirm, static #2)

## 3. Customer enters a code that cannot be used [none]
- 1) add productId 7 quantity 1; 2) apply "NOSUCH" => 404 error "Unknown code"; GET /api/cart: codes [], discount 0.00, total 144.99 (src: BENCH-3 criteria; src/cart.js:40)
- 1) add productId 7 quantity 1; 2) apply "OLD5" (expired 2025-12-31, today 2026-12-17) => 422 "Code expired"; discount 0.00 (src: BENCH-3 Codes; src/cart.js:41)
- 1) add productId 15 quantity 1 (99.00); 2) apply "SAVE10" => 422 "Order too small for this code"; 3) empty the cart, add productId 8 quantity 8 (exactly 100.00); 4) apply "SAVE10" => 200, discount 10.00, shipping 15.00, total 105.00 (src: BENCH-3 criteria; src/cart.js:42)
- 1) add productId 10 quantity 1 (149.00); 2) apply "FIXED20" => 422 "Order too small for this code" (149.00 < 150.00) (src: BENCH-3 Codes; src/cart.js:42)
Not covered: field validation of the request body (not in the ticket)

## 4. Customer works on the cart page [none]
- 1) sign in on #/login, add productId 7 quantity 1; 2) open #/cart, type "NOSUCH", click Apply => #codeMsg shows "Unknown code", it does not show "Code applied", and no discount line is shown (src: BENCH-3 criteria; public/app.js:94)
- 1) open #/cart with productId 7; 2) type "OLD5", click Apply => #codeMsg shows "Code expired", no discount line (src: BENCH-3 criteria; public/app.js:92)
- 1) open #/cart with productId 7; 2) type "SAVE10", click Apply => #codeMsg "Code applied: SAVE10", #discount "-13.00", #shipping 15.00, #total 131.99 (src: BENCH-3; public/app.js:84)
- 1) type "save10", click Apply => 200 and #discount "-13.00", as for "SAVE10" (src: BENCH-3 criteria; openapi.json:845; conflict in To confirm, static #1)
Not covered: layout and styling

## 5. Customer places the order with a code [none]
- 1) add productId 7 quantity 1; 2) apply "SAVE10"; 3) POST /api/orders => 201, order fields subtotal 129.99, discount 13.00, shipping 15.00, total 131.99, code "SAVE10"; 4) GET /api/cart => items [] (src: BENCH-3 criteria; whitebox #1; src/orders.js:11)
- 1) add productId 8 quantity 16; 2) GET /api/cart total; 3) POST /api/orders => shipping 0.00 and total 200.00, equal to the cart total (src: BENCH-3 criteria; src/orders.js:10)
- 1) add productId 12 quantity 1; 2) apply "FIXED20"; 3) POST /api/orders => total 199.00 - 20.00 + 15.00 = 194.00, code "FIXED20", same as GET /api/cart before the order (src: BENCH-3 criteria; src/orders.js:11)
Not covered: order history screens

## Summary
1 Valid code amounts | none | 4 | high (money)
2 Second code | none | 2 | high
3 Unusable code | none | 4 | medium
4 Cart page | none | 4 | medium
5 Order with code | none | 3 | high (money)

## To confirm
- static #1: is "save10" accepted (criteria, openapi.json:845) or 404 "Unknown code" (dev comment, src/discounts.js:9)? Section 4 follows the criteria.
- static #2: when SAVE10 is applied and the next code is unknown, does the cart keep SAVE10?
- static #3: are the minimum and the last day checked again after removing an item or at the order? The last day 2026-12-31 cannot be reached (today 2026-12-17).
- Does the cart keep the code after the order is placed? The message letter case ("<CODE>" vs typed text) and the test account prefix in how-we-test.md are not stated.