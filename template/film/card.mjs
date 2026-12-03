// Title and end cards from data. A card is the dark board with blocks on it,
// top to bottom, each coming in at its own time; the camera creeps in the
// whole time. A scene that is only a card is a few lines:
//
//   import { card } from '../card.mjs';
//   import { COPILOT } from '../kit.mjs';
//   import { DIM, LIGHT_PURPLE } from '../graphics.mjs';
//   export default card('title', {
//     center: 418,                 // the card's middle (y), where the camera creeps to
//     blocks: [
//       { app: COPILOT, y: 233, at: .15 },
//       { words: ['Copilot can now use', 'your desktop apps.'], y: 318, at: .5, size: 88 },
//       { words: '[Computer] [Use] in the app.', y: 588, at: 2.1, size: 31, color: DIM, accent: LIGHT_PURPLE },
//     ],
//   });
//
// Blocks (every one takes `y`, the top of its first line or its middle for
// `app`, and `at`, when it starts to come in):
//   { app: 'text' }            the app's icon and a line beside it, rising
//                              a little as it fades in. icon (40), gap
//                              (14), size (27), weight (600), color, lift,
//                              cut (true: just there from `at`).
//   { words: 'text' | [...] }  lines of rising words (graphics.mjs words()),
//                              a word in [brackets] in `accent`. Each line
//                              follows the last without a gap. size,
//                              weight, color, accent, track, stretch (as
//                              words()), step (.07 s between words), dur
//                              (.6), lineGap, fast (seconds of motion blur
//                              from `at`; the last line's start + .5 if
//                              not set). cut: true puts every line there at
//                              `at` with no motion. mark (a time) sweeps a
//                              marker stroke behind the [bracketed] words
//                              then; markColor.
//   { setting: { name, about }, flip }   a settings row, drawn large,
//                              whose switch turns on at `flip`. w, h.
//   { automation: { name, about, trigger, icon, tone, result } }   an
//                              automation as a card: icon, name, trigger,
//                              what it does, and a footer that shows it
//                              running (the app's dotted spinner) until
//                              `done`, then what it did. It lands at `at`.
//                              x (its middle), y (its top), w (428), h (252),
//                              tone ('blue', 'green' or 'purple'). slide:
//                              [{ at, dx, dur }] moves it dx px sideways
//                              from `at`, to make room for the next card.
// Any block takes move: { at, dy, dur } to slide to dy px further down (up if
// negative) from `at`, for a title that makes room for what comes next.
// The card also takes zoom (1.05, the camera's creep), glow (the board's light,
// centered on the card) and duration (seconds, only for a card the edit does
// not play yet). caption is what the SRT says for the card when there is no
// voice: a line for the whole card, or a list of { from, to, text }. Nothing more
// shows on screen. The title and end cards in SKILL/examples/computer-use are
// written with it.
// Anything else on a card (a chart, a screenshot) means writing the scene
// by hand: copy one that uses this and add to it.
import { inOut, out, outBack, span } from './motion.mjs';
import { clock } from './timeline.mjs';
import { DW, h, icon, image, imagesDecoded, loadAssets, place, px, r3, rect } from './kit.mjs';
import { buildStage, film } from './app.mjs';
import { keep, linear, makeCamera, wide } from './camera.mjs';
import { spinner } from './session.mjs';
import { DIM, GREEN, INK, LIGHT_GREEN, LIGHT_PURPLE, buildBoard, loadFonts, rise, type, words } from './graphics.mjs';
import { withCaptionIds } from '../lib/caption-ids.mjs';

const ease = u => 1 - (1 - u) ** 3;
const about = (shot, [fx, fy], k) => keep({ x: fx + (shot.x - fx) / k, y: fy + (shot.y - fy) / k, s: shot.s * k });
const mix = (a, b, u) => a.map((v, i) => Math.round(v + (b[i] - v) * u));
export const fadeUp = (node, t, at, lift, dur = .5) => {
  const u = ease(span(t, at, at + dur));
  node.style.opacity = u;
  node.style.transform = `translateY(${r3((1 - u) * lift)}px)`;
};

