import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { readRequestBody } from "@modelcontextprotocol/sdk/server/requestBody.js";
import { env } from "@/server/env";
import { HttpError, json, resolveApiToken, route } from "@/server/http";
import {
  createPromoStudioServer,
  createStudioClient,
  listToolNames,
  SERVER_INFO,
} from "../../../../mcp/tools";

export const dynamic = "force-dynamic";
const MAX_BODY = 512_000;

export const GET = route(async (request) => {
  if (request.headers.get("accept")?.includes("text/event-stream")) {
    return json(
      { error: "This stateless MCP endpoint accepts POST JSON-RPC requests." },
      { status: 405, headers: { Allow: "POST" } },
    );
  }
  return json({
    name: SERVER_INFO.name,
    version: SERVER_INFO.version,
    transport: "streamable-http",
    tools: listToolNames(),
    auth: "Authorization: Bearer <agent key>",
  });
});

async function serve(request: Request) {
  const authorization = request.headers.get("authorization");
  const token =
    authorization?.toLowerCase().startsWith("bearer ")
      ? authorization.slice(7).trim()
      : "";
  if (!token) throw new HttpError(401, "Authorization: Bearer <agent key> is required");
  if (!(await resolveApiToken(token))) throw new HttpError(401, "Invalid or revoked API token");
  const body = await readRequestBody(request, MAX_BODY);
  if (body.tooLarge) {
    await request.body?.cancel().catch(() => {});
    return json({ error: "MCP request is too large" }, { status: 413 });
  }
  const incoming = new Request(request.url, {
    method: request.method,
    headers: request.headers,
    body: body.text,
  });
  const server = createPromoStudioServer(
    createStudioClient(env().PROMO_STUDIO_URL, token),
  );
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
    enableDnsRebindingProtection: false,
    maxRequestBodySize: MAX_BODY,
  });
  await server.connect(transport);
  try {
    return await transport.handleRequest(incoming);
  } finally {
    await server.close().catch(() => {});
  }
}

export const POST = route(serve);
export const DELETE = route(async () =>
  json({ error: "This stateless MCP endpoint has no session to delete" }, { status: 405 }),
);
