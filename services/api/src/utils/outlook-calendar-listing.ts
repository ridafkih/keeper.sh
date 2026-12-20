import { isOwnedCalendar, type OutlookCalendarListEntry } from "@keeper.sh/calendar/outlook";
import type { CalendarOwner } from "./oauth-sources";

interface OutlookCalendarListing {
  id: string;
  summary: string;
  primary: boolean;
  isOwned: boolean;
  ownerName?: string;
}

const isOwnedByAccount = (calendar: OutlookCalendarListEntry, owner: CalendarOwner): boolean => {
  if (!owner.email) {
    return true;
  }
  return isOwnedCalendar(calendar, {
    ownerEmail: owner.email,
    providerAccountId: owner.providerAccountId,
  });
};

const toListing = (calendar: OutlookCalendarListEntry, isOwned: boolean): OutlookCalendarListing => {
  const listing: OutlookCalendarListing = {
    id: calendar.id,
    isOwned,
    primary: Boolean(calendar.isDefaultCalendar),
    summary: calendar.name,
  };
  const ownerName = calendar.owner?.name ?? calendar.owner?.address;
  if (!isOwned && ownerName) {
    listing.ownerName = ownerName;
  }
  return listing;
};

const toOutlookCalendarListing = (
  calendars: OutlookCalendarListEntry[],
  owner: CalendarOwner,
): OutlookCalendarListing[] => {
  const listings = calendars.map((calendar) => toListing(calendar, isOwnedByAccount(calendar, owner)));
  return [
    ...listings.filter((listing) => listing.isOwned),
    ...listings.filter((listing) => !listing.isOwned),
  ];
};

export { toOutlookCalendarListing };
