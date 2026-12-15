const GOOGLE_CALENDAR_API = "https://www.googleapis.com/calendar/v3/";
const GOOGLE_CALENDAR_EVENTS_URL = "https://www.googleapis.com/calendar/v3/calendars";
const GOOGLE_CALENDAR_LIST_URL = "https://www.googleapis.com/calendar/v3/users/me/calendarList";
const GOOGLE_CALENDAR_MAX_RESULTS = 250;
const GONE_STATUS = 410;
const GOOGLE_BATCH_API = "https://www.googleapis.com/batch/calendar/v3";
const GOOGLE_BATCH_MAX_SIZE = 50;
const GOOGLE_EVENT_DESCRIPTION_MAX_LENGTH = 8192;
/*
 * Google only reads conferenceData from a client that declares it understands the
 * field, and only then honours its absence as a removal. Every write carries it,
 * conference or not, so the two cases stay one code path.
 */
const GOOGLE_CONFERENCE_DATA_VERSION = "1";
/*
 * Google compresses a response only for a client whose User-Agent says "gzip", and
 * sends every event field unless the request names the ones it reads. Each mask
 * lists exactly what its reader parses; a field read later must be added here.
 */
const GOOGLE_COMPRESSED_RESPONSE_HEADERS = {
  "Accept-Encoding": "gzip",
  "User-Agent": "Keeper.sh (gzip)",
};
const GOOGLE_SOURCE_EVENT_LIST_FIELDS = "nextPageToken,nextSyncToken,items(id,iCalUID,status,summary,description,location,start,end,created,updated,eventType,transparency,workingLocationProperties,conferenceData,hangoutLink)";
const GOOGLE_DESTINATION_EVENT_LIST_FIELDS = "nextPageToken,items(id,iCalUID,summary,description,location,start,end,transparency)";

export {
  GOOGLE_BATCH_API,
  GOOGLE_BATCH_MAX_SIZE,
  GOOGLE_CONFERENCE_DATA_VERSION,
  GOOGLE_CALENDAR_API,
  GOOGLE_CALENDAR_EVENTS_URL,
  GOOGLE_CALENDAR_LIST_URL,
  GOOGLE_CALENDAR_MAX_RESULTS,
  GOOGLE_COMPRESSED_RESPONSE_HEADERS,
  GOOGLE_DESTINATION_EVENT_LIST_FIELDS,
  GOOGLE_EVENT_DESCRIPTION_MAX_LENGTH,
  GOOGLE_SOURCE_EVENT_LIST_FIELDS,
  GONE_STATUS,
};
