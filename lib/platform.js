// Which browser flavour are we running in? Feature detection, evaluated lazily so this module
// can be imported in Node for tests and in pages where `chrome` is stubbed after import.
//
// Chrome (and other Chromium browsers): side panel UI, recorder in an offscreen document.
// Firefox: `sidebar_action` UI, no offscreen documents, so the sidebar page hosts the recorder.
// Opera exposes both namespaces; it behaves like Chrome.
//
// browserFamily() is the one exception to "feature detection only": it reads the browser's own
// brand list to *name* the Chromium browser (Edge, Brave, Opera…) in user-facing text, the usage
// counts and the store's review link. Nothing may behave differently because of it.

const c = () => globalThis.chrome ?? {};

/** The background can create an offscreen document to host the recorder. */
export const hasOffscreen = () => !!c().offscreen;

/** The UI is a Firefox sidebar (no side panel API, but the sidebarAction one). */
export const isSidebar = () => !c().sidePanel && !!c().sidebarAction;

/** The share picker can preselect / share a single browser tab (Chrome's "Current tab"). */
export const canRecordTab = () => !isSidebar();

/**
 * 'chrome' | 'edge' | 'brave' | 'opera' | 'chromium' | 'firefox'. From navigator.userAgentData's
 * brand list (low-entropy: no version or OS). Brave hides its brand on some versions but exposes
 * navigator.brave. 'chromium' = a browser that doesn't name itself (Vivaldi, Arc, plain Chromium).
 * Without a brand list at all (old browsers, Node) it says 'chrome', the historical wording.
 */
export function browserFamily({ sidebar = isSidebar(), nav = globalThis.navigator } = {}) {
  if (sidebar) return 'firefox';
  if (nav?.brave) return 'brave';
  const list = nav?.userAgentData?.brands;
  if (!Array.isArray(list)) return 'chrome';
  const brands = list.map((b) => b.brand);
  if (brands.includes('Microsoft Edge')) return 'edge';
  if (brands.some((b) => /^Opera/.test(b))) return 'opera';
  if (brands.includes('Brave')) return 'brave';
  if (brands.includes('Google Chrome') || brands.includes('HeadlessChrome')) return 'chrome';
  return 'chromium';
}

const NAMES = { chrome: 'Chrome', edge: 'Edge', brave: 'Brave', opera: 'Opera', chromium: 'your browser', firefox: 'Firefox' };

/** The browser's name for user-facing text ("Choose what to share in Edge’s picker"). */
export const browserName = () => NAMES[browserFamily()];

const EXTENSIONS_PAGE = { edge: 'edge://extensions', brave: 'brave://extensions', opera: 'opera://extensions' };

/** How to re-enable site access for the extension, in the browser's own words. */
export const siteAccessHint = () =>
  isSidebar()
    ? 'Open about:addons → Extensions → Video & Screenshot Uploader for ClickUp → Permissions, allow “Access your data for all websites”, then try again.'
    : `Open ${EXTENSIONS_PAGE[browserFamily()] ?? 'chrome://extensions'} → Video & Screenshot Uploader for ClickUp → Details → Site access, choose “On all sites”, then try again.`;

/**
 * Shown while recording. Firefox: keep the sidebar open (closing it ends the clip). Chromium: the
 * panel may close, the browser's own sharing bar can stop it.
 */
export const keepPanelOpenHint = () =>
  isSidebar()
    ? 'Keep this sidebar open while recording — closing it stops the clip. End it with Stop here; Firefox’s own “Stop Sharing” button doesn’t reach the sidebar.'
    : '';

export const recordingNote = () =>
  isSidebar()
    ? keepPanelOpenHint()
    : `You can close this panel — recording keeps going. Stop it with ${browserName() === 'your browser' ? 'the browser' : browserName()}’s “Stop sharing” bar, or reopen the panel from the toolbar icon.`;
