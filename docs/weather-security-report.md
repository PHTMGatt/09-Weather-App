# Weather dashboard security fixes

All five fixes passed local regression tests. The final run passed 16 of 16 tests, and the client and server built successfully.

| Hole | Change and visitor impact | Test evidence |
| --- | --- | --- |
| Repeated searches spent provider quota | Both routes share a 30-request limit per address per clock minute. Production trusts one proxy hop. Each cache holds up to 256 results for five minutes and shares up to 32 distinct pending lookups. Provider calls time out after five seconds. [Limit](../server/src/routes/api/weatherLimit.ts#L6) · [Proxy](../server/src/server.ts#L12) · [Cache](../server/src/service/lookupCache.ts#L7) · [Timeout](../server/src/service/weatherService.ts#L113) | Two matching city searches made three provider calls total, down from six. A cached repeat made zero. Tests cover coordinates, suggestions, expiry, retries, proxy addresses and capacity. [Route tests](../server/test/routes.test.mjs#L76) · [Capacity tests](../server/test/routes.test.mjs#L226) |
| Visitors shared one writable history | Removed the server history service and its read and delete routes. Each browser keeps up to 50 distinct searches. Blocked storage falls back to page memory. [Storage](../client/src/main.ts#L99) · [Delete](../client/src/main.ts#L410) | The real search and delete handlers passed isolation, reload, repeat-search, blocked-storage and damaged-data checks. Both retired routes returned 404, with zero accesses to the shared file. [Client tests](../server/test/history.test.mjs#L68) · [Route test](../server/test/routes.test.mjs#L153) |
| Bad inputs reached lookup or parser errors | City names, request bodies and both coordinates are validated. Invalid requests receive a short JSON 400. [Routes](../server/src/routes/api/weatherRoutes.ts#L18) · [Parser errors](../server/src/server.ts#L19) | Missing, nested, oversized, malformed and out-of-range inputs made zero provider calls. Valid boundary coordinates still worked. [Input test](../server/test/routes.test.mjs#L161) |
| Responses lacked security headers | Added nosniff, frame protection, a referrer policy, production HSTS and a CSP allowing the dashboard's styles, fonts and weather icons. [Middleware](../server/src/securityHeaders.ts#L14) | Checked response headers on the home page, API and malformed JSON path. [Header test](../server/test/routes.test.mjs#L185) |
| Provider errors could reach visitors and logs | Provider failures now return fixed messages. The server logs a fixed sentence. An unmatched city still gets a specific message. [Error handler](../server/src/routes/api/weatherRoutes.ts#L51) | Simulated provider replies and transport errors containing a request URL reached neither responses nor captured logs. [Disclosure test](../server/test/routes.test.mjs#L207) · [City test](../server/test/routes.test.mjs#L248) |

## Commands and results

All npm runs used offline mode with npm log files disabled.

| Directory | Exact command | Results in run order |
| --- | --- | --- |
| Project root | `npm.cmd --prefix server test` | 12 failed before fixes. After edits, 13/14 passed, then 14/14 passed. Final suite passed 16/16. |
| `server` | `node --test --test-name-pattern="result cache evicts\|full address table" test/routes.test.mjs` | Both capacity checks failed on the original code. |
| `server` | `node --test --test-name-pattern="valid city search\|pending lookups are bounded" test/routes.test.mjs` | Pending capacity passed. The no-match message failed, was corrected and passed in the final suite. |
| Project root | `npm.cmd run build` | Both runs built the TypeScript client, Vite bundle and Express server successfully. |

## Verification limits

The existing [history data file](../server/db/db.json) was left in place. Tests used in-memory HTTP connections, a simulated provider and browser-storage fixtures. Live proxy configuration, provider availability and visual browser rendering were outside the offline check. Rate limits and caches apply to each running server process.