// Text that is simply there from `at`, the way a slide's text is.
const cutOn = (node, t, at) => { node.style.visibility = t >= at ? 'visible' : 'hidden'; };

// The app's icon and a line of text beside it, centered as one. cut: true
// puts it there at `at` instead of fading it up.
function buildApp(parent, b) {
  const { app: text, y, icon = 40, gap = 14, size = 27, weight = 600, color = DIM, lift = 10 } = b;
  const node = h('div', 'layer', parent);
  const name = type(node, text, 0, 0, { size, weight, color, valign: 'middle' });
  const left = DW / 2 - (icon + gap + rect(name).w) / 2;
  image(node, null, 'assets/app-icon.png', left, y - 1 - icon / 2, icon, icon).style.position = 'absolute';
  place(name, left + icon + gap, y);
  return { node, box: name, pose: t => (b.cut ? cutOn(node, t, b.at) : fadeUp(node, t, b.at, lift)), fast: [] };
}

// A marker stroke behind the words in [brackets]: a flat band over the lower
// half of the letters that sweeps in left to right, once, like a hand with a
// highlighter. Consecutive bracketed words on a line share one stroke; more
// than one stroke sweep one after another.
const MARK = '#8957e5', MARK_DUR = .42;
function buildMarks(parent, lines, b) {
  const { size = 64, weight = 700, mark, markColor = MARK } = b;
  // Where the baseline sits in the 1.2 line box words() draws, from the font.
  const ctx = document.createElement('canvas').getContext('2d');
  ctx.font = `${weight} ${size}px "Mona Sans"`;
  const m = ctx.measureText('x');
  const baseline = (size * 1.2 - (m.fontBoundingBoxAscent + m.fontBoundingBoxDescent)) / 2 + m.fontBoundingBoxAscent;
  const top = baseline - .5 * m.actualBoundingBoxAscent, bottom = baseline + .13 * size, pad = .07 * size;
  const runs = [];
  for (const { line, text, left, y } of lines) {
    const lit = text.split(' ').map(word => word.startsWith('['));
    let run = null;
    line.items.forEach((item, k) => {
      if (!lit[k]) { run = null; return; }
      if (run) run.last = item;
      else runs.push(run = { line, left, y, first: item, last: item });
    });
  }
  return runs.map((run, k) => {
    const x0 = run.left + run.first.wrap.offsetLeft - pad;
    const x1 = run.left + run.last.wrap.offsetLeft + run.last.wrap.offsetWidth + pad;
    const node = h('div', null, null);
    parent.insertBefore(node, run.line.node);
    Object.assign(node.style, { position: 'absolute', left: px(x0), top: px(run.y + top), width: px(x1 - x0), height: px(bottom - top), background: markColor, borderRadius: px(.04 * size) });
    const from = mark + k * MARK_DUR;
    return t => {
      const u = inOut(span(t, from, from + MARK_DUR));
      node.style.visibility = u > 0 ? 'visible' : 'hidden';
      node.style.clipPath = `inset(0 ${r3(100 * (1 - u))}% 0 0)`;
    };
  });
}

// Lines of words, each centered. They rise in word by word, or with cut: true
// they are simply there from `at`. mark (a time) sweeps a marker stroke
// behind the words in [brackets] from then (buildMarks); markColor.
function buildWords(parent, b) {
  const { y, step = .07, dur = .6, cut = false, mark } = b;
  const style = Object.fromEntries(['size', 'weight', 'color', 'accent', 'track', 'stretch'].filter(k => b[k] !== undefined).map(k => [k, b[k]]));
  const lineGap = b.lineGap ?? Math.round((b.size ?? 64) * 1.18);
  const lines = [b.words].flat().map((text, i) => {
    const line = words(parent, text, style);
    const left = DW / 2 - rect(line.node).w / 2, top = y + i * lineGap;
    place(line.node, left, top);
    return { line, text, left, y: top };
  });
  const starts = [];
  let at = b.at;
  for (const { line } of lines) { starts.push(at); if (!cut) at += step * line.items.length; }
  const strokes = mark === undefined ? [] : buildMarks(parent, lines, b);
  return {
    node: lines[0].line.node,
    pose: t => {
      lines.forEach(({ line }, i) => (cut ? cutOn(line.node, t, starts[i]) : rise(line, t, starts[i], step, dur)));
      strokes.forEach(stroke => stroke(t));
    },
    fast: [
      ...(cut ? [] : [[b.at, b.fast === undefined ? starts.at(-1) + .5 : b.at + b.fast]]),
      ...(strokes.length ? [[mark, mark + MARK_DUR * strokes.length]] : []),
    ],
    info: { lines: starts.map(r3), ...(strokes.length ? { marks: strokes.length } : {}) },
  };
}

