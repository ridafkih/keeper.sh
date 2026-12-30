const SERIES_DATABASE_DDL = `
create table oauth_credentials (
  "id" uuid primary key, "accessToken" text not null, "refreshToken" text not null, "expiresAt" timestamptz not null
);
create table caldav_credentials (
  "id" uuid primary key, "authMethod" text not null, "serverUrl" text not null,
  "username" text not null, "encryptedPassword" text not null
);
create table calendar_accounts (
  "id" uuid primary key, "provider" text not null, "email" text,
  "needsReauthentication" boolean not null default false,
  "oauthCredentialId" uuid, "caldavCredentialId" uuid, "userId" text not null
);
create table calendars (
  "id" uuid primary key, "accountId" uuid not null, "userId" text not null, "name" text not null,
  "url" text, "calendarUrl" text, "externalCalendarId" text,
  "calendarType" text not null default 'caldav', "capabilities" text[] not null default '{"pull","push"}'
);
create table event_states (
  "id" uuid primary key default gen_random_uuid(), "calendarId" uuid not null, "availability" text,
  "conference" text, "createdAt" timestamptz not null default now(), "description" text,
  "endTime" timestamptz not null, "exceptionDates" text, "isAllDay" boolean, "location" text,
  "meetingLink" text, "recurrenceId" timestamptz, "recurrenceRule" text, "sourceEventId" text,
  "sourceEventType" text, "sourceEventUid" text, "startTime" timestamptz not null,
  "startTimeZone" text, "title" text
);
create unique index on event_states ("calendarId", "sourceEventId") where "sourceEventId" is not null;
create unique index on event_states ("calendarId", "sourceEventUid", "recurrenceId")
  where "sourceEventId" is null and "recurrenceId" is not null;
create unique index on event_states ("calendarId", "sourceEventUid", "startTime", "endTime")
  where "sourceEventId" is null and "recurrenceId" is null;
create table user_events (
  "id" uuid primary key default gen_random_uuid(), "calendarId" uuid not null, "userId" text not null,
  "sourceEventUid" text, "title" text, "description" text, "location" text, "availability" text,
  "isAllDay" boolean, "startTime" timestamptz not null, "endTime" timestamptz not null, "startTimeZone" text
);
`;

export { SERIES_DATABASE_DDL };
