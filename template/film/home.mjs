// The GitHub Copilot app's home page with no sidebar, measured from a
// screenshot (assets/screens/app-home.png, 1901 x 1344). Placed in the
// screenshot's own pixels inside a root that is scaled onto the stage.
import { AUTOPILOT, DEFAULT_CHIP, h, icon, label, mark, place, px } from './kit.mjs';

export const HOME = { w: 1901, h: 1344 };
export const HOME_ICONS = ['panel-left', 'laptop', 'message-circle', 'mic', 'arrow-up', 'shield-check', 'search', 'file-text', 'minus', 'square', 'x', 'plus'];
const INK = '#222324', GRAY = '#606265', HINT = '#b1afb0', EDGE = '#d8dbdf', GREEN = '#457f48';
const CARDS = [
  ['shield-check', 'Write a production incident post-mortem template with action items.'],
  ['search', 'What causes memory leaks in long-running apps and how do I find them?'],
  ['file-text', 'Draft a product requirements doc with user stories and success metrics.'],
];

const text = (parent, s, x, mid, { size = 19.5, color = INK, line = 28 } = {}) => label(parent, s, x, mid - line / 2, { size, line, color });

export function buildAppHome(parent, { x, y, scale = 1, shadow = true } = {}) {
  const root = place(h('div', 'gfx', parent), x, y, HOME.w, HOME.h);
  Object.assign(root.style, {
    transformOrigin: '0 0', transform: `scale(${scale})`, background: '#ffffff', borderRadius: px(8), overflow: 'hidden',
    fontFamily: '"Segoe UI Variable Text", "Segoe UI", sans-serif', color: INK,
    boxShadow: `0 0 0 1px #dedede${shadow ? ', 0 40px 120px rgba(0, 0, 0, .55)' : ''}`,
  });
  icon(root, 'panel-left', 29, 21, 24, GRAY);
  [['minus', 1716], ['square', 1785], ['x', 1853]].forEach(([name, x0]) => icon(root, name, x0, 22, name === 'square' ? 20 : 22, GRAY));
  mark(root, 903, 401, 96, '#595959', true);

  // The composer and the tray under it.
  Object.assign(place(h('div', 'gfx', root), 378, 600, 1148, 90).style, { background: '#f7f8f8', borderRadius: px(16) });
  Object.assign(place(h('div', 'gfx', root), 377, 570, 1149, 65).style, { background: '#ffffff', border: `1.5px solid ${GREEN}`, borderRadius: px(16), boxSizing: 'border-box' });
  icon(root, 'plus', 398, 591, 22, GRAY);
  text(root, AUTOPILOT.home, 440, 603, { size: 20.5, color: HINT });
  icon(root, 'mic', 1427, 590, 24, GRAY);
  Object.assign(place(h('div', 'gfx', root), 1475, 584, 36, 36).style, { background: '#a2bfa3', borderRadius: '50%' });
  icon(root, 'arrow-up', 1483, 592, 20, '#ffffff');
  icon(root, 'laptop', 399, 651, 22, INK);
  text(root, 'Computer', 431, 662, { size: 18.5 });
  icon(root, 'message-circle', 537, 650, 23, INK);
  text(root, 'Chat', 570, 662, { size: 18.5 });
  mark(root, 1212, 652, 20, INK);
  text(root, DEFAULT_CHIP, 1242, 662, { size: 18.5 });
  text(root, 'Autopilot', 1430, 662, { size: 18.5 });

  // The three suggestions.
  CARDS.forEach(([name, s], i) => {
    const x0 = 378 + i * 389;
    Object.assign(place(h('div', 'gfx', root), x0, 763, 370, 178).style, { border: `1.5px solid ${EDGE}`, borderRadius: px(14), boxSizing: 'border-box' });
    icon(root, name, x0 + 25, 787, 23, GRAY);
    const body = text(root, s, x0 + 24, 844, { size: 19.5, line: 29.5 });
    Object.assign(body.style, { width: px(325), whiteSpace: 'normal' });
  });
  const foot = text(root, 'GitHub Copilot uses AI. Check for mistakes.', 0, 1281, { size: 17.5, color: GRAY });
  Object.assign(foot.style, { width: px(HOME.w), textAlign: 'center' });
  return { root };
}
