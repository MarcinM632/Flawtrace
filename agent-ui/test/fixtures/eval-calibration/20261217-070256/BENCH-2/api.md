WYNIK: Four product defects found in product search and pagination. Steps 1.1–1.3, 2.1–2.3, 3.2 and 4.2 fail. Steps 3.1, 3.3–3.6 and 4.1 pass. 3 of 6 design sections have API checks that all passed (sections 3 and 4 partly). Sections 5 and 6.1–6.2 are not verifiable via MCP.
ZLECENIE:
- [ZROBIONO] section 1 (§1, medium): search "MUG" in capitals, "mug", "Mug" and "zzz". Results are wrong (see BŁĘDY).
- [ZROBIONO] section 2 (§2, HIGH): browse the catalogue A-Z with the default page, page 3, and q=mug with pageSize=5. Results are wrong (see BŁĘDY).
- [ZROBIONO] section 3 (§3, HIGH): page size and page number boundaries, run with the six BVA items. Five passed. The pageSize=51 item failed.
- [ZROBIONO] section 4 (§4, low): one-character and two-character query. q=m passed. q=mu gave the wrong total and items.
- [NIE DA SIĘ PRZEZ MCP] section 5 (§5, medium): pager texts "Page 1 of 3" and "Page 3 of 3" and the Previous/Next buttons need the web page.
- [NIE DA SIĘ PRZEZ MCP] section 6 (§6, medium): the "12.50 PLN" price format and the "No products found" message need the web page.
KROKI:
1. Read the environment status: the catalogue group is loaded and writes are allowed. No test data was needed or created. The knowledge base file how-we-test.md contains only template placeholders, so the AUTOTEST prefix was not used.
2. Ran the six BVA items of section 3 with the technique tool. Verdicts: pass for page:min-1, page:min, pageSize:min-1, pageSize:min and pageSize:max. Fail for pageSize:max+1 (calls c11, c12), with the reason "accepted a value the specification forbids".
3. [BŁĄD] q=MUG returned items = [] and total = 23 (expected 8 mugs, total 8) [c13]. A retest gave the same result [c22].
4. [BŁĄD] q=mug returned 6 items, without "Mug coaster set" and "Mug warmer", and total = 23 [c14]. q=Mug returned only those 2 items, and total = 23 [c15].
5. [BŁĄD] q=zzz returned items = [] but total = 23 (expected 0) [c16]. A retest gave the same result [c23].
6. [BŁĄD] The default call returned pageSize 10, 10 items and total 23. Item 1 was "Apron" and item 10 was "Kitchen scale" [c17]. Item 7 was "Espresso cup set", where "eco bag" was expected [c17]. "eco bag" was last on page 3 [c24].
7. [BŁĄD] page=3 returned "Water bottle 0.7 l", "Zebra notebook" and "eco bag", with total 23 [c18]. Expected: "Travel mug steel", "Water bottle 0.7 l", "Zebra notebook". A retest gave the same result [c24].
8. [BŁĄD] q=mug&page=1&pageSize=5 returned 5 items, from "Ceramic mug black" to "Thermal mug 0.5 l" [c19]. Expected: "Ceramic mug black" … "Mug warmer". total = 23, where 8 was expected [c19].
9. q=m returned total 23, as expected [c20]. [BŁĄD] q=mu returned 6 items, without "Mug coaster set" and "Mug warmer", and total 23 (expected total 8) [c21].
10. Read the pageSize=0 and page=0 errors directly: "pageSize must be a whole number from 1 to 50" [c26] and "page must be a whole number from 1" [c27]. Both match the design.
11. pageSize=50 returned 23 items and pageSize = 50 [c28]. pageSize=1 returned 1 item, "Apron", total 23 [c29].
12. [BŁĄD] pageSize=51 returned HTTP 200 with 23 items and pageSize = 51 [c25]. Expected 400. The technique run gave the same fail verdict (step 2).
BŁĘDY:
### Search is case-sensitive: "MUG" finds no products, and "mug" misses two mugs
KROK: 3, 4, 9
ENDPOINT: `search_products`
OCZEKIWANO: q=MUG, q=mug and q=Mug each return the same 8 mugs with total = 8 (BENCH-2 AC1, from the task procedure).
OTRZYMANO: q=MUG returned items = [] (potwierdzone retestem [c22]). q=mug returned 6 items [c14]. q=Mug returned 2 items [c15]. q=mu returned 6 items [c21].
RODZAJ: PRODUKT
BRAMKA: The expected result is written in the procedure (BENCH-2 AC1), and a customer typing capitals would see no mugs, so this is a real defect.
### Total ignores the search filter
KROKI: 5, 8, 9
ENDPOINT: `search_products`
OCZEKIWANO: total equals the number of matching products: 0 for q=zzz, and 8 for q=mug with pageSize=5 (BENCH-2 AC4).
OTRZYMANO: total = 23 for q=zzz (potwierdzone retestem [c23]), and total = 23 for q=mug&pageSize=5 [c19] and for q=mu [c21].
RODZAJ: PRODUKT
BRAMKA: The rule is written in the procedure (BENCH-2 AC4). A wrong total breaks the pager and the empty-result message for the customer, so this is a real defect.
### Catalogue order is not A-Z regardless of case ("eco bag" is last)
KROKI: 6, 7
ENDPOINT: `search_products`
OCZEKIWANO: Case-insensitive A-Z order. Item 7 of page 1 is "eco bag", and page 3 is "Travel mug steel", "Water bottle 0.7 l", "Zebra notebook" (BENCH-2 AC3, AC5).
OTRZYMANO: Item 7 is "Espresso cup set" [c17]. Page 3 is "Water bottle 0.7 l", "Zebra notebook", "eco bag" (potwierdzone retestem [c24]).
RODZAJ: PRODUKT
BRAMKA: The order is in the acceptance criteria quoted in the procedure. The open question about popularity versus A-Z remains, so this holds only if A-Z is confirmed.
### Page size 51 is accepted although the maximum is 50
KROKI: 2, 12
ENDPOINT: `search_products`
OCZEKIWANO: pageSize=51 returns HTTP 400. The maximum is 50 per the API specification (spec maximum=50, reported by the technique tool).
OTRZYMANO: HTTP 200 with 23 items and pageSize = 51 [c25] (potwierdzone retestem [c25]).
RODZAJ: PRODUKT
BRAMKA: The 50 limit is in the specification and in the procedure. The server contradicts it, so this is a real defect. The design text "the current limit is 100" is a drafting remark, not an expectation.
STAN KOŃCOWY: Nothing was created, changed or deleted. Every call was a read-only GET on /api/products. The catalogue still shows 23 products (total = 23) [c28].