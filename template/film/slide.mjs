// A slide, set like a title card: the app's loading field over a line or two
// on what comes next. Every word is on from the first frame and the slide holds
// still. Only the dots move. A scene that is only a slide is one line:
//
//   export default slide('slide-first', ['What the next demo', 'does, in plain words']);
//
// `lines` are the words as they break on screen; the SRT gets them as one line.
// `seed` picks the field, and `lead` is how long it has already been running at
// the first frame, so a slide right after a card with the same seed carries on
// the same field across the cut. `duration` is for a slide the edit does not
// play yet.
// DRAWN: a slide is made for the film, not a screen in the app: words on a dark board, over the app's own loading dots.
import { card } from './card.mjs';
import { DW } from './kit.mjs';
import { buildMeshDots } from './mesh-dots.mjs';

const TILE = 320;

export const slide = (name, lines, { seed = 38, lead = 3, duration } = {}) => card(name, {
  center: 400,
  zoom: 1,
  duration,
  caption: lines.join(' '),
  blocks: [
    {
      build: parent => {
        const dots = buildMeshDots(parent, { x: DW / 2 - TILE / 2, y: 132, w: TILE, h: TILE, size: 224, seed, ink: '#ffffff', lead, seconds: 7 });
        return { node: dots.canvas, pose: t => dots.pose(t), info: { grid: dots.grid } };
      },
    },
    { words: lines, y: 482, at: 0, size: 72, weight: 700, track: .024, cut: true },
  ],
});
