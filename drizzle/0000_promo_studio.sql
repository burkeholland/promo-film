CREATE TABLE "promo_user" (
  "id" text PRIMARY KEY NOT NULL,
  "github_id" text NOT NULL UNIQUE,
  "login" text NOT NULL UNIQUE,
  "name" text,
  "email" text,
  "image" text,
  "github_token" text,
  "org_verified_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "promo_user_login_idx" ON "promo_user" ("login");
--> statement-breakpoint

CREATE TABLE "project" (
  "id" text PRIMARY KEY NOT NULL,
  "owner_id" text NOT NULL REFERENCES "promo_user"("id") ON DELETE CASCADE,
  "title" text NOT NULL,
  "kind" text DEFAULT 'live' NOT NULL,
  "repo_owner" text,
  "repo_name" text,
  "repo_branch" text,
  "repo_path" text DEFAULT '' NOT NULL,
  "active_revision_id" text,
  "webhook_secret" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "project_owner_idx" ON "project" ("owner_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "project_repo_idx" ON "project" ("owner_id", "repo_owner", "repo_name");
--> statement-breakpoint

CREATE TABLE "project_member" (
  "project_id" text NOT NULL REFERENCES "project"("id") ON DELETE CASCADE,
  "user_id" text NOT NULL REFERENCES "promo_user"("id") ON DELETE CASCADE,
  "role" text DEFAULT 'reviewer' NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "project_member_pkey" PRIMARY KEY("project_id", "user_id")
);
--> statement-breakpoint

CREATE TABLE "revision" (
  "id" text PRIMARY KEY NOT NULL,
  "project_id" text NOT NULL REFERENCES "project"("id") ON DELETE CASCADE,
  "sha" text NOT NULL,
  "branch" text NOT NULL,
  "message" text,
  "author" text,
  "committed_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "revision_sha_length" CHECK (char_length("sha") = 40)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "revision_project_sha_idx" ON "revision" ("project_id", "sha");
--> statement-breakpoint
CREATE INDEX "revision_project_created_idx" ON "revision" ("project_id", "created_at");
--> statement-breakpoint

CREATE TABLE "review_note" (
  "id" text PRIMARY KEY NOT NULL,
  "project_id" text NOT NULL REFERENCES "project"("id") ON DELETE CASCADE,
  "revision_id" text NOT NULL REFERENCES "revision"("id") ON DELETE CASCADE,
  "author_id" text NOT NULL REFERENCES "promo_user"("id") ON DELETE CASCADE,
  "body" text NOT NULL,
  "cut_time" double precision NOT NULL,
  "frame" integer NOT NULL,
  "scene" text NOT NULL,
  "scene_time" double precision NOT NULL,
  "status" text DEFAULT 'open' NOT NULL,
  "claimed_by" text,
  "claimed_by_user_id" text REFERENCES "promo_user"("id") ON DELETE SET NULL,
  "claimed_at" timestamp with time zone,
  "resolved_by_user_id" text REFERENCES "promo_user"("id") ON DELETE SET NULL,
  "resolved_commit" text,
  "resolution" text,
  "resolved_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "note_project_status_idx" ON "review_note" ("project_id", "status");
--> statement-breakpoint
CREATE INDEX "note_revision_idx" ON "review_note" ("revision_id");
--> statement-breakpoint

CREATE TABLE "caption_edit" (
  "id" text PRIMARY KEY NOT NULL,
  "note_id" text REFERENCES "review_note"("id") ON DELETE CASCADE,
  "project_id" text NOT NULL REFERENCES "project"("id") ON DELETE CASCADE,
  "revision_id" text NOT NULL REFERENCES "revision"("id") ON DELETE CASCADE,
  "author_id" text NOT NULL REFERENCES "promo_user"("id") ON DELETE CASCADE,
  "cut_time" double precision NOT NULL,
  "frame" integer NOT NULL,
  "scene" text NOT NULL,
  "scene_time" double precision NOT NULL,
  "before" text NOT NULL,
  "after" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "caption_project_idx" ON "caption_edit" ("project_id", "created_at");
--> statement-breakpoint

CREATE TABLE "review_presence" (
  "project_id" text NOT NULL REFERENCES "project"("id") ON DELETE CASCADE,
  "user_id" text NOT NULL REFERENCES "promo_user"("id") ON DELETE CASCADE,
  "session_id" text NOT NULL,
  "revision_id" text REFERENCES "revision"("id") ON DELETE SET NULL,
  "cut_time" double precision DEFAULT 0 NOT NULL,
  "seen_at" timestamp with time zone NOT NULL,
  "expires_at" timestamp with time zone NOT NULL,
  CONSTRAINT "review_presence_pkey" PRIMARY KEY("project_id", "user_id", "session_id")
);
--> statement-breakpoint
CREATE INDEX "presence_expiry_idx" ON "review_presence" ("expires_at");
--> statement-breakpoint

CREATE TABLE "api_token" (
  "id" text PRIMARY KEY NOT NULL,
  "user_id" text NOT NULL REFERENCES "promo_user"("id") ON DELETE CASCADE,
  "name" text NOT NULL,
  "hash" text NOT NULL UNIQUE,
  "scope" text DEFAULT 'full' NOT NULL,
  "project_ids" jsonb,
  "expires_at" timestamp with time zone,
  "revoked_at" timestamp with time zone,
  "last_used_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "api_token_user_idx" ON "api_token" ("user_id");
--> statement-breakpoint
CREATE INDEX "api_token_live_idx" ON "api_token" ("revoked_at", "expires_at");
--> statement-breakpoint

CREATE TABLE "video_cut" (
  "id" text PRIMARY KEY NOT NULL,
  "project_id" text NOT NULL REFERENCES "project"("id") ON DELETE CASCADE,
  "revision_id" text REFERENCES "revision"("id") ON DELETE SET NULL,
  "uploaded_by" text NOT NULL REFERENCES "promo_user"("id") ON DELETE CASCADE,
  "name" text NOT NULL,
  "mime" text DEFAULT 'video/mp4' NOT NULL,
  "size" integer NOT NULL,
  "storage_key" text NOT NULL UNIQUE,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "video_cut_project_idx" ON "video_cut" ("project_id", "created_at");
--> statement-breakpoint

CREATE TABLE "video_upload" (
  "id" text PRIMARY KEY NOT NULL,
  "project_id" text NOT NULL REFERENCES "project"("id") ON DELETE CASCADE,
  "revision_id" text REFERENCES "revision"("id") ON DELETE SET NULL,
  "user_id" text NOT NULL REFERENCES "promo_user"("id") ON DELETE CASCADE,
  "name" text NOT NULL,
  "mime" text NOT NULL,
  "size" integer NOT NULL,
  "chunk_count" integer NOT NULL,
  "storage_key" text NOT NULL,
  "state" text DEFAULT 'uploading' NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint

CREATE TABLE "video_upload_part" (
  "upload_id" text NOT NULL REFERENCES "video_upload"("id") ON DELETE CASCADE,
  "part_index" integer NOT NULL,
  "size" integer NOT NULL,
  "sha256" text NOT NULL,
  CONSTRAINT "video_upload_part_pkey" PRIMARY KEY("upload_id", "part_index")
);
--> statement-breakpoint

CREATE TABLE "project_event" (
  "id" text PRIMARY KEY NOT NULL,
  "project_id" text NOT NULL REFERENCES "project"("id") ON DELETE CASCADE,
  "type" text NOT NULL,
  "actor_id" text,
  "payload" jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "event_project_time_idx" ON "project_event" ("project_id", "created_at", "id");
--> statement-breakpoint
