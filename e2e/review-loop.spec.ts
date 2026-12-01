import { expect, test, type Browser, type Page } from "@playwright/test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

async function signIn(browser: Browser, login: string) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto("/login");
  await page.getByLabel("Local test account").fill(login);
  await page.getByRole("button", { name: "Sign in locally" }).click();
  await expect(page).toHaveURL("/");
  return { context, page };
}

async function createLiveProject(page: Page) {
  await page.getByLabel("Project name").fill("MCP launch film");
  await page.getByLabel("Owner").fill("github");
  await page.getByLabel("Repository").fill("promo-film");
  await page.getByLabel("Branch").fill("main");
  await page.getByRole("button", { name: "Create project" }).click();
  await expect(page).toHaveURL(/\/projects\/proj_/);
  return page.url().split("/").pop()!;
}

const sha = (bytes: Buffer | Uint8Array) => createHash("sha256").update(bytes).digest("hex");

function eventsOf(result: { content: Array<{ text: string }> }) {
  return JSON.parse(result.content[0].text) as { events: Array<{ id: string; type: string }>; cursor: string };
}

async function callMcp(token: string, name: string, args: Record<string, unknown>) {
  const response = await fetch("http://localhost:3100/api/mcp", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/json, text/event-stream",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
  const body = await response.json();
  expect(response.ok, JSON.stringify(body)).toBeTruthy();
  expect(body.error, JSON.stringify(body)).toBeUndefined();
  return body.result;
}

test("two users review a live film and an MCP agent resolves the note", async ({
  browser,
}) => {
  const owner = await signIn(browser, "burke");
  const reviewer = await signIn(browser, "katie");
  // The film loads a binary image from the commit and the take's recording through the preview.
  const previewFiles = new Map<string, { status: number; body: Promise<Buffer> }>();
  owner.page.on("response", (response) => {
    const name = /\/(film\/logo\.png|media\/recording\.mp4)(\?|$)/.exec(new URL(response.url()).pathname + "?")?.[1];
    if (name && !previewFiles.has(name)) {
      previewFiles.set(name, { status: response.status(), body: response.body().catch(() => Buffer.alloc(0)) });
    }
  });
  const projectId = await createLiveProject(owner.page);

  await owner.context.request.post(`/api/projects/${projectId}/members`, {
    data: { login: "katie", role: "reviewer" },
  });
  await reviewer.page.goto(`/projects/${projectId}`);

  const preview = owner.page.locator('iframe[title="MCP launch film live preview"]');
  await expect(preview).toBeVisible();
  await expect(owner.page.getByText(/frame 0/).first()).toBeVisible({ timeout: 30_000 });
  const previewSource = new URL((await preview.getAttribute("src"))!);
  const routedPreview = await owner.context.request.get(
    `http://127.0.0.1:3102${previewSource.pathname}${previewSource.search}`,
  );
  expect(routedPreview.ok()).toBeTruthy();
  expect(routedPreview.headers()["x-promo-preview-channel"]).toBeTruthy();
  // Each reviewer sees both people, not just themselves.
  for (const page of [owner.page, reviewer.page]) {
    await expect(page.locator('.presence-stack [title="burke"]')).toBeVisible({ timeout: 20_000 });
    await expect(page.locator('.presence-stack [title="katie"]')).toBeVisible({ timeout: 20_000 });
  }

  const film = preview.contentFrame();
  await expect
    .poll(() => film.locator("#recording").evaluate((element) => (element as HTMLVideoElement).readyState), {
      timeout: 20_000,
    })
    .toBeGreaterThanOrEqual(1);
  await expect.poll(() => previewFiles.has("film/logo.png"), { timeout: 20_000 }).toBe(true);
  const logo = previewFiles.get("film/logo.png")!;
  expect(logo.status).toBe(200);
  expect(sha(await logo.body)).toBe(sha(readFileSync(path.join(process.cwd(), "testdata/mock-repo/film/logo.png"))));
  const recording = previewFiles.get("media/recording.mp4");
  expect(recording && [200, 206].includes(recording.status)).toBe(true);
  const recordingRange = await owner.context.request.get(
    `${previewSource.origin}${previewSource.pathname.replace(/\/[^/]*$/, "")}/media/recording.mp4`,
    { headers: { Range: "bytes=100-199" } },
  );
  expect(recordingRange.status()).toBe(206);
  expect(sha(await recordingRange.body())).toBe(
    sha(readFileSync(path.join(process.cwd(), "testdata/mock-repo/assets/video/recording.mp4")).subarray(100, 200)),
  );

  await owner.page.getByLabel("Add a note at this frame").fill("The title should land sooner.");
  await owner.page.getByRole("button", { name: "Pin note" }).click();
  await expect(owner.page.getByText("The title should land sooner.")).toBeVisible();
  await expect(reviewer.page.getByText("The title should land sooner.")).toBeVisible({
    timeout: 20_000,
  });

  await owner.page.getByLabel("Replacement caption").fill("Fix the exact frame.");
  await owner.page.getByRole("button", { name: "Save edit" }).click();
  await expect(reviewer.page.getByText("Fix the exact frame.").first()).toBeVisible({
    timeout: 20_000,
  });

  const notesResponse = await owner.context.request.get(`/api/projects/${projectId}/notes`);
  const note = (await notesResponse.json()).notes[0];
  const tokenResponse = await owner.context.request.post("/api/tokens", {
    data: { name: "Review fixer", scope: "full", projectIds: [projectId], expiresInDays: 1 },
  });
  const token = (await tokenResponse.json()).token.token as string;
  const toolListResponse = await fetch("http://localhost:3100/api/mcp", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/json, text/event-stream",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
  });
  const toolList = await toolListResponse.json();
  expect(toolListResponse.ok, JSON.stringify(toolList)).toBeTruthy();
  expect(toolList.result.tools.map((tool: { name: string }) => tool.name)).toEqual([
    "list_projects",
    "get_project",
    "list_notes",
    "claim_note",
    "resolve_note",
    "get_frame",
    "attach_cut",
    "watch",
  ]);

  const watched = eventsOf(await callMcp(token, "watch", { projectId, since: null, wait: 0 }));
  expect(watched.events.map((event) => event.type)).toContain("note.created");
  expect(watched.cursor).toMatch(/^\d+$/);
  // Reusing the returned cursor gives nothing old back.
  const quiet = eventsOf(await callMcp(token, "watch", { projectId, since: watched.cursor, wait: 0 }));
  expect(quiet.events).toEqual([]);
  expect(quiet.cursor).toBe(watched.cursor);
  const claimed = await callMcp(token, "claim_note", { projectId, noteId: note.id });
  expect(JSON.stringify(claimed)).toContain("claimed");
  const frame = await callMcp(token, "get_frame", { projectId, noteId: note.id });
  expect(JSON.stringify(frame)).toContain("sceneTime");
  expect(JSON.stringify(frame)).toContain("1111111");

  await callMcp(token, "resolve_note", {
    projectId,
    noteId: note.id,
    commit: "2222222222222222222222222222222222222222",
    reply: "Moved the title to the review frame.",
  });
  await expect(reviewer.page.getByText(/Moved the title/)).toBeVisible({ timeout: 20_000 });
  const after = eventsOf(await callMcp(token, "watch", { projectId, since: watched.cursor, wait: 0 }));
  const seenBefore = new Set(watched.events.map((event) => event.id));
  expect(after.events.length).toBeGreaterThan(0);
  expect(after.events.some((event) => seenBefore.has(event.id))).toBe(false);
  expect(after.events.map((event) => event.type)).not.toContain("note.created");

  const { readFile, stat } = await import("node:fs/promises");
  const fixturePath = path.join(process.cwd(), "testdata/milestone.mp4");
  const fixture = await stat(fixturePath);
  const start = await owner.context.request.post(`/api/projects/${projectId}/cuts`, {
    data: {
      revisionId: note.revisionId,
      name: "Café 🎬.mp4",
      mime: "video/mp4",
      size: fixture.size,
    },
  });
  expect(start.ok()).toBeTruthy();
  const upload = await start.json();
  const bytes = await readFile(fixturePath);
  const part = await owner.context.request.put(
    `/api/projects/${projectId}/cuts/${upload.uploadId}/parts/0`,
    { data: bytes },
  );
  expect(part.ok()).toBeTruthy();
  await callMcp(token, "attach_cut", { projectId, uploadId: upload.uploadId });

  const cookieLeak = await preview
    .contentFrame()
    .locator("body")
    .evaluate(() => document.cookie);
  expect(cookieLeak).toBe("");

  await owner.page.reload();
  await owner.page.getByTestId("play-milestone").click();
  const video = owner.page.getByTestId("milestone-video");
  await expect(video).toBeVisible();
  const download = await owner.context.request.get(new URL((await video.getAttribute("src"))!, owner.page.url()).href);
  expect(download.ok()).toBeTruthy();
  expect(download.headers()["content-disposition"]).toContain("filename*=UTF-8''Caf%C3%A9%20%F0%9F%8E%AC.mp4");
  expect(sha(await download.body())).toBe(sha(bytes));
  await expect(owner.page.getByText("Café 🎬.mp4").first()).toBeVisible();
  await video.evaluate(async (element) => {
    const media = element as HTMLVideoElement;
    media.muted = true;
    await media.play();
  });
  await expect
    .poll(() => video.evaluate((element) => (element as HTMLVideoElement).currentTime))
    .toBeGreaterThan(0);

  await owner.context.close();
  await reviewer.context.close();
});
