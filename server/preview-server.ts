import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { and, eq } from "drizzle-orm";
import { getDb, schema } from "@/server/db";
import { env } from "@/server/env";
import { readPreviewSource, type ByteRange, type PreviewSource } from "@/server/repo-files";
import { verifyPreviewCapability } from "@/server/preview-token";
import { HttpError } from "@/server/http";

const shellFile = path.join(process.cwd(), "template", "lib", "preview.html");

function securityHeaders(channel: string | null = null): Record<string, string> {
  const parent = env().PROMO_STUDIO_URL;
  return {
    "cache-control": "private, no-store, max-age=0",
    "content-security-policy":
      `default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self' data:; connect-src 'self'; frame-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self' ${parent}`,
    "cross-origin-resource-policy": "same-origin",
    "permissions-policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
    "x-promo-preview-channel": channel ?? "",
  };
}

function reject(response: ServerResponse, status: number, message: string) {
  response.writeHead(status, {
    ...securityHeaders(),
    "content-type": "text/plain; charset=utf-8",
  });
  response.end(message);
}

function requestPath(request: IncomingMessage): string {
  try {
    return new URL(request.url ?? "/", "http://preview.invalid").pathname;
  } catch {
    return "";
  }
}

async function revisionFor(
  capability: string,
): Promise<{ project: typeof schema.projects.$inferSelect; revision: typeof schema.revisions.$inferSelect }> {
  const payload = verifyPreviewCapability(capability);
  const db = await getDb();
  const [row] = await db
    .select({ project: schema.projects, revision: schema.revisions })
    .from(schema.revisions)
    .innerJoin(schema.projects, eq(schema.projects.id, schema.revisions.projectId))
    .where(
      and(
        eq(schema.projects.id, payload.projectId),
        eq(schema.revisions.id, payload.revisionId),
      ),
    )
    .limit(1);
  if (!row) throw new HttpError(404, "Preview not found");
  const member = await db
    .select({ id: schema.projects.id })
    .from(schema.projects)
    .leftJoin(
      schema.projectMembers,
      and(
        eq(schema.projectMembers.projectId, schema.projects.id),
        eq(schema.projectMembers.userId, payload.userId),
      ),
    )
    .where(
      and(
        eq(schema.projects.id, payload.projectId),
        // The owner is also inserted as a member, but keeping this here makes access explicit.
        eq(schema.projectMembers.userId, payload.userId),
      ),
    )
    .limit(1);
  // Link viewers can watch the latest version while "Anyone with the link" is on.
  const linkViewer = row.project.linkAccess && row.project.activeRevisionId === row.revision.id;
  if (!member.length && !linkViewer) throw new HttpError(403, "Preview access expired");
  return row;
}

export function parseRange(header: string | undefined, size: number): ByteRange | null | "invalid" {
  if (!header) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  // Multi-range and other units are not supported; serving the whole file is allowed by RFC 9110.
  if (!match || (!match[1] && !match[2])) return null;
  let start: number;
  let end: number;
  if (!match[1]) {
    const suffix = Number(match[2]);
    if (suffix === 0) return "invalid";
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(match[1]);
    end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  }
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= size) {
    return "invalid";
  }
  return { start, end };
}

async function sendSource(
  request: IncomingMessage,
  response: ServerResponse,
  source: PreviewSource,
  channel: string,
) {
  const headers: Record<string, string> = {
    ...securityHeaders(channel),
    "content-type": source.mime,
    "accept-ranges": "bytes",
    etag: `"${createHash("sha256").update(source.etag).digest("base64url").slice(0, 32)}"`,
    // Bytes at a commit SHA never change. Uploaded assets can be replaced, so they are not cached.
    "cache-control": source.immutable
      ? "private, max-age=31536000, immutable"
      : "private, no-store, max-age=0",
  };
  if (request.headers["if-none-match"] === headers.etag && !request.headers.range) {
    response.writeHead(304, headers);
    response.end();
    return;
  }
  const range = parseRange(request.headers.range, source.size);
  if (range === "invalid") {
    response.writeHead(416, { ...securityHeaders(channel), "content-range": `bytes */${source.size}` });
    response.end();
    return;
  }
  const length = range ? range.end - range.start + 1 : source.size;
  response.writeHead(range ? 206 : 200, {
    ...headers,
    "content-length": String(length),
    ...(range ? { "content-range": `bytes ${range.start}-${range.end}/${source.size}` } : {}),
  });
  if (request.method === "HEAD" || length === 0) {
    response.end();
    return;
  }
  const stream = await source.open(range ?? undefined);
  await pipeline(Readable.fromWeb(stream as import("node:stream/web").ReadableStream), response);
}

