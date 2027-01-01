import type {
  VaultEntry,
  VaultEntryId,
  VaultEntrySummary,
  VaultFailureReason,
  VaultListResult,
  VaultSession,
  VaultStatus,
  VaultToken,
} from "@t3tools/contracts/vault";

import {
  parseVaultFailure,
  shouldSendVaultTouch,
  vaultErrorAction,
  type VaultEntryDraft,
} from "./vault.ts";

export type VaultApiOutcome<T> =
  | { readonly kind: "ok"; readonly value: T }
  | { readonly kind: "error"; readonly error: unknown }
  | { readonly kind: "interrupted" };

export interface VaultControllerApi {
  readonly status: () => Promise<VaultApiOutcome<VaultStatus>>;
  readonly createPin: (pin: string) => Promise<VaultApiOutcome<VaultSession>>;
  readonly unlock: (pin: string) => Promise<VaultApiOutcome<VaultSession>>;
  readonly lock: (token: VaultToken) => Promise<VaultApiOutcome<void>>;
  readonly touch: (token: VaultToken) => Promise<VaultApiOutcome<void>>;
  readonly changePin: (
    token: VaultToken,
    currentPin: string,
    newPin: string,
  ) => Promise<VaultApiOutcome<VaultSession>>;
  readonly list: (token: VaultToken) => Promise<VaultApiOutcome<VaultListResult>>;
  readonly get: (token: VaultToken, id: VaultEntryId) => Promise<VaultApiOutcome<VaultEntry>>;
  readonly add: (token: VaultToken, draft: VaultEntryDraft) => Promise<VaultApiOutcome<VaultEntry>>;
  readonly edit: (
    token: VaultToken,
    id: VaultEntryId,
    draft: VaultEntryDraft,
  ) => Promise<VaultApiOutcome<VaultEntry>>;
  readonly delete: (token: VaultToken, id: VaultEntryId) => Promise<VaultApiOutcome<void>>;
}

export type VaultFailure =
  | { readonly kind: "unauthorized" }
  | {
      readonly kind: "reason";
      readonly reason: VaultFailureReason;
      readonly attemptsLeft?: number;
      readonly lockedUntil?: string;
    }
  | { readonly kind: "unknown"; readonly message?: string };

export type VaultSelection =
  | { readonly kind: "none" }
  | { readonly kind: "create" }
  | { readonly kind: "edit"; readonly id: VaultEntryId };

export interface VaultSaveResult {
  readonly ok: boolean;
  readonly failure?: VaultFailure;
}

export type VaultChangePinResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly failure?: VaultFailure;
      readonly attemptsLeft?: number;
    };

export interface VaultControllerSnapshot {
  readonly status: VaultStatus | null;
  readonly statusLoading: boolean;
  readonly statusError: VaultFailure | null;
  readonly unauthorized: boolean;
  readonly session: VaultSession | null;
  readonly idleDeadlineMs: number | null;
  readonly nowMs: number;
  readonly pinPending: boolean;
  readonly pinFailure: VaultFailure | null;
  readonly attemptsLeft: number | null;
  readonly lockedUntil: string | null;
  readonly entries: ReadonlyArray<VaultEntrySummary>;
  readonly listLoading: boolean;
  readonly listError: VaultFailure | null;
  readonly selection: VaultSelection;
  readonly activeEntry: VaultEntry | null;
  readonly entryLoading: boolean;
  readonly entryLoadError: VaultFailure | null;
  readonly entryVersion: number;
  readonly saving: boolean;
  readonly deleting: boolean;
  readonly changePinPending: boolean;
}

const INITIAL_SNAPSHOT: VaultControllerSnapshot = {
  status: null,
  statusLoading: true,
  statusError: null,
  unauthorized: false,
  session: null,
  idleDeadlineMs: null,
  nowMs: 0,
  pinPending: false,
  pinFailure: null,
  attemptsLeft: null,
  lockedUntil: null,
  entries: [],
  listLoading: false,
  listError: null,
  selection: { kind: "none" },
  activeEntry: null,
  entryLoading: false,
  entryLoadError: null,
  entryVersion: 0,
  saving: false,
  deleting: false,
  changePinPending: false,
};

