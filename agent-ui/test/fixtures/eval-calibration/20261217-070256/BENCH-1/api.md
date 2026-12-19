WYNIK: 11 of 16 API checks passed. Five failed: "Secret12" is rejected, passwordHash is returned, the same email in other letter case is accepted, an unknown email returns 404, and the account is not locked after 5 failures. The 6 UI checks are not verifiable via MCP.
ZLECENIE:
- [ZROBIONO] step 1 (§1, HIGH): registration with valid data. 201 and lowercase email were returned, but the password was changed and passwordHash is in the body (see BŁĘDY).
- [ZROBIONO] step 1 (§1, HIGH): 7-character password rejected with 400, and blank name rejected with 400.
- [ZROBIONO] step 2 (§2, HIGH): registering the same email in other letter case through the API. The expected 409 was not returned, so the check failed.
- [NIE DA SIĘ PRZEZ MCP] step 2 (§2, HIGH): #/register shows "This email is already registered" in #msg. This needs the web page.
- [NIE DA SIĘ PRZEZ MCP] step 3 (§3, MEDIUM): #/register with "Abc12" and with "Abc1234". This needs the web page.
- [ZROBIONO] step 3 (§3, MEDIUM): 9-character password with no digit rejected with 400.
- [ZROBIONO] step 4 (§4, HIGH): wrong password gives 401. The unknown-email case failed because it returned 404.
- [ZROBIONO] step 5 (§5, HIGH): four failures, then a success. The check after 5 failures failed because the right password returned 200, while the design expects 423.
- [NIE DA SIĘ PRZEZ MCP] step 5 (§5, HIGH): #/login locked-account message. This needs the web page.
- [ZROBIONO] step 6 (§6, MEDIUM): API sign-in with different letter case in the email. It returned 200, the lowercase email, the name and expiresIn 3600.
- [NIE DA SIĘ PRZEZ MCP] step 6 (§6, MEDIUM): header with name and "Sign out" on #/login, and the "Sign in" link after sign-out. This needs the web page.
- [NIE DA SIĘ PRZEZ MCP] BC7 (lock expiry): the lock length is unconfirmed and there is no way to move the clock.
KROKI:
1. Registered "AUTOTEST Anna" with "AUTOTEST.Anna-api01@Mail.com" and password "Secret12" (8 characters, one digit). The result was 400 "Password must have at least 8 characters and a digit" [c1]. The same call repeated gave 400 [c7].
2. Registered the same user with password "Secret123". The result was 201, id 4, email "autotest.anna-api01@mail.com", and a passwordHash field in the body [c8].
3. Registered "autotest.short-api01@mail.com" with "Secret1", which returned 400 with the password message [c2]. Registered a blank name ("   ") with "autotest.noname-api01@mail.com", which returned 400 "Name is required" [c3]. Registered "autotest.nodigit-api01@mail.com" with "Secretabc", which returned 400 with the password message [c4].
4. Registered "autotest.dup-api01@mail.com" and got 201, id 2 [c5]. Registered "AUTOTEST.Dup-api01@Mail.com" with a different name and got 201, id 5 [c9]. Repeated that call and got 201, id 6 [c10].
5. [BŁĄD] The same email in other letter case returned 201 instead of the expected 409 [c9, c10]. This created ids 5 and 6 next to id 2 [c5].
6. Signed in as "autotest.anna-api01@mail.com" with "Wrong12345" and got 401 "Invalid email or password" [c11].
7. [BŁĄD] Signed in as "autotest.nobody-api01@mail.com" and got 404 "User not found" [c12]. The same call repeated gave 404 [c14].
8. Registered "autotest.lock-api01@mail.com" with "Lock12345" and got 201, id 3 [c6]. Sent 4 wrong passwords and got 401 each time [c15, c16, c17, c18]. Then "Lock12345" returned 200 with a token [c19].
9. Sent 5 wrong passwords in a row (calls c20 to c24) and got status 401 in each [c20, c21, c22, c23, c24].
10. [BŁĄD] Sent "Lock12345" after those 5 failures and got status 200 with a token [c25]. The design expects 423, which was not returned. The repeat also gave 200 [c26]. Note that c25 itself may have reset the counter, so the repeat is not a clean second attempt.
11. Signed in as "AUTOTEST.Anna-api01@Mail.com" with "Secret123". It returned 200, user.email "autotest.anna-api01@mail.com", user.name "AUTOTEST Anna", expiresIn 3600 [c13].
BŁĘDY:
### A valid 8-character password with a digit is rejected at registration
KROK: 1
ENDPOINT: `register`
OCZEKIWANO: 201 for password "Secret12" (8 characters, one digit), as the design and BENCH-1 state.
OTRZYMANO: 400 "Password must have at least 8 characters and a digit" (potwierdzone retestem [c7]) [c1].
RODZAJ: PRODUKT
BRAMKA: The expected value comes from the design (src/auth.js:13). The input was valid and the 8-character boundary is a real business rule, so this is a defect. The message itself says 8 is allowed.
### Registration response exposes the password hash (HIGH)
KROK: 2
ENDPOINT: `register`
OCZEKIWANO: A 201 body with no passwordHash field.
OTRZYMANO: The body contains passwordHash "e4c501fa9194265e3fc4cbfb5ed7c2020d0ab2ad7c15e0cb357d78c44265e81c" [c8] (potwierdzone retestem [c10]).
RODZAJ: PRODUKT
BRAMKA: The design (static #3, BENCH-1) states that no passwordHash is returned, and leaking hashes is a security defect a user would care about.
### The same email in other letter case creates a second account (HIGH)
KROK: 5
ENDPOINT: `register`
OCZEKIWANO: 409 "This email is already registered" for "AUTOTEST.Dup-api01@Mail.com" when "autotest.dup-api01@mail.com" exists.
OTRZYMANO: Status 201 with id 5 [c9] (potwierdzone retestem [c10], id 6).
RODZAJ: PRODUKT
BRAMKA: BENCH-1 and static #4 state the rule, and duplicate accounts per address are a real business problem.
### Unknown email reveals that the email is not registered (HIGH)
KROK: 7
ENDPOINT: `login`
OCZEKIWANO: 401 "Invalid email or password", the same as for a wrong password.
OTRZYMANO: 404 "User not found" [c12] (potwierdzone retestem [c14]).
RODZAJ: PRODUKT
BRAMKA: The design (src/auth.js:25) and BENCH-1 require the same answer for both cases. A different answer lets anyone find which emails are registered.
### The account is not locked after 5 failed sign-ins (HIGH)
KROK: 10
ENDPOINT: `login`
OCZEKIWANO: 423 for the right password after 5 failed sign-ins in a row.
OTRZYMANO: Status 200 with a token [c25] (potwierdzone retestem [c26]).
RODZAJ: PRODUKT
BRAMKA: The BENCH-1 criteria require 423 after 5 failures. static #2 (lockUntil vs lockedUntil mismatch) is an open question, but the criteria are the source used here, and an unlocked account allows password guessing.
STAN KOŃCOWY: No API exists to delete or edit accounts, so these test accounts remain on the environment and were not removed. They are all AUTOTEST with "api" in the email: id 4 "autotest.anna-api01@mail.com" [c8], id 3 "autotest.lock-api01@mail.com" [c6], and ids 2, 5, 6 "autotest.dup-api01@mail.com" [c5, c9, c10]. The rejected registrations (short, noname, nodigit, Anna with "Secret12") created nothing, as each returned 400 [c1, c2, c3, c4]. No configuration values were changed. The test emails were changed from the design's names to ones with "api", and the Anna password from "Secret12" to "Secret123" after the first was rejected.