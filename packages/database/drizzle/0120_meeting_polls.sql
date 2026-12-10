CREATE TABLE IF NOT EXISTS "meeting_poll_busy_blocks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"participantId" uuid NOT NULL,
	"startsAt" timestamp with time zone NOT NULL,
	"endsAt" timestamp with time zone NOT NULL,
	CONSTRAINT "meeting_poll_busy_blocks_span_check" CHECK ("meeting_poll_busy_blocks"."startsAt" < "meeting_poll_busy_blocks"."endsAt")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "meeting_poll_participants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"pollId" uuid NOT NULL,
	"name" text NOT NULL,
	"nameKey" text NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "meeting_polls" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"title" text NOT NULL,
	"firstDate" text NOT NULL,
	"lastDate" text NOT NULL,
	"dayStartMinute" integer NOT NULL,
	"dayEndMinute" integer NOT NULL,
	"durationMinutes" integer NOT NULL,
	"timeZone" text NOT NULL,
	"expiresAt" timestamp with time zone NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "meeting_polls_day_window_check" CHECK ("meeting_polls"."dayStartMinute" < "meeting_polls"."dayEndMinute"),
	CONSTRAINT "meeting_polls_duration_check" CHECK ("meeting_polls"."durationMinutes" > 0)
);
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'meeting_poll_busy_blocks_participantId_meeting_poll_participants_id_fk' AND conrelid = 'meeting_poll_busy_blocks'::regclass) THEN
    ALTER TABLE "meeting_poll_busy_blocks" ADD CONSTRAINT "meeting_poll_busy_blocks_participantId_meeting_poll_participants_id_fk" FOREIGN KEY ("participantId") REFERENCES "public"."meeting_poll_participants"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'meeting_poll_participants_pollId_meeting_polls_id_fk' AND conrelid = 'meeting_poll_participants'::regclass) THEN
    ALTER TABLE "meeting_poll_participants" ADD CONSTRAINT "meeting_poll_participants_pollId_meeting_polls_id_fk" FOREIGN KEY ("pollId") REFERENCES "public"."meeting_polls"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "meeting_poll_busy_blocks_participant_idx" ON "meeting_poll_busy_blocks" USING btree ("participantId");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "meeting_poll_participants_name_idx" ON "meeting_poll_participants" USING btree ("pollId","nameKey");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "meeting_polls_expires_at_idx" ON "meeting_polls" USING btree ("expiresAt");
