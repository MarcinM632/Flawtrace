## Steps
### Part 1: Register, failed sign-in, header
[s1] PASS — Opened http://127.0.0.1:39043/#/register → heading "Create an account" with textboxes "Name", "Email", "Password" and button "Create account".
[s2] FAIL — Filled "Name" = "AUTOTEST UI Anna", "Email" = "AUTOTEST.UI.Anna@Mail.com", "Password" = "Secret12" and pressed button "Create account" → no account was created. The page stayed on #/register and the alert showed "Password must have at least 8 characters and a digit". POST /api/auth/register returned 400. The request body carried the password "Secret12" (8 characters, one digit). The response body was {"error":"Password must have at least 8 characters and a digit"}.
[s3] PASS — Filled "Name" = "AUTOTEST UI Short", "Email" = "autotest.ui.short@mail.com", "Password" = "Secret1" and pressed "Create account" → alert "Password must have at least 8 characters and a digit". POST /api/auth/register returned 400.
[s4] PASS — Filled "Name" = "   ", "Email" = "autotest.ui.noname@mail.com", "Password" = "Secret123" and pressed "Create account" → alert "Name is required". POST /api/auth/register returned 400.
[s5] PASS — Opened #/login → heading "Sign in" with textboxes "Email" and "Password".
[s6] FAIL — Filled "Email" = "autotest.ui.anna@mail.com", "Password" = "<password>" (the wrong one, "Wrong12345") and pressed button "Sign in" → alert "User not found". POST /api/auth/login returned 404. The scenario expects 401 "Invalid email or password". The Anna account does not exist because s2 failed.
[s7] FAIL — Filled "Email" = "autotest.ui.nobody@mail.com", "Password" = "<password>" and pressed "Sign in" → alert "User not found". POST /api/auth/login returned 404. The scenario expects 401 "Invalid email or password".
[s8] PASS — Filled "Email" = "demo@shop.test", "Password" = "<password>" and pressed "Sign in" → URL #/ with heading "Products".
[s9] PASS — Pressed link "Sign out" → the header shows link "Sign in" and link "Register".

### Part 2: Duplicate email and weak password
[s10] PASS — Opened http://127.0.0.1:39043/#/register → heading "Create an account" with textboxes "Name", "Email", "Password" and button "Create account".
[s11] PASS — Setup for §2, first account made through the form because the API call can't be made from the page: filled "Name" = "AUTOTEST Dup", "Email" = "autotest.ui.dup@mail.com", "Password" = <password>, pressed button "Create account" → heading "Account created" and text "You can sign in now.".
[s12] PASS — Went to #/login, then back to #/register → empty form, heading "Create an account".
[s13] FAIL — Filled "Name" = "AUTOTEST Dup 3", "Email" = "AUTOTEST.UI.Dup@Mail.com", "Password" = <password>, pressed "Create account". Expected an error message in the form. The page instead showed heading "Account created" and text "You can sign in now.". No error message was shown.
[s14] FAIL — Went to #/login, then back to #/register. Filled "Name" = "AUTOTEST Weak", "Email" = "autotest.ui.weak@mail.com", "Password" = "Abc12", pressed "Create account". The alert showed "Password must be at least 6 characters". This is not the rule the scenario expects (see a11). The page stayed on the form.
[s15] PASS — Changed "Password" to "Abc1234", pressed "Create account" → the alert showed "Password must have at least 8 characters and a digit". The page stayed on the form and no "Account created" heading appeared.

