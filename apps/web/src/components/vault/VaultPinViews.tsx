import {
  VAULT_PIN_MAX_LENGTH,
  VAULT_PIN_MIN_LENGTH,
  sanitizeVaultPinInput,
  vaultLockoutCountdown,
  vaultPinIssue,
} from "@t3tools/client-runtime/vault";
import { T, Var, part, plural, useGT } from "gt-react";
import { CheckIcon, CopyIcon, LockIcon } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import { writeTextToClipboard } from "../../hooks/useCopyToClipboard";
import { Alert, AlertDescription } from "../ui/alert";
import { Button, InlineButton } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";

const RESET_PIN_COMMAND = "t3 vault reset-pin";

export function VaultHonestLimit() {
  return (
    <p className="text-muted-foreground text-xs leading-relaxed">
      <T>
        The PIN protects this screen. It doesn't stop anyone who can run commands as the server's
        user, including agents with full access: they can read the vault and its key directly.
      </T>
    </p>
  );
}

export function VaultCreatePinView({
  pending,
  error,
  onClearError,
  onSubmit,
}: {
  readonly pending: boolean;
  readonly error: string | null;
  readonly onClearError: () => void;
  readonly onSubmit: (pin: string) => void;
}) {
  const gt = useGT();
  const pinId = useId();
  const confirmId = useId();
  const [pin, setPin] = useState("");
  const [confirmPin, setConfirmPin] = useState("");
  const [validationError, setValidationError] = useState<string | null>(null);
  const shownError = validationError ?? error;

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending) return;
    const issue = vaultPinIssue(pin);
    if (issue !== null) {
      setValidationError(
        gt`Enter ${{ min: VAULT_PIN_MIN_LENGTH }} to ${{ max: VAULT_PIN_MAX_LENGTH }} digits for your PIN.`,
      );
      return;
    }
    if (pin !== confirmPin) {
      setValidationError(gt`The two PINs do not match.`);
      return;
    }
    setValidationError(null);
    onSubmit(pin);
  };

  return (
    <div className="scrollbar-gutter-both flex min-h-0 flex-1 flex-col items-center overflow-y-auto p-6">
      <div className="my-auto flex w-full max-w-sm flex-col gap-6">
        <div className="flex flex-col gap-2">
          <div className="flex size-9 items-center justify-center rounded-md border bg-card text-foreground">
            <LockIcon aria-hidden className="size-4.5" />
          </div>
          <h2 className="font-semibold text-lg tracking-tight">
            <T>Create vault PIN</T>
          </h2>
          <p className="text-muted-foreground text-sm">
            <T>
              Choose a <Var>{VAULT_PIN_MIN_LENGTH}</Var> to <Var>{VAULT_PIN_MAX_LENGTH}</Var> digit
              PIN to unlock this screen.
            </T>
          </p>
        </div>

        <form autoComplete="off" className="flex flex-col gap-4" onSubmit={handleSubmit}>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={pinId}>
              <T>New PIN</T>
            </Label>
            <Input
              id={pinId}
              name="vault-new-pin"
              type="password"
              inputMode="numeric"
              pattern="[0-9]*"
              autoComplete="new-password"
              autoFocus
              maxLength={VAULT_PIN_MAX_LENGTH}
              value={pin}
              disabled={pending}
              aria-invalid={shownError !== null}
              placeholder={gt`6–12 digits`}
              onChange={(event) => {
                setPin(sanitizeVaultPinInput(event.target.value));
                if (validationError !== null) setValidationError(null);
                if (error !== null) onClearError();
              }}
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor={confirmId}>
              <T>Confirm PIN</T>
            </Label>
            <Input
              id={confirmId}
              name="vault-confirm-pin"
              type="password"
              inputMode="numeric"
              pattern="[0-9]*"
              autoComplete="new-password"
              maxLength={VAULT_PIN_MAX_LENGTH}
              value={confirmPin}
              disabled={pending}
              aria-invalid={shownError !== null}
              placeholder={gt`Re-enter PIN`}
              onChange={(event) => {
                setConfirmPin(sanitizeVaultPinInput(event.target.value));
                if (validationError !== null) setValidationError(null);
                if (error !== null) onClearError();
              }}
            />
          </div>

          {shownError !== null ? (
            <p role="alert" className="text-destructive text-xs">
              {shownError}
            </p>
          ) : null}

          <Button type="submit" disabled={pending || pin.length === 0 || confirmPin.length === 0}>
            {pending ? <T>Creating PIN…</T> : <T>Create PIN</T>}
          </Button>
        </form>

        <Alert variant="default" size="compact">
          <AlertDescription>
            <VaultHonestLimit />
          </AlertDescription>
        </Alert>
      </div>
    </div>
  );
}

