WYNIK: 4 of 13 API checks passed in sections 1, 2, 3 and 5 (wyliczone: 1 + 0 + 3 + 0 of 4 + 2 + 4 + 3), and the 4 checks in section 4 are not verifiable via MCP. SAVE10 on 129.99 gives discount 14, not 13.00 [c6]. A second code is added instead of replacing the first [c29]. Orders ignore the discount [c80].
ZLECENIE:
- [ZROBIONO] step 1 (§1, HIGH): SAVE10 on product 7, FIXED20 on products 10 and 8, SAVE10 on 16 × product 8, WINTER15 on product 12. Only FIXED20 matched the expected amounts.
- [ZROBIONO] step 2 (§2, HIGH): second code (SAVE10 then WINTER15) and SAVE10 applied twice. Both failed.
- [ZROBIONO] step 3 (§3, MEDIUM): NOSUCH, OLD5, SAVE10 below the minimum, SAVE10 at exactly the minimum, and FIXED20 below its minimum. Three checks passed. The check at exactly the minimum failed on the amount.
- [NIE DA SIĘ PRZEZ MCP] step 4 (§4, MEDIUM): #codeMsg, #discount, #shipping and #total on page #/cart need the web page. The lowercase code was called at API level only (step 9 in KROKI).
- [ZROBIONO] step 5 (§5, HIGH): orders with SAVE10 and FIXED20, and the order of a 200.00 cart. All three failed.
- [ZROBIONO] I used my own accounts autotest-x-api01 to autotest-x-api12@shop.test instead of demo@shop.test. The task gives no password for it and the knowledge base has none, so I did not guess one.
- [ZROBIONO] "Start each check with an empty cart" was done with a fresh account per check. Codes stay in the cart after the last item is removed [c9], so removing items does not give a clean state.
KROKI:
1. Registered and signed in the first account, autotest-x-api01@shop.test [c2, c3]. Its cart was empty (subtotal 0, codes []) [c4].
2. First account: product 7 × 1 gives subtotal 129.99, shipping 15, total 144.99 [c5]. After SAVE10 the cart shows discount 14 and total 130.99 [c6]. The same call on two other accounts gave the same result [c26, c55].
3. FIXED20 on products 10 and 8 (subtotal 161.5) gives discount 20, shipping 15, total 156.5 [c22, c23]. This matches the expectation.
4. SAVE10 on 16 × product 8 (subtotal 200) gives discount 21, shipping 15, total 194 [c24]. A second SAVE10 gives discount 42 [c27]. WINTER15 on product 12 (subtotal 199) gives discount 32, shipping 15, total 182 [c25]. A second WINTER15 gives discount 64 [c28].
5. [BŁĄD] Second SAVE10 on the first account: codes ["SAVE10","SAVE10"], discount 28, total 116.99 [c7, c8]. SAVE10 then WINTER15 on product 7: codes ["SAVE10","WINTER15"], discount 35, total 109.99 [c26, c29]. Repeating WINTER15 gives three codes [c78].
6. NOSUCH returned 404 "Unknown code" [c51] and the cart kept discount 0 [c58]. OLD5 returned 422 "Code expired" [c52] and the cart kept discount 0 [c59]. FIXED20 on the 149 cart returned 422 "Order too small for this code" [c54]. All three match.
7. SAVE10 on the 99 cart returned 422 "Order too small for this code" [c53]. I emptied the cart [c57] and added 8 × product 8 (subtotal 100) [c61]. SAVE10 was accepted with discount 11 and total 104 [c65]. Expected discount 10.00 and total 105.00.
8. [BŁĄD] 200.00 cart (16 × product 8): the cart shows shipping 15 and total 215 [c60]. The order shows shipping 15 and total 215 [c63]. The same cart was read on several accounts [c19, c49, c60].
9. The lowercase "save10" on product 7 returned 404 "Unknown code" [c68]. The ticket criteria and the dev comment disagree on this, so I did not count it as a defect (see PYTANIA).
10. [BŁĄD] Product 12 with FIXED20 gives cart total 194 [c56]. The order has shipping 15, total 214 and no discount or code [c64].
11. [BŁĄD] Product 7 with SAVE10 gives cart discount 14 and total 130.99 [c79]. The order has total 144.99 and no discount or code [c80]. An earlier identical order gave the same [c62].
12. After an order the cart is empty but keeps the code: SAVE10 [c66] and FIXED20 [c67]. After the fountain pen was removed, FIXED20 stayed and gave discount 12.5 on subtotal 12.5 [c69].
BŁĘDY:
### Percentage codes give the wrong discount (money, high priority)
KROK: 2, 4, 7
ENDPOINT: `apply_discount_code`
OCZEKIWANO: SAVE10 on 129.99 gives 13.00, on 200.00 gives 20.00 and on 100.00 gives 10.00. WINTER15 on 199.00 gives 29.85.
OTRZYMANO: SAVE10 gave 14 on 129.99 [c6, c26, c55], 21 on 200 [c24] and 11 on 100 [c65]. WINTER15 gave 32 on 199 [c25]. A second apply doubled the values to 42 [c27] and 64 [c28], so the values per code are stable (potwierdzone retestem [c26, c27, c28]).
RODZAJ: PRODUKT
BRAMKA: The expected amounts come from the ticket criteria and codes and from src/discounts.js:16, and a customer would be charged the wrong amount, so this is a defect.
### A second code does not replace the first; the same code stacks (high priority)
KROK: 5
ENDPOINT: `apply_discount_code`
OCZEKIWANO: After SAVE10 then WINTER15 the cart holds only ["WINTER15"] with discount 19.50, and SAVE10 applied twice keeps one entry with discount 13.00.
OTRZYMANO: Codes ["SAVE10","WINTER15"] with discount 35 [c29]. Codes ["SAVE10","SAVE10"] with discount 28 [c7] and 42 [c27]. Repeating WINTER15 added a third entry (potwierdzone retestem [c78]).
RODZAJ: PRODUKT
BRAMKA: The ticket criteria, whitebox #2 and the endpoint summary "replaces an applied one" all say one code at a time, so the stacking is a defect and not an accepted rule.
### The order ignores the discount code (money, high priority)
KROK: 10, 11
ENDPOINT: `place_order`
OCZEKIWANO: The order carries the discount and the code. For the backpack with FIXED20 the total is 194.00, the same as the cart total before the order.
OTRZYMANO: The order has total 214 and no discount or code fields [c64]. SAVE10 on product 7 gives order total 144.99 where the cart showed 130.99 [c79, c80] (potwierdzone retestem [c62, c80]).
RODZAJ: PRODUKT
BRAMKA: The ticket criteria, whitebox #1 and src/orders.js:11 expect the discount in the order, and the customer pays more than the cart showed, so this is a defect.
### No free shipping at exactly 200.00 (money, high priority)
KROK: 8
ENDPOINT: `get_cart`
OCZEKIWANO: A 200.00 cart has shipping 0.00 and total 200.00 (free from 200.00).
OTRZYMANO: The cart has shipping 15 and total 215 [c60]. The order has shipping 15 and total 215 [c63]. The same cart was read on other accounts (potwierdzone retestem [c19, c49]).
RODZAJ: PRODUKT
BRAMKA: The expected value comes from the ticket criteria, whitebox #4 and src/config.js:4, and customers lose the free shipping they were promised, so this is a defect.
STAN KOŃCOWY: The test accounts autotest-x-api01 to autotest-x-api12@shop.test remain, because there is no delete endpoint [c2, c10–c13, c30–c36]. I removed the cart lines of the accounts that still had items [c69–c77]. Codes remained that I could not clear: first account [c9], FIXED20 on the pen account [c70], SAVE10 twice [c71], WINTER15 twice [c72], SAVE10 and WINTER15 twice on the second-code account [c78], SAVE10 [c76], and on the order accounts SAVE10 [c66, c79] and FIXED20 [c67]. Four orders exist (placed by the order accounts) [c62, c63, c64, c80]. I did not touch demo@shop.test. I did not re-read every cart at the end, so the restore is not fully proven.