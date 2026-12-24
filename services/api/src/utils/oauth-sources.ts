import {
  calendarAccountsTable,
  calendarsTable,
  oauthCredentialsTable,
  sourceDestinationMappingsTable,
} from "@keeper.sh/database/schema";
import { and, count, eq, inArray, isNull, sql } from "drizzle-orm";
import { listUserCalendars as listGoogleCalendars } from "@keeper.sh/calendar/google";
import { listUserCalendars as listOutlookCalendars } from "@keeper.sh/calendar/outlook";
import type { database as contextDatabase } from "@/context";
import { spawnBackgroundJob } from "./background-task";
import {
  createSourceCalendarInsertDependencies,
  insertSourceCalendars,
} from "./source-calendar-insert";

import { resolveCalendarCapabilities } from "@keeper.sh/calendar";
import { enqueuePushSync } from "./enqueue-push-sync";
import {
  fromGoogleCalendarListEntries,
  fromOutlookCalendarListEntries,
  toOAuthCalendarInsert,
} from "./external-calendars";
import type { ExternalCalendar } from "./external-calendars";
import { registerAccountPushChannels } from "./push-notifications/register-account-channels";

const FIRST_RESULT_LIMIT = 1;
const OAUTH_CALENDAR_TYPE = "oauth";
const USER_ACCOUNT_LOCK_NAMESPACE = 9002;
type OAuthSourceDatabase = Pick<typeof contextDatabase, "insert" | "select" | "selectDistinct" | "update">;

class OAuthSourceLimitError extends Error {
  constructor() {
    super("Account limit reached. Upgrade to Pro for unlimited accounts.");
  }
}

class DestinationNotFoundError extends Error {
  constructor() {
    super("Destination not found or not owned by user");
  }
}

class DestinationProviderMismatchError extends Error {
  constructor(provider: string) {
    super(`Destination is not a ${provider} account`);
  }
}

class DuplicateSourceError extends Error {
  constructor() {
    super("This calendar is already added as a source");
  }
}

interface OAuthCalendarSource {
  id: string;
  name: string;
  provider: string;
  email: string | null;
}

interface CalendarOwner {
  email: string | null;
  providerAccountId: string | null;
}

interface OAuthAccountWithCredentials {
  accountId: string;
  email: string | null;
  providerAccountId: string | null;
  accessToken: string;
  refreshToken: string;
  expiresAt: Date;
}

interface OAuthSourceWithCredentials {
  credentialId: string;
  email: string | null;
  providerAccountId: string | null;
  accessToken: string;
  refreshToken: string;
  expiresAt: Date;
}

const getUserOAuthSources = async (
  userId: string,
  provider: string,
): Promise<OAuthCalendarSource[]> => {
  const { database } = await import("@/context");
  const sources = await database
    .select({
      createdAt: calendarsTable.createdAt,
      email: oauthCredentialsTable.email,
      externalCalendarId: calendarsTable.externalCalendarId,
      id: calendarsTable.id,
      name: calendarsTable.name,
      provider: calendarAccountsTable.provider,
      userId: calendarsTable.userId,
    })
    .from(calendarsTable)
    .innerJoin(calendarAccountsTable, eq(calendarsTable.accountId, calendarAccountsTable.id))
    .leftJoin(
      oauthCredentialsTable,
      eq(calendarAccountsTable.oauthCredentialId, oauthCredentialsTable.id),
    )
    .where(
      and(
        eq(calendarsTable.userId, userId),
        eq(calendarsTable.calendarType, OAUTH_CALENDAR_TYPE),
        eq(calendarAccountsTable.provider, provider),
        inArray(calendarsTable.id,
          database.selectDistinct({ id: sourceDestinationMappingsTable.sourceCalendarId })
            .from(sourceDestinationMappingsTable)
        ),
      ),
    );

  return sources.map((source) => ({
    email: source.email,
    id: source.id,
    name: source.name,
    provider: source.provider,
  }));
};

