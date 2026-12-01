// The stats Worker (stats/worker.js) takes exactly what lib/usage.js sends, and nothing else.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import worker, { validate, renderSummary, summary } from '../../stats/worker.js';
import { buildPayload, dayOf, EVENTS, BROWSERS, MAX_QUEUE_DAYS } from '../../lib/usage.js';

const good = () => buildPayload({ day: dayOf(Date.now()), counts: { 'panel.open': 2, 'rec.start': 1 } }, { ext: '0.10.0', browser: 'chrome', age: '1-7' });

function fakeDb() {
  const runs = [];
  return {
    runs,
    prepare(sql) {
      return {
        bind: (...args) => ({
          run: async () => runs.push({ sql, args }),
          all: async () => ({ results: [] }),
        }),
      };
    },
  };
}

test('accepts what the extension sends', () => {
  const res = validate(good());
  assert.equal(res.ok, true);
  assert.deepEqual(JSON.parse(res.row.counts), { 'panel.open': 2, 'rec.start': 1, 'day.active': 1 });
});

test('accepts everything the extension may still have queued', () => {
  for (const n of [0, 1, MAX_QUEUE_DAYS, MAX_QUEUE_DAYS + 1]) assert.ok(validate({ ...good(), day: dayOf(Date.now() - n * 86_400_000) }).ok, `${n} days old`);
  assert.equal(validate({ ...good(), day: dayOf(Date.now() - 40 * 86_400_000) }).ok, false);
});

// The real SQL on a real SQLite (Node 22.13+): one person's day in several messages counts once.
test('the summary counts a user-day once however many messages it took', async (t) => {
  const { DatabaseSync } = await import('node:sqlite').catch(() => ({}));
  if (!DatabaseSync) return t.skip('node:sqlite not available');
  const db = new DatabaseSync(':memory:');
  db.exec(fs.readFileSync(new URL('../../stats/schema.sql', import.meta.url), 'utf8'));
  const DB = { prepare: (sql) => ({ bind: (...a) => ({ run: async () => db.prepare(sql).run(...a), all: async () => ({ results: db.prepare(sql).all(...a) }) }) }) };
  const env = { DB, ADMIN_PASSWORD: 'x' };
  const day = dayOf(Date.now());
  const send = async (counts, part, over = {}) => {
    const body = { ...buildPayload({ day, counts, part }, { ext: '0.10.2', browser: 'chrome', age: '0' }), ...over };
    assert.equal((await worker.fetch(new Request('https://x/v1/day', { method: 'POST', body: JSON.stringify(body) }), env)).status, 204);
  };
  await send({ 'app.install': 1 }, 'more'); // A installs…
  await send({ 'panel.open': 1 }); // …and uses it, in three messages
  await send({ 'rec.start': 1 }, 'more');
  await send({ 'panel.open': 2 }, 'again');
  await send({ 'app.install': 1 }, 'more', { browser: 'edge' }); // B only installs
  await send({}, undefined, { ext: '0.10.1', counts: { 'panel.open': 5 } }); // C is still on 0.10.1
  const s = await summary(env, 7);
  assert.deepEqual(s.browsers.map((b) => ({ ...b })), [{ browser: 'chrome', n: 2 }]);
  const feature = (k) => s.features.find((f) => f.key === k);
  assert.deepEqual([feature('panel.open').n, feature('panel.open').events], [2, 8]);
  assert.deepEqual([feature('rec.start').n, feature('rec.start').events], [1, 1]);
  assert.equal(s.features.length, 2, 'no install or marker rows among the features');
  assert.deepEqual(s.installs, [{ day, n: 2, byBrowser: { chrome: 1, edge: 1 } }]);
  assert.equal(s.perDay[0].n, 2);
  const html = renderSummary(s);
  assert.match(html, /<b>2<\/b> active user-days · <b>2<\/b> installs/);
  assert.ok(!html.includes('day.again'));
});

test('rejects anything else', () => {
  const cases = [
    null,
    [],
    { ...good(), v: 2 },
    { ...good(), ext: 'x' },
    { ...good(), browser: 'safari' },
    { ...good(), day: '2001-01-01' },
    { ...good(), day: 'today' },
    { ...good(), age: '7' },
    { ...good(), counts: {} },
    { ...good(), counts: { 'panel.open': 1, url: 1 } },
    { ...good(), counts: { 'panel.open': 1.5 } },
    { ...good(), counts: { 'panel.open': 100000 } },
  ];
  for (const c of cases) assert.equal(validate(c).ok, false, JSON.stringify(c));
});

test('POST /v1/day stores one row; bad input is a 400', async () => {
  const env = { DB: fakeDb() };
  const post = (body) => worker.fetch(new Request('https://x.workers.dev/v1/day', { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) }), env);
  const ok = await post(good());
  assert.equal(ok.status, 204);
  assert.equal(ok.headers.get('access-control-allow-origin'), '*');
  assert.equal(env.DB.runs.length, 1);
  assert.equal(env.DB.runs[0].args.length, 6); // day, browser, ext, age, counts, received: nothing else
  assert.equal((await post('{')).status, 400);
  assert.equal((await post({ ...good(), counts: { hack: 1 } })).status, 400);
  assert.equal((await post('x'.repeat(10_000))).status, 413);
  assert.equal(env.DB.runs.length, 1);
});

test('/admin needs the password', async () => {
  const env = { DB: fakeDb(), ADMIN_PASSWORD: 's3cret' };
  const get = (auth) => worker.fetch(new Request('https://x.workers.dev/admin', { headers: auth ? { authorization: `Basic ${btoa(auth)}` } : {} }), env);
  assert.equal((await get()).status, 401);
  assert.equal((await get('me:wrong')).status, 401);
  const res = await get('me:s3cret');
  assert.equal(res.status, 200);
  assert.match(await res.text(), /Usage counts/);
  assert.equal((await worker.fetch(new Request('https://x.workers.dev/admin'), { DB: fakeDb() })).status, 401, 'no password set: locked');
});

test('accepts every browser the extension can report', () => {
  for (const browser of BROWSERS) assert.equal(validate({ ...good(), browser }).ok, true, browser);
});

test('the summary splits by browser, lists unused features and escapes values', () => {
  const html = renderSummary({
    since: '2026-11-01',
    days: 30,
    browsers: [
      { browser: 'chrome', n: 3 },
      { browser: 'edge', n: 1 },
    ],
    perDay: [{ day: '2026-11-02', n: 4, byBrowser: { chrome: 3, edge: 1 } }],
    features: [{ key: 'panel.open', n: 4, events: 9, byBrowser: { chrome: 3, edge: 1 } }],
    versions: [{ ext: '<b>', n: 2 }],
    ages: [],
  });
  assert.ok(html.includes('&lt;b&gt;'));
  assert.ok(html.includes(EVENTS.find((e) => e.startsWith('rec.'))));
  assert.match(html, /<th>edge<\/th>/);
  assert.match(html, /1 <span class="muted">\(100\.0%\)<\/span>/); // edge: 1 of its 1 active user-day
  assert.ok(!/<th>firefox<\/th>/.test(html), 'only browsers seen in the period get a column');
});
