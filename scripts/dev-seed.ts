/**
 * Dev only: fills a local dev server with a review that looks like the design mock: four people,
 * five scenes, notes along the timeline, a Copilot fix ready to check and three MP4 cuts.
 *
 * Start the server with PROMO_DEV_AUTH=1, GITHUB_MOCK=1, PROMO_ADMIN_LOGINS=burke,sara (sara creates
 * the projects) and GITHUB_MOCK_SHA=a1c9f02e4b7d3c8f9a0b1e2d3c4f5a6b7c8d9e0f (the five-scene fixture), then run
 * PROMO_STUDIO_URL=http://localhost:3200 npx tsx scripts/dev-seed.ts
 */
import { chromium, type APIRequestContext, type Browser } from "@playwright/test";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

const base = (process.env.PROMO_STUDIO_URL ?? "http://localhost:3200").replace(/\/$/, "");
const FIX = "b72e1d4a9c3f8e2b1d7a6c5e4f3b2a1d0c9e8f7a";
const FPS = 30;
const edge = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";

async function signIn(browser: Browser, login: string) {
  const context = await browser.newContext({ baseURL: base });
  const page = await context.newPage();
  for (let attempt = 0; ; attempt++) {
    try {
      await page.goto("/login", { waitUntil: "networkidle" });
      if (new URL(page.url()).pathname !== "/") {
        await page.getByLabel("Local test account").fill(login);
        await page.getByRole("button", { name: "Sign in locally" }).click();
        await page.waitForURL(`${base}/`, { timeout: 30_000 });
      }
      break;
    } catch (error) {
      if (attempt > 3) throw error;
    }
  }
  await page.close();
  return context.request;
}

async function call<T>(request: APIRequestContext, method: "get" | "post" | "put", url: string, data?: unknown): Promise<T> {
  const response = await request[method](url, data === undefined ? undefined : { data: data as never });
  if (!response.ok()) throw new Error(`${method.toUpperCase()} ${url}: ${response.status()} ${await response.text()}`);
  return (await response.json()) as T;
}

async function mcp(token: string, name: string, args: Record<string, unknown>) {
  const response = await fetch(`${base}/api/mcp`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/json, text/event-stream",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const body = await response.json();
  if (!response.ok || body.error || body.result?.isError) throw new Error(`${name}: ${JSON.stringify(body)}`);
  return body.result;
}

const scenes = [
  { scene: "title", start: 0 },
  { scene: "install", start: 7.5 },
  { scene: "demo", start: 15.6 },
  { scene: "settings", start: 29.9 },
  { scene: "end-card", start: 38.6 },
];
const at = (cutTime: number) => {
  const part = [...scenes].reverse().find((item) => cutTime >= item.start)!;
  return { cutTime, frame: Math.floor(cutTime * FPS), scene: part.scene, sceneTime: +(cutTime - part.start).toFixed(3) };
};

const browser = await chromium.launch(existsSync(edge) ? { executablePath: edge } : {});
try {
  const sara = await signIn(browser, "sara");
  const katie = await signIn(browser, "katie");
  const james = await signIn(browser, "james");
  const burke = await signIn(browser, "burke");

  const { project } = await call<{ project: { id: string; activeRevisionId: string } }>(sara, "post", "/api/projects", {
    title: "Expense assistant",
    kind: "live",
    repoOwner: "github",
    repoName: "promo-film",
    repoBranch: "main",
  });
  const id = project.id;
  for (const login of ["katie", "james", "burke"]) await call(sara, "post", `/api/projects/${id}/members`, { login });
  const revisionId = project.activeRevisionId;

  type Note = { id: string };
  const note = async (who: APIRequestContext, cutTime: number, body: string) =>
    (await call<{ note: Note }>(who, "post", `/api/projects/${id}/notes`, { revisionId, body, ...at(cutTime) })).note;

  await note(katie, 3.3, "Looks great! The assistant finds the right amount and date.");
  await note(james, 16.5, "Can we make the “Team meals” category the default? It's more common.");
  const focus = await note(sara, 24.1, "Looks good! The form fills in quickly and the focus stays on the right field.");
  const toggle = await note(katie, 32.9, "The settings toggle is hard to see. Can it be a little larger?");
  await note(burke, 40.2, "Hold the end card one more second so people can read it.");

  const { token } = await call<{ token: { token: string } }>(sara, "post", "/api/tokens", { name: "Dev seed agent" });
  for (const item of [focus, toggle]) {
    await call(sara, "post", `/api/projects/${id}/notes/${item.id}/assign`, { to: "agent" });
    await mcp(token.token, "claim_note", { projectId: id, noteId: item.id });
  }
  await mcp(token.token, "post_progress", { projectId: id, noteId: focus.id, message: "Editing film/scenes/demo.mjs", percent: 60 });
  await mcp(token.token, "post_progress", { projectId: id, noteId: toggle.id, message: "Editing film/scenes/settings.mjs", percent: 40 });
  await mcp(token.token, "mark_fix_ready", { projectId: id, noteId: focus.id, commit: FIX, summary: "Moved the click 6 frames later" });

  const bytes = readFileSync(path.join(process.cwd(), "testdata/milestone.mp4"));
  for (const name of ["Expense assistant v1.mp4", "Expense assistant v2.mp4", "Expense assistant v3.mp4"]) {
    const upload = await call<{ uploadId: string }>(sara, "post", `/api/projects/${id}/cuts`, {
      revisionId,
      name,
      mime: "video/mp4",
      size: bytes.length,
    });
    const part = await sara.put(`/api/projects/${id}/cuts/${upload.uploadId}/parts/0`, { data: bytes });
    if (!part.ok()) throw new Error(`upload part: ${part.status()}`);
    await call(sara, "post", `/api/projects/${id}/cuts/${upload.uploadId}/complete`, {});
  }
  console.log(JSON.stringify({ projectId: id, url: `${base}/projects/${id}`, token: token.token }));
} finally {
  await browser.close();
}
