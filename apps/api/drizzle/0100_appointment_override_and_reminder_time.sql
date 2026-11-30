ALTER TABLE "patients" ADD COLUMN "shared_phone" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "appointments" ADD COLUMN "override_reason" text;--> statement-breakpoint
ALTER TABLE "notifications_log" ADD COLUMN "scheduled_for" timestamp with time zone;