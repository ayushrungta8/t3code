import * as Schema from "effect/Schema";

import { IsoDateTime, ProjectId, TrimmedNonEmptyString } from "./baseSchemas.ts";

/** Guards the vault screen only; the vault file is encrypted with a key file, never with this. */
export const VaultPin = Schema.String.check(Schema.isPattern(/^\d{6,12}$/));
export type VaultPin = typeof VaultPin.Type;

/** Proof of an unlocked screen. Held in client memory only. */
export const VaultToken = Schema.String.check(Schema.isMaxLength(200)).pipe(
  Schema.brand("VaultToken"),
);
export type VaultToken = typeof VaultToken.Type;

export const VaultEntryId = Schema.String.check(Schema.isMaxLength(64)).pipe(
  Schema.brand("VaultEntryId"),
);
export type VaultEntryId = typeof VaultEntryId.Type;

export const VaultEntryName = TrimmedNonEmptyString.check(Schema.isMaxLength(200));
export const VaultEntryUsername = Schema.String.check(Schema.isMaxLength(500));
export const VaultEntryUrl = Schema.String.check(Schema.isMaxLength(2_000));
const VaultEntryNotes = Schema.String.check(Schema.isMaxLength(20_000));
export const VaultSecret = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64_000));

export const VaultStatus = Schema.Struct({
  availability: Schema.Literals(["ready", "missing_cli", "key_missing", "vault_missing"]),
  pinSet: Schema.Boolean,
  lockedUntil: Schema.optionalKey(IsoDateTime),
});
export type VaultStatus = typeof VaultStatus.Type;

export const VaultSession = Schema.Struct({
  token: VaultToken,
  /** The screen relocks after this long without a call. */
  idleMs: Schema.Number,
});
export type VaultSession = typeof VaultSession.Type;

/** What a list shows. Notes can hold secrets, so they come only with the full entry. */
export const VaultEntrySummary = Schema.Struct({
  id: VaultEntryId,
  name: Schema.String,
  username: Schema.String,
  url: Schema.String,
  /** Agents in these projects use the entry without asking. */
  projectIds: Schema.Array(ProjectId),
  updatedAt: IsoDateTime,
});
export type VaultEntrySummary = typeof VaultEntrySummary.Type;

export const VaultEntry = Schema.Struct({
  ...VaultEntrySummary.fields,
  secret: Schema.String,
  notes: Schema.String,
});
export type VaultEntry = typeof VaultEntry.Type;

export const VaultStatusInput = Schema.Struct({});
export const VaultPinInput = Schema.Struct({ pin: VaultPin });
export const VaultTokenInput = Schema.Struct({ token: VaultToken });
export const VaultChangePinInput = Schema.Struct({
  token: VaultToken,
  currentPin: VaultPin,
  newPin: VaultPin,
});
export type VaultChangePinInput = typeof VaultChangePinInput.Type;

export const VaultEntryInput = Schema.Struct({ token: VaultToken, id: VaultEntryId });
export type VaultEntryInput = typeof VaultEntryInput.Type;

const vaultEntryFields = {
  token: VaultToken,
  name: VaultEntryName,
  username: VaultEntryUsername,
  url: VaultEntryUrl,
  secret: VaultSecret,
  notes: VaultEntryNotes,
  projectIds: Schema.Array(ProjectId),
};
export const VaultAddInput = Schema.Struct(vaultEntryFields);
export type VaultAddInput = typeof VaultAddInput.Type;
export const VaultEditInput = Schema.Struct({ ...vaultEntryFields, id: VaultEntryId });
export type VaultEditInput = typeof VaultEditInput.Type;

export const VaultListResult = Schema.Struct({ entries: Schema.Array(VaultEntrySummary) });
export type VaultListResult = typeof VaultListResult.Type;

const VAULT_FAILURE_MESSAGES = {
  missing_cli:
    "Install KeePassXC on this computer so that `keepassxc-cli` is on the server's PATH.",
  key_missing: "The vault's key file is missing. Restore it from your backup.",
  vault_missing: "The vault file is missing. Restore it from your backup.",
  vault_unreadable: "Could not open the vault.",
  write_failed: "Could not save to the vault. Nothing was changed.",
  pin_not_set: "Create a PIN first.",
  pin_already_set: "A PIN is already set.",
  pin_unreadable: "Could not read the vault's PIN.",
  wrong_pin: "Wrong PIN.",
  locked_out: "Too many wrong PINs. Try again later.",
  session_expired: "The vault is locked. Enter your PIN.",
  not_found: "This entry no longer exists.",
  name_taken: "Another entry already has this name.",
  ambiguous_name: "More than one entry has this name. Rename one in the vault.",
  invalid_text: "This text has characters the vault can't store.",
} as const;

export const VaultFailureReason = Schema.Literals(
  Object.keys(VAULT_FAILURE_MESSAGES) as Array<keyof typeof VAULT_FAILURE_MESSAGES>,
);
export type VaultFailureReason = typeof VaultFailureReason.Type;

/** Never carries a cause: the CLI's output can contain vault values. */
export class VaultError extends Schema.TaggedError<VaultError>()("VaultError", {
  reason: VaultFailureReason,
  /** With `wrong_pin`: tries left before a lockout. */
  attemptsLeft: Schema.optionalKey(Schema.Number),
  /** With `locked_out`. */
  lockedUntil: Schema.optionalKey(IsoDateTime),
}) {
  override get message(): string {
    return VAULT_FAILURE_MESSAGES[this.reason];
  }
}
