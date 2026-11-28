# Usage stats Worker

A Cloudflare Worker that receives the extension's anonymous daily feature counts (`lib/usage.js`)
and shows a summary page. It is not part of the extension package and adds nothing to the repo's
dependencies: run Wrangler with `npx`.

**Live:** https://stats.macawslabs.com (the extension's address since 0.10.1; 0.10.0 sends to https://clickup-uploader-stats.macawshub.workers.dev, so keep `workers_dev = true`. Cloudflare account subdomain `macawshub`, D1 database
`clickup-uploader-stats`, region WEUR).

## What it receives

Once per day of use, each browser sends one JSON:

```json
{ "v": 1, "ext": "0.10.0", "browser": "chrome", "day": "2026-11-28", "age": "8-30",
  "counts": { "panel.open": 3, "rec.start": 2, "rec.cam": 1, "task.existing": 1 } }
```

- **Allowed keys:** the keys in `counts` must come from `lib/usage-events.js`. The Worker imports that file and
  rejects anything else.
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

- **A user-day** is one browser that used the extension on one day.
- **"User-days" for a feature** is the number of those where the feature was used at least once. Divided by the
  active user-days, it tells you what share of active users touch that feature.
- **"Events"** is the total number of uses.

Ad-hoc SQL works too:

```sh
npx wrangler d1 execute clickup-uploader-stats --remote --command \
  "SELECT j.key, COUNT(*) users FROM days, json_each(days.counts) j WHERE day >= date('now','-30 day') GROUP BY j.key ORDER BY users DESC"
```

## Testing with an unpacked build

Development installs never send. To try it from an unpacked build, open the extension's Settings page, then
DevTools → Console, and run:

```js
chrome.storage.local.set({ telemetry: { enabled: true, dev: true } })
```

Counts are sent on the first panel open of a **later** day. To force it:
1. Edit `usage.day` in DevTools → Application → Extension storage to an earlier date.
2. Reopen the panel and watch the `POST /v1/day` request in the panel's DevTools.

Locally, `npx wrangler dev` serves the Worker against a local D1. Run the schema with `--local` instead of
`--remote`.

## Notes

- **No IP logging.** `[observability]` is off in `wrangler.toml`. Don't enable Logpush or Workers Logs for this
  Worker; the privacy policy promises no IPs are kept.
- **No rate limit.** Anyone could post fake counts. If that happens, add a Cloudflare rate-limiting rule for
  `/v1/day`.
- **Moving to your own domain later.** Add a custom domain to the Worker, then change both places in the extension
  and ship a release. Keep the `workers.dev` URL running until most users have updated.
