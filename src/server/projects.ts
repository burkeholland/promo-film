import { and, count, desc, eq, gt, inArray, ne, or, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db";
import { renderRunner } from "@/server/env";
import { appendEvent } from "@/server/events";
import { id } from "@/server/ids";
import { HttpError, requireProjectAccess, type Actor } from "@/server/http";
import { latestRender, renderLatest } from "@/server/renders";
import {
  branchRevision,
  changedPaths,
  filmFolders,
  getRepository,
  removeRepoFolder,
  requireRepoAccess,
  type GitHubRevision,
} from "@/server/github";
import {
  accountInstallation,
  installationById,
  installationRepos,
  installUrl,
  type InstalledRepo,
} from "@/server/github-app";
import { readPreviewSource } from "@/server/repo-files";
import { getVideoStorage } from "@/server/video-storage";
import { ensureStudioUser } from "@/server/github-users";
import { siteRoleAtLeast } from "@/server/roles";
import type { ProjectRole } from "@/server/db/schema";

const SHA_PATTERN = /^[0-9a-f]{40}$/;

export interface ProjectInput {
  title: string;
  kind: "live" | "upload";
  repoOwner?: string | null;
  repoName?: string | null;
  repoBranch?: string | null;
  repoPath?: string | null;
}

export async function visibleProjects(actor: Actor) {
  const db = await getDb();
  const projects = await db
    .selectDistinct({
      id: schema.projects.id,
      title: schema.projects.title,
      kind: schema.projects.kind,
      repoOwner: schema.projects.repoOwner,
      repoName: schema.projects.repoName,
      repoBranch: schema.projects.repoBranch,
      repoPath: schema.projects.repoPath,
      activeRevisionId: schema.projects.activeRevisionId,
      updatedAt: schema.projects.updatedAt,
    })
    .from(schema.projects)
    .leftJoin(schema.projectMembers, eq(schema.projectMembers.projectId, schema.projects.id))
    .where(
      and(
        or(
          eq(schema.projects.ownerId, actor.id),
          eq(schema.projectMembers.userId, actor.id),
        ),
        // A key limited to some projects lists only those projects.
        actor.projectIds?.length ? inArray(schema.projects.id, actor.projectIds) : undefined,
      ),
    )
    .orderBy(desc(schema.projects.updatedAt));
  if (!projects.length) return [];
  const open = await db
    .select({ projectId: schema.notes.projectId, open: count() })
    .from(schema.notes)
    .where(
      and(
        inArray(schema.notes.projectId, projects.map((project) => project.id)),
        ne(schema.notes.status, "done"),
      ),
    )
    .groupBy(schema.notes.projectId);
  const openBy = new Map(open.map((row) => [row.projectId, Number(row.open)]));
  return projects.map((project) => ({ ...project, openNotes: openBy.get(project.id) ?? 0 }));
}

function isUniqueViolation(error: unknown): boolean {
  for (let current = error; current && typeof current === "object"; ) {
    if ((current as { code?: string }).code === "23505") return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

/** Live projects with someone in the room, for the revision poller. */
export async function liveProjectsWithPresence() {
  const db = await getDb();
  return db
    .selectDistinct({ project: schema.projects, owner: schema.users })
    .from(schema.projects)
    .innerJoin(schema.presence, eq(schema.presence.projectId, schema.projects.id))
    .innerJoin(schema.users, eq(schema.users.id, schema.projects.ownerId))
    .where(and(eq(schema.projects.kind, "live"), gt(schema.presence.expiresAt, new Date())));
}

function cleanRepoPath(value: string | null | undefined): string {
  const clean = (value ?? "").replaceAll("\\", "/").replace(/^\/+|\/+$/g, "");
  if (!clean) return "";
  if (clean.split("/").some((part) => part === "." || part === ".." || !part)) {
    throw new HttpError(400, "Repository path is invalid");
  }
  return clean;
}

export async function insertRevision(
  projectId: string,
  revision: GitHubRevision,
): Promise<typeof schema.revisions.$inferSelect> {
  if (!SHA_PATTERN.test(revision.sha)) throw new HttpError(502, "GitHub returned an invalid commit");
  const db = await getDb();
  const revisionId = id("rev");
  await db
    .insert(schema.revisions)
    .values({
      id: revisionId,
      projectId,
      sha: revision.sha,
      branch: revision.branch,
      message: revision.message,
      author: revision.author,
      committedAt: revision.committedAt,
    })
    .onConflictDoNothing({ target: [schema.revisions.projectId, schema.revisions.sha] });
  const [stored] = await db
    .select()
    .from(schema.revisions)
    .where(
      and(
        eq(schema.revisions.projectId, projectId),
        eq(schema.revisions.sha, revision.sha),
      ),
    )
    .limit(1);
  if (!stored) throw new Error("Revision disappeared after insert");
  return stored;
}

/**
 * Removes a project and everything Studio keeps for it: notes, versions, MP4s. Nothing is kept
 * aside, so adding the folder again starts clean. With removeFolder, the project's folder is
 * deleted from GitHub first, so a refused commit leaves the project as it was.
 */
export async function deleteProject(
  actor: Actor,
  projectId: string,
  options: { removeFolder?: boolean } = {},
) {
  if (actor.tokenId || (actor.scope && actor.scope !== "full")) {
    throw new HttpError(403, "Agent keys can't delete projects");
  }
  const { project, role } = await requireProjectAccess(projectId, actor, "full");
  if (role !== "owner") throw new HttpError(403, "Only the project owner can delete it");
  let removedFolder: string | null = null;
  if (options.removeFolder) {
    if (project.kind !== "live" || !project.repoOwner || !project.repoName || !project.repoBranch) {
      throw new HttpError(400, "This project has no GitHub folder");
    }
    if (!project.repoPath) throw new HttpError(400, "Studio won't remove the top folder of a repository");
    const db = await getDb();
    const folder = project.repoPath;
    const [shared] = await db
      .select({ id: schema.projects.id })
      .from(schema.projects)
      .where(
        and(
          ne(schema.projects.id, project.id),
          eq(schema.projects.kind, "live"),
          sql`lower(${schema.projects.repoOwner}) = ${project.repoOwner.toLowerCase()}`,
          sql`lower(${schema.projects.repoName}) = ${project.repoName.toLowerCase()}`,
          eq(schema.projects.repoBranch, project.repoBranch),
          or(
            eq(schema.projects.repoPath, folder),
            sql`left(${schema.projects.repoPath}, ${folder.length + 1}) = ${`${folder}/`}`,
          ),
        ),
      )
      .limit(1);
    if (shared) {
      throw new HttpError(409, `Another Studio project uses the ${folder} folder, so it has to stay`);
    }
    await removeRepoFolder(
      actor,
      {
        repoOwner: project.repoOwner,
        repoName: project.repoName,
        repoBranch: project.repoBranch,
        repoPath: project.repoPath,
      },
      `Remove ${project.repoPath}\n\nDeleted "${project.title}" in Promo Studio.`,
    );
    removedFolder = project.repoPath;
  }
  const db = await getDb();
  const keys = [
    ...(await db
      .select({ key: schema.videoCuts.storageKey })
      .from(schema.videoCuts)
      .where(eq(schema.videoCuts.projectId, projectId))),
    ...(await db
      .select({ key: schema.videoUploads.storageKey })
      .from(schema.videoUploads)
      .where(eq(schema.videoUploads.projectId, projectId))),
  ].map((row) => row.key);
  await db.delete(schema.projects).where(eq(schema.projects.id, projectId));
  const storage = getVideoStorage();
  await Promise.all(
    [...new Set(keys)].map((key) =>
      storage.discard(key).catch((error: unknown) => {
        console.warn(`[projects] couldn't discard ${key} after deleting ${projectId}`, error);
      }),
    ),
  );
  return { deleted: projectId, removedFolder };
}

export interface FolderSuggestion {
  repoOwner: string;
  repoName: string;
  repoBranch: string;
  repoPath: string;
  title: string;
}

/** "ci-factory-talk" becomes "Ci factory talk", the way Studio names projects. */
export function titleFromFolder(folder: string, repoName: string) {
  const words = (folder.split("/").pop() || repoName).replace(/[-_]+/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * Repos Studio's App can reach that the person can see. `named` is the install GitHub just sent
 * them back from; `account` is the App's install on their own account.
 */
async function installedRepos(
  actor: Actor,
  installationId?: number,
): Promise<{ named: InstalledRepo[]; account: InstalledRepo[] }> {
  const own = await accountInstallation(actor.login).catch(() => null);
  const named =
    installationId && own?.id !== installationId ? await installationById(installationId).catch(() => null) : null;
  const [namedRepos, accountRepos] = await Promise.all(
    [named, own].map(async (install) => {
      if (!install) return [];
      const repos = await installationRepos(install.id).catch(() => [] as InstalledRepo[]);
      if (install.account.toLowerCase() === actor.login.toLowerCase()) return repos;
      // Someone else's or an org's install: keep only repos this person can see on GitHub.
      const checked = await Promise.all(
        repos.slice(0, 30).map(async (repo) =>
          !repo.private ||
          (await requireRepoAccess(actor, repo.owner, repo.name, "read").then(
            () => true,
            () => false,
          ))
            ? repo
            : null,
        ),
      );
      return checked.filter((repo): repo is InstalledRepo => repo !== null);
    }),
  );
  // Coming back from installing on their own account: those repos are the ones just picked.
  return installationId && own?.id === installationId
    ? { named: accountRepos, account: [] }
    : { named: namedRepos, account: accountRepos };
}

export interface NewProjectOptions {
  suggestions: FolderSuggestion[];
  repos: Array<{ owner: string; name: string }>;
  installUrl: string | null;
}

/**
 * What the New project form offers: folders with film/edit.mjs that have no project yet, in repos
 * the person already uses or has installed Studio's App on, plus where to install the App.
 */
export async function newProjectOptions(actor: Actor, installationId?: number): Promise<NewProjectOptions> {
  const projects = (await visibleProjects(actor)).filter(
    (project) => project.kind === "live" && project.repoOwner && project.repoName && project.repoBranch,
  );
  const taken = new Set(
    projects.map((p) => `${p.repoOwner}/${p.repoName}@${p.repoBranch}:${p.repoPath ?? ""}`),
  );
  const { named, account } = await installedRepos(actor, installationId);
  // Scan the repos just installed first, then ones already in Studio, then the rest.
  const candidates = new Map<string, { owner: string; name: string; branch: string }>();
  const add = (owner: string, name: string, branch: string) => {
    const key = `${owner}/${name}@${branch}`.toLowerCase();
    if (!candidates.has(key)) candidates.set(key, { owner, name, branch });
  };
  for (const repo of named) add(repo.owner, repo.name, repo.defaultBranch);
  for (const p of projects) add(p.repoOwner!, p.repoName!, p.repoBranch!);
  for (const repo of account) add(repo.owner, repo.name, repo.defaultBranch);
  const installed = [...named, ...account];
  const found = await Promise.all(
    [...candidates.values()].slice(0, 8).map(async (repo) => {
      const folders = await filmFolders(actor, repo.owner, repo.name, repo.branch).catch(() => [] as string[]);
      return folders.map((folder) => ({
        repoOwner: repo.owner,
        repoName: repo.name,
        repoBranch: repo.branch,
        repoPath: folder,
        title: titleFromFolder(folder, repo.name),
      }));
    }),
  );
  return {
    suggestions: found
      .flat()
      .filter((s) => !taken.has(`${s.repoOwner}/${s.repoName}@${s.repoBranch}:${s.repoPath}`))
      .slice(0, 20),
    repos: installed.map((repo) => ({ owner: repo.owner, name: repo.name })),
    installUrl: await installUrl().catch(() => null),
  };
}

export function assertCanCreateProjects(actor: Actor) {
  if (!siteRoleAtLeast(actor.siteRole, "creator")) {
    throw new HttpError(403, "Ask an admin to let you create projects");
  }
  if (actor.scope && actor.scope !== "full") {
    throw new HttpError(403, "This token cannot create projects");
  }
}

export async function createProject(actor: Actor, input: ProjectInput) {
  assertCanCreateProjects(actor);
  if (actor.projectIds?.length) {
    throw new HttpError(403, "A token limited to some projects cannot create projects");
  }
  const title = input.title.trim();
  if (!title || title.length > 200) throw new HttpError(400, "Project title is invalid");
  const projectId = id("proj");
  const repoPath = cleanRepoPath(input.repoPath);
  // GitHub names are case-insensitive, so they are stored lower-cased for matching and uniqueness.
  let repoOwner = input.repoOwner?.trim().toLowerCase() || null;
  let repoName = input.repoName?.trim().toLowerCase() || null;
  const branch = input.repoBranch?.trim() || null;
  let revisionInput: GitHubRevision;
  const db = await getDb();

  if (input.kind === "live") {
    if (!repoOwner || !repoName || !branch) {
      throw new HttpError(400, "A live project needs a repository and branch");
    }
    const repository = await getRepository(actor, repoOwner, repoName);
    repoOwner = repository.owner.toLowerCase();
    repoName = repository.name.toLowerCase();
    const [existing] = await db
      .select({ id: schema.projects.id })
      .from(schema.projects)
      .where(
        and(
          eq(schema.projects.ownerId, actor.id),
          eq(schema.projects.repoOwner, repoOwner),
          eq(schema.projects.repoName, repoName),
          eq(schema.projects.repoBranch, branch),
          eq(schema.projects.repoPath, repoPath),
        ),
      )
      .limit(1);
    if (existing) {
      throw new HttpError(409, "You already have a project for this repository, branch and folder", {
        projectId: existing.id,
      });
    }
    revisionInput = await branchRevision(actor, repoOwner, repoName, branch);
    // A live project plays film/edit.mjs from its folder, so a folder without one is refused up front.
    try {
      await readPreviewSource(
        { id: projectId, ownerId: actor.id, repoOwner, repoName, repoPath },
        revisionInput.sha,
        "film/edit.mjs",
      );
    } catch (error) {
      if (error instanceof HttpError && error.status === 404) {
        throw new HttpError(
          400,
          `No film/edit.mjs in ${repoPath ? `the ${repoPath} folder` : "the top folder"} of ${repoOwner}/${repoName}@${branch}. Pick the folder that holds the promo-film project.`,
        );
      }
      throw error;
    }
  } else {
    revisionInput = {
      sha: "0".repeat(40),
      branch: "uploads",
      message: "Plain MP4 upload",
      author: actor.name ?? actor.login,
      committedAt: new Date(),
    };
  }

  await db.transaction(async (tx) => {
    await tx.insert(schema.projects).values({
      id: projectId,
      ownerId: actor.id,
      title,
      kind: input.kind,
      repoOwner,
      repoName,
      repoBranch: branch,
      repoPath,
    });
    await tx.insert(schema.projectMembers).values({
      projectId,
      userId: actor.id,
      role: "owner",
    });
  }).catch((error: unknown) => {
    if (isUniqueViolation(error)) {
      throw new HttpError(409, "You already have a project for this repository, branch and folder");
    }
    throw error;
  });
  const revision = await insertRevision(projectId, revisionInput);
  await db
    .update(schema.projects)
    .set({ activeRevisionId: revision.id, updatedAt: new Date() })
    .where(eq(schema.projects.id, projectId));
  await appendEvent(db, {
    projectId,
    type: "project.created",
    actorId: actor.id,
    payload: { projectId, revisionId: revision.id },
  });
  if (input.kind === "live") await renderLatest(projectId);
  return getProjectSnapshot(projectId);
}

export async function getProjectSnapshot(projectId: string) {
  const db = await getDb();
  const [project] = await db
    .select()
    .from(schema.projects)
    .where(eq(schema.projects.id, projectId))
    .limit(1);
  if (!project) throw new HttpError(404, "Project not found");
  const projectRevisions = await db
    .select()
    .from(schema.revisions)
    .where(eq(schema.revisions.projectId, projectId))
    .orderBy(desc(schema.revisions.createdAt));
  const cuts = await db
    .select({
      id: schema.videoCuts.id,
      revisionId: schema.videoCuts.revisionId,
      name: schema.videoCuts.name,
      mime: schema.videoCuts.mime,
      size: schema.videoCuts.size,
      createdAt: schema.videoCuts.createdAt,
      hasCaptions: sql<boolean>`${schema.videoCuts.captions} is not null`,
    })
    .from(schema.videoCuts)
    .where(eq(schema.videoCuts.projectId, projectId))
    .orderBy(desc(schema.videoCuts.createdAt), desc(schema.videoCuts.id));
  return {
    ...project,
    revisions: projectRevisions,
    cuts,
    render: await latestRender(projectId),
    renderEnabled:
      renderRunner() !== "off" && project.kind === "live" && Boolean(project.repoOwner),
  };
}

/** Link viewers see the active version's cuts only. An upload project without one shows its newest cut. Cuts come newest first. */
export function watchableCuts<T extends { revisionId: string | null }>(
  kind: string,
  activeRevisionId: string | null,
  cuts: T[],
): T[] {
  const active = cuts.filter((cut) => activeRevisionId && cut.revisionId === activeRevisionId);
  if (active.length || kind !== "upload") return active;
  return cuts.slice(0, 1);
}

/** True when a link viewer may play this cut. */
export async function isWatchableCut(
  project: { id: string; kind: string; activeRevisionId: string | null },
  cutId: string,
): Promise<boolean> {
  const db = await getDb();
  const cuts = await db
    .select({ id: schema.videoCuts.id, revisionId: schema.videoCuts.revisionId })
    .from(schema.videoCuts)
    .where(eq(schema.videoCuts.projectId, project.id))
    .orderBy(desc(schema.videoCuts.createdAt), desc(schema.videoCuts.id));
  return watchableCuts(project.kind, project.activeRevisionId, cuts).some((cut) => cut.id === cutId);
}

/** What a link viewer gets: the title and what it takes to play the video. No repo, commits or people. */
export async function getWatchSnapshot(projectId: string) {
  const full = await getProjectSnapshot(projectId);
  const active = full.revisions.find((revision) => revision.id === full.activeRevisionId);
  return {
    id: full.id,
    title: full.title,
    kind: full.kind,
    repoOwner: null,
    repoName: null,
    repoBranch: null,
    repoPath: null,
    activeRevisionId: full.activeRevisionId,
    revisions: active
      ? [{ id: active.id, sha: "", branch: "", message: null, createdAt: active.createdAt }]
      : [],
    cuts: watchableCuts(full.kind, full.activeRevisionId, full.cuts).map((cut) => ({
      ...cut,
      hasCaptions: false,
    })),
    render: null,
    renderEnabled: false,
    linkAccess: true,
  };
}

export async function setLinkAccess(projectId: string, linkAccess: boolean) {
  const db = await getDb();
  await db
    .update(schema.projects)
    .set({ linkAccess, updatedAt: new Date() })
    .where(eq(schema.projects.id, projectId));
}

/** True when any of the paths is inside the project's folder. The top folder holds everything. */
export function touchesFolder(paths: string[], folder: string): boolean {
  if (!folder) return true;
  const prefix = `${folder}/`;
  return paths.some((item) => item === folder || item.startsWith(prefix));
}

/**
 * Branch heads already known not to change a project's folder since its active version, so the
 * poller doesn't ask GitHub to compare the same commits every few seconds.
 */
const unchangedHeads = new Map<string, string>();

export interface PushChanges {
  /** The commit the branch was on before the push. */
  before: string;
  /** The commit the push moved the branch to. */
  after: string;
  /** Every path the push added, changed or removed, or null when GitHub's list is incomplete. */
  paths: string[] | null;
}

/**
 * Whether moving from the active version to `head` changes anything in the project's folder.
 * Uses the push's own file list when it describes this exact head, otherwise GitHub's compare
 * API. Anything uncertain counts as a change, so a version is never silently missed.
 */
async function folderChanged(
  actor: Actor,
  project: typeof schema.projects.$inferSelect,
  head: string,
  push?: PushChanges,
): Promise<boolean> {
  if (!project.repoPath) return true;
  const known = (sha: string) => unchangedHeads.get(project.id) === `${project.activeRevisionId}:${sha}`;
  if (known(head)) return false;
  const db = await getDb();
  const [active] = project.activeRevisionId
    ? await db
        .select({ sha: schema.revisions.sha })
        .from(schema.revisions)
        .where(eq(schema.revisions.id, project.activeRevisionId))
        .limit(1)
    : [];
  if (!active) return true;
  if (active.sha === head) return false;
  // A push's own list only covers before..after. It is enough only when the folder is known to
  // be unchanged up to `before`; otherwise an earlier lost delivery could hide a change.
  const pushCovers =
    push && push.after === head && push.paths && (push.before === active.sha || known(push.before));
  const paths = pushCovers
    ? push.paths
    : await changedPaths(actor, project.repoOwner!, project.repoName!, active.sha, head);
  if (!paths || touchesFolder(paths, project.repoPath)) return true;
  unchangedHeads.set(project.id, `${project.activeRevisionId}:${head}`);
  return false;
}

export async function refreshProjectRevision(
  actor: Actor,
  project: typeof schema.projects.$inferSelect,
  options: { onlyFolderChanges?: boolean; push?: PushChanges } = {},
) {
  if (project.kind !== "live" || !project.repoOwner || !project.repoName || !project.repoBranch) {
    throw new HttpError(400, "This project does not have a GitHub branch");
  }
  const revision = await branchRevision(
    actor,
    project.repoOwner,
    project.repoName,
    project.repoBranch,
  );
  if (
    options.onlyFolderChanges &&
    !(await folderChanged(actor, project, revision.sha, options.push))
  ) {
    return { project, revision: null, changed: false };
  }
  const stored = await insertRevision(project.id, revision);
  if (stored.id === project.activeRevisionId) return { project, revision: stored, changed: false };
  const db = await getDb();
  const [updated] = await db
    .update(schema.projects)
    .set({ activeRevisionId: stored.id, updatedAt: new Date() })
    .where(eq(schema.projects.id, project.id))
    .returning();
  await appendEvent(db, {
    projectId: project.id,
    type: "revision.created",
    actorId: actor.id,
    payload: { revisionId: stored.id, sha: stored.sha },
  });
  await renderLatest(project.id);
  return { project: updated, revision: stored, changed: true };
}

export async function listProjectMembers(projectId: string) {
  const db = await getDb();
  return db
    .select({
      id: schema.users.id,
      login: schema.users.login,
      name: schema.users.name,
      image: schema.users.image,
      role: schema.projectMembers.role,
      lastSignInAt: schema.users.lastSignInAt,
    })
    .from(schema.projectMembers)
    .innerJoin(schema.users, eq(schema.users.id, schema.projectMembers.userId))
    .where(eq(schema.projectMembers.projectId, projectId))
    .orderBy(schema.users.login);
}

export type InvitedRole = Exclude<ProjectRole, "owner">;

/**
 * Adds someone to a project, or changes their role. Editors can only add new people as
 * viewers or reviewers; the owner can do anything except change their own role.
 */
export async function addProjectMember(
  projectId: string,
  actor: Actor,
  actorRole: ProjectRole,
  login: string,
  role: InvitedRole = "reviewer",
) {
  if (role === "editor" && actorRole !== "owner") {
    throw new HttpError(403, "Only the project owner can add editors");
  }
  const user = await ensureStudioUser(actor, login);
  const db = await getDb();
  const [existing] = await db
    .select({ role: schema.projectMembers.role })
    .from(schema.projectMembers)
    .where(and(eq(schema.projectMembers.projectId, projectId), eq(schema.projectMembers.userId, user.id)))
    .limit(1);
  if (existing?.role === "owner") throw new HttpError(409, "The owner's role can't change");
  if (existing && actorRole !== "owner") {
    throw new HttpError(409, `${user.login} is already on this project`);
  }
  await db
    .insert(schema.projectMembers)
    .values({ projectId, userId: user.id, role })
    .onConflictDoUpdate({ target: [schema.projectMembers.projectId, schema.projectMembers.userId], set: { role } });
  return {
    id: user.id,
    login: user.login,
    name: user.name,
    image: user.image,
    role,
    added: !existing,
  };
}

export async function removeProjectMember(projectId: string, userId: string) {
  const db = await getDb();
  const [removed] = await db
    .delete(schema.projectMembers)
    .where(
      and(
        eq(schema.projectMembers.projectId, projectId),
        eq(schema.projectMembers.userId, userId),
        ne(schema.projectMembers.role, "owner"),
      ),
    )
    .returning();
  if (!removed) throw new HttpError(404, "That person isn't on this project");
}
