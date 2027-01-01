import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { VaultEntry, VaultEntryId, VaultSession, VaultToken } from "@t3tools/contracts/vault";
import { describe, expect, it } from "vite-plus/test";

import type { VaultEntryDraft } from "./vault.ts";
import {
  VaultController,
  type VaultApiOutcome,
  type VaultControllerApi,
} from "./vaultController.ts";

const IDLE_MS = 300_000;

const entry = (id: string, secret = "FAKE_SECRET", name = `Entry ${id}`): VaultEntry => ({
  id: id as VaultEntryId,
  name,
  username: "fake-user",
  url: "https://example.test",
  projectIds: [],
  updatedAt: "2026-01-01T00:00:00Z",
  secret,
  notes: "FAKE NOTES",
});

const draft: VaultEntryDraft = {
  name: "New entry",
  username: "fake-user",
  url: "https://example.test",
  secret: "FAKE_SECRET",
  notes: "",
  projectIds: ["project-a" as ProjectId],
};

const session = (token: string): VaultSession => ({
  token: token as VaultToken,
  idleMs: IDLE_MS,
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flush(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

function makeApi(overrides: Partial<VaultControllerApi> = {}) {
  const calls = {
    lock: [] as VaultToken[],
    touch: [] as VaultToken[],
    list: [] as VaultToken[],
    get: [] as Array<{ token: VaultToken; id: VaultEntryId }>,
    add: [] as Array<{ token: VaultToken; draft: VaultEntryDraft }>,
    edit: [] as Array<{ token: VaultToken; id: VaultEntryId; draft: VaultEntryDraft }>,
    delete: [] as Array<{ token: VaultToken; id: VaultEntryId }>,
    changePin: [] as Array<{ token: VaultToken; currentPin: string; newPin: string }>,
  };
  const base: VaultControllerApi = {
    status: async () => ({
      kind: "ok",
      value: { availability: "ready", pinSet: true },
    }),
    createPin: async () => ({ kind: "ok", value: session("FAKE_CREATED") }),
    unlock: async () => ({ kind: "ok", value: session("FAKE_UNLOCKED") }),
    lock: async (token) => {
      calls.lock.push(token);
      return { kind: "ok", value: undefined };
    },
    touch: async (token) => {
      calls.touch.push(token);
      return { kind: "ok", value: undefined };
    },
    changePin: async (token, currentPin, newPin) => {
      calls.changePin.push({ token, currentPin, newPin });
      return { kind: "ok", value: session("FAKE_NEW_TOKEN") };
    },
    list: async (token) => {
      calls.list.push(token);
      return { kind: "ok", value: { entries: [] } };
    },
    get: async (token, id) => {
      calls.get.push({ token, id });
      return { kind: "ok", value: entry(id) };
    },
    add: async (token, nextDraft) => {
      calls.add.push({ token, draft: nextDraft });
      return { kind: "ok", value: entry("added", nextDraft.secret) };
    },
    edit: async (token, id, nextDraft) => {
      calls.edit.push({ token, id, draft: nextDraft });
      return { kind: "ok", value: entry(id, nextDraft.secret, nextDraft.name) };
    },
    delete: async (token, id) => {
      calls.delete.push({ token, id });
      return { kind: "ok", value: undefined };
    },
  };
  const api: VaultControllerApi = { ...base, ...overrides };
  return { api, calls };
}

async function unlockedController(
  overrides: Partial<VaultControllerApi> = {},
  clock: () => number = () => 1_000,
) {
  const { api, calls } = makeApi({
    unlock: async () => ({ kind: "ok", value: session("FAKE_OLD") }),
    ...overrides,
  });
  const controller = new VaultController(api, clock);
  await controller.unlock("123456");
  await flush();
  return { controller, api, calls };
}

describe("VaultController", () => {
  it("clears every secret synchronously before the server lock call", async () => {
    let clock = 1_000;
    const pending = deferred<VaultApiOutcome<VaultEntry>>();
    const seenInsideLock: Array<ReturnType<VaultController["getSnapshot"]>> = [];
    const { api, calls } = makeApi({
      unlock: async () => ({ kind: "ok", value: session("FAKE_OLD") }),
      get: () => pending.promise,
      lock: async (token) => {
        calls.lock.push(token);
        seenInsideLock.push(controller.getSnapshot());
        return { kind: "ok", value: undefined };
      },
    });
    const controller = new VaultController(api, () => clock);
    await controller.unlock("123456");
    controller.select({ kind: "edit", id: "entry-a" as VaultEntryId });
    pending.resolve({ kind: "ok", value: entry("entry-a", "FAKE_LOADED") });
    await flush();
    expect(controller.getSnapshot().activeEntry?.secret).toBe("FAKE_LOADED");

    clock = 2_000;
    controller.lockNow();
    const snapshot = controller.getSnapshot();
    expect(snapshot.session).toBeNull();
    expect(snapshot.entries).toEqual([]);
    expect(snapshot.activeEntry).toBeNull();
    expect(snapshot.selection).toEqual({ kind: "none" });
    expect(seenInsideLock[0]?.session).toBeNull();
    expect(seenInsideLock[0]?.activeEntry).toBeNull();
    expect(calls.lock).toEqual(["FAKE_OLD"]);
  });

  it("drops a late entry reply after a lock without changing the selection", async () => {
    const pending = deferred<VaultApiOutcome<VaultEntry>>();
    const { controller } = await unlockedController({ get: () => pending.promise });
    controller.select({ kind: "edit", id: "entry-a" as VaultEntryId });
    controller.lockNow();
    pending.resolve({ kind: "ok", value: entry("entry-a", "FAKE_LATE") });
    await flush();
    const snapshot = controller.getSnapshot();
    expect(snapshot.activeEntry).toBeNull();
    expect(snapshot.selection).toEqual({ kind: "none" });
    expect(snapshot.session).toBeNull();
  });

  it("drops a late entry reply after idle expiry without changing the selection", async () => {
    let clock = 1_000;
    const pending = deferred<VaultApiOutcome<VaultEntry>>();
    const { controller, calls } = await unlockedController(
      { get: () => pending.promise },
      () => clock,
    );
    controller.select({ kind: "edit", id: "entry-a" as VaultEntryId });
    clock += IDLE_MS;
    controller.tick();
    expect(controller.getSnapshot().session).toBeNull();
    expect(controller.getSnapshot().selection).toEqual({ kind: "none" });
    expect(calls.lock).toEqual(["FAKE_OLD"]);
    pending.resolve({ kind: "ok", value: entry("entry-a", "FAKE_LATE") });
    await flush();
    expect(controller.getSnapshot().activeEntry).toBeNull();
    expect(controller.getSnapshot().selection).toEqual({ kind: "none" });
  });

  it("drops a late entry reply after dispose and clears secrets immediately", async () => {
    const pending = deferred<VaultApiOutcome<VaultEntry>>();
    const { controller, calls } = await unlockedController({ get: () => pending.promise });
    controller.select({ kind: "edit", id: "entry-a" as VaultEntryId });
    controller.dispose();
    expect(controller.getSnapshot().activeEntry).toBeNull();
    expect(controller.getSnapshot().session).toBeNull();
    expect(calls.lock).toEqual(["FAKE_OLD"]);
    pending.resolve({ kind: "ok", value: entry("entry-a", "FAKE_LATE") });
    await flush();
    expect(controller.getSnapshot().activeEntry).toBeNull();
    expect(controller.getSnapshot().selection).toEqual({ kind: "none" });
  });

  it("drops a late entry reply after a selection change and keeps the newer selection", async () => {
    const first = deferred<VaultApiOutcome<VaultEntry>>();
    const second = deferred<VaultApiOutcome<VaultEntry>>();
    const { controller } = await unlockedController({
      get: (_token, id) => (id === "entry-a" ? first.promise : second.promise),
    });
    controller.select({ kind: "edit", id: "entry-a" as VaultEntryId });
    controller.select({ kind: "edit", id: "entry-b" as VaultEntryId });
    second.resolve({ kind: "ok", value: entry("entry-b", "FAKE_B") });
    await flush();
    expect(controller.getSnapshot().activeEntry?.secret).toBe("FAKE_B");
    first.resolve({ kind: "ok", value: entry("entry-a", "FAKE_A") });
    await flush();
    const snapshot = controller.getSnapshot();
    expect(snapshot.activeEntry?.secret).toBe("FAKE_B");
    expect(snapshot.selection).toEqual({ kind: "edit", id: "entry-b" as VaultEntryId });
  });

  it("drops a late save secret after a selection change but keeps the list summary", async () => {
    const pending = deferred<VaultApiOutcome<VaultEntry>>();
    const { controller } = await unlockedController({ add: () => pending.promise });
    controller.select({ kind: "create" });
    const saving = controller.save(draft);
    controller.select({ kind: "none" });
    pending.resolve({ kind: "ok", value: entry("added", "FAKE_SAVED", "New entry") });
    await expect(saving).resolves.toEqual({ ok: true });
    const snapshot = controller.getSnapshot();
    expect(snapshot.activeEntry).toBeNull();
    expect(snapshot.selection).toEqual({ kind: "none" });
    expect(snapshot.entries.map((item) => item.id)).toEqual(["added"]);
    expect("secret" in (snapshot.entries[0] ?? {})).toBe(false);
  });

  it("ignores a save reply after lock and never resurrects the entry or selection", async () => {
    const pending = deferred<VaultApiOutcome<VaultEntry>>();
    const { controller } = await unlockedController({ add: () => pending.promise });
    controller.select({ kind: "create" });
    const saving = controller.save(draft);
    controller.lockNow();
    pending.resolve({ kind: "ok", value: entry("added", "FAKE_LATE", "New entry") });
    await expect(saving).resolves.toEqual({ ok: false });
    const snapshot = controller.getSnapshot();
    expect(snapshot.session).toBeNull();
    expect(snapshot.entries).toEqual([]);
    expect(snapshot.activeEntry).toBeNull();
    expect(snapshot.selection).toEqual({ kind: "none" });
  });

  it("locks a PIN accepted after dispose at once for createPin and unlock", async () => {
    for (const action of ["createPin", "unlock"] as const) {
      const pending = deferred<VaultApiOutcome<VaultSession>>();
      const { api, calls } = makeApi({ [action]: () => pending.promise });
      const controller = new VaultController(api, () => 1_000);
      const result = controller[action]("123456");
      controller.dispose();
      pending.resolve({ kind: "ok", value: session("FAKE_LATE_TOKEN") });
      await expect(result).resolves.toBe(false);
      expect(calls.lock).toEqual(["FAKE_LATE_TOKEN"]);
      expect(controller.getSnapshot().session).toBeNull();
    }
  });

  it("uses the token returned by changePin for later calls", async () => {
    const { controller, calls } = await unlockedController();
    await expect(controller.changePin("123456", "654321")).resolves.toEqual({ ok: true });
    expect(controller.getSnapshot().session?.token).toBe("FAKE_NEW_TOKEN");
    await controller.loadEntries();
    expect(calls.list).toEqual(["FAKE_OLD", "FAKE_NEW_TOKEN"]);
    controller.keepUnlocked();
    await flush();
    expect(calls.touch).toEqual(["FAKE_NEW_TOKEN"]);
  });

  it("checks idle expiry against the wall clock on foreground", async () => {
    let clock = 10_000;
    const { controller, calls } = await unlockedController({}, () => clock);
    clock += IDLE_MS - 1;
    controller.onForeground();
    expect(controller.getSnapshot().session).not.toBeNull();
    clock += 1;
    controller.onForeground();
    const snapshot = controller.getSnapshot();
    expect(snapshot.session).toBeNull();
    expect(snapshot.pinFailure).toMatchObject({ kind: "reason", reason: "session_expired" });
    expect(calls.lock).toEqual(["FAKE_OLD"]);
  });

  it("throttles touch calls and slides the idle deadline only when a touch is sent", async () => {
    let clock = 1_000;
    const { controller, calls } = await unlockedController({}, () => clock);
    clock = 31_000;
    controller.recordActivity();
    expect(calls.touch).toEqual(["FAKE_OLD"]);
    expect(controller.getSnapshot().idleDeadlineMs).toBe(31_000 + IDLE_MS);
    clock = 50_000;
    controller.recordActivity();
    expect(calls.touch).toEqual(["FAKE_OLD"]);
    expect(controller.getSnapshot().idleDeadlineMs).toBe(31_000 + IDLE_MS);
    clock = 61_000;
    controller.recordActivity();
    expect(calls.touch).toEqual(["FAKE_OLD", "FAKE_OLD"]);
    expect(controller.getSnapshot().idleDeadlineMs).toBe(61_000 + IDLE_MS);
  });

  it("maps server failures to reasons and lockout state without translated copy", async () => {
    const { api } = makeApi({
      unlock: async () => ({
        kind: "error",
        error: { _tag: "VaultError", reason: "wrong_pin", attemptsLeft: 3 },
      }),
    });
    const controller = new VaultController(api, () => 1_000);
    await expect(controller.unlock("000000")).resolves.toBe(false);
    expect(controller.getSnapshot().pinFailure).toEqual({
      kind: "reason",
      reason: "wrong_pin",
      attemptsLeft: 3,
    });
    expect(controller.getSnapshot().attemptsLeft).toBe(3);

    const { api: lockedApi } = makeApi({
      unlock: async () => ({
        kind: "error",
        error: {
          _tag: "VaultError",
          reason: "locked_out",
          lockedUntil: "2026-01-01T00:05:00Z",
        },
      }),
    });
    const locked = new VaultController(lockedApi, () => 1_000);
    await expect(locked.unlock("000000")).resolves.toBe(false);
    expect(locked.getSnapshot().lockedUntil).toBe("2026-01-01T00:05:00Z");
    expect(locked.getSnapshot().pinFailure).toEqual({ kind: "reason", reason: "locked_out" });
    expect(locked.getSnapshot().attemptsLeft).toBeNull();

    const { api: statusApi } = makeApi({
      status: async () => ({
        kind: "error",
        error: { _tag: "VaultError", reason: "missing_cli" },
      }),
    });
    const missing = new VaultController(statusApi, () => 1_000);
    await missing.loadStatus();
    expect(missing.getSnapshot().statusError).toEqual({
      kind: "reason",
      reason: "missing_cli",
    });

    const { api: deniedApi } = makeApi({
      list: async () => ({
        kind: "error",
        error: { _tag: "EnvironmentAuthorizationError" },
      }),
    });
    const denied = new VaultController(deniedApi, () => 1_000);
    await denied.unlock("123456");
    await flush();
    expect(denied.getSnapshot().unauthorized).toBe(true);
    expect(denied.getSnapshot().session).toBeNull();
    expect(denied.getSnapshot().entries).toEqual([]);
  });
});
