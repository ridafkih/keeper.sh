import { freeTimePickerHtml, syncStatusHtml } from "./generated/view-html";
import { FREE_TIME_PICKER_URI, SYNC_STATUS_URI } from "./app-view-uris";

const APP_VIEW_MIME_TYPE = "text/html;profile=mcp-app";

interface KeeperAppView {
  name: string;
  uri: string;
  title: string;
  description: string;
  html: string;
}

const keeperAppViews: readonly KeeperAppView[] = [
  {
    name: "free_time_picker",
    uri: FREE_TIME_PICKER_URI,
    title: "Free time picker",
    description: "Pick an open slot from find_free_time and add an event there.",
    html: freeTimePickerHtml,
  },
  {
    name: "sync_status",
    uri: SYNC_STATUS_URI,
    title: "Sync status",
    description: "See which calendars sync into which, and start a sync.",
    html: syncStatusHtml,
  },
];

export { APP_VIEW_MIME_TYPE, keeperAppViews };
export type { KeeperAppView };
