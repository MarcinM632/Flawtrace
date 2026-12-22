# UI Tests on real sites: bot checks, sign-in by a person, several hosts (2026-12-22)

Asked for: the UI agent enters public sites, also those behind Cloudflare, signs in like a normal user and checks them
through the UI; and proof that the agent works well.

## What was wrong (measured on `agent-ui/test/fixtures/real-site`, a site on several hosts)

| Case | Before |
| --- | --- |
| Script or API on another host (CDN, `api.`) | blocked by the app; the page stayed empty and the app reported it as a failure of the page |
| `shop.example` answers from `www.shop.example` | pre-flight: "redirected outside the application", no sign-in, no map |
| Sign-in on another domain (SSO), or e-mail first and password next | not possible in the pre-flight |
| Bot check | noticed only from the agent's report, after it was paid for |
| Split scenario on one account | the replay of part 1 ran on the account while part 2 used it. BENCH-3, 2026-12-17: part 1 ended with 2 rows and codes SAVE10, FIXED20; part 2 found 3 rows and SAVE10, FIXED20, SAVE10 |
| Replay that stopped early | evidence it never got to was counted as "not reproduced" |
| Request cut off by a navigation, or a stream that stays open | each later step of a replay waited its full 3 s: 10 s instead of 1 s for 3 actions |

## Decisions

1. No stealth: no faked browser fingerprint, no challenge solver. A bot check is passed by a person, or the owner of the
   site lets the test browser in with a header.
2. By hand (local install): the app opens an ordinary Chrome window with a profile of its own for the site. The person
   passes the check and signs in (also SSO and one-time codes). Runs then use new, separate sessions in that same
   browser, started from the saved session. When the check comes back, the run waits up to 3 minutes for the person.
3. By header (also in the cloud): up to 4 headers per site (Cloudflare Access service token, a WAF skip rule). Added on
   the browser protocol, hop by hop: Playwright's `route.continue({ headers })` carries them along a redirect to another
   site (tested), the protocol does not.
4. One site = the registrable domain. Pages of the site may load what they need from anywhere; the tab itself may leave
   the site only through a redirect (sign-in), and actions on another site that is not a sign-in page are refused.
   In the cloud the allowed hosts stay a list: those the pre-flight saw, each checked to be public.
5. A bot check found in the pre-flight ends the run as BLOCKED before the agent starts, at no cost, with the next step.
6. Parts that share an account are replayed after the last part has ended. New verdict "not reached".

## Not covered

- Tokens kept only in `sessionStorage` are not carried from the window into the runs.
- A phone in a browser opened by hand is emulated by size and touch only (its user agent would void the passed check).
- Real Cloudflare was not reachable from the development container; the behaviour was checked on the fixture.
