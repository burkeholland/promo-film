import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { closeDb, getDb, schema } from "@/server/db";
import { tokenHash } from "@/server/crypto";
import { reconcileGitHubUser } from "@/server/github-auth";
import { searchGitHubPeople } from "@/server/github-users";
import { requireAdmin, requireProjectAccess, requireWatchAccess, resolveApiToken, type Actor } from "@/server/http";
import { addStudioPerson, setStudioRole } from "@/server/people";
import { addProjectMember, createProject, removeProjectMember, setLinkAccess, watchableCuts } from "@/server/projects";

vi.mock("@/auth", () => ({ auth: vi.fn(async () => null) }));

afterAll(async () => closeDb());

const actor = (id: string, extra: Partial<Actor> = {}): Actor => ({
  id,
  login: id,
  name: id,
  image: null,
  agent: null,
  tokenId: null,
  scope: null,
  projectIds: null,
  siteRole: "member",
  ...extra,
});

async function addUser(id: string, siteRole: "member" | "creator" | "admin" = "member") {
  const db = await getDb();
  await db.insert(schema.users).values({ id, githubId: `gh-${id}`, login: id, siteRole });
}

describe("site roles", () => {
  it("keeps an admin-given role through sign-in and raises the server's admins", async () => {
    await addUser("roles-kept", "creator");
    const user = await reconcileGitHubUser({ id: "gh-roles-kept", login: "roles-kept" });
    expect(user.siteRole).toBe("creator");
    expect(user.lastSignInAt).toBeInstanceOf(Date);

    const admin = await reconcileGitHubUser({ id: 9001, login: "BurkeHolland" });
    const db = await getDb();
    await db.insert(schema.apiTokens).values({
      id: "roles-admin-token",
      userId: admin.id,
      name: "agent",
      hash: tokenHash("pfs_roles_admin"),
      scope: "full",
    });
    const viaToken = await resolveApiToken("pfs_roles_admin");
    expect(viaToken?.siteRole).toBe("admin");
  });

  it("refuses dev accounts and their keys unless dev sign-in is on", async () => {
    const db = await getDb();
    await db.insert(schema.users).values({
      id: "roles-dev",
      githubId: "dev:roles-dev",
      login: "roles-dev",
      siteRole: "creator",
    });
    await db.insert(schema.apiTokens).values({
      id: "roles-dev-token",
      userId: "roles-dev",
      name: "agent",
      hash: tokenHash("pfs_roles_dev"),
      scope: "full",
    });
    vi.stubEnv("PROMO_DEV_AUTH", "0");
    await expect(resolveApiToken("pfs_roles_dev")).resolves.toBeNull();
    vi.stubEnv("PROMO_DEV_AUTH", "1");
    await expect(resolveApiToken("pfs_roles_dev")).resolves.toMatchObject({ login: "roles-dev" });
    vi.unstubAllEnvs();
  });

  it("only lets creators start projects", async () => {
    await addUser("roles-member");
    const input = { title: "Nope", kind: "upload" as const };
    await expect(createProject(actor("roles-member"), input)).rejects.toMatchObject({ status: 403 });
    await addUser("roles-creator", "creator");
    await expect(
      createProject(actor("roles-creator", { siteRole: "creator" }), input),
    ).resolves.toMatchObject({ title: "Nope" });
  });

  it("keeps people screens away from agent keys and non-admins", async () => {
    await addUser("roles-admin-key");
    const db = await getDb();
    await db.update(schema.users).set({ siteRole: "admin" }).where(eq(schema.users.id, "roles-admin-key"));
    await db.insert(schema.apiTokens).values({
      id: "roles-admin-key-token",
      userId: "roles-admin-key",
      name: "agent",
      hash: tokenHash("pfs_roles_admin_key"),
      scope: "full",
    });
    const keyed = new Request("http://localhost/api/admin/people", {
      headers: { authorization: "Bearer pfs_roles_admin_key" },
    });
    await expect(requireAdmin(keyed)).rejects.toMatchObject({ status: 403 });
  });

  it("lets admins add people before they sign in, but not demote themselves or the server's admins", async () => {
    await addUser("roles-admin", "admin");
    const admin = actor("roles-admin", { siteRole: "admin" });
    process.env.GITHUB_MOCK = "1";
    try {
      const added = await addStudioPerson(admin, "priya", "creator");
      expect(added).toMatchObject({ login: "priya", role: "creator", signedIn: false });
    } finally {
      delete process.env.GITHUB_MOCK;
    }
    await expect(setStudioRole(admin, admin.id, "member")).rejects.toMatchObject({ status: 400 });
    const db = await getDb();
    const [burke] = await db.select().from(schema.users).where(eq(schema.users.login, "burkeholland"));
    await expect(setStudioRole(admin, burke.id, "member")).rejects.toMatchObject({ status: 400 });
  });
});