// A settings row with a switch that turns on.
const OFF = [110, 118, 129], ON = [35, 134, 54], KNOB_OFF = [201, 209, 217];
function buildSetting(parent, b) {
  const { setting: { name, about: blurbText }, y, w = 820, h: height = 112, flip, lift = 16 } = b;
  const SWITCH = { w: 56, h: 30 };
  const row = place(h('div', 'layer', parent), DW / 2 - w / 2, y, w, height);
  row.style.right = row.style.bottom = 'auto';
  Object.assign(row.style, { borderRadius: px(14), background: 'rgba(240, 246, 252, .045)', boxShadow: '0 0 0 1px rgba(240, 246, 252, .12) inset' });
  type(row, name, 32, 24, { size: 24, weight: 620, color: INK });
  const blurb = type(row, blurbText, 32, 60, { size: 17, weight: 420, color: DIM, line: 1.35 });
  blurb.style.width = px(w - 32 - 32 - SWITCH.w - 40);
  blurb.style.whiteSpace = 'normal';
  const track = place(h('div', 'layer', row), w - 32 - SWITCH.w, (height - SWITCH.h) / 2, SWITCH.w, SWITCH.h);
  track.style.right = track.style.bottom = 'auto';
  track.style.borderRadius = px(SWITCH.h / 2);
  const knob = place(h('div', 'layer', track), 0, 0, SWITCH.h - 10, SWITCH.h - 10);
  knob.style.right = knob.style.bottom = 'auto';
  Object.assign(knob.style, { borderRadius: '50%', top: px(5) });
  const pose = t => {
    fadeUp(row, t, b.at, lift);
    const f = flip === undefined ? 0 : ease(span(t, flip, flip + .22));
    const [cr, cg, cb] = mix(OFF, ON, f);
    track.style.background = f > 0 ? `rgb(${cr}, ${cg}, ${cb})` : 'transparent';
    track.style.boxShadow = `0 0 0 ${r3(1.5 * (1 - f))}px rgb(${OFF.join(',')}) inset`;
    const [kr, kg, kb] = mix(KNOB_OFF, [255, 255, 255], f);
    knob.style.background = `rgb(${kr}, ${kg}, ${kb})`;
    knob.style.left = px(5 + f * (SWITCH.w - SWITCH.h));
  };
  return { node: row, pose, fast: flip === undefined ? [] : [[flip, flip + .3]], info: { blurb: Object.values(rect(blurb)).map(r3) } };
}

// An icon on its own (an arrow between automation cards), fading in. x and y
// are its middle.
function buildGlyph(parent, b) {
  const { glyph, x, y, size = 32, color = DIM, lift = 0, dx = -10 } = b;
  const node = h('div', 'layer', parent);
  icon(node, glyph, x - size / 2, y - size / 2, size, color);
  return {
    node,
    pose: t => {
      const u = ease(span(t, b.at, b.at + .45));
      node.style.opacity = u;
      node.style.transform = `translate(${r3((1 - u) * dx)}px, ${r3((1 - u) * lift)}px)`;
    },
    fast: [],
  };
}

