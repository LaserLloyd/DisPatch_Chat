// Display preferences for this device (S8, Settings -> Appearance -> Language & display):
//
//   Text size      data-text-size on <html>: '' (standard, the browser's own size), 'large'
//                  (112.5 %), 'larger' (125 %). app.css sets the root font-size; every text
//                  size in DisPatch is in rem, so all of it follows (frontend/tests/type-scale).
//   Reduce motion  data-motion="reduce" on <html>: the same as the device's reduce-motion
//                  setting, for a person who wants less motion here only. ThemeForge's duration
//                  tokens go to 0 under it, and app.css's reduce-motion rules apply.
//
// Stored per device in localStorage under the keys below; the no-FOUC script in index.html's
// <head> applies them before first paint (keep the two in step). Nothing runs at import time.

export const TEXT_SIZE_KEY = 'dispatch-text-size';
export const MOTION_KEY = 'dispatch-motion';
export const TEXT_SIZES = ['standard', 'large', 'larger'];
export const MOTIONS = ['device', 'reduce'];

const store = () => { try { return globalThis.localStorage || null; } catch { return null; } };
const root = (doc) => (doc || globalThis.document).documentElement;

export function textSize() {
  const v = store()?.getItem(TEXT_SIZE_KEY);
  return TEXT_SIZES.includes(v) ? v : 'standard';
}

export function motion() {
  return store()?.getItem(MOTION_KEY) === 'reduce' ? 'reduce' : 'device';
}

/** Stamp both attributes from storage (or the values given). */
export function applyDisplayPrefs(doc, { size = textSize(), move = motion() } = {}) {
  const html = root(doc);
  if (size === 'standard') html.removeAttribute('data-text-size'); else html.setAttribute('data-text-size', size);
  if (move === 'reduce') html.setAttribute('data-motion', 'reduce'); else html.removeAttribute('data-motion');
}

export function setTextSize(v, doc) {
  const size = TEXT_SIZES.includes(v) ? v : 'standard';
  try { if (size === 'standard') store()?.removeItem(TEXT_SIZE_KEY); else store()?.setItem(TEXT_SIZE_KEY, size); } catch { /* private mode */ }
  applyDisplayPrefs(doc, { size, move: motion() });
  return size;
}

export function setMotion(v, doc) {
  const move = v === 'reduce' ? 'reduce' : 'device';
  try { if (move === 'device') store()?.removeItem(MOTION_KEY); else store()?.setItem(MOTION_KEY, move); } catch { /* private mode */ }
  applyDisplayPrefs(doc, { size: textSize(), move });
  return move;
}

/** Less motion, from either the device or this setting (for code that animates in JS). */
export function reducedMotion(doc) {
  if (root(doc).getAttribute('data-motion') === 'reduce') return true;
  try { return matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return false; }
}
