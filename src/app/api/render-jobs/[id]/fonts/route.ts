import { azureToken } from "@/server/azure-identity";
import { env } from "@/server/env";
import { HttpError, json, route } from "@/server/http";
import { authorizeRender } from "@/server/renders";

type Context = { params: Promise<{ id: string }> };

const STORAGE = "https://storage.azure.com/";

/**
 * Fonts the kit measures against that the repo can't ship. They live in a private container;
 * the render machine fetches them here so it never holds a storage credential.
 */
export const GET = route(async (request, { params }: Context) => {
  const { id } = await params;
  const render = await authorizeRender(id, request);
  if (render.state !== "running") throw new HttpError(409, "Start the render first");
  const container = env().PROMO_FONTS_CONTAINER_URL?.replace(/\/+$/, "");
  const name = new URL(request.url).searchParams.get("name");
  if (!container) {
    if (name) throw new HttpError(404, "Font not found");
    return json({ fonts: [] });
  }
  const headers = {
    Authorization: `Bearer ${await azureToken(STORAGE)}`,
    "x-ms-version": "2023-11-03",
  };
  if (!name) {
    const response = await fetch(`${container}?restype=container&comp=list`, {
      headers,
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new HttpError(502, "Couldn't list fonts");
    const xml = await response.text();
    const fonts = [...xml.matchAll(/<Name>([^<]+)<\/Name>/g)]
      .map((match) => match[1])
      .filter((font) => /^[\w .()-]+\.(ttf|otf|ttc)$/i.test(font));
    return json({ fonts });
  }
  if (!/^[\w .()-]+\.(ttf|otf|ttc)$/i.test(name)) throw new HttpError(400, "Invalid font name");
  const response = await fetch(`${container}/${encodeURIComponent(name)}`, {
    headers,
    signal: AbortSignal.timeout(60_000),
  });
  if (response.status === 404) throw new HttpError(404, "Font not found");
  if (!response.ok || !response.body) throw new HttpError(502, "Couldn't fetch the font");
  return new Response(response.body, {
    headers: { "Content-Type": "application/octet-stream", "Cache-Control": "no-store" },
  });
});
