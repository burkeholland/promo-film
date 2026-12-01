import { describe, expect, it } from "vitest";
import { createStudioClient, listToolNames } from "./tools";

describe("MCP tool contract", () => {
  it("exposes the approved project and note tools", () => {
    expect(listToolNames()).toEqual([
      "list_projects",
      "get_project",
      "list_notes",
      "claim_note",
      "resolve_note",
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
});