describe("project roles", () => {
  const owner = actor("proj-owner", { siteRole: "creator" });
  let projectId = "";

  beforeAll(async () => {
    process.env.GITHUB_MOCK = "1";
    await addUser("proj-owner", "creator");
    for (const id of ["proj-viewer", "proj-reviewer", "proj-editor", "proj-extra"]) await addUser(id);
    projectId = (await createProject(owner, { title: "Roles", kind: "upload" })).id;
    await addProjectMember(projectId, owner, "owner", "proj-viewer", "viewer");
    await addProjectMember(projectId, owner, "owner", "proj-reviewer", "reviewer");
    await addProjectMember(projectId, owner, "owner", "proj-editor", "editor");
  });
  afterAll(() => {
    delete process.env.GITHUB_MOCK;
  });

  it("matches each role to what it can do", async () => {
    await expect(requireProjectAccess(projectId, actor("proj-viewer"), "view")).resolves.toMatchObject({ role: "viewer" });
    await expect(requireProjectAccess(projectId, actor("proj-viewer"), "comment")).rejects.toMatchObject({ status: 403 });
    await expect(requireProjectAccess(projectId, actor("proj-reviewer"), "comment")).resolves.toMatchObject({ role: "reviewer" });
    await expect(requireProjectAccess(projectId, actor("proj-reviewer"), "edit")).rejects.toMatchObject({ status: 403 });
    await expect(requireProjectAccess(projectId, actor("proj-editor"), "edit")).resolves.toMatchObject({ role: "editor" });
    await expect(requireProjectAccess(projectId, actor("proj-editor"), "full")).rejects.toMatchObject({ status: 403 });
    await expect(
      requireProjectAccess(projectId, actor("proj-owner", { tokenId: "t", scope: "comment" }), "edit"),
    ).rejects.toMatchObject({ status: 403 });
  });

  it("lets editors invite viewers and reviewers but not editors or role changes", async () => {
    const editor = actor("proj-editor");
    await expect(addProjectMember(projectId, editor, "editor", "proj-extra", "editor")).rejects.toMatchObject({ status: 403 });
    await expect(addProjectMember(projectId, editor, "editor", "proj-extra", "viewer")).resolves.toMatchObject({ added: true });
    await expect(addProjectMember(projectId, editor, "editor", "proj-extra", "reviewer")).rejects.toMatchObject({ status: 409 });
    await expect(addProjectMember(projectId, owner, "owner", "proj-extra", "reviewer")).resolves.toMatchObject({ added: false, role: "reviewer" });
    await expect(addProjectMember(projectId, owner, "owner", "proj-owner", "viewer")).rejects.toMatchObject({ status: 409 });
  });

  it("invites people who haven't signed in yet and removes members but never the owner", async () => {
    const invited = await addProjectMember(projectId, owner, "owner", "diego", "reviewer");
    expect(invited).toMatchObject({ login: "diego", added: true });
    await removeProjectMember(projectId, invited.id);
    await expect(removeProjectMember(projectId, owner.id)).rejects.toMatchObject({ status: 404 });
  });

  it("lets signed-in strangers watch only while link access is on, and never agent keys", async () => {
    const stranger = actor("proj-stranger");
    await expect(requireWatchAccess(projectId, stranger)).rejects.toMatchObject({ status: 404 });
    await setLinkAccess(projectId, true);
    try {
      await expect(requireWatchAccess(projectId, stranger)).resolves.toMatchObject({ role: null });
      await expect(requireWatchAccess(projectId, actor("proj-viewer"))).resolves.toMatchObject({ role: "viewer" });
      await expect(requireProjectAccess(projectId, stranger, "view")).rejects.toMatchObject({ status: 404 });
      await expect(
        requireWatchAccess(projectId, actor("proj-stranger", { tokenId: "t", scope: "full" })),
      ).rejects.toMatchObject({ status: 404 });
      await expect(requireWatchAccess("proj_missing", stranger)).rejects.toMatchObject({ status: 404 });
    } finally {
      await setLinkAccess(projectId, false);
    }
  });

  it("shows link viewers only the active version's cuts", () => {
    const cuts = [
      { id: "new", revisionId: "r2" },
      { id: "old", revisionId: "r1" },
    ];
    expect(watchableCuts("live", "r1", cuts).map((cut) => cut.id)).toEqual(["old"]);
    expect(watchableCuts("live", "r3", cuts)).toEqual([]);
    expect(watchableCuts("upload", "r3", cuts).map((cut) => cut.id)).toEqual(["new"]);
  });
});

describe("GitHub people search", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("puts the exact login first and reports rate limits with a wait time", async () => {
    await addUser("search-user");
    vi.stubEnv("GITHUB_TOKEN", "test-token");
    const searcher = actor("search-user");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url.includes("/users/mon")) return Response.json({ id: 3, login: "mon", type: "User" });
        return Response.json({
          items: [
            { id: 1, login: "mona", type: "User" },
            { id: 2, login: "monaorg", type: "Organization" },
            { id: 3, login: "mon", type: "User" },
          ],
        });
      }),
    );
    const people = await searchGitHubPeople(searcher, "mon");
    expect(people.map((person) => person.login)).toEqual(["mon", "mona"]);

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("slow down", { status: 403, headers: { "x-ratelimit-remaining": "0", "retry-after": "42" } })),
    );
    await expect(searchGitHubPeople(searcher, "zzz")).rejects.toMatchObject({ status: 429, details: { retryAfter: 42 } });
    // Cooling down: no new request goes out.
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    await expect(searchGitHubPeople(searcher, "yyy")).rejects.toMatchObject({ status: 429 });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
