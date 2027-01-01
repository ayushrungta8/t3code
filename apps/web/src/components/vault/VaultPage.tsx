import { useAtomValue } from "@effect/atom-react";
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
  type VaultFailure,
} from "@t3tools/client-runtime/vault-controller";
import { AuthProvidersManageScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { VaultEntryId } from "@t3tools/contracts/vault";
import { T, Var, useGT, useMessages } from "gt-react";
import {
  KeyRoundIcon,
  LockIcon,
  MoreHorizontalIcon,
  PlusIcon,
  ShieldCheckIcon,
} from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import { isElectron } from "../../env";
import { cn } from "../../lib/utils";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { useProjects } from "../../state/entities";
import { useEnvironments, usePrimaryEnvironmentId } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScopeDenied } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "../WorkspaceBreadcrumb";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { Alert, AlertAction, AlertDescription } from "../ui/alert";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../ui/empty";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SidebarInset } from "../ui/sidebar";
import { VaultChangePinDialog, type ChangePinResult } from "./VaultChangePinDialog";
import {
  VaultEntryEditor,
  type VaultProjectOption,
  type VaultSaveResult,
} from "./VaultEntryEditor";
import { VaultEntryList } from "./VaultEntryList";
import { VaultCreatePinView, VaultUnlockView } from "./VaultPinViews";
import { VaultLoadingView, VaultStatusView } from "./VaultStatusView";
import { VAULT_FAILURE_COPY } from "./vaultErrors";

type Selection =
  | { readonly kind: "none" }
  | { readonly kind: "create" }
  | { readonly kind: "edit"; readonly id: VaultEntryId };

type PendingAction =
  | { readonly kind: "select"; readonly selection: Selection }
  | { readonly kind: "lock" }
  | { readonly kind: "switch_env"; readonly environmentId: EnvironmentId };

async function settle<T, E>(result: Promise<AtomCommandResult<T, E>>): Promise<VaultApiOutcome<T>> {
  const settled = await result;
  if (settled._tag === "Success") return { kind: "ok", value: settled.value };
  if (isAtomCommandInterrupted(settled)) return { kind: "interrupted" };
  return { kind: "error", error: squashAtomCommandFailure(settled) };
}

