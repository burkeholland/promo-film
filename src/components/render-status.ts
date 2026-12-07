export type RenderProgress = {
  state: "queued" | "running" | "done" | "failed";
  stage: string;
  progress: number;
  startedAt?: string | Date | null;
};

/** Until this much is done, the pace is too uneven to guess the time left. */
const ETA_MIN_PROGRESS = 0.1;
const ETA_MIN_ELAPSED_MS = 60_000;

export function timeLeft(render: RenderProgress, now = Date.now()): string | null {
  if (render.state !== "running" || !render.startedAt) return null;
  const elapsed = now - new Date(render.startedAt).getTime();
  const done = render.progress;
  if (!(elapsed >= ETA_MIN_ELAPSED_MS) || !(done >= ETA_MIN_PROGRESS) || done >= 1) return null;
  const minutes = Math.round((elapsed * (1 - done)) / done / 60_000);
  if (minutes < 1) return "under a minute left";
  if (minutes < 60) return `about ${minutes} min left`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return `about ${hours} h${rest ? ` ${rest} min` : ""} left`;
}

/** What the header says while an MP4 renders: the step, then how far along and how long to go. */
export function renderStatus(render: RenderProgress, now = Date.now()): { stage: string; detail: string } {
  if (render.state === "queued") return { stage: "Starting a render machine…", detail: "" };
  const parts = [`${Math.floor(Math.min(1, Math.max(0, render.progress)) * 100)}%`];
  const eta = timeLeft(render, now);
  if (eta) parts.push(eta);
  return { stage: render.stage || "Rendering", detail: parts.join(" · ") };
}
