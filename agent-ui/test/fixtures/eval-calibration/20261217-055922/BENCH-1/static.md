BENCH-1 — Customer registration and sign-in
Repo/mode: shop, branch develop, MODE=static
Sources: BENCH-1 task text (no subtasks or comments available, Jira and Confluence not connected); api_endpoints auth; knowledge base test-process.md, how-we-test.md; files src/auth.js, src/config.js, src/store.js, server.js, public/app.js
Review: static, checklist-based + scenario-based + role-based | requirements: 17 | findings: 10 | scenarios: 8 | code files read: 5

## Requirements
R1 [functional] "A visitor can create an account with a name, an email and a password, and then sign in." (src: BENCH-1 description) | varies: flow
R2 [business rule] "an account is locked for 15 minutes after 5 failed sign-in attempts in a row" (src: BENCH-1 description) | varies: ordered domain, time
R3 [non-functional] "Sign-in must be secure." (src: BENCH-1 description) | varies: none
R4 [business rule] "The email must be a valid address." (src: BENCH-1 acceptance criteria) | varies: format
R5 [business rule] "It is saved in lower case." (src: BENCH-1 acceptance criteria) | varies: format
R6 [business rule] "An email can be registered only once; the check ignores letter case" (src: BENCH-1 acceptance criteria) | varies: rule combination
R7 [interface] "A second registration returns 409." (src: BENCH-1 acceptance criteria) | varies: interface
R8 [functional] "an email that is already registered shows the server's message "This email is already registered" in the form; no "Account created" page." (src: BENCH-1 acceptance criteria) | varies: flow
R9 [business rule] "The password has at least 8 characters and at least one digit." (src: BENCH-1 acceptance criteria) | varies: ordered domain, format
R10 [functional] "The registration form shows the same rule when the password is too short." (src: BENCH-1 acceptance criteria) | varies: ordered domain
R11 [business rule] "The name is required." (src: BENCH-1 acceptance criteria) | varies: none
R12 [interface] "A successful registration returns 201 with id, email, name and createdAt." (src: BENCH-1 acceptance criteria) | varies: interface
R13 [interface] "The response never contains the password or its hash." (src: BENCH-1 acceptance criteria) | varies: interface
R14 [business rule] "A wrong password and an unknown email both return 401 with the same message "Invalid email or password"" (src: BENCH-1 acceptance criteria) | varies: set of values, interface
R15 [business rule] "After 5 failed attempts in a row the account is locked for 30 minutes: sign-in returns 423 even with the right password." (src: BENCH-1 acceptance criteria) | varies: ordered domain, time, life cycle
R16 [functional] "A successful sign-in returns a token valid for 1 hour (expiresIn 3600)." (src: BENCH-1 acceptance criteria) | varies: time, interface
R17 [functional] "After sign-in the page header shows the customer's name and a "Sign out" link instead of "Sign in"." (src: BENCH-1 acceptance criteria) | varies: flow

## Existing logic
- Lock duration is configured as 15 minutes and the failed limit as 5: `LOCK_MINUTES: 15` (src: src/config.js:7)
- Token lifetime is 3600 seconds: `TOKEN_TTL_SECONDS: 3600` (src: src/config.js:5)
- Registration checks the password with `!(password.length > 8)` (src: src/auth.js:13)
- The duplicate check compares the raw input: `db.users.some((u) => u.email === email)` (src: src/auth.js:15)
- The registration response is built by a function that returns `passwordHash: u.passwordHash` (src: src/auth.js:8)
- An unknown email on sign-in returns `fail(404, 'User not found')` (src: src/auth.js:25)
- The lock check reads `user.lockUntil && user.lockUntil > Date.now()` (src: src/auth.js:26)
- The lock is written to another field: `user.lockedUntil = Date.now() + config.LOCK_MINUTES * 60000` (src: src/auth.js:29)
- The failed counter is reset only on success: `user.failed = 0;` (src: src/auth.js:32)
- The page header shows the email: `esc(s.user.email)` (src: public/app.js:18)
- The registration form blocks passwords shorter than 6: `pw.length < 6` (src: public/app.js:69)
- The registration page shows "Account created" for every status except 400 (src: public/app.js:71)
- The sign-in token and user are also used by cart and orders (src: server.js:39)

## Findings
1. [Inconsistency] [Major] Lock duration is 15 minutes in the description and 30 minutes in the acceptance criteria
Requirement: R2, R15
Task says: "an account is locked for 15 minutes after 5 failed sign-in attempts in a row" (src: BENCH-1 description) and "the account is locked for 30 minutes" (src: BENCH-1 acceptance criteria)
System or source says: the code uses 15 minutes: `LOCK_MINUTES: 15` (src: src/config.js:7)
Why it matters: the developer and the tester cannot know which value is correct. A customer is locked out for the wrong time.
Question for the author: Is the lock 15 or 30 minutes?
Suggested wording: "An account is locked for <N> minutes after 5 failed sign-in attempts in a row." in the description and in the criterion, with one value.

