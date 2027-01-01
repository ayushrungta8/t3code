import {
  VAULT_PIN_MAX_LENGTH,
  VAULT_PIN_MIN_LENGTH,
  sanitizeVaultPinInput,
  vaultLockoutCountdown,
  vaultPinIssue,
} from "@t3tools/client-runtime/vault";
import { msg, part, plural } from "gt-i18n";
import { useState } from "react";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { copyText } from "../../ui/uikit.ts";

const RESET_PIN_COMMAND = "t3 vault reset-pin";

export function VaultHonestLimit() {
  const m = useMessages();
  const theme = useTheme();
  return (
    <Text
      fontSize={14}
      color={theme.muted}
      numberOfLines={0}
      lineHeight={19}
      layout={{ paddingLeft: 4, paddingRight: 4 }}
    >
      {m(
        msg(
          "The PIN protects this screen. It doesn't stop anyone from reading the vault who can run commands as the server's user, including agents with full access: they can read the vault and its key directly.",
        ),
      )}
    </Text>
  );
}

function PinDots(props: {
  readonly label: string;
  readonly value: string;
  readonly placeholder: string;
  readonly active: boolean;
  readonly disabled?: boolean;
  readonly onPress: () => void;
}) {
  const theme = useTheme();
  return (
    <Pressable
      disabled={props.disabled === true}
      onPress={props.onPress}
      accessibilityTitle={props.label}
    >
      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          gap: 12,
          minHeight: 48,
          paddingLeft: 18,
          paddingRight: 18,
        }}
        style={props.active ? { background: theme.subtle, cornerRadius: 10 } : undefined}
      >
        <Text fontSize={17} color={theme.foreground}>
          {props.label}
        </Text>
        <Text
          fontSize={17}
          color={props.value.length === 0 ? theme.tertiary : theme.foreground}
          layout={{ flex: 1 }}
          textAlign="end"
          numberOfLines={1}
        >
          {props.value.length === 0 ? props.placeholder : "•".repeat(props.value.length)}
        </Text>
        {props.active ? <Icon name="checkmark" size={15} color={theme.primaryText} /> : null}
      </View>
    </Pressable>
  );
}

/** Numeric keypad shared by the PIN screens; Nitro's fields have no number-pad keyboard. */
function PinKeypad(props: {
  readonly disabled?: boolean;
  readonly onDigit: (digit: string) => void;
  readonly onBackspace: () => void;
}) {
  const theme = useTheme();
  const m = useMessages();
  const rows = [
    ["1", "2", "3"],
    ["4", "5", "6"],
    ["7", "8", "9"],
    ["", "0", "⌫"],
  ] as const;
  return (
    <View
      layout={{
        gap: 8,
        paddingLeft: 4,
        paddingRight: 4,
      }}
      style={props.disabled === true ? { opacity: 0.45 } : undefined}
    >
      {rows.map((row) => (
        <View key={row.join("")} layout={{ flexDirection: "row", gap: 8 }}>
          {row.map((key) =>
            key === "" ? (
              <View key={`blank-${row.join("")}`} layout={{ flex: 1, height: 48 }} />
            ) : (
              <Pressable
                key={`digit-${key}`}
                disabled={props.disabled === true}
                onPress={() => {
                  if (key === "⌫") props.onBackspace();
                  else props.onDigit(key);
                }}
                accessibilityTitle={
                  key === "⌫" ? m(msg("Delete")) : m(msg`Enter ${{ digit: key }}`)
                }
                layout={{ flex: 1, height: 48, alignItems: "center", justifyContent: "center" }}
                style={{ background: theme.groupedCard, cornerRadius: 12 }}
              >
                <Text fontSize={22} fontWeight="medium" color={theme.foreground}>
                  {key}
                </Text>
              </Pressable>
            ),
          )}
        </View>
      ))}
    </View>
  );
}

function pinAppend(value: string, digit: string): string {
  return sanitizeVaultPinInput(`${value}${digit}`);
}

