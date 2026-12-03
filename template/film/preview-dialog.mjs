// The full-size image preview: ImagePreviewDialog.tsx, ImagePreviewViewport.tsx,
// PreviewNavigationButton.tsx and imagePreviewGeometry.ts in the app's source.
// A dark backdrop over the window, the picture fitted with 80 px clear around
// it, Previous and Next at the sides, Download and Close at the top right and
// the zoom pill at the foot. The picture grows out of its thumbnail over 250 ms,
// and a double click zooms to max(100%, twice the fit) about the pointer in 200 ms.
// DRAWN: the preview's layout comes from the app's source, not from a screenshot.
import { bezier, lerp, span } from './motion.mjs';
import { H, W, h, icon, image, label, place, px } from './kit.mjs';

export const PREVIEW_ICONS = ['chevron-left', 'chevron-right', 'download', 'x', 'minus', 'plus'];
const FIT_PADDING = 80, FIT_SNAP = .05, DPR = 1.25, TOP = 14;
const STAGE = { w: W, h: H - TOP };
const morphEase = bezier(.16, 1, .3, 1);
const standard = bezier(.2, 0, 0, 1);
const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

// The app's own layout, for a window this size at 125% scaling.
function layoutFor(natural) {
  const base = { w: natural[0] / DPR, h: natural[1] / DPR };
  const contain = Math.min((STAGE.w - 2 * FIT_PADDING) / base.w, (STAGE.h - 2 * FIT_PADDING) / base.h);
  const raw = Math.min(1, contain);
  return { base, fit: 1 - raw <= FIT_SNAP ? 1 : raw };
}
function clampView({ base, fit }, view) {
  const axis = (position, size, stage) => {
    const shown = size * view.zoom;
    if (shown > stage) return clamp(position, stage - shown, 0);
    const centered = (stage - shown) / 2;
    const room = Math.min(centered, Math.max(0, (shown - size * fit) / 2));
    return clamp(position, centered - room, centered + room);
  };
  return { zoom: view.zoom, x: axis(view.x, base.w, STAGE.w), y: axis(view.y, base.h, STAGE.h) };
}
const fitView = layout => clampView(layout, {
  zoom: layout.fit,
  x: (STAGE.w - layout.base.w * layout.fit) / 2,
  y: (STAGE.h - layout.base.h * layout.fit) / 2,
});
// A double click at `anchor` (window px): the image point under it stays under it.
function zoomedView(layout, [ax, ay]) {
  const from = fitView(layout);
  const zoom = Math.max(1, 2 * layout.fit);
  const ratio = zoom / from.zoom, y = ay - TOP;
  return clampView(layout, { zoom, x: ax - (ax - from.x) * ratio, y: y - (y - from.y) * ratio });
}

export function buildPreview(parent, { srcs, natural }) {
  const layout = layoutFor(natural);
  const rest = fitView(layout);
  const box = view => ({ x: view.x, y: view.y + TOP, w: layout.base.w * view.zoom, h: layout.base.h * view.zoom });
  const fit = { ...box(rest), percent: Math.round(layout.fit * 100) };
  const root = h('div', 'layer', parent);
  const back = place(h('div', 'ipback', root), 0, TOP, W, H - TOP);
  const frame = place(h('div', 'ipframe', root), fit.x, fit.y, fit.w, fit.h);
  const pictures = srcs.map(src => image(frame, null, src, 0, 0));
  const chrome = h('div', 'layer', root);
  const midY = TOP + STAGE.h / 2 - 16;
  const button = (name, x, y) => {
    const node = place(h('div', 'ipbtn', chrome), x, y, 32, 32);
    icon(node, name, 8, 8, 16, '#fff');
    return node;
  };
  const prev = button('chevron-left', 16, midY);
  const next = button('chevron-right', W - 48, midY);
  const close = button('x', W - 48, TOP + 16);
  button('download', W - 88, TOP + 16);
  const pillW = 120;
  const pill = place(h('div', 'ippill', chrome), (W - pillW) / 2, H - 16 - 36, pillW, 36);
  icon(pill, 'minus', 10, 10, 16, '#fff');
  icon(pill, 'plus', pillW - 26, 10, 16, '#fff');
  const percent = label(pill, `${fit.percent}%`, 0, 8, { size: 13, color: '#fff' });
  percent.style.width = px(pillW);
  percent.style.textAlign = 'center';
  // Where the buttons are, in window px.
  const at = node => ({ x: node.offsetLeft, y: node.offsetTop, w: 32, h: 32 });
  const boxes = { next: at(next), close: at(close) };
  // state: { from: thumbnail box, to, open, shut (seconds), index, over: 'next' | 'close' | null,
  //          zoom: { at: when the double click lands, anchor: [x, y] in window px } }
  const pose = (t, { from, to = from, open, shut = Infinity, index, over, zoom }) => {
    const shown = t >= open && t < shut + .25;
    root.style.visibility = shown ? 'inherit' : 'hidden';
    if (!shown) return;
    const closing = t >= shut;
    const u = closing ? 1 - morphEase(span(t, shut, shut + .25)) : morphEase(span(t, open, open + .25));
    const a = closing ? to : from;
    let target = fit;
    let shownZoom = layout.fit;
    if (zoom && t >= zoom.at) {
      const end = zoomedView(layout, zoom.anchor);
      const k = standard(span(t, zoom.at, zoom.at + .2));
      const view = { x: lerp(rest.x, end.x, k), y: lerp(rest.y, end.y, k), zoom: lerp(rest.zoom, end.zoom, k) };
      target = box(view);
      shownZoom = view.zoom;
    }
    place(frame, lerp(a.x, target.x, u), lerp(a.y, target.y, u), lerp(a.w, target.w, u), lerp(a.h, target.h, u));
    const fade = closing ? 1 - span(t, shut, shut + .25) : span(t, open, open + .18);
    back.style.opacity = fade;
    chrome.style.opacity = fade;
    pictures.forEach((node, i) => { node.style.visibility = i === index ? 'inherit' : 'hidden'; });
    prev.style.opacity = index === 0 ? .6 : 1;
    next.style.opacity = index === srcs.length - 1 ? .6 : 1;
    next.classList.toggle('over', over === 'next');
    close.classList.toggle('over', over === 'close');
    const text = `${Math.round(shownZoom * 100)}%`;
    if (percent.textContent !== text) percent.textContent = text;
  };
  return { pose, fit, ...boxes, zoomedBox: anchor => box(zoomedView(layout, anchor)) };
}
