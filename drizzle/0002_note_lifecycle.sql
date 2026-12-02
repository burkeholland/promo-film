UPDATE "review_note" SET "status" = 'in_progress' WHERE "status" = 'claimed';
--> statement-breakpoint
UPDATE "review_note" SET "status" = 'done' WHERE "status" = 'resolved';
--> statement-breakpoint
ALTER TABLE "review_note" ADD COLUMN "assignee_kind" text;
--> statement-breakpoint
ALTER TABLE "review_note" ADD COLUMN "assignee_user_id" text REFERENCES "promo_user"("id") ON DELETE set null;
--> statement-breakpoint
ALTER TABLE "review_note" ADD COLUMN "round" integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
ALTER TABLE "review_note" ADD COLUMN "progress" text;
--> statement-breakpoint
ALTER TABLE "review_note" ADD COLUMN "progress_pct" integer;
--> statement-breakpoint
ALTER TABLE "review_note" ADD COLUMN "fix_commit" text;
--> statement-breakpoint
ALTER TABLE "review_note" ADD COLUMN "fix_revision_id" text REFERENCES "revision"("id") ON DELETE set null;
--> statement-breakpoint
ALTER TABLE "review_note" ADD COLUMN "fix_summary" text;
--> statement-breakpoint
ALTER TABLE "review_note" ADD COLUMN "fix_ready_at" timestamp with time zone;
--> statement-breakpoint
UPDATE "review_note" SET "assignee_kind" = 'agent' WHERE "status" = 'in_progress';
--> statement-breakpoint
CREATE TABLE "note_activity" (
  "id" text PRIMARY KEY NOT NULL,
  "seq" bigserial NOT NULL,
  "note_id" text NOT NULL REFERENCES "review_note"("id") ON DELETE cascade,
  "project_id" text NOT NULL REFERENCES "project"("id") ON DELETE cascade,
  "kind" text NOT NULL,
  "actor_id" text REFERENCES "promo_user"("id") ON DELETE set null,
  "actor_name" text NOT NULL,
  "agent" boolean DEFAULT false NOT NULL,
  "round" integer DEFAULT 1 NOT NULL,
  "body" text,
  "data" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "note_activity_note_idx" ON "note_activity" ("note_id", "seq");
--> statement-breakpoint
CREATE INDEX "note_activity_project_idx" ON "note_activity" ("project_id", "seq");
