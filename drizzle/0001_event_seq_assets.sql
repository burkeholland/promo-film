DROP INDEX "project_repo_idx";
--> statement-breakpoint
UPDATE "project" SET "repo_owner" = lower("repo_owner"), "repo_name" = lower("repo_name") WHERE "repo_owner" IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX "project_repo_idx" ON "project" ("owner_id", "repo_owner", "repo_name", "repo_branch", "repo_path");
--> statement-breakpoint
ALTER TABLE "project_event" ADD COLUMN "seq" bigserial NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX "event_project_seq_idx" ON "project_event" ("project_id", "seq");
--> statement-breakpoint
CREATE TABLE "project_asset" (
  "id" text PRIMARY KEY NOT NULL,
  "project_id" text NOT NULL REFERENCES "project"("id") ON DELETE cascade,
  "path" text NOT NULL,
  "mime" text NOT NULL,
  "size" integer NOT NULL,
  "sha256" text NOT NULL,
  "storage_key" text NOT NULL UNIQUE,
  "uploaded_by" text NOT NULL REFERENCES "promo_user"("id") ON DELETE cascade,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "project_asset_path_idx" ON "project_asset" ("project_id", "path");