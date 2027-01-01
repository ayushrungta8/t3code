import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { VaultEntrySummary, VaultFailureReason } from "@t3tools/contracts/vault";

export type VaultSearchableEntry = Pick<VaultEntrySummary, "id" | "name" | "username" | "url">;

export const VAULT_TOUCH_INTERVAL_MS = 30_000;
export const VAULT_RELOCK_WARNING_MS = 30_000;

const queryTokens = (search: string): ReadonlyArray<string> =>
  search
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((token) => token.length > 0);

const searchableText = (entry: VaultSearchableEntry): string =>
  `${entry.name}\n${entry.username}\n${entry.url}`.toLowerCase();

export function filterVaultEntries<Entry extends VaultSearchableEntry>(
  entries: ReadonlyArray<Entry>,
  search: string,
): Entry[] {
  const tokens = queryTokens(search);
  if (tokens.length === 0) return [...entries];
  return entries.filter((entry) => {
    const text = searchableText(entry);
    return tokens.every((token) => text.includes(token));
  });
}

const compareText = (left: string, right: string): number => {
  const a = left.toLowerCase();
  const b = right.toLowerCase();
  return a === b ? (left === right ? 0 : left < right ? -1 : 1) : a < b ? -1 : 1;
};

const matchRank = (entry: VaultSearchableEntry, query: string): number => {
  if (query === "") return 0;
  const name = entry.name.trim().toLowerCase();
  if (name === query) return 0;
  if (name.startsWith(query)) return 1;
  if (name.includes(query)) return 2;
  const username = entry.username.trim().toLowerCase();
  if (username === query) return 3;
  if (username.startsWith(query)) return 4;
  if (username.includes(query)) return 5;
  if (entry.url.toLowerCase().includes(query)) return 6;
  return 7;
};

export function sortVaultEntries<Entry extends VaultSearchableEntry>(
  entries: ReadonlyArray<Entry>,
  search = "",
): Entry[] {
  const query = search.trim().toLowerCase();
  return [...entries].sort(
    (left, right) =>
      matchRank(left, query) - matchRank(right, query) ||
      compareText(left.name, right.name) ||
      compareText(left.username, right.username) ||
      compareText(left.url, right.url) ||
      compareText(left.id, right.id),
  );
}

export function filterAndSortVaultEntries<Entry extends VaultSearchableEntry>(
  entries: ReadonlyArray<Entry>,
  search: string,
): Entry[] {
  return sortVaultEntries(filterVaultEntries(entries, search), search);
}

export interface VaultLockoutCountdown {
  readonly locked: boolean;
  readonly remainingMs: number;
  readonly remainingSeconds: number;
  /** Minutes and seconds left, such as `1:05`; empty when not locked. */
  readonly label: string;
}

