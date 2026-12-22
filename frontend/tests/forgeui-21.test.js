// ThemeForge 2.1 adoption (2026-12 UI round, stage S8).
//
// Slice 1: the vendored bundle is the version forgeui.json pins, and what 2.1 asks of an
// app is in place: its sprite symbols no longer carry their own stroke width (strict CSP),
// so the app's sprite icons (.rail-icon, not the library's .ui-icon) must get it from the
// app's CSS, or every one of them draws 1px lines.
//
// Run: node --test frontend/tests/forgeui-21.test.js

import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const STATIC = join(HERE, '..', 'static');
const read = (rel) => readFileSync(join(STATIC, rel), 'utf8');
const PIN = join(HERE, '..', '..', 'forgeui.json');   // the repository's; an installed tree has none

test('the vendored bundle is the pinned 2.1', () => {
  if (existsSync(PIN)) assert.equal(JSON.parse(readFileSync(PIN, 'utf8')).version, '2.1');
  assert.match(read('ui-theme/VERSION'), /^ThemeForge 2\.1\.\d+ /);
});

test('sprite icons keep the theme\'s stroke now that the symbols carry none', () => {
  const sprite = read('ui-theme/icons.svg');
  const styled = /<symbol [^>]*style="[^"]*stroke-width/.test(sprite);
  assert.equal(styled, false, 'the symbols carry a stroke again: the app.css rule below may be dropped');
  assert.match(read('app.css'), /\.rail-icon > use \{ stroke-width: var\(--icon-stroke, 2\); \}/,
    'icons.svg symbols have no stroke-width: app.css must give the sprite <use> the theme stroke');
});
