// The Settings dialog, on its Sessions page: SettingsDialog's nav from
// settingsNavEntries.ts in NAV_GROUPS order, and the top of the page from
// SessionsSettingsView.tsx with the app's own words. The page scrolls inside its
// pane, because the "Made with AI" row sits low on it:
//
//   const settings = buildSettings(win, { handle });
//   const toggle = settings.toggleAt(SCROLL);   // where the switch is at that scroll
//   settings.setScroll(y);                      // in the scene's pose
//   settings.setSwitch(u);
//
// DRAWN: the dialog's layout is the kit's, from older screenshots and current source, not measured from a screenshot of this page. The empty App instructions box, no instruction files found, the settings at their defaults, and the scrollbar's size (the real page runs on below what is drawn).
import { bezier, span } from './motion.mjs';
import { H, HINT, ICON_INK, MUTED, USER, W, h, icon, image, label, mix, place, px, r3, rect } from './kit.mjs';

export const SETTINGS_ICONS = ['users-round', 'git-branch', 'swatch-book', 'accessibility', 'mic', 'mouse-pointer-click', 'cpu', 'flask-conical', 'x', 'hard-drive', 'chevron-down', 'settings', 'search'];
export const DIALOG = { x: 226, y: 46, w: 920, h: 661 };
// A group after the first starts 16 px lower (mt-4, SettingsDialogNav.tsx).
const NAV = [
  [
    ['settings', 'General'], ['users-round', 'Accounts'], ['git-branch', 'Sessions'], ['swatch-book', 'Themes'],
    ['accessibility', 'Accessibility'], ['mic', 'Voice dictation'], ['mouse-pointer-click', 'Computer Use'], ['cpu', 'Model providers'],
  ],
  [['flask-conical', 'Experimental']],
];
const NAV_TOP = 104.6, NAV_ROW = 32, NAV_GAP = 16;
export const SESSIONS_ROW = 2;
// The page starts under the 40 px top bar, and a 24 px fade sits over its top edge.
const PANE_TOP = 40;
const PAGE_LENGTH = 2600;
const SW_ON = '#0969da', SW_OFF = '#e6eaef';
const slideEase = bezier(.4, 0, .2, 1);

