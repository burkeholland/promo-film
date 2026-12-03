import { adminLogins, devAuthEnabled } from "@/server/env";
import type { ProjectRole, SiteRole } from "@/server/db/schema";

const siteRank: Record<SiteRole, number> = { member: 0, creator: 1, admin: 2 };
const projectRank: Record<ProjectRole, number> = { viewer: 0, reviewer: 1, editor: 2, owner: 3 };

export type ProjectAccess = "view" | "comment" | "edit" | "full";
const accessRank: Record<ProjectAccess, number> = { view: 0, comment: 1, edit: 2, full: 3 };

export function isSiteRole(value: unknown): value is SiteRole {
  return typeof value === "string" && value in siteRank;
}

/** True when the server's admin list names this person, so the UI and API never demote them. */
export function isBootstrapAdmin(user: { login: string; githubId: string }): boolean {
  // Local test accounts share logins with real people, so they only count where dev sign-in is on.
  if (user.githubId.startsWith("dev:") && !devAuthEnabled()) return false;
  return adminLogins().includes(user.login.toLowerCase());
}

/** The stored role, raised to admin for the server's admin list. */
export function effectiveSiteRole(user: {
  login: string;
  githubId: string;
  siteRole: SiteRole | null | undefined;
}): SiteRole {
  const stored = isSiteRole(user.siteRole) ? user.siteRole : "member";
  return isBootstrapAdmin(user) ? "admin" : stored;
}

export function siteRoleAtLeast(role: SiteRole, minimum: SiteRole): boolean {
  return siteRank[role] >= siteRank[minimum];
}

export function projectRoleAllows(role: ProjectRole, minimum: ProjectAccess): boolean {
  return projectRank[role] >= accessRank[minimum];
}

export function projectRoleRank(role: ProjectRole): number {
  return projectRank[role];
}

export const PROJECT_ACCESS_DENIED: Record<Exclude<ProjectAccess, "view">, string> = {
  comment: "Viewers can watch this project but can't change it",
  edit: "Only editors and the owner can invite people",
  full: "Only the project owner can change that",
};
