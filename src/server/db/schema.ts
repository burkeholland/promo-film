import {
  bigserial,
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

/** What a person can do on one project: watch, leave notes, also invite people, or everything. */
export type ProjectRole = "owner" | "editor" | "reviewer" | "viewer";
/** What a person can do across the studio: open shared projects, also create them, or also manage people. */
export type SiteRole = "member" | "creator" | "admin";
export type ProjectKind = "live" | "upload";
export type NoteStatus = "open" | "assigned" | "in_progress" | "ready" | "done";
export type AssigneeKind = "agent" | "user";
export type ActivityKind =
  | "reply"
  | "assigned"
  | "started"
  | "progress"
  | "fix_ready"
  | "sent_back"
  | "resolved"
  | "reopened";
export type TokenScope = "read" | "comment" | "full";

export const users = pgTable(
  "promo_user",
  {
    id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
    githubId: text("github_id").notNull().unique(),
    login: text("login").notNull().unique(),
    name: text("name"),
    email: text("email"),
    image: text("image"),
    githubToken: text("github_token"),
    orgVerifiedAt: timestamp("org_verified_at", { withTimezone: true, mode: "date" }),
    siteRole: text("site_role").$type<SiteRole>().notNull().default("member"),
    /** Null for people an admin or owner added who haven't signed in yet. */
    lastSignInAt: timestamp("last_sign_in_at", { withTimezone: true, mode: "date" }),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
  },
  (table) => [index("promo_user_login_idx").on(table.login)],
);

export const projects = pgTable(
  "project",
  {
    id: text("id").primaryKey(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    kind: text("kind").$type<ProjectKind>().notNull().default("live"),
    repoOwner: text("repo_owner"),
    repoName: text("repo_name"),
    repoBranch: text("repo_branch"),
    repoPath: text("repo_path").notNull().default(""),
    activeRevisionId: text("active_revision_id"),
    webhookSecret: text("webhook_secret"),
    // On: anyone signed in to Studio with the link can watch, read-only.
    linkAccess: boolean("link_access").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
  },
  (table) => [
    index("project_owner_idx").on(table.ownerId),
    uniqueIndex("project_repo_idx").on(
      table.ownerId,
      table.repoOwner,
      table.repoName,
      table.repoBranch,
      table.repoPath,
    ),
  ],
);

export const projectMembers = pgTable(
  "project_member",
  {
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: text("role").$type<ProjectRole>().notNull().default("reviewer"),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.projectId, table.userId] })],
);

export const revisions = pgTable(
  "revision",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    sha: text("sha").notNull(),
    branch: text("branch").notNull(),
    message: text("message"),
    author: text("author"),
    committedAt: timestamp("committed_at", { withTimezone: true, mode: "date" }),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("revision_project_sha_idx").on(table.projectId, table.sha),
    index("revision_project_created_idx").on(table.projectId, table.createdAt.desc()),
  ],
);

export const notes = pgTable(
  "review_note",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    revisionId: text("revision_id")
      .notNull()
      .references(() => revisions.id, { onDelete: "cascade" }),
    authorId: text("author_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    body: text("body").notNull(),
    cutTime: doublePrecision("cut_time").notNull(),
    frame: integer("frame").notNull(),
    scene: text("scene").notNull(),
    sceneTime: doublePrecision("scene_time").notNull(),
    status: text("status").$type<NoteStatus>().notNull().default("open"),
    claimedBy: text("claimed_by"),
    claimedByUserId: text("claimed_by_user_id").references(() => users.id, { onDelete: "set null" }),
    claimedAt: timestamp("claimed_at", { withTimezone: true, mode: "date" }),
    resolvedByUserId: text("resolved_by_user_id").references(() => users.id, { onDelete: "set null" }),
    resolvedCommit: text("resolved_commit"),
    resolution: text("resolution"),
    resolvedAt: timestamp("resolved_at", { withTimezone: true, mode: "date" }),
    assigneeKind: text("assignee_kind").$type<AssigneeKind>(),
    assigneeUserId: text("assignee_user_id").references(() => users.id, { onDelete: "set null" }),
    round: integer("round").notNull().default(1),
    progress: text("progress"),
    progressPct: integer("progress_pct"),
    fixCommit: text("fix_commit"),
    fixRevisionId: text("fix_revision_id").references(() => revisions.id, { onDelete: "set null" }),
    fixSummary: text("fix_summary"),
    fixReadyAt: timestamp("fix_ready_at", { withTimezone: true, mode: "date" }),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
  },
  (table) => [
    index("note_project_status_idx").on(table.projectId, table.status),
    index("note_revision_idx").on(table.revisionId),
  ],
);

