import { HttpError, requireActor, requireProjectAccess, route } from "@/server/http";
import { cutDownloadBase, getVideoCut } from "@/server/videos";
import { contentDisposition } from "../route";

type Context = { params: Promise<{ id: string }> };

/** The .srt captions a server render made for its MP4, named to match its download. */
export const GET = route(async (request, { params }: Context) => {
  const actor = await requireActor(request);
  const { id } = await params;
  const cut = await getVideoCut(id);
  if (!cut?.captions) throw new HttpError(404, "Captions not found");
  await requireProjectAccess(cut.projectId, actor, "view");
  const name = `${await cutDownloadBase(cut)}.srt`;
  return new Response(cut.captions, {
    headers: {
      "Content-Type": "application/x-subrip; charset=utf-8",
      "Cache-Control": "private, max-age=3600",
      "Content-Disposition": contentDisposition(name, "attachment"),
    },
  });
});
