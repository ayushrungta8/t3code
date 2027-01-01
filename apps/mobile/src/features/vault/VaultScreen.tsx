import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import {
  vaultIdleState,
  vaultLockoutCountdown,
  type VaultEntryDraft,
} from "@t3tools/client-runtime/vault";
import {
  VaultController,
  type VaultApiOutcome,
  type VaultChangePinResult,
  type VaultSelection,
} from "@t3tools/client-runtime/vault-controller";
import { VAULT_FAILURE_COPY, vaultFailureMessage } from "@t3tools/client-runtime/vault-copy";
import { AuthProvidersManageScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { useNavigation, usePreventRemove } from "@react-navigation/native";
import { T, useGT, useMessages } from "gt-react-native";
import { useEffect, useState, useSyncExternalStore } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { Notice } from "../../components/ui/Notice";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { subscribeAppActive, useAppActive } from "../../lib/appState";
import { useProjects } from "../../state/entities";
import { useEnvironmentScope, useEnvironmentScopeDenied } from "../../state/session";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { SettingsSelectRow } from "../settings/components/SettingsSelectRow";
import { VaultEntryEditor, type VaultProjectOption } from "./VaultEntryEditor";
import { VaultEntryList } from "./VaultEntryList";
import { VaultChangePinSheet, VaultCreatePinView, VaultUnlockView } from "./VaultPinViews";
import { useVaultEnvironments } from "./useVaultEnvironments";

async function settle<T, E>(result: Promise<AtomCommandResult<T, E>>): Promise<VaultApiOutcome<T>> {
  const settled = await result;
  if (settled._tag === "Success") return { kind: "ok", value: settled.value };
  if (isAtomCommandInterrupted(settled)) return { kind: "interrupted" };
  return { kind: "error", error: squashAtomCommandFailure(settled) };
}

function VaultStatusMessage(props: {
  readonly icon: AppSymbolName;
  readonly title: string;
  readonly detail: string;
  readonly retryLabel?: string;
  readonly onRetry?: () => void;
}) {
  return (
    <View className="items-center gap-3 px-4 py-10">
      <View className="size-12 items-center justify-center rounded-2xl border border-border bg-card">
        <SymbolView name={props.icon} size={22} tintColorClassName="accent-icon-muted" />
      </View>
      <Text textRole="headline" className="text-center font-t3-bold text-foreground">
        {props.title}
      </Text>
      <Text textRole="body" className="text-center text-foreground-muted">
        {props.detail}
      </Text>
      {props.onRetry && props.retryLabel ? (
        <Button label={props.retryLabel} tone="secondary" size="compact" onPress={props.onRetry} />
      ) : null}
    </View>
  );
}

function VaultEnvironmentView(props: {
  readonly environmentId: EnvironmentId;
  readonly environments: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly label: string;
  }>;
  readonly onSwitch: (environmentId: EnvironmentId) => void;
}) {
  const { environmentId } = props;
  const gt = useGT();
  const m = useMessages();
  const insets = useSafeAreaInsets();
  const navigation = useNavigation();
  const permissionDenied = useEnvironmentScopeDenied(environmentId, AuthProvidersManageScope);
  const canAccess = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const allProjects = useProjects();
  const projects: ReadonlyArray<VaultProjectOption> = allProjects
    .filter((project) => project.environmentId === environmentId)
    .map((project) => ({ id: project.id, title: project.title }));

  const vaultStatus = useAtomCommand(serverEnvironment.vaultStatus, {
    label: "vault status",
    reportFailure: false,
  });
  const vaultCreatePin = useAtomCommand(serverEnvironment.vaultCreatePin, {
    label: "vault create pin",
    reportFailure: false,
  });
  const vaultUnlock = useAtomCommand(serverEnvironment.vaultUnlock, {
    label: "vault unlock",
    reportFailure: false,
  });
  const vaultLock = useAtomCommand(serverEnvironment.vaultLock, {
    label: "vault lock",
    reportFailure: false,
  });
  const vaultTouch = useAtomCommand(serverEnvironment.vaultTouch, {
    label: "vault touch",
    reportFailure: false,
  });
  const vaultChangePin = useAtomCommand(serverEnvironment.vaultChangePin, {
    label: "vault change pin",
    reportFailure: false,
  });
  const vaultList = useAtomCommand(serverEnvironment.vaultList, {
    label: "vault list",
    reportFailure: false,
  });
  const vaultGet = useAtomCommand(serverEnvironment.vaultGet, {
    label: "vault get",
    reportFailure: false,
  });
  const vaultAdd = useAtomCommand(serverEnvironment.vaultAdd, {
    label: "vault add",
    reportFailure: false,
  });
  const vaultEdit = useAtomCommand(serverEnvironment.vaultEdit, {
    label: "vault edit",
    reportFailure: false,
  });
  const vaultDelete = useAtomCommand(serverEnvironment.vaultDelete, {
    label: "vault delete",
    reportFailure: false,
  });

  const [controller] = useState(
    () =>
      new VaultController(
        {
          status: () => settle(vaultStatus({ environmentId, input: {} })),
          createPin: (pin) => settle(vaultCreatePin({ environmentId, input: { pin } })),
          unlock: (pin) => settle(vaultUnlock({ environmentId, input: { pin } })),
          lock: (token) => settle(vaultLock({ environmentId, input: { token } })),
          touch: (token) => settle(vaultTouch({ environmentId, input: { token } })),
          changePin: (token, currentPin, newPin) =>
            settle(vaultChangePin({ environmentId, input: { token, currentPin, newPin } })),
          list: (token) => settle(vaultList({ environmentId, input: { token } })),
          get: (token, id) => settle(vaultGet({ environmentId, input: { token, id } })),
          add: (token, draft) => settle(vaultAdd({ environmentId, input: { token, ...draft } })),
          edit: (token, id, draft) =>
            settle(vaultEdit({ environmentId, input: { token, id, ...draft } })),
          delete: (token, id) => settle(vaultDelete({ environmentId, input: { token, id } })),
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
  const [editorDirty, setEditorDirty] = useState(false);
  const [changePinOpen, setChangePinOpen] = useState(false);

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

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- disposes the controller and clears its token when the environment view unmounts
  useEffect(() => {
    controller.reopen();
    return () => {
      controller.dispose();
    };
  }, [controller]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- checks idle expiry when the app returns to the foreground
  useEffect(() => {
    return subscribeAppActive(() => controller.onForeground());
  }, [controller]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches vault status when the view mounts or permissions arrive
  useEffect(() => {
    if (permissionDenied || !canAccess) return;
    void controller.loadStatus();
  }, [canAccess, controller, permissionDenied]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- ticks the idle and lockout countdown while unlocked or locked out
  useEffect(() => {
    if (session === null && !lockout.locked) return;
    const interval = setInterval(() => {
      controller.tick();
    }, 1000);
    return () => clearInterval(interval);
  }, [controller, lockout.locked, session]);

  const changeSearch = (value: string) => {
    controller.recordActivity();
    setSearch(value);
  };

  const openChangePin = () => {
    controller.recordActivity();
    setChangePinOpen(true);
  };

  const applySelection = (next: VaultSelection) => {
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
      Dialog.alert(
        gt`Discard unsaved changes?`,
        gt`Leaving this secret discards your unsaved edits.`,
        [
          { text: gt`Keep editing`, style: "cancel" },
          {
            text: gt`Discard`,
            style: "destructive",
            onPress: () => applySelection(next),
          },
        ],
        { cancelable: true },
      );
      return;
    }
    applySelection(next);
  };

  // Back from an open secret returns to the list. Leaving the screen would relock the vault.
  usePreventRemove(entryOpen, ({ data }) => {
    if (data.action.type === "GO_BACK" || data.action.type === "POP") {
      requestSelection({ kind: "none" });
      return;
    }
    if (!editorDirty) {
      navigation.dispatch(data.action);
      return;
    }
    Dialog.alert(
      gt`Discard unsaved changes?`,
      gt`Leaving this secret discards your unsaved edits.`,
      [
        { text: gt`Keep editing`, style: "cancel" },
        {
          text: gt`Discard`,
          style: "destructive",
          onPress: () => navigation.dispatch(data.action),
        },
      ],
      { cancelable: true },
    );
  });

  const requestLock = () => {
    if (session !== null && editorDirty) {
      Dialog.alert(
        gt`Discard unsaved changes?`,
        gt`Locking the vault discards your unsaved edits.`,
        [
          { text: gt`Keep editing`, style: "cancel" },
          {
            text: gt`Discard`,
            style: "destructive",
            onPress: () => {
              setEditorDirty(false);
              controller.lockNow();
            },
          },
        ],
        { cancelable: true },
      );
      return;
    }
    controller.lockNow();
  };

  const requestSwitch = (nextId: EnvironmentId) => {
    if (nextId === environmentId) return;
    if (session !== null && editorDirty) {
      Dialog.alert(
        gt`Switch environment?`,
        gt`Switching environments locks this vault and discards your unsaved edits.`,
        [
          { text: gt`Keep editing`, style: "cancel" },
          {
            text: gt`Switch`,
            style: "destructive",
            onPress: () => props.onSwitch(nextId),
          },
        ],
        { cancelable: true },
      );
      return;
    }
    props.onSwitch(nextId);
  };

  const handleChangePin = async (
    currentPin: string,
    newPin: string,
  ): Promise<{ readonly ok: boolean; readonly error?: string; readonly attemptsLeft?: number }> => {
    const result: VaultChangePinResult = await controller.changePin(currentPin, newPin);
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

  const headerMenus =
    session !== null
      ? [
          {
            title: gt`Vault options`,
            icon: "ellipsis" as const,
            items: [
              {
                id: "lock",
                title: gt`Lock now`,
                icon: "lock",
                onPress: requestLock,
              },
              {
                id: "change-pin",
                title: gt`Change PIN`,
                icon: "checkmark.shield",
                onPress: openChangePin,
              },
            ],
          },
        ]
      : undefined;

  const idleWarning =
    idle.warning && session !== null ? (
      <View className="gap-2">
        <Notice
          tone="warning"
          message={
            editorDirty
              ? gt`Vault locks in ${{ time: idle.label }}. Unsaved changes will be lost.`
              : gt`Vault locks in ${{ time: idle.label }} due to inactivity.`
          }
        />
        <View className="self-start">
          <Button
            label={gt`Stay unlocked`}
            tone="secondary"
            size="compact"
            onPress={() => controller.keepUnlocked()}
          />
        </View>
      </View>
    ) : null;

  const body = (() => {
    if (permissionDenied || unauthorized) {
      return (
        <VaultStatusMessage
          icon="exclamationmark.shield"
          title={gt`No permission`}
          detail={gt`This session cannot manage providers or access the vault on this environment.`}
        />
      );
    }
    if (statusLoading || !canAccess) {
      return (
        <View className="flex-row items-center justify-center gap-2 py-12">
          <AppActivityIndicator />
          <Text textRole="footnote" className="text-foreground-muted">
            <T>Checking vault…</T>
          </Text>
        </View>
      );
    }
    if (statusError !== null || status === null) {
      return (
        <VaultStatusMessage
          icon="exclamationmark.triangle"
          title={gt`Could not open vault`}
          detail={statusError ?? gt`The server could not report the vault status.`}
          retryLabel={gt`Try again`}
          onRetry={() => void controller.loadStatus()}
        />
      );
    }
    if (status.availability !== "ready") {
      const copy =
        status.availability === "missing_cli"
          ? {
              icon: "key" as const,
              title: gt`KeePassXC is not installed`,
              detail: m(VAULT_FAILURE_COPY.missing_cli),
            }
          : status.availability === "key_missing"
            ? {
                icon: "exclamationmark.triangle" as const,
                title: gt`Vault key file is missing`,
                detail: gt`The vault database exists, but its key file is missing. Restore the key file from your backup before trying again.`,
              }
            : {
                icon: "exclamationmark.triangle" as const,
                title: gt`Vault file is missing`,
                detail: gt`The vault key exists, but the vault database file is missing. Restore vault.kdbx from your backup before trying again.`,
              };
      return (
        <VaultStatusMessage
          icon={copy.icon}
          title={copy.title}
          detail={copy.detail}
          retryLabel={gt`Check again`}
          onRetry={() => void controller.loadStatus()}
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
    if (selection.kind === "none") {
      return (
        <View className="gap-4">
          {idleWarning}
          <VaultEntryList
            entries={entries}
            loading={listLoading}
            error={listError}
            search={search}
            projectNames={projectNames}
            onSearchChange={changeSearch}
            onSelect={(id) => requestSelection({ kind: "edit", id })}
            onAdd={() => requestSelection({ kind: "create" })}
            onRetry={() => void controller.loadEntries()}
          />
        </View>
      );
    }
    return (
      <View className="gap-4">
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
    <SettingsScreen title={gt`Vault`} menus={headerMenus} guardBack={entryOpen}>
      <ScrollView
        onTouchStart={controller.recordActivity}
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        automaticallyAdjustKeyboardInsets
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-5 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        {props.environments.length > 1 ? (
          <SettingsSelectRow
            label={gt`Environment`}
            value={
              props.environments.find((env) => env.environmentId === environmentId)?.label ?? ""
            }
            actions={props.environments.map((env) => ({
              id: env.environmentId,
              title: env.environmentId === environmentId ? `✓ ${env.label}` : env.label,
            }))}
            onSelect={(id) => requestSwitch(id as EnvironmentId)}
          />
        ) : null}
        {body}
      </ScrollView>
      <VaultChangePinSheet
        open={changePinOpen && session !== null}
        onClose={() => setChangePinOpen(false)}
        onSubmit={handleChangePin}
      />
    </SettingsScreen>
  );
}

export function VaultScreen() {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const { isReady, connected, environments } = useVaultEnvironments();
  const active = useAppActive();
  const [selectedEnvId, setSelectedEnvId] = useState<EnvironmentId | null>(null);
  const environmentOptions = environments.map((env) => ({
    environmentId: env.environmentId,
    label: env.label,
  }));
  const activeEnvironment =
    environmentOptions.find((env) => env.environmentId === selectedEnvId) ??
    environmentOptions[0] ??
    null;

  let content;
  if (activeEnvironment !== null) {
    content = (
      <VaultEnvironmentView
        key={activeEnvironment.environmentId}
        environmentId={activeEnvironment.environmentId}
        environments={environmentOptions}
        onSwitch={setSelectedEnvId}
      />
    );
  } else {
    let status;
    if (!isReady) {
      status = (
        <View className="flex-row items-center justify-center gap-2 py-12">
          <AppActivityIndicator />
          <Text textRole="footnote" className="text-foreground-muted">
            <T>Checking vault…</T>
          </Text>
        </View>
      );
    } else if (connected.length === 0) {
      status = (
        <VaultStatusMessage
          icon="wifi.slash"
          title={gt`Environment disconnected`}
          detail={gt`Connect to an environment with vault support to open your secrets.`}
        />
      );
    } else {
      status = (
        <VaultStatusMessage
          icon="exclamationmark.shield"
          title={gt`No permission`}
          detail={gt`This session cannot manage providers or access the vault on this environment.`}
        />
      );
    }
    content = (
      <SettingsScreen title={gt`Vault`}>
        <ScrollView
          contentInsetAdjustmentBehavior="automatic"
          showsVerticalScrollIndicator={false}
          className="flex-1"
          contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
        >
          <View className="px-5 pt-4">{status}</View>
        </ScrollView>
      </SettingsScreen>
    );
  }

  return (
    <View className="flex-1 bg-screen">
      {content}
      {!active ? (
        <View className="absolute inset-0 z-50 items-center justify-center gap-3 bg-screen">
          <SymbolView name="lock" size={28} tintColorClassName="accent-foreground" />
          <Text textRole="headline" className="font-t3-bold text-foreground">
            <T>Vault</T>
          </Text>
        </View>
      ) : null}
    </View>
  );
}
