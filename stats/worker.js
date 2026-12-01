// Cloudflare Worker that receives the extension's anonymous daily usage counts (lib/usage.js) and
// shows a summary. Not part of the extension package. Deploy: see stats/README.md.
//
//   POST /v1/day   some of one browser's counts for one day: { v, ext, browser, day, age, counts }
//   GET  /admin    summary for the last ?days=7|30|90 (HTTP Basic auth, ADMIN_PASSWORD secret)
//   cron           deletes rows older than RETENTION_DAYS
//
// Stores the payload and the day it arrived, nothing else: no IP, no headers, no exact time.

import { EVENTS, AGE_BUCKETS, MAX_COUNT, BROWSERS as BROWSER_LIST } from '../lib/usage-events.js';

const EVENT_SET = new Set(EVENTS);
const BROWSERS = new Set(BROWSER_LIST);
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_BODY = 8 * 1024;
export const RETENTION_DAYS = 400;
export const MAX_DAYS_LATE = 32; // the extension keeps unsent days for 30

// A day may arrive in several messages that nothing links (lib/usage.js marks them):
//   active user-day: the message with 'day.active'. 0.10.0 and 0.10.1 sent one message per day, unmarked.
//   first use of a feature that day: any message without 'day.again'.
const has = (key) => `json_extract(days.counts, '$."${key}"') IS NOT NULL`;
export const ACTIVE = `(${has('day.active')} OR days.ext IN ('0.10.0', '0.10.1'))`;
export const INSTALL = has('app.install');
export const AGAIN = has('day.again');

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'POST, OPTIONS',
  'access-control-allow-headers': 'content-type',
  'access-control-max-age': '86400',
};

const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);

/**
 * Checks a payload. Returns { ok: true, row } with the cleaned values, or { ok: false, error }.
 * The day is the sender's local day, so allow a little slack around UTC.
 */
export function validate(body, now = Date.now()) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false, error: 'not an object' };
  const { v, ext, browser, day, age, counts } = body;
  if (v !== 1) return { ok: false, error: 'v' };
  if (typeof ext !== 'string' || !/^\d{1,3}\.\d{1,3}\.\d{1,3}(\.\d{1,5})?$/.test(ext)) return { ok: false, error: 'ext' };
  if (!BROWSERS.has(browser)) return { ok: false, error: 'browser' };
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(Date.parse(day))) return { ok: false, error: 'day' };
  if (day < isoDay(now - MAX_DAYS_LATE * DAY_MS) || day > isoDay(now + DAY_MS)) return { ok: false, error: 'day out of range' };
  if (!AGE_BUCKETS.includes(age)) return { ok: false, error: 'age' };
  if (!counts || typeof counts !== 'object' || Array.isArray(counts)) return { ok: false, error: 'counts' };
  const entries = Object.entries(counts);
  if (!entries.length || entries.length > EVENTS.length) return { ok: false, error: 'counts size' };
  const clean = {};
  for (const [key, n] of entries) {
    if (!EVENT_SET.has(key)) return { ok: false, error: `unknown key ${key.slice(0, 40)}` };
    if (!Number.isInteger(n) || n < 1 || n > MAX_COUNT) return { ok: false, error: `bad count for ${key}` };
    clean[key] = n;
  }
  return { ok: true, row: { day, browser, ext, age, counts: JSON.stringify(clean), received: isoDay(now) } };
}

async function receive(request, env) {
  const text = await request.text();
  if (text.length > MAX_BODY) return new Response('too large', { status: 413, headers: CORS });
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    return new Response('bad json', { status: 400, headers: CORS });
  }
  const res = validate(body);
  if (!res.ok) return new Response(res.error, { status: 400, headers: CORS });
  const r = res.row;
  await env.DB.prepare('INSERT INTO days (day, browser, ext, age, counts, received) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(r.day, r.browser, r.ext, r.age, r.counts, r.received)
    .run();
  return new Response(null, { status: 204, headers: CORS });
}

// --- admin ---------------------------------------------------------------------------------------

