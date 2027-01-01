import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  parseVaultFailure,
  shouldSendVaultTouch,
  vaultErrorAction,
  vaultIdleState,
  vaultLockoutCountdown,
  type VaultEntryDraft,
} from "@t3tools/client-runtime/vault";
import { AuthProvidersManageScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  VaultEntry,
  VaultEntryId,
  VaultEntrySummary,
  VaultSession,
  VaultStatus,
} from "@t3tools/contracts/vault";
import { T, Var, useGT, useMessages } from "gt-react";
import {
  KeyRoundIcon,
  LockIcon,
  MoreHorizontalIcon,
  PlusIcon,
  ShieldCheckIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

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

  const [status, setStatus] = useState<VaultStatus | null>(null);
  const [statusLoading, setStatusLoading] = useState(true);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [unauthorized, setUnauthorized] = useState(false);

  const [session, setSession] = useState<VaultSession | null>(null);
  const [idleDeadlineMs, setIdleDeadlineMs] = useState<number | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const [pinPending, setPinPending] = useState(false);
  const [pinError, setPinError] = useState<string | null>(null);
  const [attemptsLeft, setAttemptsLeft] = useState<number | null>(null);
  const [lockedUntil, setLockedUntil] = useState<string | null>(null);

  const [entries, setEntries] = useState<VaultEntrySummary[]>([]);
  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [search, setSearch] = useState("");

  const [selection, setSelection] = useState<Selection>({ kind: "none" });
  const [activeEntry, setActiveEntry] = useState<VaultEntry | null>(null);
  const [entryLoading, setEntryLoading] = useState(false);
  const [entryLoadError, setEntryLoadError] = useState<string | null>(null);
  const [entryVersion, setEntryVersion] = useState(0);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [editorDirty, setEditorDirty] = useState(false);

  const [changePinOpen, setChangePinOpen] = useState(false);
  const [pendingAction, setPendingAction] = useState<PendingAction | null>(null);

  const sessionRef = useRef<VaultSession | null>(null);
  const lastTouchAtRef = useRef(0);
  const mountedRef = useRef(true);
  // Replies for an entry the user already left must not fill the editor for another entry.
  const selectionRequestRef = useRef(0);

  const projectNames = new Map(projects.map((project) => [project.id, project.title] as const));

  const clearSessionState = (options?: { readonly lockOnServer?: boolean }) => {
    const previous = sessionRef.current;
    sessionRef.current = null;
    selectionRequestRef.current += 1;
    if (options?.lockOnServer && previous !== null) {
      void vaultLockCmd({ environmentId, input: { token: previous.token } });
    }
    setSession(null);
    setIdleDeadlineMs(null);
    setEntries([]);
    setListLoading(false);
    setListError(null);
    setSearch("");
    setSelection({ kind: "none" });
    setActiveEntry(null);
    setEntryLoading(false);
    setEntryLoadError(null);
    setEditorDirty(false);
    setChangePinOpen(false);
    setPendingAction(null);
  };

  const slideIdle = (idleMs: number) => {
    const now = Date.now();
    lastTouchAtRef.current = now;
    setIdleDeadlineMs(now + idleMs);
    setNowMs(now);
  };

  const formatFailureMessage = (error: unknown): string => {
    const parsed = parseVaultFailure(error);
    if (parsed.kind === "vault") {
      return m(VAULT_FAILURE_COPY[parsed.error.reason]);
    }
    if (parsed.kind === "unknown" && parsed.message) {
      return parsed.message;
    }
    return gt`Something went wrong. Please try again.`;
  };

  const handleVaultFailure = (
    error: unknown,
    options?: { readonly onLockout?: (until: string | null) => void },
  ): string => {
    const parsed = parseVaultFailure(error);
    if (parsed.kind === "unauthorized") {
      clearSessionState();
      setUnauthorized(true);
      return gt`You do not have permission to access the vault.`;
    }
    if (parsed.kind === "vault") {
      const action = vaultErrorAction(parsed.error);
      if (action.kind === "relock") {
        clearSessionState();
        setPinError(m(VAULT_FAILURE_COPY[parsed.error.reason]));
        return m(VAULT_FAILURE_COPY[parsed.error.reason]);
      }
      if (action.kind === "setup_pin") {
        clearSessionState();
        setStatus((current) =>
          current === null ? current : { availability: current.availability, pinSet: false },
        );
        return m(VAULT_FAILURE_COPY[parsed.error.reason]);
      }
      if (action.kind === "show_lockout") {
        const until = action.lockedUntil ?? null;
        if (options?.onLockout) {
          options.onLockout(until);
        } else {
          clearSessionState();
          setLockedUntil(until);
          setAttemptsLeft(null);
          setPinError(m(VAULT_FAILURE_COPY.locked_out));
        }
        return m(VAULT_FAILURE_COPY.locked_out);
      }
      return m(VAULT_FAILURE_COPY[parsed.error.reason]);
    }
    return formatFailureMessage(error);
  };

  const loadStatus = async () => {
    if (!canAccess) return;
    setStatusLoading(true);
    setStatusError(null);
    const result = await vaultStatusCmd({ environmentId, input: {} });
    if (!mountedRef.current) return;
    setStatusLoading(false);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      const err = squashAtomCommandFailure(result);
      const parsed = parseVaultFailure(err);
      if (parsed.kind === "unauthorized") {
        setUnauthorized(true);
        return;
      }
      setStatusError(formatFailureMessage(err));
      return;
    }
    setStatus(result.value);
    setLockedUntil(result.value.lockedUntil ?? null);
    setNowMs(Date.now());
  };

  const loadEntries = async (activeSession: VaultSession) => {
    setListLoading(true);
    setListError(null);
    const result = await vaultListCmd({ environmentId, input: { token: activeSession.token } });
    if (!mountedRef.current || sessionRef.current?.token !== activeSession.token) return;
    setListLoading(false);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      setListError(handleVaultFailure(squashAtomCommandFailure(result)));
      return;
    }
    slideIdle(activeSession.idleMs);
    setEntries([...result.value.entries]);
  };

  const loadEntry = async (activeSession: VaultSession, id: VaultEntryId) => {
    const request = ++selectionRequestRef.current;
    setEntryLoading(true);
    setEntryLoadError(null);
    setActiveEntry(null);
    setEditorDirty(false);
    const result = await vaultGetCmd({
      environmentId,
      input: { token: activeSession.token, id },
    });
    if (!mountedRef.current || sessionRef.current?.token !== activeSession.token) return;
    if (selectionRequestRef.current !== request) return;
    setEntryLoading(false);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      setEntryLoadError(handleVaultFailure(squashAtomCommandFailure(result)));
      return;
    }
    slideIdle(activeSession.idleMs);
    setActiveEntry(result.value);
    setEntryVersion((version) => version + 1);
  };

  const fetchInitialStatus = useEffectEvent(() => {
    void vaultStatusCmd({ environmentId, input: {} }).then((result) => {
      if (!mountedRef.current) return;
      setStatusLoading(false);
      if (result._tag === "Failure") {
        if (isAtomCommandInterrupted(result)) return;
        const err = squashAtomCommandFailure(result);
        const parsed = parseVaultFailure(err);
        if (parsed.kind === "unauthorized") {
          setUnauthorized(true);
          return;
        }
        setStatusError(formatFailureMessage(err));
        return;
      }
      setStatus(result.value);
      setLockedUntil(result.value.lockedUntil ?? null);
      setNowMs(Date.now());
    });
  });

  const lockOnUnmount = useEffectEvent(() => {
    const previous = sessionRef.current;
    sessionRef.current = null;
    if (previous !== null) {
      void vaultLockCmd({ environmentId, input: { token: previous.token } });
    }
  });

  const tickClock = useEffectEvent(() => {
    const now = Date.now();
    setNowMs(now);
    if (sessionRef.current !== null && idleDeadlineMs !== null && now >= idleDeadlineMs) {
      clearSessionState({ lockOnServer: true });
      setPinError(m(VAULT_FAILURE_COPY.session_expired));
    }
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches status when vault view mounts or permissions arrive
  useEffect(() => {
    mountedRef.current = true;
    if (permissionDenied || !canAccess) {
      return () => {
        mountedRef.current = false;
      };
    }
    fetchInitialStatus();
    return () => {
      mountedRef.current = false;
    };
  }, [canAccess, permissionDenied]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears token and best-effort locks on unmount
  useEffect(() => {
    return () => {
      lockOnUnmount();
    };
  }, []);

  const lockout = vaultLockoutCountdown(lockedUntil, nowMs);
  const idle = vaultIdleState(idleDeadlineMs, nowMs);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- ticks countdown clock while unlocked or locked out
  useEffect(() => {
    if (session === null && !lockout.locked) return;
    const interval = setInterval(() => {
      tickClock();
    }, 1000);
    return () => clearInterval(interval);
  }, [session, lockout.locked]);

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
    const currentSession = sessionRef.current;
    if (currentSession === null) return;
    const now = Date.now();
    if (!shouldSendVaultTouch(lastTouchAtRef.current, now)) return;
    lastTouchAtRef.current = now;
    setIdleDeadlineMs(now + currentSession.idleMs);
    setNowMs(now);
    void vaultTouchCmd({ environmentId, input: { token: currentSession.token } }).then((result) => {
      if (!mountedRef.current || sessionRef.current?.token !== currentSession.token) return;
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        handleVaultFailure(squashAtomCommandFailure(result));
      }
    });
  };

  const keepUnlocked = () => {
    const currentSession = sessionRef.current;
    if (currentSession === null) return;
    const now = Date.now();
    lastTouchAtRef.current = now;
    setIdleDeadlineMs(now + currentSession.idleMs);
    setNowMs(now);
    void vaultTouchCmd({ environmentId, input: { token: currentSession.token } }).then((result) => {
      if (!mountedRef.current || sessionRef.current?.token !== currentSession.token) return;
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        handleVaultFailure(squashAtomCommandFailure(result));
      }
    });
  };

  const applySelection = (next: Selection) => {
    selectionRequestRef.current += 1;
    setSelection(next);
    setEditorDirty(false);
    setEntryLoadError(null);
    if (next.kind === "edit" && session !== null) {
      void loadEntry(session, next.id);
    } else {
      setActiveEntry(null);
      setEntryLoading(false);
      setEntryVersion((version) => version + 1);
    }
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
    clearSessionState({ lockOnServer: true });
    setPinError(null);
    setAttemptsLeft(null);
  };

  const handleCreatePin = async (pin: string) => {
    setPinPending(true);
    setPinError(null);
    const result = await vaultCreatePinCmd({ environmentId, input: { pin } });
    if (!mountedRef.current) {
      if (result._tag === "Success") {
        void vaultLockCmd({ environmentId, input: { token: result.value.token } });
      }
      return;
    }
    setPinPending(false);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      setPinError(handleVaultFailure(squashAtomCommandFailure(result)));
      return;
    }
    const nextSession = result.value;
    sessionRef.current = nextSession;
    setSession(nextSession);
    setStatus((current) =>
      current === null
        ? { availability: "ready", pinSet: true }
        : { availability: current.availability, pinSet: true },
    );
    setLockedUntil(null);
    setAttemptsLeft(null);
    slideIdle(nextSession.idleMs);
    void loadEntries(nextSession);
  };

  const handleUnlock = async (pin: string): Promise<boolean> => {
    setPinPending(true);
    setPinError(null);
    setAttemptsLeft(null);
    const result = await vaultUnlockCmd({ environmentId, input: { pin } });
    if (!mountedRef.current) {
      if (result._tag === "Success") {
        void vaultLockCmd({ environmentId, input: { token: result.value.token } });
      }
      return false;
    }
    setPinPending(false);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return false;
      const err = squashAtomCommandFailure(result);
      const parsed = parseVaultFailure(err);
      if (parsed.kind === "vault" && parsed.error.reason === "wrong_pin") {
        setAttemptsLeft(parsed.error.attemptsLeft ?? null);
      }
      const message = handleVaultFailure(err, {
        onLockout: (until) => {
          setLockedUntil(until);
          setAttemptsLeft(null);
          setNowMs(Date.now());
          setPinError(m(VAULT_FAILURE_COPY.locked_out));
        },
      });
      setPinError(message);
      return false;
    }
    const nextSession = result.value;
    sessionRef.current = nextSession;
    setSession(nextSession);
    setLockedUntil(null);
    setAttemptsLeft(null);
    setPinError(null);
    slideIdle(nextSession.idleMs);
    void loadEntries(nextSession);
    return true;
  };

  const handleChangePin = async (currentPin: string, newPin: string): Promise<ChangePinResult> => {
    if (session === null) return { ok: false };
    const result = await vaultChangePinCmd({
      environmentId,
      input: { token: session.token, currentPin, newPin },
    });
    if (!mountedRef.current) return { ok: false };
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return { ok: false };
      const err = squashAtomCommandFailure(result);
      const parsed = parseVaultFailure(err);
      if (parsed.kind === "vault" && parsed.error.reason === "wrong_pin") {
        return {
          ok: false,
          error: m(VAULT_FAILURE_COPY.wrong_pin),
          ...(parsed.error.attemptsLeft === undefined
            ? {}
            : { attemptsLeft: parsed.error.attemptsLeft }),
        };
      }
      const message = handleVaultFailure(err);
      return { ok: false, error: message };
    }
    const nextSession = result.value;
    sessionRef.current = nextSession;
    setSession(nextSession);
    slideIdle(nextSession.idleMs);
    return { ok: true };
  };

  const handleSave = async (draft: VaultEntryDraft): Promise<VaultSaveResult> => {
    if (session === null) return { ok: false };
    const request = selectionRequestRef.current;
    setSaving(true);
    const isCreate = selection.kind === "create";
    const result = isCreate
      ? await vaultAddCmd({
          environmentId,
          input: {
            token: session.token,
            name: draft.name,
            username: draft.username,
            url: draft.url,
            secret: draft.secret,
            notes: draft.notes,
            projectIds: draft.projectIds,
          },
        })
      : selection.kind === "edit"
        ? await vaultEditCmd({
            environmentId,
            input: {
              token: session.token,
              id: selection.id,
              name: draft.name,
              username: draft.username,
              url: draft.url,
              secret: draft.secret,
              notes: draft.notes,
              projectIds: draft.projectIds,
            },
          })
        : null;
    if (!mountedRef.current) return { ok: false };
    setSaving(false);
    if (result === null || sessionRef.current?.token !== session.token) return { ok: false };
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return { ok: false };
      return {
        ok: false,
        error: handleVaultFailure(squashAtomCommandFailure(result)),
      };
    }
    const saved = result.value;
    slideIdle(session.idleMs);
    const summary: VaultEntrySummary = {
      id: saved.id,
      name: saved.name,
      username: saved.username,
      url: saved.url,
      projectIds: saved.projectIds,
      updatedAt: saved.updatedAt,
    };
    setEntries((prev) => {
      const exists = prev.some((item) => item.id === summary.id);
      return exists
        ? prev.map((item) => (item.id === summary.id ? summary : item))
        : [...prev, summary];
    });
    if (selectionRequestRef.current !== request) return { ok: true };
    setActiveEntry(saved);
    setSelection({ kind: "edit", id: saved.id });
    setEditorDirty(false);
    setEntryVersion((version) => version + 1);
    return { ok: true };
  };

  const handleDelete = async (): Promise<string | null> => {
    if (session === null || selection.kind !== "edit") return null;
    setDeleting(true);
    const targetId = selection.id;
    const request = selectionRequestRef.current;
    const result = await vaultDeleteCmd({
      environmentId,
      input: { token: session.token, id: targetId },
    });
    if (!mountedRef.current) return null;
    setDeleting(false);
    if (sessionRef.current?.token !== session.token) return null;
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return null;
      return handleVaultFailure(squashAtomCommandFailure(result));
    }
    slideIdle(session.idleMs);
    setEntries((prev) => prev.filter((item) => item.id !== targetId));
    if (selectionRequestRef.current !== request) return null;
    setSelection({ kind: "none" });
    setActiveEntry(null);
    setEditorDirty(false);
    return null;
  };

  const confirmDiscard = () => {
    const action = pendingAction;
    setPendingAction(null);
    if (action === null) return;
    if (action.kind === "select") {
      applySelection(action.selection);
    } else if (action.kind === "lock") {
      clearSessionState({ lockOnServer: true });
      setPinError(null);
      setAttemptsLeft(null);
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
            onClearError={() => setPinError(null)}
            onSubmit={(pin) => void handleCreatePin(pin)}
          />
        ) : (
          <VaultUnlockView
            pending={pinPending}
            error={pinError}
            attemptsLeft={attemptsLeft}
            lockedUntil={lockedUntil}
            nowMs={nowMs}
            onClearError={() => {
              setPinError(null);
              setAttemptsLeft(null);
            }}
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
                onRetry={() => void loadEntries(session)}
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
                      setEntryVersion((version) => version + 1);
                      setEditorDirty(false);
                    }
                  }}
                  onRetryLoad={() => {
                    if (selection.kind === "edit") {
                      void loadEntry(session, selection.id);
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
