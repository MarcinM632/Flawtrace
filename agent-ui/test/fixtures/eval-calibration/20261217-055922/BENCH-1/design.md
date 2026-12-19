BENCH-1 — Customer registration and sign-in
Scope: POST /api/auth/register, POST /api/auth/login and pages #/register, #/login on the test environment (shop, develop). Own accounts AUTOTEST-*, never demo@shop.test.
Business cases: BC1 Visitor registers with valid data→§1 | BC2 Same customer registers again in other letter case→§2 | BC3 Visitor chooses a password at the length limit→§3 | BC4 Someone probes emails and passwords→§4 | BC5 Account locked after 5 failures in a row→§5 | BC6 Customer signs in and sees the header→§6
Flow: F1 Visitor creates an account→§1 | F2 Visitor registers the same email again→§2 | F3 Visitor signs in→§6 | F4 Five failed sign-ins in a row→§5
Bug patterns: none for shop
Sources: BENCH-1, static-review.md, src/auth.js, src/config.js, public/app.js

## 1. Visitor registers with valid data [none]
- 1) POST /api/auth/register {name:"AUTOTEST Anna", email:"AUTOTEST.Anna@Mail.com", password:"Secret123"} => 201; body id, name "AUTOTEST Anna", createdAt present, email "autotest.anna@mail.com"; body has no password or passwordHash field (src: BENCH-1; src/auth.js:8; static #3)
- 1) POST /api/auth/register {name:"   ", email:"autotest.noname@mail.com", password:"Secret123"} => 400 "Name is required"; 2) POST /api/auth/login with that email => not signed in, account not created (src: BENCH-1; src/auth.js:14)
- 1) POST /api/auth/register {name:"AUTOTEST Bad", email:"autotest.bad", password:"Secret123"} => 400 "Email is not valid" (src: BENCH-1; src/auth.js:12)
Not covered: field types, malformed JSON.

## 2. Same customer registers again in other letter case [none]
- 1) register "AUTOTEST.Dup@Mail.com" / "Secret123" => 201; 2) register "autotest.dup@mail.com" / "Secret123" => 409 "This email is already registered" (src: BENCH-1; src/auth.js:15)
- 1) register "autotest.rev@mail.com" => 201; 2) register "AUTOTEST.Rev@Mail.com" => 409, not 201; the same customer must not hold two accounts (src: BENCH-1; static #3; src/auth.js:15)
- 1) open #/register; 2) submit name "AUTOTEST Anna", email "autotest.dup@mail.com", password "Secret123" => the form shows "This email is already registered" in #msg; the "Account created" page is not shown (src: BENCH-1; public/app.js:71-72)
Not covered: leading/trailing spaces in the duplicate check (To confirm).

## 3. Visitor chooses a password at the length limit [none]
- Register with unique emails and password "Abcde12" (7 chars) / "Abcdef12" (8) / "Abcdefg12" (9) => 400 / 201 / 201; the 400 text is "Password must have at least 8 characters and a digit" (src: BENCH-1; src/auth.js:13; static #4)
- Register with "Abcdefgh" (8 chars, no digit) => 400 same message; only the missing digit is broken (src: BENCH-1; src/auth.js:13)
- 1) open #/register; 2) enter password "Ab1de" (5 chars) => form shows the same rule as the requirement: at least 8 characters and a digit (src: BENCH-1; public/app.js:69)
- 1) open #/register; 2) enter "Abc1234" (7 chars) with valid name and email => form must reject it with the rule text, as the server does (src: BENCH-1; public/app.js:69; src/auth.js:13)
Not covered: passwords over 9 characters, non-ASCII digits.

## 4. Someone probes emails and passwords [none]
- 1) register "autotest.p@mail.com" / "Secret123"; 2) POST /api/auth/login with "autotest.p@mail.com" / "Wrong1234" => 401 {error:"Invalid email or password"} (src: BENCH-1)
- 1) POST /api/auth/login "autotest.unknown@mail.com" / "Secret123" (never registered) => 401 with the identical message "Invalid email or password", not 404 "User not found" (src: BENCH-1; src/auth.js:25)
Not covered: nothing.

## 5. Account locked after 5 failures in a row [none]
- 1) register "autotest.lock@mail.com" / "Secret123"; 2) login 5 times with "Wrong1234" => each 401; 3) login with "Secret123" => 423 even with the right password (5th failure sets the lock; MAX_FAILED_LOGINS 5) (src: BENCH-1; src/config.js:6; src/auth.js:26,29; static #2)
- 1) register "autotest.reset@mail.com"; 2) login with wrong password 4 times => 401; 3) login with "Secret123" => 200; 4) login with wrong password 4 times => 401; 5) login with "Secret123" => 200; the counter resets after success, so failures must be in a row (src: BENCH-1; src/auth.js:32)
- 1) after the lock of the first check, login with wrong "Wrong1234" => 423 and not 401 (src: BENCH-1; src/auth.js:26)
Not covered: waiting for the lock to expire (duration open, see To confirm).

## 6. Customer signs in and sees the header [none]
- 1) register "autotest.ok@mail.com", name "AUTOTEST Ok", password "Secret123"; 2) POST /api/auth/login with "AUTOTEST.OK@mail.com" / "Secret123" => 200; token present; expiresIn 3600; user.name "AUTOTEST Ok" (src: BENCH-1; src/config.js:5; src/auth.js:35)
- 1) sign in on #/login as that customer => header shows the customer's name and the "Sign out" link; "Sign in" link is gone (src: BENCH-1; public/app.js:18)
- 1) click "Sign out" => header shows "Sign in" again (src: BENCH-1; public/app.js:19)
Not covered: token expiry after 1 hour.

## Summary
1 Registration | none | 3 | high
2 Duplicate email | none | 3 | high
3 Password limit | none | 4 | medium
4 Probing | none | 2 | high
5 Lock | none | 3 | critical
6 Sign-in and header | none | 3 | medium

## To confirm
- static #1: is the lock 15 minutes (description, src/config.js:7) or 30 (acceptance criteria)? The duration is not checked.
- Header shows email in code (public/app.js:18) while the task says the customer's name: expected follows the task.
- Does the duplicate check also ignore leading and trailing spaces (src/auth.js:16)?
- how-we-test.md has no test data prefix or environment address: AUTOTEST- assumed.