function timingSafeEqual(a, b) {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i % x.length] ?? 0) ^ (y[i % y.length] ?? 0);
  return diff === 0;
}

function authorized(request, env) {
  if (!env.ADMIN_PASSWORD) return false;
  const header = request.headers.get('authorization') || '';
  if (!header.startsWith('Basic ')) return false;
  let decoded = '';
  try {
    decoded = atob(header.slice(6));
  } catch {
    return false;
  }
  const password = decoded.slice(decoded.indexOf(':') + 1);
  return timingSafeEqual(password, env.ADMIN_PASSWORD);
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const pct = (n, total) => (total ? `${((100 * n) / total).toFixed(1)}%` : '–');

/** Rows of { [by], browser, n } → [{ [by], n, byBrowser: { chrome: n, … } }], in first-seen order. */
function pivot(rows, by, extra = []) {
  const out = new Map();
  for (const r of rows) {
    const k = r[by];
    if (!out.has(k)) out.set(k, { [by]: k, n: 0, byBrowser: {}, ...Object.fromEntries(extra.map((e) => [e, 0])) });
    const o = out.get(k);
    o.n += r.n;
    o.byBrowser[r.browser] = (o.byBrowser[r.browser] ?? 0) + r.n;
    for (const e of extra) o[e] += r[e] ?? 0;
  }
  return [...out.values()];
}

export async function summary(env, days) {
  const since = isoDay(Date.now() - days * DAY_MS);
  const all = (sql) => env.DB.prepare(sql).bind(since).all().then((r) => r.results ?? []);
  const [browsers, perDay, features, versions, ages, installs] = await Promise.all([
    all(`SELECT browser, COUNT(*) AS n FROM days WHERE day >= ? AND ${ACTIVE} GROUP BY browser ORDER BY n DESC`),
    all(`SELECT day, browser, COUNT(*) AS n FROM days WHERE day >= ? AND ${ACTIVE} GROUP BY day, browser ORDER BY day DESC`),
    all(`SELECT j.key AS key, days.browser AS browser, SUM(CASE WHEN ${AGAIN} THEN 0 ELSE 1 END) AS n, SUM(j.value) AS events
         FROM days, json_each(days.counts) AS j
         WHERE days.day >= ? AND j.key NOT IN ('app.install', 'day.active', 'day.again') GROUP BY j.key, days.browser`),
    all(`SELECT ext, COUNT(*) AS n FROM days WHERE day >= ? AND ${ACTIVE} GROUP BY ext ORDER BY n DESC`),
    all(`SELECT age, COUNT(*) AS n FROM days WHERE day >= ? AND ${ACTIVE} GROUP BY age ORDER BY n DESC`),
    all(`SELECT day, browser, COUNT(*) AS n FROM days WHERE day >= ? AND ${INSTALL} GROUP BY day, browser ORDER BY day DESC`),
  ]);
  return {
    since,
    days,
    browsers,
    perDay: pivot(perDay, 'day'),
    features: pivot(features, 'key', ['events']).sort((a, b) => b.n - a.n),
    versions,
    ages,
    installs: pivot(installs, 'day'),
  };
}

export function renderSummary(s) {
  const total = s.browsers.reduce((sum, b) => sum + b.n, 0);
  const activeBy = Object.fromEntries(s.browsers.map((b) => [b.browser, b.n]));
  const cols = s.browsers.map((b) => b.browser); // only browsers seen in this period, most used first
  const maxUsers = Math.max(1, ...s.features.map((f) => f.n));
  const installed = (s.installs ?? []).reduce((sum, d) => sum + d.n, 0);
  const installCols = [...new Set((s.installs ?? []).flatMap((d) => Object.keys(d.byBrowser)))];
  const unused = EVENTS.filter((e) => e !== 'app.install' && !e.startsWith('day.') && !s.features.some((f) => f.key === e));
  const rows = (items, cells) => items.map((i) => `<tr>${cells(i).map((c) => `<td>${c}</td>`).join('')}</tr>`).join('');
  const range = [7, 30, 90].map((d) => (d === s.days ? `<b>${d} days</b>` : `<a href="?days=${d}">${d} days</a>`)).join(' · ');
  const head = (names) => names.map((n) => `<th>${esc(n)}</th>`).join('');
  // Per browser: the share of that browser's active user-days, so small browsers compare fairly.
  const share = (f, b) => (f.byBrowser[b] ? `${f.byBrowser[b]} <span class="muted">(${pct(f.byBrowser[b], activeBy[b])})</span>` : '');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Uploader for ClickUp: usage</title>
<style>
  body { font: 14px/1.45 system-ui, sans-serif; max-width: 980px; margin: 24px auto; padding: 0 16px; color: #1f1f29; }
  h1 { font-size: 20px; } h2 { font-size: 16px; margin-top: 28px; }
  table { border-collapse: collapse; width: 100%; } td, th { padding: 4px 8px; border-bottom: 1px solid #e3e3ea; text-align: left; }
  td:not(:first-child), th:not(:first-child) { text-align: right; font-variant-numeric: tabular-nums; }
  .bar { display: inline-block; height: 8px; background: #7b68ee; border-radius: 4px; vertical-align: middle; }
  .muted { color: #6b6b7b; } .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 24px; }
</style></head><body>
<h1>Usage counts</h1>
<p>${range} · since ${esc(s.since)} · <b>${total}</b> active user-days · <b>${installed}</b> installs</p>
<p class="muted">A user-day is one browser that used the extension on one day. "User-days" for a feature = user-days with it used at least once; per browser, in brackets, as a share of that browser's active user-days.</p>
<h2>Browsers</h2>
<table><tr><th>Browser</th><th>User-days</th><th>Share</th></tr>
${rows(s.browsers, (b) => [esc(b.browser), b.n, pct(b.n, total)])}</table>
<h2>Features</h2>
<table><tr><th>Feature</th><th></th><th>User-days</th><th>% of active</th><th>Events</th>${head(cols)}</tr>
${rows(s.features, (f) => [esc(f.key), `<span class="bar" style="width:${Math.round((120 * f.n) / maxUsers)}px"></span>`, f.n, pct(f.n, total), f.events, ...cols.map((b) => share(f, b))])}
</table>
${unused.length ? `<p class="muted">Not used in this period: ${unused.map(esc).join(', ')}</p>` : ''}
<div class="grid">
<div><h2>Installs per day</h2><table><tr><th>Day</th><th>Installs</th>${head(installCols)}</tr>
${rows(s.installs ?? [], (d) => [esc(d.day), d.n, ...installCols.map((b) => d.byBrowser[b] ?? '')])}</table>
<h2>Per day</h2><table><tr><th>Day</th><th>Active</th>${head(cols)}</tr>
${rows(s.perDay, (d) => [esc(d.day), d.n, ...cols.map((b) => d.byBrowser[b] ?? '')])}</table></div>
<div><h2>Versions</h2><table><tr><th>Version</th><th>User-days</th></tr>${rows(s.versions, (v) => [esc(v.ext), v.n])}</table>
<h2>Days since install</h2><table><tr><th>Age</th><th>User-days</th></tr>${rows(s.ages, (a) => [esc(a.age), a.n])}</table></div>
</div>
</body></html>`;
}

async function admin(request, env, url) {
  if (!authorized(request, env)) {
    return new Response('Sign in', { status: 401, headers: { 'www-authenticate': 'Basic realm="stats", charset="UTF-8"' } });
  }
  const days = [7, 30, 90].includes(Number(url.searchParams.get('days'))) ? Number(url.searchParams.get('days')) : 30;
  const html = renderSummary(await summary(env, days));
  return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    if (url.pathname === '/v1/day' && request.method === 'POST') return receive(request, env);
    if (url.pathname === '/admin' && request.method === 'GET') return admin(request, env, url);
    return new Response('Not found', { status: 404 });
  },

  async scheduled(_event, env) {
    await env.DB.prepare('DELETE FROM days WHERE day < ?').bind(isoDay(Date.now() - RETENTION_DAYS * DAY_MS)).run();
  },
};