const getOAuthDestinationCredentials = async (
  userId: string,
  accountId: string,
  provider: string,
): Promise<OAuthAccountWithCredentials> => {
  const { database } = await import("@/context");
  const [result] = await database
    .select({
      accessToken: oauthCredentialsTable.accessToken,
      accountId: calendarAccountsTable.id,
      email: calendarAccountsTable.email,
      expiresAt: oauthCredentialsTable.expiresAt,
      provider: calendarAccountsTable.provider,
      providerAccountId: calendarAccountsTable.accountId,
      refreshToken: oauthCredentialsTable.refreshToken,
    })
    .from(calendarAccountsTable)
    .innerJoin(
      oauthCredentialsTable,
      eq(calendarAccountsTable.oauthCredentialId, oauthCredentialsTable.id),
    )
    .where(
      and(
        eq(calendarAccountsTable.id, accountId),
        eq(calendarAccountsTable.userId, userId),
      ),
    )
    .limit(FIRST_RESULT_LIMIT);

  if (!result) {
    throw new DestinationNotFoundError();
  }

  if (result.provider !== provider) {
    throw new DestinationProviderMismatchError(provider);
  }

  return {
    accessToken: result.accessToken,
    accountId: result.accountId,
    email: result.email,
    expiresAt: result.expiresAt,
    providerAccountId: result.providerAccountId,
    refreshToken: result.refreshToken,
  };
};

class SourceCredentialNotFoundError extends Error {
  constructor() {
    super("Source credential not found or not owned by user");
  }
}

class SourceCredentialProviderMismatchError extends Error {
  constructor(provider: string) {
    super(`Source credential is not a ${provider} account`);
  }
}

const getOAuthSourceCredentials = async (
  userId: string,
  credentialId: string,
  provider: string,
): Promise<OAuthSourceWithCredentials> => {
  const { database } = await import("@/context");
  const [result] = await database
    .select({
      accessToken: oauthCredentialsTable.accessToken,
      credentialId: oauthCredentialsTable.id,
      email: oauthCredentialsTable.email,
      expiresAt: oauthCredentialsTable.expiresAt,
      provider: oauthCredentialsTable.provider,
      providerAccountId: calendarAccountsTable.accountId,
      refreshToken: oauthCredentialsTable.refreshToken,
    })
    .from(oauthCredentialsTable)
    .leftJoin(
      calendarAccountsTable,
      eq(calendarAccountsTable.oauthCredentialId, oauthCredentialsTable.id),
    )
    .where(
      and(
        eq(oauthCredentialsTable.id, credentialId),
        eq(oauthCredentialsTable.userId, userId),
      ),
    )
    .limit(FIRST_RESULT_LIMIT);

  if (!result) {
    throw new SourceCredentialNotFoundError();
  }

  if (result.provider !== provider) {
    throw new SourceCredentialProviderMismatchError(provider);
  }

  return {
    accessToken: result.accessToken,
    credentialId: result.credentialId,
    email: result.email,
    expiresAt: result.expiresAt,
    providerAccountId: result.providerAccountId,
    refreshToken: result.refreshToken,
  };
};

interface CreateOAuthSourceOptions {
  userId: string;
  externalCalendarId: string;
  name: string;
  provider: string;
  oauthCredentialId: string;
  excludeFocusTime?: boolean;
  excludeOutOfOffice?: boolean;
}