export function VaultCreatePinView(props: {
  readonly pending: boolean;
  readonly error: string | null;
  readonly onClearError: () => void;
  readonly onSubmit: (pin: string) => void;
}) {
  const m = useMessages();
  const theme = useTheme();
  const [pin, setPin] = useState("");
  const [confirmPin, setConfirmPin] = useState("");
  const [active, setActive] = useState<"pin" | "confirm">("pin");
  const [validationError, setValidationError] = useState<string | null>(null);
  const shownError = validationError ?? props.error;

  const submit = () => {
    if (props.pending) return;
    if (vaultPinIssue(pin) !== null) {
      setValidationError(
        m(
          msg`Enter ${{ min: VAULT_PIN_MIN_LENGTH }} to ${{ max: VAULT_PIN_MAX_LENGTH }} digits for your PIN.`,
        ),
      );
      return;
    }
    if (pin !== confirmPin) {
      setValidationError(m(msg("The two PINs do not match.")));
      return;
    }
    setValidationError(null);
    props.onSubmit(pin);
  };
  const activeValue = active === "pin" ? pin : confirmPin;
  const updateActive = (next: string) => {
    if (active === "pin") setPin(next);
    else setConfirmPin(next);
    if (validationError !== null) setValidationError(null);
    if (props.error !== null) props.onClearError();
  };

  return (
    <View layout={{ gap: 16 }}>
      <Text
        fontSize={21}
        fontWeight="bold"
        color={theme.foreground}
        layout={{ paddingLeft: 4, paddingRight: 4 }}
      >
        {m(msg("Create vault PIN"))}
      </Text>
      <Text
        fontSize={15}
        color={theme.secondary}
        numberOfLines={0}
        layout={{ paddingLeft: 4, paddingRight: 4 }}
      >
        {m(
          msg`Choose a ${{ min: VAULT_PIN_MIN_LENGTH }} to ${{ max: VAULT_PIN_MAX_LENGTH }} digit PIN to unlock this screen.`,
        )}
      </Text>
      <GroupedSection separated>
        <PinDots
          label={m(msg("New PIN"))}
          value={pin}
          placeholder={m(msg("6–12 digits"))}
          active={active === "pin"}
          disabled={props.pending}
          onPress={() => setActive("pin")}
        />
        <PinDots
          label={m(msg("Confirm PIN"))}
          value={confirmPin}
          placeholder={m(msg("Re-enter PIN"))}
          active={active === "confirm"}
          disabled={props.pending}
          onPress={() => setActive("confirm")}
        />
      </GroupedSection>
      <PinKeypad
        disabled={props.pending}
        onDigit={(digit) => updateActive(pinAppend(activeValue, digit))}
        onBackspace={() => updateActive(activeValue.slice(0, -1))}
      />
      {shownError !== null ? (
        <Text
          fontSize={14}
          color={theme.danger}
          numberOfLines={0}
          layout={{ paddingLeft: 4, paddingRight: 4 }}
        >
          {shownError}
        </Text>
      ) : null}
      <View layout={{ paddingLeft: 4, paddingRight: 4 }}>
        <Button
          label={props.pending ? m(msg("Creating PIN…")) : m(msg("Create PIN"))}
          tone="primary"
          disabled={props.pending || pin.length === 0 || confirmPin.length === 0}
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
  const m = useMessages();
  const theme = useTheme();
  const [pin, setPin] = useState("");
  const [validationError, setValidationError] = useState<string | null>(null);
  const [forgotOpen, setForgotOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const lockout = vaultLockoutCountdown(props.lockedUntil, props.nowMs);
  const shownError = validationError ?? props.error;

  const submit = async () => {
    if (props.pending || lockout.locked) return;
    if (vaultPinIssue(pin) !== null) {
      setValidationError(
        m(
          msg`Enter ${{ min: VAULT_PIN_MIN_LENGTH }} to ${{ max: VAULT_PIN_MAX_LENGTH }} digits to unlock.`,
        ),
      );
      return;
    }
    setValidationError(null);
    const ok = await props.onSubmit(pin);
    if (!ok) setPin("");
  };

  const attemptsMessage =
    props.attemptsLeft !== null && props.attemptsLeft >= 0 && validationError === null
      ? m(
          msg`Wrong PIN. ${plural(
            { count: props.attemptsLeft },
            {
              one: part`${{ count: props.attemptsLeft }} try left.`,
              other: part`${{ count: props.attemptsLeft }} tries left.`,
            },
          )}`,
        )
      : shownError;

  return (
    <View layout={{ gap: 16 }}>
      <Text
        fontSize={21}
        fontWeight="bold"
        color={theme.foreground}
        layout={{ paddingLeft: 4, paddingRight: 4 }}
      >
        {m(msg("Unlock vault"))}
      </Text>
      <Text
        fontSize={15}
        color={theme.secondary}
        numberOfLines={0}
        layout={{ paddingLeft: 4, paddingRight: 4 }}
      >
        {m(msg("Enter your vault PIN to view and manage secrets."))}
      </Text>
      <GroupedSection>
        <PinDots
          label={m(msg("PIN"))}
          value={pin}
          placeholder={m(msg("Enter PIN"))}
          active
          disabled={props.pending || lockout.locked}
          onPress={() => undefined}
        />
      </GroupedSection>
      {lockout.locked ? (
        <Text fontSize={14} color={theme.danger} numberOfLines={0} layout={{ paddingLeft: 4 }}>
          {m(msg`Too many wrong PINs. Try again in ${{ time: lockout.label }}.`)}
        </Text>
      ) : attemptsMessage !== null ? (
        <Text fontSize={14} color={theme.danger} numberOfLines={0} layout={{ paddingLeft: 4 }}>
          {attemptsMessage}
        </Text>
      ) : null}
      <PinKeypad
        disabled={props.pending || lockout.locked}
        onDigit={(digit) => {
          setPin((current) => pinAppend(current, digit));
          if (validationError !== null) setValidationError(null);
          if (props.error !== null) props.onClearError();
        }}
        onBackspace={() => setPin((current) => current.slice(0, -1))}
      />
      <View layout={{ paddingLeft: 4, paddingRight: 4 }}>
        <Button
          label={props.pending ? m(msg("Unlocking…")) : m(msg("Unlock"))}
          tone="primary"
          disabled={props.pending || lockout.locked || pin.length === 0}
          onPress={() => void submit()}
        />
      </View>
      <GroupedSection>
        <GroupedRow
          title={m(msg("Forgot PIN?"))}
          chevron
          onPress={() => setForgotOpen((current) => !current)}
        />
        {forgotOpen ? (
          <View
            layout={{
              gap: 10,
              paddingLeft: 18,
              paddingRight: 18,
              paddingTop: 8,
              paddingBottom: 14,
            }}
          >
            <Text fontSize={14} color={theme.secondary} numberOfLines={0}>
              {m(msg("Run this command on the server machine to reset the PIN:"))}
            </Text>
            <Text fontSize={14} numberOfLines={0}>
              {RESET_PIN_COMMAND}
            </Text>
            <Button
              compact
              label={copied ? m(msg("Command copied")) : m(msg("Copy reset command"))}
              onPress={() => {
                copyText(RESET_PIN_COMMAND);
                setCopied(true);
              }}
            />
            <Text fontSize={13} color={theme.secondary} numberOfLines={0}>
              {m(
                msg(
                  "Resetting the PIN locks open sessions immediately and keeps all saved secrets.",
                ),
              )}
            </Text>
          </View>
        ) : null}
      </GroupedSection>
      <VaultHonestLimit />
    </View>
  );
}

export function VaultChangePinView(props: {
  readonly onSubmit: (
    currentPin: string,
    newPin: string,
  ) => Promise<{ readonly ok: boolean; readonly error?: string; readonly attemptsLeft?: number }>;
  readonly onCancel: () => void;
}) {
  const m = useMessages();
  const theme = useTheme();
  const [currentPin, setCurrentPin] = useState("");
  const [newPin, setNewPin] = useState("");
  const [confirmPin, setConfirmPin] = useState("");
  const [active, setActive] = useState<"current" | "new" | "confirm">("current");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attemptsLeft, setAttemptsLeft] = useState<number | null>(null);

  const values = { current: currentPin, new: newPin, confirm: confirmPin };
  const setValue = (next: string) => {
    if (active === "current") setCurrentPin(next);
    else if (active === "new") setNewPin(next);
    else setConfirmPin(next);
    if (error !== null) setError(null);
    if (attemptsLeft !== null) setAttemptsLeft(null);
  };
  const submit = async () => {
    if (pending) return;
    if (vaultPinIssue(currentPin) !== null) {
      setError(
        m(
          msg`Enter your current ${{ min: VAULT_PIN_MIN_LENGTH }} to ${{ max: VAULT_PIN_MAX_LENGTH }} digit PIN.`,
        ),
      );
      setAttemptsLeft(null);
      return;
    }
    if (vaultPinIssue(newPin) !== null) {
      setError(
        m(
          msg`Enter ${{ min: VAULT_PIN_MIN_LENGTH }} to ${{ max: VAULT_PIN_MAX_LENGTH }} digits for the new PIN.`,
        ),
      );
      setAttemptsLeft(null);
      return;
    }
    if (newPin !== confirmPin) {
      setError(m(msg("The new PINs do not match.")));
      setAttemptsLeft(null);
      return;
    }
    setPending(true);
    setError(null);
    setAttemptsLeft(null);
    const result = await props.onSubmit(currentPin, newPin);
    setPending(false);
    if (result.ok) {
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
      ? m(
          msg`Wrong PIN. ${plural(
            { count: attemptsLeft },
            {
              one: part`${{ count: attemptsLeft }} try left.`,
              other: part`${{ count: attemptsLeft }} tries left.`,
            },
          )}`,
        )
      : error;

  return (
    <View layout={{ gap: 16 }}>
      <Text
        fontSize={21}
        fontWeight="bold"
        color={theme.foreground}
        layout={{ paddingLeft: 4, paddingRight: 4 }}
      >
        {m(msg("Change vault PIN"))}
      </Text>
      <Text
        fontSize={15}
        color={theme.secondary}
        numberOfLines={0}
        layout={{ paddingLeft: 4, paddingRight: 4 }}
      >
        {m(msg("Changing the PIN signs out other unlocked vault sessions."))}
      </Text>
      <GroupedSection separated>
        <PinDots
          label={m(msg("Current PIN"))}
          value={currentPin}
          placeholder={m(msg("Enter PIN"))}
          active={active === "current"}
          disabled={pending}
          onPress={() => setActive("current")}
        />
        <PinDots
          label={m(msg("New PIN"))}
          value={newPin}
          placeholder={m(msg("6–12 digits"))}
          active={active === "new"}
          disabled={pending}
          onPress={() => setActive("new")}
        />
        <PinDots
          label={m(msg("Confirm new PIN"))}
          value={confirmPin}
          placeholder={m(msg("Re-enter PIN"))}
          active={active === "confirm"}
          disabled={pending}
          onPress={() => setActive("confirm")}
        />
      </GroupedSection>
      <PinKeypad
        disabled={pending}
        onDigit={(digit) => setValue(pinAppend(values[active], digit))}
        onBackspace={() => setValue(values[active].slice(0, -1))}
      />
      {shown !== null ? (
        <Text fontSize={14} color={theme.danger} numberOfLines={0} layout={{ paddingLeft: 4 }}>
          {shown}
        </Text>
      ) : null}
      <View layout={{ flexDirection: "row", gap: 8, paddingLeft: 4, paddingRight: 4 }}>
        <Button label={m(msg("Cancel"))} disabled={pending} onPress={props.onCancel} />
        <Button
          label={pending ? m(msg("Updating…")) : m(msg("Change PIN"))}
          tone="primary"
          disabled={
            pending || currentPin.length === 0 || newPin.length === 0 || confirmPin.length === 0
          }
          onPress={() => void submit()}
        />
      </View>
    </View>
  );
}
