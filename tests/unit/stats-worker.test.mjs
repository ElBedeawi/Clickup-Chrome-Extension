// The stats Worker (stats/worker.js) takes exactly what lib/usage.js sends, and nothing else.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker, { validate, renderSummary } from '../../stats/worker.js';
import { buildPayload, dayOf, EVENTS, BROWSERS } from '../../lib/usage.js';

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
  assert.deepEqual(JSON.parse(res.row.counts), { 'panel.open': 2, 'rec.start': 1 });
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
  assert.ok(html.includes(EVENTS.find((e) => e !== 'panel.open')));
  assert.match(html, /<th>edge<\/th>/);
  assert.match(html, /1 <span class="muted">\(100\.0%\)<\/span>/); // edge: 1 of its 1 active user-day
  assert.ok(!/<th>firefox<\/th>/.test(html), 'only browsers seen in the period get a column');
});
