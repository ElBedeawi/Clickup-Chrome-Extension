import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { hasOffscreen, isSidebar, canRecordTab, browserName, siteAccessHint, keepPanelOpenHint } from '../../lib/platform.js';

afterEach(() => {
  delete globalThis.chrome;
});

test('Chrome: side panel + offscreen document', () => {
  globalThis.chrome = { sidePanel: {}, offscreen: {} };
  assert.equal(hasOffscreen(), true);
  assert.equal(isSidebar(), false);
  assert.equal(canRecordTab(), true);
  assert.equal(browserName(), 'Chrome');
  assert.match(siteAccessHint(), /chrome:\/\/extensions/);
  assert.equal(keepPanelOpenHint(), '');
});

test('Firefox: sidebar, no offscreen documents, no tab sharing', () => {
  globalThis.chrome = { sidebarAction: {} };
  assert.equal(hasOffscreen(), false);
  assert.equal(isSidebar(), true);
  assert.equal(canRecordTab(), false);
  assert.equal(browserName(), 'Firefox');
  assert.match(siteAccessHint(), /about:addons/);
  assert.match(keepPanelOpenHint(), /sidebar open/);
});

test('Opera exposes both namespaces and behaves like Chrome', () => {
  globalThis.chrome = { sidePanel: {}, sidebarAction: {}, offscreen: {} };
  assert.equal(isSidebar(), false);
  assert.equal(canRecordTab(), true);
});

test('without any chrome object (plain pages, tests) the Chrome wording is used', () => {
  assert.equal(isSidebar(), false);
  assert.equal(hasOffscreen(), false);
  assert.equal(browserName(), 'Chrome');
});

test('Chromium browsers are named in the wording (Edge, Brave, Opera…), never changing behaviour', async () => {
  const { browserFamily, recordingNote } = await import('../../lib/platform.js');
  const nav = (...brands) => ({ userAgentData: { brands: brands.map((brand) => ({ brand, version: '131' })) } });
  const real = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const as = (n) => Object.defineProperty(globalThis, 'navigator', { value: n, configurable: true });
  globalThis.chrome = { sidePanel: {}, offscreen: {} };
  try {
    as(nav('Microsoft Edge', 'Chromium'));
    assert.equal(browserName(), 'Edge');
    assert.match(siteAccessHint(), /edge:\/\/extensions/);
    assert.match(recordingNote(), /Stop it with Edge’s “Stop sharing” bar/);
    assert.equal(canRecordTab(), true);
    as(nav('Brave', 'Chromium'));
    assert.equal(browserName(), 'Brave');
    assert.match(siteAccessHint(), /brave:\/\/extensions/);
    as(nav('Opera', 'Chromium'));
    assert.equal(browserName(), 'Opera');
    as(nav('Chromium', 'Not_A Brand'));
    assert.equal(browserName(), 'your browser');
    assert.match(siteAccessHint(), /chrome:\/\/extensions/);
    assert.match(recordingNote(), /Stop it with the browser’s/);
    as(nav('HeadlessChrome', 'Chromium'));
    assert.equal(browserName(), 'Chrome');
    assert.equal(browserFamily({ sidebar: true, nav: nav('Microsoft Edge') }), 'firefox');
  } finally {
    if (real) Object.defineProperty(globalThis, 'navigator', real);
    else delete globalThis.navigator;
  }
});
