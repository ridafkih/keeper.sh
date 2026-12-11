const EXCHANGE_GLOBAL_OBJECT_ID_PREFIX = "040000008200E00074C5B7101A82E008";
const SERIES_INSTANCE_DATE = "00000000";
const INSTANCE_DATE_END_INDEX = EXCHANGE_GLOBAL_OBJECT_ID_PREFIX.length + SERIES_INSTANCE_DATE.length;
const DATA_START_INDEX = 80;
const FOREIGN_UID_MARKER = "7643616C2D55696401000000";
const HEXADECIMAL_PATTERN = /^(?:[0-9A-F]{2})+$/u;

const readNullTerminatedText = (bytes: Buffer): string => {
  const terminatorIndex = bytes.indexOf(0);
  if (terminatorIndex === -1) {
    return bytes.toString("utf8");
  }
  return bytes.subarray(0, terminatorIndex).toString("utf8");
};

const decodeForeignUid = (globalObjectIdData: string): string | null => {
  if (!globalObjectIdData.startsWith(FOREIGN_UID_MARKER)) {
    return null;
  }
  const foreignUid = readNullTerminatedText(
    Buffer.from(globalObjectIdData.slice(FOREIGN_UID_MARKER.length), "hex"),
  );
  if (foreignUid.length === 0) {
    return null;
  }
  return foreignUid;
};

const resolveSeriesUid = (eventUid: string): string => {
  const globalObjectId = eventUid.toUpperCase();
  if (
    !globalObjectId.startsWith(EXCHANGE_GLOBAL_OBJECT_ID_PREFIX)
    || globalObjectId.length < DATA_START_INDEX
    || !HEXADECIMAL_PATTERN.test(globalObjectId)
  ) {
    return eventUid;
  }
  const foreignUid = decodeForeignUid(globalObjectId.slice(DATA_START_INDEX));
  if (foreignUid) {
    return foreignUid;
  }
  return [
    EXCHANGE_GLOBAL_OBJECT_ID_PREFIX,
    SERIES_INSTANCE_DATE,
    globalObjectId.slice(INSTANCE_DATE_END_INDEX),
  ].join("");
};

export { resolveSeriesUid };
