## Steps
### Part 1: Valid codes and second code (§1, §2)
[s1] PASS — Opened /#/login, filled textbox "Email" and textbox "Password", clicked button "Sign in" → URL /#/, heading "Products", navigation shows "demo@shop.test" and link "Sign out".
[s2] PASS — Opened /#/cart (setup check) → "Your cart is empty.", "Subtotal: 0 PLN", so the start state was already empty.
[s3] PASS — On /#/, clicked button "Add to cart" in the row "Desk lamp", then opened /#/cart → table row "Desk lamp", Qty "1", "129.99 PLN"; "Subtotal: 129.99 PLN", "Shipping: 15 PLN", "Total: 144.99 PLN". There was no discount line.
[s4] PASS — Typed "SAVE10" in textbox "Discount code" and clicked button "Apply" → status "Code applied: SAVE10".
[s5] PASS — Clicked button "Remove" in the row "Desk lamp" (to start check 1.2) → clicked, and the page showed no error. I did not read the cart right after this click.
[s6] PASS — Added "Fountain pen" and "Notebook A5 dotted" (12.5 PLN) from /#/ (found with the "Search products" box), opened /#/cart → "Subtotal: 161.5 PLN".
[s7] PASS — Typed "FIXED20" in textbox "Discount code" and clicked button "Apply" → status "Code applied: FIXED20".
[s8] PASS — Clicked link "Sign out", signed in again, opened /#/cart. This was to try to clear the leftover code. → The cart still has the same two rows and still shows "Discount (SAVE10, FIXED20): -37 PLN".

### Part 2: Codes that cannot be used (§3)
[s9] PASS — Opened /#/cart, which redirected to the login page. Typed demo@shop.test into textbox "Email" and the password (<password>) into textbox "Password", then clicked button "Sign in" → URL /#/, signed in as demo@shop.test.
[s10] PASS — (setup) On /#/cart, clicked button "Remove" on each of the 3 lines (Fountain pen, Notebook A10 dotted, Desk lamp) → "Your cart is empty." The line "Discount (SAVE10, FIXED20, SAVE10): -0 PLN" stayed. The old codes could not be removed.
[s11] PASS — Added "Desk lamp" with button "Add to cart", opened /#/cart → one row, Desk lamp, qty 1, 129.99 PLN. Subtotal 129.99 PLN. Check 3.1 expects 144.99, which includes 15.00 shipping.
[s12] PASS — Typed "NOSUCH" into textbox "Discount code" and clicked button "Apply" → the page showed status "Code applied: NOSUCH". The page made POST /api/cart/discount and got 404.
[s13] PASS — Typed "OLD5" into textbox "Discount code" and clicked button "Apply" → the page showed status "Code applied: OLD5". The call returned 422.
[s14] PASS — Removed Desk lamp, added "Kitchen scale" (99 PLN), typed "SAVE10" and clicked button "Apply" → the page showed status "Code applied: SAVE10". The call returned 422.
[s15] PASS — Removed Kitchen scale, added "Fountain pen" (149 PLN), typed "FIXED20" and clicked button "Apply" → the page showed status "Code applied: FIXED20". The call returned 422.

### Part 3: Cart page behaviour (§4)
[s16] PASS — Opened #/login, filled textbox "Email" and textbox "Password", clicked button "Sign in" → URL #/, signed in as demo@shop.test.
[s17] PASS — Clicked button "Add to cart" on the Desk lamp item, then opened #/cart → the table has the row "Desk lamp", Qty 1, "129.99 PLN". The start state is not clean: "Discount (SAVE10, FIXED20, SAVE10): -48 PLN" is left over from earlier parts and cannot be removed (setup could not reach an empty discount state).
[s18] PASS — Typed "NOSUCH" in textbox "Discount code", clicked button "Apply" → the status shows "Code applied: NOSUCH".
[s19] PASS — Typed "OLD5", clicked "Apply" → the status shows "Code applied: OLD5".
[s20] PASS — Typed "SAVE10", clicked "Apply" → the status shows "Code applied: SAVE10". The discount line changed to "Discount (SAVE10, FIXED20, SAVE10, SAVE10): -62 PLN", Shipping 15 PLN, Total 82.99 PLN.
[s21] PASS — Typed "save10", clicked "Apply" → the status shows "Code applied: save10". The discount line stays "Discount (SAVE10, FIXED20, SAVE10, SAVE10): -62 PLN", Total 82.99 PLN.

