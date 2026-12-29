# Weather dashboard security fixes

## Fourth review, 2026-12-29

| Looked at | Result |
| --- | --- |
| Keys | None in the code, the built page or the git history (searched for 32-digit keys). A test now checks the built page on every run. |
| Outside requests | Down from four sites to one. The weather pictures and the trash can are the app's own files, so `openweathermap.org` and `use.fontawesome.com` are gone from the page and from the [content policy](../server/src/securityHeaders.ts). Only the Google fonts are left. |
| Packages | Unused ones removed: Bootstrap, Font Awesome, dayjs, uuid, and the three folders that listed themselves as packages. axios and semver, used only while developing, moved to versions without known holes. `npm audit`: 0 in all three folders. |
| Headers | The server no longer says that it runs Express. |
| Smoke check | It now accepts today and four or five more days, because the free forecast has only four just after midnight. |

Opening the page again now costs up to two weather calls for the last city, inside the same limits as a search. A first visit costs none.

## Third review, 2026-12-13

Two reviewers found that the limits below got in the way of ordinary visitors, and that some checks could pass when they should not. Each fix has a test in `server/test`, and the full suite passes 55 of 55.

| Gap | Change |
| --- | --- |
| City suggestions stopped at the third city typed within a minute | The page waits for a half-second pause in typing, up from a quarter. If someone types on after that, the wait doubles for that city, up to four seconds. A city now takes one request at an ordinary pace and at most four at a very slow one. When suggestions really are paused, the page says so, and searching still works. |
| One visitor's searches switched off suggestions for everyone, for the minute or the day | [Suggestions](../server/src/service/callBudget.ts) still get at most half of the shared calls, but only suggestions count toward that half. One visitor can use at most half of the minute and, new, half of the day. The totals are unchanged: 60 a minute and 32,000 a day. |
| A broken provider answer was shown as weather and kept for five minutes | [A forecast](../server/src/service/weatherService.ts) needs current conditions and five days, each with real numbers. A list of places needs a name and coordinates for each. Anything else is an error and is not kept. |
| The tests passed without a home page | CI builds the page before the tests, and a test loads the page, its script and its stylesheet. |
| The smoke check could pass while the provider was down | [Each run](../scripts/smoke.sh) asks for a new place, checks for six days of temperatures and fails on a cut transfer. |

Still open: the counts live in memory. A restart, or a free Render service waking from sleep, starts them again, so a month inside the free plan is not guaranteed. Two determined visitors together can still use up a minute or a day for everyone. Render's live headers and its visitor addresses have not been checked.

## Second review, 2026-12-12

A second reviewer found gaps in the first round below. Each one has a test in `server/test` that failed before its fix. The third review above changed some of these numbers.

| Gap | Change |
| --- | --- |
| One visitor could spend 90 OpenWeather calls a minute | [One budget](../server/src/service/callBudget.ts) for all visitors, checked before every call: 60 a minute and 32,000 a day. Cities already looked up keep working when it runs out. |
| Typing used up a visitor's searches | Suggestions get at most half of the shared budget. One visitor can use at most 30 of the 60 calls in any 60 seconds, 15 of them for suggestions. Only real OpenWeather calls count, so opening a saved city again within five minutes is free. |
| One visitor with many IPv6 addresses got many allowances | An IPv6 /64 network counts as [one visitor](../server/src/visitorAddress.ts). |
| Visitors could share one address behind Render's proxies | On Render the limit uses `CF-Connecting-IP`, as [Render's guide](https://render.com/articles/host-pocketbase-on-render) describes. The header is ignored anywhere else. |
| A full address list turned new visitors away | The oldest address is forgotten instead. |
| A missing `API_KEY` passed every check | The server does not start without it, and the smoke check makes a real city search. |
| A city of only commas spent a call | It gets a 400 before any call. |
| A removed search could return after a reload | The page says so when the browser could not save the change. |

## First round

This is how it stood before the changes above, including its limits and test counts.

All five fixes passed local regression tests. The final run passed 16 of 16 tests, and the client and server built successfully.

| Hole | Change and visitor impact | Test evidence |
| --- | --- | --- |
| Repeated searches spent provider quota | Both routes share a 30-request limit per address per clock minute. Production trusts one proxy hop. Each cache holds up to 256 results for five minutes and shares up to 32 distinct pending lookups. Provider calls time out after five seconds. [Limit](../server/src/routes/api/weatherLimit.ts#L6) · [Proxy](../server/src/server.ts#L12) · [Cache](../server/src/service/lookupCache.ts#L7) · [Timeout](../server/src/service/weatherService.ts#L113) | Two matching city searches made three provider calls total, down from six. A cached repeat made zero. Tests cover coordinates, suggestions, expiry, retries, proxy addresses and capacity. [Route tests](../server/test/routes.test.mjs#L76) · [Capacity tests](../server/test/routes.test.mjs#L226) |
| Visitors shared one writable history | Removed the server history service and its read and delete routes. Each browser keeps up to 50 distinct searches. Blocked storage falls back to page memory. [Storage](../client/src/main.ts#L99) · [Delete](../client/src/main.ts#L410) | The real search and delete handlers passed isolation, reload, repeat-search, blocked-storage and damaged-data checks. Both retired routes returned 404, with zero accesses to the shared file. [Client tests](../server/test/history.test.mjs#L68) · [Route test](../server/test/routes.test.mjs#L153) |
| Bad inputs reached lookup or parser errors | City names, request bodies and both coordinates are validated. Invalid requests receive a short JSON 400. [Routes](../server/src/routes/api/weatherRoutes.ts#L18) · [Parser errors](../server/src/server.ts#L19) | Missing, nested, oversized, malformed and out-of-range inputs made zero provider calls. Valid boundary coordinates still worked. [Input test](../server/test/routes.test.mjs#L161) |
| Responses lacked security headers | Added nosniff, frame protection, a referrer policy, production HSTS and a CSP allowing the dashboard's styles, fonts and weather icons. [Middleware](../server/src/securityHeaders.ts#L14) | Checked response headers on the home page, API and malformed JSON path. [Header test](../server/test/routes.test.mjs#L185) |
| Provider errors could reach visitors and logs | Provider failures now return fixed messages. The server logs a fixed sentence. An unmatched city still gets a specific message. [Error handler](../server/src/routes/api/weatherRoutes.ts#L51) | Simulated provider replies and transport errors containing a request URL reached neither responses nor captured logs. [Disclosure test](../server/test/routes.test.mjs#L207) · [City test](../server/test/routes.test.mjs#L248) |

### Commands and results

All npm runs used offline mode with npm log files disabled.

| Directory | Exact command | Results in run order |
| --- | --- | --- |
| Project root | `npm.cmd --prefix server test` | 12 failed before fixes. After edits, 13/14 passed, then 14/14 passed. Final suite passed 16/16. |
| `server` | `node --test --test-name-pattern="result cache evicts\|full address table" test/routes.test.mjs` | Both capacity checks failed on the original code. |
| `server` | `node --test --test-name-pattern="valid city search\|pending lookups are bounded" test/routes.test.mjs` | Pending capacity passed. The no-match message failed, was corrected and passed in the final suite. |
| Project root | `npm.cmd run build` | Both runs built the TypeScript client, Vite bundle and Express server successfully. |

### Verification limits

The existing [history data file](../server/db/db.json) was left in place. Tests used in-memory HTTP connections, a simulated provider and browser-storage fixtures. Live proxy configuration, provider availability and visual browser rendering were outside the offline check. Rate limits and caches apply to each running server process.
