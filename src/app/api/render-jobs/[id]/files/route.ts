import { HttpError, route } from "@/server/http";
import { readPreviewSource } from "@/server/repo-files";
import { authorizeRender, renderProject } from "@/server/renders";

type Context = { params: Promise<{ id: string }> };

/** One file of the project at the render's commit. */
export const GET = route(async (request, { params }: Context) => {
  const { id } = await params;
  const render = await authorizeRender(id, request);
  if (render.state !== "running") throw new HttpError(409, "Start the render first");
  const filePath = new URL(request.url).searchParams.get("path");
  if (!filePath) throw new HttpError(400, "A file path is required");
  const source = await readPreviewSource(await renderProject(render), render.sha, filePath, { anyFile: true });
  return new Response(await source.open(), {
    headers: {
      "Content-Type": "application/octet-stream",
      "Content-Length": String(source.size),
      "Cache-Control": "no-store",
    },
  });
});
