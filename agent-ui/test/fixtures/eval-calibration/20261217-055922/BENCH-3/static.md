BENCH-3 — Discount codes in the cart
Repo/mode: shop, whitebox (existing system = develop, `kod-przed`; branch feature/BENCH-3-discount-codes = author's reading)
Sources: task text BENCH-3 (description, acceptance criteria, dev comment), knowledge base (how-we-test.md, test-process.md), shop code (kod-przed, kod-po, diff), endpoints apply_discount_code, get_cart, place_order. Jira and Confluence are not connected.
Review: static, checklist-based + scenario-based + role-based | requirements: 20 | findings: 8 | scenarios: 6 | code files read: 8

## Requirements
R1 [functional] "A signed-in customer can enter a discount code in the cart." (src: BENCH-3 description) | varies: permissions
R2 [business rule] "SAVE10: 10% off, needs an item subtotal of at least 100.00. Valid until 2026-12-31." (src: BENCH-3 description) | varies: ordered domain, calculation
R3 [business rule] "FIXED20: 20.00 off, needs an item subtotal of at least 150.00. Valid until 2026-12-31." (src: BENCH-3 description) | varies: ordered domain, calculation
R4 [business rule] "WINTER15: 15% off, no minimum. Valid until 2026-12-31." (src: BENCH-3 description) | varies: calculation, time
R5 [business rule] "OLD5: 5% off, expired on 2025-12-31." (src: BENCH-3 description) | varies: time
R6 [business rule] "Codes are case-insensitive: "save10" works like "SAVE10"." (src: BENCH-3 acceptance criteria) | varies: format
R7 [business rule] "A code is valid through its last day (SAVE10 still works on 2026-12-31)." (src: BENCH-3 acceptance criteria) | varies: time
R8 [business rule] "The discount is taken off the item subtotal only, never off the shipping." (src: BENCH-3 acceptance criteria) | varies: calculation
R9 [business rule] "The amount is rounded half up to 2 decimals (10% of 129.99 is 13.00)." (src: BENCH-3 acceptance criteria) | varies: calculation
R10 [business rule] "Only one code per cart: applying a second code replaces the first, the discounts never add up." (src: BENCH-3 acceptance criteria) | varies: rule combination
R11 [interface] "An unknown code returns 404 "Unknown code"." (src: BENCH-3 acceptance criteria) | varies: interface
R12 [interface] "An expired code returns 422 "Code expired"." (src: BENCH-3 acceptance criteria) | varies: interface, time
R13 [business rule] "A subtotal below the minimum returns 422 "Order too small for this code". Exactly 100.00 is enough for SAVE10." (src: BENCH-3 acceptance criteria) | varies: ordered domain, interface
R14 [functional] "The cart shows subtotal, discount, shipping and total = subtotal - discount + shipping." (src: BENCH-3 acceptance criteria) | varies: calculation
R15 [business rule] "Shipping is 15.00 and is free from an item subtotal of 200.00 (the free-shipping rule does not change with this ticket)." (src: BENCH-3 acceptance criteria) | varies: ordered domain
R16 [business rule] "The order placed from the cart has the same total as the cart, discount included" (src: BENCH-3 acceptance criteria) | varies: calculation, flow
R17 [data] "and keeps the applied code." (src: BENCH-3 acceptance criteria) | varies: interface
R18 [functional] "On the cart page, a valid code shows "Code applied: <CODE>"" (src: BENCH-3 acceptance criteria) | varies: format
R19 [functional] "an invalid code shows the error message from the server and no discount." (src: BENCH-3 acceptance criteria) | varies: rule combination
R20 [constraint] "codes must be typed exactly as printed on the voucher." (src: BENCH-3 comment (dev)) | varies: format

## Existing logic
- The cart has no codes. Shipping is free when `subtotal >= config.FREE_SHIPPING_FROM` (src: src/cart.js:12).
- Shipping fee is 15 and the free-shipping limit is 200 on develop (src: src/config.js:3, src/config.js:4).
- The cart total is subtotal plus shipping, rounded with `r2` (src: src/cart.js:13).
- The order calculates its own shipping and total, so the shipping rule exists twice (src: src/orders.js:10, src/orders.js:11).
- An order stores no discount and no code; after the order the items are removed (src: src/orders.js:13).
- Cart changes (add, remove) do not touch any code state, because none exists (src: src/cart.js:27).
- Contract already lists POST /api/cart/discount "Apply a discount code to the cart (replaces an applied one)" (src: endpoint apply_discount_code).
- Branch reading: percent discount is `Math.floor((subtotal + shipping) * def.value / 100)` (src: src/discounts.js:16 in kod-po); lookup is exact-case (src: src/discounts.js:9 in kod-po); the free-shipping limit is changed to 300 (src: src/config.js:4 in kod-po).

## Findings
1. [Inconsistency] [Major] Case-insensitive codes contradict the comment
Requirement: R6
Task says: "Codes are case-insensitive" (src: BENCH-3 acceptance criteria). The comment says: "codes must be typed exactly as printed on the voucher." (src: BENCH-3 comment (dev))
System or source says: the contract says "Case-insensitive" for the code field (src: endpoint apply_discount_code). The branch looks codes up with the exact case (src: src/discounts.js:9 in kod-po: `CODES[String(code || '').trim()]`), so "save10" returns 404. No source says which statement is current; the comment has no date.
Why it matters: the builder and the tester will follow different rules. The customer gets "Unknown code" for a code that works in the other reading.
Question for the author: Is the comment still valid, or does the acceptance criterion replace it?
Suggested wording: "Codes are case-insensitive. The code is trimmed and compared in upper case." and remove the comment, or the reverse: "Codes are case-sensitive; "save10" returns 404 "Unknown code"."

2. [Impact] [Major] Order total and code are not covered by the existing order flow
Requirement: R16, R17
Task says: "The order placed from the cart has the same total as the cart, discount included" (src: BENCH-3 acceptance criteria)
System or source says: the order recomputes shipping and total itself (src: src/orders.js:11: `total: cart.r2(v.subtotal + shipping)`) and stores no discount or code. The task names POST /api/orders but does not say that this function must change. The branch leaves it unchanged (src: src/orders.js:11 in kod-po), so the order total is higher than the cart total.
Why it matters: the customer sees one total in the cart and pays another on the order. Discount is lost on the order record.
Question for the author: Must the order take its amounts from the cart view, and which fields (discount, code) does the order response carry?
Suggested wording: "POST /api/orders takes subtotal, discount, shipping and total from the cart at the moment of the order. The order response has the fields discount and code (null when no code was applied)."

3. [Ambiguity] [Major] A failed second code: does the first code stay?
Requirement: R10, R19
Task says: "Only one code per cart: applying a second code replaces the first, the discounts never add up." and "an invalid code shows the error message from the server and no discount." (src: BENCH-3 acceptance criteria)
System or source says: no source defines the state after a rejected second code. The branch keeps the first code and shows the error (src: src/cart.js:40, src/cart.js:41, src/cart.js:42 in kod-po, which return before the change at src/cart.js:43). The branch also adds the new code with `cartOf(user).codes.push(code)` (src: src/cart.js:43 in kod-po), so valid codes add up.
Why it matters: "no discount" can mean the cart has no discount at all, or that the rejected code gives none. The total differs by the first code amount.
Question for the author: After WINTER15 is applied, what does the cart show when "XYZ" is rejected: WINTER15 still applied, or no discount?
Suggested wording: "A rejected code does not change the cart: the code applied before stays applied." (or the opposite, stated in the same way)

4. [Gap] [Major] No rule when the cart changes or time passes after a code was applied
Requirement: R13, R16
Task says: "A subtotal below the minimum returns 422 "Order too small for this code"." (src: BENCH-3 acceptance criteria)
System or source says: the minimum is checked only when the code is applied (src: src/cart.js:42 in kod-po). Removing an item does not re-check it (src: src/cart.js:32 in kod-po). Order placement does not check the code or its date (src: src/orders.js:9 in kod-po). Whether the code is cleared after the order is not stated (src: src/orders.js:13 empties only the items).
Why it matters: a cart of 160.00 with FIXED20 can be reduced to 50.00 and still get 20.00 off. The next cart may inherit the old code.
Question for the author: Is the minimum and the expiry checked again when an item is removed and when the order is placed, and is the code cleared after the order?
Suggested wording: "The minimum subtotal and the validity date are checked again when the cart changes and when the order is placed. A code that no longer qualifies is removed from the cart. The code is removed from the cart after the order."

5. [Inconsistency] [Major] The branch changes the free-shipping limit that the task keeps
Requirement: R15
Task says: "Shipping is 15.00 and is free from an item subtotal of 200.00 (the free-shipping rule does not change with this ticket)." (src: BENCH-3 acceptance criteria)
System or source says: develop has 200 (src: src/config.js:4 in kod-przed: `FREE_SHIPPING_FROM: 200`). The branch has 300 (src: src/config.js:4 in kod-po: `FREE_SHIPPING_FROM: 300`).
Why it matters: carts from 200.00 to 299.99 pay 15.00 shipping that the task says is free.
Question for the author: Is the change to 300 intended? If not, remove it from the branch.
Suggested wording: "FREE_SHIPPING_FROM stays 200 in src/config.js."

6. [Logic error] [Major] The branch calculation differs from the criteria on base, rounding and replacement
Requirement: R8, R9, R10, R7
Task says: "The discount is taken off the item subtotal only, never off the shipping. The amount is rounded half up to 2 decimals (10% of 129.99 is 13.00)." (src: BENCH-3 acceptance criteria)
System or source says: the branch takes the percent from subtotal plus shipping and rounds down to a whole number (src: src/discounts.js:16 in kod-po: `Math.floor((subtotal + shipping) * def.value / 100)`). It treats the last day as expired because it compares with UTC midnight of that date (src: src/discounts.js:12 in kod-po: `now < new Date(def.validUntil).getTime()`).
Why it matters: SAVE10 on 129.99 gives 14.00 instead of 13.00. SAVE10 stops on 2026-12-31 instead of after it. The task is clear here; the branch is wrong, and the criteria have no wording about whole units that would excuse it.
Question for the author: Will the branch be corrected to the criteria, or does the task allow a whole-unit discount?
Suggested wording: "discount = round half up to 2 decimals of subtotal x percent / 100. The code works until the end of 2026-12-31."

7. [Ambiguity] [Minor] "Last day" has no time zone
Requirement: R7, R12
Task says: "A code is valid through its last day (SAVE10 still works on 2026-12-31)." (src: BENCH-3 acceptance criteria)
System or source says: amounts are in PLN (src: src/config.js:1); no time zone is given in any source.
Why it matters: around midnight the same code is valid or expired depending on the zone of the server.
Question for the author: In which time zone does 2026-12-31 end?
Suggested wording: "A code is valid until 23:59:59 on its last day, time of Poland (Europe/Warsaw)."

8. [Ambiguity] [Minor] Text "Code applied: <CODE>" and the empty cases
Requirement: R18, R1
Task says: "On the cart page, a valid code shows "Code applied: <CODE>"" (src: BENCH-3 acceptance criteria)
System or source says: <CODE> can be the typed text or the stored name. The branch shows the typed text and shows it also after an error (src: public/app.js:94 in kod-po: `'Code applied: ' + code`), so R19 is not met. The task does not define an empty code, a missing body, a not signed-in call or an empty cart; the contract has 401 (src: endpoint apply_discount_code).
Why it matters: the message for "save10" can differ between builders. An empty cart with WINTER15 gets a 0.00 discount and a success message.
Question for the author: Is <CODE> shown as typed or in upper case? What does an empty code or an empty cart return?
Suggested wording: "The message shows the code in upper case, only after status 200. An empty code returns 404 "Unknown code". The form is shown only when the cart has items."

## Scenarios
S1 SAVE10 typed "SAVE10" on subtotal 129.99, shipping 15.00 | covers: R2, R8, R9, R14 | task expects: discount 13.00, total 129.99 - 13.00 + 15.00 = 131.99 | system gives: develop has no discount, total 144.99 (src: src/cart.js:13); branch gives discount 14, total 130.99 (src: src/discounts.js:16) | MISMATCH → finding 6
S2 SAVE10 on subtotal exactly 100.00 | covers: R2, R13 | task expects: accepted, discount 10.00, total 100.00 - 10.00 + 15.00 = 105.00 | system gives: the minimum check passes (src: src/cart.js:42), the discount is floor(115 x 10 / 100) = 11, total 104.00 (src: src/discounts.js:16) | MISMATCH → finding 6
S3 WINTER15 applied, then SAVE10 on subtotal 200.00 | covers: R10, R15, R4 | task expects: only SAVE10: discount 20.00, shipping 0.00, total 180.00 | system gives: develop total 200.00 (src: src/config.js:4); branch keeps both codes (src: src/cart.js:43), shipping 15 because the limit is 300 (src: src/config.js:4 in kod-po), discount 32 + 21 = 53, total 162.00 | MISMATCH → finding 6, finding 5
S4 FIXED20 on subtotal 160.00, then place the order | covers: R3, R16, R17 | task expects: cart total 160.00 - 20.00 + 15.00 = 155.00, order total 155.00, order keeps FIXED20 | system gives: order total 175.00 and no code (src: src/orders.js:11) | MISMATCH → finding 2
S5 SAVE10 on 2026-12-31 and WINTER15 after removing items | covers: R7, R12, R13 | task expects: SAVE10 accepted on 2026-12-31; what happens after the cart falls below the minimum is not stated | system gives: branch rejects it on 2026-12-31 (src: src/discounts.js:12) and never re-checks the minimum (src: src/cart.js:32) | MISMATCH → finding 6, finding 4
S6 "save10" typed, then "XYZ" typed after WINTER15 | covers: R6, R11, R18, R19, R20 | task expects: "save10" works (R6) but the comment says exact case (R20); the result of "XYZ" on the first code is not stated | system gives: "save10" returns 404 (src: src/discounts.js:9); "XYZ" returns 404 and the page still shows "Code applied: XYZ" (src: public/app.js:94) | MISMATCH → finding 1, finding 3

## Checked and consistent
- R1: no scenario: the sign-in is covered by the contract security rule; the empty cases are in finding 8 (src: endpoint apply_discount_code).
- R2: values and minimum 100.00 agree with the table of codes (src: src/discounts.js:3 in kod-po).
- R3: no scenario beyond S4; amount 20.00 and minimum 150.00 agree (src: src/discounts.js:4 in kod-po).
- R4: value 15% and no minimum agree (src: src/discounts.js:5 in kod-po).
- R5: no scenario: expired code is a data row, and the rejection is covered by R12; OLD5 date agrees (src: src/discounts.js:6 in kod-po).
- R11: text and status agree with the contract and code (src: src/cart.js:40 in kod-po, endpoint apply_discount_code).
- R12: status and text agree (src: src/cart.js:41 in kod-po); the last day problem is in finding 7.
- R14: formula agrees with the branch (src: src/cart.js:15 in kod-po) and the contract.
- R20: no scenario beyond S6; it is the other side of finding 1.

## Open questions
- Is the free shipping and the minimum of a code decided on the subtotal before the discount (reading A) or after the discount (reading B)? The task says "item subtotal" in both places and the cart shows "subtotal" before "discount"; reading A is likely but not written. Example: SAVE10 on 205.00 gives 184.50 after the discount, so shipping is 0.00 in A and 15.00 in B.
- Do the rules apply to a cart with no items (WINTER15 has no minimum)? Reading A: reject; reading B: accept with 0.00.

## Verdict
STATUS: NEEDS REWORK — findings 1, 2, 3, 4, 5 and 6 are Major: the conflict between the criterion and the comment on case, the order flow that the task does not change, the state after a rejected code and after a cart change, the free-shipping limit and the calculation of the branch.