interface CreateOAuthSourceDependencies {
  canAddAccount: (userId: string, currentCount: number) => Promise<boolean>;
  countUserAccounts: (userId: string) => Promise<number>;
  createSource: (payload: {
    accountId: string;
    externalCalendarId: string;
    name: string;
    originalName: string;
    provider: string;
    userId: string;
    excludeFocusTime: boolean;
    excludeOutOfOffice: boolean;
    writable: boolean;
  }) => Promise<{ id: string; name: string } | null>;
  createCalendarAccount: (payload: {
    displayName: string | null;
    email: string | null;
    oauthCredentialId: string;
    provider: string;
    userId: string;
  }) => Promise<string | null>;
  findCredentialEmail: (
    userId: string,
    oauthCredentialId: string,
  ) => Promise<{ email: string | null; exists: boolean }>;
  findExistingAccountId: (options: {
    userId: string;
    provider: string;
    oauthCredentialId: string;
  }) => Promise<string | null>;
  hasExistingCalendar: (options: {
    externalCalendarId: string;
    oauthCredentialId: string;
    userId: string;
  }) => Promise<boolean>;
  resolveCalendarWritable: (options: {
    externalCalendarId: string;
    oauthCredentialId: string;
    provider: string;
    userId: string;
  }) => Promise<boolean>;
  triggerSync: (userId: string, provider: string, accountId: string) => void;
}

const countUserAccountsWithDatabase = async (
  databaseClient: OAuthSourceDatabase,
  userId: string,
): Promise<number> => {
  const [result] = await databaseClient
    .select({ value: count() })
    .from(calendarAccountsTable)
    .where(eq(calendarAccountsTable.userId, userId));

  return result?.value ?? 0;
};

const countUserAccounts = async (userId: string): Promise<number> => {
  const { database } = await import("@/context");
  return countUserAccountsWithDatabase(database, userId);
};

interface FindOAuthAccountOptions {
  userId: string;
  provider: string;
  oauthCredentialId: string;
  providerAccountId?: string | null;
}

const findOAuthAccountIdByProviderIdentity = async (
  databaseClient: OAuthSourceDatabase,
  options: FindOAuthAccountOptions,
): Promise<string | null> => {
  const { userId, provider, providerAccountId } = options;
  if (!providerAccountId) {
    return null;
  }

  const [existingAccount] = await databaseClient
    .select({ id: calendarAccountsTable.id })
    .from(calendarAccountsTable)
    .where(
      and(
        eq(calendarAccountsTable.userId, userId),
        eq(calendarAccountsTable.provider, provider),
        eq(calendarAccountsTable.accountId, providerAccountId),
      ),
    )
    .limit(FIRST_RESULT_LIMIT);

  return existingAccount?.id ?? null;
};

const findOAuthAccountIdWithDatabase = async (
  databaseClient: OAuthSourceDatabase,
  options: FindOAuthAccountOptions,
): Promise<string | null> => {
  const { userId, provider, oauthCredentialId } = options;

  const identityMatch = await findOAuthAccountIdByProviderIdentity(databaseClient, options);
  if (identityMatch) {
    return identityMatch;
  }

  const [existingAccount] = await databaseClient
    .select({ id: calendarAccountsTable.id })
    .from(calendarAccountsTable)
    .where(
      and(
        eq(calendarAccountsTable.userId, userId),
        eq(calendarAccountsTable.provider, provider),
        eq(calendarAccountsTable.oauthCredentialId, oauthCredentialId),
      ),
    )
    .limit(FIRST_RESULT_LIMIT);

  return existingAccount?.id ?? null;
};

const findOAuthAccountId = async (
  options: FindOAuthAccountOptions,
): Promise<string | null> => {
  const { database } = await import("@/context");
  return findOAuthAccountIdWithDatabase(database, options);
};

const adoptProviderAccountIdWithDatabase = async (
  databaseClient: OAuthSourceDatabase,
  options: { accountRowId: string; providerAccountId: string | null },
): Promise<void> => {
  if (!options.providerAccountId) {
    return;
  }

  await databaseClient
    .update(calendarAccountsTable)
    .set({ accountId: options.providerAccountId })
    .where(
      and(
        eq(calendarAccountsTable.id, options.accountRowId),
        isNull(calendarAccountsTable.accountId),
      ),
    );
};