function VaultSessionView({
  environmentId,
  projects,
  headerLead,
  environmentPicker,
  onDirtyChange,
  pendingSwitchEnvironmentId,
  onCancelSwitchEnvironment,
  onConfirmSwitchEnvironment,
}: {
  readonly environmentId: EnvironmentId;
  readonly projects: ReadonlyArray<VaultProjectOption>;
  readonly headerLead: React.ReactNode;
  readonly environmentPicker: React.ReactNode;
  readonly onDirtyChange: (dirty: boolean) => void;
  readonly pendingSwitchEnvironmentId: EnvironmentId | null;
  readonly onCancelSwitchEnvironment: () => void;
  readonly onConfirmSwitchEnvironment: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const canAccess = useAtomValue(serverEnvironment.vaultStatus.permissionAtom(environmentId));
  const permissionDenied = useEnvironmentScopeDenied(environmentId, AuthProvidersManageScope);

  const vaultStatusCmd = useAtomCommand(serverEnvironment.vaultStatus, {
    label: "vault status",
    reportFailure: false,
  });
  const vaultCreatePinCmd = useAtomCommand(serverEnvironment.vaultCreatePin, {
    label: "vault create pin",
    reportFailure: false,
  });
  const vaultUnlockCmd = useAtomCommand(serverEnvironment.vaultUnlock, {
    label: "vault unlock",
    reportFailure: false,
  });
  const vaultLockCmd = useAtomCommand(serverEnvironment.vaultLock, {
    label: "vault lock",
    reportFailure: false,
  });
  const vaultTouchCmd = useAtomCommand(serverEnvironment.vaultTouch, {
    label: "vault touch",
    reportFailure: false,
  });
  const vaultChangePinCmd = useAtomCommand(serverEnvironment.vaultChangePin, {
    label: "vault change pin",
    reportFailure: false,
  });
  const vaultListCmd = useAtomCommand(serverEnvironment.vaultList, {
    label: "vault list",
    reportFailure: false,
  });
  const vaultGetCmd = useAtomCommand(serverEnvironment.vaultGet, {
    label: "vault get",
    reportFailure: false,
  });
  const vaultAddCmd = useAtomCommand(serverEnvironment.vaultAdd, {
    label: "vault add",
    reportFailure: false,
  });
  const vaultEditCmd = useAtomCommand(serverEnvironment.vaultEdit, {
    label: "vault edit",
    reportFailure: false,
  });
  const vaultDeleteCmd = useAtomCommand(serverEnvironment.vaultDelete, {
    label: "vault delete",
    reportFailure: false,
  });

  const [controller] = useState(
    () =>
      new VaultController(
        {
          status: () => settle(vaultStatusCmd({ environmentId, input: {} })),
          createPin: (pin) => settle(vaultCreatePinCmd({ environmentId, input: { pin } })),
          unlock: (pin) => settle(vaultUnlockCmd({ environmentId, input: { pin } })),
          lock: (token) => settle(vaultLockCmd({ environmentId, input: { token } })),
          touch: (token) => settle(vaultTouchCmd({ environmentId, input: { token } })),
          changePin: (token, currentPin, newPin) =>
            settle(vaultChangePinCmd({ environmentId, input: { token, currentPin, newPin } })),
          list: (token) => settle(vaultListCmd({ environmentId, input: { token } })),
          get: (token, id) => settle(vaultGetCmd({ environmentId, input: { token, id } })),
          add: (token, draft) => settle(vaultAddCmd({ environmentId, input: { token, ...draft } })),
          edit: (token, id, draft) =>
            settle(vaultEditCmd({ environmentId, input: { token, id, ...draft } })),
          delete: (token, id) => settle(vaultDeleteCmd({ environmentId, input: { token, id } })),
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
  const [pendingAction, setPendingAction] = useState<PendingAction | null>(null);

  const projectNames = new Map(projects.map((project) => [project.id, project.title] as const));

  const formatFailure = (failure: VaultFailure): string => {
    if (failure.kind === "unauthorized") return gt`You do not have permission to access the vault.`;
    if (failure.kind === "reason") return m(VAULT_FAILURE_COPY[failure.reason]);
    if (failure.message) return failure.message;
    return gt`Something went wrong. Please try again.`;
  };
  const statusError = statusFailure === null ? null : formatFailure(statusFailure);
  const listError = listFailure === null ? null : formatFailure(listFailure);
  const entryLoadError = entryLoadFailure === null ? null : formatFailure(entryLoadFailure);
  const pinError = pinFailure === null ? null : formatFailure(pinFailure);

  const loadStatus = () => {
    void controller.loadStatus();
  };

  const loadEntries = () => {
    void controller.loadEntries();
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears local editing state when the controller locks or expires the session
  useEffect(() => {
    if (session !== null) return;
    // oxlint-disable-next-line react/set-state-in-effect -- the controller already locked the session
    setEditorDirty(false);
    setChangePinOpen(false);
    setPendingAction(null);
  }, [session]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears token and best-effort locks on unmount
  useEffect(() => {
    controller.reopen();
    return () => {
      controller.dispose();
    };
  }, [controller]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches status when the vault view mounts or permissions arrive
  useEffect(() => {
    if (permissionDenied || !canAccess) return;
    void controller.loadStatus();
  }, [canAccess, controller, permissionDenied]);

  const lockout = vaultLockoutCountdown(lockedUntil, nowMs);
  const idle = vaultIdleState(idleDeadlineMs, nowMs);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- ticks countdown clock while unlocked or locked out
  useEffect(() => {
    if (session === null && !lockout.locked) return;
    const interval = setInterval(() => {
      controller.tick();
    }, 1000);
    return () => clearInterval(interval);
  }, [controller, session, lockout.locked]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reports dirty state to parent environment switcher guard
  useEffect(() => {
    onDirtyChange(editorDirty);
  }, [editorDirty, onDirtyChange]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- warns browser before closing tab with unsaved edits
  useEffect(() => {
    if (!editorDirty) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [editorDirty]);

  const recordActivity = () => {
    controller.recordActivity();
  };

  const keepUnlocked = () => {
    controller.keepUnlocked();
  };

  const applySelection = (next: Selection) => {
    setEditorDirty(false);
    controller.select(next);
  };

  const requestSelection = (next: Selection) => {
    if (
      next.kind === selection.kind &&
      (next.kind !== "edit" || (selection.kind === "edit" && next.id === selection.id))
    ) {
      return;
    }
    if (editorDirty) {
      setPendingAction({ kind: "select", selection: next });
      return;
    }
    applySelection(next);
  };

  const requestLock = () => {
    if (editorDirty) {
      setPendingAction({ kind: "lock" });
      return;
    }
    controller.lockNow();
  };

  const handleCreatePin = async (pin: string) => {
    await controller.createPin(pin);
  };

  const handleUnlock = (pin: string): Promise<boolean> => controller.unlock(pin);

  const handleChangePin = async (currentPin: string, newPin: string): Promise<ChangePinResult> => {
    const result = await controller.changePin(currentPin, newPin);
    if (result.ok) return { ok: true };
    return {
      ok: false,
      ...(result.attemptsLeft === undefined ? {} : { attemptsLeft: result.attemptsLeft }),
      ...(result.failure === undefined ? {} : { error: formatFailure(result.failure) }),
    };
  };

  const handleSave = async (draft: VaultEntryDraft): Promise<VaultSaveResult> => {
    const result = await controller.save(draft);
    if (result.ok) {
      setEditorDirty(false);
      return { ok: true };
    }
    return {
      ok: false,
      ...(result.failure === undefined ? {} : { error: formatFailure(result.failure) }),
    };
  };

  const handleDelete = async (): Promise<string | null> => {
    const failure = await controller.deleteEntry();
    if (failure === null) {
      if (controller.getSnapshot().selection.kind === "none") setEditorDirty(false);
      return null;
    }
    return formatFailure(failure);
  };

  const confirmDiscard = () => {
    const action = pendingAction;
    setPendingAction(null);
    if (action === null) return;
    if (action.kind === "select") {
      applySelection(action.selection);
    } else if (action.kind === "lock") {
      controller.lockNow();
    }
  };

  const headerActions =
    session !== null ? (
      <Menu>
        <MenuTrigger
          render={
            <Button
              type="button"
              variant="ghost-muted"
              size="icon-sm"
              aria-label={gt`Vault options`}
            />
          }
        >
          <MoreHorizontalIcon aria-hidden />
        </MenuTrigger>
        <MenuPopup align="end">
          <MenuItem onClick={requestLock}>
            <LockIcon aria-hidden />
            <T>Lock now</T>
          </MenuItem>
          <MenuItem onClick={() => setChangePinOpen(true)}>
            <ShieldCheckIcon aria-hidden />
            <T>Change PIN</T>
          </MenuItem>
        </MenuPopup>
      </Menu>
    ) : null;

  const showEditorOnMobile = selection.kind !== "none";

  return (
    <div
      className="flex min-h-0 min-w-0 flex-1 flex-col bg-background"
      onPointerDownCapture={session !== null ? recordActivity : undefined}
      onKeyDownCapture={session !== null ? recordActivity : undefined}
      onInputCapture={session !== null ? recordActivity : undefined}
    >
      <WorkspacePageHeader electron={isElectron} className="border-b">
        {headerLead}
        <div className="ml-auto flex shrink-0 items-center gap-2">
          {environmentPicker}
          {headerActions}
        </div>
      </WorkspacePageHeader>

      {permissionDenied || unauthorized ? (
        <VaultStatusView kind="no_permission" />
      ) : statusLoading || !canAccess ? (
        <VaultLoadingView />
      ) : statusError !== null || status === null ? (
        <VaultStatusView
          kind="load_error"
          errorDetail={statusError}
          onRetry={() => void loadStatus()}
        />
      ) : status.availability !== "ready" ? (
        <VaultStatusView kind={status.availability} onRetry={() => void loadStatus()} />
      ) : session === null ? (
        !status.pinSet ? (
          <VaultCreatePinView
            pending={pinPending}
            error={pinError}
            onClearError={() => controller.clearPinFailure()}
            onSubmit={(pin) => void handleCreatePin(pin)}
          />
        ) : (
          <VaultUnlockView
            pending={pinPending}
            error={pinError}
            attemptsLeft={attemptsLeft}
            lockedUntil={lockedUntil}
            nowMs={nowMs}
            onClearError={() => controller.clearPinFailure()}
            onSubmit={handleUnlock}
          />
        )
      ) : (
        <div className="flex min-h-0 flex-1 flex-col">
          {idle.warning ? (
            <div className="shrink-0 border-b px-4 py-2 sm:px-6">
              <Alert variant="warning" size="compact">
                <AlertDescription>
                  {editorDirty ? (
                    <T>
                      Vault locks in{" "}
                      <span className="font-mono tabular-nums">
                        <Var>{idle.label}</Var>
                      </span>
                      . Unsaved changes will be lost.
                    </T>
                  ) : (
                    <T>
                      Vault locks in{" "}
                      <span className="font-mono tabular-nums">
                        <Var>{idle.label}</Var>
                      </span>{" "}
                      due to inactivity.
                    </T>
                  )}
                </AlertDescription>
                <AlertAction>
                  <Button type="button" variant="outline" size="xs" onClick={keepUnlocked}>
                    <T>Stay unlocked</T>
                  </Button>
                </AlertAction>
              </Alert>
            </div>
          ) : null}

          <div className="flex min-h-0 flex-1">
            <aside
              aria-label={gt`Secrets list`}
              className={cn(
                "min-h-0 flex-1 flex-col md:flex md:w-80 md:flex-none md:shrink-0 md:border-r lg:w-96",
                showEditorOnMobile ? "hidden" : "flex",
              )}
            >
              <VaultEntryList
                entries={entries}
                loading={listLoading}
                error={listError}
                search={search}
                selectedId={selection.kind === "edit" ? selection.id : null}
                projectNames={projectNames}
                onSearchChange={setSearch}
                onSelect={(id) => requestSelection({ kind: "edit", id })}
                onAdd={() => requestSelection({ kind: "create" })}
                onRetry={() => loadEntries()}
              />
            </aside>

            <section
              aria-label={gt`Secret details`}
              className={cn(
                "min-h-0 min-w-0 flex-1 flex-col md:flex",
                showEditorOnMobile ? "flex" : "hidden",
              )}
            >
              {selection.kind === "none" ? (
                <Empty size="compact">
                  <EmptyHeader>
                    <EmptyMedia variant="icon">
                      <KeyRoundIcon aria-hidden />
                    </EmptyMedia>
                    <EmptyTitle>
                      <T>Select a secret</T>
                    </EmptyTitle>
                    <EmptyDescription>
                      <T>Choose an entry from the list to view or edit it, or add a new secret.</T>
                    </EmptyDescription>
                  </EmptyHeader>
                  <EmptyContent>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => requestSelection({ kind: "create" })}
                    >
                      <PlusIcon aria-hidden />
                      <T>Add secret</T>
                    </Button>
                  </EmptyContent>
                </Empty>
              ) : (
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
                  showBack={true}
                />
              )}
            </section>
          </div>
        </div>
      )}

      <VaultChangePinDialog
        open={changePinOpen}
        onOpenChange={setChangePinOpen}
        onSubmit={handleChangePin}
      />

      <AlertDialog
        open={pendingAction !== null}
        onOpenChange={(open) => {
          if (!open) setPendingAction(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <T>Discard unsaved changes?</T>
            </AlertDialogTitle>
            <AlertDialogDescription>
              {pendingAction?.kind === "lock" ? (
                <T>Locking the vault discards your unsaved edits.</T>
              ) : (
                <T>Leaving this secret discards your unsaved edits.</T>
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button type="button" variant="outline" />}>
              <T>Keep editing</T>
            </AlertDialogClose>
            <Button type="button" variant="destructive" onClick={confirmDiscard}>
              <T>Discard</T>
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>

      <AlertDialog
        open={pendingSwitchEnvironmentId !== null}
        onOpenChange={(open) => {
          if (!open) onCancelSwitchEnvironment();
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <T>Switch environment?</T>
            </AlertDialogTitle>
            <AlertDialogDescription>
              <T>Switching environments locks this vault and discards your unsaved edits.</T>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button type="button" variant="outline" />}>
              <T>Keep editing</T>
            </AlertDialogClose>
            <Button type="button" variant="destructive" onClick={onConfirmSwitchEnvironment}>
              <T>Switch</T>
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </div>
  );
}

export function VaultPage() {
  const gt = useGT();
  const { environments } = useEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const allProjects = useProjects();

  const connectedVaultEnvs = environments.filter(
    (environment) =>
      environment.connection.phase === "connected" &&
      environment.serverConfig?.environment.capabilities.vault === true,
  );
  const [selectedEnvId, setSelectedEnvId] = useState<EnvironmentId | null>(null);
  const [pendingSwitchEnvId, setPendingSwitchEnvId] = useState<EnvironmentId | null>(null);
  const activeDirtyRef = useRef(false);

  const activeEnv =
    connectedVaultEnvs.find((env) => env.environmentId === selectedEnvId) ??
    connectedVaultEnvs.find((env) => env.environmentId === primaryEnvironmentId) ??
    connectedVaultEnvs[0] ??
    null;

  const breadcrumb = (
    <WorkspaceBreadcrumb ariaLabel={gt`Vault breadcrumb`} className="flex-1">
      <WorkspaceBreadcrumbItem current>
        <h1 className="truncate">
          <T>Vault</T>
        </h1>
      </WorkspaceBreadcrumbItem>
    </WorkspaceBreadcrumb>
  );

  const envPicker =
    connectedVaultEnvs.length > 1 && activeEnv !== null ? (
      <Select
        value={activeEnv.environmentId}
        onValueChange={(value) => {
          if (value === null || value === activeEnv.environmentId) return;
          const nextId = value as EnvironmentId;
          if (activeDirtyRef.current) {
            setPendingSwitchEnvId(nextId);
            return;
          }
          setSelectedEnvId(nextId);
        }}
      >
        <SelectTrigger size="sm" className="w-auto max-w-52" aria-label={gt`Vault environment`}>
          <SelectValue>
            <span dir="auto" className="truncate">
              {activeEnv.label}
            </span>
          </SelectValue>
        </SelectTrigger>
        <SelectPopup>
          {connectedVaultEnvs.map((env) => (
            <SelectItem key={env.environmentId} value={env.environmentId}>
              <span dir="auto">{env.label}</span>
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
    ) : null;

  if (activeEnv === null) {
    return (
      <SidebarInset
        {...workspaceAreaProps("vault", 1)}
        className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
      >
        <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
          <WorkspacePageHeader electron={isElectron} className="border-b">
            {breadcrumb}
          </WorkspacePageHeader>
          <VaultStatusView kind="disconnected" />
        </div>
      </SidebarInset>
    );
  }

  const envProjects: VaultProjectOption[] = allProjects
    .filter((project) => project.environmentId === activeEnv.environmentId)
    .map((project) => ({ id: project.id, title: project.title }));

  return (
    <SidebarInset
      {...workspaceAreaProps("vault", 1)}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <VaultSessionView
        key={activeEnv.environmentId}
        environmentId={activeEnv.environmentId}
        projects={envProjects}
        headerLead={breadcrumb}
        environmentPicker={envPicker}
        onDirtyChange={(dirty) => {
          activeDirtyRef.current = dirty;
        }}
        pendingSwitchEnvironmentId={pendingSwitchEnvId}
        onCancelSwitchEnvironment={() => setPendingSwitchEnvId(null)}
        onConfirmSwitchEnvironment={() => {
          const next = pendingSwitchEnvId;
          setPendingSwitchEnvId(null);
          activeDirtyRef.current = false;
          if (next !== null) setSelectedEnvId(next);
        }}
      />
    </SidebarInset>
  );
}
