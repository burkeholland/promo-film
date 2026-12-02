import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const baseUrl = (process.env.PROMO_STUDIO_URL ?? "http://localhost:3000").replace(/\/$/, "");
const token = process.env.PROMO_STUDIO_TOKEN;

if (!token) {
  throw new Error("Set PROMO_STUDIO_TOKEN to an agent key before running the MCP smoke test.");
}

const client = new Client({ name: "promo-studio-smoke", version: "1.0.0" });
await client.connect(
  new StreamableHTTPClientTransport(new URL(`${baseUrl}/api/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  }),
);

try {
  const names = new Set((await client.listTools()).tools.map((tool) => tool.name));
  const required = [
    "list_projects",
    "get_project",
    "list_notes",
    "get_note",
    "claim_note",
    "post_progress",
    "mark_fix_ready",
    "reply_to_note",
    "get_frame",
    "attach_cut",
    "watch",
  ];
  const missing = required.filter((name) => !names.has(name));
  if (missing.length) throw new Error(`MCP server is missing tools: ${missing.join(", ")}`);
  if (names.has("resolve_note")) throw new Error("Agents must not be able to resolve notes.");

  const listed = await client.callTool({ name: "list_projects", arguments: {} });
  const projects = (listed.structuredContent as { projects?: Array<{ id: string }> } | undefined)?.projects;
  if (listed.isError || !Array.isArray(projects)) {
    throw new Error(`list_projects did not return { projects }: ${JSON.stringify(listed)}`);
  }
  let notesChecked = 0;
  if (projects[0]) {
    const notes = await client.callTool({ name: "list_notes", arguments: { projectId: projects[0].id } });
    if (notes.isError || !Array.isArray((notes.structuredContent as { notes?: unknown })?.notes)) {
      throw new Error(`list_notes did not return { notes }: ${JSON.stringify(notes)}`);
    }
    notesChecked = 1;
  }

  console.log(
    `MCP smoke test passed (${required.length} tools, list_projects returned ${projects.length}, list_notes checked on ${notesChecked} project, at ${baseUrl}).`,
  );
} finally {
  await client.close();
}
