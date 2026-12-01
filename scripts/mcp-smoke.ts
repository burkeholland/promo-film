export {};

const baseUrl = (process.env.PROMO_STUDIO_URL ?? "http://localhost:3000").replace(/\/$/, "");
const token = process.env.PROMO_STUDIO_TOKEN;

if (!token) {
  throw new Error("Set PROMO_STUDIO_TOKEN to an agent key before running the MCP smoke test.");
}

const response = await fetch(`${baseUrl}/api/mcp`, {
  method: "POST",
  headers: {
    Authorization: `Bearer ${token}`,
    Accept: "application/json, text/event-stream",
    "Content-Type": "application/json",
  },
  body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
});
const body = (await response.json()) as {
  error?: { message?: string };
  result?: { tools?: Array<{ name: string }> };
};

if (!response.ok || body.error) {
  throw new Error(`MCP tools/list failed (${response.status}): ${body.error?.message ?? "unknown error"}`);
}

const names = new Set(body.result?.tools?.map((tool) => tool.name) ?? []);
const required = [
  "list_projects",
  "get_project",
  "list_notes",
  "claim_note",
  "resolve_note",
  "get_frame",
  "attach_cut",
  "watch",
];
const missing = required.filter((name) => !names.has(name));
if (missing.length) throw new Error(`MCP server is missing tools: ${missing.join(", ")}`);

console.log(`MCP smoke test passed (${required.length} tools available at ${baseUrl}).`);
