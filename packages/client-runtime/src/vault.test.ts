import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { VaultEntryId } from "@t3tools/contracts/vault";
import { describe, expect, it } from "vite-plus/test";

import {
  extractVaultUrlHost,
  filterAndSortVaultEntries,
  filterVaultEntries,
  isMultilineVaultSecret,
  isValidVaultEntryForm,
  isValidVaultPin,
  isVaultEntryDirty,
  normalizeVaultEntryForm,
  parseVaultFailure,
  safeVaultHttpUrl,
  sanitizeVaultPinInput,
  shouldSendVaultTouch,
  sortVaultEntries,
  validateVaultEntryForm,
  vaultErrorAction,
  vaultIdleState,
  vaultLockoutCountdown,
  vaultPinIssue,
  vaultSecretLineCount,
} from "./vault.ts";

const entries = [
  {
    id: "3" as VaultEntryId,
    name: "Zeta Mail",
    username: "ayush@example.test",
    url: "https://mail.example.test",
    projectIds: [],
    updatedAt: "2026-01-01T00:00:00Z",
  },
  {
    id: "1" as VaultEntryId,
    name: "Bank",
    username: "ayush",
    url: "https://bank.example.test",
    projectIds: [],
    updatedAt: "2026-01-01T00:00:00Z",
  },
  {
    id: "2" as VaultEntryId,
    name: "Alpha",
    username: "admin",
    url: "https://alpha.example.test",
    projectIds: [],
    updatedAt: "2026-01-01T00:00:00Z",
  },
];

describe("vault list helpers", () => {
  it("filters by every word across name, username, and URL", () => {
    expect(filterVaultEntries(entries, "MAIL").map((entry) => entry.name)).toEqual(["Zeta Mail"]);
    expect(filterVaultEntries(entries, "ayush bank").map((entry) => entry.name)).toEqual(["Bank"]);
    expect(filterVaultEntries(entries, "admin alpha").map((entry) => entry.name)).toEqual([
      "Alpha",
    ]);
    expect(filterVaultEntries(entries, "   ").map((entry) => entry.name)).toEqual([
      "Zeta Mail",
      "Bank",
      "Alpha",
    ]);
  });

  it("sorts alphabetically and ranks name matches ahead of username and URL matches", () => {
    expect(sortVaultEntries(entries).map((entry) => entry.name)).toEqual([
      "Alpha",
      "Bank",
      "Zeta Mail",
    ]);
    expect(filterAndSortVaultEntries(entries, "ayush").map((entry) => entry.name)).toEqual([
      "Bank",
      "Zeta Mail",
    ]);
    expect(sortVaultEntries(entries, "alpha").map((entry) => entry.name)[0]).toBe("Alpha");
  });
});

describe("vault lockout countdown", () => {
  it("counts down whole seconds and clears once expired", () => {
    expect(vaultLockoutCountdown("1970-01-01T00:01:05.000Z", 0)).toEqual({
      locked: true,
      remainingMs: 65_000,
      remainingSeconds: 65,
      label: "1:05",
    });
    expect(vaultLockoutCountdown("1970-01-01T00:01:00.000Z", 60_000)).toEqual({
      locked: false,
      remainingMs: 0,
      remainingSeconds: 0,
      label: "",
    });
    expect(vaultLockoutCountdown(undefined, 0)).toEqual({
      locked: false,
      remainingMs: 0,
      remainingSeconds: 0,
      label: "",
    });
  });
});

describe("vault error actions", () => {
  it("relocks on an expired session and surfaces lockouts", () => {
    expect(vaultErrorAction({ reason: "session_expired" })).toEqual({ kind: "relock" });
    expect(vaultErrorAction({ reason: "pin_not_set" })).toEqual({ kind: "setup_pin" });
    expect(
      vaultErrorAction({ reason: "locked_out", lockedUntil: "2026-01-01T00:01:00.000Z" }),
    ).toEqual({ kind: "show_lockout", lockedUntil: "2026-01-01T00:01:00.000Z" });
    expect(
      vaultErrorAction({ reason: "wrong_pin", attemptsLeft: 3, message: "Wrong PIN." }),
    ).toEqual({
      kind: "show_error",
      reason: "wrong_pin",
      message: "Wrong PIN.",
      attemptsLeft: 3,
    });
  });
});

