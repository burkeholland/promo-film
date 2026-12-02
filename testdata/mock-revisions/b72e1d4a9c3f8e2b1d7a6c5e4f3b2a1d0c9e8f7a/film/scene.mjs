const scene = new URLSearchParams(location.search).get("scene") || "demo";
const lengths = { title: 7.5, install: 8.1, demo: 14.3, settings: 8.7, "end-card": 8.4 };
const duration = lengths[scene] ?? 10;
document.body.dataset.scene = scene;
const fill = document.querySelector("#fill");

window.__film = {
  ready: Promise.resolve({ duration, width: 1536, height: 864 }),
  seek(time) {
    const at = Math.max(0, Math.min(duration, Number(time) || 0));
    if (fill) fill.style.width = `${Math.min(100, (at / duration) * 140)}%`;
  },
};
