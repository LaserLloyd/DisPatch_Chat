// 4.0 chat-first profiles, the app shell (WP-FE-CORE): no Restricted/decoy tier left in the
// shell, the sign-in / lock-target flow, the rail's Mine / Household groups, per-profile menu
// placements, and the wizard's People step.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const read = (f) => readFileSync(join(HERE, '..', 'static', f), 'utf8');
const MAIN = read('js/main.js');

const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => { store.set(k, String(v)); },
  removeItem: (k) => { store.delete(k); },
};

test('no decoy / Restricted / device-binding / companions code is left in the shell modules', () => {
  const gone = /state\.decoy|auth\.decoy|\bgoSafe\b|anonymousAccess|anonymous_access|openCompanions|renderCompanions|bindDevice|bindableProfiles|openRestrictedPanel|paintAccessNotice|hiddenHere|hide_unlocked|\.safe\b/;
  for (const f of ['js/main.js', 'js/signin.js', 'js/profiles.js', 'js/api.js', 'js/menubots.js', 'js/wizard.js', 'js/nim.js']) {
    const m = gone.exec(read(f).replace(/\/\/[^\n]*/g, ''));
    assert.equal(m, null, `${f} still mentions ${m && m[0]}`);
  }
  // 4.0 has no budgets of any kind: no per-profile budget form, no agent per-profile budgets.
  for (const f of ['js/main.js', 'js/signin.js', 'js/api.js', 'js/profiles.js', 'js/people.js', 'js/people-perms.js', 'js/agents.js', 'js/tasks.js']) {
    assert.doesNotMatch(read(f), /time_limit|quiet_hours|budgetsToForm|formToBudgets|EMPTY_BUDGET_FORM|profile-budgets|ProfileBudget|budgets:/, f);
  }
  const html = read('index.html');
  for (const id of ['unlock-btn', 'drop-btn', 'companions-backdrop', 'drop-backdrop', 'access-notice']) {
    assert.ok(!html.includes(`id="${id}"`), `${id} left with its screen`);
  }
});

test('a page load whose first status check failed still ends on the split lock screen when a session is held', () => {
  // A phone's cold start: the radio or VPN is not up, the first check fails, the page starts as "nobody" and
  // authRecheckSoon() gets the real answer a few seconds later. It must take the same path as the boot.
  const fn = MAIN.slice(MAIN.indexOf('function authRecheckSoon('), MAIN.indexOf('async function refreshAuthAndBoot('));
  const split = fn.indexOf('if (state.auth.resumable && !state.auth.signedIn) {');
  assert.ok(split > 0, 'authRecheckSoon looks at resumable');
  assert.ok(split < fn.indexOf('if (gateActive()) { showSignInScreen({ gate: true }); return; }'), 'before the gate repaint');
  const body = fn.slice(split, fn.indexOf('if (gateActive()) { showSignInScreen({ gate: true }); return; }'));
  assert.match(body, /forgetHeldTraces\(\);/);
  assert.match(body, /if \(gateActive\(\)\) \{ closeAllOverlays\(\); dismissBootVeil\(\); showLockSplit\(\); return; \}/);
  assert.match(body, /await reboot\(\);\s*showLockSplit\(\);\s*return;/);
});

