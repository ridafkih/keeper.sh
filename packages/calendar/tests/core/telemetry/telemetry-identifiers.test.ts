import { describe, expect, it } from "vitest";
import {
  HASHED_IDENTIFIER_LENGTH,
  createTelemetryIdentifiers,
} from "../../../src/core/telemetry/identifier-hasher";

const SECRET = "test-telemetry-secret-with-enough-length";

describe("telemetry identifiers", () => {
  it("hashes the same identifier the same way for one user", () => {
    const hash = createTelemetryIdentifiers(SECRET).forUser("user-1");

    expect(hash("event-uid@example.com")).toBe(hash("event-uid@example.com"));
    expect(hash("event-uid@example.com")).toMatch(new RegExp(`^[0-9a-f]{${HASHED_IDENTIFIER_LENGTH}}$`));
  });

  it("salts each user separately so hashes do not join across users", () => {
    const identifiers = createTelemetryIdentifiers(SECRET);

    expect(identifiers.forUser("user-1")("event-uid@example.com"))
      .not.toBe(identifiers.forUser("user-2")("event-uid@example.com"));
  });

  it("depends on the server secret", () => {
    const first = createTelemetryIdentifiers(SECRET).forUser("user-1");
    const second = createTelemetryIdentifiers(`${SECRET}-rotated`).forUser("user-1");

    expect(first("event-uid@example.com")).not.toBe(second("event-uid@example.com"));
  });

  it("refuses to run without a secret", () => {
    expect(() => createTelemetryIdentifiers("")).toThrow();
  });
});
