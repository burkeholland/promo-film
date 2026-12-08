import {
  HttpError,
  requireActor,
  requireWatchAccess,
  route,
} from "@/server/http";
import { isWatchableCut } from "@/server/projects";
import { getVideoStorage } from "@/server/video-storage";
import { cutDownloadBase, getVideoCut } from "@/server/videos";

type Context = { params: Promise<{ id: string }> };

/** RFC 6266: an ASCII fallback plus the exact UTF-8 name, so "Café 🎬.mp4" survives. */
export function contentDisposition(name: string, type: "inline" | "attachment" = "inline"): string {
  const ascii = name.normalize("NFKD").replace(/[^\x20-\x7e]/g, "").replace(/["\\]/g, "").trim();
  const fallback = /[a-z0-9]/i.test(ascii.replace(/\.[a-z0-9]{1,8}$/i, "")) ? ascii : "video.mp4";
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${type}; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

function byteRange(header: string | null, size: number) {
  if (!header) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!match) throw new HttpError(416, "Invalid byte range");
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  if (!(start <= end) || end >= size) throw new HttpError(416, "Invalid byte range");
  return { start, end };
}

export const GET = route(async (request, { params }: Context) => {
  const actor = await requireActor(request);
  const { id } = await params;
  const cut = await getVideoCut(id);
  if (!cut) throw new HttpError(404, "Video not found");
  const { project, role } = await requireWatchAccess(cut.projectId, actor);
  if (!role && !(await isWatchableCut(project, cut.id))) throw new HttpError(404, "Video not found");
  const download = new URL(request.url).searchParams.has("download");
  if (download && !role) throw new HttpError(403, "Ask the owner to add you to download this video");
  const range = byteRange(request.headers.get("range"), cut.size);
  // ?download=1 saves the file as "project-title-v3.mp4" instead of playing it.
  const disposition = download
    ? contentDisposition(`${await cutDownloadBase(cut)}.mp4`, "attachment")
    : contentDisposition(cut.name);
  const stream = await getVideoStorage().stream(cut.storageKey, range ?? undefined);
  const headers = new Headers({
    "Content-Type": cut.mime,
    "Accept-Ranges": "bytes",
    "Cache-Control": "private, max-age=3600",
    "Content-Disposition": disposition,
    "Content-Length": String(range ? range.end - range.start + 1 : cut.size),
  });
  if (range) headers.set("Content-Range", `bytes ${range.start}-${range.end}/${cut.size}`);
  return new Response(stream, { status: range ? 206 : 200, headers });
});
