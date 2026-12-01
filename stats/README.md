# Usage stats Worker

A Cloudflare Worker that receives the extension's anonymous install and feature counts (`lib/usage.js`)
and shows a summary page. It is not part of the extension package and adds nothing to the repo's
dependencies: run Wrangler with `npx`.

**Live:** https://stats.macawslabs.com (the extension's address since 0.10.1; 0.10.0 sends to https://clickup-uploader-stats.macawshub.workers.dev, so keep `workers_dev = true`. Cloudflare account subdomain `macawshub`, D1 database
`clickup-uploader-stats`, region WEUR).

## What it receives

Each browser sends one JSON at install, then its counts in small JSONs during use (0.10.2+; 0.10.0 and 0.10.1 sent one per
day of use, on a later day):

```json
{ "v": 1, "ext": "0.10.0", "browser": "chrome", "day": "2026-11-28", "age": "8-30",
  "counts": { "day.active": 1, "panel.open": 3, "rec.start": 2, "rec.cam": 1, "task.existing": 1 } }
```

- **Allowed keys:** the keys in `counts` must come from `lib/usage-events.js`. The Worker imports that file and
  rejects anything else.
- **Markers:** a day can take several messages and nothing links them. `day.active` is in the day's first message with
  feature use, `day.again` in messages that repeat features already reported that day. An install is `app.install` alone.
- **What isn't sent:** no ID, IP, URL, ClickUp data or typed text.
- **What's stored:** the payload plus the UTC day it arrived, as one row in D1.
- **How long:** rows are deleted after 400 days.

## First deploy

```sh
cd stats
npx wrangler login
npx wrangler d1 create clickup-uploader-stats        # copy the database_id into wrangler.toml
npx wrangler d1 execute clickup-uploader-stats --remote --file schema.sql
npx wrangler secret put ADMIN_PASSWORD               # the password for /admin
npx wrangler deploy                                  # prints https://clickup-uploader-stats.<subdomain>.workers.dev
```

Then put that host into the extension, in two places. A unit test keeps them in step, and
`npm run package` refuses to build while either still says `replace-me`.
- `lib/usage.js` → `STATS_URL`, as `https://clickup-uploader-stats.<subdomain>.workers.dev/v1/day`.
- `manifest.json` → the CSP's `connect-src`: the same origin, without the path.

## Reading the numbers

Open https://stats.macawslabs.com/admin and sign in. Any user name works; the password
is `ADMIN_PASSWORD`. Add `?days=7`, `?days=30` or `?days=90` to change the period.

- **Installs** are `app.install` messages (0.10.2+). Reinstalls count again.
- **A user-day** is one browser that used the extension on one day (messages with `day.active`, or from 0.10.0/0.10.1).
- **"User-days" for a feature** is the number of those where the feature was used at least once. Divided by the
  active user-days, it tells you what share of active users touch that feature.
- **"Events"** is the total number of uses.

Ad-hoc SQL works too:

```sh
npx wrangler d1 execute clickup-uploader-stats --remote --command \
  "SELECT j.key, COUNT(*) users FROM days, json_each(days.counts) j WHERE day >= date('now','-30 day') AND json_extract(days.counts, '$.\"day.again\"') IS NULL GROUP BY j.key ORDER BY users DESC"
```

## Testing with an unpacked build

Development installs never send. To try it from an unpacked build, open the extension's Settings page, then
DevTools → Console, and run:

```js
chrome.storage.local.set({ telemetry: { enabled: true, dev: true } })
```

Counts are sent 15 quiet seconds after use (at most every two minutes) and when the panel closes: watch the `POST /v1/day` requests in the service
worker's DevTools, or the panel's. Remember these land in the real database.

Locally, `npx wrangler dev` serves the Worker against a local D1. Run the schema with `--local` instead of
`--remote`.

## Notes

- **No IP logging.** `[observability]` is off in `wrangler.toml`. Don't enable Logpush or Workers Logs for this
  Worker; the privacy policy promises no IPs are kept.
- **Deploy before release.** The Worker answers 400 to keys it doesn't know and the extension drops those messages.
- **No rate limit.** Anyone could post fake counts. If that happens, add a Cloudflare rate-limiting rule for
  `/v1/day`.
- **Moving to your own domain later.** Add a custom domain to the Worker, then change both places in the extension
  and ship a release. Keep the `workers.dev` URL running until most users have updated.
