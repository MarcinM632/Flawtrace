BENCH-3 — Discount codes in the cart
Scope: POST /api/cart/discount, GET /api/cart, POST /api/orders and page #/cart on the test environment, account demo@shop.test / Demo12345 (POST /api/auth/login). Before each check empty the cart with DELETE /api/cart/items/{productId}.
Business cases: BC1 Percent code→§1 | BC2 Code minimum→§2 | BC3 Free shipping→§3 | BC4 Second code→§4 | BC5 Order with code→§5 | BC6 Wrong code→§6
Bug patterns: none for shop
Sources: BENCH-3, static-review.md, whitebox-findings.md, src/cart.js, src/discounts.js, src/orders.js, src/config.js, public/app.js

## 1. Customer applies a percent code and sees correct amounts [none]
- 1) POST /api/cart/items {productId:7, quantity:1} (Desk lamp 129.99) 2) POST /api/cart/discount {code:"SAVE10"} => 200; GET /api/cart: subtotal 129.99, discount 13.00 (10% of 129.99 = 12.999, half up), shipping 15.00, total 129.99 - 13.00 + 15.00 = 131.99 (src: BENCH-3; static #6; src/discounts.js:16)
- Same cart, code "WINTER15" => discount 19.50 (15% of 129.99 = 19.4985, half up), shipping 15.00, total 129.99 - 19.50 + 15.00 = 125.49 (src: BENCH-3; src/discounts.js:16)
Not covered: FIXED20 amount maths beyond §2.

## 2. Customer is at or below the minimum subtotal of a code [none]
- 1) add productId 8 (Notebook A5, 12.50) quantity 8 = 100.00 2) apply "SAVE10" => 200; discount 10.00, shipping 15.00, total 105.00 (src: BENCH-3 "Exactly 100.00 is enough"; src/cart.js:42)
- 1) empty the cart, add productId 15 (Kitchen scale, 99.00) quantity 1 2) apply "SAVE10" => 422 {"error":"Order too small for this code"}; GET /api/cart: codes empty, discount 0 (src: BENCH-3; src/cart.js:42)
- 1) add productId 10 (Fountain pen, 149.00) 2) apply "FIXED20" => 422 "Order too small for this code" 3) add productId 8 quantity 1 (subtotal 161.50) 4) apply "FIXED20" => 200; discount 20.00, shipping 15.00, total 161.50 - 20.00 + 15.00 = 156.50 (src: BENCH-3; src/discounts.js:4)
Not covered: nothing

## 3. Customer with a subtotal of 200.00-299.99 pays no shipping [none]
- 1) add productId 12 (Backpack 20 l, 199.00) and productId 8 quantity 1 (subtotal 211.50) 2) GET /api/cart without a code => shipping 0.00, total 211.50 (src: BENCH-3 "free from an item subtotal of 200.00")
- Same cart, apply "FIXED20" => discount 20.00, shipping 0.00, total 211.50 - 20.00 = 191.50 (src: BENCH-3)
- Same cart with productId 8 removed (subtotal 199.00), apply "WINTER15" => shipping 15.00, discount 29.85 (15% of 199.00), total 199.00 - 29.85 + 15.00 = 184.15 (src: BENCH-3; src/cart.js:13)
Not covered: nothing

## 4. Customer applies a second or repeated code [none]
- 1) add productId 7 quantity 2 (subtotal 259.98, shipping 0.00) 2) apply "WINTER15" => 200; codes ["WINTER15"], discount 39.00 (38.997 half up), total 220.98 (src: BENCH-3; src/discounts.js:16)
- 3) apply "SAVE10" => 200; GET /api/cart: codes ["SAVE10"] (one element), discount 26.00 (25.998 half up), total 233.98, not 65.00 off (src: BENCH-3 "replaces the first"; src/cart.js:43; openapi.json maxItems 1)
- 4) apply "SAVE10" again => codes still one element, discount 26.00, total 233.98 (src: BENCH-3; src/cart.js:43)
Not covered: a rejected second code (see To confirm).

## 5. Customer places the order with a code [none]
- 1) empty the cart, add productId 7 quantity 1 2) apply "SAVE10" 3) POST /api/orders => 201; order total 131.99, discount 13.00, code "SAVE10" (src: BENCH-3 "same total as the cart ... keeps the applied code"; static #2; src/orders.js:11)
- 4) GET /api/orders/{id} of that order => total 131.99, discount 13.00, code "SAVE10" (src: BENCH-3; GET /api/orders/{id})
- Order with no code: add productId 7, POST /api/orders => total 144.99, discount 0, code null (src: BENCH-3; src/cart.js:15)
Not covered: the content of the cart after the order (see To confirm).

## 6. Customer enters a wrong code on the cart page [none]
- 1) add productId 7 2) POST /api/cart/discount {code:"NOPE"} => 404 {"error":"Unknown code"}; GET /api/cart: codes empty (src: BENCH-3; src/cart.js:40)
- {code:"OLD5"} => 422 {"error":"Code expired"} (OLD5 expired 2025-12-31, today is 2026-12-17); codes empty (src: BENCH-3; src/cart.js:41)
- Page #/cart, type "SAVE10", Apply => text "Code applied: SAVE10" in #codeMsg and "-13 PLN" in #discount (src: BENCH-3; public/app.js:94; public/app.js:13; public/app.js:84)
- Page #/cart, type "NOPE", Apply => #codeMsg shows "Unknown code", not "Code applied: NOPE"; no #discount line; total unchanged (src: BENCH-3; public/app.js:94)
Not covered: nothing

## Summary
1 | none | 2 | high
2 | none | 3 | high
3 | none | 3 | high
4 | none | 3 | high
5 | none | 3 | high
6 | none | 4 | medium

## To confirm
- static #1: lower-case "save10": the contract and the criteria say case-insensitive, the dev comment and src/discounts.js:9 say exact case. Which one is current?
- static #3: after a rejected second code (e.g. "NOPE" while "WINTER15" is applied), does the first code stay?
- static #2: what do the order fields discount and code hold when no code was applied (0 and null assumed)?
- Does the cart still hold the code after the order is placed? The last day 2026-12-31 cannot be reached (today 2026-12-17); how to set the clock?