// An automation as a card on the dark board: its name and trigger, what it
// does, and a footer that shows it running and then what it did (or, with
// failed: true, why it failed).
const BLUE = '#58a6ff';
const RED = '#f85149', LIGHT_RED = '#ff7b72';
const TONES = {
  blue: { tint: '56, 139, 253', ink: '#79c0ff' },
  green: { tint: '63, 185, 80', ink: LIGHT_GREEN },
  purple: { tint: '163, 113, 247', ink: LIGHT_PURPLE },
};
// start (at): when it starts running; before then its footer says Idle.
// Returns its trigger badge, for a scene that lights it.
export function buildAutomation(parent, b) {
  const { automation: a, x = DW / 2, y, w = 428, h: height = 252, at, done, start = at, lift = 26, slide = [] } = b;
  if (at === undefined || done === undefined) throw new Error(`An automation card needs at and done: ${a.name}`);
  const tone = TONES[a.tone ?? 'blue'];
  const PAD = 28, FOOT = 62, RADIUS = 16, mid = height - FOOT / 2;
  const box = (into, left, top, width = w, tall = height) => {
    const node = place(h('div', 'layer', into), left, top, width, tall);
    node.style.right = node.style.bottom = 'auto';
    return node;
  };
  const node = box(parent, x - w / 2, y);
  Object.assign(node.style, { borderRadius: px(RADIUS), background: 'rgba(240, 246, 252, .045)' });
  Object.assign(box(node, 0, height - FOOT, w, FOOT).style, { borderRadius: `0 0 ${px(RADIUS)} ${px(RADIUS)}`, background: 'rgba(240, 246, 252, .035)', boxShadow: 'inset 0 1px 0 rgba(240, 246, 252, .08)' });
  const tile = box(node, PAD, PAD, 48, 48);
  Object.assign(tile.style, { borderRadius: px(12), background: `rgba(${tone.tint}, .16)`, boxShadow: `inset 0 0 0 1px rgba(${tone.tint}, .4)` });
  icon(tile, a.icon, 12, 12, 24, tone.ink);
  type(node, a.name, 88, PAD - 2, { size: 24, weight: 620 });
  const badge = h('div', 'gfx', node, a.trigger);
  Object.assign(badge.style, { fontSize: px(14), lineHeight: px(17), fontWeight: 560, color: DIM, padding: '3px 10px', borderRadius: '999px', boxShadow: 'inset 0 0 0 1px rgba(240, 246, 252, .16)' });
  place(badge, 88, 62);
  const blurb = type(node, a.about, PAD, 106, { size: 18, weight: 420, color: DIM, line: 1.4 });
  blurb.style.width = px(w - 2 * PAD);
  blurb.style.whiteSpace = 'normal';
  const where = type(node, a.where ?? 'Cloud', w - PAD, mid, { size: 16, weight: 500, color: DIM, align: 'right', valign: 'middle' });
  icon(node, 'cloud', w - PAD - rect(where).w - 26, mid - 9, 18, DIM);

  const idle = box(node, 0, 0);
  type(idle, 'Idle', PAD, mid, { size: 17, weight: 560, color: DIM, valign: 'middle' });
  // Running: the app's dotted spinner, drawn larger, and the word.
  const running = box(node, 0, 0);
  const tick = spinner(running, PAD + 9, mid, BLUE);
  running.lastElementChild.style.transform = 'scale(1.7)';
  type(running, 'Running', PAD + 30, mid, { size: 17, weight: 560, color: BLUE, valign: 'middle' });
  // Done: a check, and what the automation did. Failed: a red cross and why.
  const finished = box(node, 0, 0);
  const check = icon(finished, a.failed ? 'circle-x' : 'circle-check', PAD, mid - 10, 20, a.failed ? RED : GREEN);
  type(finished, a.result, PAD + 30, mid, { size: 17, weight: 560, color: a.failed ? LIGHT_RED : LIGHT_GREEN, valign: 'middle' });
  const flash = a.failed ? '248, 81, 73' : '63, 185, 80';
  // The card's edge, which flashes green (red if it failed) when the job ends.
  const edge = box(node, 0, 0);
  edge.style.borderRadius = px(RADIUS);

  const pose = t => {
    const land = out(span(t, at, at + .5));
    node.style.visibility = land > 0 ? 'visible' : 'hidden';
    node.style.opacity = land;
    // Each slide makes room for a card that is about to land beside this one.
    const shift = slide.reduce((sum, s) => sum + s.dx * inOut(span(t, s.at, s.at + (s.dur ?? .55))), 0);
    node.style.transform = `translate(${r3(shift)}px, ${r3((1 - land) * lift)}px)`;
    tick(t - start);
    // Idle clears before Running comes in, so the two never overlap.
    const begun = start > at ? ease(span(t, start + .15, start + .4)) : 1;
    const cleared = start > at ? ease(span(t, start - .05, start + .12)) : 1;
    idle.style.visibility = cleared < 1 ? 'inherit' : 'hidden';
    idle.style.opacity = 1 - cleared;
    const gone = span(t, done, done + .18);
    running.style.visibility = gone < 1 && begun > 0 ? 'inherit' : 'hidden';
    running.style.opacity = (1 - gone) * begun;
    running.style.transform = `translateY(${r3(-6 * gone)}px)`;
    const came = ease(span(t, done + .08, done + .38));
    finished.style.visibility = came > 0 ? 'inherit' : 'hidden';
    finished.style.opacity = came;
    finished.style.transform = `translateY(${r3((1 - came) * 8)}px)`;
    check.style.transform = `scale(${r3(.55 + .45 * outBack(span(t, done + .1, done + .55)))})`;
    const glow = t < done ? 0 : (1 - span(t, done + .05, done + 1.1)) ** 2;
    edge.style.boxShadow = `inset 0 0 0 1px rgba(240, 246, 252, .12)${glow > 0 ? `, inset 0 0 0 1.5px rgba(${flash}, ${r3(.7 * glow)}), 0 0 30px rgba(${flash}, ${r3(.22 * glow)})` : ''}`;
  };
  return { node, badge, pose, fast: [], info: { name: a.name } };
}

