ALTER TABLE "promo_user" ADD COLUMN "site_role" text DEFAULT 'member' NOT NULL;
--> statement-breakpoint
ALTER TABLE "promo_user" ADD COLUMN "last_sign_in_at" timestamp with time zone;
--> statement-breakpoint
UPDATE "promo_user" SET "last_sign_in_at" = "updated_at";
--> statement-breakpoint
UPDATE "promo_user" SET "site_role" = 'creator' WHERE "id" IN (SELECT DISTINCT "owner_id" FROM "project");