// S8 slice 3: DisPatch's text follows the reader's text size.
//
// Every font-size and line-height the app writes is in rem (or em, %, a token), never px, so
// the in-app Text size setting (html font-size, js/display-prefs.js) and the browser's or
// phone's own text size scale all of it. At the default 16px root a rem value draws exactly the
// px it replaced (N px = N/16 rem).
//
// Run: node --test frontend/tests/type-scale.test.js

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const STATIC = join(dirname(fileURLToPath(import.meta.url)), '..', 'static');
const SHEETS = ['theme.css', 'app.css', 'dashboard.css', 'tasks.css', 'w5.css', 'profiles.css', 'settings.css', 'image-viewer.css', 'portal.css', '../../apps/imagestudio/static/studio.css'];

test('no app stylesheet sets a font-size or line-height in px', () => {
  for (const f of SHEETS) {
    const css = readFileSync(join(STATIC, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const px = [...css.matchAll(/\b(font-size|line-height)\s*:\s*[^;}]*?\b\d+(?:\.\d+)?px\b/g)].map((m) => m[0]);
    assert.deepEqual(px, [], `${f}: ${px.length} px text sizes, e.g. ${px.slice(0, 3).join(' | ')}`);
  }
});

test('the root keeps the reader\'s size: <html> sets no font-size of its own except the Text size steps', () => {
  const app = readFileSync(join(STATIC, 'app.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  for (const m of app.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const sels = m[1].trim().split(/\s*,\s*/);
    if (!sels.some((x) => /^(html|:root)$/.test(x.trim()))) continue;
    assert.doesNotMatch(m[2], /font-size/, `"${m[1].trim()}" sets the root font-size, so a rem would not be the reader's size`);
  }
  assert.match(readFileSync(join(STATIC, 'theme.css'), 'utf8'), /html\[data-text-size="large"\] \{ font-size: 112\.5%; \}/);
});
