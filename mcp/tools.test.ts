import { describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createPromoStudioServer, createStudioClient, listToolNames, type StudioClient } from "./tools";

describe("MCP tool contract", () => {
  it("exposes the approved project and note tools", () => {
    expect(listToolNames()).toEqual([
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
    ]);
  });

  it("sends the agent token only to the configured studio origin", async () => {
    let seen: Request | null = null;
    const fetchImpl: typeof fetch = async (input, init) => {
      seen = new Request(input, init);
      return Response.json({ ok: true });
    };
    const client = createStudioClient("https://studio.example.com", "pfs_test", fetchImpl);
    await client.request("GET", "/api/projects");
    expect(seen!.url).toBe("https://studio.example.com/api/projects");
    expect(seen!.headers.get("authorization")).toBe("Bearer pfs_test");
  });

  it("returns object structuredContent that an SDK client accepts", async () => {
    const studio: StudioClient = {
      baseUrl: "https://studio.example.com",
      async request<T extends Record<string, unknown>>(_method: string, path: string) {
        if (path === "/api/projects") return { projects: [{ id: "p1" }] } as unknown as T;
        if (path.startsWith("/api/projects/p1/notes")) return { notes: [{ id: "n1", status: "open" }] } as unknown as T;
        throw new Error(`unexpected ${path}`);
      },
    };
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const server = createPromoStudioServer(studio);
    await server.connect(serverTransport);
    const client = new Client({ name: "test", version: "1.0.0" });
    await client.connect(clientTransport);
    const projects = await client.callTool({ name: "list_projects", arguments: {} });
    expect(projects.isError).toBeFalsy();
    expect(projects.structuredContent).toEqual({ projects: [{ id: "p1" }] });
    const notes = await client.callTool({ name: "list_notes", arguments: { projectId: "p1", status: "open" } });
    expect(notes.structuredContent).toEqual({ notes: [{ id: "n1", status: "open" }] });
    await client.close();
    await server.close();
  });
  it("drives the note lifecycle without a resolve tool", async () => {
    const calls: string[] = [];
    const studio: StudioClient = {
      baseUrl: "https://studio.example.com",
      async request<T extends Record<string, unknown>>(method: string, path: string, body?: unknown) {
        calls.push(`${method} ${path} ${body ? JSON.stringify(body) : ""}`.trim());
        return { note: { id: "n1" } } as unknown as T;
      },
    };
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const server = createPromoStudioServer(studio);
    await server.connect(serverTransport);
    const client = new Client({ name: "test", version: "1.0.0" });
    await client.connect(clientTransport);
    const tools = (await client.listTools()).tools.map((tool) => tool.name);
    expect(tools).not.toContain("resolve_note");
    const args = { projectId: "p1", noteId: "n1" };
    await client.callTool({ name: "get_note", arguments: args });
    await client.callTool({ name: "post_progress", arguments: { ...args, message: "Working", percent: 50 } });
    const sha = "2".repeat(40);
    const ready = await client.callTool({ name: "mark_fix_ready", arguments: { ...args, commit: sha, summary: "Done" } });
    expect(ready.structuredContent).toEqual({ note: { id: "n1" } });
    await client.callTool({ name: "reply_to_note", arguments: { ...args, body: "Question?" } });
    expect(calls).toEqual([
      "GET /api/projects/p1/notes/n1",
      'POST /api/projects/p1/notes/n1/progress {"message":"Working","percent":50}',
      `POST /api/projects/p1/notes/n1/fix-ready {"commit":"${sha}","summary":"Done"}`,
      'POST /api/projects/p1/notes/n1/reply {"body":"Question?"}',
    ]);
    await client.close();
    await server.close();
  });
});