### Part 4: Order with a code (§5)
[s22] PASS — Opened #/cart. The login form appeared, so I filled textbox "Email" and textbox "Password" and clicked button "Sign in". The page showed demo@shop.test and link "Sign out".
[s23] FAIL — Setup: the cart held Desk lamp x2 and the discount line "Discount (SAVE10, FIXED20, SAVE10, SAVE10, SAVE10): -128 PLN". I clicked button "Remove" and the line went. The leftover codes could not be removed, so I did not get a clean start state.
[s24] PASS — On "Products" I clicked button "Add to cart" on Desk lamp. At #/cart, "Desk lamp", qty 1, "129.99 PLN" and "Subtotal: 129.99 PLN" were shown.
[s25] FAIL — I typed SAVE10 in textbox "Discount code" and clicked button "Apply". The page showed "Code applied: SAVE10", but also "Discount (SAVE10, FIXED20, SAVE10, SAVE10, SAVE10, SAVE10): -90 PLN", "Shipping: 15 PLN" and "Total: 54.99 PLN". Expected discount 13.00 and total 131.99.
[s26] FAIL — I clicked button "Place order". The page showed heading "Thank you" and "Order 5 placed. Total 144.99 PLN." The cart had shown "Total: 54.99 PLN" just before. The order was created, since POST /api/orders returned 201, but its total is not 131.99 and does not match the cart.
[s27] PASS — I searched "Notebook A25" and clicked button "Add to cart" once on Notebook A25 dotted. At #/cart there was one row with qty 1, "Subtotal: 12.5 PLN", and the leftover discount line "-22.5 PLN" (total "5 PLN").
[s28] PASS — Cleanup: I clicked button "Remove" on the Notebook A25 dotted row.

## Checks
### Part 1: Valid codes and second code (§1, §2)
[a1] FAIL — After s4 the page should show a discount of 13.00 for SAVE10 on subtotal 129.99. It showed "Discount (SAVE10): -14 PLN" (after s4).
[a2] FAIL — After s4 the page should show a total of 131.99. It showed "Total: 130.99 PLN" (after s4).
[a3] PASS — After s4 the page showed "Shipping: 15 PLN", as expected for subtotal 129.99 (after s4).
[a4] PASS — After s4 the page showed "Code applied: SAVE10" and the discount line lists only SAVE10 (after s4).
[a5] FAIL — After s7 the page should show a discount of 20.00 and a total of 156.50 for FIXED20 alone. It showed "Discount (SAVE10, FIXED20): -37 PLN" and "Total: 139.5 PLN" (after s7). SAVE10 was still applied from check 1.1, so this result is not a clean test of 1.2.

### Part 2: Codes that cannot be used (§3)
[a6] FAIL — After "NOSUCH" the page should show the error "Unknown code". It showed "Code applied: NOSUCH" (after s12).
[a7] FAIL — The cart should show codes [], discount 0.00 and total 144.99. It showed "Discount (SAVE10, FIXED20, SAVE10): -48 PLN", "Shipping: 15 PLN" and "Total: 96.99 PLN" (after s12). The leftover codes distort these amounts.
[a8] FAIL — After "OLD5" the page should show the error "Code expired". It showed "Code applied: OLD5" (after s13).
[a9] FAIL — Discount should be 0.00 after OLD5. The page showed "-48 PLN" (after s13). The leftover SAVE10 and FIXED20 codes may explain this value.
[a10] FAIL — After SAVE10 on Kitchen scale 99.00 the page should show the error "Order too small for this code". It showed "Code applied: SAVE10" (after s14).
[a11] FAIL — After FIXED20 on Fountain pen 149.00 the page should show the error "Order too small for this code". It showed "Code applied: FIXED20" (after s15). The discount line was "-52 PLN" and the total "Total: 112 PLN".

### Part 3: Cart page behaviour (§4)
[a12] FAIL — 4.1: after "NOSUCH" the status should read "Unknown code". It reads "Code applied: NOSUCH" (after s18).
[a13] FAIL — 4.1: no discount line should be shown. The line "Discount (SAVE10, FIXED20, SAVE10): -48 PLN" is shown (after s18).
[a14] FAIL — 4.2: after "OLD5" the status should read "Code expired". It reads "Code applied: OLD5" (after s19).
[a15] FAIL — 4.2: no discount line should be shown. The line "Discount (SAVE10, FIXED20, SAVE10): -48 PLN" is shown (after s19).
[a16] FAIL — 4.3: the status should read "Code applied: SAVE10". It does read "Code applied: SAVE10" (after s20), but the amounts are wrong. Counted as FAIL because the whole check is not met.
[a17] FAIL — 4.3: the discount should be "-13.00". The page shows "Discount (SAVE10, FIXED20, SAVE10, SAVE10): -62 PLN" (after s20).
[a18] PASS — 4.3: Shipping shows "15 PLN" (after s20).
[a19] FAIL — 4.3: the total should be 131.99. The page shows "Total: 82.99 PLN" (after s20).
[a20] FAIL — 4.4: lowercase "save10" should be accepted (200) with a discount of "-13.00". The page shows "Code applied: save10" and a discount of "-62 PLN", unchanged from s20. POST /api/cart/discount returned 404, so the page shows success over a refused call (after s21).