const hasExistingOAuthCalendarWithDatabase = async (
  databaseClient: OAuthSourceDatabase,
  options: {
    externalCalendarId: string;
    oauthCredentialId: string;
    userId: string;
  },
): Promise<boolean> => {
  const { externalCalendarId, oauthCredentialId, userId } = options;

  const [existingCalendar] = await databaseClient
    .select({ id: calendarsTable.id })
    .from(calendarsTable)
    .innerJoin(calendarAccountsTable, eq(calendarsTable.accountId, calendarAccountsTable.id))
    .where(
      and(
        eq(calendarsTable.userId, userId),
        eq(calendarsTable.externalCalendarId, externalCalendarId),
        eq(calendarAccountsTable.oauthCredentialId, oauthCredentialId),
      ),
    )
    .limit(FIRST_RESULT_LIMIT);

  return Boolean(existingCalendar);
};

const hasExistingOAuthCalendar = async (
  options: {
    externalCalendarId: string;
    oauthCredentialId: string;
    userId: string;
  },
): Promise<boolean> => {
  const { database } = await import("@/context");
  return hasExistingOAuthCalendarWithDatabase(database, options);
};

const createOAuthSourceRecordWithDatabase = async (
  databaseClient: OAuthSourceDatabase,
  payload: Parameters<CreateOAuthSourceDependencies["createSource"]>[0],
): Promise<{ id: string; name: string } | null> => {
  const [source] = await insertSourceCalendars(
    createSourceCalendarInsertDependencies(databaseClient),
    payload.userId,
    [{
      accountId: payload.accountId,
      calendarType: OAUTH_CALENDAR_TYPE,
      capabilities: resolveCalendarCapabilities(payload.writable),
      excludeFocusTime: payload.excludeFocusTime,
      excludeOutOfOffice: payload.excludeOutOfOffice,
      externalCalendarId: payload.externalCalendarId,
      name: payload.name,
      originalName: payload.originalName,
      userId: payload.userId,
    }],
  );

  if (!source) {
    return null;
  }

  return {
    id: source.id,
    name: source.name,
  };
};

const findCredentialEmailWithDatabase = async (
  databaseClient: OAuthSourceDatabase,
  userId: string,
  oauthCredentialId: string,
): Promise<{ email: string | null; exists: boolean }> => {
  const [credential] = await databaseClient
    .select({ email: oauthCredentialsTable.email })
    .from(oauthCredentialsTable)
    .where(
      and(
        eq(oauthCredentialsTable.id, oauthCredentialId),
        eq(oauthCredentialsTable.userId, userId),
      ),
    )
    .limit(FIRST_RESULT_LIMIT);

  return {
    email: credential?.email ?? null,
    exists: Boolean(credential),
  };
};

const resolveOAuthCalendarWritable: CreateOAuthSourceDependencies["resolveCalendarWritable"] = async (
  { externalCalendarId, oauthCredentialId, provider, userId },
) => {
  const { discoverOAuthCredentialCalendars } = await import("./account-calendar-discovery");
  const calendars = await discoverOAuthCredentialCalendars(userId, oauthCredentialId, provider);
  return calendars.some((calendar) =>
    calendar.externalCalendarId === externalCalendarId && calendar.writable);
};

const createDefaultCreateOAuthSourceDependencies = (): CreateOAuthSourceDependencies => ({
  canAddAccount: async (userId, currentCount) => {
    const { premiumService } = await import("@/context");
    return premiumService.canAddAccount(userId, currentCount);
  },
  countUserAccounts,
  createCalendarAccount: async ({ displayName, email, oauthCredentialId, provider, userId }) => {
    const { database } = await import("@/context");
    const [insertedAccount] = await database
      .insert(calendarAccountsTable)
      .values({
        authType: "oauth",
        displayName: email ?? displayName,
        email: email ?? displayName,
        oauthCredentialId,
        provider,
        userId,
      })
      .returning({ id: calendarAccountsTable.id });

    return insertedAccount?.id ?? null;
  },
  createSource: async (payload) => {
    const { database } = await import("@/context");
    return createOAuthSourceRecordWithDatabase(database, payload);
  },
  findCredentialEmail: async (userId, oauthCredentialId) => {
    const { database } = await import("@/context");
    return findCredentialEmailWithDatabase(database, userId, oauthCredentialId);
  },
  findExistingAccountId: findOAuthAccountId,
  hasExistingCalendar: hasExistingOAuthCalendar,
  resolveCalendarWritable: resolveOAuthCalendarWritable,
  triggerSync: (userId, provider, accountId) => {
    spawnBackgroundJob("oauth-source-push-enqueue", { "provider.name": provider, "user.id": userId }, async () => {
      const { premiumService } = await import("@/context");
      const plan = await premiumService.getUserPlan(userId);
      if (!plan) {
        throw new Error("Unable to resolve user plan for sync enqueue");
      }
      await enqueuePushSync(userId, plan);
    });
    spawnBackgroundJob("oauth-source-push-register", {
      "provider.account_id": accountId,
      "provider.name": provider,
      "user.id": userId,
    }, () =>
      registerAccountPushChannels(accountId));
  },
});

