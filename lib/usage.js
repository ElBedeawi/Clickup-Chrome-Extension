// Anonymous feature counts: which features get used, and nothing about who uses them.
//
// Each page counts events in chrome.storage.local (`usage` = { day, counts, queue }). Once a day
// is over, the side panel sends it as one small JSON to our stats Worker (STATS_URL):
//   { v: 1, ext: '0.10.0', browser: 'chrome' | 'edge' | … | 'firefox', day: '2026-11-28', age: '8-30', counts: { 'rec.start': 2, … } }
// No ID, no URLs, no ClickUp data, no typed text: only the keys in EVENTS, each a count. "Users
// who used X on a day" is the number of payloads for that day with counts[X] > 0.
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
export const STATS_URL = 'https://clickup-uploader-stats.macawshub.workers.dev/v1/day';

export { EVENTS, AGE_BUCKETS, MAX_COUNT, BROWSERS } from './usage-events.js';
export { browserFamily } from './platform.js'; // the payload's `browser` field

const EVENT_SET = new Set(EVENTS);

/** Finished days kept for sending; older ones are dropped unsent. */
export const MAX_QUEUE_DAYS = 7;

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
 * Moves a finished day into the queue and drops queued days that are too old. Pure: returns a
 * new usage object ({ day, counts, queue }) for `today`.
 */
export function rollover(usage, today) {
  const queue = [...(usage?.queue ?? [])];
  let day = usage?.day ?? today;
  let counts = { ...(usage?.counts ?? {}) };
  if (day !== today) {
    if (hasCounts(counts)) queue.push({ day, counts });
    day = today;
    counts = {};
  }
  const oldest = dayOf(Date.parse(`${today}T12:00:00`) - MAX_QUEUE_DAYS * DAY_MS);
  const kept = queue.filter((q) => q.day >= oldest && q.day < today && hasCounts(q.counts));
  return { day, counts, queue: kept };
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

/** The JSON sent for one finished day. */
export function buildPayload({ day, counts }, { ext, browser, age }) {
  return { v: 1, ext, browser, day, age, counts: cleanCounts(counts) };
}

// ---------------------------------------------------------------------------------------------
// Runtime (extension pages: side panel / sidebar, editor, viewer, options)
// ---------------------------------------------------------------------------------------------

const USAGE_KEY = 'usage';
const TELEMETRY_KEY = 'telemetry';
const INSTALLED_KEY = 'installedAt';
const SEND_LOCK_MS = 60_000;

const storage = () => globalThis.chrome?.storage?.local;

/** Settings → "Share anonymous usage counts". On unless turned off. */
export async function getTelemetry() {
  const { [TELEMETRY_KEY]: t } = (await storage()?.get(TELEMETRY_KEY)) ?? {};
  return { enabled: t?.enabled !== false, dev: !!t?.dev };
}

/** Turning it off also forgets everything counted so far. */
export async function setTelemetryEnabled(enabled) {
  const { dev } = await getTelemetry();
  await storage().set({ [TELEMETRY_KEY]: { enabled: !!enabled, dev } });
  if (!enabled) await storage().remove(USAGE_KEY);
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
  if (!(await countingAllowed())) return;
  const { [USAGE_KEY]: usage } = await storage().get(USAGE_KEY);
  await storage().set({ [USAGE_KEY]: addCounts(usage, add, dayOf(Date.now())) });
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
    if (!EVENT_SET.has(key)) {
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
 * What would be sent for today, for Settings → "What's sent". Read-only.
 */
export async function previewPayload() {
  const { [USAGE_KEY]: usage } = (await storage()?.get(USAGE_KEY)) ?? {};
  const today = dayOf(Date.now());
  const current = rollover(usage, today);
  return buildPayload(current, await meta());
}

async function meta() {
  return {
    ext: globalThis.chrome?.runtime?.getManifest?.().version ?? '0.0.0',
    browser: browserFamily(),
    age: ageBucket(await getInstalledAt(), Date.now()),
  };
}

/**
 * Sends the finished days, one request each, and forgets those the Worker took (or rejected as
 * malformed, so a bad one can't block the queue). Network errors keep them for the next try.
 * A short lock in storage stops two open panels from sending the same day twice.
 */
export async function flushUsage({ fetchImpl = globalThis.fetch } = {}) {
  try {
    if (!(await sendingAllowed())) return;
    const s = storage();
    const today = dayOf(Date.now());
    const { [USAGE_KEY]: stored } = await s.get(USAGE_KEY);
    const usage = rollover(stored, today);
    if (!usage.queue.length) return;
    if (stored?.sendingAt && Date.now() - stored.sendingAt < SEND_LOCK_MS) return;
    await s.set({ [USAGE_KEY]: { ...usage, sendingAt: Date.now() } });

    const info = await meta();
    const done = new Set();
    for (const q of usage.queue) {
      try {
        const res = await fetchImpl(STATS_URL, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(buildPayload(q, info)),
          credentials: 'omit',
          keepalive: true,
        });
        if (res.ok || res.status === 400) done.add(q.day);
        else break;
      } catch {
        break; // offline, blocked network: try again next time
      }
    }
    // Re-read: another page may have counted something meanwhile.
    const { [USAGE_KEY]: latest } = await s.get(USAGE_KEY);
    const next = rollover(latest, today);
    next.queue = next.queue.filter((q) => !done.has(q.day));
    await s.set({ [USAGE_KEY]: next });
  } catch (err) {
    console.debug('[usage] send failed', err?.message);
  }
}
