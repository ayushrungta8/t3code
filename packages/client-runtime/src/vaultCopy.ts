import type { VaultEntryFormIssue } from "./vault.ts";
import type { VaultFailure } from "./vaultController.ts";
import type { VaultFailureReason } from "@t3tools/contracts/vault";
import { mSource, msg, type M, type Msg } from "gt-i18n";

export const VAULT_FAILURE_COPY: Record<VaultFailureReason, string | Msg> = {
  missing_cli: msg(
    "Install KeePassXC on this computer so that `keepassxc-cli` is on the server's PATH.",
  ),
  key_missing: msg("The vault's key file is missing. Restore it from your backup."),
  vault_missing: msg("The vault file is missing. Restore it from your backup."),
  vault_unreadable: msg("Could not open the vault."),
  write_failed: msg("Could not save to the vault. Nothing was changed."),
  pin_not_set: msg("Create a PIN first."),
  pin_already_set: msg("A PIN is already set."),
  pin_unreadable: msg("Could not read the vault's PIN."),
  wrong_pin: msg("Wrong PIN."),
  locked_out: msg("Too many wrong PINs. Try again later."),
  session_expired: msg("The vault is locked. Enter your PIN."),
  not_found: msg("This entry no longer exists."),
  name_taken: msg("Another entry already has this name."),
  ambiguous_name: msg("More than one entry has this name. Rename one in the vault."),
  invalid_text: msg("This text has characters the vault can't store."),
};

export const VAULT_FORM_ISSUE_COPY: Record<VaultEntryFormIssue, string | Msg> = {
  required: msg("This field is required."),
  too_long: msg("This value is too long."),
  invalid_text: msg("This text has characters the vault can't store."),
};

export function vaultFailureMessage(failure: VaultFailure, resolve: M = mSource): string {
  if (failure.kind === "unauthorized") {
    return resolve(msg("You do not have permission to access the vault."));
  }
  if (failure.kind === "reason") return resolve(VAULT_FAILURE_COPY[failure.reason]);
  if (failure.message) return failure.message;
  return resolve(msg("Something went wrong. Please try again."));
}
