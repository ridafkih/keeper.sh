/*
 * The parser reads and writes only the properties it models and the X- ones it
 * is told about, so an RFC 7986 §5.11 CONFERENCE crosses it under a stand-in.
 */
const CONFERENCE_STAND_IN = "X-KEEPER-CONFERENCE";
const WEB_CONFERENCE_PROPERTY = /^CONFERENCE(?=(?:;[^:\r\n]*)?:https?:)/gim;
const STAND_IN_PROPERTY = /^X-KEEPER-CONFERENCE(?=[;:])/gm;

/** Only a web link is exposed: a dial-in or SIP conference is no join link. */
const exposeWebConferences = (icsString: string): string =>
  icsString.replaceAll(WEB_CONFERENCE_PROPERTY, CONFERENCE_STAND_IN);

const restoreConferenceProperties = (icsString: string): string =>
  icsString.replaceAll(STAND_IN_PROPERTY, "CONFERENCE");

export { CONFERENCE_STAND_IN, exposeWebConferences, restoreConferenceProperties };