export function formatVaultCountdown(remainingMs: number): string {
  const totalSeconds = Math.max(0, Math.ceil(remainingMs / 1_000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

export function vaultLockoutCountdown(
  lockedUntil: string | null | undefined,
  nowMs: number,
): VaultLockoutCountdown {
  if (lockedUntil === null || lockedUntil === undefined) {
    return { locked: false, remainingMs: 0, remainingSeconds: 0, label: "" };
  }
  const untilMs = Date.parse(lockedUntil);
  if (!Number.isFinite(untilMs)) {
    return { locked: false, remainingMs: 0, remainingSeconds: 0, label: "" };
  }
  const remainingMs = Math.max(0, untilMs - nowMs);
  if (remainingMs === 0) {
    return { locked: false, remainingMs: 0, remainingSeconds: 0, label: "" };
  }
  return {
    locked: true,
    remainingMs,
    remainingSeconds: Math.ceil(remainingMs / 1_000),
    label: formatVaultCountdown(remainingMs),
  };
}

export interface VaultFailureLike {
  readonly reason: VaultFailureReason;
  readonly attemptsLeft?: number | undefined;
  readonly lockedUntil?: string | undefined;
  readonly message?: string | undefined;
}

export type VaultErrorAction =
  | { readonly kind: "relock" }
  | { readonly kind: "setup_pin" }
  | { readonly kind: "show_lockout"; readonly lockedUntil?: string }
  | {
      readonly kind: "show_error";
      readonly reason: VaultFailureReason;
      readonly message?: string;
      readonly attemptsLeft?: number;
    };

/** What the vault screen should do after a typed server failure. */
export function vaultErrorAction(error: VaultFailureLike): VaultErrorAction {
  switch (error.reason) {
    case "session_expired":
    case "pin_already_set":
      return { kind: "relock" };
    case "pin_not_set":
      return { kind: "setup_pin" };
    case "locked_out":
      return {
        kind: "show_lockout",
        ...(error.lockedUntil === undefined ? {} : { lockedUntil: error.lockedUntil }),
      };
    default:
      return {
        kind: "show_error",
        reason: error.reason,
        ...(error.message === undefined ? {} : { message: error.message }),
        ...(error.attemptsLeft === undefined ? {} : { attemptsLeft: error.attemptsLeft }),
      };
  }
}

export const VAULT_PIN_MIN_LENGTH = 6;
export const VAULT_PIN_MAX_LENGTH = 12;

export type VaultPinIssue = "required" | "format";

export function vaultPinIssue(pin: string): VaultPinIssue | null {
  if (pin.length === 0) return "required";
  return new RegExp(`^\\d{${VAULT_PIN_MIN_LENGTH},${VAULT_PIN_MAX_LENGTH}}$`).test(pin)
    ? null
    : "format";
}

export function isValidVaultPin(pin: string): boolean {
  return vaultPinIssue(pin) === null;
}

export const VAULT_ENTRY_LIMITS = {
  name: 200,
  username: 500,
  url: 2_000,
  secret: 64_000,
  notes: 20_000,
} as const;

export interface VaultEntryFormValues {
  readonly name: string;
  readonly username: string;
  readonly url: string;
  readonly secret: string;
  readonly notes: string;
}

export type VaultEntryFormField = keyof VaultEntryFormValues;
export type VaultEntryFormIssue = "required" | "too_long" | "invalid_text";
export type VaultEntryFormErrors = Partial<Record<VaultEntryFormField, VaultEntryFormIssue>>;

export function normalizeVaultText(value: string): string {
  return value.replace(/\r\n?/g, "\n");
}

const isXmlTextAllowed = (value: string): boolean => {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code === 0x9 || code === 0xa || code === 0xd) continue;
    if (code < 0x20) return false;
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
      index++;
      continue;
    }
    if (code >= 0xdc00 && code <= 0xdfff) return false;
    if (code === 0xfffe || code === 0xffff) return false;
  }
  return true;
};

export function normalizeVaultEntryForm(values: VaultEntryFormValues): VaultEntryFormValues {
  return {
    name: normalizeVaultText(values.name).trim(),
    username: normalizeVaultText(values.username),
    url: normalizeVaultText(values.url),
    secret: normalizeVaultText(values.secret),
    notes: normalizeVaultText(values.notes),
  };
}

export function validateVaultEntryForm(values: VaultEntryFormValues): VaultEntryFormErrors {
  const normalized = normalizeVaultEntryForm(values);
  const errors: VaultEntryFormErrors = {};
  if (normalized.name.length === 0) errors.name = "required";
  else if (normalized.name.length > VAULT_ENTRY_LIMITS.name) errors.name = "too_long";
  if (normalized.username.length > VAULT_ENTRY_LIMITS.username) errors.username = "too_long";
  if (normalized.url.length > VAULT_ENTRY_LIMITS.url) errors.url = "too_long";
  if (normalized.secret.length === 0) errors.secret = "required";
  else if (normalized.secret.length > VAULT_ENTRY_LIMITS.secret) errors.secret = "too_long";
  if (normalized.notes.length > VAULT_ENTRY_LIMITS.notes) errors.notes = "too_long";

  for (const field of Object.keys(normalized) as ReadonlyArray<VaultEntryFormField>) {
    if (errors[field] !== undefined) continue;
    if (!isXmlTextAllowed(normalized[field])) errors[field] = "invalid_text";
  }
  return errors;
}

export function isValidVaultEntryForm(values: VaultEntryFormValues): boolean {
  return Object.keys(validateVaultEntryForm(values)).length === 0;
}

export function extractVaultUrlHost(url: string): string {
  const trimmed = url.trim();
  if (trimmed.length === 0) return "";
  try {
    return new URL(trimmed).host;
  } catch {
    try {
      return new URL(`https://${trimmed}`).host;
    } catch {
      return trimmed;
    }
  }
}

export function safeVaultHttpUrl(url: string): string | null {
  const trimmed = url.trim();
  if (trimmed.length === 0) return null;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.toString() : null;
  } catch {
    return null;
  }
}

export function sanitizeVaultPinInput(raw: string): string {
  return raw.replace(/\D+/g, "").slice(0, VAULT_PIN_MAX_LENGTH);
}

export function isMultilineVaultSecret(secret: string): boolean {
  return secret.includes("\n") || secret.includes("\r");
}