function bridgeScript(channel: string) {
  const parentOrigin = JSON.stringify(env().PROMO_STUDIO_URL);
  const channelJson = JSON.stringify(channel);
  // Studio owns notes and exports, so the player's own Notes and Export controls are hidden and
  // its N key opens Studio's note box instead.
  // ?bare=1 hides the player's own bars so Studio can draw its controls around the picture.
  // ?bare=still also hides the caption and starts silent, for thumbnails and fix checks.
  return `<style>#notesBtn,#exportBtn,#exportMenu,#drawer{display:none!important}
html.bare .top,html.bare .dock,html.bare .caption,html.bare .caption-editor,html.bare .flash{display:none!important}
html.bare .app{grid-template-rows:minmax(0,1fr)!important}
html.bare,html.bare body,html.bare .room,html.bare .main{background:#000!important}
html.bare .room{padding:0!important}
html.bare .stage{border-radius:0!important;box-shadow:none!important}
html.still{color-scheme:light!important}
html.still,html.still body,html.still .room,html.still .main{background:transparent!important}</style>
<script>
(() => {
  const parentOrigin = ${parentOrigin};
  const channel = ${channelJson};
  const send = (type, detail = {}) => parent.postMessage({ source: "promo-film-preview", channel, type, ...detail }, parentOrigin);
  const bare = new URLSearchParams(location.search).get("bare");
  if (bare) document.documentElement.classList.add("bare");
  // Still panes stay silent until Studio turns their sound on with studio:sound. Each media
  // element's muted flag keeps what the player asks for, but the real flag also stays on while
  // the pane is silent, so the player's own per-frame muting can't bring the sound back.
  let silent = bare === "still";
  const media = new Set();
  const realMuted = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "muted");
  const own = (el) => {
    if (!el || media.has(el)) return;
    let wanted = realMuted.get.call(el);
    media.add(el);
    Object.defineProperty(el, "muted", {
      configurable: true,
      get: () => wanted,
      set: (value) => {
        wanted = Boolean(value);
        realMuted.set.call(el, wanted || silent);
      },
    });
    realMuted.set.call(el, wanted || silent);
  };
  if (bare === "still") {
    document.documentElement.classList.add("still");
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function (...args) {
      own(this);
      return play.apply(this, args);
    };
    own(document.getElementById("recording"));
  }
  const setSound = (on) => {
    silent = !on;
    for (const el of media) realMuted.set.call(el, el.muted || silent);
  };
  addEventListener("message", (event) => {
    if (event.source !== parent || event.origin !== parentOrigin || event.data?.channel !== channel) return;
    if (event.data.type === "studio:sound" && bare === "still") setSound(Boolean(event.data.on));
    if (!window.__preview) return;
    if (event.data.type === "studio:seek") window.__preview.seek(event.data.time);
    if (event.data.type === "studio:pause") window.__preview.play(false);
    if (event.data.type === "studio:play") window.__preview.play(true);
    if (event.data.type === "studio:mute") window.__preview.mute?.(Boolean(event.data.muted));
    if (event.data.type === "studio:state") send("state", { state: window.__preview.state() });
  });
  const report = () => {
    if (!window.__preview) return;
    const state = window.__preview.state();
    send("state", { state });
  };
  let last = "";
  setInterval(() => {
    const state = window.__preview?.state();
    const fingerprint = JSON.stringify(state);
    if (fingerprint !== last) {
      last = fingerprint;
      send("state", { state });
    }
  }, 250).unref?.();
  addEventListener("keydown", (event) => {
    const target = event.target;
    const typing = target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
    if (typing || event.ctrlKey || event.metaKey || event.altKey || event.key.toLowerCase() !== "n") return;
    event.preventDefault();
    event.stopImmediatePropagation();
    window.__preview?.play(false);
    send("note", { state: window.__preview?.state() });
  }, true);
  // A mute saved by the main player must not silence a check pane; Studio picks the pane's
  // sound instead. Unmute the player here without changing the saved setting.
  const unmuteStill = () => {
    if (bare !== "still" || !window.__preview?.state().muted || !window.__preview.mute) return;
    let saved = null;
    try { saved = localStorage.getItem("preview.muted"); } catch {}
    window.__preview.mute(false);
    try { if (saved === null) localStorage.removeItem("preview.muted"); else localStorage.setItem("preview.muted", saved); } catch {}
  };
  // The player boots after load, and play does nothing until the edit is in, so "ready" waits for it.
  const loaded = () => window.__preview && !window.__preview.state().loading;
  addEventListener("load", () => {
    const since = Date.now();
    const wait = () => {
      if (!loaded() && Date.now() - since < 20000) return void setTimeout(wait, 50);
      unmuteStill();
      report();
      send("ready");
    };
    setTimeout(wait, 0);
  });
})();
</script>`;
}

