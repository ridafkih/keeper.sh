import { calendarAccountsTable, calendarsTable, sourceIngestScheduleTable } from "@keeper.sh/database/schema";
import { asc, eq, count } from "drizzle-orm";
import { withAuth, withWideEvent } from "@/utils/middleware";
import { database } from "@/context";
import { hasConnectionProblem } from "@/utils/account-connection-problem";
import { withAccountDisplay } from "@/utils/provider-display";

const GET = withWideEvent(
  withAuth(async ({ userId }) => {
    const accounts = await database
      .select({
        id: calendarAccountsTable.id,
        provider: calendarAccountsTable.provider,
        displayName: calendarAccountsTable.displayName,
        email: calendarAccountsTable.email,
        accountIdentifier: calendarAccountsTable.accountId,
        authType: calendarAccountsTable.authType,
        needsReauthentication: calendarAccountsTable.needsReauthentication,
        hasConnectionProblem,
        calendarCount: count(calendarsTable.id),
        calendarsRefreshedAt: calendarAccountsTable.calendarsRefreshedAt,
        createdAt: calendarAccountsTable.createdAt,
      })
      .from(calendarAccountsTable)
      .leftJoin(calendarsTable, eq(calendarsTable.accountId, calendarAccountsTable.id))
      .leftJoin(sourceIngestScheduleTable, eq(sourceIngestScheduleTable.calendarId, calendarsTable.id))
      .where(eq(calendarAccountsTable.userId, userId))
      .groupBy(calendarAccountsTable.id)
      .orderBy(asc(calendarAccountsTable.createdAt));

    return Response.json(accounts.map((account) => withAccountDisplay(account)));
  }),
);

export { GET };
