BENCH-4: Approval of purchase requests

Application: Desk (purchase requests). API: POST /api/login, GET and POST /api/requests, GET and PUT /api/requests/{id}, POST /api/requests/{id}/approve, /reject and /withdraw. Pages: #/ (list and new request), #/request/<id>.

Description
An employee sends a purchase request, the manager of the employee's team decides about it, and finance decides about the larger ones. The manager gets a reminder e-mail when a request waits for 3 days.

Roles
- Employee and manager can send requests. Finance cannot.
- An employee sees only their own requests. A manager sees the requests of their team. Finance sees all.
- A request the user may not see answers 404, the same as one that does not exist.

Acceptance criteria
- A new request has a title (1 to 80 characters) and an amount from 0.01 to 10000.00 with at most 2 decimals. Its status is "submitted".
- The manager of the same team approves or rejects it. An employee who tries gets 403.
- Nobody decides about their own request: 403.
- Up to and including 1000.00 the approval of the manager is final (status "approved"). Above 1000.00 the status becomes "manager_approved" and finance approves or rejects.
- Finance cannot decide before the manager: 409. A request that is already approved or rejected cannot be decided again: 409.
- Rejecting needs a reason, not only spaces: 400 without one. The requester sees the reason on the page of the request.
- The requester can change a request until it is finally approved, also after a rejection. Any change of a request that a manager has already decided about sends it back to the manager: status "submitted", and the approval given before no longer counts.
- The requester can withdraw a request until it is finally approved. A withdrawn request cannot be decided: 409.
- A request that is not decided within 14 days of being sent (or sent back) to the manager is "expired". It can no longer be decided, changed or withdrawn: 409.
- A manager and finance see in the page header "Waiting for you: N", the number of requests that wait for their decision. It is right again after each decision, without reloading the page.
- The reminder e-mail goes out after 5 days of waiting. (The test environment sends no e-mail.)

Test accounts (user name / password)
- anna / Anna-pass-1 and ben / Ben-pass-2: employees, team Design
- marek / Marek-pass-3: manager, team Design
- olga / Olga-pass-4: manager, team Sales
- sara / Sara-pass-6: employee, team Sales
- filip / Filip-pass-5: finance

The test environment starts with a few requests. Two of them were sent more than 14 days ago.
