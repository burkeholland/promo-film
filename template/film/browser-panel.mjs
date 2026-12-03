// The app's browser panel (BrowserPanel.tsx, BrowserToolbar.tsx, TabStrip.tsx):
// the right panel's tab strip and a 44 px toolbar, with a live page under them.
// The page is a real HTML file in an iframe.
// DRAWN: the panel's tab, toolbar and layout come from the app's source, not from a screenshot.
import { h, icon, label, place, px } from './kit.mjs';

export const BROWSER_ICONS = ['arrow-left', 'arrow-right', 'rotate-cw', 'screen-share', 'ellipsis', 'x', 'globe'];
const STRIP = 44, BAR = 44;

export async function buildBrowserPanel(parent, { x, y, w, h: height, url, title, src }) {
  const panel = place(h('div', 'bpanel', parent), x, y, w, height);
  const strip = place(h('div', 'bstrip', panel), 0, 0, w, STRIP);
  const tab = place(h('div', 'btab', strip), 8, 8, 168, 28);
  icon(tab, 'globe', 8, 6, 16, '#59636e');
  label(tab, title, 30, 4, { size: 13, line: 20 });
  icon(tab, 'x', 146, 8, 12, '#59636e');
  const bar = place(h('div', 'bbar', panel), 0, STRIP, w, BAR);
  ['arrow-left', 'arrow-right', 'rotate-cw'].forEach((name, i) => icon(bar, name, 14 + i * 32, 14, 16, i === 2 ? '#59636e' : '#a4aab1'));
  const field = place(h('div', 'burl', bar), 106, 8, w - 106 - 128, 28);
  label(field, url, 10, 4, { size: 12, line: 20 });
  const shared = place(h('div', 'bshare', bar), w - 112, 8, 76, 28);
  icon(shared, 'screen-share', 8, 7, 14, '#1a7f37');
  label(shared, 'Shared', 27, 4, { size: 12, line: 20, color: '#1a7f37', weight: 500 });
  icon(bar, 'ellipsis', w - 28, 14, 16, '#59636e');
  const frame = place(h('iframe', 'bframe', panel), 0, STRIP + BAR, w, height - STRIP - BAR);
  frame.setAttribute('scrolling', 'no');
  await new Promise((resolve, reject) => {
    frame.onload = resolve;
    frame.onerror = reject;
    frame.src = src;
  });
  const doc = frame.contentDocument;
  await doc.fonts.ready;
  await Promise.all([...doc.images].map(image => image.decode()));
  // The SVG <image> decodes through a plain Image first.
  const beans = doc.querySelector('svg image');
  if (beans) {
    const probe = new Image();
    probe.src = new URL(beans.getAttribute('href'), frame.contentWindow.location.href).href;
    await probe.decode();
  }
  const cta = doc.querySelector('.cta');
  // Where a node of the page is, in the panel's px.
  const inPanel = node => {
    const box = node.getBoundingClientRect();
    return { x: box.left, y: STRIP + BAR + box.top, w: box.width, h: box.height };
  };
  const pose = ({ scroll = 0, over = false } = {}) => {
    doc.documentElement.scrollTop = scroll;
    cta?.classList.toggle('over', over);
  };
  return { panel, frame, doc, cta, inPanel, pose, top: STRIP + BAR, setX: at => { panel.style.left = px(at); } };
}
