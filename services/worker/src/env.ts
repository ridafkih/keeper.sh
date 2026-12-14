import arkenv from "arkenv";
import { microsoftDirectoryTenantSchema } from "@keeper.sh/data-schemas";

const schema = {
  BLOCK_PRIVATE_RESOLUTION: "boolean?",
  COMMERCIAL_MODE: "boolean?",
  DATABASE_POOL_MAX: "number?",
  DATABASE_URL: "string.url",
  ENCRYPTION_KEY: "string?",
  GOOGLE_CLIENT_ID: "string?",
  GOOGLE_CLIENT_SECRET: "string?",
  GOOGLE_PROJECT_REQUESTS_PER_MINUTE: "number?",
  MICROSOFT_CLIENT_ID: "string?",
  MICROSOFT_CLIENT_SECRET: "string?",
  MICROSOFT_TENANT_ID: microsoftDirectoryTenantSchema.optional(),
  PRIVATE_RESOLUTION_WHITELIST: "string?",
  REDIS_URL: "string.url",
  WORKER_CONCURRENCY: "string?",
} as const;

export { schema };
export default arkenv(schema);