export function VaultUnlockView({
  pending,
  error,
  attemptsLeft,
  lockedUntil,
  nowMs,
  onClearError,
  onSubmit,
}: {
  readonly pending: boolean;
  readonly error: string | null;
  readonly attemptsLeft: number | null;
  readonly lockedUntil: string | null;
  readonly nowMs: number;
  readonly onClearError: () => void;
  readonly onSubmit: (pin: string) => Promise<boolean>;
}) {
  const gt = useGT();
  const pinId = useId();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [pin, setPin] = useState("");
  const [validationError, setValidationError] = useState<string | null>(null);
  const [forgotOpen, setForgotOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const lockout = vaultLockoutCountdown(lockedUntil, nowMs);
  const shownError = validationError ?? error;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the copy indicator timer on unmount
  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending || lockout.locked) return;
    const issue = vaultPinIssue(pin);
    if (issue !== null) {
      setValidationError(
        gt`Enter ${{ min: VAULT_PIN_MIN_LENGTH }} to ${{ max: VAULT_PIN_MAX_LENGTH }} digits to unlock.`,
      );
      return;
    }
    setValidationError(null);
    const ok = await onSubmit(pin);
    if (!ok) {
      setPin("");
      inputRef.current?.focus();
    }
  };

  const handleCopyCommand = () => {
    void writeTextToClipboard(RESET_PIN_COMMAND).then(
      (ok) => {
        if (!ok) return;
        setCopied(true);
        if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
        copyTimerRef.current = setTimeout(() => {
          setCopied(false);
          copyTimerRef.current = null;
        }, 2000);
      },
      () => undefined,
    );
  };

  return (
    <div className="scrollbar-gutter-both flex min-h-0 flex-1 flex-col items-center overflow-y-auto p-6">
      <div className="my-auto flex w-full max-w-sm flex-col gap-6">
        <div className="flex flex-col gap-2">
          <div className="flex size-9 items-center justify-center rounded-md border bg-card text-foreground">
            <LockIcon aria-hidden className="size-4.5" />
          </div>
          <h2 className="font-semibold text-lg tracking-tight">
            <T>Unlock vault</T>
          </h2>
          <p className="text-muted-foreground text-sm">
            <T>Enter your vault PIN to view and manage secrets.</T>
          </p>
        </div>

        <form autoComplete="off" className="flex flex-col gap-4" onSubmit={handleSubmit}>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={pinId}>
              <T>PIN</T>
            </Label>
            <Input
              ref={inputRef}
              id={pinId}
              name="vault-pin"
              type="password"
              inputMode="numeric"
              pattern="[0-9]*"
              autoComplete="new-password"
              autoFocus
              maxLength={VAULT_PIN_MAX_LENGTH}
              value={pin}
              disabled={pending || lockout.locked}
              aria-invalid={shownError !== null || lockout.locked}
              placeholder={gt`Enter PIN`}
              onChange={(event) => {
                setPin(sanitizeVaultPinInput(event.target.value));
                if (validationError !== null) setValidationError(null);
                if (error !== null) onClearError();
              }}
            />
          </div>

          {lockout.locked ? (
            <Alert variant="warning" size="compact">
              <AlertDescription>
                <T>
                  Too many wrong PINs. Try again in{" "}
                  <span className="font-mono tabular-nums">
                    <Var>{lockout.label}</Var>
                  </span>
                  .
                </T>
              </AlertDescription>
            </Alert>
          ) : shownError !== null ? (
            <p role="alert" className="text-destructive text-xs">
              {attemptsLeft !== null && attemptsLeft >= 0 && validationError === null
                ? gt`Wrong PIN. ${plural(
                    { count: attemptsLeft },
                    {
                      one: part`${{ count: attemptsLeft }} try left.`,
                      other: part`${{ count: attemptsLeft }} tries left.`,
                    },
                  )}`
                : shownError}
            </p>
          ) : null}

          <Button type="submit" disabled={pending || lockout.locked || pin.length === 0}>
            {pending ? <T>Unlocking…</T> : <T>Unlock</T>}
          </Button>
        </form>

        <div className="flex flex-col gap-3">
          <div>
            <InlineButton
              tone="muted"
              aria-expanded={forgotOpen}
              onClick={() => setForgotOpen((current) => !current)}
            >
              <T>Forgot PIN?</T>
            </InlineButton>
          </div>

          {forgotOpen ? (
            <Alert variant="default" size="compact">
              <AlertDescription>
                <span>
                  <T>Run this command on the server machine to reset the PIN:</T>
                </span>
                <div className="flex items-center justify-between gap-2 rounded-md border bg-muted/50 px-2.5 py-1.5">
                  <code dir="ltr" className="min-w-0 truncate font-mono text-xs">
                    {RESET_PIN_COMMAND}
                  </code>
                  <Button
                    type="button"
                    variant="ghost-muted"
                    size="icon-xs"
                    aria-label={copied ? gt`Command copied` : gt`Copy reset command`}
                    onClick={handleCopyCommand}
                  >
                    {copied ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
                  </Button>
                </div>
                <span className="text-muted-foreground">
                  <T>
                    Resetting the PIN locks open sessions immediately and keeps all saved secrets.
                  </T>
                </span>
              </AlertDescription>
            </Alert>
          ) : null}

          <VaultHonestLimit />
        </div>
      </div>
    </div>
  );
}
