BENCH-1 — Customer registration and sign-in
Repo/mode: shop, MODE=static (base branch develop, kod-po)
Sources: task text BENCH-1 (no subtasks, no comments), knowledge base (how-we-test.md, test-process.md), code src/auth.js, src/config.js, src/store.js, server.js, public/app.js, openapi.json, endpoints register and login. Jira and Confluence not connected.
Review: static, checklist-based + scenario-based + role-based | requirements: 17 | findings: 11 | scenarios: 7 | code files read: 6

## Requirements
R1 [functional] "A visitor can create an account with a name, an email and a password, and then sign in." (src: BENCH-1 description) | varies: flow
R2 [business rule] "an account is locked for 15 minutes after 5 failed sign-in attempts in a row" (src: BENCH-1 description) | varies: ordered domain, time
R3 [non-functional] "Sign-in must be secure." (src: BENCH-1 description) | varies: none
R4 [data] "The email must be a valid address." (src: BENCH-1 acceptance criteria) | varies: format
R5 [data] "It is saved in lower case." (src: BENCH-1 acceptance criteria) | varies: format
R6 [business rule] "An email can be registered only once; the check ignores letter case" (src: BENCH-1 acceptance criteria) | varies: rule combination
R7 [interface] "A second registration returns 409." (src: BENCH-1 acceptance criteria) | varies: interface
R8 [functional] "no "Account created" page" (src: BENCH-1 acceptance criteria, registration page criterion) | varies: flow
R9 [business rule] "The password has at least 8 characters and at least one digit." (src: BENCH-1 acceptance criteria) | varies: ordered domain, format
R10 [functional] "The registration form shows the same rule when the password is too short." (src: BENCH-1 acceptance criteria) | varies: ordered domain
R11 [business rule] "The name is required." (src: BENCH-1 acceptance criteria) | varies: none
R12 [interface] "A successful registration returns 201 with id, email, name and createdAt." (src: BENCH-1 acceptance criteria) | varies: interface
R13 [interface] "The response never contains the password or its hash." (src: BENCH-1 acceptance criteria) | varies: interface
R14 [business rule] "A wrong password and an unknown email both return 401 with the same message" (src: BENCH-1 acceptance criteria) | varies: set of values, interface
R15 [business rule] "After 5 failed attempts in a row the account is locked for 30 minutes: sign-in returns 423 even with the right password." (src: BENCH-1 acceptance criteria) | varies: ordered domain, time, life cycle
R16 [interface] "A successful sign-in returns a token valid for 1 hour (expiresIn 3600)." (src: BENCH-1 acceptance criteria) | varies: time, interface
R17 [functional] "After sign-in the page header shows the customer's name and a "Sign out" link instead of "Sign in"." (src: BENCH-1 acceptance criteria) | varies: flow

## Existing logic
- Lock settings: 5 failed attempts, 15 minutes, token 3600 seconds (src: src/config.js:5-7)
- Password rule in register: `password.length > 8` (src: src/auth.js:13)
- Duplicate check compares the raw input: `db.users.some((u) => u.email === email)` (src: src/auth.js:15)
- Stored email is trimmed and lower case (src: src/auth.js:16)
- The response of register is built by publicUser, which includes `passwordHash: u.passwordHash` (src: src/auth.js:8)
- Unknown email in login returns 404 `User not found` (src: src/auth.js:25)
- The lock is checked on `user.lockUntil` and written to `user.lockedUntil` (src: src/auth.js:26, src/auth.js:29)
- The failed counter is reset only after a successful sign-in (src: src/auth.js:32)
- The UI header shows the email (src: public/app.js:18); the form checks `pw.length < 6` (src: public/app.js:69); only status 400 shows an error (src: public/app.js:71)

## Findings
1. [Inconsistency] [Critical] Lock duration is 15 minutes in the description and 30 minutes in the criteria
Requirement: R2
Task says: "an account is locked for 15 minutes after 5 failed sign-in attempts in a row" (src: BENCH-1 description) and "the account is locked for 30 minutes" (src: BENCH-1 acceptance criteria)
System or source says: `LOCK_MINUTES: 15` (src: src/config.js:7)
Why it matters: the builder and the tester cannot know the right duration; one of the two texts will be implemented wrongly. The code agrees with the description only.
Question for the author: Is the lock 15 or 30 minutes?
Suggested wording: "After 5 failed sign-in attempts in a row the account is locked for <N> minutes." in both places.

