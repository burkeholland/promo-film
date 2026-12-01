import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { getDb, schema, closeDb } from "@/server/db";
import { seal, tokenHash } from "@/server/crypto";
import { currentActor, resolveApiToken } from "@/server/http";
import {
  hasAllowedOrgMembership,
  hasCurrentOrgMembership,
} from "@/server/github-auth";

vi.mock("@/auth", () => ({
  auth: vi.fn(async () => ({ user: { id: "session-removed-user" } })),
}));

describe("GitHub organization access", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("accepts an active membership in any allowed organization", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url.endsWith("/github")) return new Response("not found", { status: 404 });
        if (url.endsWith("/microsoft")) {
          return Response.json({ state: "active" });
        }
        throw new Error(`unexpected ${url}`);
      }),
    );
    await expect(
      hasAllowedOrgMembership("gho_test", ["github", "microsoft"]),
    ).resolves.toBe(true);
  });

  it("denies an unaffiliated user and fails closed on a verification error", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("not found", { status: 404 })));
    await expect(hasAllowedOrgMembership("gho_test", ["github"])).resolves.toBe(false);
    vi.stubGlobal("fetch", vi.fn(async () => new Response("forbidden", { status: 403 })));
    await expect(hasAllowedOrgMembership("gho_test", ["github"])).rejects.toThrow(
      /could not verify/i,
    );
  });

  it("lets a member of one org in when another allowed org refuses the check", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) =>
        String(input).endsWith("/github")
          ? new Response("SSO required", { status: 403 })
          : Response.json({ state: "active" }),
      ),
    );
    await expect(hasAllowedOrgMembership("gho_test", ["github", "microsoft"])).resolves.toBe(true);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) =>
        String(input).endsWith("/github")
          ? new Response("SSO required", { status: 403 })
          : new Response("not found", { status: 404 }),
      ),
    );
    await expect(hasAllowedOrgMembership("gho_test", ["github", "microsoft"])).rejects.toThrow(
      /could not verify/i,
    );
  });
});

describe("current organization authorization", () => {
  afterAll(async () => closeDb());
  afterEach(() => vi.unstubAllGlobals());

  it("denies removed members, clears verification, and revokes their API keys", async () => {
    const db = await getDb();
    const oldVerification = new Date(Date.now() - 2 * 60_000);
    await db.insert(schema.users).values({
      id: "session-removed-user",
      githubId: "github-removed-user",
      login: "removed-user",
      githubToken: seal("gho_removed_user"),
      orgVerifiedAt: oldVerification,
    });
    await db.insert(schema.apiTokens).values({
      id: "token-removed-user",
      userId: "session-removed-user",
      name: "test agent",
      hash: tokenHash("pfs_removed_user"),
      scope: "full",
    });
    vi.stubGlobal("fetch", vi.fn(async () => new Response("not found", { status: 404 })));

    await expect(resolveApiToken("pfs_removed_user")).resolves.toBeNull();
    await expect(currentActor()).resolves.toBeNull();

    const [user] = await db
      .select()
      .from(schema.users)
      .where(eq(schema.users.id, "session-removed-user"));
    const [token] = await db
      .select()
      .from(schema.apiTokens)
      .where(eq(schema.apiTokens.id, "token-removed-user"));
    expect(user.orgVerifiedAt).toBeNull();
    expect(token.revokedAt).toBeInstanceOf(Date);
  });

  it("refreshes and persists an active membership verification", async () => {
    const db = await getDb();
    const oldVerification = new Date(Date.now() - 2 * 60_000);
    const [user] = await db
      .insert(schema.users)
      .values({
        id: "active-member-user",
        githubId: "github-active-user",
        login: "active-user",
        githubToken: seal("gho_active_user"),
        orgVerifiedAt: oldVerification,
      })
      .returning();
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ state: "active" })));

    await expect(hasCurrentOrgMembership(user)).resolves.toBe(true);

    const [updated] = await db
      .select()
      .from(schema.users)
      .where(eq(schema.users.id, user.id));
    expect(updated.orgVerifiedAt!.getTime()).toBeGreaterThan(oldVerification.getTime());
  });
});
