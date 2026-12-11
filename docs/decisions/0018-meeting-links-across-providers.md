# 0018. Meeting links are read from every provider and written the best way each destination allows

- Status: accepted
- Date: 2026-12-11
- Builds on: #1005 (native Google Meet between Google calendars), #997 (the Sync Meeting Links setting and the link line), issue #453

## Context and problem statement

A copied event lost its way into the meeting. The join link lives in a different place on every provider, and most destinations cannot be handed another provider's conference as structured data. #1005 carried a native Meet between Google calendars; #997 added a per-calendar setting and a text line for Google sources. Outlook, CalDAV and ICS sources read no link at all, and no destination but Google wrote one.

## Decision drivers

1. A link must never leave a calendar whose details are hidden unless the user turned meeting links on for it.
2. One join link per copy: a native conference or a line of text, never both, and never a second line on a later sync.
3. Use a structured field only where the provider documents that it accepts one.
4. Small, table-driven detection. No per-provider parsers for prose.

## What each provider exposes (read)

| Provider | Structured field | Notes |
|---|---|---|
| Google Calendar v3 | `conferenceData.entryPoints[]` with `entryPointType: "video"`; legacy `hangoutLink` | A conference has "zero or one video entry point", and for video "http: or https: schema is required". `hangoutLink` is "Read-only". `conferenceSolution.key.type` is `hangoutsMeet` or `addOn` "for 3P conference providers" [G1]. |
| Microsoft Graph v1.0 | `onlineMeeting.joinUrl`; `onlineMeetingUrl` | `onlineMeeting` is "Read-only" and defaults to null. `onlineMeetingUrl` "will be deprecated in the future"; "use joinUrl". `onlineMeetingProvider` is one of `unknown`, `teamsForBusiness`, `skypeForBusiness`, `skypeForConsumer`, so a Zoom or Webex meeting has no structured field and its link is only in `location` or `body` [M1] [M2]. A list with `$select` must name the properties it wants; delta returns them all [M3]. |
| CalDAV and ICS | `CONFERENCE` (RFC 7986 §5.11) | Value type URI, `VALUE=URI` required, optional `FEATURE` and `LABEL`, and it "can be specified multiple times" [R1]. `URL` (RFC 5545 §3.8.4.6) points at "a more dynamic rendition of the calendar information", not a meeting, and `LOCATION` is free text [R2]. |
| CalDAV and ICS, vendor | `X-GOOGLE-CONFERENCE`, `X-MICROSOFT-SKYPETEAMSMEETINGURL`, `X-MICROSOFT-ONLINEMEETINGEXTERNALLINK` | Emitted by Google and Exchange exports. None is documented by its vendor: [MS-OXCICAL] names none of them. They are read because they are seen in the wild, and never written [S1] [S2]. |

## What each destination accepts (write)

