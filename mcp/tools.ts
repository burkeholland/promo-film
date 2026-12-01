import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { CfWorkerJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/cfworker";
import { z } from "zod";

export const SERVER_INFO = { name: "promo-film-studio", version: "0.1.0" };
const READ_ONLY = Object.freeze({
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
});
const WRITE = Object.freeze({
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
});

export interface StudioClient {
  baseUrl: string;
  request<T extends Record<string, unknown> = Record<string, unknown>>(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<T>;
}

export function createStudioClient(
  baseUrl: string,
  token: string,
  fetchImpl: typeof fetch = fetch,
): StudioClient {
  const base = baseUrl.replace(/\/$/, "");
  return {
    baseUrl: base,
    async request<T extends Record<string, unknown>>(method: string, path: string, body?: unknown) {
      const response = await fetchImpl(`${base}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/json",
          "Content-Type": "application/json",
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const data: unknown = await response.json().catch(() => ({}));
      if (!response.ok) {
        const message =
          typeof data === "object" &&
          data !== null &&
          "error" in data &&
          typeof data.error === "string"
            ? data.error
            : "Request failed";
        throw new Error(
          `${method} ${path} failed (${response.status}): ${message}`,
        );
      }
      if (typeof data !== "object" || data === null || Array.isArray(data)) {
        throw new Error(`${method} ${path} returned an invalid response`);
      }
      return data as T;
    },
  };
}

// MCP requires structuredContent to be an object, so every tool returns a named field.
function result(data: Record<string, unknown>) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }],
    structuredContent: data,
  };
}

export function createPromoStudioServer(client: StudioClient) {
  const server = new McpServer(SERVER_INFO, {
    instructions:
      "Promo Film Studio is a collaborative promo-film review room. Claim a note before resolving it, then resolve it with the pushed full commit SHA and a one-line reply.",
    jsonSchemaValidator: new CfWorkerJsonSchemaValidator(),
  });

  server.registerTool(
    "list_projects",
    {
      title: "List projects",
      description: "List promo-film review projects available to this token.",
      inputSchema: {},
      annotations: READ_ONLY,
    },
    async () => result({ projects: (await client.request("GET", "/api/projects")).projects }),
  );

  server.registerTool(
    "get_project",
    {
      title: "Get project",
      description: "Get a project, linked repository, immutable revisions, and milestone cuts.",
      inputSchema: { projectId: z.string() },
      annotations: READ_ONLY,
    },
    async ({ projectId }) => result({ project: (await client.request("GET", `/api/projects/${projectId}`)).project }),
  );

  server.registerTool(
    "list_notes",
    {
      title: "List notes",
      description: "List frame-pinned review notes and revision metadata.",
      inputSchema: {
        projectId: z.string(),
        status: z.enum(["open", "claimed", "resolved"]).optional(),
      },
      annotations: READ_ONLY,
    },
    async ({ projectId, status }) =>
      result({
        notes: (
          await client.request(
            "GET",
            `/api/projects/${projectId}/notes${status ? `?status=${status}` : ""}`,
          )
        ).notes,
      }),
  );

  server.registerTool(
    "claim_note",
    {
      title: "Claim note",
      description: "Atomically claim an open review note. A competing claim returns an error.",
      inputSchema: { projectId: z.string(), noteId: z.string() },
      annotations: WRITE,
    },
    async ({ projectId, noteId }) =>
      result({
        note: (
          await client.request(
            "POST",
            `/api/projects/${projectId}/notes/${noteId}/claim`,
          )
        ).note,
      }),
  );

  server.registerTool(
    "resolve_note",
    {
      title: "Resolve note",
      description: "Resolve a claimed note with the full pushed commit SHA and one-line reply.",
      inputSchema: {
        projectId: z.string(),
        noteId: z.string(),
        commit: z.string(),
        reply: z.string().min(1),
      },
      annotations: WRITE,
    },
    async ({ projectId, noteId, commit, reply }) =>
      result({
        note: (
          await client.request(
            "POST",
            `/api/projects/${projectId}/notes/${noteId}/resolve`,
            { commit, reply },
          )
        ).note,
      }),
  );

  server.registerTool(
    "get_frame",
    {
      title: "Get referenced frame",
      description:
        "Get the exact frame metadata and a short-lived isolated preview locator. The MVP does not render a server-side screenshot.",
      inputSchema: { projectId: z.string(), noteId: z.string() },
      annotations: READ_ONLY,
    },
    async ({ projectId, noteId }) => {
      const { note } = await client.request<{
        note: {
          revisionId: string;
          revision: { sha: string };
          cutTime: number;
          frame: number;
          scene: string;
          sceneTime: number;
        };
      }>(
        "GET",
        `/api/projects/${projectId}/notes/${noteId}`,
      );
      const preview = await client.request<{ previewUrl: string; expiresIn: number }>(
        "POST",
        `/api/projects/${projectId}/preview`,
        { revisionId: note.revisionId },
      );
      const url = new URL(preview.previewUrl);
      url.hash = `t=${note.cutTime}`;
      return result({
        frame: {
          projectId,
          noteId,
          revisionId: note.revisionId,
          revisionSha: note.revision.sha,
          cutTime: note.cutTime,
          frame: note.frame,
          scene: note.scene,
          sceneTime: note.sceneTime,
        },
        previewUrl: url.toString(),
        expiresIn: preview.expiresIn,
      });
    },
  );

  server.registerTool(
    "attach_cut",
    {
      title: "Attach milestone cut",
      description:
        "Attach a completed chunk upload to its project revision. Start and upload chunks through the REST upload endpoints first.",
      inputSchema: { projectId: z.string(), uploadId: z.string() },
      annotations: WRITE,
    },
    async ({ projectId, uploadId }) =>
      result({
        cut: (
          await client.request(
            "POST",
            `/api/projects/${projectId}/cuts/${uploadId}/complete`,
          )
        ).cut,
      }),
  );

  server.registerTool(
    "watch",
    {
      title: "Watch for review notes",
      description:
        "Long-poll project events in commit order. Pass the returned cursor (an event sequence number) as since on the next call to get only newer events; omit it to start from the beginning.",
      inputSchema: {
        projectId: z.string(),
        since: z.string().nullable().optional(),
        wait: z.number().int().min(0).max(25).default(25),
      },
      annotations: READ_ONLY,
    },
    async ({ projectId, since, wait }) =>
      result(
        await client.request(
          "GET",
          `/api/projects/${projectId}/events?wait=${wait}${since ? `&since=${encodeURIComponent(since)}` : ""}`,
        ),
      ),
  );

  return server;
}

export function listToolNames() {
  return [
    "list_projects",
    "get_project",
    "list_notes",
    "claim_note",
    "resolve_note",
    "get_frame",
    "attach_cut",
    "watch",
  ];
}
