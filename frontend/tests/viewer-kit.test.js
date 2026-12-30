// The local viewer's files open in the kit's viewer; its overlay keeps folders and pages.
import test from 'node:test';
import assert from 'node:assert/strict';
import { dom, setupDom, flush } from './helpers/app-test-env.js';
import { loadViewer } from './helpers/kit.js';

const STATS = {
  '~/notes.txt': { kind: 'file', viewer: 'text', name: 'notes.txt', path: '~/notes.txt', size: 5, url: '/local/file/notes.txt', text_ok: true },
  '~/clip.mp4': { kind: 'file', viewer: 'video', name: 'clip.mp4', path: '~/clip.mp4', size: 9, url: '/local/file/clip.mp4' },
  '~/docs': { kind: 'dir', viewer: 'listing', name: 'docs', path: '~/docs' },
};
const LS = { path: '~/docs', parent: null, entries: [{ name: 'clip.mp4', kind: 'file', viewer: 'video', size: 9 }] };

async function app() {
  const env = setupDom('<!doctype html><html lang="en"><head></head><body><div id="app"></div></body></html>', 'http://127.0.0.1:8765/', {});
  env.win.matchMedia = (q) => ({ matches: q.includes('reduce'), addEventListener() {}, removeEventListener() {} });
  env.win.HTMLMediaElement.prototype.play = () => Promise.resolve();
  env.win.HTMLMediaElement.prototype.pause = () => {};
  loadViewer(env.win);
  const viewer = await import('../static/js/viewer.js');
  viewer.installViewerHandlers({
    refuse: () => false,
    api: { stat: async (p) => STATS[p] || STATS[p.replace('~/docs/', '~/')], ls: async () => LS },
  });
  const doc = env.win.document;
  return { ...env, doc, viewer, kit: () => doc.querySelector('dialog.ui-viewer'), overlay: () => doc.querySelector('.lightbox.viewer') };
}

test('a file opened directly is the kit viewer alone; No-Image Mode gets a card', { skip: dom.skip }, async () => {
  const { viewer, kit, overlay, win } = await app();
  await viewer.openViewer({ path: '~/clip.mp4' });
  assert.ok(kit(), 'the kit viewer is open');
  assert.equal(overlay(), null, 'no overlay behind it');
  assert.ok(kit().querySelector('video.ui-viewer-media'));
  viewer.closeViewer();
  assert.equal(kit(), null);
  const card = viewer.kitItem(STATS['~/clip.mp4'], { nim: true });
  assert.equal(card.type, 'file');
  assert.ok(card.note, 'the card says why');
  assert.equal(viewer.kitItem({ ...STATS['~/notes.txt'], text_ok: false }).type, 'file');
  assert.equal(typeof viewer.kitItem(STATS['~/notes.txt']).render, 'function');
  await flush();
  win.close();
});

test('a file opened from a folder lies on top of it, and closing the viewer closes both', { skip: dom.skip }, async () => {
  const { viewer, kit, overlay, doc, win } = await app();
  await viewer.openViewer({ path: '~/docs' });
  await flush();
  assert.ok(overlay(), 'the folder is in the overlay');
  doc.querySelector('.viewer-entry').click();
  await flush();
  assert.ok(kit(), 'the file is in the kit viewer');
  assert.ok(doc.querySelector('.viewer-entry'), 'the folder is still under it');
  kit().querySelector('.ui-viewer-close').click();
  await flush();
  assert.ok(overlay() && doc.querySelector('.viewer-entry'), 'back to the folder');
  doc.querySelector('.viewer-entry').click();
  await flush();
  viewer.closeViewer();
  assert.equal(kit(), null);
  assert.equal(overlay(), null);
  await new Promise((r) => setTimeout(r, 50));
  win.close();
});
