import {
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
import { msg, plural, part } from "gt-i18n";
import { useEffect, useRef, useState } from "react";
import { Text, TextInput, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { openUrl } from "../../platform/native.ts";
import { ActivityIndicator } from "../../ui/ActivityIndicator.tsx";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { SecureTextField } from "../../ui/SecureTextField.tsx";
import { useTheme } from "../../ui/theme.ts";
import { copyText, dismissKeyboard, showAlert } from "../../ui/uikit.ts";
import { ActionRow, ChoiceRow, FieldRow, Note } from "../settings/controls.tsx";

export interface VaultProjectOption {
  readonly id: ProjectId;
  readonly title: string;
}

function CopyIconButton(props: {
  readonly copied: boolean;
  readonly label: string;
  readonly disabled?: boolean;
  readonly onPress: () => void;
}) {
  const theme = useTheme();
  return (
    <Pressable
      disabled={props.disabled === true}
      onPress={props.onPress}
      accessibilityTitle={props.label}
      layout={{ width: 44, height: 44, alignItems: "center", justifyContent: "center" }}
    >
      <Icon
        name={props.copied ? "checkmark" : "doc.on.doc"}
        size={18}
        color={props.copied ? theme.primaryText : theme.iconMuted}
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
  const m = useMessages();
  const theme = useTheme();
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
  const [secretRevision, setSecretRevision] = useState(0);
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
  const hasExistingSecret = props.mode === "edit" && (props.initialEntry?.secret.length ?? 0) > 0;

  const { onDirtyChange } = props;
  useEffect(() => {
    onDirtyChange(dirty);
  }, [dirty, onDirtyChange]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const copy = (field: "secret" | "username", value: string) => {
    if (value.length === 0) return;
    copyText(value);
    setCopiedField(field);
    if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => {
      setCopiedField(null);
      copyTimerRef.current = null;
    }, 2000);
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
    dismissKeyboard();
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
    void showAlert(
      m(msg("Delete secret?")),
      m(
        msg`This permanently removes ${{ name: props.initialEntry?.name ?? "" }} from the vault. There is no recycle bin.`,
      ),
      [
        { title: m(msg("Cancel")), style: "cancel" },
        { title: m(msg("Delete")), style: "destructive" },
      ],
    ).then((choice) => {
      if (choice !== 1) return;
      void props.onDelete().then((error) => {
        if (error !== null) setDeleteError(error);
      });
    });
  };

  const fieldError = (field: VaultEntryFormField): string | null => {
    if (!submitted) return null;
    const issue = formErrors[field];
    return issue === undefined ? null : m(VAULT_FORM_ISSUE_COPY[issue]);
  };

  const header = (
    <View
      layout={{
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
        paddingLeft: 4,
        paddingRight: 4,
      }}
    >
      <Pressable
        onPress={props.onBack}
        accessibilityTitle={m(msg("Back to secrets"))}
        layout={{ flexDirection: "row", alignItems: "center", gap: 4, minHeight: 44 }}
      >
        <Icon name="chevron.left" size={16} color={theme.primaryText} />
        <Text fontSize={14} fontWeight="medium" color={theme.primaryText}>
          {m(msg("Back to secrets"))}
        </Text>
      </Pressable>
      <Text fontSize={18} fontWeight="semibold" color={theme.foreground} layout={{ flex: 1 }}>
        {props.mode === "create"
          ? m(msg("Add secret"))
          : (props.initialEntry?.name ?? m(msg("Edit secret")))}
      </Text>
      {dirty ? (
        <Text fontSize={13} color={theme.muted}>
          {m(msg("Unsaved changes"))}
        </Text>
      ) : null}
    </View>
  );

  if (props.loading) {
    return (
      <View layout={{ gap: 16 }}>
        {header}
        <View layout={{ alignItems: "center", gap: 10, paddingTop: 32 }}>
          <ActivityIndicator />
          <Text fontSize={14} color={theme.muted}>
            {m(msg("Loading secret…"))}
          </Text>
        </View>
      </View>
    );
  }

  if (props.loadError !== null) {
    return (
      <View layout={{ gap: 16 }}>
        {header}
        <Note tone="danger">{props.loadError}</Note>
        <View layout={{ paddingLeft: 4 }}>
          <Button compact label={m(msg("Try again"))} onPress={props.onRetryLoad} />
        </View>
      </View>
    );
  }

  const disabled = props.saving || props.deleting;
  const nameError = fieldError("name");
  const secretError = fieldError("secret");
  const usernameError = fieldError("username");
  const urlError = fieldError("url");
  const notesError = fieldError("notes");
  const secretSummary =
    secret.length === 0
      ? m(msg("Empty"))
      : secretVisible
        ? secret
        : `${"•".repeat(12)} ${m(
            msg`(${plural(
              { count: secretLineCount },
              {
                one: part`${{ count: secretLineCount }} line`,
                other: part`${{ count: secretLineCount }} lines`,
              },
            )})`,
          )}`;

  return (
    <View layout={{ gap: 16 }}>
      {header}
      <GroupedSection separated>
        <FieldRow
          label={m(msg("Name"))}
          placeholder={m(msg("e.g. Stripe production API key"))}
          defaultValue={name}
          disabled={disabled}
          verbatim
          onChange={(text) => {
            props.onActivity();
            setName(text);
            if (serverError !== null) setServerError(null);
          }}
        />
        {nameError === null ? null : <Note tone="danger">{nameError}</Note>}
        <View
          layout={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            paddingLeft: 18,
            paddingRight: 8,
          }}
        >
          <Text fontSize={17} color={theme.foreground}>
            {m(msg("Secret"))}
          </Text>
          {isMultilineVaultSecret(secret) ? null : (
            <Pressable
              disabled={disabled}
              onPress={() => setMultilineMode((value) => !value)}
              layout={{
                minHeight: 44,
                justifyContent: "center",
                paddingLeft: 10,
                paddingRight: 10,
              }}
            >
              <Text fontSize={15} fontWeight="medium" color={theme.primaryText}>
                {isMultiline ? m(msg("Single line")) : m(msg("Multi-line"))}
              </Text>
            </Pressable>
          )}
        </View>
        {isMultiline ? (
          <>
            {!secretVisible ? (
              <View
                layout={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 8,
                  paddingLeft: 18,
                  paddingRight: 8,
                  paddingTop: 6,
                  paddingBottom: 6,
                }}
              >
                <Text fontSize={15} color={theme.muted} numberOfLines={1} layout={{ flex: 1 }}>
                  {secretSummary}
                </Text>
                <Pressable
                  disabled={disabled}
                  onPress={() => setSecretVisible(true)}
                  accessibilityTitle={m(msg("Show secret"))}
                  layout={{
                    minHeight: 44,
                    justifyContent: "center",
                    paddingLeft: 8,
                    paddingRight: 8,
                  }}
                >
                  <Text fontSize={15} fontWeight="medium" color={theme.primaryText}>
                    {m(msg("Show"))}
                  </Text>
                </Pressable>
                <CopyIconButton
                  copied={copiedField === "secret"}
                  label={copiedField === "secret" ? m(msg("Secret copied")) : m(msg("Copy secret"))}
                  disabled={secret.length === 0}
                  onPress={() => copy("secret", secret)}
                />
              </View>
            ) : (
              <View
                layout={{
                  gap: 8,
                  paddingLeft: 18,
                  paddingRight: 18,
                  paddingTop: 6,
                  paddingBottom: 10,
                }}
              >
                <TextInput
                  key={`multiline-${secretRevision}`}
                  placeholder={m(msg("Paste a private key or multi-line secret"))}
                  defaultValue={secret}
                  multiline
                  verbatim
                  onBeforeTextChange={(edit) => (disabled ? edit.text : edit.proposedText)}
                  layout={{ height: 120 }}
                  onTextChanged={(change) => {
                    props.onActivity();
                    setSecret(change.text);
                    if (serverError !== null) setServerError(null);
                  }}
                />
                <View
                  layout={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "flex-end",
                  }}
                >
                  <Pressable
                    onPress={() => {
                      setSecretVisible(false);
                      setSecretRevision((value) => value + 1);
                    }}
                    accessibilityTitle={m(msg("Hide secret"))}
                    layout={{
                      minHeight: 44,
                      justifyContent: "center",
                      paddingLeft: 8,
                      paddingRight: 8,
                    }}
                  >
                    <Text fontSize={15} fontWeight="medium" color={theme.primaryText}>
                      {m(msg("Hide"))}
                    </Text>
                  </Pressable>
                  <CopyIconButton
                    copied={copiedField === "secret"}
                    label={
                      copiedField === "secret" ? m(msg("Secret copied")) : m(msg("Copy secret"))
                    }
                    disabled={secret.length === 0}
                    onPress={() => copy("secret", secret)}
                  />
                </View>
              </View>
            )}
          </>
        ) : (
          <>
            {hasExistingSecret ? (
              <>
                <View
                  layout={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 8,
                    paddingLeft: 18,
                    paddingRight: 8,
                    paddingTop: 6,
                    paddingBottom: 6,
                  }}
                >
                  <Text
                    fontSize={15}
                    color={secretVisible ? theme.foreground : theme.muted}
                    numberOfLines={secretVisible ? 0 : 1}
                    layout={{ flex: 1 }}
                  >
                    {secretVisible ? baseline.secret : "•".repeat(12)}
                  </Text>
                  <Pressable
                    disabled={disabled}
                    onPress={() => setSecretVisible((value) => !value)}
                    accessibilityTitle={
                      secretVisible ? m(msg("Hide secret")) : m(msg("Show secret"))
                    }
                    layout={{
                      minHeight: 44,
                      justifyContent: "center",
                      paddingLeft: 8,
                      paddingRight: 8,
                    }}
                  >
                    <Text fontSize={15} fontWeight="medium" color={theme.primaryText}>
                      {secretVisible ? m(msg("Hide")) : m(msg("Show"))}
                    </Text>
                  </Pressable>
                  <CopyIconButton
                    copied={copiedField === "secret"}
                    label={
                      copiedField === "secret" ? m(msg("Secret copied")) : m(msg("Copy secret"))
                    }
                    onPress={() => copy("secret", baseline.secret)}
                  />
                </View>
              </>
            ) : null}
            <View
              layout={{
                flexDirection: "row",
                alignItems: "center",
                gap: 8,
                paddingLeft: 18,
                paddingRight: 8,
                paddingTop: 6,
                paddingBottom: 6,
              }}
            >
              <View layout={{ flex: 1 }}>
                <SecureTextField
                  key={`secret-${secretRevision}`}
                  placeholder={
                    hasExistingSecret
                      ? m(msg("Saved. Type to replace it."))
                      : m(msg("Secret value"))
                  }
                  editable={!disabled}
                  onChangeText={(text) => {
                    props.onActivity();
                    setSecret(text.length === 0 ? baseline.secret : text);
                    if (serverError !== null) setServerError(null);
                  }}
                />
              </View>
              {hasExistingSecret ? null : (
                <CopyIconButton
                  copied={copiedField === "secret"}
                  label={copiedField === "secret" ? m(msg("Secret copied")) : m(msg("Copy secret"))}
                  disabled={secret.length === 0}
                  onPress={() => copy("secret", secret)}
                />
              )}
            </View>
          </>
        )}
        {secretError === null ? null : <Note tone="danger">{secretError}</Note>}
        <FieldRow
          label={m(msg("Username"))}
          placeholder={m(msg("Optional"))}
          defaultValue={username}
          disabled={disabled}
          verbatim
          onChange={(text) => {
            props.onActivity();
            setUsername(text);
            if (serverError !== null) setServerError(null);
          }}
        />
        {usernameError === null ? null : <Note tone="danger">{usernameError}</Note>}
        {username.length > 0 ? (
          <ActionRow
            icon={copiedField === "username" ? "checkmark" : "doc.on.doc"}
            title={copiedField === "username" ? m(msg("Username copied")) : m(msg("Copy username"))}
            onPress={() => copy("username", username)}
          />
        ) : null}
        <FieldRow
          label={m(msg("URL"))}
          placeholder={m(msg("https://example.com"))}
          defaultValue={url}
          disabled={disabled}
          verbatim
          onChange={(text) => {
            props.onActivity();
            setUrl(text);
            if (serverError !== null) setServerError(null);
          }}
        />
        {urlError === null ? null : <Note tone="danger">{urlError}</Note>}
        {externalUrl !== null ? (
          <ActionRow
            icon="arrow.up.right"
            title={m(msg("Open URL"))}
            onPress={() => openUrl(externalUrl)}
          />
        ) : null}
        <FieldRow
          label={m(msg("Notes"))}
          placeholder={m(msg("Optional context or recovery notes"))}
          defaultValue={notes}
          multiline
          disabled={disabled}
          onChange={(text) => {
            props.onActivity();
            setNotes(text);
            if (serverError !== null) setServerError(null);
          }}
        />
        {notesError === null ? null : <Note tone="danger">{notesError}</Note>}
      </GroupedSection>

      <GroupedSection
        title={m(msg("Projects"))}
        footer={m(
          msg(
            "Agents in selected projects can use this secret without asking. Other projects always require approval.",
          ),
        )}
      >
        {props.projects.length === 0 && unknownProjectIds.length === 0 ? (
          <Note>{m(msg("No projects on this environment yet."))}</Note>
        ) : (
          <>
            {props.projects.map((project) => (
              <ChoiceRow
                key={project.id}
                title={project.title}
                selected={projectIds.includes(project.id)}
                disabled={disabled}
                onPress={() => toggleProject(project.id, !projectIds.includes(project.id))}
              />
            ))}
            {unknownProjectIds.map((projectId) => (
              <ChoiceRow
                key={projectId}
                title={m(msg`Removed project (${{ projectId }})`)}
                selected={projectIds.includes(projectId)}
                disabled={disabled}
                onPress={() => toggleProject(projectId, !projectIds.includes(projectId))}
              />
            ))}
          </>
        )}
      </GroupedSection>

      {serverError !== null ? <Note tone="danger">{serverError}</Note> : null}
      {deleteError !== null ? <Note tone="danger">{deleteError}</Note> : null}

      <View layout={{ flexDirection: "row", alignItems: "center", gap: 8, paddingBottom: 16 }}>
        {props.mode === "edit" && props.initialEntry !== null ? (
          <Button
            label={props.deleting ? m(msg("Deleting…")) : m(msg("Delete"))}
            tone="text"
            disabled={disabled}
            onPress={confirmDelete}
          />
        ) : null}
        <View layout={{ flex: 1 }} />
        {props.mode === "create" || dirty ? (
          <Button
            label={props.mode === "create" ? m(msg("Cancel")) : m(msg("Discard"))}
            disabled={disabled}
            onPress={props.onCancel}
          />
        ) : null}
        <Button
          label={props.saving ? m(msg("Saving…")) : m(msg("Save"))}
          tone="primary"
          disabled={disabled || (props.mode === "edit" && !dirty)}
          onPress={() => void submit()}
        />
      </View>
    </View>
  );
}
