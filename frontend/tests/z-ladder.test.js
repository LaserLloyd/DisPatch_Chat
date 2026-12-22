// S8 slice 3: one z-index ladder.
//
// DisPatch's stacking order lived as 21 loose numbers across four stylesheets (a menu at 60,
// a toast at 350, the lock screen at 400 ...), so a new layer meant reading all of them to
// guess a number. The ladder is named once in theme.css (--dp-z-*, DisPatch's own tokens; the
// ThemeForge components keep their own --z-* scale) and every stacking rule above the local
// 0-9 range reads it. The values are the ones that were there, so nothing moves.
//
// Run: node --test frontend/tests/z-ladder.test.js

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const STATIC = join(dirname(fileURLToPath(import.meta.url)), '..', 'static');
const read = (rel) => readFileSync(join(STATIC, rel), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const LADDER = ['raised', 'window', 'menu', 'menu-top', 'nav', 'sheet', 'modal', 'overlay', 'card', 'popover', 'toast', 'lock', 'veil', 'wizard'];

test('theme.css names the ladder, bottom to top', () => {
  const theme = read('theme.css');
  const vals = LADDER.map((n) => {
    const m = new RegExp(`--dp-z-${n}:\\s*(\\d+);`).exec(theme);
    assert.ok(m, `--dp-z-${n}`);
    return Number(m[1]);
  });
  assert.deepEqual([...vals].sort((a, b) => a - b), vals, 'each step above the one before');
});

test('no app stylesheet stacks with a loose number above 9', () => {
  for (const f of ['app.css', 'settings.css', 'profiles.css', 'w5.css', 'dashboard.css', 'tasks.css', 'image-viewer.css']) {
    const loose = [...read(f).matchAll(/z-index:\s*(\d+)/g)].map((m) => Number(m[1])).filter((n) => n > 9);
    assert.deepEqual(loose, [], `${f}: ${loose.join(', ')}`);
  }
});
