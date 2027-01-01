// What DisPatch does to a talking character beyond drawing it: how it speaks, how much of it shows,
// playing it through, and giving it back to the kit's maker. All of it that knows the inside of a
// character file (the kit's docs/RIGS.md) or works around what the maker cannot do yet is here.

/** The faces of a character that are one bent picture. */
const facesOf = (rig) => ((rig && rig.parts) || []).flatMap((p) => (p.arts ? Object.values(p.arts) : [p.art]))
  .map((a) => a && a.face).filter(Boolean);

// ------------------------------------------------------------------ how it speaks

/** How many pictures of its mouth were drawn. */
const drawnMouths = (face) => face.strips?.mouth?.count || Object.keys(face.takes?.mouth || {}).length;

/** `{ how, count }`: 'drawn', 'bent' (out of its one picture), 'still', 'none' (no mouth is marked); null: not such a character. */
export function mouthOf(rig) {
  const [face] = facesOf(rig);
  if (!face) return null;
  const count = drawnMouths(face);
  if (count) return { how: 'drawn', count };
  if (!face.mouth) return { how: 'none', count };
  return { how: face.speaks === 'still' ? 'still' : 'bent', count };
}

/** The same character with its one picture's mouth moving ('bent') or staying shut ('still'). */
export function withMouth(rig, how) {
  const next = structuredClone(rig);
  for (const face of facesOf(next)) if (face.mouth && !drawnMouths(face)) face.speaks = how;
  return next;
}

// ------------------------------------------------------------------ how much of it shows

/** The stage's option `shape` for a character: 'full' shows all of its picture, in a frame; else a circle. */
export const shapeOf = (stored) => (stored && stored.shape === 'full' ? { shape: 'full' } : {});

/** A tall whole picture is drawn narrower, so that it is no higher than a circle in the same place: 0 to 1. */
export const narrowOf = (rig, shape) => (shape === 'full' && rig.size ? Math.min(1, rig.size[0] / rig.size[1]) : 1);

/** How wide each view is, and how far its middle lies below that of the head, in heights of the head. */
const VIEWS = { face: [1.3, 0], shoulders: [2.1, 0.35], waist: [3.6, 1.1] };
const inside = (at, wide, size) => Math.max(wide / 2, Math.min(size - wide / 2, at));

/**
 * The views this picture can give, nearest first: 'face', 'shoulders', 'waist', 'whole'. A circle
 * is never wider than the picture; one that would show hardly more than the nearer one is left out.
 */
export function viewsOf(rig) {
  const [face] = facesOf(rig);
  const head = face && face.head;
  if (!head || !rig.size) return [];
  const [w, h] = rig.size;
  const room = Math.min(w, h);
  const views = [];
  let last = 0;
  for (const [name, [wide, down]] of Object.entries(VIEWS)) {
    const across = Math.min(room, head.h * wide);
    if (across < last * 1.2) continue;
    last = across;
    views.push({ name, focus: { x: Math.round(inside(head.x, across, w)), y: Math.round(inside(head.y + head.h * down, across, h)), w: Math.round(across), face: 0 } });
  }
  return [...views, { name: 'whole', focus: { x: Math.round(w / 2), y: Math.round(h / 2), w: Math.max(w, h), face: 0 } }];
}

/** Which of them was chosen in Settings; '' = as the maker left it. */
export const viewOf = (stored) => stored.view || (stored.shape === 'full' ? 'whole' : '');

/** The same character showing that much. The choice is kept in the file, beside `shape`. */
export function withView(stored, name) {
  const view = viewsOf(stored).find((v) => v.name === name);
  if (!view) return stored;
  const next = { ...stored, focus: view.focus, view: name };
  delete next.shape;
  return name === 'whole' ? { ...next, shape: 'full' } : next;
}

// ------------------------------------------------------------------ playing it through

const pause = (ms, signal) => new Promise((ok) => {
  const end = () => { clearTimeout(timer); ok(); };
  const timer = setTimeout(end, ms);
  signal.addEventListener('abort', end, { once: true });
});

/** It says `line`: in `sound` (a Blob) where there is one, else without, its mouth moving either way. */
async function speak({ ui, bot, line, sound, ctx, signal }) {
  const { lineSound, loudness, fitted, pacer } = ui.stage.sums;       // as the maker's own "Hear it speak" does it
  if (sound) {
    const got = await lineSound(sound, signal);
    if (signal.aborted) return;
    const plan = pacer({ behind: Infinity });
    const words = fitted(plan.add(line, 0).concat(plan.end(0)), loudness(got.buffer));
    const from = ctx.createBufferSource();
    const out = ctx.createGain();
    from.buffer = got.buffer;
    from.connect(out);
    out.connect(ctx.destination);
    bot.audio(out);
    const t0 = ctx.currentTime;
    bot.say({ words }, () => (ctx.currentTime - t0) * 1000);
    from.start();
    await new Promise((ok) => {
      from.onended = ok;
      signal.addEventListener('abort', () => { from.stop(); ok(); }, { once: true });
    });
    bot.audio(null);
    bot.stop();
    return;
  }
  const words = bot.reply();
  words.push(line);
  words.done();
  for (let waited = 0; waited < 12000 && !signal.aborted; waited += 200) {
    await pause(200, signal);
    if (waited > 600 && bot.now.state !== 'talking') break;
  }
  words.stop();
}

/**
 * Plays a character through as a chat would show it: at rest, talking, turning its head, laughing,
 * surprised, and for one with soft parts moving. `step(name)` says what it does now; `sample(line,
 * signal)` is its voice as a Blob, or null. Called inside the press, so that sound is allowed.
 */
