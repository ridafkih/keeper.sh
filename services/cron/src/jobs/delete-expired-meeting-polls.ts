import type { CronOptions } from "cronbake";
import { deleteExpiredMeetingPolls } from "@keeper.sh/database";
import { withCronWideEvent } from "@/utils/with-wide-event";
import { widelog } from "@/utils/logging";

export default withCronWideEvent({
  async callback() {
    const { database } = await import("@/context");
    const deletedCount = await deleteExpiredMeetingPolls(database, new Date());
    widelog.set("meeting_poll.deleted_count", deletedCount);
  },
  cron: "@hourly",
  name: "delete-expired-meeting-polls",
  overrunProtection: true,
}) satisfies CronOptions;
