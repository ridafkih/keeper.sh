import arkenv from "arkenv";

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
  PRIVATE_RESOLUTION_WHITELIST: "string?",
  REDIS_URL: "string.url",
  SYNC_DRY_RUN_CALENDAR_IDS: "string?",
  SYNC_DRY_RUN_ENABLED: "string?",
  SYNC_DRY_RUN_MAX_ROWS: "string?",
  SYNC_DRY_RUN_SAMPLE_RATE: "string?",
  WORKER_CONCURRENCY: "string?",
} as const;

export { schema };
export default arkenv(schema);
