# Render settings

The live service already uses these settings (checked 2026-12-13). A release does not need to change them.

| Setting | Value |
|---|---|
| Root directory | repo root (leave blank) |
| Build Command | `npm run render-build` (runs `npm install && npm run build`: client build + server `tsc`) |
| Start Command | `npm start` (runs `node dist/server.js`, no build at boot) |
| Env vars | `API_KEY` (weather provider key, set in dashboard, never in the repo; the server does not start without it). `PORT` and `RENDER` are set by Render |

Why: the build used to run on every start, so each cold start waited for it. Now it runs once per deploy.

## After a deploy

Run `bash scripts/smoke.sh https://<service>.onrender.com`. It checks the home page, that the old shared history is gone, 404 handling and one new weather search, and prints the cold-start time. Each run asks for a new place, so an answer the site still remembers cannot hide a provider that is down. It uses two weather calls.

## Way back

1. Render dashboard, this service, Events. Pick the last good deploy and choose Rollback. It takes about a minute, builds nothing and leaves the settings alone.
2. Open the site and search for a city. After going back to a deploy from before the security fixes (`55c464d`, 2026-12-07, or older), the smoke check's history line fails, because those versions still have the shared history.
3. **A rollback turns auto-deploy off.** New merges to `main` stay off the site until someone turns it on again in the service's settings. First revert or fix the bad change on `main`, or turning it on brings the problem back.

The slower way is to revert the merge on GitHub and let Render build that.

Going back to a version from before the security fixes brings its weaknesses back too. There is no data to move. Browsers remember "HTTPS only" for a year, which is harmless because the site is only served over HTTPS.