export async function playThrough({ ui, bot, rig, line, sample, step, signal }) {
  const ctx = sample ? ui.stage.sums.audioContext() : null;
  if (ctx) ctx.resume().catch(() => {});
  const voice = sample ? sample(line, signal).catch((e) => { if (!signal.aborted) console.warn(`[character] no voice for the preview: ${e.message}`); return null; }) : null;
  const act = async (name, ms, ...does) => {
    for (const one of does) {
      if (signal.aborted) return;
      step(name);
      one();
      await pause(ms, signal);
    }
  };
  const around = bot.supports().channels.includes('head.around');
  const turn = (x) => () => { bot.look(x, 0); if (!around) bot.play('shake'); };
  const soft = rig.parts.some((p) => /^(chest|top)/.test(p.id)) || facesOf(rig).some((f) => f.soft?.length);
  bot.stop();
  bot.state('auto');
  await act('rest', 1200, () => {});
  if (voice && !signal.aborted) step('voice');
  const sound = voice ? await voice : null;
  if (!signal.aborted) {
    step('talk');
    await speak({ ui, bot, line, sound, ctx, signal });
  }
  await act('turn', 1500, turn(1), turn(-1));
  bot.look(null);
  await act('laugh', 2600, () => bot.react('laugh'));
  await act('surprised', 1900, () => bot.react('surprise'));
  if (soft) await act('move', 1100, () => bot.play('hop'), () => bot.play('hop'));
  bot.look(null);
  bot.stop();
  bot.state('auto');
}

// ------------------------------------------------------------------ back into the maker

const picture = (src) => new Promise((ok, no) => {
  const img = new Image();
  img.onload = () => ok(img);
  img.onerror = () => no(new Error('a picture of the character cannot be read'));
  img.src = src;
});

/**
 * What the kit's maker can be given of a stored character: `{ picture, face, faces: [[name, picture]], lost }`.
 * The maker takes a picture, its marks and drawn faces as whole pictures; each stored face is a piece
 * of one, laid back on it here. `lost`: what it has no way to take.
 */
export async function takeApart(rig) {
  const [w, h] = rig.size;
  const sheet = () => Object.assign(document.createElement('canvas'), { width: w, height: h });
  const img = {};
  for (const [name, src] of Object.entries(rig.images)) img[name] = await picture(src);
  const arts = [...rig.parts].sort((a, b) => (a.z || 0) - (b.z || 0)).map((p) => p.art || p.arts?.rest || Object.values(p.arts || {})[0]).filter((a) => a && img[a.image]);
  const base = sheet();
  for (const a of arts) base.getContext('2d').drawImage(img[a.image], ...a.at);
  const over = (...draw) => {
    const c = sheet();
    const g = c.getContext('2d');
    g.drawImage(base, 0, 0);
    g.drawImage(...draw);
    return c.toDataURL('image/png');
  };
  const face = facesOf(rig)[0];
  const faces = [];
  const { takes = {}, strips = {} } = face;
  for (const group of Object.values(takes)) {
    for (const [name, t] of Object.entries(group || {})) if (t && img[t.image]) faces.push([name, over(img[t.image], ...t.at)]);
  }
  const KEYS = { mouth: ['open', 'wide', 'round', 'teeth', 'ajar', 'soft'], lids: { down: 'shut', half: 'half' }, happy: { happy: 'happy', laugh: 'laugh' } };
  for (const [row, names] of Object.entries(KEYS)) {
    const s = strips[row];
    if (!s || !img[s.sheet]) continue;
    const [cw, ch] = s.cell;
    const across = Math.floor(img[s.sheet].naturalWidth / cw);
    for (const [key, name] of Array.isArray(names) ? names.map((n) => [n, n]) : Object.entries(names)) {
      const n = s.keys[key];
      if (n !== undefined) faces.push([name, over(img[s.sheet], (n % across) * cw, Math.floor(n / across) * ch, cw, ch, ...s.at)]);
    }
  }
  const has = (test) => rig.parts.some((p) => test(String(p.id)));
  const lost = [
    has((id) => /^(chest|top)/.test(id)) && 'chest',
    (face.bones?.length || has((id) => /^(loose|by)-/.test(id))) && 'pieces',
    has((id) => !/^(face|chest|top|loose|by|scene)/.test(id)) && 'extras',
    Object.keys(strips).some((k) => k !== 'turn') && 'smooth',
    strips.turn && 'turns',
  ].filter(Boolean);
  const { head, neck, eyes, mouth } = face;
  return { picture: base.toDataURL('image/png'), face: { head, neck, eyes: eyes || [], mouth: mouth || null }, faces, lost };
}

/** Gives the maker, once its picture is there, the marks and the drawn faces. Resolves with what did not come back. */
export async function bringBack(maker, { face, faces, lost }) {
  // The maker looks for the face by itself first. The marks are known: they are there as soon as its picture is, and again after it has looked.
  let looked = false;
  const ready = Promise.resolve(maker.ready).finally(() => { looked = true; });
  while (!looked && !maker.from) await new Promise((ok) => { setTimeout(ok, 50); });
  if (!looked) maker.face = face;
  await ready;
  maker.face = face;
  let missing = 0;
  for (const [name, src] of faces) {
    let ok = false;
    try { ok = await maker.pieces.own(name, src); } catch { /* counted */ }
    if (!ok) { try { maker.pieces.use(name, true); ok = maker.pieces.pieces.some((x) => x.name === name && x.used); } catch { /* counted */ } }
    if (!ok) missing += 1;
  }
  return { lost, missing };
}