2. [Logic error] [Critical] The existing lock is never enforced
Requirement: R15
Task says: "sign-in returns 423 even with the right password" (src: BENCH-1 acceptance criteria)
System or source says: the lock is read from `user.lockUntil` (src: src/auth.js:26) but written as `user.lockedUntil` (src: src/auth.js:29). The two names differ, so the check never fires.
Why it matters: an attacker can keep guessing passwords; the main protection of the task does not work.
Question for the author: Is fixing this existing defect part of BENCH-1?
Suggested wording: "Fixing the lock property name used by the sign-in check is part of this task."

3. [Logic error] [Major] Password minimum differs by one character
Requirement: R9
Task says: "The password has at least 8 characters and at least one digit." (src: BENCH-1 acceptance criteria)
System or source says: `!(password.length > 8)` rejects a password of exactly 8 characters (src: src/auth.js:13)
Why it matters: a valid 8-character password such as Secret12 is rejected with 400.
Question for the author: Is 8 characters accepted?
Suggested wording: "A password of 8 characters with a digit is accepted; 7 characters is rejected."

4. [Logic error] [Major] Duplicate check is case-sensitive
Requirement: R6
Task says: "the check ignores letter case (Anna@Mail.com and anna@mail.com are the same email)" (src: BENCH-1 acceptance criteria)
System or source says: `u.email === email` compares the raw input to the stored lower-case value (src: src/auth.js:15); the stored value is lower case (src: src/auth.js:16)
Why it matters: after anna@mail.com is registered, Anna@Mail.com is accepted with 201 and a second account exists.
Question for the author: Should the check normalise the input, with trim, the same way as the stored value?
Suggested wording: "The duplicate check compares the trimmed lower-case email."

5. [Logic error] [Major] Unknown email returns 404, not 401
Requirement: R14
Task says: "A wrong password and an unknown email both return 401 with the same message" (src: BENCH-1 acceptance criteria)
System or source says: `return fail(404, 'User not found')` (src: src/auth.js:25)
Why it matters: the answer shows which emails are registered, the exact thing the task wants to prevent.
Question for the author: Is the change of the unknown-email response part of this task?
Suggested wording: "An unknown email returns 401 with the message Invalid email or password."

6. [Interface] [Critical] Registration response contains the password hash
Requirement: R13
Task says: "The response never contains the password or its hash." (src: BENCH-1 acceptance criteria)
System or source says: `passwordHash: u.passwordHash` is part of the returned object (src: src/auth.js:8), used for the 201 body (src: src/auth.js:18)
Why it matters: the hash is exposed to the client; a stolen hash can be attacked offline (fixed salt, src/store.js:4).
Question for the author: Can you confirm that the hash must be removed from the body?
Suggested wording: "The 201 body has exactly id, email, name, createdAt."

7. [Inconsistency] [Major] Form checks 6 characters, the task says 8
Requirement: R10
Task says: "The registration form shows the same rule when the password is too short." (src: BENCH-1 acceptance criteria)
System or source says: `if (pw.length < 6)` with the text `Password must be at least 6 characters` (src: public/app.js:69)
Why it matters: a 7-character password passes the form and is rejected by the server with another text; the form does not show the same rule.
Question for the author: Which text must the form show, and must it also require a digit?
Suggested wording: "The form shows: Password must have at least 8 characters and a digit."

8. [Logic error] [Major] A 409 on the registration page shows the "Account created" page
Requirement: R8
Task says: "no "Account created" page" (src: BENCH-1 acceptance criteria, registration page criterion)
System or source says: only status 400 shows an error; every other status falls to `<h1>Account created</h1>` (src: public/app.js:71, src: public/app.js:72)
Why it matters: a visitor with an existing email is told the account was created and cannot sign in with a new password.
Question for the author: Should every non-201 status show the server message?
Suggested wording: "Any response other than 201 shows the server message in the form."

9. [Inconsistency] [Major] Header shows the email, not the name
Requirement: R17
Task says: "the page header shows the customer's name and a "Sign out" link" (src: BENCH-1 acceptance criteria)
System or source says: `<span id="who">${esc(s.user.email)}</span>` (src: public/app.js:18)
Why it matters: the visible result differs from the criterion.
Question for the author: Is the name the intended value?
Suggested wording: "The header shows the customer's name (for the test account: Demo Customer)."