### Part 4: Order with a code (§5)
[a21] FAIL — After applying SAVE10 the discount should be "13.00" and the cart total 131.99. The page showed "-90 PLN" and "Total: 54.99 PLN". (after s25)
[a22] FAIL — The order total should be 131.99 (subtotal 129.99, discount 13.00, shipping 15.00). The page showed "Order 5 placed. Total 144.99 PLN." (after s26)
[a23] FAIL — The order total should equal the cart total before the order. The cart showed 54.99 PLN and the order 144.99 PLN. (after s26)
[a24] PASS — POST /api/orders returned 201 Created. (after s26)
[a25] PASS — After the order the page showed the "Thank you" screen and no cart table. (after s26)

## Not checked
- [skipped] 1.2 on a clean start state: the cart page has no control to remove an applied code. Removing the cart lines and signing out and in did not clear SAVE10, so I could not get a code-free start. (Part 1: Valid codes and second code (§1, §2))
- [skipped] 1.3 (Notebook A5 x16, SAVE10, expected 20.00 / 0.00 / 180.00): the start state could not be reached, and the leftover codes would distort the amounts. (Part 1: Valid codes and second code (§1, §2))
- [skipped] 1.4 (Backpack, WINTER15, expected 29.85 / 15.00 / 184.15): same reason. (Part 1: Valid codes and second code (§1, §2))
- [skipped] 2.1 (SAVE10 then WINTER15, expected codes ["WINTER15"], discount 19.50, total 125.49): same reason. The 1.2 run suggests codes stack rather than replace, but that is not a clean test. (Part 1: Valid codes and second code (§1, §2))
- [skipped] 2.2 (SAVE10 applied twice, expected one entry): same reason. (Part 1: Valid codes and second code (§1, §2))
- [skipped] 3.3, second half (empty the cart, add Notebook A10 x8 = 100.00, apply SAVE10, expect discount 10.00, shipping 15.00, total 105.00): the leftover codes (SAVE10, FIXED20, SAVE10) cannot be removed, so the amounts would not be clean. (Part 2: Codes that cannot be used (§3))
- [skipped] 5.1: the order fields subtotal, discount, shipping and code "SAVE10" are not shown on the page. Only the "Total" text is shown, and I did not read the response body. (Part 4: Order with a code (§5))
- [skipped] 5.1: after the order I did not open #/cart to see the empty cart. I added a Notebook instead, and the cart then held only that one row. (Part 4: Order with a code (§5))
- [skipped] 5.2 (Notebook A25 x16, shipping 0.00, total 200.00): there is no quantity control, so it needs 16 separate clicks, and the loop guard refused repeated clicks. The leftover codes that cannot be removed would also distort the totals. (Part 4: Order with a code (§5))
- [skipped] 5.3 (Backpack, FIXED20, total 194.00): the leftover codes would distort the amounts, as in 5.1, and I did not reach it. (Part 4: Order with a code (§5))

## Findings
1. SAVE10 discount is wrong on the first clean check (s4, a1, a2)
   - Expected: discount 13.00 (10% of 129.99 = 12.999, half up) and total 131.99.
   - Page at /#/cart: "Discount (SAVE10): -14 PLN" and "Total: 130.99 PLN".
   - Before s4 the cart held one row, "Desk lamp", Qty 1, with "Subtotal: 129.99 PLN" and no discount.
   - The discount looks rounded up to a whole zloty instead of to the nearest 0.01. The total is 1.00 lower than expected.
   - Reproduction: sign in as demo@shop.test, with an empty cart add "Desk lamp", open Cart, type "SAVE10" in "Discount code", click "Apply".
