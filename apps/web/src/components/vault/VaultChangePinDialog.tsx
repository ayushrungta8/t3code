import {
  VAULT_PIN_MAX_LENGTH,
  VAULT_PIN_MIN_LENGTH,
  sanitizeVaultPinInput,
  vaultPinIssue,
} from "@t3tools/client-runtime/vault";
import { T, part, plural, useGT } from "gt-react";
import { useId, useState } from "react";

import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";

export interface ChangePinResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly attemptsLeft?: number;
}

function ChangePinForm({
  onCancel,
  onSubmit,
}: {
  readonly onCancel: () => void;
  readonly onSubmit: (currentPin: string, newPin: string) => Promise<ChangePinResult>;
}) {
  const gt = useGT();
  const currentId = useId();
  const newId = useId();
  const confirmId = useId();
  const [currentPin, setCurrentPin] = useState("");
  const [newPin, setNewPin] = useState("");
  const [confirmPin, setConfirmPin] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attemptsLeft, setAttemptsLeft] = useState<number | null>(null);

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending) return;
    if (vaultPinIssue(currentPin) !== null) {
      setError(
        gt`Enter your current ${{ min: VAULT_PIN_MIN_LENGTH }} to ${{ max: VAULT_PIN_MAX_LENGTH }} digit PIN.`,
      );
      setAttemptsLeft(null);
      return;
    }
    if (vaultPinIssue(newPin) !== null) {
      setError(
        gt`Enter ${{ min: VAULT_PIN_MIN_LENGTH }} to ${{ max: VAULT_PIN_MAX_LENGTH }} digits for the new PIN.`,
      );
      setAttemptsLeft(null);
      return;
    }
    if (newPin !== confirmPin) {
      setError(gt`The new PINs do not match.`);
      setAttemptsLeft(null);
      return;
    }
    setPending(true);
    setError(null);
    setAttemptsLeft(null);
    const result = await onSubmit(currentPin, newPin);
    setPending(false);
    if (result.ok) {
      setCurrentPin("");
      setNewPin("");
      setConfirmPin("");
      onCancel();
      return;
    }
    if (result.error !== undefined) {
      setError(result.error);
      setAttemptsLeft(result.attemptsLeft ?? null);
    }
  };

  return (
    <form autoComplete="off" className="contents" onSubmit={handleSubmit}>
      <DialogPanel>
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={currentId}>
              <T>Current PIN</T>
            </Label>
            <Input
              id={currentId}
              name="vault-current-pin"
              type="password"
              inputMode="numeric"
              pattern="[0-9]*"
              autoComplete="new-password"
              autoFocus
              maxLength={VAULT_PIN_MAX_LENGTH}
              value={currentPin}
              disabled={pending}
              onChange={(event) => {
                setCurrentPin(sanitizeVaultPinInput(event.target.value));
                if (error !== null) setError(null);
                if (attemptsLeft !== null) setAttemptsLeft(null);
              }}
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor={newId}>
              <T>New PIN</T>
            </Label>
            <Input
              id={newId}
              name="vault-new-pin"
              type="password"
              inputMode="numeric"
              pattern="[0-9]*"
              autoComplete="new-password"
              maxLength={VAULT_PIN_MAX_LENGTH}
              value={newPin}
              disabled={pending}
              placeholder={gt`6–12 digits`}
              onChange={(event) => {
                setNewPin(sanitizeVaultPinInput(event.target.value));
                if (error !== null) setError(null);
              }}
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor={confirmId}>
              <T>Confirm new PIN</T>
            </Label>
            <Input
              id={confirmId}
              name="vault-confirm-new-pin"
              type="password"
              inputMode="numeric"
              pattern="[0-9]*"
              autoComplete="new-password"
              maxLength={VAULT_PIN_MAX_LENGTH}
              value={confirmPin}
              disabled={pending}
              onChange={(event) => {
                setConfirmPin(sanitizeVaultPinInput(event.target.value));
                if (error !== null) setError(null);
              }}
            />
          </div>

          {error !== null ? (
            <p role="alert" className="text-destructive text-xs">
              {attemptsLeft !== null && attemptsLeft >= 0
                ? gt`Wrong PIN. ${plural(
                    { count: attemptsLeft },
                    {
                      one: part`${{ count: attemptsLeft }} try left.`,
                      other: part`${{ count: attemptsLeft }} tries left.`,
                    },
                  )}`
                : error}
            </p>
          ) : null}
        </div>
      </DialogPanel>
      <DialogFooter>
        <Button type="button" variant="outline" disabled={pending} onClick={onCancel}>
          <T>Cancel</T>
        </Button>
        <Button
          type="submit"
          disabled={
            pending || currentPin.length === 0 || newPin.length === 0 || confirmPin.length === 0
          }
        >
          {pending ? <T>Updating…</T> : <T>Change PIN</T>}
        </Button>
      </DialogFooter>
    </form>
  );
}

export function VaultChangePinDialog({
  open,
  onOpenChange,
  onSubmit,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onSubmit: (currentPin: string, newPin: string) => Promise<ChangePinResult>;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>
            <T>Change vault PIN</T>
          </DialogTitle>
          <DialogDescription>
            <T>Changing the PIN signs out other unlocked vault sessions.</T>
          </DialogDescription>
        </DialogHeader>
        {open ? <ChangePinForm onCancel={() => onOpenChange(false)} onSubmit={onSubmit} /> : null}
      </DialogPopup>
    </Dialog>
  );
}