10. [Untestable] [Major] "Sign-in must be secure" has no observable result
Requirement: R3
Task says: "Sign-in must be secure." (src: BENCH-1 description)
System or source says: no source defines the measure. The only concrete rules are in R2, R13, R14, R15 (src: BENCH-1 acceptance criteria).
Why it matters: a tester cannot decide pass or fail; scope is open (hashing, token storage, transport).
Question for the author: Which concrete rules are meant, beyond the acceptance criteria?
Suggested wording: Remove the sentence or list the rules, for example "Sign-in follows the criteria R13-R15 only."

11. [Gap] [Major] The failed counter after the lock expires is not defined
Requirement: R15
Task says: "After 5 failed attempts in a row the account is locked for 30 minutes" (src: BENCH-1 acceptance criteria)
System or source says: the counter is reset only on success (src: src/auth.js:32); after the lock ends the counter is still 5, so the first wrong attempt locks again (src: src/auth.js:28, src/auth.js:29)
Why it matters: this applies only after finding 2 is fixed. Today the lock is never active. Once the lock works, the counter is still 5 when the lock ends. One wrong attempt then locks the account again.
Question for the author: Is the counter reset when the lock ends (reading A), or does one more failure lock again (reading B)?
Suggested wording: "When the lock ends, the counter of failed attempts is set to 0."

## Scenarios
S1 Register Anna, Anna@Mail.com, password Secret12 (8 characters, one digit) | covers: R4, R5, R9, R12 | task expects: 201, email anna@mail.com | system gives: 400 `Password must have at least 8 characters and a digit` (src: src/auth.js:13) | MISMATCH → finding 3
S2 Register Secret123 for anna@mail.com, then again for Anna@Mail.com | covers: R6, R7 | task expects: second call 409 | system gives: first 201 and stored anna@mail.com (src: src/auth.js:16); second compares `Anna@Mail.com` with `anna@mail.com`, no match, 201 (src: src/auth.js:15) | MISMATCH → finding 4
S3 Register Secret123 for new user, read body | covers: R12, R13 | task expects: id, email, name, createdAt only | system gives: body with `passwordHash` (src: src/auth.js:8) | MISMATCH → finding 6
S4 Sign in demo@shop.test with a wrong password 5 times, then with Demo12345 | covers: R2, R15 | task expects: 423 on the 6th call. | system gives: 200 on the 6th call. The 5th failure sets `lockedUntil` (src: src/auth.js:29). The check reads `lockUntil` (src: src/auth.js:26). | MISMATCH → finding 2
S5 Sign in ghost@shop.test with Demo12345 | covers: R14 | task expects: 401 Invalid email or password | system gives: 404 (src: src/auth.js:25) | MISMATCH → finding 5
S6 On #/register enter demo@shop.test, password abc1234 (7 characters) | covers: R8, R10 | task expects: the form shows the password rule. | system gives: the form accepts 7 characters (src: public/app.js:69). The server returns 400 (src: src/auth.js:13). With Secret123 the server returns 409 (src: src/auth.js:15). The page then shows Account created (src: public/app.js:72). | MISMATCH → finding 7, finding 8
S7 Sign in demo@shop.test / Demo12345 | covers: R1, R16, R17 | task expects: 200, expiresIn 3600, header Demo Customer and Sign out | system gives: 200 with `expiresIn` 3600 (src: src/auth.js:35, src/config.js:5); header shows the email (src: public/app.js:18) | MISMATCH → finding 9

## Checked and consistent
- R1: covered by S7 (login flow) and S1 (register flow); the routes exist (src: server.js:34)
- R4: no scenario: the format rule is the regex in the code, checked against the criterion (src: src/auth.js:7)
- R5: the stored email is trimmed and lower case, matches the criterion; covered by S1 and S2 (src: src/auth.js:16)
- R12: the fields id, email, name and createdAt are present in the 201 body; the extra field is finding 6 (src: src/auth.js:8)
- R11: no scenario: single check, matches the criterion (src: src/auth.js:14)
- R16: the token time of 3600 seconds matches (src: src/config.js:5)
- R7: the 409 text `This email is already registered` matches the code (src: src/auth.js:15); the case issue is finding 4

## Open questions
- Does a locked response of 423 reveal that an email is registered? Reading A: accepted, since the criterion demands 423. Reading B: the same 401 is returned while locked, which conflicts with 423.
- Do failed attempts for an unknown email count anywhere? Reading A: not counted (no account). Reading B: counted by email to keep the answer equal.
- What does "secure" cover? Reading A: only the listed criteria. Reading B: also token storage and password hashing.

## Verdict
STATUS: NEEDS REWORK — Critical findings 1, 2 and 6 and Major findings 3, 4, 5, 7, 8, 9, 10, 11 must be resolved before the task is built or accepted.