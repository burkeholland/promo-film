import { once } from "node:events";
import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeDb } from "@/server/db";
import { removeRepoFolder } from "@/server/github";
import type { Actor } from "@/server/http";

const actor: Actor = {
  id: "folder-owner",
  login: "folder-owner",
  name: null,
  image: null,
  agent: null,
  tokenId: null,
  scope: null,
  projectIds: null,
  siteRole: "creator",
};

describe("removing a project's folder from GitHub", () => {
  let github: Server;
  const calls: Array<{ method: string; url: string; body: Record<string, unknown> | null }> = [];
  let refStatus = 200;

  beforeAll(async () => {
    github = createServer(async (request, response) => {
      let raw = "";
      for await (const chunk of request) raw += chunk;
      const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : null;
      const url = request.url ?? "";
      calls.push({ method: request.method ?? "", url, body });
      const send = (status: number, value: unknown) =>
        response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value));
      const who = url.match(/\/collaborators\/([^/]+)\/permission/);
      if (who) return send(200, { permission: who[1] === "folder-owner" ? "admin" : "read" });
      if (url.endsWith("/git/ref/heads%2Fmain") || url.endsWith("/git/ref/heads/main")) {
        return send(200, { object: { sha: "head" } });
      }
      if (url.endsWith("/git/commits/head")) return send(200, { sha: "head", tree: { sha: "root" } });
      if (url.includes("/git/trees/root")) {
        return send(200, {
          truncated: false,
          tree: [
            { path: "talk", type: "tree", mode: "040000" },
            { path: "talk/film/edit.mjs", type: "blob", mode: "100644" },
            { path: "talk/media/a.png", type: "blob", mode: "100644" },
            { path: "talk-two/film/edit.mjs", type: "blob", mode: "100644" },
            { path: "README.md", type: "blob", mode: "100644" },
          ],
        });
      }
      if (url.endsWith("/git/trees") && request.method === "POST") return send(201, { sha: "newtree" });
      if (url.endsWith("/git/commits") && request.method === "POST") return send(201, { sha: "newcommit" });
      if (request.method === "PATCH") {
        return refStatus === 200 ? send(200, { object: { sha: "newcommit" } }) : send(refStatus, { message: "no" });
      }
      send(404, { message: "Not Found" });
    });
    github.listen(0, "127.0.0.1");
    await once(github, "listening");
    const address = github.address();
    if (!address || typeof address === "string") throw new Error("fake GitHub did not listen");
    delete process.env.GITHUB_MOCK;
    process.env.GITHUB_TOKEN = "token";
    process.env.GITHUB_API_URL = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => github.close(() => resolve()));
    delete process.env.GITHUB_API_URL;
    delete process.env.GITHUB_TOKEN;
    await closeDb();
  });

  const project = { repoOwner: "acme", repoName: "films", repoBranch: "main", repoPath: "talk" };

  it("deletes every file under the folder, and only that folder, in one commit", async () => {
    await expect(removeRepoFolder(actor, project, "Remove talk")).resolves.toBe("newcommit");
    const tree = calls.find((call) => call.method === "POST" && call.url.endsWith("/git/trees"));
    expect(tree?.body).toEqual({
      base_tree: "root",
      tree: [
        { path: "talk/film/edit.mjs", mode: "100644", type: "blob", sha: null },
        { path: "talk/media/a.png", mode: "100644", type: "blob", sha: null },
      ],
    });
    const commit = calls.find((call) => call.method === "POST" && call.url.endsWith("/git/commits"));
    expect(commit?.body).toMatchObject({ tree: "newtree", parents: ["head"] });
    const ref = calls.find((call) => call.method === "PATCH");
    expect(ref?.body).toEqual({ sha: "newcommit", force: false });
  });

  it("refuses the top folder and a folder that isn't there", async () => {
    await expect(removeRepoFolder(actor, { ...project, repoPath: "" }, "x")).rejects.toMatchObject({ status: 400 });
    await expect(removeRepoFolder(actor, { ...project, repoPath: "gone" }, "x")).rejects.toMatchObject({ status: 404 });
  });

  it("won't remove a folder for someone who can't write to the repo", async () => {
    calls.length = 0;
    await expect(removeRepoFolder({ ...actor, login: "viewer" }, project, "x")).rejects.toMatchObject({ status: 403 });
    expect(calls.some((call) => call.method !== "GET")).toBe(false);
  });

  it("says plainly when GitHub won't take the commit", async () => {
    refStatus = 422;
    await expect(removeRepoFolder(actor, project, "x")).rejects.toMatchObject({ status: 409 });
    refStatus = 403;
    await expect(removeRepoFolder(actor, project, "x")).rejects.toMatchObject({ status: 403 });
  });
});
