// Anonymous usage counts (lib/usage.js): only known keys, no feature reported as a first use twice a day, and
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
  previewPayloads,
  seal,
  MIN_GAP_MS,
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
  const entry = (day, counts = { 'panel.open': 1 }) => ({ day, counts });
  const u = rollover({ day: '2026-11-30', counts: {}, queue: [entry('2026-10-30'), entry('2026-10-31'), entry('2026-11-16', {})] }, '2026-11-30');
  assert.deepEqual(u.queue.map((q) => q.day), ['2026-10-31']);
  assert.equal(MAX_QUEUE_DAYS, 30);
});

test('seal reports a feature as a first use once a day; repeats and the install are kept apart', () => {
  let u = seal({ day: '2026-12-01', counts: { 'app.install': 1 }, queue: [] });
  assert.deepEqual(u.queue, [{ day: '2026-12-01', counts: { 'app.install': 1 }, part: 'more' }], 'an install is not use');
  u = seal({ ...u, queue: [], counts: { 'panel.open': 1 } });
  assert.deepEqual(u.queue, [{ day: '2026-12-01', counts: { 'panel.open': 1 } }]);
  u = seal({ ...u, queue: [], counts: { 'panel.open': 2, 'rec.start': 1 } });
  assert.deepEqual(u.queue, [
    { day: '2026-12-01', counts: { 'rec.start': 1 }, part: 'more' },
    { day: '2026-12-01', counts: { 'panel.open': 2 }, part: 'again' },
  ]);
  // Not sent yet: the next ones are merged, so a blocked network keeps at most three messages a day.
  u = seal({ ...u, counts: { 'panel.open': 1, 'shot.area': 1 } });
  assert.deepEqual(u.queue.map((q) => q.counts), [{ 'rec.start': 1, 'shot.area': 1 }, { 'panel.open': 3 }]);
  // A new day starts over.
  u = addCounts(u, { 'panel.open': 1 }, '2026-12-02');
  assert.equal(seal({ ...u, queue: [] }).queue[0].part, undefined);
});

test('buildPayload has exactly the documented fields and nothing identifying', () => {
  const info = { ext: '1.0.0', browser: 'chrome', age: '0' };
  const p = (counts, part) => buildPayload({ day: '2026-11-01', counts, part }, info);
  assert.deepEqual(p({ 'rec.start': 1, bogus: 1 }), { v: 1, ...info, day: '2026-11-01', counts: { 'rec.start': 1, 'day.active': 1 } });
  assert.deepEqual(p({ 'rec.start': 1 }, 'more').counts, { 'rec.start': 1 });
  assert.deepEqual(p({ 'rec.start': 1 }, 'again').counts, { 'rec.start': 1, 'day.again': 1 });
  assert.deepEqual(p({ 'app.install': 1 }, 'more').counts, { 'app.install': 1 });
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
  assert.deepEqual(await previewPayloads(), { next: [], last: null });
});

test('flushUsage sends earlier days and today, each once, with the install age of that day', async () => {
  store.local.installedAt = Date.now() - 8 * DAY;
  store.local.usage = {
    day: daysAgo(1),
    counts: { 'rec.start': 1 },
    queue: [{ day: daysAgo(3), counts: { 'shot.area': 2 } }],
  };
  track('panel.open');
  await trackFlush();
  const { calls, fetchImpl } = recorder();
  await flushUsage({ fetchImpl });
  assert.deepEqual(calls.map((c) => c.body.day), [daysAgo(3), daysAgo(1), today]);
  // Node's navigator has no brand list: the historical 'chrome'.
  assert.deepEqual(calls[0].body, { v: 1, ext: '1.2.3', browser: 'chrome', day: daysAgo(3), age: '1-7', counts: { 'shot.area': 2, 'day.active': 1 } });
  assert.equal(calls[2].body.age, '8-30');
  assert.equal(calls[0].init.credentials, 'omit');
  assert.deepEqual(store.local.usage.queue, []);
  assert.deepEqual(store.local.usage.counts, {});
  assert.ok(!('sendingAt' in store.local.usage), 'the lock is released');
  assert.deepEqual(store.local.usage.last, calls[2].body, 'Settings can show the last message');
  await flushUsage({ fetchImpl, immediate: true });
  assert.equal(calls.length, 3, 'nothing left');
});

test("today's counts wait for the minimum gap, unless immediate", async () => {
  const { calls, fetchImpl } = recorder();
  track('panel.open');
  await trackFlush();
  await flushUsage({ fetchImpl });
  track('panel.open', 'rec.start');
  await trackFlush();
  await flushUsage({ fetchImpl });
  assert.equal(calls.length, 1, 'too soon');
  store.local.usage.sentAt -= MIN_GAP_MS;
  await flushUsage({ fetchImpl });
  assert.deepEqual(calls.map((c) => c.body.counts), [
    { 'panel.open': 1, 'day.active': 1 },
    { 'rec.start': 1 },
    { 'panel.open': 1, 'day.again': 1 },
  ]);
  track('shot.area');
  await trackFlush();
  await flushUsage({ fetchImpl, immediate: true });
  assert.equal(calls.length, 4);
});

test('an install does not hold back the first minutes of use', async () => {
  const { calls, fetchImpl } = recorder();
  track('app.install');
  await trackFlush();
  await flushUsage({ fetchImpl, immediate: true });
  track('panel.open');
  await trackFlush();
  await flushUsage({ fetchImpl });
  assert.deepEqual(calls.map((c) => c.body.counts), [{ 'app.install': 1 }, { 'panel.open': 1, 'day.active': 1 }]);
});

test('something counted while sending is kept, and turning it off while sending leaves nothing', async () => {
  track('panel.open');
  await trackFlush();
  await flushUsage({
    fetchImpl: async () => {
      track('rec.start');
      await trackFlush();
      assert.ok(store.local.usage.sendingAt, 'counting must not release the lock');
      return new Response(null, { status: 204 });
    },
  });
  assert.deepEqual(store.local.usage.counts, { 'rec.start': 1 });

  await flushUsage({
    immediate: true,
    fetchImpl: async () => {
      await setTelemetryEnabled(false);
      return new Response(null, { status: 204 });
    },
  });
  assert.ok(!('usage' in store.local));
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

test('a panel and the background sending at the same moment send it once', async () => {
  track('panel.open');
  await trackFlush();
  const { calls, fetchImpl } = recorder();
  await Promise.all([flushUsage({ fetchImpl }), flushUsage({ fetchImpl, immediate: true })]);
  assert.equal(calls.length, 1);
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

test('the part markers are never counted', async () => {
  track('day.active', 'day.again');
  await trackFlush();
  assert.ok(!('usage' in store.local));
});
