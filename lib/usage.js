// Anonymous feature counts: which features get used, and nothing about who uses them.
//
// Each page counts events in chrome.storage.local (`usage`). What was counted goes to our stats
// Worker (STATS_URL) as small JSON messages: right after an install ('app.install' on its own),
// then during use (at most every MIN_GAP_MS), when the panel opens or closes and at browser startup:
//   { v: 1, ext: '0.10.2', browser: 'chrome' | 'edge' | … | 'firefox', day: '2026-11-28', age: '8-30', counts: { 'rec.start': 2, … } }
// No ID, no URLs, no ClickUp data, no typed text: only the keys in EVENTS, each a count.
//
// A day can take several messages and nothing links them, so each feature's first use of a day
// has to be told apart from its repeats here, or the same person would be counted twice:
//   'day.active' in the first message with feature use that day → active user-days
//   'day.again'  in a message of features already reported that day → events, not user-days
// "Users who used X on a day" = the messages with X and without 'day.again'.
//
// On by default; off with Settings → "Share anonymous usage counts" (`telemetry.enabled: false`),
// which also stops counting and deletes what was counted. Firefox also needs the optional
// `technicalAndInteraction` data permission (its install prompt / about:addons). Development
// installs (unpacked, about:debugging) and the demo pages never send. Sending fails soft.
//
// Pure helpers first (unit-tested in tests/unit/usage.test.mjs); chrome.* is only touched when
// a function runs, never at import time.

import { isSidebar, browserFamily } from './platform.js';
import { EVENTS, MAX_COUNT } from './usage-events.js';

/** The stats Worker (stats/worker.js). Its origin is the one non-ClickUp host in the manifest CSP. */
export const STATS_URL = 'https://stats.macawslabs.com/v1/day';

export { EVENTS, AGE_BUCKETS, MAX_COUNT, BROWSERS } from './usage-events.js';
export { browserFamily } from './platform.js'; // the payload's `browser` field

const EVENT_SET = new Set(EVENTS);

/** Days kept for sending; older ones are dropped unsent. The Worker accepts two more. */
export const MAX_QUEUE_DAYS = 30;

/** Today's counts go out at most this often (an install, and earlier days, don't wait). */
export const MIN_GAP_MS = 2 * 60_000;

const DAY_MS = 24 * 60 * 60 * 1000;