export const noteActivity = pgTable(
  "note_activity",
  {
    id: text("id").primaryKey(),
    seq: bigserial("seq", { mode: "number" }).notNull(),
    noteId: text("note_id")
      .notNull()
      .references(() => notes.id, { onDelete: "cascade" }),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    kind: text("kind").$type<ActivityKind>().notNull(),
    actorId: text("actor_id").references(() => users.id, { onDelete: "set null" }),
    actorName: text("actor_name").notNull(),
    agent: boolean("agent").notNull().default(false),
    round: integer("round").notNull().default(1),
    body: text("body"),
    data: jsonb("data").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
  },
  (table) => [
    index("note_activity_note_idx").on(table.noteId, table.seq),
    index("note_activity_project_idx").on(table.projectId, table.seq),
  ],
);

export const captionEdits = pgTable(
  "caption_edit",
  {
    id: text("id").primaryKey(),
    noteId: text("note_id").references(() => notes.id, { onDelete: "cascade" }),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    revisionId: text("revision_id")
      .notNull()
      .references(() => revisions.id, { onDelete: "cascade" }),
    authorId: text("author_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    cutTime: doublePrecision("cut_time").notNull(),
    frame: integer("frame").notNull(),
    scene: text("scene").notNull(),
    sceneTime: doublePrecision("scene_time").notNull(),
    before: text("before").notNull(),
    after: text("after").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
  },
  (table) => [index("caption_project_idx").on(table.projectId, table.createdAt.desc())],
);

export const presence = pgTable(
  "review_presence",
  {
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    sessionId: text("session_id").notNull(),
    revisionId: text("revision_id").references(() => revisions.id, { onDelete: "set null" }),
    cutTime: doublePrecision("cut_time").notNull().default(0),
    seenAt: timestamp("seen_at", { withTimezone: true, mode: "date" }).notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.projectId, table.userId, table.sessionId] }),
    index("presence_expiry_idx").on(table.expiresAt),
  ],
);

export const apiTokens = pgTable(
  "api_token",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    hash: text("hash").notNull().unique(),
    scope: text("scope").$type<TokenScope>().notNull().default("full"),
    projectIds: jsonb("project_ids").$type<string[] | null>(),
    expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" }),
    revokedAt: timestamp("revoked_at", { withTimezone: true, mode: "date" }),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true, mode: "date" }),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
  },
  (table) => [
    index("api_token_user_idx").on(table.userId),
    index("api_token_live_idx").on(table.revokedAt, table.expiresAt),
  ],
);

export const videoCuts = pgTable(
  "video_cut",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    revisionId: text("revision_id").references(() => revisions.id, { onDelete: "set null" }),
    uploadedBy: text("uploaded_by")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    mime: text("mime").notNull().default("video/mp4"),
    size: integer("size").notNull(),
    storageKey: text("storage_key").notNull().unique(),
    /** SubRip captions made alongside a rendered cut. */
    captions: text("captions"),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
  },
  (table) => [index("video_cut_project_idx").on(table.projectId, table.createdAt.desc())],
);

export type RenderState = "queued" | "running" | "done" | "failed";

