import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import {
  extractVaultUrlHost,
  filterAndSortVaultEntries,
  vaultIdleState,
  vaultLockoutCountdown,
  type VaultEntryDraft,
} from "@t3tools/client-runtime/vault";
import { VAULT_FAILURE_COPY, vaultFailureMessage } from "@t3tools/client-runtime/vault-copy";
import {
  VaultController,
  type VaultApiOutcome,
  type VaultSelection,
} from "@t3tools/client-runtime/vault-controller";
import { AuthProvidersManageScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { msg } from "gt-i18n";
import { useNavigation, type StackNavigationProp } from "nitro-ui-navigation";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Platform } from "nitro-ui-core";
import { Text, TextInput, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { environmentProjects } from "../../state/threads.ts";
import {
  serverEnvironment,
  useEnvironmentScope,
  useEnvironmentScopeDenied,
} from "../../state/server.ts";
import { currentAppState, onAppStateChange } from "../../platform/deviceSignals.ts";
import { ActivityIndicator } from "../../ui/ActivityIndicator.tsx";
import { Button } from "../../ui/Button.tsx";
import { MenuOverlay } from "../../ui/MenuButton.tsx";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { NavigationBar } from "../../ui/NavigationBar.tsx";
import { useTheme } from "../../ui/theme.ts";
import { showAlert } from "../../ui/uikit.ts";
import type { SettingsRoutes } from "../../routes.ts";
import { ListMessage } from "../forge/ForgeUI.tsx";
import { Note, SettingsPage, ValueRow } from "../settings/controls.tsx";
import { VaultEntryEditor } from "./VaultEntryEditor.tsx";
import { VaultChangePinView, VaultCreatePinView, VaultUnlockView } from "./VaultPinViews.tsx";
import { useVaultEnvironments } from "./useVaultEnvironments.ts";

async function settle<T, E>(result: Promise<AtomCommandResult<T, E>>): Promise<VaultApiOutcome<T>> {
  const settled = await result;
  if (settled._tag === "Success") return { kind: "ok", value: settled.value };
  if (isAtomCommandInterrupted(settled)) return { kind: "interrupted" };
  return { kind: "error", error: squashAtomCommandFailure(settled) };
}

function subscribeAppState(onChange: () => void): () => void {
  return onAppStateChange(() => onChange());
}

function readAppActive(): boolean {
  return currentAppState() === "active";
}

function useAppActive(): boolean {
  return useSyncExternalStore(subscribeAppState, readAppActive);
}

function VaultStatusMessage(props: {
  readonly icon: string;
  readonly title: string;
  readonly detail: string;
  readonly actionLabel?: string;
  readonly onAction?: () => void;
}) {
  return (
    <ListMessage
      icon={props.icon}
      title={props.title}
      detail={props.detail}
      {...(props.actionLabel === undefined ? {} : { actionLabel: props.actionLabel })}
      {...(props.onAction === undefined ? {} : { onAction: props.onAction })}
    />
  );
}

function VaultEnvironmentView(props: {
  readonly environment: { readonly environmentId: EnvironmentId; readonly label: string };
  readonly environments: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly label: string;
  }>;
  readonly onSwitch: (environmentId: EnvironmentId) => void;
}) {
  const { environmentId } = props.environment;
  const m = useMessages();
  const theme = useTheme();
  const navigation = useNavigation<StackNavigationProp<SettingsRoutes>>();
  const permissionDenied = useEnvironmentScopeDenied(environmentId, AuthProvidersManageScope);
  const canAccess = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const allProjects = useAtomValue(environmentProjects.projectsAtom);
  const projects = allProjects
    .filter((project) => project.environmentId === environmentId)
    .map((project) => ({ id: project.id, title: project.title }));

  const [controller] = useState(
    () =>
      new VaultController(
        {
          status: () =>
            settle(
              runAtomCommand(
                appAtomRegistry,
                serverEnvironment.vaultStatus,
                { environmentId, input: {} },
                { reportFailure: false },
              ),
            ),
          createPin: (pin) =>
            settle(
              runAtomCommand(
                appAtomRegistry,
                serverEnvironment.vaultCreatePin,
                { environmentId, input: { pin } },
                { reportFailure: false },
              ),
            ),
          unlock: (pin) =>
            settle(
              runAtomCommand(
                appAtomRegistry,
                serverEnvironment.vaultUnlock,
                { environmentId, input: { pin } },
                { reportFailure: false },
              ),
            ),
          lock: (token) =>
            settle(
              runAtomCommand(
                appAtomRegistry,
                serverEnvironment.vaultLock,
                { environmentId, input: { token } },
                { reportFailure: false },
              ),
            ),
          touch: (token) =>
            settle(
              runAtomCommand(
                appAtomRegistry,
                serverEnvironment.vaultTouch,
                { environmentId, input: { token } },
                { reportFailure: false },
              ),
            ),
          changePin: (token, currentPin, newPin) =>
            settle(
              runAtomCommand(
                appAtomRegistry,
                serverEnvironment.vaultChangePin,
                { environmentId, input: { token, currentPin, newPin } },
                { reportFailure: false },
              ),
            ),
          list: (token) =>
            settle(
              runAtomCommand(
                appAtomRegistry,
                serverEnvironment.vaultList,
                { environmentId, input: { token } },
                { reportFailure: false },
              ),
            ),
          get: (token, id) =>
            settle(
              runAtomCommand(
                appAtomRegistry,
                serverEnvironment.vaultGet,
                { environmentId, input: { token, id } },
                { reportFailure: false },
              ),
            ),
          add: (token, draft) =>
            settle(
              runAtomCommand(
                appAtomRegistry,
                serverEnvironment.vaultAdd,
                { environmentId, input: { token, ...draft } },
                { reportFailure: false },
              ),
            ),
          edit: (token, id, draft) =>
            settle(
              runAtomCommand(
                appAtomRegistry,
                serverEnvironment.vaultEdit,
                { environmentId, input: { token, id, ...draft } },
                { reportFailure: false },
              ),
            ),
          delete: (token, id) =>
            settle(
              runAtomCommand(
                appAtomRegistry,
                serverEnvironment.vaultDelete,
                { environmentId, input: { token, id } },
                { reportFailure: false },
              ),
            ),
        },
        Date.now,
      ),
  );
  const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const {
    status,
    statusLoading,
    statusError: statusFailure,
    unauthorized,
    session,
    idleDeadlineMs,
    nowMs,
    pinPending,
    pinFailure,
    attemptsLeft,
    lockedUntil,
    entries,
    listLoading,
    listError: listFailure,
    selection,
    activeEntry,
    entryLoading,
    entryLoadError: entryLoadFailure,
    entryVersion,
    saving,
    deleting,
  } = snapshot;

  const [search, setSearch] = useState("");
  const [searchReset, setSearchReset] = useState(0);
  const [editorDirty, setEditorDirty] = useState(false);
  const [changePinOpen, setChangePinOpen] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const statusError = statusFailure === null ? null : vaultFailureMessage(statusFailure, m);
  const listError = listFailure === null ? null : vaultFailureMessage(listFailure, m);
  const entryLoadError =
    entryLoadFailure === null ? null : vaultFailureMessage(entryLoadFailure, m);
  const pinError = pinFailure === null ? null : vaultFailureMessage(pinFailure, m);
  const projectNames = new Map<ProjectId, string>(
    projects.map((project) => [project.id, project.title]),
  );
  const lockout = vaultLockoutCountdown(lockedUntil, nowMs);
  const idle = vaultIdleState(idleDeadlineMs, nowMs);
  const entryOpen = session !== null && selection.kind !== "none";

  useEffect(() => {
    controller.reopen();
    return () => {
      controller.dispose();
    };
  }, [controller]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
    };
  }, []);

  useEffect(() => {
    return onAppStateChange((state) => {
      if (state === "active") controller.onForeground();
    });
  }, [controller]);

  useEffect(() => {
    if (permissionDenied || !canAccess) return;
    void controller.loadStatus();
  }, [canAccess, controller, permissionDenied]);

  useEffect(() => {
    if (session === null && !lockout.locked) return;
    const interval = setInterval(() => {
      controller.tick();
    }, 1000);
    return () => clearInterval(interval);
  }, [controller, lockout.locked, session]);

  // Back from an open secret returns to the list. Leaving the screen would relock the vault.
  useEffect(() => {
    if (!entryOpen) return;
    return navigation.addListener("beforeRemove", (event) => {
      const action = event.data.action;
      const closed = Platform.OS === "ios" && action.type === "POP";
      const toList = !closed && (action.type === "POP" || action.type === "GO_BACK");
      if (!editorDirty) {
        if (!toList) return;
        event.preventDefault();
        controller.select({ kind: "none" });
        return;
      }
      if (!closed) event.preventDefault();
      void showAlert(
        m(msg("Discard unsaved changes?")),
        m(msg("Leaving this secret discards your unsaved edits.")),
        [
          { title: m(msg("Keep editing")), style: "cancel" },
          { title: m(msg("Discard")), style: "destructive" },
        ],
      ).then((choice) => {
        if (choice === 1) {
          setEditorDirty(false);
          if (toList) controller.select({ kind: "none" });
          else if (!closed) navigation.dispatch(action);
        } else if (closed) {
          navigation.push("Vault");
        }
      });
    });
  }, [controller, editorDirty, entryOpen, navigation, m]);

  const openChangePin = () => {
    controller.recordActivity();
    setChangePinOpen(true);
  };

  const applySelection = (next: VaultSelection) => {
    controller.recordActivity();
    setEditorDirty(false);
    controller.select(next);
  };

  const requestSelection = (next: VaultSelection) => {
    if (
      next.kind === selection.kind &&
      (next.kind !== "edit" || (selection.kind === "edit" && next.id === selection.id))
    ) {
      return;
    }
    if (session !== null && editorDirty) {
      void showAlert(
        m(msg("Discard unsaved changes?")),
        m(msg("Leaving this secret discards your unsaved edits.")),
        [
          { title: m(msg("Keep editing")), style: "cancel" },
          { title: m(msg("Discard")), style: "destructive" },
        ],
      ).then((choice) => {
        if (choice === 1) applySelection(next);
      });
      return;
    }
    applySelection(next);
  };

  const requestLock = () => {
    if (session !== null && editorDirty) {
      void showAlert(
        m(msg("Discard unsaved changes?")),
        m(msg("Locking the vault discards your unsaved edits.")),
        [
          { title: m(msg("Keep editing")), style: "cancel" },
          { title: m(msg("Discard")), style: "destructive" },
        ],
      ).then((choice) => {
        if (choice !== 1) return;
        setEditorDirty(false);
        controller.lockNow();
      });
      return;
    }
    controller.lockNow();
  };

  const requestSwitch = (nextId: EnvironmentId) => {
    if (nextId === environmentId) return;
    if (session !== null && editorDirty) {
      void showAlert(
        m(msg("Switch environment?")),
        m(msg("Switching environments locks this vault and discards your unsaved edits.")),
        [
          { title: m(msg("Keep editing")), style: "cancel" },
          { title: m(msg("Switch")), style: "destructive" },
        ],
      ).then((choice) => {
        if (choice === 1) props.onSwitch(nextId);
      });
      return;
    }
    props.onSwitch(nextId);
  };

  const handleChangePin = async (
    currentPin: string,
    newPin: string,
  ): Promise<{ readonly ok: boolean; readonly error?: string; readonly attemptsLeft?: number }> => {
    const result = await controller.changePin(currentPin, newPin);
    if (result.ok) return { ok: true };
    return {
      ok: false,
      ...(result.attemptsLeft === undefined ? {} : { attemptsLeft: result.attemptsLeft }),
      ...(result.failure === undefined ? {} : { error: vaultFailureMessage(result.failure, m) }),
    };
  };

  const handleSave = async (draft: VaultEntryDraft) => {
    const result = await controller.save(draft);
    if (result.ok) {
      setEditorDirty(false);
      return { ok: true };
    }
    return { ok: false, ...(result.failure === undefined ? {} : { failure: result.failure }) };
  };

  const handleDelete = async (): Promise<string | null> => {
    const failure = await controller.deleteEntry();
    if (failure === null) {
      if (controller.getSnapshot().selection.kind === "none") setEditorDirty(false);
      return null;
    }
    return vaultFailureMessage(failure, m);
  };

  const idleWarning =
    idle.warning && session !== null ? (
      <View
        layout={{
          gap: 8,
          padding: 12,
          borderWidth: 1,
        }}
        style={{
          background: theme.warningBackground,
          borderColor: theme.warningBorder,
          cornerRadius: 14,
        }}
      >
        <Text fontSize={14} color={theme.warningForeground} numberOfLines={0}>
          {editorDirty
            ? m(msg`Vault locks in ${{ time: idle.label }}. Unsaved changes will be lost.`)
            : m(msg`Vault locks in ${{ time: idle.label }} due to inactivity.`)}
        </Text>
        <View layout={{ flexDirection: "row" }}>
          <Button
            compact
            label={m(msg("Stay unlocked"))}
            onPress={() => controller.keepUnlocked()}
          />
        </View>
      </View>
    ) : null;

  const filteredEntries = filterAndSortVaultEntries(entries, search);

  const body = (() => {
    if (permissionDenied || unauthorized) {
      return (
        <VaultStatusMessage
          icon="exclamationmark.shield"
          title={m(msg("No permission"))}
          detail={m(
            msg("This session cannot manage providers or access the vault on this environment."),
          )}
        />
      );
    }
    if (statusLoading || !canAccess) {
      return (
        <View layout={{ alignItems: "center", gap: 10, paddingTop: 48 }}>
          <ActivityIndicator />
          <Text fontSize={14} color={theme.muted}>
            {m(msg("Checking vault…"))}
          </Text>
        </View>
      );
    }
    if (statusError !== null || status === null) {
      return (
        <VaultStatusMessage
          icon="exclamationmark.triangle"
          title={m(msg("Could not open vault"))}
          detail={statusError ?? m(msg("The server could not report the vault status."))}
          actionLabel={m(msg("Try again"))}
          onAction={() => void controller.loadStatus()}
        />
      );
    }
    if (status.availability !== "ready") {
      const copy =
        status.availability === "missing_cli"
          ? {
              icon: "key",
              title: m(msg("KeePassXC is not installed")),
              detail: m(VAULT_FAILURE_COPY.missing_cli),
            }
          : status.availability === "key_missing"
            ? {
                icon: "exclamationmark.triangle",
                title: m(msg("Vault key file is missing")),
                detail: m(
                  msg(
                    "The vault database exists, but its key file is missing. Restore the key file from your backup before trying again.",
                  ),
                ),
              }
            : {
                icon: "exclamationmark.triangle",
                title: m(msg("Vault file is missing")),
                detail: m(
                  msg(
                    "The vault key exists, but the vault database file is missing. Restore vault.kdbx from your backup before trying again.",
                  ),
                ),
              };
      return (
        <VaultStatusMessage
          icon={copy.icon}
          title={copy.title}
          detail={copy.detail}
          actionLabel={m(msg("Check again"))}
          onAction={() => void controller.loadStatus()}
        />
      );
    }
    if (session === null) {
      return !status.pinSet ? (
        <VaultCreatePinView
          pending={pinPending}
          error={pinError}
          onClearError={() => controller.clearPinFailure()}
          onSubmit={(pin) => void controller.createPin(pin)}
        />
      ) : (
        <VaultUnlockView
          pending={pinPending}
          error={pinError}
          attemptsLeft={attemptsLeft}
          lockedUntil={lockedUntil}
          nowMs={nowMs}
          onClearError={() => controller.clearPinFailure()}
          onSubmit={(pin) => controller.unlock(pin)}
        />
      );
    }
    if (changePinOpen) {
      return (
        <VaultChangePinView onSubmit={handleChangePin} onCancel={() => setChangePinOpen(false)} />
      );
    }
    if (selection.kind === "none") {
      return (
        <View layout={{ gap: 14 }}>
          {idleWarning}
          <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <View
              layout={{
                flex: 1,
                height: 44,
                justifyContent: "center",
                paddingLeft: 12,
                paddingRight: 12,
              }}
              style={{ background: theme.groupedCard, cornerRadius: 12 }}
            >
              <TextInput
                key={`vault-search-${searchReset}`}
                placeholder={m(msg("Search secrets"))}
                verbatim
                layout={{ height: 44 }}
                onTextChanged={(change) => {
                  controller.recordActivity();
                  setSearch(change.text);
                }}
              />
            </View>
            <Button
              compact
              label={m(msg("Add"))}
              onPress={() => requestSelection({ kind: "create" })}
            />
          </View>
          {listLoading ? (
            <View layout={{ alignItems: "center", paddingTop: 40 }}>
              <ActivityIndicator />
              <Text fontSize={14} color={theme.muted} layout={{ marginTop: 8 }}>
                {m(msg("Loading secrets…"))}
              </Text>
            </View>
          ) : listError !== null ? (
            <View layout={{ gap: 12 }}>
              <Note tone="danger">{listError}</Note>
              <View layout={{ flexDirection: "row", paddingLeft: 4 }}>
                <Button
                  compact
                  label={m(msg("Try again"))}
                  onPress={() => void controller.loadEntries()}
                />
              </View>
            </View>
          ) : entries.length === 0 ? (
            <ListMessage
              icon="key"
              title={m(msg("No secrets yet"))}
              detail={m(
                msg("Store API keys, passwords, and private keys for agents in your projects."),
              )}
              actionLabel={m(msg("Add secret"))}
              onAction={() => requestSelection({ kind: "create" })}
            />
          ) : filteredEntries.length === 0 && search.trim().length > 0 ? (
            <ListMessage
              icon="magnifyingglass"
              title={m(msg("No secrets match your search."))}
              actionLabel={m(msg("Clear search"))}
              onAction={() => {
                setSearch("");
                setSearchReset((value) => value + 1);
              }}
            />
          ) : (
            <GroupedSection>
              {filteredEntries.map((entry) => {
                const host = extractVaultUrlHost(entry.url);
                const secondary = [entry.username.trim(), host].filter(Boolean).join(" · ");
                const projectsLabel = entry.projectIds
                  .map((id) => projectNames.get(id) ?? id)
                  .join(" · ");
                return (
                  <GroupedRow
                    key={entry.id}
                    title={entry.name}
                    {...(secondary === "" ? {} : { subtitle: secondary })}
                    {...(projectsLabel === "" ? {} : { detail: projectsLabel })}
                    chevron
                    onPress={() => requestSelection({ kind: "edit", id: entry.id })}
                  />
                );
              })}
            </GroupedSection>
          )}
        </View>
      );
    }
    return (
      <View layout={{ gap: 14 }}>
        {idleWarning}
        <VaultEntryEditor
          key={
            selection.kind === "create"
              ? `create-${entryVersion}`
              : `edit-${selection.id}-${entryVersion}`
          }
          mode={selection.kind}
          initialEntry={selection.kind === "edit" ? activeEntry : null}
          loading={selection.kind === "edit" && entryLoading}
          loadError={selection.kind === "edit" ? entryLoadError : null}
          projects={projects}
          saving={saving}
          deleting={deleting}
          onDirtyChange={setEditorDirty}
          onActivity={controller.recordActivity}
          onSave={handleSave}
          onDelete={handleDelete}
          onCancel={() => {
            if (selection.kind === "create") {
              applySelection({ kind: "none" });
            } else {
              controller.resetEntryEditor();
              setEditorDirty(false);
            }
          }}
          onRetryLoad={() => {
            if (selection.kind === "edit") {
              setEditorDirty(false);
              void controller.retryLoadEntry();
            }
          }}
          onBack={() => requestSelection({ kind: "none" })}
        />
      </View>
    );
  })();

  return (
    <View layout={{ flex: 1 }}>
      <NavigationBar
        itemStyle="standard"
        title={{ text: m(msg("Vault")) }}
        menu={
          session !== null && !changePinOpen
            ? {
                title: m(msg("Vault options")),
                items: [
                  {
                    id: "lock",
                    title: m(msg("Lock now")),
                    icon: "lock",
                    onPress: requestLock,
                  },
                  {
                    id: "change-pin",
                    title: m(msg("Change PIN")),
                    icon: "checkmark.shield",
                    onPress: openChangePin,
                  },
                ],
              }
            : undefined
        }
      />
      <SettingsPage lazy>
        {props.environments.length > 1 ? (
          <GroupedSection>
            <ValueRow
              label={m(msg("Environment"))}
              value={props.environment.label}
              chevron="down"
              menu={
                <MenuOverlay
                  items={props.environments.map((env) => ({
                    id: env.environmentId,
                    title: env.label,
                    group: "vault-env",
                    on: env.environmentId === environmentId,
                  }))}
                  onSelect={(id) => requestSwitch(id as EnvironmentId)}
                />
              }
            />
          </GroupedSection>
        ) : null}
        {body}
      </SettingsPage>
    </View>
  );
}