2. Applied codes cannot be removed and survive removing the lines and signing out (s5, s8, a5, a7, a9, s20, a16, a17, a19)
   - After clicking "Remove" on the only row, then adding "Fountain pen" and "Notebook A5 dotted", the cart showed SAVE10 together with the newly applied FIXED20: "Discount (SAVE10, FIXED20): -37 PLN", "Total: 139.5 PLN".
   - The same state was still there after Sign out and Sign in. The page has no control to remove a code.
   - That prevented the clean start state and the remaining checks. The 1.2 amounts are also wrong: expected discount 20.00 and total 156.50. The SAVE10 leftover (17 PLN) explains the difference, so this is not a verdict on FIXED20.
   - Same cause, seen again: The amounts on the cart do not match the expected ones (a7, a9). The earlier part already reported the leftover codes that cannot be removed ("Discount (SAVE10, FIXED20, SAVE10)"). They survive removing all lines, so the discount is non-zero with only invalid codes. I did not count this as a new cause.
   - Same cause, seen again: The SAVE10 discount and total are wrong (s20, a16, a17, a19). Expected "-13.00" and 131.99. The page shows -62 PLN and 82.99 PLN. The leftover codes (SAVE10, FIXED20, SAVE10) cannot be removed, and the new SAVE10 was added on top of them. Already reported by earlier parts: the first-check SAVE10 discount is wrong, and applied codes cannot be removed and survive removing lines and signing out. Because of the leftovers, the result is not a clean verdict on SAVE10 alone. The leftover discount line is also why a13 and a15 failed.
3. Browser signals: console errors come from GET /api/recommendations returning 404, repeated on each page load. They are not related to the scenario and I did not report them as a finding.
   - Verifier: the scenario does not ask for this (Recommendations 404 console errors are outside the scenario, and the agent did not report them as a finding.).
4. The page shows "Code applied: <code>" over rejected codes (s12–s15, a6, a8, a10, a11). The backend refused every code: 404 for NOSUCH, 422 for OLD5, SAVE10 on 99.00 and FIXED20 on 149.00. The page never showed the expected error texts "Unknown code", "Code expired" or "Order too small for this code". (s18, s19, a12, a14)
   - What the page showed: status "Code applied: NOSUCH", then "Code applied: OLD5", "Code applied: SAVE10" and "Code applied: FIXED20".
   - Previous state: an empty cart with the leftover codes, then one line per check.
   - Reproduction: sign in as demo@shop.test, add Desk lamp, open Cart, type NOSUCH in textbox "Discount code", click button "Apply".
   - Same cause, seen again: The page shows "Code applied: <code>" over rejected codes (s18, s19, a12, a14). The backend returned 404 for NOSUCH and 422 for OLD5. The page never shows "Unknown code" or "Code expired". Already reported by earlier parts.
5. Already reported by earlier parts: the leftover codes that cannot be removed, and the console errors from GET /api/recommendations (404). I did not report them again as new findings.
   - Verifier: the scenario does not ask for this (It only refers back to earlier findings and states no new expectation.).
6. Lowercase "save10" is refused by the backend (404 POST /api/cart/discount), but the page says "Code applied: save10" and the amounts do not change (s21, a20). Expected 200 and "-13.00". The page shows success over a refused call, as in finding 1. The refusal itself is a separate point: the design says lowercase is accepted, and the dev comment allows a 404 "Unknown code".
Reproduction: sign in as demo@shop.test, add Desk lamp, open #/cart, type "save10" in textbox "Discount code", click button "Apply".
7. The SAVE10 discount and total are wrong, and the order total differs from the cart total (s23, s25, s26, a21, a22, a23). Already reported by earlier parts: the SAVE10 discount is wrong, and the leftover codes (now SAVE10, FIXED20, SAVE10, SAVE10, SAVE10, SAVE10) cannot be removed and survive removing the lines. This run added one more SAVE10.
   - Previous state: the cart had Desk lamp x2 with the leftover codes, then I removed the line and added Desk lamp x1.
   - The cart showed "Discount (SAVE10, FIXED20, SAVE10, SAVE10, SAVE10, SAVE10): -90 PLN" and "Total: 54.99 PLN". The order was placed for "Total 144.99 PLN", which is the subtotal plus shipping (129.99 + 15) with no discount. This part is new: the order total differs from the cart total.
   - Reproduction: sign in as demo@shop.test, go to #/cart, remove the lines, add Desk lamp from "Products", apply SAVE10 in textbox "Discount code", click "Place order", and compare the cart total with the "Thank you" text.
8. Console and network errors from GET /api/recommendations (404) were already reported earlier and are not repeated here.
   - Verifier: the scenario does not ask for this (It only repeats the unrelated recommendations 404 console errors and states no expectation.).