// The save bar helper (static/js/save-bar.js) on the kit's `UIComponents.saveBar`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadKit } from './helpers/kit.js';

const jsdom = await import('jsdom').catch(() => null);
const skip = jsdom ? false : 'jsdom is not installed';
const tick = () => new Promise((ok) => setTimeout(ok, 0));

test('save bar: appears on a change, saves once, a rejection keeps the values, Discard restores', { skip }, async () => {
  const win = new jsdom.JSDOM('<!doctype html><body><form><input id="n" value="Atlas"></form></body>').window;
  globalThis.window = win;
  globalThis.document = win.document;
  loadKit(win);
  const { saveBarFor } = await import('../static/js/save-bar.js?v=1');
  const form = win.document.querySelector('form');
  const input = form.querySelector('#n');
  let calls = 0;
  let refuse = true;
  const bar = saveBarFor(form, { onSave: async () => { calls += 1; if (refuse) throw new Error('That name is taken.'); } });
  const press = async (sel) => { bar.node.querySelector(sel).click(); await tick(); await tick(); };
  const type = (v) => { input.value = v; input.dispatchEvent(new win.Event('input', { bubbles: true })); };

  assert.equal(bar.node.hidden, true);
  type('Juniper');
  assert.equal(bar.node.hidden, false);

  await press('[data-ui-save]');
  assert.equal(calls, 1);
  assert.equal(bar.node.querySelector('.ui-savebar__text').textContent, 'That name is taken.');
  assert.equal(input.value, 'Juniper');
  assert.equal(bar.node.hidden, false);

  await press('[data-ui-discard]');
  assert.equal(input.value, 'Atlas');
  assert.equal(bar.node.hidden, true);

  refuse = false;
  type('Poet');
  await press('[data-ui-save]');
  assert.equal(calls, 2);
  assert.equal(bar.node.hidden, true);
  assert.equal(input.value, 'Poet');
});