// `code` in a description, in the app's small code type.
function words(parent, text) {
  for (const part of text.split(/(`[^`]+`)/)) {
    if (part.startsWith('`')) h('code', null, parent, part.slice(1, -1));
    else if (part) parent.append(part);
  }
}
// An icon in the flow of its parent instead of at a place in it.
const inline = (parent, name, size, color) => {
  const node = icon(parent, name, 0, 0, size, color);
  Object.assign(node.style, { position: 'static', flex: 'none' });
  return node;
};
// Primer's small switch. u runs from 0, off, to 1, on.
function buildSwitch(parent) {
  const track = h('div', 'igswitch sflow', parent);
  const thumb = place(h('i', null, track), 2, 2, 24, 16);
  return u => {
    track.style.background = mix(SW_OFF, SW_ON, span(u, .1, .9));
    track.style.boxShadow = `inset 0 0 0 1px rgba(214, 221, 228, ${r3(1 - u)})`;
    thumb.style.borderColor = mix('#c3cad2', '#ffffff', u);
    thumb.style.transform = u ? `translateX(${px(12 * slideEase(u))})` : 'none';
  };
}

export function buildSettings(win, { handle = '' } = {}) {
  const modal = h('div', 'layer', win);
  const backdrop = place(h('div', 'backdrop', modal), 0, 14, W, H - 14);
  const dialog = place(h('div', 'dialog', modal), DIALOG.x, DIALOG.y, DIALOG.w, DIALOG.h);
  dialog.style.overflow = 'hidden';
  place(h('div', 'rule', dialog), 239, 0, 1, DIALOG.h).style.background = '#f4f6f8';
  image(dialog, 'avatar', 'assets/avatar.png', 20, 20, 28, 28);
  label(dialog, USER, 58, 15, { size: 12, line: 18, weight: 600 });
  label(dialog, handle, 58, 33, { size: 12, line: 18, color: MUTED });
  const search = place(h('div', 'sfield', dialog), 12, 64, 216, 28);
  icon(search, 'search', 11, 6.5, 16, MUTED);
  label(search, 'Search settings…', 34, 5.5, { size: 12, line: 18, color: HINT });
  let top = NAV_TOP;
  const pills = NAV.flatMap((group, g) => group.map(([name, text], i) => {
    if (g && !i) top += NAV_GAP;
    const at = top;
    top += NAV_ROW;
    const pill = place(h('div', 'snav', dialog), 12, at, 216, NAV_ROW);
    icon(dialog, name, 22, at + 8, 16, ICON_INK);
    label(dialog, text, 46, at + 6);
    if (text === 'Computer Use') {
      // settingsNavEntries.ts gives this row a "Preview" badge.
      const badge = place(h('div', 'pbadge', dialog), 167.3, at + 6.2, 53.2, 20.8);
      h('i', null, badge);
      const word = label(badge, 'Preview', 0, 0, { size: 12, line: 20.8, color: MUTED, weight: 600 });
      word.style.width = px(53.2);
      word.style.textAlign = 'center';
    }
    return { pill, box: { x: DIALOG.x + 12, y: DIALOG.y + at, w: 216, h: NAV_ROW } };
  }));
  const general = h('div', 'layer', dialog);
  label(general, 'General', 261, 16, { size: 14, weight: 600 });
  label(general, 'GitHub Copilot', 261, 64, { size: 13, weight: 600 });
  label(general, 'You are up to date.', 261, 86, { size: 12, line: 18, color: MUTED });

  const page = h('div', 'layer', dialog);
  label(page, 'Sessions', 261, 16, { size: 14, weight: 600 });
  icon(dialog, 'x', 884.1, 18.05, 16, ICON_INK);
  const pane = place(h('div', 'spane', page), 240, PANE_TOP, DIALOG.w - 240, DIALOG.h - PANE_TOP);
  pane.dataset.clip = '';
  const list = h('div', 'spage', pane);
  h('div', 'sfade', pane);
  const section = (title, about) => {
    const node = h('section', null, list);
    const head = h('div', 'srow', node);
    const text = h('div', null, head);
    h('h2', null, text, title);
    words(h('p', null, text), about);
    return { node, head };
  };

  const button = h('div', 'sctl lead', section('Manage sessions', 'Open the full sessions table to browse, rename, archive, or delete sessions and free up disk space.').head);
  inline(button, 'hard-drive', 16, ICON_INK);
  button.append('Manage sessions');

  const select = h('div', 'ssel', section('Verbosity', 'Choose how much detail sessions show in the conversation view.').head);
  h('span', null, select, 'Balanced');
  inline(select, 'chevron-down', 16, MUTED);

  // InstructionsSettingsSection.tsx: a section with no control, and two blocks under its header.
  const blocks = h('div', 'sblocks', section('Instructions', 'Preferences that apply to every session across all repositories. Copilot may also load instructions from files on this machine.').node);
  const app = h('div', null, blocks);
  h('h3', null, app, 'App instructions');
  h('p', 'small', app, 'Editable instructions stored by this app and added to new sessions.');
  h('div', 'stext', app, 'e.g., Prefer functional patterns. Write concise commit messages. Always add tests for new code.');
  const files = h('div', null, blocks);
  h('h3', null, files, 'File-backed instructions');
  h('p', 'small', files, 'These files are discovered by the Copilot runtime and applied when enabled. Edit the source file to change them.');
  h('p', 'small sfiles', files, 'No file-backed instructions were found.');

  const labelRow = section("Add 'Made with AI' label to generated images", 'Applies to newly generated and edited images.');
  const setSwitch = buildSwitch(labelRow.head);
  const track = labelRow.head.lastElementChild;

  const permissions = h('div', 'sctl trail', section('Tool permissions', 'Choose when new local sessions ask before running tools. Use `/permissions` for a session-specific override. Managed settings can restrict modes or set a different starting mode without changing this saved preference.').head);
  permissions.append('Ask every time');
  inline(permissions, 'chevron-down', 12, MUTED);

  buildSwitch(section('Agent merge reply attribution', 'Append a short attribution line to the replies agent merge posts when it resolves review comments, noting they were made automatically by the GitHub Copilot app.').head)(1);
  buildSwitch(section('Commit attribution', 'Include a `Co-authored-by` trailer in commit messages written by Copilot.').head)(1);

  // The scrollbar: an 8 px gutter on the dialog's edge with a 6 px thumb in it.
  const seen = DIALOG.h - PANE_TOP;
  const thumbH = seen * seen / PAGE_LENGTH;
  const bar = place(h('div', 'thumb', page), DIALOG.w - 7, PANE_TOP, 6, thumbH);
  const setScroll = y => {
    list.style.transform = y ? `translateY(${px(-y)})` : 'none';
    bar.style.transform = y ? `translateY(${px(y * (seen - thumbH) / (PAGE_LENGTH - seen))})` : 'none';
  };

  // Measured while the stage has no camera on it, in dialog px at no scroll.
  const d = rect(dialog);
  const inDialog = node => { const r = rect(node); return { x: r.x - d.x, y: r.y - d.y, w: r.w, h: r.h }; };
  const switchBox = inDialog(track);
  const rowBox = inDialog(labelRow.node);
  return {
    modal, backdrop, dialog, pills, general, page, setSwitch, setScroll,
    // The label row's top on the page, for choosing a scroll.
    labelTop: rowBox.y,
    pageBottom: inDialog(list).y + inDialog(list).h,
    // The switch and its row at a scroll, in window px.
    toggleAt: y => ({ x: DIALOG.x + switchBox.x, y: DIALOG.y + switchBox.y - y, w: switchBox.w, h: switchBox.h }),
    rowAt: y => ({ x: DIALOG.x + rowBox.x, y: DIALOG.y + rowBox.y - y, w: rowBox.w, h: rowBox.h }),
    close: { x: DIALOG.x + 876, y: DIALOG.y + 10, w: 32, h: 32 },
  };
}
