// The head of the open Settings section: its name, and links to the parts of a long page.
//
// It sits above the scrolling pane, so on a page of six or eight screens (AI & Connections,
// System) every part is one press away and the part being read is marked. The links are read
// from the pane itself: each top-level titled group and drop-down, so a part a module adds
// later gets one without being listed anywhere. A short page shows only its name.
// On a phone the window's own header carries the name, so only the links are drawn.

import { el } from './util.js?v=24';

/** Fewer parts than this need no links. */
export const MIN_PARTS = 4;
/** The page must be at least this many times taller than its window to need them. */
export const MIN_SCREENS = 1.5;

const TOP = '.dev-group, details.settings-sub, details.settings-adv, details.settings-notices';

const ASIDE = '.settings-sub-hint, .settings-sub-warn, .dev-group-hint, .ui-badge, .muted';
/** A title without the hint, warning or badge drawn inside it. */
function nameOf(node) {
  const copy = node.cloneNode(true);
  for (const n of copy.querySelectorAll(ASIDE)) n.remove();
  return copy.textContent.replace(/\s+/g, ' ').trim();
}

/** The parts of a pane that get a link: visible, titled, not inside another part. */
export function partsOf(pane) {
  const out = [];
  if (!pane) return out;
  for (const node of pane.querySelectorAll(TOP)) {
    if (node.hidden || node.closest('[hidden]') || node.classList.contains('hidden')) continue;
    const outer = node.parentElement && node.parentElement.closest(TOP);
    if (outer && pane.contains(outer)) continue;
    const drop = node.tagName === 'DETAILS';
    const title = drop ? node.querySelector('summary') : node.querySelector('.dev-group-title');
    const text = title ? nameOf(title) : '';
    if (!text || (typeof node.getClientRects === 'function' && !node.getClientRects().length)) continue;
    out.push({ node, text, drop });
  }
  return out;
}

/** Which part is being read: the last one whose top has passed `line`; at the very end, the last. */
export function currentPart(tops, line, atEnd = false) {
  if (!tops.length) return -1;
  if (atEnd) return tops.length - 1;
  let at = 0;
  tops.forEach((y, i) => { if (y <= line) at = i; });
  return at;
}

/** Wire the head. Returns { show(pane, labelNode) }; call it on every section change. */
export function mountSettingsHead({ title, toc }) {
  let pane = null;
  let parts = [];
  let seen = '';
  let queued = false;
  let shown = -1;                     // the link the strip was last moved to
  let held = null;                    // the pressed part: marked until the person does something else
  let settleBy = 0;                   // until then the page may still grow under it, and it is brought back
  const DOES = ['wheel', 'touchstart', 'pointerdown', 'keydown'];
  const letGo = () => {
    if (!held) return;
    held = null;
    for (const n of DOES) document.removeEventListener(n, letGo, true);
  };
  const buttons = () => [...toc.children];

  const mark = (i) => buttons().forEach((b, n) => {
    if (n === i) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current');
  });
  const reading = () => {
    if (!pane || toc.hidden || held) return;
    const top = pane.getBoundingClientRect().top;
    const end = pane.scrollTop + pane.clientHeight >= pane.scrollHeight - 4 && pane.scrollTop > 0;
    const i = currentPart(parts.map((p) => p.node.getBoundingClientRect().top - top), 48, end);
    mark(i);
    // Only when another part is being read: a page that repaints itself must not pull the
    // strip back while someone is moving it.
    if (i === shown) return;
    shown = i;
    const b = buttons()[i];
    if (b && toc.scrollWidth > toc.clientWidth) toc.scrollLeft = b.offsetLeft - toc.clientWidth / 2 + b.offsetWidth / 2;
  };
  const bring = (node, always = false) => {
    const y = Math.max(0, node.getBoundingClientRect().top - pane.getBoundingClientRect().top + pane.scrollTop - 12);
    if (always || Math.abs(y - pane.scrollTop) > 1) pane.scrollTo({ top: y });
  };
  const go = (i) => {
    const part = parts[i];
    if (!part || !pane) return;
    if (part.drop) part.node.open = true;
    letGo();
    held = part.node;
    settleBy = Date.now() + 2000;
    for (const n of DOES) document.addEventListener(n, letGo, { capture: true, passive: true });
    mark(i);
    bring(part.node, true);
    // The keyboard goes with the eye: the next Tab continues inside the part.
    const at = part.drop ? part.node.querySelector('summary') : part.node.querySelector('.dev-group-title');
    if (!at) return;
    if (!part.drop) at.tabIndex = -1;
    at.focus({ preventScroll: true });
  };
  const paint = () => {
    queued = false;
    if (!pane) return;
    parts = partsOf(pane);
    const box = toc.parentElement.parentElement;
    if (box) toc.classList.toggle('settings-toc--row', box.clientHeight > 0 && box.clientHeight < 480);   // a short window: one line that scrolls
    const long = parts.length >= MIN_PARTS && pane.scrollHeight > pane.clientHeight * MIN_SCREENS;
    toc.hidden = !long;
    const key = long ? parts.map((p) => p.text).join('\n') : '';
    if (key !== seen) {
      seen = key;
      shown = -1;
      toc.replaceChildren(...(long ? parts.map((p, i) => el('button', {
        type: 'button', class: 'settings-toc-link', text: p.text, onclick: () => go(i),
      })) : []));
    }
    if (held && !pane.contains(held)) letGo();
    if (held) {
      mark(parts.findIndex((p) => p.node === held));
      if (Date.now() < settleBy) bring(held);
    }
    reading();
  };
  const queue = () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(paint);
  };
  const watch = typeof MutationObserver === 'function' ? new MutationObserver(queue) : null;
  if (typeof ResizeObserver === 'function') {
    const size = new ResizeObserver(queue);
    size.observe(toc.parentElement);
    if (toc.parentElement.parentElement) size.observe(toc.parentElement.parentElement);
  }

  return {
    show(next, label) {
      if (title && label) {
        title.textContent = label.textContent;
        const key = label.getAttribute('data-i18n');
        if (key) title.setAttribute('data-i18n', key); else title.removeAttribute('data-i18n');
      }
      if (next !== pane) {
        if (pane) pane.removeEventListener('scroll', reading);
        if (watch) watch.disconnect();
        pane = next || null;
        letGo();
        shown = -1;
        if (pane) {
          pane.addEventListener('scroll', reading, { passive: true });
          if (watch) watch.observe(pane, { childList: true, subtree: true, attributes: true, attributeFilter: ['open', 'hidden', 'class'] });
        }
      }
      queue();
    },
  };
}