describe("vault form validation", () => {
  it("checks PIN shape", () => {
    expect(vaultPinIssue("")).toBe("required");
    expect(vaultPinIssue("12345")).toBe("format");
    expect(vaultPinIssue("123456")).toBeNull();
    expect(vaultPinIssue("123456789012")).toBeNull();
    expect(vaultPinIssue("1234567890123")).toBe("format");
    expect(vaultPinIssue("12a456")).toBe("format");
    expect(isValidVaultPin("654321")).toBe(true);
  });

  it("normalizes line endings and reports required, length, and XML text problems", () => {
    const normalized = normalizeVaultEntryForm({
      name: "  Entry  ",
      username: "user",
      url: "https://example.test",
      secret: "line1\r\nline2\rline3",
      notes: "",
    });
    expect(normalized.name).toBe("Entry");
    expect(normalized.secret).toBe("line1\nline2\nline3");

    expect(
      validateVaultEntryForm({
        name: "   ",
        username: "",
        url: "",
        secret: "",
        notes: "",
      }),
    ).toEqual({ name: "required", secret: "required" });
    expect(
      validateVaultEntryForm({
        name: "x".repeat(201),
        username: "x".repeat(501),
        url: "x".repeat(2_001),
        secret: "x".repeat(64_001),
        notes: "x".repeat(20_001),
      }),
    ).toEqual({
      name: "too_long",
      username: "too_long",
      url: "too_long",
      secret: "too_long",
      notes: "too_long",
    });
    expect(
      validateVaultEntryForm({
        name: "Entry",
        username: "user",
        url: "",
        secret: "FAKE",
        notes: "bad\u0000text",
      }),
    ).toEqual({ notes: "invalid_text" });
    expect(
      isValidVaultEntryForm({
        name: "Entry",
        username: "user",
        url: "",
        secret: "FAKE",
        notes: "ok 😀",
      }),
    ).toBe(true);
  });
});

describe("vault UI helpers", () => {
  it("extracts hosts and allows only http(s) URLs", () => {
    expect(extractVaultUrlHost("https://api.example.test/v1?x=1")).toBe("api.example.test");
    expect(extractVaultUrlHost("example.test/login")).toBe("example.test");
    expect(extractVaultUrlHost("   ")).toBe("");
    expect(safeVaultHttpUrl("https://example.test/path")).toBe("https://example.test/path");
    expect(safeVaultHttpUrl("javascript:alert(1)")).toBeNull();
    expect(safeVaultHttpUrl("example.test")).toBeNull();
  });

  it("tracks idle warning, expiry, touch throttle, and PIN input", () => {
    expect(sanitizeVaultPinInput("12a3-456789012345")).toBe("123456789012");
    expect(shouldSendVaultTouch(0, 29_999)).toBe(false);
    expect(shouldSendVaultTouch(0, 30_000)).toBe(true);
    expect(vaultIdleState(100_000, 69_000)).toEqual({
      expired: false,
      warning: false,
      remainingMs: 31_000,
      label: "0:31",
    });
    expect(vaultIdleState(100_000, 75_000)).toEqual({
      expired: false,
      warning: true,
      remainingMs: 25_000,
      label: "0:25",
    });
    expect(vaultIdleState(100_000, 100_000)).toEqual({
      expired: true,
      warning: false,
      remainingMs: 0,
      label: "0:00",
    });
  });

  it("detects multiline secrets, dirty edits, and typed failures", () => {
    expect(isMultilineVaultSecret("FAKE-single")).toBe(false);
    expect(isMultilineVaultSecret("line1\nline2")).toBe(true);
    expect(vaultSecretLineCount("line1\r\nline2\nline3")).toBe(3);

    const p1 = "p1" as ProjectId;
    const p2 = "p2" as ProjectId;
    const base = {
      name: "Entry",
      username: "user",
      url: "https://example.test",
      secret: "FAKE-secret",
      notes: "line1\nline2",
      projectIds: [p1, p2],
    };
    expect(
      isVaultEntryDirty(base, {
        ...base,
        name: "  Entry  ",
        notes: "line1\r\nline2",
        projectIds: [p2, p1],
      }),
    ).toBe(false);
    expect(isVaultEntryDirty(base, { ...base, projectIds: [p1] })).toBe(true);
    expect(isVaultEntryDirty(base, { ...base, secret: "FAKE-other" })).toBe(true);

    expect(parseVaultFailure({ _tag: "EnvironmentAuthorizationError" })).toEqual({
      kind: "unauthorized",
    });
    expect(parseVaultFailure({ _tag: "VaultError", reason: "wrong_pin", attemptsLeft: 2 })).toEqual(
      {
        kind: "vault",
        error: { reason: "wrong_pin", attemptsLeft: 2 },
      },
    );
  });
});
