BENCH-3 — Discount codes in the cart
Repo/mode: shop, whitebox (existing system = develop, author's reading = feature/BENCH-3-discount-codes)
Sources: task text with dev comment, knowledge base (how-we-test.md, test-process.md), code shop (develop and branch diff), api_endpoints (cart group). Jira and Confluence are not connected.
Review: static, checklist-based + scenario-based + role-based | requirements: 22 | findings: 8 | scenarios: 8 | code files read: 8

## Requirements
R1 [functional] "A signed-in customer can enter a discount code in the cart." (src: BENCH-3 description) | varies: permissions
R2 [functional] "The discount is shown in the cart" (src: BENCH-3 description) | varies: interface
R3 [data] "kept on the order" (src: BENCH-3 description) | varies: interface
R4 [data] "SAVE10: 10% off, needs an item subtotal of at least 100.00. Valid until 2026-12-31." (src: BENCH-3 Codes) | varies: ordered domain, calculation, time
R5 [data] "FIXED20: 20.00 off, needs an item subtotal of at least 150.00. Valid until 2026-12-31." (src: BENCH-3 Codes) | varies: ordered domain, calculation, time
R6 [data] "WINTER15: 15% off, no minimum. Valid until 2026-12-31." (src: BENCH-3 Codes) | varies: calculation, time
R7 [data] "OLD5: 5% off, expired on 2025-12-31." (src: BENCH-3 Codes) | varies: time
R8 [business rule] "Codes are case-insensitive" (src: BENCH-3 acceptance criteria) | varies: format
R9 [business rule] "A code is valid through its last day (SAVE10 still works on 2026-12-31)." (src: BENCH-3 acceptance criteria) | varies: time, ordered domain
R10 [business rule] "The discount is taken off the item subtotal only, never off the shipping." (src: BENCH-3 acceptance criteria) | varies: calculation
R11 [business rule] "The amount is rounded half up to 2 decimals (10% of 129.99 is 13.00)." (src: BENCH-3 acceptance criteria) | varies: calculation
R12 [business rule] "Only one code per cart: applying a second code replaces the first, the discounts never add up." (src: BENCH-3 acceptance criteria) | varies: rule combination, life cycle
R13 [interface] "An unknown code returns 404" (src: BENCH-3 acceptance criteria) | varies: interface
R14 [interface] "An expired code returns 422" (src: BENCH-3 acceptance criteria) | varies: interface, time
R15 [business rule] "A subtotal below the minimum returns 422" and "Exactly 100.00 is enough for SAVE10." (src: BENCH-3 acceptance criteria) | varies: ordered domain, interface
R16 [functional] "The cart shows subtotal, discount, shipping and total = subtotal - discount + shipping." (src: BENCH-3 acceptance criteria) | varies: calculation
R17 [business rule] "Shipping is 15.00 and is free from an item subtotal of 200.00 (the free-shipping rule does not change with this ticket)." (src: BENCH-3 acceptance criteria) | varies: ordered domain, rule combination
R18 [business rule] "The order placed from the cart has the same total as the cart, discount included" (src: BENCH-3 acceptance criteria) | varies: calculation, flow
R19 [data] "keeps the applied code" (src: BENCH-3 acceptance criteria) | varies: interface, format
R20 [functional] "On the cart page, a valid code shows" the text Code applied: <CODE> (src: BENCH-3 acceptance criteria) | varies: flow
R21 [functional] "an invalid code shows the error message from the server and no discount" (src: BENCH-3 acceptance criteria) | varies: flow, rule combination
R22 [constraint] "codes must be typed exactly as printed on the voucher." (src: BENCH-3 comment (dev)) | varies: format

## Existing logic
- The cart has only items; no codes and no discount exist before the branch (src: src/cart.js:6).
- Shipping is 0 for an empty cart or when the item subtotal reaches the free-shipping limit, otherwise the fee (src: src/cart.js:12).
- The limit is 200 and the fee is 15, in PLN (src: src/config.js:4).
- The order computes its own shipping and total, a second copy of the free-shipping rule (src: src/orders.js:10).
- After an order only the items are cleared (src: src/orders.js:13).
- The cart and order endpoints answer 401 for a user who is not signed in (src: server.js:41).
- The branch looks codes up with exact case (src: src/discounts.js:9) and expires a code at UTC midnight of its last day (src: src/discounts.js:12).
- The branch takes percent off the subtotal plus shipping and rounds down (src: src/discounts.js:16).
- The branch adds every applied code to a list (src: src/cart.js:43) and changes the free-shipping limit to 300 (src: src/config.js:4).
- Endpoint apply_discount_code exists in the contract: POST /api/cart/discount, body code (src: endpoint apply_discount_code).

## Findings
1. [Inconsistency] [Major] Case rule contradicts the dev comment
Requirement: R8
Task says: "Codes are case-insensitive" (src: BENCH-3 acceptance criteria) and "codes must be typed exactly as printed on the voucher." (src: BENCH-3 comment (dev))
System or source says: The branch looks codes up with exact case: `CODES[String(code || '').trim()]` (src: src/discounts.js:9); the contract says `"description": "Case-insensitive"` (src: openapi.json:845).
Why it matters: "save10" is accepted by one statement and rejected by the other. The comment is in the task text after the criteria and has no date. The task does not say which one wins.
Question for the author: Is "save10" accepted or answered with 404 "Unknown code"?
Suggested wording: Remove the comment, or change the criterion to "Codes must be typed exactly as printed on the voucher; "save10" returns 404 Unknown code."

2. [Gap] [Major] A failed second code and the first code
Requirement: R12, R21
Task says: "applying a second code replaces the first" (src: BENCH-3 acceptance criteria) and "an invalid code shows the error message from the server and no discount" (src: BENCH-3 acceptance criteria)
System or source says: The branch checks the code first and writes only after success (src: src/cart.js:43), so a failed code leaves the first one; the task does not say this.
Why it matters: The cart total differs by the amount of the first discount, and the page shows an error next to a discount.
Question for the author: When SAVE10 is applied and the next code is unknown, does the cart keep SAVE10 or drop it?
Suggested wording: "A rejected code does not change the cart: the code applied before stays applied."

3. [Gap] [Major] Validity is checked only at the moment of applying
Requirement: R15, R9, R18
Task says: "A subtotal below the minimum returns 422" (src: BENCH-3 acceptance criteria)
System or source says: The check runs once in applyCode: `if (view(user).subtotal < def.minSubtotal)` (src: src/cart.js:42). The cart can change afterwards through removeItem (src: src/cart.js:32), and orders do not check the code again (src: src/orders.js:11).
Why it matters: Code SAVE10 applied at 100.00, then an item removed so the subtotal is 40.00: the cart view still shows the discount. Whether the order must keep it is open, because orders.js ignores codes.
Question for the author: Are the minimum and the last day checked again when the cart changes and when the order is placed? What happens then to the code and the message?
Suggested wording: "The minimum subtotal and the last valid day are checked again at every cart view and at order placement. A code that no longer qualifies is removed and the cart shows why."

4. [Impact] [Major] The order computes its total in its own code
Requirement: R18, R3, R19
Task says: "The order placed from the cart has the same total as the cart, discount included, and keeps the applied code." (src: BENCH-3 acceptance criteria)
System or source says: The order computes shipping and total itself: `total: cart.r2(v.subtotal + shipping)` (src: src/orders.js:11), with a second copy of the free-shipping rule (src: src/orders.js:10). The branch does not change this file.
Why it matters: The cart and the order can differ, so the customer pays another amount than the cart showed, and the code is not kept.
Question for the author: Does the task include changing orders.js, and should the order take the total from the cart view instead of its own formula?
Suggested wording: "POST /api/orders takes subtotal, discount, shipping and total from the cart view and stores discount and code on the order."

5. [Ambiguity] [Minor] Form of the stored and shown code
Requirement: R19, R20
Task says: "keeps the applied code" (src: BENCH-3 acceptance criteria)
System or source says: The branch stores the text as typed: `cartOf(user).codes.push(code)` (src: src/cart.js:43), and the page shows the typed text (src: public/app.js:94).
Why it matters: For "save10" the order would hold "save10" or "SAVE10"; reports and later comparison differ.
Question for the author: Is the code on the order and in the message the typed text or the printed form SAVE10?
Suggested wording: "The cart and the order hold the code in upper case as printed in the list of codes."

6. [Ambiguity] [Minor] Time zone of the last valid day
Requirement: R9
Task says: "A code is valid through its last day (SAVE10 still works on 2026-12-31)." (src: BENCH-3 acceptance criteria)
System or source says: The branch compares with UTC midnight of that day: `now < new Date(def.validUntil).getTime()` (src: src/discounts.js:12). The task names no time zone; amounts are in PLN (src: src/config.js:1).
Why it matters: In the branch SAVE10 stops at the start of 2026-12-31 UTC, a day too early.
Question for the author: In which time zone does 2026-12-31 end?
Suggested wording: "A code is valid until 23:59:59 on its last day in the shop time zone <zone>."

7. [Gap] [Minor] Code after the order, empty cart and empty code
Requirement: R12, R1
Task says: "Only one code per cart" (src: BENCH-3 acceptance criteria)
System or source says: Placing an order clears only items: `c.items = [];` (src: src/orders.js:13). WINTER15 has no minimum, so on an empty cart the minimum check passes. The task has no rule for an empty or missing code.
Why it matters: The next cart can still carry the code, and an empty cart can hold a code.
Question for the author: Is the code removed from the cart after the order? Is a code accepted on an empty cart, and what does an empty code return?
Suggested wording: "After an order the cart has no code. A code on an empty cart returns 422 Order too small for this code. An empty code returns 404 Unknown code."

8. [Inconsistency] [Major] The branch does not follow the task in three places
Requirement: R10, R11, R12, R17
Task says: "the free-shipping rule does not change with this ticket" (src: BENCH-3 acceptance criteria)
System or source says: The branch sets `FREE_SHIPPING_FROM: 300` (src: src/config.js:4), while develop has 200. It takes percent off subtotal plus shipping and rounds down: `Math.floor((subtotal + shipping) * def.value / 100)` (src: src/discounts.js:16). It adds a second code to the list (src: src/cart.js:43).
Why it matters: The three places are the free-shipping limit, the discount base with rounding, and two codes adding up. They differ from R17, R10, R11 and R12 (scenarios S1 to S3).
Question for the author: Is the branch to be fixed to the task as written, or is the task to change?
Suggested wording: no change to the task text; correct the implementation to R10, R11, R12 and R17.

## Scenarios
S1 Cart subtotal 129.99, SAVE10, date 2026-12-17 | covers: R2, R4, R10, R11, R16, R20 | task expects: discount 13.00. Shipping 15.00. Total 131.99. Message Code applied: SAVE10 | system gives: develop has no code (src: src/cart.js:13). The branch gives discount 14, rounded down (src: src/discounts.js:16). Total 130.99 | MISMATCH → finding 8
S2 Subtotal 100.00 then 99.99, SAVE10 | covers: R4, R15 | task expects: 100.00 accepted, discount 10.00, shipping 15.00, total 105.00; 99.99 returns 422 Order too small for this code | system gives: the minimum check is correct, `view(user).subtotal < def.minSubtotal` (src: src/cart.js:42); the discount amount is wrong by the same cause | MISMATCH → finding 8
S3 Subtotal 200.00, FIXED20 then WINTER15 | covers: R5, R6, R12, R17 | task expects: FIXED20 gives 20.00. Shipping 0.00. Total 180.00. WINTER15 replaces it: discount 30.00, total 170.00 | system gives: the limit is 300 on the branch (src: src/config.js:4). Shipping is 15.00. Both codes add up: 20 + 32 = 52 (src: src/cart.js:43). Total 163.00 | MISMATCH → finding 8
S4 "save10" typed on a cart of 150.00 | covers: R8, R22 | task expects: the criterion says accepted, the comment says rejected; no single result | system gives: the branch returns 404 (src: src/discounts.js:9) | MISMATCH → finding 1
S5 SAVE10 applied to 129.99, then POST /api/orders | covers: R3, R18, R19 | task expects: order total 131.99. Discount 13.00. Code SAVE10 | system gives: order total 144.99. No code on the order (src: src/orders.js:11) | MISMATCH → finding 4
S6 SAVE10 on 2026-12-31 and OLD5 on 2026-12-17 | covers: R7, R9, R14 | task expects: SAVE10 accepted all day on 2026-12-31; OLD5 returns 422 Code expired | system gives: OLD5 returns 422 (src: src/discounts.js:12); SAVE10 is rejected from 2026-12-31 00:00 UTC (src: src/discounts.js:12) | MISMATCH → finding 6
S7 SAVE10 applied at 150.00, then code ABC123 | covers: R12, R21 | task expects: ABC123 returns 404 Unknown code; the task does not say whether SAVE10 stays | system gives: the branch keeps SAVE10 (src: src/cart.js:43) | MISMATCH → finding 2
S8 Not signed in, then signed in with code ABC123 | covers: R1, R13 | task expects: signed-in customer gets 404 Unknown code; the task gives no result for a user who is not signed in | system gives: 401 Sign in first (src: server.js:41), 404 Unknown code (src: src/cart.js:40) | MATCH

## Checked and consistent
- R1: checked against the sign-in guard (src: server.js:41) and the contract 401 (src: endpoint apply_discount_code); scenario S8.
- R2: checked in S1 against the cart page (src: public/app.js:81); the cart shows the discount line only on the branch.
- R3: see finding 4; the contract of the order has discount and code only on the branch.
- R4: values checked against the branch (src: src/discounts.js:3); minimum 100.00 matches the criterion.
- R5: values checked (src: src/discounts.js:4); minimum 150.00 and amount 20 match; S3.
- R6: values checked (src: src/discounts.js:5); S3.
- R7: values checked (src: src/discounts.js:6); S6.
- R8: see finding 1.
- R9: see findings 3, 6 and S6.
- R10: see finding 8; arithmetic in S1 with the task text only.
- R11: arithmetic 129.99 x 10% = 12.999 and 13.00 matches the task example; see finding 8.
- R12: see findings 2, 7, 8 and S3.
- R13: error text matches the task (src: src/cart.js:40) and the contract 404.
- R14: error text matches (src: src/cart.js:41) and the contract 422.
- R15: see finding 3; boundary 100.00 is included by `<` (src: src/cart.js:42); the error text matches.
- R16: formula matches the contract total description (src: endpoint get_cart); no scenario beyond S1.
- R17: develop gives 15 and 200 (src: src/config.js:4); see finding 8.
- R18: see finding 4 and S5.
- R19: see findings 4, 5.
- R20: no scenario: covered in S1; see finding 5 for the form of the code.
- R21: see finding 2 and S7. The branch writes the success text without reading the answer (src: public/app.js:94).
- R22: see finding 1.

Roles: business owner: the code amount depends on rounding and shipping rules that the branch reads differently (finding 8). User: cannot know whether the first code stays after a mistyped second code (finding 2). Developer: orders.js is not named as a change (finding 4). Operator: no log or audit of applied codes is described; open question below.

## Open questions
- Is free shipping judged on the item subtotal before the discount (reading A, as "item subtotal" says) or after it (reading B)? Example: subtotal 205.00 with SAVE10.
- Is the use of a code logged or counted per customer? Reading A: no, any customer may use a code many times; reading B: a limit exists that the task does not state.
- FIXED20 can exceed the subtotal only if the subtotal falls below 150.00 after applying: is the discount then capped at the subtotal (reading A) or the code removed (reading B)?

## Verdict
STATUS: NEEDS REWORK — Major findings 1, 2, 3, 4 and 8. Finding 1: case rule against the dev comment. Finding 2: failed second code. Finding 3: no re-check of minimum and date. Finding 4: the order computes its own total. Finding 8: the branch differs from the task.