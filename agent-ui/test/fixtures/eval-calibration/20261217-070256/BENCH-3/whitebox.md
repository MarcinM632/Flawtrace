BENCH-3
whitebox: 6 files read | diff: 272 lines | mode: whitebox | repos: 1 | contacts: 4 | callers: 5 | edge: 10 | maps: 5 | reqs: 3/10
1. Order ignores the discount and keeps the code in the cart
Actual: `orders.place` builds the order with `total: cart.r2(v.subtotal + shipping)` and no discount or code field. After the order only `c.items = []` is cleared, so `c.codes` stays in the next cart.
Expected: "The order placed from the cart has the same total as the cart, discount included, and keeps the applied code."; the order total equals the cart total and the order has the code.
Why it matters: Trigger: any customer who applies a code and places the order; Effect: the customer is charged the full price, the code is lost, and the old code reappears in the next cart without a minimum check; Affects: every customer using a code; Detectability: silent; Severity: critical; Confidence: confirmed (src: src/orders.js:11)
Steps to reproduce: 1) Sign in as demo@shop.test / Demo12345. 2) POST /api/cart/items {"productId":7,"quantity":1} (Desk lamp 129.99). 3) POST /api/cart/discount {"code":"WINTER15"}. 4) GET /api/cart: total shown with discount. 5) POST /api/orders: order total = 144.99 (subtotal 129.99 + shipping 15), no `discount`, no `code`. 6) POST /api/cart/items {"productId":8,"quantity":1} and GET /api/cart: `codes` still contains "WINTER15".
Evidence: src/orders.js:11 `total: cart.r2(v.subtotal + shipping)`; src/orders.js:13 `c.items = [];`
2. Second code adds to the first instead of replacing it
Actual: `cartOf(user).codes.push(code)` appends. `view` sums the amounts of all codes. The same code applied twice counts twice.
Expected: "Only one code per cart: applying a second code replaces the first, the discounts never add up."; one code in `codes`, one discount.
Why it matters: Trigger: a customer enters a second code or the same code again; Effect: the discount is multiplied and the shop loses margin; Affects: any customer who tries two codes; Detectability: silent; Severity: high; Confidence: confirmed (src: src/cart.js:43)
Steps to reproduce: 1) Sign in as demo@shop.test. 2) POST /api/cart/items {"productId":7,"quantity":1}. 3) POST /api/cart/discount {"code":"SAVE10"} then {"code":"WINTER15"}. 4) GET /api/cart: `codes` = ["SAVE10","WINTER15"], `discount` = 35 instead of 19.50 (WINTER15 only).
Evidence: src/cart.js:43 `cartOf(user).codes.push(code);`; src/cart.js:14 `cart.codes.reduce((s, c) => s + ...`
3. Percent discount is rounded down and calculated on subtotal plus shipping
Actual: `Math.floor((subtotal + shipping) * def.value / 100)`. For 129.99 and SAVE10 the discount is 14 and the total 130.99.
Expected: "The discount is taken off the item subtotal only, never off the shipping. The amount is rounded half up to 2 decimals (10% of 129.99 is 13.00)."; discount 13.00, total 131.99.
Why it matters: Trigger: any percent code; Effect: wrong discount amount in cart (shipping discounted, cents dropped); Affects: every customer using SAVE10 or WINTER15; Detectability: silent; Severity: high; Confidence: confirmed (src: src/discounts.js:16)
Steps to reproduce: 1) Sign in as demo@shop.test. 2) POST /api/cart/items {"productId":7,"quantity":1}. 3) POST /api/cart/discount {"code":"SAVE10"}. 4) GET /api/cart: `discount` 14 and `total` 130.99; expected 13 and 131.99.
Evidence: src/discounts.js:16 `return Math.floor((subtotal + shipping) * def.value / 100)` ; src/cart.js:14 passes `shipping`.
4. Free shipping threshold changed from 200 to 300
Actual: `FREE_SHIPPING_FROM: 300`.
Expected: "Shipping is 15.00 and is free from an item subtotal of 200.00 (the free-shipping rule does not change with this ticket)."; free shipping from 200.00.
Why it matters: Trigger: any cart with subtotal from 200.00 to 299.99; Effect: customers are charged 15.00 shipping wrongly, in cart and order; Affects: all customers, not only code users; Detectability: silent; Severity: high; Confidence: confirmed (src: src/config.js:4)
Steps to reproduce: 1) Sign in as demo@shop.test. 2) POST /api/cart/items productId 12 (Backpack 199) quantity 1 and productId 11 (Pencil set 22) quantity 1. 3) GET /api/cart: subtotal 221, `shipping` 15; expected 0.
Evidence: src/config.js:4 `FREE_SHIPPING_FROM: 300,` (before: 200)
5. Code is not valid on its last day
Actual: `now < new Date(def.validUntil).getTime()` compares with midnight UTC at the start of 2026-12-31, so the code is expired during that whole day.
Expected: "A code is valid through its last day (SAVE10 still works on 2026-12-31)."; SAVE10 accepted on 2026-12-31.
Why it matters: Trigger: any apply on the last day of validity (2026-12-31, and 2025-12-31 for OLD5); Effect: 422 "Code expired" one day too early; Affects: customers on the last day; Detectability: loud; Severity: medium; Confidence: confirmed (src: src/discounts.js:12)
Steps to reproduce: 1) Set the test environment clock to 2026-12-31 12:00. 2) Sign in as demo@shop.test, add productId 7. 3) POST /api/cart/discount {"code":"SAVE10"}: returns 422 "Code expired"; expected 200.
Evidence: src/discounts.js:12 `const isValid = (def, now = Date.now()) => now < new Date(def.validUntil).getTime();`
6. Codes are case-sensitive, contrary to the criterion and to the OpenAPI contract
Actual: `CODES[String(code || '').trim()]` is an exact match, so "save10" returns 404 "Unknown code".
Expected: "Codes are case-insensitive: "save10" works like "SAVE10"." (src: BENCH-3 acceptance criteria); "save10" is accepted. Conflicting source: "codes must be typed exactly as printed on the voucher." (src: BENCH-3 comment (dev)); the OpenAPI description of `code` is Case-insensitive (src: openapi.json).
Why it matters: Trigger: a customer types a lower-case code; Effect: valid code rejected; Affects: customers typing codes by hand; Detectability: loud; Severity: medium; Confidence: confirmed (src: src/discounts.js:9); which rule wins is an open question for the author.
Steps to reproduce: 1) Sign in as demo@shop.test, add productId 7. 2) POST /api/cart/discount {"code":"save10"}: 404 "Unknown code"; criterion expects 200.
Evidence: src/discounts.js:9 `const find = (code) => CODES[String(code || '').trim()] || null;`
7. Cart page shows "Code applied" for any code and hides the server error
Actual: the form handler ignores the response of `call` and always sets `'Code applied: ' + code`. The server error is never shown.
Expected: "On the cart page, a valid code shows "Code applied: <CODE>"; an invalid code shows the error message from the server and no discount."
Why it matters: Trigger: a customer enters an unknown, expired or too-small code on #/cart; Effect: the page says the code was applied while no discount exists; Affects: all customers using the UI; Detectability: silent; Severity: high; Confidence: confirmed (src: public/app.js:94)
Steps to reproduce: 1) Open #/cart as demo@shop.test with productId 8 in the cart. 2) Enter "BAD" and press Apply. 3) The page shows "Code applied: BAD"; expected the text "Unknown code".
Evidence: public/app.js:92 `await call('POST', '/api/cart/discount', { code });` and public/app.js:94 `$('#codeMsg').textContent = 'Code applied: ' + code;`
8. Names of Object.prototype are treated as codes
Actual: `CODES['constructor']` is truthy, so `find` returns it, `isValid` gets NaN and the answer is 422 "Code expired" instead of 404.
Expected: "An unknown code returns 404 "Unknown code"."
Why it matters: Trigger: input "constructor", "toString"; Effect: wrong status and message; Affects: rare, any user; Detectability: loud; Severity: low; Confidence: confirmed (src: src/discounts.js:9)
Steps to reproduce: 1) Sign in as demo@shop.test. 2) POST /api/cart/discount {"code":"constructor"}: 422 "Code expired"; expected 404 "Unknown code".
Evidence: src/discounts.js:9 `CODES[String(code || '').trim()] || null`
Integrations: POST /api/cart/discount → cart.applyCode: routed behind the sign-in check (src: server.js:41); cart.view → orders.place: discount and codes not carried to the order (src: src/orders.js:11); openapi.json Order.discount/code → orders.place: documented but never written (src: src/orders.js:11); /api/cart → public/app.js: `codes` and `discount` read, error of discount call dropped (src: public/app.js:92)
Outside the change: callers of `view` (cart.js addItem, removeItem, applyCode, server.js GET, orders.place) checked, 5 total; orders.place still duplicates the shipping rule and ignores the discount; FREE_SHIPPING_FROM consumers cart.js:13 and orders.js:10 both changed by config; removeItem leaves a code applied after the subtotal falls under its minimum (src/cart.js:29-35), and a rejected second code leaves the first (src/cart.js:43): the rule for both is not stated in the task, see static-review findings 2 and 3.
Check by hand: whether the code must be revalidated after removing items or at order time; whether free shipping is judged before or after the discount; whether FIXED20 is capped when the subtotal falls under 150; the case-rule conflict (criterion vs dev comment); the last-day case needs a clock set to 2026-12-31.
Checked and clean: openapi.json: new path, 401/404/422 codes and Cart fields match the code (the `maxItems` 1 is not enforced, see finding 2), the case description is in finding 6; server.js: route registered after the sign-in check, body null handled; src/cart.js: 404 and 422 messages, minimum check `< def.minSubtotal` accepts exactly 100.00, total formula correct; src/discounts.js: table values equal the task, FIXED20 uses `Math.min(def.value, subtotal)`; public/app.js: discount row rendered from `codes`, escaped with `esc`; src/config.js: see finding 4.