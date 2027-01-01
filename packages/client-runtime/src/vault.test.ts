import type { VaultEntryId } from "@t3tools/contracts/vault";
import { describe, expect, it } from "vite-plus/test";

import {
  filterAndSortVaultEntries,
  filterVaultEntries,
  isValidVaultEntryForm,
  isValidVaultPin,
  normalizeVaultEntryForm,
  sortVaultEntries,
  validateVaultEntryForm,
  vaultErrorAction,
  vaultLockoutCountdown,
  vaultPinIssue,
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
