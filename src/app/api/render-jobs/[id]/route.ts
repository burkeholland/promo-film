import { z } from "zod";
import { json, route } from "@/server/http";
import {
  authorizeRender,
  beginRenderUpload,
  claimRender,
  failRender,
  finishRender,
  reportRenderProgress,
} from "@/server/renders";

const body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("start") }),
  z.object({
    action: z.literal("progress"),
    stage: z.string().min(1).max(200),
    progress: z.number().min(0).max(1),
    log: z.string().max(1_000_000).optional(),
  }),
  z.object({
    action: z.literal("upload"),
    name: z.string().min(1).max(200),
    size: z.number().int().positive(),
  }),
  z.object({
    action: z.literal("finish"),
    captions: z.string().max(4_000_000).optional(),
    log: z.string().max(1_000_000).optional(),
  }),
  z.object({
    action: z.literal("fail"),
    error: z.string().min(1).max(2_000),
    log: z.string().max(1_000_000).optional(),
  }),
]);

type Context = { params: Promise<{ id: string }> };

/** The render machine reports here with the render's one-time token. */
export const POST = route(async (request, { params }: Context) => {
  const { id } = await params;
  const render = await authorizeRender(id, request);
  const input = body.parse(await request.json());
  switch (input.action) {
    case "start":
      return json(await claimRender(render));
    case "progress":
      return json(await reportRenderProgress(render, input));
    case "upload":
      return json(await beginRenderUpload(render, input), { status: 201 });
    case "finish":
      return json(await finishRender(render, input));
    case "fail":
      await failRender(render, input);
      return json({ ok: true });
  }
});
