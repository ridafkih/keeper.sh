ALTER TABLE "calendars" ALTER COLUMN "excludeEventMeetingLink" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "calendars" ALTER COLUMN "excludeEventMeetingLink" DROP NOT NULL;--> statement-breakpoint
UPDATE "calendars" SET "excludeEventMeetingLink" = true;
