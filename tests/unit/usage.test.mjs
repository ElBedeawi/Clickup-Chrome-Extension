// Anonymous usage counts (lib/usage.js): only known keys, one payload per finished day, and
// nothing counted or sent when it's turned off, on a dev install, or on Firefox without consent.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { installChrome } from '../helpers/chrome-stub.mjs';
import {
  EVENTS,
  dayOf,
  ageBucket,
  durationKey,
  cleanCounts,
  rollover,
  addCounts,
  buildPayload,
  track,
  trackFlush,
  flushUsage,
  getTelemetry,
  setTelemetryEnabled,
  previewPayload,
  MAX_QUEUE_DAYS,
  browserFamily,
  BROWSERS,
} from '../../lib/usage.js';

const DAY = 24 * 60 * 60 * 1000;
const today = dayOf(Date.now());
const daysAgo = (n) => dayOf(Date.now() - n * DAY);

let store;
const chromeExtras = (over = {}) => ({
  runtime: { getManifest: () => ({ version: '1.2.3' }) },
  management: { getSelf: async () => ({ installType: 'normal' }) },
  ...over,
});
beforeEach(() => {
  store = installChrome({}, chromeExtras());
});

function recorder(status = 204) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    return new Response(null, { status });
  };
  return { calls, fetchImpl };
}

test('every event key is short, dotted and unique', () => {
  assert.equal(new Set(EVENTS).size, EVENTS.length);
  for (const e of EVENTS) assert.match(e, /^[a-z]+(\.[a-z0-9+-]+)+$/, e);
});

test('browserFamily names the browser from its brand list, for the stats only', () => {
  const nav = (...brands) => ({ userAgentData: { brands: brands.map((brand) => ({ brand, version: '131' })) } });
  assert.equal(browserFamily({ sidebar: true, nav: nav('Google Chrome') }), 'firefox');
  assert.equal(browserFamily({ sidebar: false, nav: nav('Not_A Brand', 'Chromium', 'Google Chrome') }), 'chrome');
  assert.equal(browserFamily({ sidebar: false, nav: nav('Microsoft Edge', 'Chromium', 'Not?A_Brand') }), 'edge');
  assert.equal(browserFamily({ sidebar: false, nav: nav('Opera', 'Chromium') }), 'opera');
  assert.equal(browserFamily({ sidebar: false, nav: nav('Opera GX', 'Chromium') }), 'opera');
  assert.equal(browserFamily({ sidebar: false, nav: nav('Brave', 'Chromium') }), 'brave');
  assert.equal(browserFamily({ sidebar: false, nav: { brave: {}, ...nav('Chromium') } }), 'brave');
  assert.equal(browserFamily({ sidebar: false, nav: nav('Chromium', 'Not_A Brand') }), 'chromium'); // Vivaldi, Arc…
  assert.equal(browserFamily({ sidebar: false, nav: {} }), 'chrome'); // no brand list at all
  for (const b of ['chrome', 'edge', 'brave', 'opera', 'chromium', 'firefox']) assert.ok(BROWSERS.includes(b));
});

test('buckets', () => {
  const now = Date.now();
  assert.equal(ageBucket(now, now), '0');
  assert.equal(ageBucket(now - 3 * DAY, now), '1-7');
  assert.equal(ageBucket(now - 20 * DAY, now), '8-30');
  assert.equal(ageBucket(now - 60 * DAY, now), '31-90');
  assert.equal(ageBucket(now - 400 * DAY, now), '90+');
  assert.equal(ageBucket(undefined, now), '0');
  assert.equal(durationKey(30_000), 'rec.dur.0-1m');
  assert.equal(durationKey(4 * 60_000), 'rec.dur.1-5m');
  assert.equal(durationKey(10 * 60_000), 'rec.dur.5-15m');
  assert.equal(durationKey(60 * 60_000), 'rec.dur.15m+');
  for (const ms of [0, 1, 6e4, 3e5, 9e5, 1e9]) assert.ok(EVENTS.includes(durationKey(ms)));
});

test('cleanCounts keeps only known keys with positive counts, capped', () => {
  assert.deepEqual(cleanCounts({ 'rec.start': 2, 'evil.key': 1, 'rec.cam': 0, 'rec.mic': -1, 'shot.area': 5000, 'panel.open': 1.7 }), {
    'rec.start': 2,
    'shot.area': 999,
    'panel.open': 1,
  });
});

test('addCounts ignores unknown keys and rolls a finished day into the queue', () => {
  let u = addCounts(undefined, { 'rec.start': 1, nope: 3 }, '2026-11-01');
  assert.deepEqual(u, { day: '2026-11-01', counts: { 'rec.start': 1 }, queue: [] });
  u = addCounts(u, { 'rec.start': 1 }, '2026-11-01');
  assert.equal(u.counts['rec.start'], 2);
  u = addCounts(u, { 'shot.area': 1 }, '2026-11-02');
  assert.deepEqual(u.queue, [{ day: '2026-11-01', counts: { 'rec.start': 2 } }]);
  assert.deepEqual(u.counts, { 'shot.area': 1 });
});

test('rollover drops days older than the queue limit and empty days', () => {
  const u = rollover(
    {
      day: '2026-11-20',
      counts: {},
      queue: [
        { day: '2026-11-01', counts: { 'panel.open': 1 } },
        { day: '2026-11-15', counts: { 'panel.open': 1 } },
        { day: '2026-11-16', counts: {} },
      ],
    },
    '2026-11-20',
  );
  assert.deepEqual(u.queue.map((q) => q.day), ['2026-11-15']);
  assert.equal(MAX_QUEUE_DAYS, 7);
});

