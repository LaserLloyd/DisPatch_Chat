// The bar of bots stands on the left from 600px up, with Settings, Switch profile and Sign out on it:
// nothing of it is behind a drawer or inside the profile button's menu.
//
// How wide the list and the chat are beside it is measured in a browser at 600, 744, 820 and 1023px
// by tests/e2e/ui_fit.py --only tablet.
//
// Run: node --test frontend/tests/tablet-rail.test.js

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const STATIC = join(dirname(fileURLToPath(import.meta.url)), '..', 'static');
const read = (f) => readFileSync(join(STATIC, f), 'utf8');
const CSS = read('app.css');
const MAIN = read('js/main.js');

test('one phone edge: 599px in the stylesheets and in main.js', () => {
  for (const f of ['app.css', 'profiles.css']) {
    assert.doesNotMatch(read(f), /\((?:max|min)-width: 76[89]px\)/, `${f} has no 768/769 layout edge left`);
  }
  assert.match(MAIN, /const PHONE_MQ = '\(max-width: 599px\)';/);
  assert.match(MAIN, /const isMobile = \(\) => window\.matchMedia\(PHONE_MQ\)\.matches;/);
  // the profile menu opens beside the bar; on a phone, where the buttons are a row, over the chip
  assert.match(read('js/signin.js'), /matchMedia\?\.\('\(max-width: 599px\)'\)\.matches \? undefined : 'end'/);
});

test('the bar is a column of the page at every width above the phone', () => {
  assert.match(CSS, /grid-template-columns: var\(--sidebar-width\) var\(--threadlist-width\) 1fr;/);
  assert.doesNotMatch(read('theme.css'), /--sidebar-width: 0/);
  assert.doesNotMatch(CSS, /rail-open|rail-scrim|rail-folded/);
  assert.doesNotMatch(CSS, /#(?:manage-bots|lock-now|switch-profile)[^{,]*\{ display: none; \}/, 'its buttons are not hidden');
});
