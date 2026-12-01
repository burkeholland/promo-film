const progress = document.querySelector("#progress");
const state = document.querySelector("#state");
const duration = 6;

window.__film = {
  ready: Promise.resolve({ duration, width: 1536, height: 864 }),
  seek(time) {
    const at = Math.max(0, Math.min(duration, Number(time) || 0));
    progress.style.width = `${(at / duration) * 100}%`;
    state.textContent = `Review time ${at.toFixed(2)} seconds.`;
  },
};