test('lock lands on the lock target: sign out, re-read the status, reboot (gate or shared landing)', () => {
  const fn = MAIN.slice(MAIN.indexOf('async function lockToTarget('), MAIN.indexOf('async function lockNow('));
  // 4.4: the lock HOLDS the session (resumable), it does not end it; an idle lock asks first.
  assert.match(fn, /await authPost\('\/api\/auth\/lock', \{ reason: reason \|\| 'manual' \}\)/);
  assert.match(fn, /if \(r\.ok && r\.body && r\.body\.ok === false && r\.body\.active\) \{/);
  assert.match(fn, /forgetHeldTraces\(\);/);
  assert.match(fn, /if \(state\.auth\.resumable && showLockSplit\(\)\) return;/);
  assert.match(fn, /refreshAuthQuiet\(\)/);
  assert.match(fn, /await reboot\(\);/);
  assert.doesNotMatch(fn, /api\.lock\(/);
  assert.match(fn, /if \(!await refreshAuthQuiet\(\)\) \{ state\.auth\.signedIn = false; state\.auth\.profile = null; \}/, 'fail closed when the status cannot be read');
  assert.match(MAIN, /const gateActive = \(\) => !!\(state\.auth\.claimed && !state\.auth\.signedIn && !state\.auth\.profile\);/);
  assert.match(MAIN, /if \(gateActive\(\)\) \{ enterGate\(\); return; \}\s+\/\/ Otherwise the app starts/);
});

test('a hello for a different profile re-reads the status; it never signs anybody out', () => {
  assert.match(MAIN, /sockProfile !== pageProfile\) \{ reconcileIdentity\(\); break; \}/);
  const fn = MAIN.slice(MAIN.indexOf('async function reconcileIdentity('), MAIN.indexOf('async function lockToTarget('));
  assert.doesNotMatch(fn, /api\.lock/);
});

test('the wizard tells the app when the first Admin exists', () => {
  assert.match(MAIN, /onAccountCreated: async \(\) => \{ await refreshAuthQuiet\(\)/);
  assert.match(read('js/wizard.js'), /ctx\.onAccountCreated/);
});

test('the rail draws Mine and Household groups from visibleBots()', () => {
  assert.match(MAIN, /const g = railGroups\(state\.bots\);\s+return \[\.\.\.g\.mine, \.\.\.g\.household\];/);
  assert.match(MAIN, /const showGroups = hasHousehold && \(hasMine \|\| offerMake\);/);
  assert.match(MAIN, /draggable: railDragAllowed\(bot, railAuth\(\)\) \? 'true' : 'false'/);   // 4.3 (F1b): every signed-in profile orders its own bots
});

test('menu placements are kept per profile in the one storage key, and never pruned by another profile', async () => {
  store.clear();
  const M = await import('../static/js/menubots.js');
  M.setMenuScope('ada');
  M.toggleMenuBot('a'); M.toggleMenuBot('b');
  M.setMenuScope('uma');
  assert.deepEqual([...M.menuBotIds()], [], "Uma starts with none of Ada's");
  M.toggleMenuBot('c');
  M.pruneMenuBots(['c']);                       // Uma's roster: only c
  M.setMenuScope('ada');
  assert.deepEqual([...M.menuBotIds()].sort(), ['a', 'b'], "Uma's roster never prunes Ada's placements");
  M.pruneMenuBots([]);                          // roster not arrived yet: nothing is dropped
  assert.equal(M.menuBotIds().size, 2);
  assert.deepEqual(Object.keys(JSON.parse(store.get('dispatch-menu-bots'))).sort(), ['ada', 'uma']);
  store.set('dispatch-menu-bots', JSON.stringify(['x']));   // the pre-4.0 shape: a plain list
  assert.deepEqual([...M.menuBotIds()], ['x']);
});

test('the wizard People step builds User and Basic rows, with an optional PIN', async () => {
  const W = await import('../static/js/wizard.js');
  assert.deepEqual(W.familyPayload([{ role: 'user', name: ' A ', pin: '1234' }, { role: 'basic', name: 'B', pin: '' }, { role: 'user', name: ' ', pin: '' }]),
    { people: [{ name: 'A', role: 'user', pin: '1234' }, { name: 'B', role: 'basic' }] });
  const src = read('js/wizard.js');
  assert.doesNotMatch(src.replaceAll('people.remember_device_days', ''), /member|restricted|animals|assistants/);
});

test('INT-2 wiring: My bots tab and the chat-menu copy item are wired; the profile switch sits on the bar', async () => {
  assert.match(MAIN, /import \{ initMyBots, copyMenuItem \} from '\.\/my-bots\.js\?v=\d+';/);
  assert.match(MAIN, /function syncMyBotsTab\(\) \{\s+const b = document\.getElementById\('stab-characters'\);\s+[\s\S]{0,200}const ok = charactersSectionAllowed\(sessionCan\);\s+if \(b\) b\.classList\.toggle\('hidden', !ok\);/);
  assert.match(MAIN, /syncVoiceTab\(\);\s+syncMyBotsTab\(\);/);
  assert.match(MAIN, /const item = copyMenuItem\(bot, \{ state, toast \}, \{/);
  assert.match(MAIN, /if \(!dom\['thread-menu'\]\.hidden\) paintCopyMenuItem\(\);/);
  const { DEFAULT_MENU, defaultLayout } = await import('../static/js/railmenu.js');
  assert.ok(!DEFAULT_MENU.includes('profile-chip'));
  assert.equal(defaultLayout().rail[0], 'profile-chip');
});

test('INT-2: the Account privacy text says chats and files are private to their profile', () => {
  const en = JSON.parse(read('locales/en.json'));
  assert.match(en.host_notice.chats_body, /other profiles, Admins included, can't open it/);
  assert.match(en.host_notice.chats_body, /shared DisPatch profile/);
  assert.match(en.host_notice.files_body, /Other profiles can't open them/);
  assert.doesNotMatch(en.host_notice.chats_body + en.host_notice.files_body, /not private|Restricted|Member|Owner/);
});
