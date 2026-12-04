// The GitHub Copilot CLI in Windows Terminal, measured from a screenshot
// (assets/screens/cli-terminal.png, 1620 x 1011). Everything is placed in the
// screenshot's own pixels inside a root that is scaled onto the stage, so a
// full-size terminal and a small one in a card are the same builder.
// Left out on purpose: the marketplace warning, the administrator notice and
// the "Loading: …" status line. The footer is idle: only the model.
import { DEFAULT_CHIP, h, icon, label, place, px } from './kit.mjs';
const MONO = '"Cascadia Mono", Consolas, monospace';

export const CLI = { w: 1620, h: 1011 };
export const CLI_ICONS = ['square-terminal', 'x', 'plus', 'chevron-down', 'minus', 'square'];
export const C = {
  bg: '#0d1117', bar: '#2e2e2e', edge: '#0063b1', rule: '#1e2226', input: '#141b22', inputEdge: '#818b98',
  fg: '#f0f6fc', dim: '#9198a1', faint: '#484c50', tab: '#b1bac4', tabBg: '#1b2128', blue: '#4493f8', current: '#0969da',
  yellow: '#f9f1a5', purple: '#8534f3', green: '#5fed83', caret: '#ebe4dd',
};
export const FONT = 23.7;
export const LINE = 28;
// The transcript: the rows between the tabs and the "~" line, which scroll.
export const VIEW = { y: 112, h: 744 };
// The input bar and where typing starts in it.
export const INPUT = { x: 18, y: 900, w: 1564, h: 55, text: 42 };

// Mono text in the terminal's font, placed by the middle of its row.
export function mono(parent, s, x, mid, { color = C.fg, weight = 400, size = FONT } = {}) {
  const node = place(h('div', 'gfx', parent, s), x, mid - LINE / 2);
  Object.assign(node.style, { font: `${weight} ${px(size)}/${px(LINE)} ${MONO}`, color, whiteSpace: 'pre' });
  return node;
}
// A row of runs of mono text: [[text, color, weight], ...].
export function runs(parent, parts, x, mid, { right = false } = {}) {
  const row = mono(parent, '', x, mid);
  for (const [s, color = C.fg, weight = 400] of parts) {
    const span = h('span', null, row, s);
    Object.assign(span.style, { color, fontWeight: weight });
  }
  if (right) Object.assign(row.style, { left: 'auto', right: px(CLI.w - x) });
  return row;
}

// The mascot at the banner's left, drawn from the screenshot's pixels.
function mascot(parent, x, y) {
  const box = (bx, by, w, hh, style) => Object.assign(place(h('div', 'gfx', parent), x + bx, y + by, w, hh).style, style);
  for (const ex of [6, 48]) box(ex, 0, 30, 30, { border: `2.5px solid ${C.blue}`, borderRadius: px(7), boxSizing: 'border-box' });
  for (const sx of [0, 70]) box(sx, 44, 14, 28, { background: C.purple });
  for (const gx of [28, 49]) box(gx, 44, 7, 14, { background: C.green });
  box(14, 72, 56, 4, { background: C.purple });
}

export function buildCli(parent, { x, y, scale = 1, shadow = true } = {}) {
  const root = place(h('div', 'gfx', parent), x, y, CLI.w, CLI.h);
  Object.assign(root.style, {
    transformOrigin: '0 0', transform: `scale(${scale})`, background: C.bg, borderRadius: px(8), overflow: 'hidden',
    boxShadow: `0 0 0 1px ${C.edge}${shadow ? ', 0 40px 120px rgba(0, 0, 0, .55)' : ''}`,
  });

  // Windows Terminal's tab strip.
  Object.assign(place(h('div', 'gfx', root), 0, 0, CLI.w, 62).style, { background: C.bar });
  Object.assign(place(h('div', 'gfx', root), 16, 12, 360, 52).style, { background: C.bg, borderRadius: '8px 8px 0 0' });
  icon(root, 'square-terminal', 29, 26, 22, '#c8d1da');
  label(root, 'GitHub Copilot', 68, 26, { size: 17, line: 24, color: '#ffffff', weight: 600 }).style.fontFamily = '"Segoe UI Variable Text", "Segoe UI", sans-serif';
  icon(root, 'x', 334, 28, 18, '#ffffff');
  icon(root, 'plus', 400, 27, 19, '#ffffff');
  Object.assign(place(h('div', 'gfx', root), 434, 22, 1, 30).style, { background: '#4a4a4a' });
  icon(root, 'chevron-down', 446, 28, 18, '#ffffff');
  [['minus', 1436], ['square', 1506], ['x', 1574]].forEach(([name, cx]) => icon(root, name, cx, 22, name === 'square' ? 16 : 19, '#ffffff'));

  // The CLI's own tabs.
  const tab = (s, x0, w, color, bg, weight = 400) => {
    if (bg) Object.assign(place(h('div', 'gfx', root), x0, 73, w, 28).style, { background: bg });
    mono(root, s, x0 + 14, 87, { color, weight });
  };
  tab('Current', 28, 126, '#ffffff', C.current, 700);
  tab('Sessions', 168, 139, C.tab, C.tabBg);
  tab('Issues', 322, 110, C.faint);
  tab('Pull requests', 448, 210, C.faint);
  tab('Gists', 672, 98, C.tab, C.tabBg);

  // The transcript, clipped under the tabs. Its rows use the screenshot's y.
  const view = place(h('div', 'gfx', root), 0, VIEW.y, CLI.w, VIEW.h);
  view.style.overflow = 'hidden';
  const content = place(h('div', 'gfx', view), 0, -VIEW.y, CLI.w, CLI.h * 2);

  // The banner.
  Object.assign(place(h('div', 'gfx', content), 22, 143, 1525, 195).style, { border: `2px solid ${C.rule}`, borderRadius: px(6), boxSizing: 'border-box' });
  mascot(content, 56, 198);
  mono(content, 'Copilot v1.0.121-2 uses AI.', 168, 227, { color: C.dim });
  mono(content, 'Check for mistakes.', 168, 255, { color: C.dim });
  mono(content, '/experimental', 168, 283, { color: C.yellow });
  Object.assign(place(h('div', 'gfx', content), 580, 185, 2, 112).style, { background: C.rule });
  mono(content, 'Getting started', 616, 199, { color: C.blue, weight: 700 });
  mono(content, 'Use the tabs above to explore your sessions and pull requests', 616, 227, { color: C.dim });
  runs(content, [['/model', C.fg], [' – Switch models across providers, or use Copilot Fusion', C.dim]], 616, 255);

  // Where it runs, the input bar and the idle footer.
  mono(root, '~', 28, 871, { color: C.dim });
  runs(root, [['Run on: ', C.dim], ['This computer', C.fg, 700], [' ctrl+e', C.fg, 700], [' change environment', C.dim]], 1567, 871, { right: true });
  Object.assign(place(h('div', 'gfx', root), INPUT.x, INPUT.y, INPUT.w, INPUT.h).style, { background: C.input, borderLeft: `3px solid ${C.inputEdge}`, boxSizing: 'border-box' });
  const field = mono(root, '', INPUT.text, INPUT.y + INPUT.h / 2);
  const typed = h('span', null, field);
  const caret = h('span', null, field);
  Object.assign(caret.style, { display: 'inline-block', width: px(2), height: px(29), background: C.caret, verticalAlign: '-6px', marginLeft: px(1) });
  runs(root, [[DEFAULT_CHIP, C.dim]], 1567, 983, { right: true });

  return {
    root, content, typed, caret,
    scroll: v => { content.style.transform = `translateY(${px(-v)})`; },
  };
}
