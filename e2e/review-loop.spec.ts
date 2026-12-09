import { expect, test, type Browser, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

async function signIn(browser: Browser, login: string) {
  const context = await browser.newContext();
  const page = await context.newPage();
  // A cold dev compile can reload /login mid-click, so retry the whole sign-in.
  await expect(async () => {
    await page.goto("/login", { waitUntil: "networkidle" });
    // An earlier attempt may have signed in while "/" was still compiling.
    if (new URL(page.url()).pathname === "/") return;
    await page.getByLabel("Local test account").fill(login);
    await page.getByRole("button", { name: "Sign in locally" }).click();
    await expect(page).toHaveURL("/", { timeout: 20_000 });
  }).toPass({ timeout: 90_000 });
  return { context, page };
}

/** Fails on any serious or critical WCAG A/AA problem on the page as it is now. */
async function expectAccessible(page: Page, label: string) {
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa"])
    .exclude("iframe")
    .analyze();
  const serious = violations.filter((item) => item.impact === "serious" || item.impact === "critical");
  expect(serious.map((item) => `${label}: ${item.id} ${item.nodes.map((node) => node.target).join(", ")}`)).toEqual([]);
}

/** Opens an account menu item, retrying while the page is still hydrating. */
async function accountItem(page: Page, login: string, name: string) {
  await expect(async () => {
    const item = page.getByRole("menuitem", { name });
    if (!(await item.isVisible())) await page.getByRole("button", { name: `Account: ${login}` }).click();
    await expect(item).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  await page.getByRole("menuitem", { name }).click();
}

/** Opens the project's Share dialog, retrying while the page is still hydrating. */
async function openShare(page: Page, title: string) {
  const dialog = page.getByRole("dialog", { name: `Share ${title}` });
  await expect(async () => {
    if (!(await dialog.isVisible())) await page.getByRole("button", { name: "Share", exact: true }).click();
    await expect(dialog).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  return dialog;
}

/** Picks a GitHub person in the type-ahead picker with the keyboard. */
async function pickPerson(page: Page, label: string, login: string) {
  const box = page.getByRole("combobox", { name: label });
  await box.fill(login);
  await expect(page.getByRole("option", { name: new RegExp(`@${login}\\b`) })).toBeVisible();
  await box.press("Enter");
  await expect(page.getByRole("button", { name: `Remove ${login}` })).toBeVisible();
}

async function createLiveProject(page: Page, branch = "main") {
  await expectAccessible(page, "home");
  await page.getByRole("button", { name: "New project" }).first().click();
  await expect(page.getByRole("dialog", { name: "New project" })).toBeVisible();
  await expectAccessible(page, "new project dialog");
  await page.getByLabel("Project name").fill("MCP launch film");
  await page.getByLabel("Owner").fill("github");
  await page.getByLabel("Repository").fill("promo-film");
  await page.getByLabel("Branch").fill(branch);
  await page.getByRole("button", { name: "Create project" }).click();
  await expect(page).toHaveURL(/\/projects\/proj_/);
  return page.url().split("/").pop()!;
}

const sha = (bytes: Buffer | Uint8Array) => createHash("sha256").update(bytes).digest("hex");

function eventsOf(result: { content: Array<{ text: string }> }) {
  return JSON.parse(result.content[0].text) as { events: Array<{ id: string; type: string }>; cursor: string };
}

async function connectMcp(token: string) {
  const client = new Client({ name: "e2e-agent", version: "1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL("http://localhost:3100/api/mcp"), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }),
  );
  return client;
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
  // The account menu follows the menu keyboard pattern.
  await owner.page.getByRole("button", { name: "Account: burke" }).click();
  await expect(owner.page.getByRole("menuitem", { name: "Get started" })).toBeFocused();
  await owner.page.keyboard.press("ArrowDown");
  await expect(owner.page.getByRole("menuitem", { name: "Agent keys" })).toBeFocused();
  await owner.page.keyboard.press("ArrowDown");
  await expect(owner.page.getByRole("menuitem", { name: "Admin" })).toBeFocused();
  await owner.page.keyboard.press("ArrowDown");
  await expect(owner.page.getByRole("menuitem", { name: "Sign out" })).toBeFocused();
  await owner.page.keyboard.press("ArrowDown");
  await expect(owner.page.getByRole("menuitem", { name: "Get started" })).toBeFocused();
  await owner.page.keyboard.press("Escape");
  await expect(owner.page.getByRole("button", { name: "Account: burke" })).toBeFocused();
  // The film loads a binary image from the commit and the take's recording through the preview.
  const previewFiles = new Map<string, { status: number; body: Promise<Buffer> }>();
  owner.page.on("response", (response) => {
    const name = /\/(film\/logo\.png|media\/recording\.mp4)(\?|$)/.exec(new URL(response.url()).pathname + "?")?.[1];
    if (name && !previewFiles.has(name)) {
      previewFiles.set(name, { status: response.status(), body: response.body().catch(() => Buffer.alloc(0)) });
    }
  });
  const projectId = await createLiveProject(owner.page);

  // The owner invites the reviewer from the Share dialog.
  const share = await openShare(owner.page, "MCP launch film");
  await expectAccessible(owner.page, "share dialog");
  await pickPerson(owner.page, "Add people", "katie");
  await owner.page.getByRole("button", { name: "Add", exact: true }).click();
  await expect(owner.page.getByText("Added katie as a reviewer")).toBeVisible();
  await expect(share.getByText("@katie")).toBeVisible();
  await owner.page.keyboard.press("Escape");
  await expect(share).toBeHidden();
  await reviewer.page.goto(`/projects/${projectId}`);

  const preview = owner.page.locator('iframe[title="MCP launch film live preview"]');
  await expect(preview).toBeVisible();
  await expect(owner.page.locator(".frame-chip")).toContainText(/frame 0/, { timeout: 30_000 });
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
  // The server, not just each page's own state, holds two distinct people.
  await expect
    .poll(async () => {
      const { presence } = await (await reviewer.context.request.get(`/api/projects/${projectId}/presence`)).json();
      return [...new Set((presence as Array<{ login: string }>).map((person) => person.login))].sort();
    }, { timeout: 20_000 })
    .toEqual(["burke", "katie"]);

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

  // Pause on a real frame inside the demo scene, then pin the note there.
  await film.locator("body").evaluate(() => {
    const api = (window as unknown as { __preview: { seek(t: number): void; play(on: boolean): void } }).__preview;
    api.play(false);
    api.seek(2.5);
  });
  await expect(owner.page.locator(".frame-chip")).toContainText("frame 75", { timeout: 20_000 });
  await expect(owner.page.locator(".review-strip")).toContainText(/demo/i);
  // The note box grows with its text up to three lines, then scrolls.
  const noteBox = owner.page.getByLabel("Add a note at this frame");
  const boxHeight = () => noteBox.evaluate((element) => element.getBoundingClientRect().height);
  await noteBox.fill("One line");
  const oneLine = await boxHeight();
  await noteBox.fill("One\nTwo");
  await expect.poll(boxHeight).toBeGreaterThan(oneLine * 1.6);
  await noteBox.fill("One\nTwo\nThree");
  const threeLines = await boxHeight();
  expect(threeLines).toBeGreaterThan(oneLine * 2.4);
  await noteBox.fill("One\nTwo\nThree\nFour\nFive");
  await expect.poll(boxHeight).toBe(threeLines);
  expect(await noteBox.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(true);
  await noteBox.fill("");
  await expect.poll(boxHeight).toBe(oneLine);
  await noteBox.fill("The title should land sooner.");
  await noteBox.press("Shift+Enter");
  await expect(noteBox).toHaveValue("The title should land sooner.\n");
  await noteBox.press("Backspace");
  await noteBox.press("Enter");
  await expect(owner.page.getByText("The title should land sooner.")).toBeVisible();
  await expect(reviewer.page.getByText("The title should land sooner.")).toBeVisible({
    timeout: 20_000,
  });

  await expectAccessible(owner.page, "workspace");
  await owner.page.getByRole("button", { name: "Caption", exact: true }).click();
  await owner.page.getByLabel("Replacement caption").fill("Fix the exact frame.");
  await owner.page.getByRole("button", { name: "Save edit" }).click();
  await expect(reviewer.page.getByText("Fix the exact frame.").first()).toBeVisible({
    timeout: 20_000,
  });

  const notesResponse = await owner.context.request.get(`/api/projects/${projectId}/notes`);
  const pinned = (await notesResponse.json()).notes[0];
  expect(pinned).toMatchObject({ frame: 75, scene: "demo" });
  expect(pinned.cutTime).toBeCloseTo(2.5, 2);
  expect(pinned.sceneTime).toBeCloseTo(2.5, 2);
  // The owner connects an agent from the account menu and copies its MCP config.
  await accountItem(owner.page, "burke", "Connect agent");
  const connect = owner.page.getByRole("dialog", { name: "Connect an AI agent" });
  await expect(connect).toBeVisible();
  await expectAccessible(owner.page, "connect agent dialog");
  await connect.getByRole("button", { name: "Create key" }).click();
  const config = JSON.parse(await connect.getByLabel("MCP config", { exact: true }).innerText());
  const server = config.mcpServers["promo-studio"];
  expect(server.url).toBe("http://localhost:3100/api/mcp");
  const token = (server.headers.Authorization as string).replace(/^Bearer /, "");
  // An agent finds the project and the note on its own through a real MCP SDK client.
  const agent = await connectMcp(token);
  const projects = (await agent.callTool({ name: "list_projects", arguments: {} })).structuredContent as {
    projects: Array<{ id: string; name: string }>;
  };
  expect(projects.projects.map((project) => project.id)).toEqual([projectId]);
  const discovered = (
    await agent.callTool({ name: "list_notes", arguments: { projectId, status: "open" } })
  ).structuredContent as { notes: Array<{ id: string; body: string; frame: number; revisionId: string }> };
  const note = discovered.notes.find((item) => item.body === "The title should land sooner.")!;
  expect(note).toMatchObject({ id: pinned.id, frame: 75 });
  // The dialog notices the agent's first call on its own.
  await expect(connect.getByText("Your agent is connected.")).toBeVisible({ timeout: 15_000 });
  await owner.page.keyboard.press("Escape");
  await expect(connect).toBeHidden();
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
    "get_note",
    "post_progress",
    "mark_fix_ready",
    "reply_to_note",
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
  const claimed = (await agent.callTool({ name: "claim_note", arguments: { projectId, noteId: note.id } }))
    .structuredContent as { note: { status: string } };
  expect(claimed.note.status).toBe("in_progress");
  const frame = (await agent.callTool({ name: "get_frame", arguments: { projectId, noteId: note.id } }))
    .structuredContent as { frame: { frame: number; scene: string; revisionSha: string } };
  expect(frame.frame).toMatchObject({ frame: 75, scene: "demo", revisionSha: "1111111111111111111111111111111111111111" });

  await callMcp(token, "post_progress", { projectId, noteId: note.id, message: "Editing the demo scene", percent: 50 });
  const ready = (
    await agent.callTool({
      name: "mark_fix_ready",
      arguments: {
        projectId,
        noteId: note.id,
        commit: "2222222222222222222222222222222222222222",
        summary: "Moved the title to the review frame.",
      },
    })
  ).structuredContent as { note: { status: string; fixCommit: string } };
  expect(ready.note).toMatchObject({ status: "ready", fixCommit: "2222222222222222222222222222222222222222" });
  // The agent's key belongs to the author, but agents still can't resolve.
  const agentResolve = await fetch(`http://localhost:3100/api/projects/${projectId}/notes/${note.id}/resolve`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: "{}",
  });
  expect(agentResolve.status).toBe(403);
  await expect(reviewer.page.getByText(/Moved the title/).filter({ visible: true }).first()).toBeVisible({ timeout: 20_000 });
  const resolved = await owner.context.request.post(`/api/projects/${projectId}/notes/${note.id}/resolve`, { data: {} });
  expect(resolved.ok(), await resolved.text()).toBeTruthy();
  expect((await resolved.json()).note).toMatchObject({ status: "done", resolvedCommit: "2222222222222222222222222222222222222222" });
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
  await owner.page.getByRole("button", { name: /^MP4/ }).click();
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

  await agent.close();
  await owner.context.close();
  await reviewer.context.close();
});

test("a note goes round the lifecycle: assign, take it, fix ready, check, send back, resolve", async ({ browser }) => {
  const owner = await signIn(browser, "sara");
  const { page } = owner;
  // The reviewer has signed in once, so the owner can add her.
  await (await signIn(browser, "katie")).context.close();
  await page.getByRole("button", { name: "New project" }).first().click();
  await page.getByLabel("Project name").fill("Lifecycle film");
  await page.getByLabel("Owner").fill("github");
  await page.getByLabel("Repository").fill("promo-film");
  await page.getByLabel("Branch").fill("main");
  await page.getByRole("button", { name: "Create project" }).click();
  await expect(page).toHaveURL(/\/projects\/proj_/);
  const projectId = page.url().split("/").pop()!;
  await openShare(page, "Lifecycle film");
  await pickPerson(page, "Add people", "katie");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.getByText("Added katie as a reviewer")).toBeVisible();
  await page.keyboard.press("Escape");

  const film = page.locator('iframe[title="Lifecycle film live preview"]').contentFrame();
  const pin = async (time: number, body: string) => {
    await expect(async () => {
      await film.locator("body").evaluate((_, t) => {
        const api = (window as unknown as { __preview: { seek(t: number): void; play(on: boolean): void } }).__preview;
        api.play(false);
        api.seek(t);
      }, time);
      await expect(page.locator(".frame-chip")).toContainText(`frame ${Math.round(time * 30)}`, { timeout: 2_000 });
    }).toPass({ timeout: 30_000 });
    await page.getByLabel("Add a note at this frame").fill(body);
    await page.getByRole("button", { name: "Pin note" }).click();
    await expect(page.getByRole("button", { name: new RegExp(body) })).toBeVisible();
  };
  await pin(2.5, "The cursor jumps too early.");
  await pin(1, "The title needs more room.");
  const noteOf = async (body: string) => {
    const { notes } = await (await owner.context.request.get(`/api/projects/${projectId}/notes`)).json();
    return (notes as Array<{ id: string; body: string; status: string; round: number; assignee: { kind: string } | null }>).find(
      (note) => note.body === body,
    )!;
  };

  // Open the first note's thread, reply, and hand it to Copilot.
  await page.getByRole("button", { name: /The cursor jumps too early/ }).click();
  await page.getByLabel("Reply", { exact: true }).fill("It lands before the field is ready.");
  await page.getByLabel("Reply", { exact: true }).press("Enter");
  await expect(page.getByText("It lands before the field is ready.")).toBeVisible();
  await page.getByRole("button", { name: "Assign", exact: true }).click();
  await page.getByRole("menuitem", { name: /Copilot/ }).click();
  await expect(page.getByText("Waiting for Copilot.")).toBeVisible();
  await page.getByRole("button", { name: "All notes" }).click();

  // Take the second note from the inbox.
  await page.getByRole("button", { name: /2 notes/ }).click();
  await expect(page.getByRole("heading", { name: "Notes inbox" })).toBeVisible();
  await expectAccessible(page, "notes inbox");
  const card = page.locator(".ic").filter({ hasText: "The title needs more room." });
  await card.getByRole("button", { name: "Open" }).click();
  await page.getByRole("menuitem", { name: "Me", exact: true }).click();
  await expect.poll(async () => (await noteOf("The title needs more room.")).status).toBe("in_progress");
  await page.getByRole("button", { name: /2 notes/ }).click();

  // The agent connects, claims the note, reports progress and pushes a fix.
  await accountItem(page, "sara", "Connect agent");
  const connect = page.getByRole("dialog", { name: "Connect an AI agent" });
  await connect.getByRole("button", { name: "Create key" }).click();
  const config = JSON.parse(await connect.getByLabel("MCP config", { exact: true }).innerText());
  const token = (config.mcpServers["promo-studio"].headers.Authorization as string).replace(/^Bearer /, "");
  await page.keyboard.press("Escape");
  const noteId = (await noteOf("The cursor jumps too early.")).id;
  await callMcp(token, "claim_note", { projectId, noteId });
  await callMcp(token, "post_progress", { projectId, noteId, message: "Editing the demo scene", percent: 40 });
  await expect(page.getByText("Editing the demo scene")).toBeVisible({ timeout: 20_000 });
  await callMcp(token, "mark_fix_ready", {
    projectId,
    noteId,
    commit: "2222222222222222222222222222222222222222",
    summary: "Moved the click 6 frames later",
  });

  // The new-version toast leads straight into the check.
  const toast = page.locator(".fix-toast");
  await expect(toast).toContainText("2222222", { timeout: 20_000 });
  await expect(toast.getByRole("button", { name: "Load new version" })).toBeVisible();
  // The note keeps the version it was left on, and says where the fix landed.
  await expect(page.locator(".row.worker").filter({ hasText: "Copilot" })).toContainText("Fixed in v2", {
    timeout: 20_000,
  });
  await expect(page.locator(".row").filter({ hasText: "The cursor jumps too early." })).toContainText("v1");
  // A mute saved by the main player doesn't silence the check.
  await film.locator("body").evaluate(() => localStorage.setItem("preview.muted", "true"));
  await page.getByRole("button", { name: "Check all 1" }).click();
  const check = page.getByRole("region", { name: "Check the fix" });
  await expect(check).toContainText("Before");
  await expect(check.getByRole("button", { name: "Side by side" })).toHaveAttribute("aria-pressed", "true");
  await expect(check.locator(".check-pane.after")).toBeVisible();

  // Only the new version is heard at first; the sound switch picks a side or both.
  const heard = (pane: "before" | "after") =>
    check
      .locator(`.check-pane.${pane} iframe`)
      .contentFrame()
      .locator("#recording")
      .evaluate((element) => !Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "muted")!.get!.call(element));
  const sound = check.getByRole("group", { name: "Sound from" });
  await expect(sound.getByRole("button", { name: "After" })).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => heard("after"), { timeout: 20_000 }).toBe(true);
  await expect.poll(() => heard("before"), { timeout: 20_000 }).toBe(false);
  const afterPlayer = check.locator(".check-pane.after iframe").contentFrame().locator("body");
  await expect
    .poll(() => afterPlayer.evaluate(() => (window as unknown as { __preview?: { state(): { muted: boolean } } }).__preview?.state().muted))
    .toBe(false);
  expect(await afterPlayer.evaluate(() => localStorage.getItem("preview.muted"))).toBe("true");
  // Both panes really play on open, with sound from After only.
  const running = (pane: "before" | "after") =>
    check
      .locator(`.check-pane.${pane} iframe`)
      .contentFrame()
      .locator("#recording")
      .evaluate((element) => !(element as HTMLVideoElement).paused && (element as HTMLVideoElement).currentTime > 0);
  await expect.poll(() => running("after"), { timeout: 20_000 }).toBe(true);
  await expect.poll(() => running("before"), { timeout: 20_000 }).toBe(true);
  expect(await heard("after")).toBe(true);
  expect(await heard("before")).toBe(false);
  await sound.getByRole("button", { name: "Before" }).click();
  await expect.poll(() => heard("before")).toBe(true);
  await expect.poll(() => heard("after")).toBe(false);
  await sound.getByRole("button", { name: "Both" }).click();
  await expect.poll(() => heard("after")).toBe(true);
  await expect.poll(() => heard("before")).toBe(true);
  await check.getByRole("button", { name: "Swipe" }).click();
  await check.getByLabel("Swipe between before and after").fill("30");
  await expect(check.locator(".check-pane.after")).toHaveAttribute("style", /inset\(0(px)? 0(px)? 0(px)? 30%\)/);
  await check.getByRole("button", { name: "Flip" }).click();
  await expect(check.locator(".check-pane.before")).toBeHidden();
  await check.getByRole("button", { name: /Showing after/ }).click();
  await expect(check.locator(".check-pane.before")).toBeVisible();
  await expect(check.locator(".check-pane.after")).toBeHidden();
  await expectAccessible(page, "check the fix");

  // Round 2: send it back to Copilot.
  await check.getByRole("button", { name: /Still not right/ }).click();
  const sendBack = page.getByRole("form", { name: "Send back" });
  await sendBack.getByLabel("What's still not right").fill("Better, but slow it down a little.");
  await expect(sendBack.getByRole("radio", { name: "Send back to Copilot" })).toHaveAttribute("aria-checked", "true");
  await sendBack.getByRole("button", { name: "Send back", exact: true }).click();
  await expect.poll(async () => {
    const note = await noteOf("The cursor jumps too early.");
    return [note.round, note.assignee?.kind];
  }).toEqual([2, "agent"]);

  await callMcp(token, "claim_note", { projectId, noteId });
  await callMcp(token, "mark_fix_ready", {
    projectId,
    noteId,
    commit: "5555555555555555555555555555555555555555",
    summary: "Slowed the pointer down",
  });
  await expect(toast).toContainText("5555555", { timeout: 20_000 });
  await page.getByRole("button", { name: "Check all 1" }).click();
  await expect(sound.getByRole("button", { name: "Both" })).toHaveAttribute("aria-pressed", "true");
  await check.getByRole("button", { name: /Looks good, resolve/ }).click();
  await expect.poll(async () => (await noteOf("The cursor jumps too early.")).status).toBe("done");
  await expect(page.getByRole("button", { name: /The cursor jumps too early/ })).toBeHidden();

  await owner.context.close();
});

test("site roles: members can't create, admins grant creator, viewers can't comment", async ({ browser }) => {
  // A member sees only what is shared with them, and the API refuses to create a project.
  const member = await signIn(browser, "maya");
  await expect(member.page.getByText("Nothing shared with you yet")).toBeVisible();
  await expect(member.page.getByRole("button", { name: "New project" })).toHaveCount(0);
  const denied = await member.page.request.post("/api/projects", {
    data: { title: "Nope", kind: "upload" },
  });
  expect(denied.status()).toBe(403);
  expect((await denied.json()).error).toMatch(/admin/i);
  expect((await member.page.request.get("/admin")).status()).toBe(404);

  // An admin finds her with the picker and makes her a creator.
  const admin = await signIn(browser, "burke");
  await accountItem(admin.page, "burke", "Admin");
  await expect(admin.page).toHaveURL("/admin");
  await expect(admin.page.getByRole("heading", { name: "People" })).toBeVisible();
  await expect(admin.page.getByRole("region", { name: "Everyone in the studio" })).toContainText("@burke");
  await expectAccessible(admin.page, "admin");
  await pickPerson(admin.page, "Add a person", "maya");
  await admin.page.getByRole("combobox", { name: "Role", exact: true }).selectOption("creator");
  await admin.page.getByRole("button", { name: "Add", exact: true }).click();
  await expect(admin.page.getByText("maya is now a creator")).toBeVisible();
  const mayaRole = admin.page.getByRole("combobox", { name: "Role for maya" });
  await expect(mayaRole).toHaveValue("creator");
  // An admin can't change their own role.
  await expect(admin.page.getByRole("combobox", { name: "Role for burke" })).toHaveCount(0);

  // Now she can create a project and invite someone who can only watch.
  await member.page.reload();
  const projectId = await createLiveProject(member.page);
  await openShare(member.page, "MCP launch film");
  await pickPerson(member.page, "Add people", "nora");
  await member.page.getByRole("combobox", { name: "Their role" }).selectOption("viewer");
  await member.page.getByRole("button", { name: "Add", exact: true }).click();
  await expect(member.page.getByText("Added nora as a viewer")).toBeVisible();
  await expect(member.page.getByText("Not signed in yet")).toBeVisible();
  await member.page.keyboard.press("Escape");

  const viewer = await signIn(browser, "nora");
  await viewer.page.goto(`/projects/${projectId}`);
  await expect(viewer.page.getByText("You can watch this project but not leave notes.")).toBeVisible();
  await expect(viewer.page.getByLabel("Add a note at this frame")).toHaveCount(0);
  const comment = await viewer.page.request.post(`/api/projects/${projectId}/notes`, {
    data: { body: "Sneaky", timeSeconds: 1 },
  });
  expect(comment.status()).toBe(403);

  // Back to member: the admin demotes her and she loses the button.
  await mayaRole.selectOption("member");
  await expect(admin.page.getByText("maya is now a member")).toBeVisible();
  await member.page.goto("/");
  await expect(member.page.getByRole("button", { name: "New project" })).toHaveCount(0);

  await Promise.all([member.context.close(), admin.context.close(), viewer.context.close()]);
});


test("the owner renders an MP4 on the server and gets its captions", async ({ browser }) => {
  const owner = await signIn(browser, "burke");
  await createLiveProject(owner.page, "render");
  const page = owner.page;

  await page.getByRole("button", { name: /^MP4/ }).click();
  await page.getByRole("menuitem", { name: "Render MP4" }).click();
  await expect(page.getByRole("status").filter({ hasText: /Updating MP4/ })).toBeVisible();
  await expect(page.getByText("The MP4 is ready in the MP4 menu")).toBeVisible({ timeout: 90_000 });

  await page.getByRole("button", { name: /^MP4/ }).click();
  await expect(page.getByRole("menuitem", { name: "Render MP4" })).toHaveCount(0);
  await page.getByTestId("play-milestone").click();
  await expect(page.getByText("Review fixture.mp4").first()).toBeVisible();
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("link", { name: "Captions" }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/-v1\.srt$/);
  expect(readFileSync(await download.path(), "utf8")).toContain("Review fixture");
  const [mp4] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("link", { name: "Download", exact: true }).click(),
  ]);
  expect(mp4.suggestedFilename()).toMatch(/-v1\.mp4$/);
  expect(readFileSync(await mp4.path()).subarray(4, 8).toString()).toBe("ftyp");

  await page.getByRole("button", { name: /^MP4/ }).click();
  await expect(page.getByRole("menuitem", { name: "Download v1" })).toHaveAttribute("href", /download=1/);
  await page.keyboard.press("Escape");
  await expectAccessible(page, "rendered cut");

  await owner.context.close();
});

