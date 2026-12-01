ALTER TABLE "users" ADD COLUMN "language" text;--> statement-breakpoint
ALTER TABLE "prescriptions" ADD COLUMN "notes_for_patient" boolean DEFAULT false NOT NULL;