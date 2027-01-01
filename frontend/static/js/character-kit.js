// What DisPatch does to a talking character beyond drawing it: how it speaks, how much of it shows,
// and playing it through. All of it that knows the inside of a character file (the kit's
// docs/RIGS.md and maker.adjust.md) is here.

/** The faces of a character that are one bent picture. */
export const facesOf = (rig) => ((rig && rig.parts) || []).flatMap((p) => (p.arts ? Object.values(p.arts) : [p.art]))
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
  if (next.maker?.set) Object.assign(next.maker.set, { bends: how === 'bent', shut: how === 'still' });      // the maker's own word for the same choice
  return next;
}

// ------------------------------------------------------------------ how much of it shows

/**
 * How much of a stored character shows: a name of the kit's views ('face', 'shoulders', 'waist',
 * 'whole'), or '' for what the file itself says. It is kept in the file as `view`.
 */
export const viewOf = (stored) => (stored && (stored.view || (stored.shape === 'full' ? 'whole' : ''))) || '';

/** The stage's options for a character that shows as `viewOf()` says. */
export const shownAs = (view) => (view ? { view } : {});

/** A tall whole picture is drawn narrower, so that it is no higher than a circle in the same place: 0 to 1. One whose frame was set by hand is a square. */
export const narrowOf = (rig, view) => ((view || viewOf(rig)) === 'whole' && rig.size && !rig.views?.whole ? Math.min(1, rig.size[0] / rig.size[1]) : 1);

/**
 * The place of the circle that a voice chat shows, whose ring is always round (the Voice add-on's
 * own drive-stage.js, inRound): 'whole' is the widest circle of the picture, and it and 'waist' have the head and the chest in it.
 */
export function inRound(rig, view) {
  if (view !== 'whole' && view !== 'waist') return view;
  const own = rig.views?.[view];                      // its frame was set by hand in the maker
  if (own) return { x: own.x, y: own.y, w: own.w };
  const [w, h] = rig.size;
  const art = rig.parts.flatMap((p) => (p.arts ? Object.values(p.arts) : [p.art])).find((a) => a?.face?.head);
  const side = Math.min(w, h);
  if (!art) return view === 'whole' ? { x: w / 2, y: h / 2, w: side } : view;
  const { head } = art.face;
  const [left, top] = art.at || [0, 0];
  const tall = Math.max(head.w, head.h);
  const across = view === 'whole' ? side : Math.min(side, tall * 5.2);
  const inside = (at, size) => Math.max(across / 2, Math.min(size - across / 2, at));
  const low = Math.max(0, Math.min(tall * 1.5, across / 2 - tall * 0.8));
  return { x: inside(left + head.x, w), y: inside(top + head.y + low, h), w: across };
}

/** The same character showing that much, also when the maker opens it. */
export function withView(stored, name) {
  const next = { ...stored, view: name };
  if (stored.maker) next.maker = { ...stored.maker, view: { ...stored.maker.view, name } };
  return next;
}

/** What the maker hands over, with the view that was chosen in it. */
export function fromMaker(rig) {
  const { view, ...rest } = rig;
  const name = rig.maker?.view?.name || '';
  return name ? { ...rest, view: name } : rest;
}

/** A stored character for the maker: one from before the maker kept its own notes gets the chosen view told. */
export const forMaker = (stored) => (stored.maker || !viewOf(stored) ? stored
  : { ...stored, maker: { version: 1, view: { name: viewOf(stored) } } });

// ------------------------------------------------------------------ playing it through

export const pause = (ms, signal) => new Promise((ok) => {
  const end = () => { clearTimeout(timer); ok(); };
  const timer = setTimeout(end, ms);
  signal.addEventListener('abort', end, { once: true });
});

/** It says `line`: in `sound` (a Blob) where there is one, else without, its mouth moving either way. */
export async function speak({ ui, bot, line, sound, ctx, signal }) {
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
