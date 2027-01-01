import {
  VAULT_ENTRY_LIMITS,
  isMultilineVaultSecret,
  isVaultEntryDirty,
  normalizeVaultEntryForm,
  normalizeVaultProjectIds,
  safeVaultHttpUrl,
  validateVaultEntryForm,
  vaultSecretLineCount,
  type VaultEntryDraft,
  type VaultEntryFormField,
} from "@t3tools/client-runtime/vault";
import { VAULT_FORM_ISSUE_COPY, vaultFailureMessage } from "@t3tools/client-runtime/vault-copy";
import type { VaultSaveResult } from "@t3tools/client-runtime/vault-controller";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { VaultEntry } from "@t3tools/contracts/vault";
import { part, plural, T, useGT, useMessages } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import { Keyboard, Platform, Pressable, View } from "react-native";

import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { Notice } from "../../components/ui/Notice";
import { SecretTextInput } from "../../components/ui/SecretTextInput";
import { tryCopyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";

// SwiftKey autocorrects despite autoCorrect={false}; it respects a visible password.
const EXACT_TEXT_KEYBOARD = Platform.OS === "android" ? "visible-password" : "default";

export interface VaultProjectOption {
  readonly id: ProjectId;
  readonly title: string;
}

function CopyButton(props: {
  readonly field: "secret" | "username";
  readonly copied: boolean;
  readonly label: string;
  readonly disabled?: boolean;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      disabled={props.disabled}
      onPress={props.onPress}
      hitSlop={6}
      className="size-11 items-center justify-center active:opacity-60"
    >
      <SymbolView
        name={props.copied ? "checkmark" : "doc.on.doc"}
        size={18}
        tintColorClassName={props.copied ? "accent-primary-text" : "accent-icon-muted"}
      />
    </Pressable>
  );
}

export function VaultEntryEditor(props: {
  readonly mode: "create" | "edit";
  readonly initialEntry: VaultEntry | null;
  readonly loading: boolean;
  readonly loadError: string | null;
  readonly projects: ReadonlyArray<VaultProjectOption>;
  readonly saving: boolean;
  readonly deleting: boolean;
  readonly onDirtyChange: (dirty: boolean) => void;
  readonly onActivity: () => void;
  readonly onSave: (draft: VaultEntryDraft) => Promise<VaultSaveResult>;
  readonly onDelete: () => Promise<string | null>;
  readonly onCancel: () => void;
  readonly onRetryLoad: () => void;
  readonly onBack: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const baseline: VaultEntryDraft = {
    name: props.initialEntry?.name ?? "",
    username: props.initialEntry?.username ?? "",
    url: props.initialEntry?.url ?? "",
    secret: props.initialEntry?.secret ?? "",
    notes: props.initialEntry?.notes ?? "",
    projectIds: normalizeVaultProjectIds(props.initialEntry?.projectIds ?? []),
  };
  const [name, setName] = useState(baseline.name);
  const [secret, setSecret] = useState(baseline.secret);
  const [username, setUsername] = useState(baseline.username);
  const [url, setUrl] = useState(baseline.url);
  const [notes, setNotes] = useState(baseline.notes);
  const [projectIds, setProjectIds] = useState<ProjectId[]>(() => [...baseline.projectIds]);
  const [secretVisible, setSecretVisible] = useState(false);
  const [multilineMode, setMultilineMode] = useState(() => isMultilineVaultSecret(baseline.secret));
  const [submitted, setSubmitted] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [copiedField, setCopiedField] = useState<"secret" | "username" | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const current: VaultEntryDraft = { name, username, url, secret, notes, projectIds };
  const dirty =
    props.loading || props.loadError !== null ? false : isVaultEntryDirty(baseline, current);
  const formErrors = validateVaultEntryForm(current);
  const hasValidationErrors = Object.keys(formErrors).length > 0;
  const isMultiline = multilineMode || isMultilineVaultSecret(secret);
  const secretLineCount = vaultSecretLineCount(secret);
  const externalUrl = safeVaultHttpUrl(url);
  const knownProjectIds = new Set(props.projects.map((project) => project.id));
  const unknownProjectIds = projectIds.filter((id) => !knownProjectIds.has(id));

  const { onDirtyChange } = props;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reports dirty state to the screen's navigation and selection guard
  useEffect(() => {
    onDirtyChange(dirty);
  }, [dirty, onDirtyChange]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the copied indicator timer on unmount
  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const copy = (field: "secret" | "username", value: string) => {
    if (value.length === 0) return;
    void tryCopyTextWithHaptic(value, { target: field }).then((ok) => {
      if (!ok) return;
      setCopiedField(field);
      if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => {
        setCopiedField(null);
        copyTimerRef.current = null;
      }, 2000);
    });
  };

  const toggleProject = (projectId: ProjectId, checked: boolean) => {
    setProjectIds((previous) =>
      checked
        ? normalizeVaultProjectIds([...previous, projectId])
        : previous.filter((id) => id !== projectId),
    );
    if (serverError !== null) setServerError(null);
  };

  const submit = async () => {
    setSubmitted(true);
    setServerError(null);
    if (props.saving || props.deleting || hasValidationErrors) return;
    Keyboard.dismiss();
    const normalized = normalizeVaultEntryForm(current);
    const result = await props.onSave({
      ...normalized,
      projectIds: normalizeVaultProjectIds(projectIds),
    });
    if (!result.ok && result.failure !== undefined) {
      setServerError(vaultFailureMessage(result.failure, m));
    }
  };

  const confirmDelete = () => {
    setDeleteError(null);
    Dialog.alert(
      gt`Delete secret?`,
      gt`This permanently removes ${{ name: props.initialEntry?.name ?? "" }} from the vault. There is no recycle bin.`,
      [
        { text: gt`Cancel`, style: "cancel" },
        {
          text: gt`Delete`,
          style: "destructive",
          onPress: () => {
            void props.onDelete().then((error) => {
              if (error !== null) setDeleteError(error);
            });
          },
        },
      ],
      { cancelable: true },
    );
  };

  if (props.loading) {
    return (
      <View className="gap-4">
        <BackRow onPress={props.onBack} />
        <View className="flex-row items-center justify-center gap-2 py-10">
          <Text textRole="footnote" className="text-foreground-muted">
            <T>Loading secret…</T>
          </Text>
        </View>
      </View>
    );
  }

  if (props.loadError !== null) {
    return (
      <View className="gap-4">
        <BackRow onPress={props.onBack} />
        <Notice tone="danger" message={props.loadError} />
        <View className="self-start">
          <Button
            label={gt`Try again`}
            tone="secondary"
            size="compact"
            onPress={props.onRetryLoad}
          />
        </View>
      </View>
    );
  }

  const fieldError = (field: VaultEntryFormField): string | null => {
    if (!submitted) return null;
    const issue = formErrors[field];
    return issue === undefined ? null : m(VAULT_FORM_ISSUE_COPY[issue]);
  };
  const nameError = fieldError("name");
  const secretError = fieldError("secret");
  const usernameError = fieldError("username");
  const urlError = fieldError("url");
  const notesError = fieldError("notes");
  const disabled = props.saving || props.deleting;
  const title =
    props.mode === "create" ? gt`Add secret` : (props.initialEntry?.name ?? gt`Edit secret`);

  return (
    <View className="gap-4">
      <View className="flex-row items-center gap-1">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Back to secrets`}
          onPress={props.onBack}
          hitSlop={6}
          className="size-10 items-center justify-center active:opacity-60"
        >
          <SymbolView name="chevron.left" size={20} tintColorClassName="accent-foreground" />
        </Pressable>
        <Text
          textRole="headline"
          className="min-w-0 flex-1 font-t3-bold text-foreground"
          numberOfLines={1}
        >
          {title}
        </Text>
        {dirty ? (
          <Text textRole="footnote" className="text-foreground-muted">
            <T>Unsaved changes</T>
          </Text>
        ) : null}
      </View>

      <View className="gap-1.5">
        <Text textRole="footnote" className="px-1 font-t3-medium text-foreground-muted">
          <T>Name</T>
        </Text>
        <AppTextInput
          accessibilityLabel={gt`Name`}
          placeholder={gt`e.g. Stripe production API key`}
          value={name}
          onChangeText={(value) => {
            props.onActivity();
            setName(value);
            if (serverError !== null) setServerError(null);
          }}
          editable={!disabled}
          maxLength={VAULT_ENTRY_LIMITS.name}
          autoComplete="off"
        />
        {nameError !== null ? <FieldError message={nameError} /> : null}
      </View>

      <View className="gap-1.5">
        <View className="flex-row items-center justify-between px-1">
          <Text textRole="footnote" className="font-t3-medium text-foreground-muted">
            <T>Secret</T>
          </Text>
          <Pressable
            accessibilityRole="button"
            disabled={disabled || (isMultilineVaultSecret(secret) && multilineMode)}
            onPress={() => {
              if (isMultilineVaultSecret(secret)) return;
              setMultilineMode((current) => !current);
            }}
            hitSlop={6}
            className="active:opacity-60"
          >
            <Text textRole="footnote" className="font-t3-medium text-primary-text">
              {isMultiline ? <T>Single line</T> : <T>Multi-line</T>}
            </Text>
          </Pressable>
        </View>

        {isMultiline && !secretVisible ? (
          <View className="flex-row items-center justify-between gap-2 rounded-2xl border border-border bg-card px-3 py-2">
            <Text
              className="min-w-0 flex-1 font-mono text-sm text-foreground-muted"
              numberOfLines={1}
            >
              {secret.length === 0
                ? gt`Empty`
                : `${"•".repeat(12)} ${gt`(${plural(
                    { count: secretLineCount },
                    {
                      one: part`${{ count: secretLineCount }} line`,
                      other: part`${{ count: secretLineCount }} lines`,
                    },
                  )})`}`}
            </Text>
            <Pressable
              accessibilityRole="button"
              onPress={() => setSecretVisible(true)}
              hitSlop={6}
              className="min-h-10 justify-center active:opacity-60"
            >
              <Text textRole="footnote" className="font-t3-medium text-primary-text">
                <T>Show</T>
              </Text>
            </Pressable>
            <CopyButton
              field="secret"
              copied={copiedField === "secret"}
              label={copiedField === "secret" ? gt`Secret copied` : gt`Copy secret`}
              disabled={secret.length === 0}
              onPress={() => copy("secret", secret)}
            />
          </View>
        ) : isMultiline ? (
          <View className="gap-2">
            <AppTextInput
              accessibilityLabel={gt`Secret`}
              placeholder={gt`Paste a private key or multi-line secret`}
              value={secret}
              onChangeText={(value) => {
                props.onActivity();
                setSecret(value);
                if (serverError !== null) setServerError(null);
              }}
              editable={!disabled}
              multiline
              maxLength={VAULT_ENTRY_LIMITS.secret}
              autoComplete="off"
              autoCapitalize="none"
              keyboardType={EXACT_TEXT_KEYBOARD}
              // With this keyboard, Android's Enter key otherwise closes it instead of adding a line.
              returnKeyType={Platform.OS === "android" ? "none" : "default"}
              autoCorrect={false}
              spellCheck={false}
              textContentType="none"
              importantForAutofill="no"
              className="min-h-28 font-mono"
              textAlignVertical="top"
            />
            <View className="flex-row items-center justify-end gap-2">
              <Pressable
                accessibilityRole="button"
                onPress={() => setSecretVisible(false)}
                className="min-h-10 justify-center px-2 active:opacity-60"
              >
                <Text textRole="footnote" className="font-t3-medium text-primary-text">
                  <T>Hide</T>
                </Text>
              </Pressable>
              <CopyButton
                field="secret"
                copied={copiedField === "secret"}
                label={copiedField === "secret" ? gt`Secret copied` : gt`Copy secret`}
                disabled={secret.length === 0}
                onPress={() => copy("secret", secret)}
              />
            </View>
          </View>
        ) : (
          <View className="flex-row items-center gap-2">
            <View className="min-w-0 flex-1">
              <SecretTextInput
                accessibilityLabel={gt`Secret`}
                placeholder={gt`Secret value`}
                value={secret}
                onChangeText={(value) => {
                  props.onActivity();
                  setSecret(value);
                  if (serverError !== null) setServerError(null);
                }}
                editable={!disabled}
                saving={props.saving}
                returnKeyType="done"
                onSubmitEditing={() => undefined}
              />
            </View>
            <CopyButton
              field="secret"
              copied={copiedField === "secret"}
              label={copiedField === "secret" ? gt`Secret copied` : gt`Copy secret`}
              disabled={secret.length === 0}
              onPress={() => copy("secret", secret)}
            />
          </View>
        )}
        {secretError !== null ? <FieldError message={secretError} /> : null}
      </View>

      <View className="gap-1.5">
        <Text textRole="footnote" className="px-1 font-t3-medium text-foreground-muted">
          <T>Username</T>
        </Text>
        <View className="flex-row items-center gap-2">
          <View className="min-w-0 flex-1">
            <AppTextInput
              accessibilityLabel={gt`Username`}
              placeholder={gt`Optional`}
              value={username}
              onChangeText={(value) => {
                props.onActivity();
                setUsername(value);
                if (serverError !== null) setServerError(null);
              }}
              editable={!disabled}
              maxLength={VAULT_ENTRY_LIMITS.username}
              autoComplete="off"
              autoCapitalize="none"
              keyboardType={EXACT_TEXT_KEYBOARD}
              autoCorrect={false}
              spellCheck={false}
            />
          </View>
          {username.length > 0 ? (
            <CopyButton
              field="username"
              copied={copiedField === "username"}
              label={copiedField === "username" ? gt`Username copied` : gt`Copy username`}
              onPress={() => copy("username", username)}
            />
          ) : null}
        </View>
        {usernameError !== null ? <FieldError message={usernameError} /> : null}
      </View>

      <View className="gap-1.5">
        <Text textRole="footnote" className="px-1 font-t3-medium text-foreground-muted">
          <T>URL</T>
        </Text>
        <View className="flex-row items-center gap-2">
          <View className="min-w-0 flex-1">
            <AppTextInput
              accessibilityLabel={gt`URL`}
              placeholder={gt`https://example.com`}
              value={url}
              onChangeText={(value) => {
                props.onActivity();
                setUrl(value);
                if (serverError !== null) setServerError(null);
              }}
              editable={!disabled}
              keyboardType="url"
              autoCapitalize="none"
              autoCorrect={false}
              spellCheck={false}
              autoComplete="off"
              maxLength={VAULT_ENTRY_LIMITS.url}
            />
          </View>
          {externalUrl !== null ? (
            <Pressable
              accessibilityRole="link"
              accessibilityLabel={gt`Open URL`}
              onPress={() => void tryOpenExternalUrl(externalUrl, "external-link")}
              hitSlop={6}
              className="size-11 items-center justify-center active:opacity-60"
            >
              <SymbolView name="arrow.up.right" size={18} tintColorClassName="accent-icon-muted" />
            </Pressable>
          ) : null}
        </View>
        {urlError !== null ? <FieldError message={urlError} /> : null}
      </View>

      <View className="gap-1.5">
        <Text textRole="footnote" className="px-1 font-t3-medium text-foreground-muted">
          <T>Notes</T>
        </Text>
        <AppTextInput
          accessibilityLabel={gt`Notes`}
          placeholder={gt`Optional context or recovery notes`}
          value={notes}
          onChangeText={(value) => {
            props.onActivity();
            setNotes(value);
            if (serverError !== null) setServerError(null);
          }}
          editable={!disabled}
          multiline
          maxLength={VAULT_ENTRY_LIMITS.notes}
          autoComplete="off"
          className="min-h-24"
          textAlignVertical="top"
        />
        {notesError !== null ? <FieldError message={notesError} /> : null}
      </View>

      <View className="gap-2">
        <Text textRole="body" className="font-t3-medium text-foreground">
          <T>Projects</T>
        </Text>
        <Text textRole="footnote" className="text-foreground-muted">
          <T>
            Agents in selected projects can use this secret without asking. Other projects always
            require approval.
          </T>
        </Text>
        {props.projects.length === 0 && unknownProjectIds.length === 0 ? (
          <Text textRole="footnote" className="text-foreground-muted">
            <T>No projects on this environment yet.</T>
          </Text>
        ) : (
          <View className="overflow-hidden rounded-[22px] border border-border bg-grouped-card">
            {[
              ...props.projects.map((project) => ({ id: project.id, title: project.title })),
              ...unknownProjectIds.map((id) => ({
                id,
                title: gt`Removed project (${{ projectId: id }})`,
              })),
            ].map((project, index) => {
              const checked = projectIds.includes(project.id);
              return (
                <Pressable
                  key={project.id}
                  accessibilityRole="checkbox"
                  accessibilityLabel={project.title}
                  accessibilityState={{ checked, disabled: disabled }}
                  disabled={disabled}
                  onPress={() => toggleProject(project.id, !checked)}
                  className={`min-h-12 flex-row items-center gap-3 px-4 py-2.5 active:bg-subtle ${
                    index > 0 ? "border-t border-border-subtle" : ""
                  }`}
                >
                  <SymbolView
                    name={checked ? "checkmark.circle.fill" : "circle"}
                    size={20}
                    tintColorClassName={checked ? "accent-focus" : "accent-icon-muted"}
                  />
                  <Text
                    textRole="body"
                    className={`min-w-0 flex-1 ${unknownProjectIds.includes(project.id) ? "font-mono text-xs text-foreground-muted" : "text-foreground"}`}
                    numberOfLines={1}
                  >
                    {project.title}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        )}
      </View>

      {serverError !== null ? <Notice tone="danger" message={serverError} /> : null}
      {deleteError !== null ? <Notice tone="danger" message={deleteError} /> : null}

      <View className="flex-row flex-wrap items-center justify-between gap-3 pb-4">
        <View>
          {props.mode === "edit" && props.initialEntry !== null ? (
            <Button
              label={props.deleting ? gt`Deleting…` : gt`Delete`}
              icon="trash"
              tone="text"
              size="compact"
              loading={props.deleting}
              disabled={disabled}
              onPress={confirmDelete}
            />
          ) : null}
        </View>
        <View className="flex-row items-center gap-2">
          {props.mode === "create" || dirty ? (
            <Button
              label={props.mode === "create" ? gt`Cancel` : gt`Discard`}
              tone="secondary"
              size="compact"
              disabled={disabled}
              onPress={props.onCancel}
            />
          ) : null}
          <Button
            label={props.saving ? gt`Saving…` : gt`Save`}
            tone="primary"
            size="compact"
            loading={props.saving}
            disabled={disabled || (props.mode === "edit" && !dirty)}
            onPress={() => void submit()}
          />
        </View>
      </View>
    </View>
  );
}

function BackRow(props: { readonly onPress: () => void }) {
  const gt = useGT();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={gt`Back to secrets`}
      onPress={props.onPress}
      hitSlop={6}
      className="flex-row items-center gap-1 self-start py-1 active:opacity-60"
    >
      <SymbolView name="chevron.left" size={18} tintColorClassName="accent-primary-text" />
      <Text textRole="footnote" className="font-t3-medium text-primary-text">
        <T>Back to secrets</T>
      </Text>
    </Pressable>
  );
}

function FieldError(props: { readonly message: string }) {
  return (
    <Text textRole="footnote" accessibilityRole="alert" className="px-1 text-danger-foreground">
      {props.message}
    </Text>
  );
}
