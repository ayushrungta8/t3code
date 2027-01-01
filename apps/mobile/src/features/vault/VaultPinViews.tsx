import {
  VAULT_PIN_MAX_LENGTH,
  VAULT_PIN_MIN_LENGTH,
  sanitizeVaultPinInput,
  vaultLockoutCountdown,
  vaultPinIssue,
} from "@t3tools/client-runtime/vault";
import { T, part, plural, useGT, Var } from "gt-react-native";
import { useRef, useState, type ReactNode, type RefObject } from "react";
import { Keyboard, Pressable, View, type TextInputInstance } from "react-native";

import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { Button } from "../../components/ui/Button";
import { Notice } from "../../components/ui/Notice";
import { Sheet } from "../../components/ui/Sheet";
import { SheetFormScrollView } from "../../components/ui/SheetFormScrollView";
import { tryCopyTextWithHaptic } from "../../lib/copyTextWithHaptic";

const RESET_PIN_COMMAND = "t3 vault reset-pin";

function PinField({
  accessibilityLabel,
  placeholder,
  value,
  onChangeText,
  editable = true,
  autoFocus,
  inputRef,
  returnKeyType = "done",
  onSubmitEditing,
}: {
  readonly accessibilityLabel: string;
  readonly placeholder: string;
  readonly value: string;
  readonly onChangeText: (value: string) => void;
  readonly editable?: boolean;
  readonly autoFocus?: boolean;
  readonly inputRef?: RefObject<TextInputInstance | null>;
  readonly returnKeyType?: "done" | "next";
  readonly onSubmitEditing?: () => void;
}) {
  return (
    <AppTextInput
      ref={inputRef}
      accessibilityLabel={accessibilityLabel}
      placeholder={placeholder}
      value={value}
      onChangeText={(text) => onChangeText(sanitizeVaultPinInput(text))}
      editable={editable}
      autoFocus={autoFocus}
      secureTextEntry
      keyboardType="number-pad"
      inputMode="numeric"
      maxLength={VAULT_PIN_MAX_LENGTH}
      autoCorrect={false}
      autoCapitalize="none"
      autoComplete="off"
      textContentType="none"
      spellCheck={false}
      importantForAutofill="no"
      returnKeyType={returnKeyType}
      submitBehavior="blurAndSubmit"
      onSubmitEditing={() => onSubmitEditing?.()}
    />
  );
}

function FieldLabel(props: { readonly children: ReactNode }) {
  return (
    <Text textRole="footnote" className="px-1 font-t3-medium text-foreground-muted">
      {props.children}
    </Text>
  );
}

export function VaultHonestLimit() {
  const gt = useGT();
  return (
    <Text textRole="footnote" className="text-foreground-muted">
      {gt`The PIN protects this screen. It doesn't stop anyone who can run commands as the server's user, including agents with full access: they can read the vault and its key directly.`}
    </Text>
  );
}

export function VaultCreatePinView(props: {
  readonly pending: boolean;
  readonly error: string | null;
  readonly onClearError: () => void;
  readonly onSubmit: (pin: string) => void;
}) {
  const gt = useGT();
  const [pin, setPin] = useState("");
  const [confirmPin, setConfirmPin] = useState("");
  const [validationError, setValidationError] = useState<string | null>(null);
  const shownError = validationError ?? props.error;

  const submit = () => {
    if (props.pending) return;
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
    Keyboard.dismiss();
    props.onSubmit(pin);
  };

  return (
    <View className="gap-5">
      <View className="gap-2">
        <View className="size-10 items-center justify-center rounded-xl border border-border bg-card">
          <SymbolView name="lock" size={18} tintColorClassName="accent-foreground" />
        </View>
        <Text textRole="title" className="font-t3-bold text-foreground">
          <T>Create vault PIN</T>
        </Text>
        <Text textRole="body" className="text-foreground-muted">
          <T>
            Choose a <Var>{VAULT_PIN_MIN_LENGTH}</Var> to <Var>{VAULT_PIN_MAX_LENGTH}</Var> digit
            PIN to unlock this screen.
          </T>
        </Text>
      </View>

      <View className="gap-3">
        <View className="gap-1.5">
          <FieldLabel>
            <T>New PIN</T>
          </FieldLabel>
          <PinField
            accessibilityLabel={gt`New PIN`}
            placeholder={gt`6–12 digits`}
            value={pin}
            onChangeText={(value) => {
              setPin(value);
              if (validationError !== null) setValidationError(null);
              if (props.error !== null) props.onClearError();
            }}
            editable={!props.pending}
            autoFocus
          />
        </View>
        <View className="gap-1.5">
          <FieldLabel>
            <T>Confirm PIN</T>
          </FieldLabel>
          <PinField
            accessibilityLabel={gt`Confirm PIN`}
            placeholder={gt`Re-enter PIN`}
            value={confirmPin}
            onChangeText={(value) => {
              setConfirmPin(value);
              if (validationError !== null) setValidationError(null);
              if (props.error !== null) props.onClearError();
            }}
            editable={!props.pending}
            onSubmitEditing={submit}
          />
        </View>
        {shownError !== null ? <Notice tone="danger" message={shownError} /> : null}
        <Button
          label={props.pending ? gt`Creating PIN…` : gt`Create PIN`}
          tone="primary"
          loading={props.pending}
          disabled={props.pending || pin.length === 0 || confirmPin.length === 0}
          fullWidth
          onPress={submit}
        />
      </View>

      <VaultHonestLimit />
    </View>
  );
}