export function VaultScreen() {
  const m = useMessages();
  const theme = useTheme();
  const { connected, environments } = useVaultEnvironments();
  const active = useAppActive();
  const [selectedEnvId, setSelectedEnvId] = useState<EnvironmentId | null>(null);
  const activeEnvironment =
    environments.find((env) => env.environmentId === selectedEnvId) ?? environments[0] ?? null;

  let content;
  if (activeEnvironment !== null) {
    content = (
      <VaultEnvironmentView
        key={activeEnvironment.environmentId}
        environment={activeEnvironment}
        environments={environments}
        onSwitch={setSelectedEnvId}
      />
    );
  } else {
    content = (
      <View layout={{ flex: 1 }}>
        <NavigationBar itemStyle="standard" title={{ text: m(msg("Vault")) }} />
        <SettingsPage>
          {connected.length === 0 ? (
            <VaultStatusMessage
              icon="wifi.slash"
              title={m(msg("Environment disconnected"))}
              detail={m(msg("Connect to an environment with vault support to open your secrets."))}
            />
          ) : (
            <VaultStatusMessage
              icon="exclamationmark.shield"
              title={m(msg("No permission"))}
              detail={m(
                msg(
                  "This session cannot manage providers or access the vault on this environment.",
                ),
              )}
            />
          )}
        </SettingsPage>
      </View>
    );
  }

  return (
    <View layout={{ flex: 1 }}>
      {content}
      {!active ? (
        <View
          layout={{
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            alignItems: "center",
            justifyContent: "center",
            gap: 10,
          }}
          style={{ background: theme.screen }}
        >
          <Text fontSize={28} color={theme.foreground}>
            🔒
          </Text>
          <Text fontSize={18} fontWeight="semibold" color={theme.foreground}>
            {m(msg("Vault"))}
          </Text>
        </View>
      ) : null}
    </View>
  );
}
