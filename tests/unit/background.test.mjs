// The real background.js with a stubbed chrome: an install is reported first and on its own, and
// browser startup and later use send what's waiting (lib/usage.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installChrome } from '../helpers/chrome-stub.mjs';
import { dayOf } from '../../lib/usage.js';

const event = () => {
  const fns = [];
  return { addListener: (fn) => fns.push(fn), fire: (...a) => Promise.all(fns.map((fn) => fn(...a))) };
};

let n = 0;
async function load({ local = {}, installType = 'normal', ...over } = {}) {
  const onInstalled = event();
  const onStartup = event();
  const store = installChrome(local, {
    runtime: { onInstalled, onStartup, onMessage: event(), getManifest: () => ({ version: '0.10.2' }) },
    management: { getSelf: async () => ({ installType }) },
    sidePanel: { setPanelBehavior: async () => {} },
    ...over,
  });
  const sent = [];
  globalThis.fetch = async (url, init) => {
    sent.push({ url, ...JSON.parse(init.body) });
    return new Response(null, { status: 204 });
  };
  await import(`../../background.js?${n++}`);
  return { ...store, sent, onInstalled, onStartup };
}

test('an install sends exactly one message, the install, before anything else', async () => {
  const bg = await load();
  await bg.onInstalled.fire({ reason: 'install' });
  assert.equal(bg.sent.length, 1);
  assert.equal(bg.sent[0].url, 'https://stats.macawslabs.com/v1/day');
  assert.deepEqual(bg.sent[0].counts, { 'app.install': 1 });
  assert.equal(bg.sent[0].age, '0');
  assert.ok(bg.local.installedAt);
});

test('an update is not an install; it sends what the old version left', async () => {
  const yesterday = dayOf(Date.now() - 86_400_000);
  const bg = await load({ local: { installedAt: 1, usage: { day: yesterday, counts: { 'panel.open': 1 }, queue: [] } } });
  await bg.onInstalled.fire({ reason: 'update' });
  assert.deepEqual(bg.sent.map((p) => [p.day, p.counts]), [[yesterday, { 'panel.open': 1, 'day.active': 1 }]]);
  assert.equal(bg.local.installedAt, 1);
});

test('browser startup retries an install message that could not be sent', async () => {
  const bg = await load();
  const ok = globalThis.fetch;
  globalThis.fetch = async () => {
    throw new TypeError('offline');
  };
  await bg.onInstalled.fire({ reason: 'install' });
  assert.equal(bg.sent.length, 0);
  globalThis.fetch = ok;
  await bg.onStartup.fire();
  assert.deepEqual(bg.sent.map((p) => p.counts), [{ 'app.install': 1 }]);
});

test('nothing is sent on a development install, or on Firefox without the data permission', async () => {
  const dev = await load({ installType: 'development' });
  await dev.onInstalled.fire({ reason: 'install' });
  assert.equal(dev.sent.length, 0);
  const firefox = await load({ sidePanel: undefined, sidebarAction: {}, action: { onClicked: event() }, permissions: { getAll: async () => ({ data_collection: [] }) } });
  await firefox.onInstalled.fire({ reason: 'install' });
  assert.equal(firefox.sent.length, 0);
  assert.ok(!('usage' in firefox.local));
});

test('use is sent after a quiet moment, and sending does not set off another send', async (t) => {
  const bg = await load();
  const later = [];
  t.mock.method(globalThis, 'setTimeout', (fn, ms) => (ms === 15_000 ? later.push(fn) : 0));
  const usage = { day: dayOf(Date.now()), counts: { 'panel.open': 1 }, queue: [] };
  await globalThis.chrome.storage.local.set({ usage });
  assert.equal(later.length, 1);
  await later[0]();
  assert.deepEqual(bg.sent.map((p) => p.counts), [{ 'panel.open': 1, 'day.active': 1 }]);
  assert.equal(later.length, 1, 'the send itself scheduled another');
});
