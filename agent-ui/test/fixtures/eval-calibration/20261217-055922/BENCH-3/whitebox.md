BENCH-3
whitebox: 8 files read | diff: 271 lines | mode: whitebox | repos: 1 | contacts: 4 | callers: 6 | edge: 8 | maps: 6 | reqs: 2/10
1. Order ignores the discount and does not keep the code
Actual: `POST /api/orders` builds the order with `total: cart.r2(v.subtotal + shipping)` and no `discount` or `code` field. The order total is higher than the cart total. The code stays in the cart after the order, because only `c.items = []` is cleared.
Expected: "The order placed from the cart has the same total as the cart, discount included, and keeps the applied code." (src: BENCH-3 task); order total = cart total, order has `code` and `discount`.
Why it matters: Trigger: any customer who applies a code and places the order; Effect: customer pays the full price, the order record has no discount or code, and the next cart still holds the old code; Affects: every order with a code; Detectability: silent; Severity: critical; Confidence: confirmed (src: src/orders.js:11)
Steps to reproduce: 1) POST /api/auth/login {"email":"demo@shop.test","password":"Demo12345"} on http://127.0.0.1:46615 2) POST /api/cart/items {"productId":7,"quantity":1} (Desk lamp 129.99) 3) POST /api/cart/discount {"code":"WINTER15"} and note `total` of the cart 4) POST /api/orders 5) Compare `total` of the order with the cart total, check that `code` and `discount` are missing, then GET /api/cart and see `codes` still ["WINTER15"]
Evidence: src/orders.js:11 `total: cart.r2(v.subtotal + shipping)`; src/orders.js:13 `c.items = [];`
2. Discount is calculated on subtotal plus shipping and rounded down
Actual: `Math.floor((subtotal + shipping) * def.value / 100)`. SAVE10 on 129.99 gives 14, not 13.00. SAVE10 on 100.00 gives 11, not 10.00. The result is always a whole number.
Expected: "The discount is taken off the item subtotal only, never off the shipping. The amount is rounded half up to 2 decimals (10% of 129.99 is 13.00)." (src: BENCH-3 task); discount 13.00 and total 131.99.
Why it matters: Trigger: any percent code (SAVE10, WINTER15) on a cart with shipping; Effect: wrong discount and wrong total; Affects: every customer using a percent code; Detectability: silent; Severity: high; Confidence: confirmed (src: src/discounts.js:16)
Steps to reproduce: 1) Log in as demo@shop.test / Demo12345 2) POST /api/cart/items {"productId":7,"quantity":1} 3) POST /api/cart/discount {"code":"SAVE10"} 4) Read `discount` 14 and `total` 130.99 instead of 13 and 131.99
Evidence: src/discounts.js:16 `return Math.floor((subtotal + shipping) * def.value / 100);`
3. Free-shipping threshold changed from 200 to 300
Actual: `FREE_SHIPPING_FROM` is 300. A cart of 211.50 pays 15.00 shipping.
Expected: "Shipping is 15.00 and is free from an item subtotal of 200.00 (the free-shipping rule does not change with this ticket)." (src: BENCH-3 task); shipping 0.00 from 200.00.
Why it matters: Trigger: any cart with an item subtotal from 200.00 to 299.99; Effect: customer is charged 15.00 shipping that should be free; Affects: all customers, with or without a code; Detectability: silent; Severity: high; Confidence: confirmed (src: src/config.js:4)
Steps to reproduce: 1) Log in as demo@shop.test 2) POST /api/cart/items {"productId":12,"quantity":1} and {"productId":8,"quantity":1} (199 + 12.5 = 211.5) 3) GET /api/cart: `shipping` is 15, expected 0
Evidence: src/config.js:4 `FREE_SHIPPING_FROM: 300,` (before: 200 in kod-przed, src/config.js:4)
4. A second code is added, not replaced
Actual: `cartOf(user).codes.push(code)` keeps all codes, and `view` sums their discounts. The same code applied twice counts twice. This also breaks the contract `maxItems: 1` for `codes`.
Expected: "Only one code per cart: applying a second code replaces the first, the discounts never add up." (src: BENCH-3 task); `codes` holds one code.
Why it matters: Trigger: customer enters a second code or repeats one; Effect: discounts add up, the shop loses margin; Affects: any customer, easy to exploit; Detectability: silent; Severity: high; Confidence: confirmed (src: src/cart.js:43)
Steps to reproduce: 1) Log in and add productId 7 quantity 1 2) POST /api/cart/discount {"code":"SAVE10"} 3) POST /api/cart/discount {"code":"WINTER15"} 4) Response `codes` is ["SAVE10","WINTER15"]; a repeat of SAVE10 gives ["SAVE10","SAVE10"]
Evidence: src/cart.js:43 `cartOf(user).codes.push(code);`; src/cart.js:14 `cart.codes.reduce((s, c) =>`
5. The last day of a code is already expired
Actual: `now < new Date(def.validUntil).getTime()` compares with midnight at the start of 2026-12-31. From 2026-12-31 00:00 UTC SAVE10 returns 422 "Code expired".
Expected: "A code is valid through its last day (SAVE10 still works on 2026-12-31)." (src: BENCH-3 task); accepted on 2026-12-31.
Why it matters: Trigger: any order on the last day of a code; Effect: valid codes are refused; Affects: all customers on that day, also WINTER15, SAVE10, FIXED20; Detectability: loud; Severity: high; Confidence: confirmed (src: src/discounts.js:12)
Steps to reproduce: 1) Set the test environment clock to 2026-12-31 12:00 or run on that date (assumption: the environment allows it) 2) Log in, add productId 7 3) POST /api/cart/discount {"code":"SAVE10"} 4) Observe 422 "Code expired", expected 200
Evidence: src/discounts.js:12 `const isValid = (def, now = Date.now()) => now < new Date(def.validUntil).getTime();`
6. Codes are case-sensitive; the sources conflict
Actual: `CODES[String(code || '').trim()]` is an exact lookup, so "save10" returns 404 "Unknown code". The stored code is also the raw typed text.
Expected: "Codes are case-insensitive" (src: BENCH-3 task); a lower-case code works like the upper-case one. The dev comment in the task says the opposite (codes typed exactly as on the voucher), and the OpenAPI field description says Case-insensitive (src: openapi.json DiscountRequest). The sources disagree; the acceptance criterion and the contract agree, so this report follows them.
Why it matters: Trigger: customer types a code in lower case; Effect: "Unknown code" for a valid code; Affects: customers typing codes by hand; Detectability: loud; Severity: medium; Confidence: assumption: the comment is older than the acceptance criterion, no source gives dates
Steps to reproduce: 1) Log in, add productId 7 2) POST /api/cart/discount {"code":"save10"} 3) Observe 404 "Unknown code", expected 200
Evidence: src/discounts.js:9 `const find = (code) => CODES[String(code || '').trim()] || null;`
7. Cart page always shows "Code applied", also for a rejected code
Actual: the form handler ignores the response, re-renders the cart and then sets "Code applied: " plus the typed text. After an error the message still says applied, and the server error is not shown.
Expected: "an invalid code shows the error message from the server and no discount." (src: BENCH-3 task); the page shows "Unknown code" and no "Code applied".
Why it matters: Trigger: customer enters a wrong, expired or too-small-cart code; Effect: false confirmation, no discount in the totals; Affects: every customer who mistypes a code; Detectability: silent; Severity: high; Confidence: confirmed (src: public/app.js:94)
Steps to reproduce: 1) Sign in on #/cart as demo@shop.test with productId 7 in the cart 2) Type "BADCODE" in field Discount code, click Apply 3) `#codeMsg` shows "Code applied: BADCODE", `#discount` is absent
Evidence: public/app.js:92-94 `await call('POST', '/api/cart/discount', { code }); await cartPage(); $('#codeMsg').textContent = 'Code applied: ' + code;`
8. Object property names pass as codes and return "Code expired"
Actual: `CODES["constructor"]` is a truthy inherited value, so `find` returns it. `isValid` is false, so the response is 422 "Code expired". The same happens for "toString" and "__proto__".
Expected: "An unknown code returns 404" "Unknown code" (src: BENCH-3 task); 404 "Unknown code".
Why it matters: Trigger: a customer or a tester sends such a string; Effect: wrong status and message; Affects: very few users; Detectability: loud; Severity: low; Confidence: confirmed (src: src/discounts.js:9)
Steps to reproduce: 1) Log in 2) POST /api/cart/discount {"code":"constructor"} 3) Observe 422 "Code expired", expected 404 "Unknown code"
Evidence: src/discounts.js:9 `CODES[String(code || '').trim()] || null`
9. The code is not checked again after the cart changes
Actual: the minimum is checked only in `applyCode`. `view` applies the stored code to any later subtotal. Removing items keeps SAVE10 or FIXED20 although the subtotal fell below 100 or 150.
Expected: "A subtotal below the minimum returns 422 "Order too small for this code"" (src: BENCH-3 task); the discount does not apply below the minimum (assumption: the task does not say what happens after removal).
Why it matters: Trigger: customer applies a code, then removes items; Effect: discount below the minimum; Affects: customers who edit the cart after the code; Detectability: silent; Severity: medium; Confidence: assumption: the task defines the check only at apply time
Steps to reproduce: 1) Log in, add productId 12 (199) and POST /api/cart/discount {"code":"FIXED20"} 2) DELETE /api/cart/items/12 after adding productId 8 (12.5) 3) GET /api/cart shows `discount` still 12.5 for subtotal 12.5 (FIXED20 needs 150)
Evidence: src/cart.js:42 minimum checked only in `applyCode`; src/cart.js:14 `view` has no check
Integrations: frontend app.js → GET /api/cart: reads `c.codes` and `c.discount`, which exist (src: public/app.js:84); frontend app.js → POST /api/cart/discount: ignores status (src: public/app.js:92); orders.place → cart.view: uses only subtotal and items, drops `codes` and `discount` (src: src/orders.js:9-11); openapi.json → code: Order.discount, Order.code and Cart.codes maxItems 1 are not met (src: openapi.json Order, Cart)
Outside the change: callers of `cart.view` checked: 6 (server.js:44, cart.js:26,34,42,44, orders.js:9); `FREE_SHIPPING_FROM` has 3 users (cart.js:13, orders.js:10, config.js:4), orders.js:10 now also uses 300 and stays consistent with the cart; the hunk in config.js is not explained by the ticket and is a regression (finding 3); `cartOf` default now has `codes`, and old carts created before the change would have no `codes` (in-memory store, lost on restart, so not reachable)
Check by hand: whether free shipping and the minimum use the subtotal before or after the discount (task says "item subtotal", the order of the checks is not written; the code uses the subtotal before the discount); whether a cart with no items accepts WINTER15 (no source says; code accepts it with 0.00); the behaviour on 2026-12-31 needs a clock set on the environment; the dev comment date
Checked and clean: server.js: route `POST /api/cart/discount` added (src: server.js:46) after the auth check `if (!user) return send(res, 401, { error: 'Sign in first' });` (src: server.js:41), so unsigned calls get 401, body parse errors return 400 (src: server.js:43); src/cart.js: 404 "Unknown code", 422 "Code expired" and 422 "Order too small for this code" texts match the task, exactly 100.00 passes `< def.minSubtotal`, total formula `subtotal - discount + shipping` matches (finding 4 and 9 listed); src/discounts.js: OLD5 expires 2025-12-31 and gives "Code expired", FIXED20 amount capped at subtotal; openapi.json: path, status codes 401/404/422 and descriptions match the code, the Order, Cart.codes and case-insensitive contract differ from the code (findings 1, 4, 6); public/app.js: discount line and form render only with items and codes, text escaped with `esc`; src/config.js: only the value of FREE_SHIPPING_FROM changed (finding 3)