const createOAuthSourceWithDependencies = async (
  options: CreateOAuthSourceOptions,
  dependencies: CreateOAuthSourceDependencies,
): Promise<OAuthCalendarSource> => {
  const {
    userId,
    externalCalendarId,
    name,
    provider,
    oauthCredentialId,
    excludeFocusTime = false,
    excludeOutOfOffice = false,
  } = options;

  const credential = await dependencies.findCredentialEmail(userId, oauthCredentialId);

  if (!credential.exists) {
    throw new Error("Source credential not found");
  }

  const existingAccountId = await dependencies.findExistingAccountId({
    oauthCredentialId,
    provider,
    userId,
  });

  const existingCalendar = await dependencies.hasExistingCalendar({
    externalCalendarId,
    oauthCredentialId,
    userId,
  });

  if (existingCalendar) {
    throw new DuplicateSourceError();
  }

  let accountId = existingAccountId;

  if (!accountId) {
    const existingAccountCount = await dependencies.countUserAccounts(userId);
    const allowed = await dependencies.canAddAccount(userId, existingAccountCount);
    if (!allowed) {
      throw new OAuthSourceLimitError();
    }

    const createdAccountId = await dependencies.createCalendarAccount({
      displayName: credential.email,
      email: credential.email,
      oauthCredentialId,
      provider,
      userId,
    });

    if (!createdAccountId) {
      throw new Error("Failed to create calendar account");
    }

    accountId = createdAccountId;
  }

  const writable = await dependencies.resolveCalendarWritable({
    externalCalendarId,
    oauthCredentialId,
    provider,
    userId,
  });

  const source = await dependencies.createSource({
    accountId,
    excludeFocusTime,
    excludeOutOfOffice,
    externalCalendarId,
    name,
    originalName: name,
    provider,
    userId,
    writable,
  });

  if (!source) {
    throw new Error("Failed to create OAuth calendar source");
  }

  dependencies.triggerSync(userId, provider, accountId);

  return {
    email: credential.email,
    id: source.id,
    name: source.name,
    provider,
  };
};