| Destination | Structured write | Decision |
|---|---|---|
| Google | `conferenceData` with `conferenceDataVersion=1`, accepted on `events.import`: "Version 1 enables support for copying of ConferenceData" and "Either conferenceSolution and at least one entryPoint, or createRequest is required" [G1] [G2]. | A Google Meet is written as the native conference (#1005). Nothing official says a plain API client may write an `addOn` conference, and conference data carries a server-generated `signature`, so every other link is a line of the description. Google Calendar itself detects meeting links in the description and location of an event [G4]. |
| Microsoft Graph | None for an existing meeting. Setting `isOnlineMeeting` with a provider makes Graph create a new meeting, and afterwards "you can't change the isOnlineMeeting, onlineMeetingProvider, and onlneMeeting properties again" [M1] [M2]. | A line of the text body. Keeper never sets `isOnlineMeeting`: it would mint a second, different meeting. |
| CalDAV | Any iCalendar property. | A line of `DESCRIPTION`, plus `CONFERENCE;FEATURE=VIDEO;VALUE=URI:<link>`. The line is what every client shows; the property is for clients that read RFC 7986. |
| ICS feed sources | Read-only. | Nothing to write. |

## Decision outcome

### Model

- `event_states.meetingLink` holds one absolute `http(s)` URL per event, or null. It is the plain link, so a reader such as the dashboard join button (#1143) can use it as is.
- `event_states.conference` (from #1005) still holds a validated Google Meet conference. It is a second rendering of the same link, used only by a Google destination.
- A copy carries `meetingLink` as its own field until the destination writes it. The destination decides the rendering.

### Reading

`resolveMeetingLink({ structured, written })` takes the first valid structured value, else the first link to a known provider found in the written text.

- Google: video entry point, `hangoutLink`, then `location` and `description`.
- Outlook: `onlineMeeting.joinUrl`, `onlineMeetingUrl`, then `location.displayName` and `body.content`. `onlineMeeting` and `onlineMeetingUrl` are added to the instance `$select`.
- CalDAV and ICS: `CONFERENCE` (web links only), `X-GOOGLE-CONFERENCE`, `X-MICROSOFT-SKYPETEAMSMEETINGURL`, `X-MICROSOFT-ONLINEMEETINGEXTERNALLINK`, `URL` when it leads to a known provider, then `LOCATION` and `DESCRIPTION`.

A structured value that is not a web link (`tel:`, `sip:`, malformed) is skipped, never thrown on: one odd event must not stop a calendar from ingesting.

### Detection in text

One module, `@keeper.sh/data-schemas/meeting-links`, is used by the sync and by the dashboard join button (#1143), so the two cannot disagree on what a meeting link is.

- `meeting-providers.ts` is a table of rules. Each names a provider, the hosts it serves join links from (exact hosts, or a domain's subdomains where every customer has one), the shape of a join link's path, and where needed a query parameter the link must carry or pages to leave out. Hosts are never matched as substrings.
- `written-links.ts` lifts URLs out of prose and markup (trailing punctuation, unbalanced brackets, `&amp;`) in one linear pass, and follows a Defender Safe Links redirect to the link it wraps.
- Only links to a known provider are detected from text. An unknown host is trusted only when a structured field names it.

A rule matches the join link and nothing else on the provider's site: pricing, download, sign-in, support, enter-your-code and recording pages are not meeting links. Three kinds of link are left out on purpose:

- Host-only links. A Zoom `/s/` start link carries the host's `zak` credential, and a Zoho `meeting-start` link starts the meeting as its host.
- Registration pages (Zoom `/meeting/register/`, Webex `/weblink/register/`, GoTo Webinar `/register/`). They are not a way into the meeting.
- Dial-in pages. Google's `tel.meet` link lists phone numbers; it is the `more` entry point, "further conference joining instructions" [G1].

Providers covered: Google Meet (including `g.co/meet` and `lookup` links), Zoom (vanity and regional subdomains, `zoomgov.com`, `zoom.com`, `zoom-x.de`, personal, webinar and web-client links), Microsoft Teams (long and short links on the commercial, consumer, government and China hosts, and event links), Webex (site subdomains: personal rooms, `j.php` and join-service links), Skype, GoTo Meeting and GoTo Webinar, Whereby, Jitsi (`meet.jit.si`) and 8x8 Meet, Amazon Chime, RingCentral Video, Zoho Meeting, Dialpad Meetings (and UberConference), Discord events, Slack huddles, Lark and Feishu, Tencent Meeting and VooV, FaceTime, WhatsApp and Signal call links, Cal Video, Huddle01 and Element Call.

Not covered, and why:

- Self-hosted Jitsi, BigBlueButton, Pexip and Nextcloud Talk. The room is one arbitrary path segment on an arbitrary host, so no shape separates it from any other page. They are still read when a structured field names them.
- BlueJeans and Around. Both services are shut down and their hosts no longer resolve.
- Retired hosts that now redirect to a notice (`meetings.ringcentral.com`, `meet.lync.com`).

How far each rule is confirmed differs. Google Meet, Zoom `/j/`, Teams, Webex personal rooms, Zoho, Lark and Feishu, Jitsi, 8x8, Chime, `gotomeet.me` and Whereby subdomains come from the provider's own documentation [P1] [P2] [P3] [P5]. The rest (other Zoom, Webex and GoTo shapes, Dialpad, Discord, Slack huddles, Tencent, RingCentral, and bare `whereby.com` rooms) come from secondary lists [P4] or from probing the live hosts, which shows the route exists but not the format of a real identifier.

### Writing

- Google: a copy with a native conference is written with `conferenceData` and no link line. Any other copy with a link gets the line. If Google refuses the conference, the retry drops it and adds the line, so the link is not lost.
- Outlook: the line, as the last paragraph of the text body.
- CalDAV: the line, and the `CONFERENCE` property.
- The line is `Join <Provider>: <link>`, or `Join video meeting: <link>` for an unknown host.

### Privacy

- One setting, Sync Meeting Links (`excludeEventMeetingLink`), per source calendar with a per-destination override. It gates the link line and the native conference alike, replacing #1005's use of the description setting.
- It is independent of the description and location settings. With descriptions hidden and meeting links on, the copy carries the link and nothing else from the description.
- Through a chain of calendars, the link survives only if every hop shares it.
- Existing calendars keep syncing exactly what they synced: the setting is off for every calendar that existed before it, whatever its description setting.
- New calendars have it on by default. The default is stored as unset, and an unset setting never shares a link from a calendar whose descriptions are hidden: the link starts to travel when the owner shows the calendar's details, or turns Sync Meeting Links on explicitly. A new calendar is created with its details hidden, so a busy-block copy carries no link until its owner chooses one of the two.
- An explicit choice, on or off, always wins over the default.
- The setting covers the link Keeper adds. A link typed into a description or location still travels with that field when that field is shared, as it always has.

### Round trips

- No duplicate line: the line is not added when the description or location already leads to the same link, compared by target rather than by spelling, so markup and redirects do not defeat it. Applying a destination's projection twice changes nothing.
- Idempotent updates: `meetingLink` and `conference` are part of the content hash, appended so an event with neither keeps its stored hash. A copy is rewritten once when its link appears, changes or is withheld, and not again.
- No loops: Keeper's own copies are recognised by UID and category and are never read as sources, so a link Keeper wrote is not read back and written again. A chain reads the original event's stored link, not the copy's text.

## Not covered

- Keeper's own iCal feed. It has separate per-feed settings; adding the link there needs its own setting.
- Events created through Keeper's API (`user_events`).
- Links already stored: a source that syncs by delta (Google, Outlook) fills `meetingLink` for an event the next time that event is read, which for an unchanged event is the next full sync.

## Risks

- Google's reference now warns that "Reusing Google Meet conference data across different events can cause access issues and expose meeting details to unintended users" and recommends `createRequest` [G1]. #1005 reuses the source's conference deliberately, because a mirror must open the same meeting. If Google begins to refuse it, the copy falls back to the line.
- The fixtures under `packages/calendar/tests/fixtures/meeting-links` are modelled on the documented payloads and on published exports. They were not recorded from live accounts.
- Which CalDAV clients act on `CONFERENCE` could not be confirmed from primary sources. The description line does not depend on it.

## Sources

- [G1] Google Calendar API, Events resource: https://developers.google.com/workspace/calendar/api/v3/reference/events
- [G2] Google Calendar API, events.import: https://developers.google.com/workspace/calendar/api/v3/reference/events/import
- [G4] Google Workspace Updates, Meet links in other calendar apps: https://workspaceupdates.googleblog.com/2025/09/meet-link-visible-other-calendar-apps-outlook.html
- [M1] Microsoft Graph, event resource: https://learn.microsoft.com/en-us/graph/api/resources/event?view=graph-rest-1.0
- [M2] Microsoft Graph, online meetings in Outlook calendar events: https://learn.microsoft.com/en-us/graph/outlook-calendar-online-meetings
- [M3] Microsoft Graph, list events and event delta: https://learn.microsoft.com/en-us/graph/api/user-list-events?view=graph-rest-1.0 and https://learn.microsoft.com/en-us/graph/api/event-delta?view=graph-rest-1.0
- [R1] RFC 7986 §5.11, CONFERENCE: https://www.rfc-editor.org/rfc/rfc7986.txt
- [R2] RFC 5545 §3.8.4.6 URL and §3.8.1.7 LOCATION: https://www.rfc-editor.org/rfc/rfc5545.txt
- [S1] Secondary, Exchange online-meeting properties: https://icscalendar.com/no-one-wants-to-adhere-to-a-standard/
- [S2] Secondary, `X-GOOGLE-CONFERENCE` example: https://www.github.com/InteractionDesignFoundation/add-event-to-calendar-docs/discussions/38
- [P1] Google Meet REST API, meeting code format: https://developers.google.com/workspace/meet/api/reference/rest/v2/spaces
- [P2] Zoom developer forum, staff reply on join URLs: https://devforum.zoom.us/t/how-many-kind-of-meeting-invite-url/23655
- [P3] Microsoft 365 Message Center MC772556, short Teams meeting URLs (mirror): https://mc.merill.net/message/MC772556
- [P4] Secondary, Recall.ai meeting URL patterns: https://docs.recall.ai/docs/meeting-urls and Cal.com app-store patterns: https://github.com/calcom/cal.com/tree/main/packages/app-store
- [P5] Provider documentation: Teams deep links https://learn.microsoft.com/en-us/microsoftteams/platform/concepts/build-and-test/deep-link-workflow; Zoom meetings API https://developers.zoom.us/docs/api/meetings/; Webex personal rooms https://help.webex.com/en-us/article/k3jv9i; Zoho Meeting API https://www.zoho.com/meeting/api-integration/meeting-api/create-a-meeting.html; Lark https://open.larksuite.com/document/uAjLw4CM/ukTMukTMukTM/reference/vc-v1/meeting/meeting-overview.md; Jitsi https://jitsi.github.io/handbook/docs/dev-guide/dev-guide-iframe/; 8x8 https://developer.8x8.com/jaas/docs/iframe-api-integration/; Amazon Chime https://docs.aws.amazon.com/chime/latest/ug/find-meeting-id.html; GoTo personal rooms https://goto.com/meeting/features/personalized-online-meeting-rooms; Whereby https://docs.whereby.com/customizing-rooms/using-url-parameters; Slack huddles https://slack.com/help/articles/4402059015315-Use-huddles-in-Slack