test("the owner deletes a project and adds its folder back from the suggestions", async ({ browser }) => {
  const owner = await signIn(browser, "burke");
  const page = owner.page;
  await createLiveProject(page, "cleanup");

  await page.goto("/");
  await page.getByRole("button", { name: "New project" }).first().click();
  await page.getByLabel("Pick a folder").selectOption({ label: "videos/launch · github/promo-film (cleanup)" });
  await expect(page.getByLabel("Project name")).toHaveValue("Launch");
  await expect(page.getByLabel("Branch")).toHaveValue("cleanup");
  await expect(page.getByLabel(/^Folder/)).toHaveValue("videos/launch");
  await page.getByRole("button", { name: "Create project" }).click();
  await expect(page).toHaveURL(/\/projects\/proj_/);

  await accountItem(page, "burke", "Delete project");
  const dialog = page.getByRole("dialog", { name: "Delete Launch?" });
  await expect(dialog).toBeVisible();
  const removeFolder = dialog.getByRole("checkbox", { name: /Also remove the videos\/launch folder/ });
  await expect(removeFolder).not.toBeChecked();
  await expectAccessible(page, "delete dialog");
  await dialog.getByRole("button", { name: "Delete project" }).click();

  await expect(page).toHaveURL("/");
  await expect(page.getByText("Deleted", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "New project" }).first().click();
  await expect(
    page.getByLabel("Pick a folder").getByRole("option", { name: "videos/launch · github/promo-film (cleanup)", exact: true }),
  ).toHaveCount(1);

  await owner.context.close();
});