/** Decodes each path segment once. An encoded slash, backslash or NUL would change the path, so it is refused. */
export function decodePreviewPath(raw: string): string | null {
  const parts: string[] = [];
  for (const segment of raw.split("/")) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      return null;
    }
    if (/[/\\\0]/.test(decoded)) return null;
    parts.push(decoded);
  }
  return parts.join("/");
}

function translatePath(raw: string): string {
  if (raw.startsWith("media/")) return `assets/video/${raw.slice("media/".length)}`;
  if (raw.startsWith("sounds/")) return `assets/sounds/${raw.slice("sounds/".length)}`;
  return raw;
}

async function serve(
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  // The capability in the path is the only credential. A browser may still attach cookies set for
  // a parent domain, so they are dropped here and nothing below can read them.
  delete request.headers.cookie;
  delete request.headers.authorization;
  if (request.method !== "GET" && request.method !== "HEAD") {
    return reject(response, 405, "Preview origin is read-only");
  }
  const pathname = requestPath(request);
  const match = /^\/v\/([^/]+)\/(.*)$/.exec(pathname);
  if (!match) return reject(response, 404, "Preview not found");
  const capability = decodePreviewPath(match[1]);
  const raw = decodePreviewPath(match[2] ?? "");
  if (capability === null || raw === null) return reject(response, 404, "Preview not found");
  const channel = new URL(request.url ?? "/", "http://preview.invalid").searchParams.get(
    "channel",
  );
  const context = await revisionFor(capability);
  if (!raw || raw === "index.html") {
    const html = await readFile(shellFile, "utf8");
    const safeChannel = /^[a-z0-9_-]{16,100}$/i.test(channel ?? "")
      ? channel!
      : "preview-channel";
    const bridged = html.replace("</body>", `${bridgeScript(safeChannel)}</body>`);
    response.writeHead(200, {
      ...securityHeaders(safeChannel),
      "content-type": "text/html; charset=utf-8",
      "content-length": Buffer.byteLength(bridged),
    });
    response.end(request.method === "HEAD" ? undefined : bridged);
    return;
  }
  if (raw === "events") {
    response.writeHead(200, {
      ...securityHeaders(channel),
      "content-type": "text/event-stream",
      "connection": "keep-alive",
      "x-accel-buffering": "no",
    });
    response.write("retry: 1000\n\n");
    const timer = setInterval(() => response.write(": ping\n\n"), 15_000);
    timer.unref();
    request.on("close", () => clearInterval(timer));
    response.on("close", () => clearInterval(timer));
    return;
  }
  if (raw === "scenes") {
    const text = JSON.stringify([]);
    response.writeHead(200, {
      ...securityHeaders(channel),
      "content-type": "application/json; charset=utf-8",
      "content-length": Buffer.byteLength(text),
    });
    response.end(text);
    return;
  }
  if (raw === "notes" || raw === "export") {
    return reject(response, 403, "Review data belongs to the main app origin");
  }
  const sourcePath = translatePath(raw);
  const source = await readPreviewSource(context.project, context.revision.sha, sourcePath);
  await sendSource(request, response, source, channel ?? "preview-channel");
}

export function createPreviewServer() {
  return createServer((request, response) => {
    serve(request, response).catch((error) => {
      if ((error as { code?: string }).code === "ERR_STREAM_PREMATURE_CLOSE") return;
      if (response.headersSent) {
        response.destroy();
        return;
      }
      if (error instanceof HttpError) reject(response, error.status, error.message);
      else {
        console.error("[preview] unexpected error", error);
        reject(response, 500, "Preview failed");
      }
    });
  });
}