2. [Logic error] [Critical] The existing lock is written to one field and read from another, so it never starts
Requirement: R15
Task says: "After 5 failed attempts in a row the account is locked for 30 minutes: sign-in returns 423 even with the right password." (src: BENCH-1 acceptance criteria)
System or source says: the lock is set in `user.lockedUntil = Date.now() + config.LOCK_MINUTES * 60000` (src: src/auth.js:29) and checked in `user.lockUntil && user.lockUntil > Date.now()` (src: src/auth.js:26). The names differ, so line 26 is always false.
Why it matters: the account protection that is the purpose of the task does not work. Anyone can try passwords without limit.
Question for the author: Does the task cover the repair of the existing sign-in code, or is it assumed to work?
Suggested wording: "The lock set after 5 failed attempts must be the same value that the sign-in check reads; sign-in returns 423 until it expires."

3. [Logic error] [Major] Duplicate email check is case sensitive in the existing code
Requirement: R6, R7
Task says: "the check ignores letter case (Anna@Mail.com and anna@mail.com are the same email). A second registration returns 409." (src: BENCH-1 acceptance criteria)
System or source says: `db.users.some((u) => u.email === email)` compares the raw input with the stored lower-case email (src: src/auth.js:15). Input "Anna@Mail.com" never matches "anna@mail.com".
Why it matters: the same customer can hold two accounts, and the 409 does not appear.
Question for the author: Should the check also ignore leading and trailing spaces, as the saved value is trimmed (src/auth.js:16)?
Suggested wording: "The duplicate check compares the trimmed, lower-case email."

4. [Logic error] [Major] Password limit differs in task, server and form
Requirement: R9, R10
Task says: "The password has at least 8 characters and at least one digit." and "The registration form shows the same rule when the password is too short." (src: BENCH-1 acceptance criteria)
System or source says: the server rejects with `!(password.length > 8)`, so 8 characters fail (src: src/auth.js:13). The form blocks only `pw.length < 6` and shows another text (src: public/app.js:69).
Why it matters: "Demo1234" (8 characters) is refused by the server with the same rule text, and a 6 or 7 character password gets a server error instead of the form rule.
Question for the author: Is 8 characters accepted, and must the form check the digit as well?
Suggested wording: "The password has 8 or more characters and at least one digit. The form and the server show the same message."

5. [Interface] [Critical] The registration response contains the password hash
Requirement: R13, R12
Task says: "The response never contains the password or its hash." (src: BENCH-1 acceptance criteria)
System or source says: the response is built by a function returning `passwordHash: u.passwordHash` (src: src/auth.js:8) and used at src/auth.js:18.
Why it matters: a stored credential is sent to the browser.
Question for the author: Is the removal of passwordHash part of this task?
Suggested wording: "The 201 response has exactly id, email, name and createdAt."

6. [Interface] [Major] Unknown email returns 404, not 401
Requirement: R14
Task says: "A wrong password and an unknown email both return 401 with the same message "Invalid email or password"" (src: BENCH-1 acceptance criteria)
System or source says: `fail(404, 'User not found')` (src: src/auth.js:25)
Why it matters: the response differs from the criterion. An unknown email gets 404 and a wrong password gets 401.
Question for the author: Is the change from 404 to 401 part of this task?
Suggested wording: "Unknown email: 401, message "Invalid email or password"."

7. [Logic error] [Major] The registration page shows "Account created" for a 409
Requirement: R8
Task says: "an email that is already registered shows the server's message "This email is already registered" in the form; no "Account created" page." (src: BENCH-1 acceptance criteria)
System or source says: only `r.status === 400` shows an error (src: public/app.js:71); all other statuses, including 409, reach `<h1>Account created</h1>` (src: public/app.js:72).
Why it matters: a customer is told that the account exists when it was not created.
Question for the author: Should every non-201 status show the server message?
Suggested wording: "Any status other than 201 shows the server message in the form."

8. [Inconsistency] [Minor] Header shows the email, task asks for the name
Requirement: R17
Task says: "After sign-in the page header shows the customer's name and a "Sign out" link instead of "Sign in"." (src: BENCH-1 acceptance criteria)
System or source says: the header renders `esc(s.user.email)` (src: public/app.js:18).
Why it matters: the screen differs from the criterion.
Question for the author: Is the name to replace the email in the header?
Suggested wording: "The header shows the customer's name."

9. [Ambiguity] [Major] "Sign-in must be secure." has no observable result
Requirement: R3
Task says: "Sign-in must be secure." (src: BENCH-1 description)
System or source says: no source defines it. The only measurable rules are the lock and the token lifetime (src: src/config.js:5).
Why it matters: nobody can say when the statement is met.
Question for the author: Which concrete rules does "secure" mean beyond the acceptance criteria, or is it covered by them?
Suggested wording: Remove the sentence or list the measurable rules.

