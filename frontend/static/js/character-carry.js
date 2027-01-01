// Editing a stored character without losing what the kit's maker cannot take in yet: a chest and other
// layers, soft parts, pictures between its faces, a head drawn turned. The maker gets the picture, the
// marks and the drawn faces (takeApart() in character-kit.js); what comes back is written into the
// file as it was, so everything else of it stays as it is, to the byte.
//
// This file goes again when the maker takes a whole character back in.

const faceIn = (rig) => {
  for (const p of rig.parts) for (const a of p.arts ? Object.values(p.arts) : [p.art]) if (a?.face) return a;
  return null;
};
const isChest = (p) => /^(chest|top)/.test(String(p.id));
const isPiece = (p) => /^(loose|by)-/.test(String(p.id));
const isFace = (p) => !!faceIn({ parts: [p] });
/** The drawn faces by what they are of, and the strip of pictures between them. */
const GROUPS = {
  mouth: { strip: 'mouth', faces: ['open', 'wide', 'round', 'teeth', 'small', 'smile', 'ajar', 'soft', 'frown'] },
  eyes: { strip: 'lids', faces: ['shut', 'half'] },
  looks: { strip: 'happy', faces: ['happy', 'laugh', 'sad', 'surprised', 'angry'] },
  turns: { strip: 'turn', faces: ['left', 'right'] },
};

const MARKS = ['head', 'neck', 'eyes', 'mouth'];

/** What `stored` has that the maker does not show: 'chest', 'soft', 'pieces', 'extras', 'smooth', 'turns'. */
export function unseenIn(stored) {
  const { face } = faceIn(stored);
  const strips = face.strips || {};
  const has = (test) => stored.parts.some(test);
  return [
    has(isChest) && 'chest',
    face.soft?.length && !has(isChest) && 'soft',      // a chest's own weight is part of it
    (face.bones?.length || has(isPiece)) && 'pieces',
    has((p) => !isFace(p) && !isChest(p) && !isPiece(p)) && 'extras',
    Object.keys(strips).some((k) => k !== 'turn') && 'smooth',
    strips.turn && 'turns',
  ].filter(Boolean);
}

/** The maker as it stands: what a person changes in it from here on is told apart by this. */
export function standing(maker) {
  const pieces = maker.pieces?.pieces || [];
  const drawn = (group) => JSON.stringify(pieces.filter((x) => GROUPS[group].faces.includes(x.name)).map((x) => [x.name, !!x.used, x.picture]));
  const { rig } = maker.made;
  const marks = Object.fromEntries(MARKS.map((k) => [k, JSON.stringify(maker.face?.[k] || null)]));
  return { marks, focus: JSON.stringify(rig.focus), drawn: Object.fromEntries(Object.keys(GROUPS).map((g) => [g, drawn(g)])) };
}

const thumb = async (src) => {
  const img = Object.assign(new Image(), { src });
  await img.decode();
  const c = Object.assign(document.createElement('canvas'), { width: 32, height: 32 });
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(img, 0, 0, 32, 32);
  return { ratio: img.naturalWidth / img.naturalHeight, dots: g.getImageData(0, 0, 32, 32).data };
};

/** Is the picture in the maker still the one it was given (`picture`), its background included? */
export async function samePicture(picture, rig) {
  const [a, b] = await Promise.all([thumb(picture), thumb(rig.images[faceIn(rig).image])]);
  let off = 0;
  for (let i = 0; i < a.dots.length; i += 1) off += Math.abs(a.dots[i] - b.dots[i]);
  return Math.abs(a.ratio - b.ratio) < 0.01 && off / a.dots.length < 4;
}

/** Moves the pictures that `takes` names from `from` into `to`, under a name that is free there. */
function bringPictures(takes, from, to) {
  const out = structuredClone(takes);
  for (const t of Object.values(out)) {
    let name = t.image;
    while (to[name] && to[name] !== from[t.image]) name = `${name}-new`;
    to[name] = from[t.image];
    t.image = name;
  }
  return out;
}

/**
 * The edited character: `stored` with what was changed in the maker. `made` = the maker's character,
 * `before` and `now` = standing() when it began and now. `{ rig, kept, dropped }`: names of unseenIn().
 * With a chest of its own from the maker the maker's picture counts, for it is what lies under it.
 */
export function carryOver(stored, made, before, now) {
  const rig = structuredClone(stored);
  const kept = new Set(unseenIn(stored));
  const dropped = [];
  const art = faceIn(rig);
  const { face } = art;
  const from = faceIn(made);
  const drop = (what) => { kept.delete(what); if (!dropped.includes(what)) dropped.push(what); };
  const loses = (image) => { if (!JSON.stringify(rig.parts).includes(`"${image}"`)) delete rig.images[image]; };

  const moved = (key) => before.marks[key] !== now.marks[key];
  for (const key of MARKS) if (moved(key)) face[key] = structuredClone(from.face[key]);
  if (moved('eyes') || moved('mouth')) rig.features = structuredClone(made.features);
  if (from.face.keep) face.keep = from.face.keep;
  rig.name = made.name;

  for (const [group, { strip }] of Object.entries(GROUPS)) {
    const redrawn = before.drawn[group] !== now.drawn[group] || (group === 'mouth' && moved('mouth'));
    if (!redrawn) continue;                               // pictures of their own: other marks do not change them
    const between = face.strips?.[strip];
    if (between) {
      delete face.strips[strip];
      loses(between.sheet);
      drop(group === 'turns' ? 'turns' : 'smooth');
    }
    const old = Object.values(face.takes?.[group] || {}).map((t) => t.image);
    const fresh = from.face.takes?.[group];
    face.takes = { ...face.takes };
    delete face.takes[group];
    for (const image of old) loses(image);
    if (fresh) face.takes[group] = bringPictures(fresh, made.images, rig.images);
  }

  const own = made.parts.filter((p) => !isFace(p));
  if (own.some(isChest)) {
    for (const p of rig.parts.filter((x) => !isFace(x) && !isChest(x))) drop(isPiece(p) ? 'pieces' : 'extras');
    kept.delete('chest');                                 // the new one is there instead
    delete face.soft;
    if (from.face.soft) face.soft = structuredClone(from.face.soft);
    rig.parts = rig.parts.filter(isFace);
    rig.images[art.image] = made.images[from.image];
  }
  for (const p of own) {
    const part = structuredClone(p);
    while (rig.parts.some((x) => x.id === part.id)) part.id = `${part.id}-new`;
    for (const a of part.arts ? Object.values(part.arts) : [part.art]) if (a?.image) Object.assign(a, bringPictures({ a }, made.images, rig.images).a);
    rig.parts.push(part);
  }
  if (from.face.bones?.length) face.bones = [...(face.bones || []), ...structuredClone(from.face.bones)];
  if (before.focus !== now.focus) { rig.focus = structuredClone(made.focus); delete rig.view; delete rig.shape; }
  return { rig, kept: [...kept], dropped, viewed: before.focus !== now.focus };
}
