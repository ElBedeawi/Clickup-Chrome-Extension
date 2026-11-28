// The "rate it" card (lib/rate-prompt.js): rare, only after things worked, never after an answer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shouldAsk, applyChoice, RULES, REVIEW_URLS } from '../../lib/rate-prompt.js';

const DAY = 24 * 60 * 60 * 1000;
const now = Date.UTC(2026, 10, 28);
const installed = now - 30 * DAY;
const happy = { successes: 5 };

test('asks once there were enough successes and days', () => {
  assert.equal(shouldAsk(happy, installed, now), true);
  assert.equal(shouldAsk({ successes: RULES.minSuccesses - 1 }, installed, now), false);
  assert.equal(shouldAsk(happy, now - (RULES.minDays - 1) * DAY, now), false);
  assert.equal(shouldAsk(happy, undefined, now), false);
  assert.equal(shouldAsk(undefined, installed, now), false);
});

test('never again after "Rate it" or "Don\'t ask again"', () => {
  for (const choice of ['click', 'never']) {
    const after = applyChoice(applyChoice(happy, 'shown', now), choice, now);
    assert.equal(after.done, true);
    assert.equal(shouldAsk(after, installed, now + 365 * DAY), false);
  }
});

test('"Not now" and a plain showing wait the snooze period', () => {
  const shown = applyChoice(happy, 'shown', now);
  assert.equal(shouldAsk(shown, installed, now + DAY), false);
  assert.equal(shouldAsk(shown, installed, now + RULES.snoozeDays * DAY), true);
  const later = applyChoice(shown, 'later', now);
  assert.equal(shouldAsk(later, installed, now + (RULES.snoozeDays - 1) * DAY), false);
  assert.equal(shouldAsk(later, installed, now + RULES.snoozeDays * DAY), true);
});

test('at most two showings ever', () => {
  let r = happy;
  let t = now;
  let shows = 0;
  for (let i = 0; i < 10; i++, t += RULES.snoozeDays * DAY) {
    if (shouldAsk(r, installed, t)) {
      r = applyChoice(r, 'shown', t);
      shows++;
    }
  }
  assert.equal(shows, RULES.maxShows);
});

test('review links point at our own store listings', () => {
  assert.match(REVIEW_URLS.chrome, /^https:\/\/chromewebstore\.google\.com\/detail\/oljdlfoinjjdjddnaedcppfhgflkgpoa\/reviews$/);
  assert.match(REVIEW_URLS.firefox, /^https:\/\/addons\.mozilla\.org\/firefox\/addon\/video-uploader-for-clickup\/reviews\/$/);
});
