# Weather dashboard security fixes

## Second review, 2026-12-12

A second reviewer found gaps in the first round below. Each one has a test in `server/test` that failed before its fix. The suite passes 33 of 33.

| Gap | Change |
| --- | --- |
| One visitor could spend 90 OpenWeather calls a minute | [One budget](../server/src/service/callBudget.ts) for all visitors, checked before every call: 60 a minute and 32,000 a day. Cities already looked up keep working when it runs out. |
| Typing used up a visitor's searches | Suggestions get at most half of the shared budget. One visitor can use at most 30 of the 60 calls in any 60 seconds, 15 of them for suggestions. Only real OpenWeather calls count, so opening a saved city again is free. |
| One visitor with many IPv6 addresses got many allowances | An IPv6 /64 network counts as [one visitor](../server/src/visitorAddress.ts). |
| Visitors could share one address behind Render's proxies | On Render the limit uses `CF-Connecting-IP`, as [Render's guide](https://render.com/articles/host-pocketbase-on-render) describes. The header is ignored anywhere else. |
| A full address list turned new visitors away | The oldest address is forgotten instead. |
| A missing `API_KEY` passed every check | The server does not start without it, and the smoke check makes a real city search. |
| A city of only commas spent a call | It gets a 400 before any call. |
| A removed search could return after a reload | The page says so when the browser could not save the change. |

Still open: the budget lives in memory, so a restart resets it, and a few determined visitors together can still use it up for everyone. Render's live headers have not been checked.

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
