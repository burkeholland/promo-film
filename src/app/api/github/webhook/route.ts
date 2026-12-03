import { json, HttpError, route } from "@/server/http";
import { receivePush, verifyWebhookSignature } from "@/server/github-webhook";

export const POST = route(async (request) => {
  if (request.headers.get("x-github-event") !== "push") {
    return json({ ignored: true });
  }
  const bytes = new Uint8Array(await request.arrayBuffer());
  verifyWebhookSignature(bytes, request.headers.get("x-hub-signature-256"));
  let payload: unknown;
  try {
    payload = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new HttpError(400, "Invalid GitHub webhook JSON");
  }
  const refreshed = await receivePush(payload as Parameters<typeof receivePush>[0]);
  return json({
    refreshed: refreshed.length,
    changed: refreshed.filter((item) => item.changed).length,
  });
});