export function vaultSecretLineCount(secret: string): number {
  if (secret.length === 0) return 0;
  return normalizeVaultText(secret).split("\n").length;
}

export interface VaultIdleState {
  readonly expired: boolean;
  readonly warning: boolean;
  readonly remainingMs: number;
  readonly label: string;
}

export function vaultIdleState(
  deadlineMs: number | null,
  nowMs: number,
  warningMs = VAULT_RELOCK_WARNING_MS,
): VaultIdleState {
  if (deadlineMs === null || !Number.isFinite(deadlineMs)) {
    return { expired: false, warning: false, remainingMs: 0, label: "" };
  }
  const remainingMs = Math.max(0, deadlineMs - nowMs);
  if (remainingMs === 0) {
    return { expired: true, warning: false, remainingMs: 0, label: "0:00" };
  }
  return {
    expired: false,
    warning: remainingMs <= warningMs,
    remainingMs,
    label: formatVaultCountdown(remainingMs),
  };
}

export function shouldSendVaultTouch(
  lastTouchAtMs: number,
  nowMs: number,
  intervalMs = VAULT_TOUCH_INTERVAL_MS,
): boolean {
  return nowMs - lastTouchAtMs >= intervalMs;
}

export interface VaultEntryDraft extends VaultEntryFormValues {
  readonly projectIds: ReadonlyArray<ProjectId>;
}

export function normalizeVaultProjectIds(ids: ReadonlyArray<ProjectId>): ProjectId[] {
  return [...new Set(ids)].sort();
}

export function isVaultEntryDirty(initial: VaultEntryDraft, current: VaultEntryDraft): boolean {
  const a = normalizeVaultEntryForm(initial);
  const b = normalizeVaultEntryForm(current);
  if (
    a.name !== b.name ||
    a.username !== b.username ||
    a.url !== b.url ||
    a.secret !== b.secret ||
    a.notes !== b.notes
  ) {
    return true;
  }
  const aProjects = normalizeVaultProjectIds(initial.projectIds);
  const bProjects = normalizeVaultProjectIds(current.projectIds);
  if (aProjects.length !== bProjects.length) return true;
  return aProjects.some((id, index) => id !== bProjects[index]);
}

export type ParsedVaultFailure =
  | { readonly kind: "unauthorized" }
  | { readonly kind: "vault"; readonly error: VaultFailureLike }
  | { readonly kind: "unknown"; readonly message?: string };

export function parseVaultFailure(error: unknown): ParsedVaultFailure {
  if (typeof error === "object" && error !== null) {
    const record = error as Record<string, unknown>;
    if (record._tag === "EnvironmentAuthorizationError") {
      return { kind: "unauthorized" };
    }
    if (record._tag === "VaultError" && typeof record.reason === "string") {
      return {
        kind: "vault",
        error: {
          reason: record.reason as VaultFailureReason,
          ...(typeof record.attemptsLeft === "number" ? { attemptsLeft: record.attemptsLeft } : {}),
          ...(typeof record.lockedUntil === "string" ? { lockedUntil: record.lockedUntil } : {}),
          ...(typeof record.message === "string" ? { message: record.message } : {}),
        },
      };
    }
    if (typeof record.message === "string") {
      return { kind: "unknown", message: record.message };
    }
  }
  return { kind: "unknown" };
}

export interface VaultPresentationLike {
  readonly entry: {
    readonly target: {
      readonly environmentId: EnvironmentId;
      readonly label: string;
    };
  };
  readonly connection: { readonly phase: string };
  readonly serverConfig: {
    readonly environment: {
      readonly capabilities: { readonly vault?: boolean };
    };
  } | null;
}

export interface ConnectedVaultEnvironment {
  readonly environmentId: EnvironmentId;
  readonly label: string;
}

export function environmentSupportsVault(
  capabilities: { readonly vault?: boolean } | null | undefined,
): boolean {
  return capabilities?.vault === true;
}

/** Connected environments whose server advertises the vault screen. */
export function connectedVaultEnvironments(
  presentations: Iterable<VaultPresentationLike>,
): ReadonlyArray<ConnectedVaultEnvironment> {
  const environments: ConnectedVaultEnvironment[] = [];
  for (const presentation of presentations) {
    if (
      presentation.connection.phase === "connected" &&
      environmentSupportsVault(presentation.serverConfig?.environment.capabilities)
    ) {
      environments.push({
        environmentId: presentation.entry.target.environmentId,
        label: presentation.entry.target.label,
      });
    }
  }
  return environments;
}
