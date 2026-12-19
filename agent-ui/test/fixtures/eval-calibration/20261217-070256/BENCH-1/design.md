BENCH-1 — Customer registration and sign-in
Scope: POST /api/auth/register, POST /api/auth/login and pages #/register, #/login of the shop service on the test environment (branch develop). Test users use the prefix AUTOTEST.
Business cases: BC1 Visitor registers with valid data→§1 | BC2 Same email in other letter case→§2 | BC3 Weak password or missing name on the form→§3 | BC4 Wrong password or unknown email→§4 | BC5 Five failed sign-ins lock the account→§5 | BC6 Customer signs in and sees own name→§6 | BC7 Lock expires after the lock time→To confirm
Flow: F1 Visitor creates an account→§1 | F2 Visitor signs in with the new account→§6 | F3 Registration page shows server and password rules→§2, §3 | F4 Failed sign-ins→§4 | F5 Repeated failures lock the account→§5 | F6 Header after sign-in→§6
Bug patterns: none for shop
Sources: BENCH-1 description and acceptance criteria; static-review.md; src/auth.js; src/config.js; public/app.js; POST /api/auth/register; POST /api/auth/login

## 1. Visitor registers a new account [none]
- 1) POST /api/auth/register {"name":"AUTOTEST Anna","email":"AUTOTEST.Anna@Mail.com","password":"Secret12"} (8 characters, one digit) => 201; body has id, email "autotest.anna@mail.com", name, createdAt and no passwordHash field (read the response body) (src: BENCH-1; src/auth.js:8; src/auth.js:13; static #3)
- 1) POST /api/auth/register {"name":"AUTOTEST Short","email":"autotest.short@mail.com","password":"Secret1"} (7 characters) => 400 "Password must have at least 8 characters and a digit"; no account is created (src: BENCH-1; src/auth.js:13)
- 1) POST /api/auth/register {"name":"   ","email":"autotest.noname@mail.com","password":"Secret123"} => 400 "Name is required"; only the name rule is broken (src: BENCH-1; src/auth.js:14)
Not covered: invalid email format (no case in the task beyond "valid address").

## 2. Visitor registers an email that exists in other letter case [none]
- 1) POST /api/auth/register {"name":"AUTOTEST Dup","email":"autotest.dup@mail.com","password":"Secret123"} => 201. 2) POST /api/auth/register {"name":"AUTOTEST Dup 2","email":"AUTOTEST.Dup@Mail.com","password":"Secret123"} => 409 "This email is already registered"; no second account (sign-in works only for the first password set) (src: BENCH-1; src/auth.js:15; static #4)
- 1) On #/register enter name "AUTOTEST Dup 3", email "AUTOTEST.Dup@Mail.com", password "Secret123", press "Create account" => the form shows "This email is already registered" in the #msg element; the "Account created" page is not shown (src: BENCH-1; public/app.js:71)

## 3. Visitor enters a weak password on the registration form [none]
- 1) On #/register enter name "AUTOTEST Weak", email "autotest.weak@mail.com", password "Abc12" (5 characters) => the form shows the same rule as the API, "Password must have at least 8 characters and a digit"; no request creates an account (src: BENCH-1; public/app.js:69)
- 1) On #/register enter the same data with password "Abc1234" (7 characters) => the form shows the password rule from the server (400) and no "Account created" page (src: BENCH-1; src/auth.js:13; public/app.js:69)
- 1) POST /api/auth/register {"name":"AUTOTEST Nodigit","email":"autotest.nodigit@mail.com","password":"Secretabc"} (9 characters, no digit) => 400 "Password must have at least 8 characters and a digit" (src: BENCH-1; src/auth.js:13)

## 4. Visitor fails to sign in and learns nothing about registered emails [none]
- 1) POST /api/auth/login {"email":"autotest.anna@mail.com","password":"Wrong12345"} => 401 {"error":"Invalid email or password"} (src: BENCH-1; src/auth.js:30)
- 1) POST /api/auth/login {"email":"autotest.nobody@mail.com","password":"Secret12"} (never registered) => 401 with the same message "Invalid email or password"; status and message equal the wrong-password response (src: BENCH-1; src/auth.js:25)

## 5. Account is locked after 5 failed sign-ins in a row [none]
- 1) Register {"name":"AUTOTEST Lock","email":"autotest.lock@mail.com","password":"Lock12345"}. 2) POST /api/auth/login with "Wrong12345" four times => 401 each. 3) POST /api/auth/login with "Lock12345" => 200 with token (counter reset by a success) (src: BENCH-1; src/auth.js:32; src/config.js:6)
- 1) POST /api/auth/login with "Wrong12345" five times in a row => 401 each time. 2) POST /api/auth/login with the right password "Lock12345" => 423 (src: BENCH-1 criteria; src/auth.js:26; static #2)
- 1) After the lock, on #/login enter autotest.lock@mail.com / Lock12345 => the form shows a locked-account message in #msg and no session is stored (src: BENCH-1; public/app.js:57)
Not covered: the lock length, see To confirm.

## 6. Customer signs in and sees own name in the header [none]
- 1) POST /api/auth/login {"email":"AUTOTEST.Anna@Mail.com","password":"Secret12"} (account from §1) => 200; user.email "autotest.anna@mail.com", user.name "AUTOTEST Anna", token and expiresIn 3600 (src: BENCH-1; src/config.js:5; src/auth.js:24; src/auth.js:35)
- 1) On #/login sign in with demo@shop.test / Demo12345 => the header shows "Demo Customer" and a "Sign out" link; "Sign in" is not shown (read #nav; today it shows the email) (src: BENCH-1; public/app.js:18)
- 1) Press "Sign out" => the header shows "Sign in" again (src: public/app.js:21)

## Summary
1 Visitor registers | none | 3 | high
2 Same email, other case | none | 2 | high
3 Weak password on form | none | 3 | medium
4 Wrong password / unknown email | none | 2 | high
5 Lock after 5 failures | none | 3 | high
6 Header after sign-in | none | 3 | medium

## To confirm
- static #1: is the lock 15 minutes (description, src/config.js:7) or 30 minutes (criteria)? The expiry check needs the answer and a way to move the clock.
- static #2: is fixing the lockUntil/lockedUntil mismatch part of BENCH-1? Section 5 follows the criteria (423).
- The task does not state a message for a locked account on the sign-in form.
- Whether the header shows the name only, or the name with the email.