test("anyone signed in with the link can watch, and nothing more", async ({ browser }) => {
  const owner = await signIn(browser, "burke");
  const projectId = await createLiveProject(owner.page, "share");
  const guest = await signIn(browser, "lena");

  // Off by default: a signed-in stranger can't open it.
  await guest.page.goto(`/projects/${projectId}`);
  await expect(guest.page.getByText("Couldn't open this project")).toBeVisible();

  const share = await openShare(owner.page, "MCP launch film");
  const access = share.getByRole("combobox", { name: "General access" });
  await expect(access).toHaveValue("people");
  await access.selectOption("link");
  await expect(owner.page.getByText("Anyone signed in with the link can watch")).toBeVisible();
  await expect(share.getByRole("button", { name: "Copy link" })).toBeVisible();
  await expectAccessible(owner.page, "share dialog with link access");
  await owner.page.keyboard.press("Escape");

  await guest.page.reload();
  await expect(guest.page.locator('iframe[title="MCP launch film live preview"]')).toBeVisible();
  await expect(guest.page.getByText("You can watch. To leave notes, ask the owner to add you.")).toBeVisible();
  await expect(guest.page.getByRole("button", { name: "Share", exact: true })).toHaveCount(0);
  await expect(guest.page.getByLabel("Add a note at this frame")).toHaveCount(0);
  await expect(guest.page.getByText("github/promo-film")).toHaveCount(0);
  await expect(guest.page.getByText("share", { exact: true })).toHaveCount(0);
  await expectAccessible(guest.page, "watch-only view");
  const snapshot = await (await guest.page.request.get(`/api/projects/${projectId}`)).json();
  expect(snapshot.role).toBeNull();
  expect(snapshot.project.repoOwner ?? null).toBeNull();
  expect((await guest.page.request.get(`/api/projects/${projectId}/notes`)).status()).toBe(404);
  expect((await guest.page.request.get(`/api/projects/${projectId}/members`)).status()).toBe(404);
  const patch = await guest.page.request.patch(`/api/projects/${projectId}`, { data: { linkAccess: false } });
  expect(patch.status()).toBe(404);

  // Turned back off, the link stops working.
  await (await openShare(owner.page, "MCP launch film")).getByRole("combobox", { name: "General access" }).selectOption("people");
  await expect(owner.page.getByText("Only people added can open it")).toBeVisible();
  await guest.page.reload();
  await expect(guest.page.getByText("Couldn't open this project")).toBeVisible();

  await Promise.all([owner.context.close(), guest.context.close()]);
});

test("a new person finds the getting-started guide", async ({ browser }) => {
  const member = await signIn(browser, "theo");
  await member.page.getByRole("link", { name: "New here? Get started" }).click();
  await expect(member.page).toHaveURL("/start");
  for (const step of ["Install the skill", "Make your first video", "Bring it into Studio", "Review it together"]) {
    await expect(member.page.getByRole("heading", { name: step })).toBeVisible();
  }
  await expect(member.page.getByLabel("Skill install command")).toContainText("burkeholland/promo-film");
  await expect(member.page.getByLabel("Publish command")).toHaveText("node publish.mjs");
  await expect(member.page.getByText("Adding projects takes a creator account.")).toBeVisible();
  await member.page.getByRole("button", { name: "Connect agent" }).click();
  await expect(member.page.getByRole("dialog", { name: "Connect an AI agent" })).toBeVisible();
  await member.page.keyboard.press("Escape");
  await expectAccessible(member.page, "getting-started guide");
  await member.context.close();

  const admin = await signIn(browser, "burke");
  await accountItem(admin.page, "burke", "Get started");
  await expect(admin.page).toHaveURL("/start");
  await expect(admin.page.getByText("Adding projects takes a creator account.")).toHaveCount(0);
  await admin.context.close();
});
