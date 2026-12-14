ALTER TABLE "household" ADD COLUMN "turn_lease_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "household" ADD COLUMN "last_turn_failed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "household" ADD COLUMN "created_ip" text;