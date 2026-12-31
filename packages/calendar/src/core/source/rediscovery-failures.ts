import { isCalDAVAuthenticationError } from "../../providers/caldav/source/auth-error-classification";

const isOAuthRequestRejected = (error: unknown): boolean =>
  error instanceof Error && "authRequired" in error && error.authRequired === true;

const isProviderAuthFailure = (error: unknown): boolean =>
  isCalDAVAuthenticationError(error) || isOAuthRequestRejected(error);

const isProviderTokenRefreshFailure = (error: unknown): boolean =>
  error instanceof Error
  && "oauthReauthRequired" in error
  && error.oauthReauthRequired === true;

// Healthy CalDAV accounts answer 401 now and then, so only an OAuth failure demands a new sign-in.
const isReauthenticationRequired = (error: unknown): boolean =>
  isOAuthRequestRejected(error) || isProviderTokenRefreshFailure(error);

const isCalendarListFailure = (error: unknown): error is Error & { status: number } =>
  error instanceof Error && error.name === "CalendarListError" && "status" in error;

export { isCalendarListFailure, isProviderAuthFailure, isProviderTokenRefreshFailure, isReauthenticationRequired };