/** The local calendar day of `ms`, as YYYY-MM-DD. */
export function dayOf(ms) {
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Days since install, bucketed. Unknown install time counts as a new install. */
export function ageBucket(installedAt, now) {
  const days = Number.isFinite(installedAt) ? Math.floor((now - installedAt) / DAY_MS) : 0;
  if (days < 1) return '0';
  if (days <= 7) return '1-7';
  if (days <= 30) return '8-30';
  if (days <= 90) return '31-90';
  return '90+';
}

/** A recording's length (pauses left out), bucketed into one of the rec.dur.* keys. */
export function durationKey(ms) {
  const min = ms / 60_000;
  if (min < 1) return 'rec.dur.0-1m';
  if (min < 5) return 'rec.dur.1-5m';
  if (min < 15) return 'rec.dur.5-15m';
  return 'rec.dur.15m+';
}

/** Only known keys with positive integer counts, capped. */
export function cleanCounts(counts = {}) {
  const out = {};
  for (const [key, n] of Object.entries(counts)) {
    if (!EVENT_SET.has(key) || !Number.isFinite(n) || n < 1) continue;
    out[key] = Math.min(Math.floor(n), MAX_COUNT);
  }
  return out;
}

const hasCounts = (counts) => !!counts && Object.keys(counts).length > 0;

/**
 * Moves the counts into the queue as messages to send, split so that a feature's first use of the
 * day is never reported twice. Pure. Queue entries are { day, counts, part? }:
 *   no part  the day's first message with feature use (gets 'day.active')
 *   'more'   features not reported yet that day (or just the install)
 *   'again'  features already reported that day (gets 'day.again')
 * Unsent messages of the same kind are merged, so a blocked network can't pile them up.
 */
export function seal(usage) {
  const { day } = usage;
  const seen = new Set(usage.seen ?? []);
  const queue = (usage.queue ?? []).map((q) => ({ ...q, counts: { ...q.counts } }));
  const add = (part, counts) => {
    if (!hasCounts(counts)) return;
    const same = queue.find((q) => q.day === day && q.part === part);
    if (!same) queue.push({ day, counts, ...(part ? { part } : {}) });
    else for (const [k, n] of Object.entries(counts)) same.counts[k] = Math.min((same.counts[k] ?? 0) + n, MAX_COUNT);
  };
  const install = {};
  const fresh = {};
  const again = {};
  for (const [key, n] of Object.entries(usage.counts ?? {})) {
    (key === 'app.install' ? install : seen.has(key) ? again : fresh)[key] = n;
  }
  add('more', install);
  add(seen.size ? 'more' : undefined, fresh);
  add('again', again);
  for (const key of Object.keys(fresh)) seen.add(key);
  return { ...usage, day, counts: {}, seen: [...seen], queue };
}

/**
 * Moves a finished day into the queue and drops queued days that are too old. Pure: returns a
 * new usage object for `today` ({ day, counts, queue, seen?, sentAt?, last? }), without the lock.
 */
export function rollover(usage, today) {
  const { sendingAt: _lock, ...rest } = usage ?? {};
  let next = { ...rest, day: usage?.day ?? today, counts: { ...usage?.counts }, queue: [...(usage?.queue ?? [])] };
  if (next.day !== today) {
    next = seal(next);
    next.day = today;
    delete next.seen;
  }
  const oldest = dayOf(Date.parse(`${today}T12:00:00`) - MAX_QUEUE_DAYS * DAY_MS);
  next.queue = next.queue.filter((q) => q.day >= oldest && q.day <= today && hasCounts(q.counts));
  return next;
}

/** Adds counts ({ key: n }) for `today`. Unknown keys are ignored. Pure. */
export function addCounts(usage, add, today) {
  const next = rollover(usage, today);
  for (const [key, n] of Object.entries(add)) {
    if (!EVENT_SET.has(key)) continue;
    next.counts[key] = Math.min((next.counts[key] ?? 0) + n, MAX_COUNT);
  }
  return next;
}

/** The JSON sent for one queue entry. */
export function buildPayload({ day, counts, part }, { ext, browser, age }) {
  const clean = cleanCounts(counts);
  delete clean['day.active'];
  delete clean['day.again'];
  if (hasCounts(clean)) {
    if (part === 'again') clean['day.again'] = 1;
    else if (!part) clean['day.active'] = 1;
  }
  return { v: 1, ext, browser, day, age, counts: clean };
}

// ---------------------------------------------------------------------------------------------
// Runtime (extension pages: side panel / sidebar, editor, viewer, options)
// ---------------------------------------------------------------------------------------------

const USAGE_KEY = 'usage';
const TELEMETRY_KEY = 'telemetry';
const INSTALLED_KEY = 'installedAt';
const SEND_LOCK_MS = 60_000;
const FETCH_TIMEOUT_MS = 10_000;
const SEND_BUDGET_MS = 30_000; // stop starting requests well before the lock runs out

const storage = () => globalThis.chrome?.storage?.local;

/** Read-modify-write of `usage`, one at a time across the panel, the other pages and the background. */
function locked(fn) {
  const locks = globalThis.navigator?.locks;
  return locks?.request ? locks.request('usage', fn) : fn();
}

/** Settings → "Share anonymous usage counts". On unless turned off. */
export async function getTelemetry() {
  const { [TELEMETRY_KEY]: t } = (await storage()?.get(TELEMETRY_KEY)) ?? {};
  return { enabled: t?.enabled !== false, dev: !!t?.dev };
}

/** Turning it off also forgets everything counted so far. */
export async function setTelemetryEnabled(enabled) {
  const { dev } = await getTelemetry();
  if (!enabled) pending = {};
  await locked(async () => {
    await storage().set({ [TELEMETRY_KEY]: { enabled: !!enabled, dev } });
    if (!enabled) await storage().remove(USAGE_KEY);
  });
}

/** Firefox: did the user leave "technical and interaction data" on? Firefox < 140 has no such choice: no. */
async function firefoxAllows() {
  if (!isSidebar()) return true;
  try {
    const perms = await chrome.permissions.getAll();
    return Array.isArray(perms.data_collection) && perms.data_collection.includes('technicalAndInteraction');
  } catch {
    return false;
  }
}

/** Counting is on: the setting, and on Firefox the data permission. */
async function countingAllowed() {
  if (!storage()) return false;
  return (await getTelemetry()).enabled && (await firefoxAllows());
}

/** Sending is on: counting is, and this isn't a development install or a demo page. */
async function sendingAllowed() {
  if (!(await countingAllowed())) return false;
  if (new URLSearchParams(globalThis.location?.search ?? '').has('demo')) return false;
  if ((await getTelemetry()).dev) return true; // explicit opt-in for testing an unpacked build
  try {
    const self = await chrome.management?.getSelf?.();
    return self?.installType !== 'development';
  } catch {
    return true;
  }
}

/** Install time, set by background.js on install; existing installs get "now" the first time. */
export async function getInstalledAt() {
  const s = storage();
  if (!s) return Date.now();
  const { [INSTALLED_KEY]: at } = await s.get(INSTALLED_KEY);
  if (Number.isFinite(at)) return at;
  const now = Date.now();
  await s.set({ [INSTALLED_KEY]: now });
  return now;
}

let pending = {};
let saveTimer = 0;
let saving = Promise.resolve();

async function save() {
  clearTimeout(saveTimer);
  saveTimer = 0;
  const add = pending;
  pending = {};
  if (!Object.keys(add).length) return;
  await locked(async () => {
    if (!(await countingAllowed())) return;
    const { [USAGE_KEY]: usage } = await storage().get(USAGE_KEY);
    const next = addCounts(usage, add, dayOf(Date.now()));
    // Keep the lock of a send in progress: only that send may clear it.
    await storage().set({ [USAGE_KEY]: usage?.sendingAt ? { ...next, sendingAt: usage.sendingAt } : next });
  });
}

function queueSave() {
  saving = saving.then(save, save).catch(() => {});
  return saving;
}

/**
 * Counts one event. Cheap and never throws; writes are batched (~1 s). Pass several keys to
 * count them together, e.g. track('rec.start', 'rec.mic').
 */
export function track(...keys) {
  for (const key of keys) {
    if (!key) continue;
    if (!EVENT_SET.has(key) || key.startsWith('day.')) {
      console.debug('[usage] unknown event', key);
      continue;
    }
    pending[key] = (pending[key] ?? 0) + 1;
  }
  if (!saveTimer) saveTimer = setTimeout(queueSave, 1000);
}

/** Writes pending counts now (before a page closes itself). */
export function trackFlush() {
  return queueSave();
}

globalThis.addEventListener?.('pagehide', () => {
  if (Object.keys(pending).length) queueSave();
});

/**
 * For Settings → "What's sent": the messages waiting to go out, and the last one that did. Read-only.
 */
export async function previewPayloads() {
  const { [USAGE_KEY]: usage } = (await storage()?.get(USAGE_KEY)) ?? {};
  const info = await meta();
  const { queue } = seal(rollover(usage, dayOf(Date.now())));
  return { next: queue.map((q) => buildPayload(q, info(q.day))), last: usage?.last ?? null };
}

/** The payload's other fields. The install age is as of the counted day, not of the day it's sent. */
async function meta() {
  const ext = globalThis.chrome?.runtime?.getManifest?.().version ?? '0.0.0';
  const browser = browserFamily();
  const installedAt = await getInstalledAt();
  return (day) => ({ ext, browser, age: ageBucket(installedAt, Math.min(Date.now(), Date.parse(`${day}T23:59:59`))) });
}

/**
 * Sends what was counted and forgets what the Worker took (or rejected as malformed, so a bad
 * message can't block the queue). Network errors keep it for the next try. A short lock in storage
 * stops the panel and the background from sending the same message twice. Without `immediate`,
 * today's counts wait until MIN_GAP_MS after the last attempt.
 */
export async function flushUsage({ fetchImpl = globalThis.fetch, immediate = false } = {}) {
  try {
    if (!(await sendingAllowed())) return;
    const s = storage();
    const started = Date.now();
    const today = dayOf(started);
    const info = await meta();

    const batch = await locked(async () => {
      const { [USAGE_KEY]: stored } = await s.get(USAGE_KEY);
      if (stored?.sendingAt && started - stored.sendingAt < SEND_LOCK_MS) return [];
      let usage = rollover(stored, today);
      const due = immediate || !usage.sentAt || Math.abs(started - usage.sentAt) >= MIN_GAP_MS;
      if (due) usage = seal(usage);
      const out = due ? usage.queue : usage.queue.filter((q) => q.day < today);
      if (!out.length || !(await getTelemetry()).enabled) return [];
      // An install alone doesn't start the gap: the first minutes of use are the ones to hear about.
      const use = out.some((q) => Object.keys(q.counts).some((k) => k !== 'app.install'));
      await s.set({ [USAGE_KEY]: { ...usage, ...(use ? { sentAt: started } : {}), sendingAt: started } });
      return out;
    });
    if (!batch.length) return;

    const id = (q) => `${q.day} ${q.part ?? ''}`;
    const done = new Set();
    let last = null;
    for (const q of batch) {
      if (Date.now() - started > SEND_BUDGET_MS) break;
      if (!(await countingAllowed())) break; // turned off meanwhile
      const payload = buildPayload(q, info(q.day));
      try {
        const res = await fetchImpl(STATS_URL, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
          credentials: 'omit',
          keepalive: true,
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        });
        if (!res.ok && res.status !== 400) break;
        done.add(id(q));
        if (res.ok) last = payload;
      } catch {
        break; // offline, blocked network: try again next time
      }
    }

    await locked(async () => {
      if (!(await getTelemetry()).enabled) return; // turned off meanwhile: nothing may come back
      const { [USAGE_KEY]: latest } = await s.get(USAGE_KEY);
      const next = rollover(latest, today); // also drops the lock
      next.queue = next.queue.filter((q) => !done.has(id(q)));
      if (last) next.last = last;
      await s.set({ [USAGE_KEY]: next });
    });
  } catch (err) {
    console.debug('[usage] send failed', err?.message);
  }
}