10. [Gap] [Major] Lock behaviour is not fully defined
Requirement: R2, R15
Task says: "After 5 failed attempts in a row the account is locked for 30 minutes: sign-in returns 423 even with the right password." (src: BENCH-1 acceptance criteria)
System or source says: the counter is reset only on success: `user.failed = 0;` (src: src/auth.js:32). Unknown emails return before any counter (src: src/auth.js:25), and a locked account returns 423 first (src: src/auth.js:26).
Why it matters: after the lock ends, the counter may still be 5, so one wrong password could lock again. A wrong password during the lock returns 423, not 401. 423 appears only for registered emails. The task does not say what an unknown email returns during a lock (see Open questions).
Question for the author: Is the counter reset when the lock ends? What does a wrong password return during the lock?
Suggested wording: "When the lock ends, the failed counter is reset to 0. During the lock every sign-in returns 423."

## Scenarios
S1 Register "Anna@Mail.com", then "anna@mail.com", password "Secret123" | covers: R5, R6, R7 | task expects: first 201 with email "anna@mail.com", second 409 | system gives: first 201 stored lower case (src: src/auth.js:16); second input is lower case and equals the stored value, so 409 (src: src/auth.js:15). Reversed order (lower case first, "Anna@Mail.com" second) gives 201 | MISMATCH → finding 3
S2 Register with password "Demo1234" (8 characters, one digit) | covers: R9 | task expects: 201 | system gives: 400 because length 8 is not > 8 (src: src/auth.js:13) | MISMATCH → finding 4
S3 Five wrong passwords for demo@shop.test, then "Demo12345" | covers: R2, R15 | task expects: 423 on the sixth call. The lock time is open (finding 1) | system gives: 401 five times and `lockedUntil` is set (src: src/auth.js:29). The sixth call passes the check (src: src/auth.js:26). It returns 200 | MISMATCH → finding 2
S4 Sign in with unknown "nobody@shop.test" | covers: R14 | task expects: 401 "Invalid email or password" | system gives: 404 "User not found" (src: src/auth.js:25) | MISMATCH → finding 6
S5 Register "Anna Test", "anna@mail.com", "Secret123" | covers: R1, R11, R12, R13 | task expects: 201 with id, email, name, createdAt. No hash | system gives: 201 with the same fields. It also has passwordHash (src: src/auth.js:8) | MISMATCH → finding 5
S6 Register page, submit already registered "demo@shop.test" | covers: R8 | task expects: message "This email is already registered" in the form | system gives: the server returns 409 (src: src/auth.js:15). The page shows "Account created" (src: public/app.js:72) | MISMATCH → finding 7
S7 Sign in demo@shop.test / Demo12345 | covers: R16, R17 | task expects: expiresIn 3600 and header with "Demo Customer" | system gives: 200 with expiresIn 3600 (src: src/auth.js:35); header shows demo@shop.test (src: public/app.js:18) | MISMATCH → finding 8
S8 Five wrong passwords, wait until the lock ends, one more wrong password. This holds only after finding 2 is fixed | covers: R2, R15 | task expects: no answer in the task | system gives: the counter is still 5 (src: src/auth.js:32). The next failure sets a new lock (src: src/auth.js:29) | MISMATCH → finding 10

## Checked and consistent
- R1: the register and sign-in endpoints exist (src: endpoint register, endpoint login).
- R10: no scenario: the form rule is covered by finding 4 and by S2 for the server side; the form checks `pw.length < 6` (src: public/app.js:69).
- R4: no scenario: wording of "valid address" is an open question; the check `/^[^\s@]+@[^\s@]+\.[^\s@]+$/` exists (src: src/auth.js:7); "valid address" is not defined further, see Open questions.
- R5: the email is saved with `email.trim().toLowerCase()` (src: src/auth.js:16).
- R11: the name check exists (src: src/auth.js:14).
- R12: the 201 and the four fields exist (src: src/auth.js:18); extra field is finding 5.
- R16: `TOKEN_TTL_SECONDS: 3600` and `expiresIn` in the response (src: src/config.js:5, src/auth.js:35).

## Open questions
- "valid address": the existing check accepts any text of the form a@b.c. Reading 1: this is enough. Reading 2: a stricter format is wanted.
- Is "failed attempts in a row" counted from the last success, or from the end of the last lock?
- What does an unknown email return during a lock? Reading 1: 401 as in R14. Reading 2: 423.
- Role check: the operator has no log or audit of locks in the task. Reading 1: not needed. Reading 2: a lock must be logged.

## Verdict
STATUS: NEEDS REWORK — Critical findings 2 and 5. Major findings 1, 3, 4, 6, 7, 9 and 10. The lock time conflicts inside the task. The code differs from the criteria in lock, password, duplicate check, 401 and response content.