/** An MP4 made on the server from the project's source at one commit. */
export const renders = pgTable(
  "project_render",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    revisionId: text("revision_id").references(() => revisions.id, { onDelete: "set null" }),
    sha: text("sha").notNull(),
    requestedBy: text("requested_by")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    state: text("state").$type<RenderState>().notNull().default("queued"),
    stage: text("stage").notNull().default("Waiting for a render machine"),
    progress: doublePrecision("progress").notNull().default(0),
    /** HMAC of the one-time token the render machine uses; cleared when the render ends. */
    tokenHash: text("token_hash"),
    uploadId: text("upload_id"),
    cutId: text("cut_id").references(() => videoCuts.id, { onDelete: "set null" }),
    error: text("error"),
    log: text("log"),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
    startedAt: timestamp("started_at", { withTimezone: true, mode: "date" }),
    heartbeatAt: timestamp("heartbeat_at", { withTimezone: true, mode: "date" }),
    finishedAt: timestamp("finished_at", { withTimezone: true, mode: "date" }),
  },
  (table) => [
    index("render_project_idx").on(table.projectId, table.createdAt.desc()),
    uniqueIndex("render_one_active_idx")
      .on(table.projectId)
      .where(sql`${table.state} in ('queued', 'running')`),
  ],
);

export const videoUploads = pgTable("video_upload", {
  id: text("id").primaryKey(),
  projectId: text("project_id")
    .notNull()
    .references(() => projects.id, { onDelete: "cascade" }),
  revisionId: text("revision_id").references(() => revisions.id, { onDelete: "set null" }),
  userId: text("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  mime: text("mime").notNull(),
  size: integer("size").notNull(),
  chunkCount: integer("chunk_count").notNull(),
  storageKey: text("storage_key").notNull(),
  state: text("state").$type<"uploading" | "completing">().notNull().default("uploading"),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
});

export const videoUploadParts = pgTable(
  "video_upload_part",
  {
    uploadId: text("upload_id")
      .notNull()
      .references(() => videoUploads.id, { onDelete: "cascade" }),
    partIndex: integer("part_index").notNull(),
    size: integer("size").notNull(),
    sha256: text("sha256").notNull(),
  },
  (table) => [primaryKey({ columns: [table.uploadId, table.partIndex] })],
);

export const events = pgTable(
  "project_event",
  {
    id: text("id").primaryKey(),
    seq: bigserial("seq", { mode: "number" }).notNull(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    type: text("type").notNull(),
    actorId: text("actor_id"),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
  },
  (table) => [
    index("event_project_time_idx").on(table.projectId, table.createdAt, table.id),
    uniqueIndex("event_project_seq_idx").on(table.projectId, table.seq),
  ],
);

// No longer used: GitHub holds every source file, and the preview reads media from Git or Git
// LFS only. Kept so existing databases need no destructive migration; drop it in a later one.
export const projectAssets = pgTable(
  "project_asset",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    path: text("path").notNull(),
    mime: text("mime").notNull(),
    size: integer("size").notNull(),
    sha256: text("sha256").notNull(),
    storageKey: text("storage_key").notNull().unique(),
    uploadedBy: text("uploaded_by")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex("project_asset_path_idx").on(table.projectId, table.path)],
);

export const revisionStateConstraint = sql`char_length(${revisions.sha}) = 40`;

export const schema = {
  users,
  projects,
  projectMembers,
  revisions,
  notes,
  noteActivity,
  captionEdits,
  presence,
  apiTokens,
  videoCuts,
  videoUploads,
  videoUploadParts,
  renders,
  events,
  projectAssets,
};

export const PROJECT_MEMBER_ROLES = ["owner", "editor", "reviewer", "viewer"] as const;
export const SITE_ROLES = ["member", "creator", "admin"] as const;
export const PROJECT_KINDS = ["live", "upload"] as const;
export const NOTE_STATUSES = ["open", "assigned", "in_progress", "ready", "done"] as const;
export const TOKEN_SCOPES = ["read", "comment", "full"] as const;