export function VaultUnlockView(props: {
  readonly pending: boolean;
  readonly error: string | null;
  readonly attemptsLeft: number | null;
  readonly lockedUntil: string | null;
  readonly nowMs: number;
  readonly onClearError: () => void;
  readonly onSubmit: (pin: string) => Promise<boolean>;
}) {
  const gt = useGT();
  const inputRef = useRef<TextInputInstance | null>(null);
  const [pin, setPin] = useState("");
  const [validationError, setValidationError] = useState<string | null>(null);
  const [forgotOpen, setForgotOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lockout = vaultLockoutCountdown(props.lockedUntil, props.nowMs);
  const shownError = validationError ?? props.error;

  const submit = async () => {
    if (props.pending || lockout.locked) return;
    const issue = vaultPinIssue(pin);
    if (issue !== null) {
      setValidationError(
        gt`Enter ${{ min: VAULT_PIN_MIN_LENGTH }} to ${{ max: VAULT_PIN_MAX_LENGTH }} digits to unlock.`,
      );
      return;
    }
    setValidationError(null);
    Keyboard.dismiss();
    const ok = await props.onSubmit(pin);
    if (!ok) {
      setPin("");
      inputRef.current?.focus();
    }
  };

  const copyCommand = () => {
    void tryCopyTextWithHaptic(RESET_PIN_COMMAND, { target: "reset command" }).then((ok) => {
      if (!ok) return;
      setCopied(true);
      if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => {
        setCopied(false);
        copyTimerRef.current = null;
      }, 2000);
    });
  };

  const attemptsMessage =
    props.attemptsLeft !== null && props.attemptsLeft >= 0 && validationError === null
      ? gt`Wrong PIN. ${plural(
          { count: props.attemptsLeft },
          {
            one: part`${{ count: props.attemptsLeft }} try left.`,
            other: part`${{ count: props.attemptsLeft }} tries left.`,
          },
        )}`
      : shownError;

  return (
    <View className="gap-5">
      <View className="gap-2">
        <View className="size-10 items-center justify-center rounded-xl border border-border bg-card">
          <SymbolView name="lock" size={18} tintColorClassName="accent-foreground" />
        </View>
        <Text textRole="title" className="font-t3-bold text-foreground">
          <T>Unlock vault</T>
        </Text>
        <Text textRole="body" className="text-foreground-muted">
          <T>Enter your vault PIN to view and manage secrets.</T>
        </Text>
      </View>

      <View className="gap-3">
        <View className="gap-1.5">
          <FieldLabel>
            <T>PIN</T>
          </FieldLabel>
          <PinField
            inputRef={inputRef}
            accessibilityLabel={gt`PIN`}
            placeholder={gt`Enter PIN`}
            value={pin}
            onChangeText={(value) => {
              setPin(value);
              if (validationError !== null) setValidationError(null);
              if (props.error !== null) props.onClearError();
            }}
            editable={!props.pending && !lockout.locked}
            autoFocus
            onSubmitEditing={() => void submit()}
          />
        </View>

        {lockout.locked ? (
          <Notice
            tone="warning"
            message={gt`Too many wrong PINs. Try again in ${{ time: lockout.label }}.`}
          />
        ) : attemptsMessage !== null ? (
          <Notice
            tone={props.attemptsLeft !== null ? "warning" : "danger"}
            message={attemptsMessage}
          />
        ) : null}

        <Button
          label={props.pending ? gt`Unlocking…` : gt`Unlock`}
          tone="primary"
          loading={props.pending}
          disabled={props.pending || lockout.locked || pin.length === 0}
          fullWidth
          onPress={() => void submit()}
        />
      </View>

      <View className="gap-3">
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: forgotOpen }}
          onPress={() => setForgotOpen((current) => !current)}
          className="self-start py-1 active:opacity-60"
        >
          <Text textRole="footnote" className="font-t3-medium text-primary-text">
            <T>Forgot PIN?</T>
          </Text>
        </Pressable>
        {forgotOpen ? (
          <View className="gap-3 rounded-2xl border border-border bg-card p-3.5">
            <Text textRole="footnote" className="text-foreground">
              <T>Run this command on the server machine to reset the PIN:</T>
            </Text>
            <View className="flex-row items-center justify-between gap-2 rounded-xl border border-border bg-subtle px-3 py-2">
              <Text className="shrink font-mono text-xs text-foreground" selectable>
                {RESET_PIN_COMMAND}
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={copied ? gt`Command copied` : gt`Copy reset command`}
                onPress={copyCommand}
                hitSlop={8}
                className="size-8 items-center justify-center active:opacity-60"
              >
                <SymbolView
                  name={copied ? "checkmark" : "doc.on.doc"}
                  size={16}
                  tintColorClassName="accent-icon-muted"
                />
              </Pressable>
            </View>
            <Text textRole="footnote" className="text-foreground-muted">
              <T>Resetting the PIN locks open sessions immediately and keeps all saved secrets.</T>
            </Text>
          </View>
        ) : null}
        <VaultHonestLimit />
      </View>
    </View>
  );
}

