ALTER TABLE "video_cut" ADD COLUMN "captions" text;
--> statement-breakpoint
CREATE TABLE "project_render" (
  "id" text PRIMARY KEY NOT NULL,
  "project_id" text NOT NULL REFERENCES "project"("id") ON DELETE CASCADE,
  "revision_id" text REFERENCES "revision"("id") ON DELETE SET NULL,
  "sha" text NOT NULL,
  "requested_by" text NOT NULL REFERENCES "promo_user"("id") ON DELETE CASCADE,
  "state" text DEFAULT 'queued' NOT NULL,
  "stage" text DEFAULT 'Waiting for a render machine' NOT NULL,
  "progress" double precision DEFAULT 0 NOT NULL,
  "token_hash" text,
  "upload_id" text,
  "cut_id" text REFERENCES "video_cut"("id") ON DELETE SET NULL,
  "error" text,
  "log" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "started_at" timestamp with time zone,
  "heartbeat_at" timestamp with time zone,
  "finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE INDEX "render_project_idx" ON "project_render" ("project_id", "created_at");
--> statement-breakpoint
CREATE UNIQUE INDEX "render_one_active_idx" ON "project_render" ("project_id") WHERE "state" in ('queued', 'running');