// A scene (the default export of film/scenes/<name>.mjs) that draws the card.
export function card(name, { blocks, center = 420, zoom = 1.05, glow = {}, duration, caption }) {
  return async function build() {
    const DURATION = duration ?? clock(name).duration;
    if (caption) {
      const lines = typeof caption === 'string' ? [{ from: 0, to: null, text: caption }] : caption;
      window.__captions ||= [];
      const scene = new URLSearchParams(location.search).get('scene') || 'scene';
      window.__captions.push(...withCaptionIds(scene, lines, window.__captions));
    }
    await loadFonts();
    const icons = blocks.flatMap(b => (b.automation ? [b.automation.icon, 'cloud', b.automation.failed ? 'circle-x' : 'circle-check'] : b.glyph ? [b.glyph] : []));
    if (icons.length) await loadAssets(icons);
    const stage = buildStage();
    const board = buildBoard(stage, { glow: { x: DW / 2, y: center, rx: 780, ry: 430, ...glow } });
    const layer = h('div', 'layer', stage);
    const buildBlock = (parent, b) => {
      if (b.app !== undefined) return buildApp(parent, b);
      if (b.words !== undefined) return buildWords(parent, b);
      if (b.setting !== undefined) return buildSetting(parent, b);
      if (b.automation !== undefined) return buildAutomation(parent, b);
      if (b.glyph !== undefined) return buildGlyph(parent, b);
      // Anything else: build(parent) returns { node, pose(t), fast?, info? }.
      if (b.build !== undefined) return { fast: [], ...b.build(parent) };
      throw new Error(`A card block is { app }, { words }, { setting }, { automation }, { glyph } or { build }, not ${JSON.stringify(b)}`);
    };
    const built = blocks.map(b => {
      if (!b.move) return buildBlock(layer, b);
      // A block that moves is built inside a layer of its own, which slides.
      const { at, dy, dur = .75 } = b.move;
      const group = h('div', 'layer', layer);
      const block = buildBlock(group, b);
      return { ...block, pose: t => { block.pose(t); group.style.transform = `translateY(${r3(dy * inOut(span(t, at, at + dur)))}px)`; } };
    });
    await imagesDecoded();
    const camera = makeCamera([[0, wide], [DURATION, about(wide, [DW / 2, center], zoom), linear]]);
    return {
      pose: t => {
        film(stage, camera(t));
        board.grain(t);
        for (const block of built) block.pose(t);
      },
      duration: DURATION,
      fast: built.flatMap(block => block.fast),
      info: { blocks: built.map(block => ({ box: Object.values(rect(block.box ?? block.node)).map(r3), ...block.info })) },
    };
  };
}