const sameSelection = (left: VaultSelection, right: VaultSelection): boolean => {
  if (left.kind !== right.kind) return false;
  return left.kind !== "edit" || (right.kind === "edit" && left.id === right.id);
};

const mapFailure = (error: unknown): VaultFailure => {
  const parsed = parseVaultFailure(error);
  if (parsed.kind === "unauthorized") return { kind: "unauthorized" };
  if (parsed.kind === "vault") {
    return {
      kind: "reason",
      reason: parsed.error.reason,
      ...(parsed.error.attemptsLeft === undefined
        ? {}
        : { attemptsLeft: parsed.error.attemptsLeft }),
      ...(parsed.error.lockedUntil === undefined ? {} : { lockedUntil: parsed.error.lockedUntil }),
    };
  }
  return {
    kind: "unknown",
    ...(parsed.message === undefined ? {} : { message: parsed.message }),
  };
};

const summaryOf = (entry: VaultEntry): VaultEntrySummary => ({
  id: entry.id,
  name: entry.name,
  username: entry.username,
  url: entry.url,
  projectIds: entry.projectIds,
  updatedAt: entry.updatedAt,
});

export class VaultController {
  private readonly api: VaultControllerApi;
  private readonly clock: () => number;
  private snapshot: VaultControllerSnapshot;
  private readonly listeners = new Set<() => void>();
  private disposed = false;
  private lastTouchAtMs = 0;
  private selectionRequestId = 0;
  private listRequestId = 0;

  constructor(api: VaultControllerApi, clock: () => number = Date.now) {
    this.api = api;
    this.clock = clock;
    this.snapshot = { ...INITIAL_SNAPSHOT, nowMs: this.clock() };
  }

