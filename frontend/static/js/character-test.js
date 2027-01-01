// "Test" on a talking character: everything it can do, one thing at a time, on a page of its own.
// checksOf() makes the list from the character's file and nothing else, so what a file brings is in
// the test by itself. A result joins what the file has with what the stage reports while it plays;
// the stage reports nothing about soft parts and sizes, so those are for the eye. Nothing is changed.
import { t } from './i18n.js?v=5';
import { el } from './util.js?v=25';
import { facesOf, inRound, mouthOf, narrowOf, pause, shownAs, speak } from './character-kit.js?v=4';

const MOUTHS = ['open', 'wide', 'round', 'teeth', 'small', 'smile', 'frown'];     // what the stage can be told to show
const LOOKS = ['happy', 'laugh', 'surprised', 'sad', 'angry'];
const STATES = ['listening', 'thinking', 'talking'];
const PLACES = ['dock', 'phone', 'voice'];

const plays = (why) => ({ state: 'plays', why });
const eye = (why) => ({ state: 'look', why });
const none = (why) => ({ state: 'none', why });
const told = (seen, why) => (seen ? plays(why) : { state: 'failed', why: 'silent' });

/**
 * The checks of a character: `{ key, what?, run({ bot, go, seen, say, place, mute }) }`. `go(ms)` lets it play
 * and collects what the stage reports in `seen`; run() resolves with `{ state, why }`. `what`: a name to show.
 */
export function checksOf(rig) {
  const [face = {}] = facesOf(rig);
  const { takes = {}, strips = {}, soft = [] } = face;
  const mouth = mouthOf(rig) || { how: 'own' };
  const list = [];
  const add = (key, run, what) => list.push({ key, run, what });
  const missing = (why) => async ({ go }) => { await go(600); return none(why); };
  const most = (seen, channel) => seen.ch[channel] || 0;

  add('rest', async ({ go, seen }) => {
    await go(8000, () => seen.ch.lids > 0.8 && seen.ch.breath > 0.3);
    if (!(most(seen, 'breath') > 0.3)) return told(false);
    if (facesOf(rig).length && !face.eyes?.length) return plays('no_eyes');
    return seen.ch.lids > 0.8 ? plays() : { state: 'failed', why: 'no_blink' };
  });
  add('eyes', facesOf(rig).length && !face.eyes?.length ? missing('no_eyes') : async ({ bot, go, seen }) => {
    for (const at of [[-1, 0], [1, 0], [0, -1], [0, 1]]) { bot.look(...at); await go(700); }
    bot.look(null);
    return told(most(seen, 'eyes.x') > 0.5);
  });

  // ---- the mouth
  const show = (name) => async ({ bot, go, seen }) => {
    for (let i = 0; i < 12; i += 1) { bot.viseme(name); await go(100); }
    bot.stop();
    return told(seen.mouths.has(name));
  };
  if (mouth.how === 'drawn') {
    const drawn = new Set([...Object.keys(takes.mouth || {}), ...Object.keys(strips.mouth?.keys || {})]);
    for (const name of MOUTHS) if (drawn.has(name) || MOUTHS.indexOf(name) < 4) add('mouth', drawn.has(name) ? show(name) : missing('no_mouth_picture'), name);
  } else if (mouth.how === 'bent') {
    add('bent', async (on) => ({ ...(await show('open')(on)), why: on.seen.mouths.has('open') ? 'bent' : 'silent' }));
  } else if (mouth.how !== 'own') add('bent', missing(mouth.how === 'still' ? 'still' : 'no_mouth'));
  add('talk', async ({ go, seen, say }) => {
    const sound = await say(go);
    if (mouth.how === 'still' || mouth.how === 'none') return none(mouth.how === 'still' ? 'still' : 'no_mouth');
    return told(seen.mouths.size > 2, sound ? undefined : 'no_sound');
  });

  // ---- faces and the head
  const drawnLook = (name) => !!(takes.looks?.[name] || strips[name] || (name === 'laugh' && strips.happy));
  for (const name of new Set([...LOOKS, ...Object.keys(takes.looks || {})])) {
    add('face', async ({ bot, go, seen }) => {
      if (name === 'laugh') bot.react('laugh'); else bot.mood(name);
      await go(2200);
      if (name !== 'laugh') bot.mood('neutral');
      return told(seen.moods.has(name === 'laugh' ? 'happy' : name), drawnLook(name) || !facesOf(rig).length ? undefined : 'bent_face');
    }, name);
  }
  for (const [name, x] of [['left', -1], ['right', 1]]) {
    add('turn', async ({ bot, go, seen }) => {
      const around = bot.supports().channels.includes('head.around');
      bot.look(x, 0);
      if (!around) bot.play('shake');
      await go(1600);
      bot.look(null);
      return told(most(seen, around ? 'head.around' : 'head.turn') > 0.1, strips.turn || takes.turns?.[name] || !facesOf(rig).length ? undefined : 'no_turned');
    }, name);
  }
  add('nod', async ({ bot, go, seen }) => { bot.play('nod'); await go(1000); return told(most(seen, 'head.nod') > 0.3); });
  for (const state of STATES) {
    add(`ring_${state}`, async ({ bot, go }) => { bot.state(state); await go(1500); const now = bot.now.state; bot.state('auto'); return told(now === state); });
  }

  add('ring_muted', async ({ go, mute }) => { mute(true); await go(1500); mute(false); return eye(); });

  // ---- what moves by its own weight, and every other part
  const hop = async ({ bot, go }) => { for (let i = 0; i < 2; i += 1) { bot.play('hop'); await go(1100); } return eye(); };
  const offset = rig.parts.flatMap((p) => (p.arts ? Object.values(p.arts) : [p.art])).find((a) => a?.face === face)?.at || [0, 0];
  for (const part of soft) {
    const what = part.name || part.kind;
    if (part.cloth) { add('cloth', hop, what); continue; }
    add('soft_hop', hop, what);
    add('soft_talk', async ({ go, say }) => { await say(go); return eye(); }, what);
    add('soft_poke', async ({ bot, go }) => {
      const [x, y] = offset;
      const hit = new Set();
      for (let i = 0; i < 3; i += 1) { for (const on of bot.touch('poke', { at: [x + part.at[0], y + part.at[1]] })) hit.add(on); await go(900); }
      return hit.size ? { state: 'plays', why: 'poked', hit: [...hit] } : told(false);
    }, what);
  }
  if (!soft.length && facesOf(rig).length) add('soft', missing('no_soft'));
  const known = new Set(soft.map((s) => s.name));
  for (const part of rig.parts) {
    const art = part.art || Object.values(part.arts || {})[0];
    if (facesOf(rig).length && !art?.face && !known.has(part.id)) add('part', hop, part.id);
  }
  for (const where of PLACES) add(`place_${where}`, async ({ go, place }) => { await place(where); await go(2000); return eye(); });
  return list;
}