function ChangePinForm(props: {
  readonly onCancel: () => void;
  readonly onSubmit: (
    currentPin: string,
    newPin: string,
  ) => Promise<{ readonly ok: boolean; readonly error?: string; readonly attemptsLeft?: number }>;
}) {
  const gt = useGT();
  const [currentPin, setCurrentPin] = useState("");
  const [newPin, setNewPin] = useState("");
  const [confirmPin, setConfirmPin] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attemptsLeft, setAttemptsLeft] = useState<number | null>(null);

  const submit = async () => {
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
    const result = await props.onSubmit(currentPin, newPin);
    setPending(false);
    if (result.ok) {
      setCurrentPin("");
      setNewPin("");
      setConfirmPin("");
      props.onCancel();
      return;
    }
    if (result.error !== undefined) {
      setError(result.error);
      setAttemptsLeft(result.attemptsLeft ?? null);
    }
  };

  const shown =
    error !== null && attemptsLeft !== null && attemptsLeft >= 0
      ? gt`Wrong PIN. ${plural(
          { count: attemptsLeft },
          {
            one: part`${{ count: attemptsLeft }} try left.`,
            other: part`${{ count: attemptsLeft }} tries left.`,
          },
        )}`
      : error;

  return (
    <SheetFormScrollView>
      <View className="gap-4 px-5 pt-4 pb-6">
        <Text textRole="footnote" className="text-foreground-muted">
          <T>Changing the PIN signs out other unlocked vault sessions.</T>
        </Text>
        <View className="gap-1.5">
          <FieldLabel>
            <T>Current PIN</T>
          </FieldLabel>
          <PinField
            accessibilityLabel={gt`Current PIN`}
            placeholder={gt`Enter PIN`}
            value={currentPin}
            onChangeText={(value) => {
              setCurrentPin(value);
              if (error !== null) setError(null);
              if (attemptsLeft !== null) setAttemptsLeft(null);
            }}
            editable={!pending}
            autoFocus
          />
        </View>
        <View className="gap-1.5">
          <FieldLabel>
            <T>New PIN</T>
          </FieldLabel>
          <PinField
            accessibilityLabel={gt`New PIN`}
            placeholder={gt`6–12 digits`}
            value={newPin}
            onChangeText={(value) => {
              setNewPin(value);
              if (error !== null) setError(null);
            }}
            editable={!pending}
          />
        </View>
        <View className="gap-1.5">
          <FieldLabel>
            <T>Confirm new PIN</T>
          </FieldLabel>
          <PinField
            accessibilityLabel={gt`Confirm new PIN`}
            placeholder={gt`Re-enter PIN`}
            value={confirmPin}
            onChangeText={(value) => {
              setConfirmPin(value);
              if (error !== null) setError(null);
            }}
            editable={!pending}
            onSubmitEditing={() => void submit()}
          />
        </View>
        {shown !== null ? <Notice tone="danger" message={shown} /> : null}
        <View className="flex-row justify-end gap-2">
          <Button label={gt`Cancel`} tone="secondary" disabled={pending} onPress={props.onCancel} />
          <Button
            label={pending ? gt`Updating…` : gt`Change PIN`}
            tone="primary"
            loading={pending}
            disabled={
              pending || currentPin.length === 0 || newPin.length === 0 || confirmPin.length === 0
            }
            onPress={() => void submit()}
          />
        </View>
      </View>
    </SheetFormScrollView>
  );
}

export function VaultChangePinSheet(props: {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly onSubmit: (
    currentPin: string,
    newPin: string,
  ) => Promise<{ readonly ok: boolean; readonly error?: string; readonly attemptsLeft?: number }>;
}) {
  const gt = useGT();
  if (!props.open) return null;
  return (
    <Sheet title={gt`Change vault PIN`} onClose={props.onClose}>
      <ChangePinForm onCancel={props.onClose} onSubmit={props.onSubmit} />
    </Sheet>
  );
}
