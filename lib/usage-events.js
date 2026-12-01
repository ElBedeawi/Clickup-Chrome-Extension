// The keys the anonymous usage counts may contain (lib/usage.js), shared with the stats Worker
// (stats/worker.js), which accepts nothing else. Pure data, no imports: the Worker bundles it as-is.

/** Everything that may be counted. The stats Worker accepts exactly these. */
export const EVENTS = Object.freeze([
  // The extension was installed (sent at once, on its own, by background.js)
  'app.install',
  // Added when sending, never counted: which part of a day a message is (see lib/usage.js)
  'day.active',
  'day.again',
  // Side panel and its tabs (the tab opened on or switched to)
  'panel.open',
  'tab.new',
  'tab.existing',
  'tab.clips',
  'tab.brain',
  // Recording
  'rec.start',
  'rec.src.tab',
  'rec.src.window',
  'rec.src.screen',
  'rec.res.720',
  'rec.res.1080',
  'rec.res.1440',
  'rec.res.2160',
  'rec.res.native',
  'rec.mic',
  'rec.cam',
  'rec.blur.medium',
  'rec.blur.high',
  'rec.countdown',
  'rec.end',
  'rec.dur.0-1m',
  'rec.dur.1-5m',
  'rec.dur.5-15m',
  'rec.dur.15m+',
  'rec.cancel',
  'rec.pause',
  'rec.mute',
  'rec.bubble.move',
  'rec.err',
  // Screenshots and the editor
  'shot.visible',
  'shot.area',
  'shot.screen',
  'shot.err',
  'editor.open',
  'editor.op.pen',
  'editor.op.text',
  'editor.op.blur',
  'editor.op.crop',
  'editor.attach',
  // Uploading to a task
  'task.new',
  'task.existing',
  'task.comment',
  'task.details',
  'upload.video',
  'upload.image',
  'upload.file',
  'upload.err',
  // Clips
  'clips.save.manual',
  'clips.save.auto',
  'clips.err',
  // Brain
  'brain.ask',
  'brain.model.auto',
  'brain.model.other',
  'brain.reasoning',
  'brain.deep',
  'brain.skill',
  'brain.item',
  'brain.file',
  'brain.ok',
  'brain.err',
  // Viewer, settings
  'viewer.open',
  'viewer.speed',
  'token.saved',
  // The "rate it" card
  'rate.shown',
  'rate.click',
  'rate.later',
  'rate.never',
]);

/** Days since install, bucketed (lib/usage.js ageBucket). */
export const AGE_BUCKETS = Object.freeze(['0', '1-7', '8-30', '31-90', '90+']);

/** Highest count kept per key per day. */
export const MAX_COUNT = 999;

/**
 * The `browser` field. Chromium browsers all install from the Chrome Web Store (or Edge Add-ons);
 * these say which one. 'chromium' = any other (Vivaldi, Arc, plain Chromium…), which don't name
 * themselves.
 */
export const BROWSERS = Object.freeze(['chrome', 'edge', 'brave', 'opera', 'chromium', 'firefox']);
