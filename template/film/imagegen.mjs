// A generated image in the thread, as the app draws it: the row that says what
// is happening, and under it the placeholder, then the picture. From
// ImageGenerationToolCallRow.tsx, TextShimmer.tsx (with animations.css) and
// imagegen-tool/ImageGenerationReveal.tsx in the app's source.
//
//   const gen = buildImageRow(tl, { src: 'assets/images/icon.png', seed: 3, start, land });
//   gen.item.at = start;      // when the row appears, as for any timeline item
//   gen.pose(t);              // in the scene's pose
import { span, bezier } from './motion.mjs';
import { FG, MUTED, h, icon, image, label, place, px } from './kit.mjs';
import { buildMeshDots } from './mesh-dots.mjs';

export const IMAGE_ICONS = ['image'];
// Row: 13 px text on a 20 px line, a 12 px icon in a 14 px box and 8 px to the text.
const LINE = 20, GAP = 8, TEXT_X = 22;
// A square request: min(100%, 288px). Corners: --radius-medium.
export const SQUARE = [288, 288];
const RADIUS = 8;
// While it runs the label sits in the disabled color at 85% and a sweep of the
// default color crosses it, fully off the label each pass. The caller's 2 s
// duration runs at the shared 0.65 time scale.
const SHIMMER_S = 2 * .65;
const SHIMMER_BASE = 'rgba(89, 99, 110, .85)';
// Once the image has decoded the dots fade out over it: 220 ms, CSS ease-out.
const CROSSFADE_S = .22;
const easeOut = bezier(0, 0, .58, 1);

// The sweep: `text` in a highlight color, seen through a soft moving slit.
function buildShimmer(parent, text) {
  const wrap = h('span', 'igshimmer', parent);
  const base = h('span', null, wrap, text);
  const over = h('span', 'igsweep', wrap, text);
  // The slit is as wide as twice the label's length in px, at least 24 px.
  const spread = Math.max(24, Math.round(text.length * 2));
  return {
    wrap,
    base,
    pose: (t, width) => {
      const phase = ((t / SHIMMER_S) % 1 + 1) % 1;
      // The overlay travels from one label's width left of it to one right.
      const center = width / 2 + (2 * phase - 1) * width;
      over.style.maskImage = `linear-gradient(90deg, transparent ${px(center - spread)}, #000 ${px(center)}, transparent ${px(center + spread)})`;
    },
  };
}

// One generation: the label row, then the box. `start` and `land` are when the
// dots start and when the picture has decoded, in scene seconds.
export function buildImageRow(tl, { src, size = SQUARE, seed = 1, start, land, running = 'Generating image', done = 'Generated image', ink = FG }) {
  const [w, height] = size;
  let gen;
  const item = tl.block(LINE + GAP + height, node => {
    icon(node, 'image', 1, 4, 12, MUTED);
    const rowRunning = label(node, '', TEXT_X, 0, { color: SHIMMER_BASE, line: LINE });
    const shimmer = buildShimmer(rowRunning, running);
    const rowDone = label(node, done, TEXT_X, 0, { color: MUTED, line: LINE });
    const box = place(h('div', 'igbox', node), 0, LINE + GAP, w, height);
    box.style.borderRadius = px(RADIUS);
    const picture = image(box, 'igimg', src, 0, 0, w, height);
    const veil = place(h('div', 'igveil', box), 0, 0, w, height);
    const dots = buildMeshDots(veil, { w, h: height, seed, ink, seconds: land - start + 1 });
    gen = { rowRunning, rowDone, shimmer, picture, veil, dots };
  });
  const measured = gen.shimmer.wrap.offsetWidth;
  const pose = t => {
    const landed = t >= land;
    gen.rowRunning.style.visibility = landed ? 'hidden' : 'inherit';
    gen.rowDone.style.visibility = landed ? 'inherit' : 'hidden';
    if (!landed) gen.shimmer.pose(t - start, measured);
    gen.picture.style.visibility = landed ? 'inherit' : 'hidden';
    const fade = 1 - easeOut(span(t, land, land + CROSSFADE_S));
    gen.veil.style.visibility = fade > 0 ? 'inherit' : 'hidden';
    gen.veil.style.opacity = fade;
    if (fade > 0) gen.dots.pose(t - start);
  };
  return { item, pose, dots: gen.dots, box: { w, h: height, top: LINE + GAP } };
}

// Several generations at once (ImageGenerationGroupRow.tsx): a plain label with
// no shimmer, then up to four equal columns. One shared placeholder holds the
// first cell while anything is pending, and pictures append after it as they
// finish. The last to finish takes the placeholder's cell, in a crossfade.
// `times` holds when each of `srcs[1..]` lands, then when srcs[0] lands.
export function buildImageGroup(tl, { srcs, start, times, seed = 2, size = [3, 2], gapX = 8, gapY = 12 }) {
  const n = srcs.length;
  const land = times.at(-1);
  const column = tl.columnWidth ?? 723;
  const cols = Math.min(n, 4);
  const cw = (column - gapX * (cols - 1)) / cols;
  const ch = cw * size[1] / size[0];
  const rows = Math.ceil(n / cols);
  const top = LINE + GAP;
  const cell = i => [(i % cols) * (cw + gapX), top + Math.floor(i / cols) * (ch + gapY)];
  let nodes;
  const item = tl.block(top + rows * ch + (rows - 1) * gapY, node => {
    icon(node, 'image', 1, 4, 12, MUTED);
    const running = label(node, `Generating ${n} images`, TEXT_X, 0, { color: MUTED, line: LINE });
    const done = label(node, `Generated ${n} images`, TEXT_X, 0, { color: MUTED, line: LINE });
    const tiles = srcs.map((src, i) => {
      const [x, y] = cell(i);
      const box = place(h('div', 'igbox igthumb', node), x, y, cw, ch);
      box.style.borderRadius = px(RADIUS);
      image(box, 'igimg', src, 0, 0, cw, ch);
      return box;
    });
    const [px0, py0] = cell(0);
    const veil = place(h('div', 'igveil', node), px0, py0, cw, ch);
    veil.style.borderRadius = px(RADIUS);
    const dots = buildMeshDots(veil, { w: cw, h: ch, seed, seconds: land - start + 1 });
    nodes = { running, done, tiles, veil, dots };
  });
  // The second row only takes up room once something is in it.
  item.bottomAt = t => {
    const shown = 1 + times.slice(0, -1).filter(at => t >= at).length;
    const used = Math.ceil(Math.min(shown, n) / cols);
    return top + used * ch + (used - 1) * gapY;
  };
  const landsAt = i => (i === 0 ? land : times[i - 1]);
  const pose = t => {
    const finished = t >= land;
    nodes.running.style.visibility = finished ? 'hidden' : 'inherit';
    nodes.done.style.visibility = finished ? 'inherit' : 'hidden';
    nodes.tiles.forEach((tile, i) => { tile.style.visibility = t >= landsAt(i) ? 'inherit' : 'hidden'; });
    const fade = 1 - easeOut(span(t, land, land + CROSSFADE_S));
    nodes.veil.style.visibility = fade > 0 ? 'inherit' : 'hidden';
    nodes.veil.style.opacity = fade;
    if (fade > 0) nodes.dots.pose(t - start);
  };
  // A picture's box in the thread, in the block's own px.
  const tile = i => { const [x, y] = cell(i); return { x, y, w: cw, h: ch }; };
  return { item, pose, tile, cw, ch, dots: nodes.dots };
}