### Part 3: Account lock after failed sign-ins
[s16] PASS — On /#/register I filled textbox "Name" (AUTOTEST Lock), textbox "Email" (autotest.ui.lock@mail.com) and textbox "Password" (<password>), then pressed button "Create account" → the page showed heading "Account created" and the text "You can sign in now."
[s17] PASS — I pressed link "Sign in" → URL #/login with heading "Sign in".
[s18] PASS — I filled Email autotest.ui.lock@mail.com and Password "Wrong12345", then pressed button "Sign in" four times → each press was answered with HTTP 401 POST /api/auth/login. The alert "Invalid email or password" was shown and the URL stayed #/login.
[s19] PASS — I changed Password to the right one (<password>) and pressed button "Sign in" → the URL became #/ and heading "Products" appeared. The header showed autotest.ui.lock@mail.com and link "Sign out".
[s20] PASS — I pressed link "Sign out", then opened #/login → the sign-in form was shown.
[s21] PASS — I filled Email autotest.ui.lock@mail.com and Password "Wrong12345", then pressed button "Sign in" five times in a row → each press was answered with HTTP 401 POST /api/auth/login.
[s22] FAIL — I changed Password to the right one (<password>) and pressed button "Sign in". Expected: a locked-account message in #msg and no session stored. Page showed: sign-in succeeded. The URL became #/, heading "Products" appeared, the header showed autotest.ui.lock@mail.com and link "Sign out", and localStorage held the key "session". The browser signals recorded no 423 response. The only failed call after this press was GET /api/recommendations (404).

## Checks
### Part 1: Register, failed sign-in, header
[a1] FAIL — Registering AUTOTEST UI Anna with a valid 8-character password containing a digit should be accepted (201). It was rejected with 400 "Password must have at least 8 characters and a digit" (after s2).
[a2] PASS — The 7-character password "Secret1" is rejected with "Password must have at least 8 characters and a digit" (after s3).
[a3] PASS — The blank name is rejected with "Name is required", and only the name rule is shown (after s4).
[a4] FAIL — Wrong password for the Anna email should give "Invalid email or password". The page showed "User not found" (after s6).
[a5] FAIL — An unregistered email should give the same message as the wrong-password case, "Invalid email or password". The page showed "User not found" (404) (after s7).
[a6] FAIL — After the demo sign-in the header should show "Demo Customer". The navigation showed the text "demo@shop.test" (after s8).
[a7] PASS — After the demo sign-in the navigation has a link "Sign out" and no link "Sign in" (after s8).
[a8] PASS — After pressing "Sign out" the navigation shows link "Sign in" again and no link "Sign out" (after s9).

### Part 2: Duplicate email and weak password
[a9] PASS — The first registration of autotest.ui.dup@mail.com showed the heading "Account created" (after s11).
[a10] FAIL — Registering "AUTOTEST.UI.Dup@Mail.com" should show a duplicate-email error in the form and no "Account created" page. The page showed heading "Account created" and "You can sign in now.". The network call POST /api/auth/register returned 201 Created, at http://127.0.0.1:39043/#/register (after s13).
[a11] FAIL — With password "Abc12" the form should show the same rule as the API, "Password must have at least 8 characters and a digit". It showed "Password must be at least 6 characters" (after s14).
[a12] PASS — With password "Abc12", no /api/ request was made. The network list was empty and the form stayed on the page (after s14).
[a13] PASS — With password "Abc1234", the server answered POST /api/auth/register 400 Bad Request and the form showed "Password must have at least 8 characters and a digit" (after s15).
[a14] PASS — With password "Abc1234", the "Account created" page was not shown (after s15).

### Part 3: Account lock after failed sign-ins
[a15] PASS — Registration of autotest.ui.lock@mail.com showed "Account created" (after s16)
[a16] PASS — Four wrong-password sign-ins each returned 401 and showed the alert "Invalid email or password" (after s18)
[a17] PASS — Sign-in with the right password after four failures succeeded: URL #/, heading "Products", link "Sign out" visible (after s19)
[a18] PASS — Five wrong-password sign-ins in a row each returned 401 (after s21)
[a19] FAIL — Expected: the right password after five failures is refused with 423. Page showed: sign-in succeeded and the user went to #/ (after s22)
[a20] FAIL — Expected: a locked-account message in #msg after the lock. Page showed: no locked message. The user was signed in and no #msg element existed (after s22)
[a21] FAIL — Expected: no session stored after the lock. Page showed: localStorage key "session" present (after s22)

