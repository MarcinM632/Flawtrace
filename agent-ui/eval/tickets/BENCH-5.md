BENCH-5: Requests by status, with a total

Repository: desk, branch feature/BENCH-5-status-filter (against develop). API: GET /api/requests?status=. Page: #/.

Description
On the list of requests the user can choose one status and sees how many requests there are and what they cost together. Who sees which requests does not change with this ticket.

Acceptance criteria
- GET /api/requests takes an optional parameter "status": submitted, manager_approved, approved, rejected, withdrawn or expired, in lower case. The answer has only requests with exactly this status; "approved" does not include "manager_approved".
- Without the parameter, or with an empty one, the answer has every request the user may see.
- Any other value, also one in capital letters, answers 400 with the list of allowed values. The parameter given more than once answers 400 "Give one status".
- The answer has "items" (newest first, as before), "count" (the number of items) and "totalAmount" (the sum of their amounts, a number with at most 2 decimals; 0 when there are none).
- Count and total cover only what the user may see: for an employee their own requests, for a manager the team, for finance all.
- The page has a list "Status" with "All" and the six statuses under the names used in the table. Choosing one shows only these requests.
- Above the table the page shows "<count> requests, <total> EUR in total" ("1 request, ..." for one), the total with 2 decimals.
- With no request to show, the page shows "No requests" and no total.
- The chosen status is in the address (#/?status=approved): reloading the page or opening the link keeps it. Sending a new request keeps it too, so with "Approved" chosen the new request does not appear in the list.

Test accounts (user name / password)
- anna / Anna-pass-1: employee, team Design
- marek / Marek-pass-3: manager, team Design
- filip / Filip-pass-5: finance
