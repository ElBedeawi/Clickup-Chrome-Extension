// The "rate it" card on the success screen: asks people who have had the extension work for them
// a few times, rarely, and never again once they answered. State in chrome.storage.local `rate`:
//   { successes, shown: [timestamps], snoozedUntil, done }
// `done` is set by "Rate it" and "Don't ask again". Independent of the usage counts setting.

import { isSidebar, browserFamily } from './platform.js';

const RATE_KEY = 'rate';
const DAY_MS = 24 * 60 * 60 * 1000;

export const RULES = Object.freeze({
  minSuccesses: 3, // successful uploads / clip saves before the first ask
  minDays: 5, // days since install before the first ask
  snoozeDays: 60, // "Not now", and the gap between asks
  maxShows: 2, // ever
});

export const REVIEW_URLS = Object.freeze({
  chrome: 'https://chromewebstore.google.com/detail/oljdlfoinjjdjddnaedcppfhgflkgpoa/reviews',
  firefox: 'https://addons.mozilla.org/firefox/addon/video-uploader-for-clickup/reviews/',
  // Edge Add-ons listing (store/edge-listing.md): set once it's live; until then Edge users
  // installed from the Chrome Web Store and are sent there.
  edge: '',
});

/** Which store this copy most likely came from. Edge is a guess: it can install from either store. */
function store() {
  if (isSidebar()) return 'firefox';
  return browserFamily() === 'edge' && REVIEW_URLS.edge ? 'edge' : 'chrome';
}

const STORE_NAMES = { chrome: 'Chrome Web Store', firefox: 'Firefox Add-ons', edge: 'Edge Add-ons store' };

/** Pure: should the card show now? */
export function shouldAsk(rate = {}, installedAt, now, rules = RULES) {
  if (rate.done) return false;
  if ((rate.successes ?? 0) < rules.minSuccesses) return false;
  if (!Number.isFinite(installedAt) || now - installedAt < rules.minDays * DAY_MS) return false;
  const shown = rate.shown ?? [];
  if (shown.length >= rules.maxShows) return false;
  const last = shown.at(-1);
  if (Number.isFinite(last) && now - last < rules.snoozeDays * DAY_MS) return false;
  if (Number.isFinite(rate.snoozedUntil) && now < rate.snoozedUntil) return false;
  return true;
}

/** Pure: the state after a choice ('shown' | 'click' | 'later' | 'never'). */
export function applyChoice(rate = {}, choice, now, rules = RULES) {
  switch (choice) {
    case 'shown':
      return { ...rate, shown: [...(rate.shown ?? []), now] };
    case 'later':
      return { ...rate, snoozedUntil: now + rules.snoozeDays * DAY_MS };
    case 'click':
    case 'never':
      return { ...rate, done: true };
    default:
      return rate;
  }
}

export const reviewUrl = () => REVIEW_URLS[store()];
export const storeName = () => STORE_NAMES[store()];

async function read() {
  const { [RATE_KEY]: rate } = await chrome.storage.local.get(RATE_KEY);
  return rate ?? {};
}

/** Counts a success (upload or clip save). */
export async function noteSuccess() {
  const rate = await read();
  await chrome.storage.local.set({ [RATE_KEY]: { ...rate, successes: (rate.successes ?? 0) + 1 } });
}

export async function readRate() {
  return read();
}

export async function recordChoice(choice) {
  const rate = await read();
  await chrome.storage.local.set({ [RATE_KEY]: applyChoice(rate, choice, Date.now()) });
}