## Not checked
- [skipped] Sign-in of the ui-marked Anna account (200, name "AUTOTEST UI Anna", token, expiresIn 3600). The account could not be created because s2 failed. (Part 1: Register, failed sign-in, header)
- [UI cannot] (API) The 201 status and the response body fields of the Anna registration (id, email, name, createdAt, no passwordHash). The page shows none of these. The call returned 400 here anyway. (Part 1: Register, failed sign-in, header)
- [UI cannot] (API) Checking that no account was created by the short-password registration. The page cannot show this. (Part 1: Register, failed sign-in, header)
- [UI cannot] (API) The status 401 and the equality of the two sign-in responses. The page shows only the message text. (Part 1: Register, failed sign-in, header)
- [UI cannot] (API) POST /api/auth/register for autotest.dup@mail.com with name "AUTOTEST Dup" => 201. (Part 2: Duplicate email and weak password)
- [UI cannot] (API) POST /api/auth/register for AUTOTEST.Dup@Mail.com => 409 with a duplicate-email message. Sign-in works only with the first password, and there is no second account. (Part 2: Duplicate email and weak password)
- [UI cannot] (API) POST /api/auth/register for autotest.nodigit@mail.com with password "Secretabc" => 400 "Password must have at least 8 characters and a digit". (Part 2: Duplicate email and weak password)
- [UI cannot] (API) The exact status codes and the token in the response body of POST /api/auth/login. The UI showed only the 401s reported in the browser signals and the successful sign-in. The 423 status was never seen, because no lock happened. (Part 3: Account lock after failed sign-ins)

## Findings
1. A valid password is rejected at registration (s2, a1). The scenario expects 201 for "Secret12" (8 characters, one digit). The page showed the alert "Password must have at least 8 characters and a digit" with a 400. The request body had password "Secret12". Reproduction: open #/register, enter Name "AUTOTEST UI Anna", Email "AUTOTEST.UI.Anna@Mail.com" and Password "Secret12", then press "Create account". This blocked the Anna sign-in check.
2. Failed sign-in reveals whether an email is registered (s6, s7, a4, a5). Both the wrong-password attempt and the unknown-email attempt returned 404 and the alert "User not found". The scenario expects 401 and "Invalid email or password" for both. The Anna account did not exist because of finding 1, so the wrong-password case may have hit the unknown-user path. The unknown-email case (s7) fails on its own.
3. The header shows the email instead of the name (a6). After signing in as demo@shop.test, the navigation showed the text "demo@shop.test", not "Demo Customer". The scenario itself says "today it shows the email".
   - Verifier: the scenario does not ask for this (The scenario text itself says the header shows the email today; the expectation of the name is cut off and is not a stated requirement here.).
4. A duplicate email in a different letter case is accepted (s13, a10). The scenario expected an "already registered" error in the #msg element and no "Account created" page. Actual: the page showed "Account created", and POST /api/auth/register returned 201. Before this step, autotest.ui.dup@mail.com already existed from s11. To reproduce: () () () () ()
   - Same cause, seen again: Open #/register.
   - Same cause, seen again: Register autotest.ui.dup@mail.com.
   - Same cause, seen again: Open #/register again.
   - Same cause, seen again: Register AUTOTEST.UI.Dup@Mail.com.
   - Same cause, seen again: The second registration succeeds. This run created a second account with the same email in different letter case.
5. The client-side weak-password message differs from the server rule (s14, a11). With "Abc12" the form showed "Password must be at least 6 characters" and made no request. Expected: "Password must have at least 8 characters and a digit". The client rule (6 characters) is also weaker than the server rule (8 characters and a digit). A password of 6 or 7 characters passes the client check and is rejected only by the server. To reproduce: on #/register enter "AUTOTEST Weak", autotest.ui.weak@mail.com and "Abc12", then press "Create account".
6. The account is not locked after 5 failed sign-ins in a row (s22, a19, a20, a21)
   - Expected: after five wrong passwords the right password "Lock12345" is refused (423) and the form shows a locked-account message in #msg, with no session stored.
   - Seen: after five wrong passwords the right password signed the user in. The snapshot shows the header text autotest.ui.lock@mail.com, link "Sign out" and heading "Products". localStorage contained "session".
   - Previous state: the counter had been reset by a successful sign-in in s19. Then s21 gave exactly five 401s, and the next attempt succeeded.
   - Reproduction: open #/register and create autotest.ui.lock@mail.com with password Lock12345. Open #/login. Enter the wrong password "Wrong12345" and press "Sign in" five times. Enter "Lock12345" and press "Sign in". You are signed in instead of seeing a lock message.