const nameOf = ({ what }) => {
  if (!what) return '';
  const word = MOUTHS.concat(LOOKS, 'left', 'right').includes(what) ? t(`rig.maker.face_${what}`) : /^(chest|top)$/.test(what) ? t('rig.test_chest') : /^(chest|worn)-[12]$/.test(what) ? t('rig.test_half', { n: what.slice(-1) }) : what;
  return word;
};
const titleOf = (check) => t(`rig.check_${check.key}`, { what: nameOf(check) });

/** The page. `got` = what characterFor() gave; `done` resolves with null when it is left. */
export function openTest({ host, row, got, sample = null, ui }) {
  const checks = checksOf(got.stored || got.rig);
  const results = new Map();
  let at = -1;
  let running = null;
  let dead = false;
  let resolve;
  const done = new Promise((ok) => { resolve = ok; });

  const button = (name, text, onclick, more = '') => el('button', { type: 'button', class: `ui-btn ${more} cp-test-${name}`, text, onclick });
  const heading = el('h4', { class: 'set-card-title cp-rig-heading', tabindex: '-1', text: t('rig.test_title', { name: row.name }) });
  const place = el('div', { class: 'cp-rig-place' });
  const narrow = (view) => place.style.setProperty('--dp-narrow', String(narrowOf(got.rig, view)));
  narrow(got.view);
  const holder = el('div', { class: 'cp-rig-stage cp-test-stage', 'aria-hidden': 'true' }, [place]);
  const now = el('p', { class: 'cp-test-now', role: 'status', text: t('rig.test_hint') });
  const all = button('all', t('rig.test_all'), () => (running ? halt() : run(checks.map((_, i) => i))), 'ui-btn--primary');
  const before = button('before', t('rig.test_before'), () => run([at - 1]));
  const again = button('again', t('rig.test_again'), () => run([at]));
  const next = button('next', t('rig.test_next'), () => run([at + 1]));
  const sum = el('div', { class: 'cp-test-sum', role: 'status', hidden: 'hidden' });
  const rows = checks.map((check, i) => {
    const result = el('span', { class: 'cp-test-result' });
    const item = el('li', { class: 'cp-test-row' }, [
      el('button', { type: 'button', class: 'ui-btn ui-btn--ghost cp-test-name', text: titleOf(check), onclick: () => run([i]) }), result]);
    return { item, result };
  });
  const top = el('div', { class: 'cp-test-top' }, [holder, now, el('div', { class: 'set-actions' }, [all, before, again, next])]);
  host.replaceChildren(el('div', { class: 'cp-rig-page cp-test' }, [
    el('div', {}, [button('back', t('common.back'), () => finish(), 'ui-btn--ghost')]), heading,
    top,
    el('div', { class: 'cp-test-said' }, [sum, el('ol', { class: 'cp-test-list' }, rows.map((r) => r.item))])]));
  try { heading.focus(); } catch { /* ignore */ }

  const bot = ui.stage(place, { avatar: got.rig, name: row.name, personality: { sleep: false }, ...shownAs(got.view) });
  const faults = [];
  bot.on('error', ({ word }) => faults.push(word));

  function controls() {
    before.disabled = at < 1;
    again.disabled = at < 0;
    next.disabled = at >= checks.length - 1;
    all.textContent = t(running ? 'rig.preview_stop' : 'rig.test_all');
  }
  const reason = ({ why, word, hit }) => (word ? t('rig.why_fault', { why: word }) : why ? t(`rig.why_${why}`, { what: (hit || []).map((w) => nameOf({ what: w })).join(', ') }) : '');
  function paint(i) {
    const got2 = results.get(i);
    const { item, result } = rows[i];
    item.toggleAttribute('aria-current', i === at);
    item.dataset.state = got2 ? got2.state : '';
    result.textContent = got2 ? [t(`rig.result_${got2.state}`), reason(got2)].filter(Boolean).join('. ') : '';
  }
  function summary() {
    const of = (state) => checks.filter((_, i) => results.get(i)?.state === state);
    const line = (state) => { const some = of(state); return some.length ? el('p', { text: t(`rig.sum_${state}`, { count: some.length, what: some.map(titleOf).join(' · ') }) }) : null; };
    sum.replaceChildren(...['failed', 'none', 'look', 'plays'].map(line).filter(Boolean));
    const first = sum.hidden;
    sum.hidden = results.size < checks.length;
    if (!first || sum.hidden) return;
    const over = window.innerWidth < 1024 ? top.offsetHeight : 0;   // on a phone the character stays above the list
    sum.style.setProperty('--cp-test-top', `${over}px`);
    sum.scrollIntoView({ block: 'start' });
  }

  /** Shows it as it stands in one of its places; '' = large, for the other checks. */
  async function stand(where) {
    const was = holder.dataset.place || '';
    if (where === was) return;
    if (where) holder.dataset.place = where; else delete holder.dataset.place;
    if (where !== 'voice' && was !== 'voice') return;
    const view = where === 'voice' ? inRound(got.rig, got.view) : got.view;
    narrow(where === 'voice' ? 'round' : view);
    await bot.view(view);
  }

  /** One check: what the stage reports is asked for 20 times a second while it plays. */
  async function one(check, signal, ctx) {
    const seen = { ch: {}, mouths: new Set(), moods: new Set() };
    const look = () => {
      for (const [k, v] of Object.entries(bot.step(0).ch || {})) seen.ch[k] = Math.max(seen.ch[k] || 0, Math.abs(v));
      seen.mouths.add(bot.now.mouth);
      seen.moods.add(bot.now.mood);
    };
    const go = async (ms, enough = () => false) => {
      for (let left = ms; left > 0 && !signal.aborted && !enough(); left -= 50) { await pause(50, signal); look(); }
    };
    const say = async () => {
      const line = t('rig.sample_line');
      const sound = sample ? await sample(line, signal).catch((e) => { if (!signal.aborted) console.warn(`[character] no voice for the test: ${e.message}`); return null; }) : null;
      const timer = setInterval(look, 50);
      try { if (!signal.aborted) await speak({ ui, bot, line, sound, ctx, signal }); } finally { clearInterval(timer); }
      return !!sound;
    };
    faults.length = 0;
    bot.stop();
    bot.mood('neutral');
    bot.look(null);
    bot.state('auto');
    await stand('');
    holder.removeAttribute('data-muted');
    try {
      const result = await check.run({ bot, go, seen, say, place: stand, mute: (on) => holder.toggleAttribute('data-muted', on) });
      const fault = bot.problem?.word || faults[0];
      return fault ? { state: 'failed', word: fault } : result;
    } catch (e) {
      return { state: 'failed', word: e.message };
    }
  }

  function halt() {
    if (running) running.abort();
    running = null;
    if (!dead) { bot.stop(); bot.mood('neutral'); bot.look(null); bot.state('auto'); controls(); }
  }
  async function run(which) {
    halt();
    const mine = running = new AbortController();
    const ctx = sample ? ui.stage.sums.audioContext() : null;      // inside the press, so that sound is allowed
    if (ctx) ctx.resume().catch(() => {});
    if (bot.ready) await bot.ready;
    for (const i of which) {
      if (mine.signal.aborted) return;
      const was = at;
      at = i;
      results.delete(i);
      if (was >= 0) paint(was);
      paint(i);
      controls();
      now.textContent = `${i + 1} / ${checks.length}: ${titleOf(checks[i])}`;
      const result = await one(checks[i], mine.signal, ctx);
      if (mine.signal.aborted) return;
      results.set(i, result);
      paint(i);
      now.textContent = `${titleOf(checks[i])}: ${rows[i].result.textContent}`;
      if (which.length > 1) await pause(500, mine.signal);
    }
    if (mine.signal.aborted) return;
    halt();
    summary();
  }
  function finish() {
    if (dead) return;
    dead = true;
    halt();
    try { bot.destroy(); } catch { /* already gone */ }
    host.replaceChildren();
    resolve(null);
  }
  controls();
  return { done, destroy: finish };
}