  readonly getSnapshot = (): VaultControllerSnapshot => this.snapshot;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private update(patch: Partial<VaultControllerSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const listener of this.listeners) listener();
  }

  private clearSessionState = (options?: { readonly lockOnServer?: boolean }): void => {
    const previous = this.snapshot.session;
    this.selectionRequestId += 1;
    this.listRequestId += 1;
    this.update({
      session: null,
      idleDeadlineMs: null,
      entries: [],
      listLoading: false,
      listError: null,
      selection: { kind: "none" },
      activeEntry: null,
      entryLoading: false,
      entryLoadError: null,
      saving: false,
      deleting: false,
    });
    if (options?.lockOnServer && previous !== null) this.sendLock(previous.token);
  };

  private sendLock(token: VaultToken): void {
    try {
      void this.api.lock(token).catch(() => undefined);
    } catch {
      // A lock request that cannot be sent must never tear down the cleared client state.
    }
  }

  private handleFailure(
    failure: VaultFailure,
    options?: { readonly onLockout?: (until: string | null) => void },
  ): VaultFailure {
    if (failure.kind === "unauthorized") {
      this.clearSessionState();
      this.update({ unauthorized: true });
      return failure;
    }
    if (failure.kind !== "reason") return failure;
    const action = vaultErrorAction(failure);
    if (action.kind === "relock") {
      this.clearSessionState();
      this.update({ pinFailure: failure });
      return failure;
    }
    if (action.kind === "setup_pin") {
      this.clearSessionState();
      const current = this.snapshot.status;
      if (current !== null) {
        this.update({ status: { availability: current.availability, pinSet: false } });
      }
      return failure;
    }
    if (action.kind === "show_lockout") {
      const until = action.lockedUntil ?? null;
      if (options?.onLockout) {
        options.onLockout(until);
      } else {
        this.clearSessionState();
        this.update({
          lockedUntil: until,
          attemptsLeft: null,
          pinFailure: { kind: "reason", reason: "locked_out" },
        });
      }
      return { kind: "reason", reason: "locked_out" };
    }
    return failure;
  }

  private slideIdle = (idleMs: number): void => {
    const now = this.clock();
    this.lastTouchAtMs = now;
    this.update({ idleDeadlineMs: now + idleMs, nowMs: now });
  };

  readonly loadStatus = async (): Promise<void> => {
    if (this.disposed) return;
    this.update({ statusLoading: true, statusError: null });
    const outcome = await this.api.status();
    if (this.disposed) return;
    if (outcome.kind === "interrupted") {
      this.update({ statusLoading: false });
      return;
    }
    if (outcome.kind === "error") {
      const failure = mapFailure(outcome.error);
      if (failure.kind === "unauthorized") {
        this.update({ statusLoading: false, unauthorized: true });
        this.clearSessionState();
        return;
      }
      this.update({ statusLoading: false, statusError: failure });
      return;
    }
    this.update({
      statusLoading: false,
      statusError: null,
      status: outcome.value,
      lockedUntil: outcome.value.lockedUntil ?? null,
      nowMs: this.clock(),
    });
  };

  private loadEntriesFor = async (activeSession: VaultSession): Promise<void> => {
    const request = ++this.listRequestId;
    this.update({ listLoading: true, listError: null });
    const outcome = await this.api.list(activeSession.token);
    if (this.disposed) return;
    if (this.snapshot.session?.token !== activeSession.token) return;
    if (this.listRequestId !== request) return;
    if (outcome.kind === "interrupted") {
      this.update({ listLoading: false });
      return;
    }
    if (outcome.kind === "error") {
      const failure = this.handleFailure(mapFailure(outcome.error));
      this.update({ listLoading: false, listError: failure });
      return;
    }
    this.slideIdle(activeSession.idleMs);
    this.update({ listLoading: false, entries: [...outcome.value.entries] });
  };

  readonly loadEntries = async (): Promise<void> => {
    const session = this.snapshot.session;
    if (session === null || this.disposed) return;
    await this.loadEntriesFor(session);
  };

  private loadEntry = async (activeSession: VaultSession, id: VaultEntryId): Promise<void> => {
    const request = ++this.selectionRequestId;
    this.update({ entryLoading: true, entryLoadError: null, activeEntry: null });
    const outcome = await this.api.get(activeSession.token, id);
    if (this.disposed) return;
    if (this.snapshot.session?.token !== activeSession.token) return;
    if (this.selectionRequestId !== request) return;
    if (outcome.kind === "interrupted") {
      this.update({ entryLoading: false });
      return;
    }
    if (outcome.kind === "error") {
      const failure = this.handleFailure(mapFailure(outcome.error));
      this.update({ entryLoading: false, entryLoadError: failure });
      return;
    }
    this.slideIdle(activeSession.idleMs);
    this.update({
      entryLoading: false,
      activeEntry: outcome.value,
      entryVersion: this.snapshot.entryVersion + 1,
    });
  };

  readonly select = (next: VaultSelection): void => {
    if (this.disposed) return;
    if (sameSelection(this.snapshot.selection, next)) return;
    this.selectionRequestId += 1;
    const session = this.snapshot.session;
    if (next.kind === "edit" && session !== null) {
      this.update({
        selection: next,
        entryLoadError: null,
        activeEntry: null,
        entryLoading: false,
      });
      void this.loadEntry(session, next.id);
      return;
    }
    this.update({
      selection: next,
      entryLoadError: null,
      activeEntry: null,
      entryLoading: false,
      entryVersion: this.snapshot.entryVersion + 1,
    });
  };

  readonly retryLoadEntry = async (): Promise<void> => {
    const session = this.snapshot.session;
    const selection = this.snapshot.selection;
    if (this.disposed || session === null || selection.kind !== "edit") return;
    await this.loadEntry(session, selection.id);
  };

  readonly recordActivity = (): void => {
    if (this.disposed) return;
    const session = this.snapshot.session;
    if (session === null) return;
    const now = this.clock();
    if (!shouldSendVaultTouch(this.lastTouchAtMs, now)) return;
    this.lastTouchAtMs = now;
    this.update({ idleDeadlineMs: now + session.idleMs, nowMs: now });
    const token = session.token;
    void this.api
      .touch(token)
      .then((outcome) => {
        if (this.disposed) return;
        if (this.snapshot.session?.token !== token) return;
        if (outcome.kind === "error") this.handleFailure(mapFailure(outcome.error));
      })
      .catch(() => undefined);
  };

  readonly keepUnlocked = (): void => {
    if (this.disposed) return;
    const session = this.snapshot.session;
    if (session === null) return;
    const now = this.clock();
    this.lastTouchAtMs = now;
    this.update({ idleDeadlineMs: now + session.idleMs, nowMs: now });
    const token = session.token;
    void this.api
      .touch(token)
      .then((outcome) => {
        if (this.disposed) return;
        if (this.snapshot.session?.token !== token) return;
        if (outcome.kind === "error") this.handleFailure(mapFailure(outcome.error));
      })
      .catch(() => undefined);
  };

  private expireSession = (): void => {
    this.clearSessionState({ lockOnServer: true });
    this.update({
      pinFailure: { kind: "reason", reason: "session_expired" },
      attemptsLeft: null,
    });
  };

  readonly tick = (): void => {
    if (this.disposed) return;
    const now = this.clock();
    const snapshot = this.snapshot;
    if (
      snapshot.session !== null &&
      snapshot.idleDeadlineMs !== null &&
      now >= snapshot.idleDeadlineMs
    ) {
      this.expireSession();
      return;
    }
    if (snapshot.nowMs !== now) this.update({ nowMs: now });
  };

  readonly onForeground = (): void => {
    this.tick();
  };

  readonly lockNow = (): void => {
    if (this.disposed) return;
    this.clearSessionState({ lockOnServer: true });
    this.update({ pinFailure: null, attemptsLeft: null });
  };

  readonly clearPinFailure = (): void => {
    if (this.disposed) return;
    this.update({ pinFailure: null, attemptsLeft: null });
  };

  readonly resetEntryEditor = (): void => {
    if (this.disposed) return;
    this.update({ entryVersion: this.snapshot.entryVersion + 1 });
  };

  readonly createPin = async (pin: string): Promise<boolean> => {
    if (this.disposed) return false;
    this.update({ pinPending: true, pinFailure: null });
    const outcome = await this.api.createPin(pin);
    if (this.disposed) {
      if (outcome.kind === "ok") this.sendLock(outcome.value.token);
      return false;
    }
    if (outcome.kind === "interrupted") {
      this.update({ pinPending: false });
      return false;
    }
    if (outcome.kind === "error") {
      const failure = this.handleFailure(mapFailure(outcome.error));
      this.update({ pinPending: false, pinFailure: failure });
      return false;
    }
    const session = outcome.value;
    const currentStatus = this.snapshot.status;
    this.update({
      pinPending: false,
      pinFailure: null,
      attemptsLeft: null,
      lockedUntil: null,
      session,
      status:
        currentStatus === null
          ? { availability: "ready", pinSet: true }
          : { availability: currentStatus.availability, pinSet: true },
    });
    this.slideIdle(session.idleMs);
    void this.loadEntriesFor(session);
    return true;
  };

  readonly unlock = async (pin: string): Promise<boolean> => {
    if (this.disposed) return false;
    this.update({ pinPending: true, pinFailure: null, attemptsLeft: null });
    const outcome = await this.api.unlock(pin);
    if (this.disposed) {
      if (outcome.kind === "ok") this.sendLock(outcome.value.token);
      return false;
    }
    if (outcome.kind === "interrupted") {
      this.update({ pinPending: false });
      return false;
    }
    if (outcome.kind === "error") {
      const failure = mapFailure(outcome.error);
      let attemptsLeft: number | null = null;
      if (failure.kind === "reason" && failure.reason === "wrong_pin") {
        attemptsLeft = failure.attemptsLeft ?? null;
      }
      const handled = this.handleFailure(failure, {
        onLockout: (until) => {
          this.update({ lockedUntil: until, attemptsLeft: null, nowMs: this.clock() });
        },
      });
      this.update({ pinPending: false, pinFailure: handled, attemptsLeft });
      return false;
    }
    const session = outcome.value;
    this.update({
      pinPending: false,
      pinFailure: null,
      attemptsLeft: null,
      lockedUntil: null,
      session,
    });
    this.slideIdle(session.idleMs);
    void this.loadEntriesFor(session);
    return true;
  };

  readonly changePin = async (
    currentPin: string,
    newPin: string,
  ): Promise<VaultChangePinResult> => {
    const session = this.snapshot.session;
    if (this.disposed || session === null) return { ok: false };
    this.update({ changePinPending: true });
    const outcome = await this.api.changePin(session.token, currentPin, newPin);
    if (this.disposed) {
      if (outcome.kind === "ok") this.sendLock(outcome.value.token);
      return { ok: false };
    }
    if (this.snapshot.session?.token !== session.token) {
      this.update({ changePinPending: false });
      if (outcome.kind === "ok") this.sendLock(outcome.value.token);
      return { ok: false };
    }
    if (outcome.kind === "interrupted") {
      this.update({ changePinPending: false });
      return { ok: false };
    }
    if (outcome.kind === "error") {
      const failure = mapFailure(outcome.error);
      if (failure.kind === "reason" && failure.reason === "wrong_pin") {
        this.update({ changePinPending: false });
        return {
          ok: false,
          failure,
          ...(failure.attemptsLeft === undefined ? {} : { attemptsLeft: failure.attemptsLeft }),
        };
      }
      const handled = this.handleFailure(failure);
      this.update({ changePinPending: false });
      return { ok: false, failure: handled };
    }
    const nextSession = outcome.value;
    this.update({ changePinPending: false, session: nextSession });
    this.slideIdle(nextSession.idleMs);
    return { ok: true };
  };

  readonly save = async (draft: VaultEntryDraft): Promise<VaultSaveResult> => {
    const session = this.snapshot.session;
    const selection = this.snapshot.selection;
    if (this.disposed || session === null || selection.kind === "none") return { ok: false };
    const request = this.selectionRequestId;
    this.update({ saving: true });
    const outcome =
      selection.kind === "create"
        ? await this.api.add(session.token, draft)
        : await this.api.edit(session.token, selection.id, draft);
    if (this.disposed) return { ok: false };
    if (this.snapshot.session?.token !== session.token) return { ok: false };
    if (outcome.kind === "interrupted") {
      this.update({ saving: false });
      return { ok: false };
    }
    if (outcome.kind === "error") {
      const failure = this.handleFailure(mapFailure(outcome.error));
      this.update({ saving: false });
      return { ok: false, failure };
    }
    const saved = outcome.value;
    const summary = summaryOf(saved);
    const exists = this.snapshot.entries.some((item) => item.id === summary.id);
    this.slideIdle(session.idleMs);
    this.update({
      saving: false,
      entries: exists
        ? this.snapshot.entries.map((item) => (item.id === summary.id ? summary : item))
        : [...this.snapshot.entries, summary],
    });
    if (this.selectionRequestId !== request) return { ok: true };
    this.update({
      activeEntry: saved,
      selection: { kind: "edit", id: saved.id },
      entryVersion: this.snapshot.entryVersion + 1,
    });
    return { ok: true };
  };

  readonly deleteEntry = async (): Promise<VaultFailure | null> => {
    const session = this.snapshot.session;
    const selection = this.snapshot.selection;
    if (this.disposed || session === null || selection.kind !== "edit") return null;
    const targetId = selection.id;
    const request = this.selectionRequestId;
    this.update({ deleting: true });
    const outcome = await this.api.delete(session.token, targetId);
    if (this.disposed) return null;
    if (this.snapshot.session?.token !== session.token) return null;
    if (outcome.kind === "interrupted") {
      this.update({ deleting: false });
      return null;
    }
    if (outcome.kind === "error") {
      const failure = this.handleFailure(mapFailure(outcome.error));
      this.update({ deleting: false });
      return failure;
    }
    this.slideIdle(session.idleMs);
    this.update({
      deleting: false,
      entries: this.snapshot.entries.filter((item) => item.id !== targetId),
    });
    if (this.selectionRequestId !== request) return null;
    this.update({ selection: { kind: "none" }, activeEntry: null });
    return null;
  };

  readonly dispose = (): void => {
    if (this.disposed) return;
    this.disposed = true;
    this.listeners.clear();
    const previous = this.snapshot.session;
    this.selectionRequestId += 1;
    this.listRequestId += 1;
    this.snapshot = {
      ...this.snapshot,
      session: null,
      idleDeadlineMs: null,
      entries: [],
      listLoading: false,
      listError: null,
      selection: { kind: "none" },
      activeEntry: null,
      entryLoading: false,
      entryLoadError: null,
      saving: false,
      deleting: false,
    };
    if (previous !== null) this.sendLock(previous.token);
  };

  /** Lets a React StrictMode replay after an initial cleanup mount again. */
  readonly reopen = (): void => {
    if (!this.disposed) return;
    this.disposed = false;
    this.lastTouchAtMs = 0;
    this.snapshot = { ...INITIAL_SNAPSHOT, nowMs: this.clock() };
    for (const listener of this.listeners) listener();
  };
}