test('buildPayload has exactly the documented fields and nothing identifying', () => {
  const p = buildPayload({ day: '2026-11-01', counts: { 'rec.start': 1, bogus: 1 } }, { ext: '1.0.0', browser: 'chrome', age: '0' });
  assert.deepEqual(p, { v: 1, ext: '1.0.0', browser: 'chrome', day: '2026-11-01', age: '0', counts: { 'rec.start': 1 } });
});

test('track counts into storage under its own key, not prefs', async () => {
  track('panel.open', 'rec.start', false, 'rec.start', 'not.an.event');
  await trackFlush();
  assert.deepEqual(store.local.usage.counts, { 'panel.open': 1, 'rec.start': 2 });
  assert.equal(store.local.usage.day, today);
  assert.ok(!('prefs' in store.local));
});

test('telemetry is on by default; turning it off stops counting and deletes the counts', async () => {
  assert.equal((await getTelemetry()).enabled, true);
  track('panel.open');
  await trackFlush();
  assert.ok(store.local.usage);
  await setTelemetryEnabled(false);
  assert.ok(!('usage' in store.local));
  track('panel.open');
  await trackFlush();
  assert.ok(!('usage' in store.local));
  assert.equal((await previewPayload()).counts && Object.keys((await previewPayload()).counts).length, 0);
});

test('flushUsage sends each finished day once and keeps today', async () => {
  store.local.installedAt = Date.now() - 10 * DAY;
  store.local.usage = {
    day: daysAgo(2),
    counts: { 'rec.start': 1 },
    queue: [{ day: daysAgo(3), counts: { 'shot.area': 2 } }],
  };
  track('panel.open');
  await trackFlush();
  const { calls, fetchImpl } = recorder();
  await flushUsage({ fetchImpl });
  assert.equal(calls.length, 2);
  assert.deepEqual(calls.map((c) => c.body.day), [daysAgo(3), daysAgo(2)]);
  // Node's navigator has no brand list: the historical 'chrome'.
  assert.deepEqual(calls[0].body, { v: 1, ext: '1.2.3', browser: 'chrome', day: daysAgo(3), age: '8-30', counts: { 'shot.area': 2 } });
  assert.equal(calls[0].init.credentials, 'omit');
  assert.deepEqual(store.local.usage.queue, []);
  assert.deepEqual(store.local.usage.counts, { 'panel.open': 1 });

  // Nothing left to send. (The lock from the first send has to be cleared for this check.)
  delete store.local.usage.sendingAt;
  await flushUsage({ fetchImpl });
  assert.equal(calls.length, 2);
});

test('a failed send keeps the day for next time; a 400 drops it', async () => {
  store.local.usage = { day: daysAgo(1), counts: { 'rec.start': 1 }, queue: [] };
  const down = recorder(503);
  await flushUsage({ fetchImpl: down.fetchImpl });
  assert.equal(down.calls.length, 1);
  assert.equal(store.local.usage.queue.length, 1);

  delete store.local.usage.sendingAt;
  const bad = recorder(400);
  await flushUsage({ fetchImpl: bad.fetchImpl });
  assert.equal(store.local.usage.queue.length, 0);
});

test('a network error never throws', async () => {
  store.local.usage = { day: daysAgo(1), counts: { 'rec.start': 1 }, queue: [] };
  await flushUsage({
    fetchImpl: async () => {
      throw new TypeError('Failed to fetch');
    },
  });
  assert.equal(store.local.usage.queue.length, 1);
});

test('two panels sending at once: the second waits for the lock', async () => {
  store.local.usage = { day: daysAgo(1), counts: { 'rec.start': 1 }, queue: [], sendingAt: Date.now() };
  const { calls, fetchImpl } = recorder();
  await flushUsage({ fetchImpl });
  assert.equal(calls.length, 0);
});

test('development installs never send, unless explicitly opted in', async () => {
  store = installChrome({}, chromeExtras({ management: { getSelf: async () => ({ installType: 'development' }) } }));
  store.local.usage = { day: daysAgo(1), counts: { 'rec.start': 1 }, queue: [] };
  const { calls, fetchImpl } = recorder();
  await flushUsage({ fetchImpl });
  assert.equal(calls.length, 0);

  store.local.telemetry = { enabled: true, dev: true };
  await flushUsage({ fetchImpl });
  assert.equal(calls.length, 1);
});

test('Firefox: nothing is counted or sent without the technicalAndInteraction permission', async () => {
  const firefox = (dataCollection) =>
    installChrome(
      {},
      chromeExtras({
        sidebarAction: {},
        permissions: { getAll: async () => (dataCollection ? { permissions: [], origins: [], data_collection: dataCollection } : { permissions: [], origins: [] }) },
      }),
    );

  for (const dc of [undefined, [], ['authenticationInfo']]) {
    store = firefox(dc); // Firefox < 140 (no key), declined, or other consents only
    track('panel.open');
    await trackFlush();
    assert.ok(!('usage' in store.local), JSON.stringify(dc));
  }

  store = firefox(['technicalAndInteraction']);
  track('panel.open');
  await trackFlush();
  assert.deepEqual(store.local.usage.counts, { 'panel.open': 1 });
  store.local.usage = { day: daysAgo(1), counts: { 'rec.start': 1 }, queue: [] };
  const { calls, fetchImpl } = recorder();
  await flushUsage({ fetchImpl });
  assert.equal(calls[0].body.browser, 'firefox');
});