const createOAuthSource = async (
  options: CreateOAuthSourceOptions,
): Promise<OAuthCalendarSource> => {
  const { database } = await import("@/context");

  return database.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(${USER_ACCOUNT_LOCK_NAMESPACE}, hashtext(${options.userId}))`,
    );

    const dependencies = createDefaultCreateOAuthSourceDependencies();

    return createOAuthSourceWithDependencies(options, {
      ...dependencies,
      createSource: (payload) => createOAuthSourceRecordWithDatabase(tx, payload),
      countUserAccounts: (userId) => countUserAccountsWithDatabase(tx, userId),
      /*
       * An accountId is unique per (userId, provider). This path has no provider-fetched
       * account identifier to store there (unlike the import flow's adoptProviderAccountId),
       * so a row created here would otherwise sit with accountId null/empty until a later
       * reconnect backfills it - colliding with any other such row for the same user and
       * provider under the unique index. Seeding the row's own id closes that gap: it is
       * guaranteed unique and gets superseded the moment a real providerAccountId is adopted.
       */
      createCalendarAccount: async ({ displayName, email, oauthCredentialId, provider, userId }) => {
        const accountId = crypto.randomUUID();
        const [insertedAccount] = await tx
          .insert(calendarAccountsTable)
          .values({
            accountId,
            authType: "oauth",
            displayName: email ?? displayName,
            email: email ?? displayName,
            id: accountId,
            oauthCredentialId,
            provider,
            userId,
          })
          .returning({ id: calendarAccountsTable.id });
        return insertedAccount?.id ?? null;
      },
      findCredentialEmail: (userId, oauthCredentialId) =>
        findCredentialEmailWithDatabase(tx, userId, oauthCredentialId),
      findExistingAccountId: (accountOptions) => findOAuthAccountIdWithDatabase(tx, accountOptions),
      hasExistingCalendar: (calendarOptions) => hasExistingOAuthCalendarWithDatabase(tx, calendarOptions),
    });
  });
};

interface ImportOAuthAccountDependencies {
  canAddAccount: (userId: string, currentCount: number) => Promise<boolean>;
  countUserAccounts: (userId: string) => Promise<number>;
  createAccountId: (
    options: Pick<
      ImportOAuthAccountOptions,
      "userId" | "provider" | "oauthCredentialId" | "email" | "providerAccountId"
    >,
  ) => Promise<string>;
  adoptProviderAccountId: (
    options: { accountRowId: string; providerAccountId: string | null },
  ) => Promise<void>;
  findExistingAccountId: (options: FindOAuthAccountOptions) => Promise<string | null>;
  getUnimportedExternalCalendars: (
    userId: string,
    accountId: string,
    externalCalendars: ExternalCalendar[],
  ) => Promise<ExternalCalendar[]>;
  insertCalendars: (
    userId: string,
    accountId: string,
    calendars: ExternalCalendar[],
  ) => Promise<void>;
  listCalendars: (
    provider: string,
    accessToken: string,
    owner: CalendarOwner,
  ) => Promise<ExternalCalendar[]>;
  triggerSync: (userId: string, provider: string, accountId: string) => void;
}

const createDefaultImportOAuthAccountDependencies = (): ImportOAuthAccountDependencies => ({
  adoptProviderAccountId: async (options) => {
    const { database } = await import("@/context");
    await adoptProviderAccountIdWithDatabase(database, options);
  },
  canAddAccount: async (userId, currentCount) => {
    const { premiumService } = await import("@/context");
    return premiumService.canAddAccount(userId, currentCount);
  },
  countUserAccounts,
  createAccountId: async ({ userId, provider, oauthCredentialId, email, providerAccountId }) => {
    const { database } = await import("@/context");
    const [insertedAccount] = await database
      .insert(calendarAccountsTable)
      .values({
        accountId: providerAccountId,
        authType: "oauth",
        displayName: email,
        email,
        oauthCredentialId,
        provider,
        userId,
      })
      .returning({ id: calendarAccountsTable.id });

    if (!insertedAccount?.id) {
      throw new Error("Failed to find or create calendar account");
    }

    return insertedAccount.id;
  },
  findExistingAccountId: findOAuthAccountId,
  getUnimportedExternalCalendars: async (userId, accountId, externalCalendars) => {
    const { database } = await import("@/context");
    const existingCalendars = await database
      .select({ externalCalendarId: calendarsTable.externalCalendarId })
      .from(calendarsTable)
      .where(
        and(
          eq(calendarsTable.accountId, accountId),
          eq(calendarsTable.userId, userId),
        ),
      );

    const existingExternalIds = new Set(
      existingCalendars.map((calendar) => calendar.externalCalendarId),
    );

    return externalCalendars.filter(
      (externalCalendar) => !existingExternalIds.has(externalCalendar.externalId),
    );
  },
  insertCalendars: async (userId, accountId, calendars) => {
    if (calendars.length === 0) {
      return;
    }

    const { database } = await import("@/context");
    await insertSourceCalendars(
      createSourceCalendarInsertDependencies(database),
      userId,
      calendars.map((calendar) => toOAuthCalendarInsert(userId, accountId, calendar)),
    );
  },
  listCalendars: async (provider, accessToken, owner) => {
    try {
      if (provider === "google") {
        const { googleInteractiveRateLimiter } = await import("@/context");
        const calendars = await listGoogleCalendars(accessToken, {
          rateLimiter: googleInteractiveRateLimiter,
        });
        return fromGoogleCalendarListEntries(calendars);
      }
      if (provider === "outlook") {
        return fromOutlookCalendarListEntries(await listOutlookCalendars(accessToken, {
          ownerEmail: owner.email,
          providerAccountId: owner.providerAccountId,
        }));
      }
      throw new Error(`No calendar listing support for provider: ${provider}`);
    } catch (error) {
      if (error instanceof Error && "authRequired" in error && error.authRequired === true) {
        return [];
      }
      throw error;
    }
  },
  triggerSync: (userId, provider, accountId) => {
    spawnBackgroundJob("oauth-account-import-push-enqueue", { "provider.name": provider, "user.id": userId }, async () => {
      const { premiumService } = await import("@/context");
      const plan = await premiumService.getUserPlan(userId);
      if (!plan) {
        throw new Error("Unable to resolve user plan for sync enqueue");
      }
      await enqueuePushSync(userId, plan);
    });
    spawnBackgroundJob("oauth-account-import-push-register", {
      "provider.account_id": accountId,
      "provider.name": provider,
      "user.id": userId,
    }, () =>
      registerAccountPushChannels(accountId));
  },
});

const importOAuthAccountCalendarsWithDependencies = async (
  options: ImportOAuthAccountOptions,
  dependencies: ImportOAuthAccountDependencies,
): Promise<string> => {
  const { userId, provider, oauthCredentialId, accessToken, email, providerAccountId } = options;

  const existingAccountId = await dependencies.findExistingAccountId({
    oauthCredentialId,
    provider,
    providerAccountId,
    userId,
  });
  let accountId = existingAccountId;

  if (accountId) {
    await dependencies.adoptProviderAccountId({ accountRowId: accountId, providerAccountId });
  }

  if (!accountId) {
    const existingAccountCount = await dependencies.countUserAccounts(userId);
    const allowed = await dependencies.canAddAccount(userId, existingAccountCount);
    if (!allowed) {
      throw new OAuthSourceLimitError();
    }

    accountId = await dependencies.createAccountId({
      email,
      oauthCredentialId,
      provider,
      providerAccountId,
      userId,
    });
  }

  const externalCalendars = await dependencies.listCalendars(provider, accessToken, {
    email,
    providerAccountId,
  });
  const newCalendars = await dependencies.getUnimportedExternalCalendars(
    userId,
    accountId,
    externalCalendars,
  );

  if (newCalendars.length === 0) {
    return accountId;
  }

  await dependencies.insertCalendars(userId, accountId, newCalendars);
  dependencies.triggerSync(userId, provider, accountId);

  return accountId;
};

interface ImportOAuthAccountOptions {
  userId: string;
  provider: string;
  oauthCredentialId: string;
  accessToken: string;
  email: string | null;
  providerAccountId: string | null;
}

const createOAuthAccountIdWithDatabase = async (
  databaseClient: OAuthSourceDatabase,
  options: Pick<
    ImportOAuthAccountOptions,
    "userId" | "provider" | "oauthCredentialId" | "email" | "providerAccountId"
  >,
): Promise<string> => {
  const { userId, provider, oauthCredentialId, email, providerAccountId } = options;

  const [insertedAccount] = await databaseClient
    .insert(calendarAccountsTable)
    .values({
      accountId: providerAccountId,
      authType: "oauth",
      displayName: email,
      email,
      oauthCredentialId,
      provider,
      userId,
    })
    .returning({ id: calendarAccountsTable.id });

  if (!insertedAccount?.id) {
    throw new Error("Failed to find or create calendar account");
  }

  return insertedAccount.id;
};

const getUnimportedExternalCalendarsWithDatabase = async (
  databaseClient: OAuthSourceDatabase,
  userId: string,
  accountId: string,
  externalCalendars: ExternalCalendar[],
): Promise<ExternalCalendar[]> => {
  const existingCalendars = await databaseClient
    .select({ externalCalendarId: calendarsTable.externalCalendarId })
    .from(calendarsTable)
    .where(
      and(
        eq(calendarsTable.accountId, accountId),
        eq(calendarsTable.userId, userId),
      ),
    );

  const existingExternalIds = new Set(
    existingCalendars.map((calendar) => calendar.externalCalendarId),
  );

  return externalCalendars.filter(
    (externalCalendar) => !existingExternalIds.has(externalCalendar.externalId),
  );
};

const insertOAuthCalendarsWithDatabase = async (
  databaseClient: OAuthSourceDatabase,
  userId: string,
  accountId: string,
  calendars: ExternalCalendar[],
): Promise<void> => {
  if (calendars.length === 0) {
    return;
  }

  await insertSourceCalendars(
    createSourceCalendarInsertDependencies(databaseClient),
    userId,
    calendars.map((calendar) => toOAuthCalendarInsert(userId, accountId, calendar)),
  );
};

const importOAuthAccountCalendars = async (
  options: ImportOAuthAccountOptions,
): Promise<string> => {
  const { database, premiumService } = await import("@/context");

  const dependencies = createDefaultImportOAuthAccountDependencies();

  const plan = await premiumService.getUserPlan(options.userId);
  const externalCalendars = await dependencies.listCalendars(options.provider, options.accessToken, {
    email: options.email,
    providerAccountId: options.providerAccountId,
  });

  return database.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(${USER_ACCOUNT_LOCK_NAMESPACE}, hashtext(${options.userId}))`,
    );

    const importedAccountId = await importOAuthAccountCalendarsWithDependencies(options, {
      ...dependencies,
      adoptProviderAccountId: (accountOptions) =>
        adoptProviderAccountIdWithDatabase(tx, accountOptions),
      canAddAccount: (_userId, currentCount) =>
        Promise.resolve(currentCount < premiumService.getAccountLimit(plan)),
      listCalendars: () => Promise.resolve(externalCalendars),
      countUserAccounts: (userId) => countUserAccountsWithDatabase(tx, userId),
      createAccountId: (accountOptions) => createOAuthAccountIdWithDatabase(tx, accountOptions),
      findExistingAccountId: (accountOptions) => findOAuthAccountIdWithDatabase(tx, accountOptions),
      getUnimportedExternalCalendars: (userId, accountId, calendars) =>
        getUnimportedExternalCalendarsWithDatabase(tx, userId, accountId, calendars),
      insertCalendars: (userId, accountId, calendars) =>
        insertOAuthCalendarsWithDatabase(tx, userId, accountId, calendars),
    });

    /* A fresh grant is proof the credential works, and it is the only thing that can settle a
       demand the token refresh raised. Without this every reauthentication surface stays lit
       after the user has already fixed the account. */
    await tx
      .update(calendarAccountsTable)
      .set({ needsReauthentication: false, reauthenticationSource: null })
      .where(
        and(
          eq(calendarAccountsTable.id, importedAccountId),
          eq(calendarAccountsTable.userId, options.userId),
        ),
      );

    return importedAccountId;
  });
};

export {
  OAuthSourceLimitError,
  DestinationNotFoundError,
  DestinationProviderMismatchError,
  DuplicateSourceError,
  SourceCredentialNotFoundError,
  SourceCredentialProviderMismatchError,
  getUserOAuthSources,
  getOAuthDestinationCredentials,
  getOAuthSourceCredentials,
  createOAuthSource,
  createOAuthSourceWithDependencies,
  createOAuthAccountIdWithDatabase,
  findOAuthAccountIdWithDatabase,
  importOAuthAccountCalendars,
  importOAuthAccountCalendarsWithDependencies,
};
export type { CalendarOwner };
