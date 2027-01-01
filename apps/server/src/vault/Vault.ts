import type { AuthSessionId, ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  VaultError,
  type VaultAddInput,
  type VaultChangePinInput,
  type VaultEditInput,
  type VaultEntry,
  type VaultEntryInput,
  type VaultEntrySummary,
  type VaultListResult,
  type VaultSession,
  type VaultStatus,
  type VaultToken,
} from "@t3tools/contracts/vault";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as VaultPin from "./VaultPin.ts";
import * as VaultStore from "./VaultStore.ts";

export class Vault extends Context.Service<
  Vault,
  {
    readonly status: () => Effect.Effect<VaultStatus, VaultError>;
    readonly createPin: (
      input: { readonly pin: string },
      sessionId: AuthSessionId,
    ) => Effect.Effect<VaultSession, VaultError>;
    readonly unlock: (
      input: { readonly pin: string },
      sessionId: AuthSessionId,
    ) => Effect.Effect<VaultSession, VaultError>;
    readonly lock: (token: VaultToken) => Effect.Effect<void, VaultError>;
    readonly touch: (
      token: VaultToken,
      sessionId: AuthSessionId,
    ) => Effect.Effect<void, VaultError>;
    readonly changePin: (
      input: VaultChangePinInput,
      sessionId: AuthSessionId,
    ) => Effect.Effect<VaultSession, VaultError>;
    readonly list: (
      token: VaultToken,
      sessionId: AuthSessionId,
    ) => Effect.Effect<VaultListResult, VaultError>;
    readonly get: (
      input: VaultEntryInput,
      sessionId: AuthSessionId,
    ) => Effect.Effect<VaultEntry, VaultError>;
    readonly add: (
      input: VaultAddInput,
      sessionId: AuthSessionId,
    ) => Effect.Effect<VaultEntry, VaultError>;
    readonly edit: (
      input: VaultEditInput,
      sessionId: AuthSessionId,
    ) => Effect.Effect<VaultEntry, VaultError>;
    readonly delete: (
      input: VaultEntryInput,
      sessionId: AuthSessionId,
    ) => Effect.Effect<void, VaultError>;
    readonly agentList: () => Effect.Effect<VaultListResult, VaultError>;
    readonly agentRead: (input: { readonly name: string }) => Effect.Effect<VaultEntry, VaultError>;
    readonly agentSave: (input: {
      readonly name: string;
      readonly username: string;
      readonly url: string;
      readonly secret: string;
      readonly notes: string;
      readonly projectIds: ReadonlyArray<ProjectId>;
    }) => Effect.Effect<VaultEntry, VaultError>;
  }
>()("t3/vault/Vault") {}

const toSummary = (entry: VaultEntry): VaultEntrySummary => ({
  id: entry.id,
  name: entry.name,
  username: entry.username,
  url: entry.url,
  projectIds: entry.projectIds,
  updatedAt: entry.updatedAt,
});

const compareEntries = (left: VaultEntry, right: VaultEntry) =>
  left.name.toLowerCase().localeCompare(right.name.toLowerCase()) ||
  left.id.localeCompare(right.id);

const sortedSummaries = (entries: ReadonlyArray<VaultEntry>): ReadonlyArray<VaultEntrySummary> =>
  [...entries].sort(compareEntries).map(toSummary);

const fieldsOf = (input: {
  readonly name: string;
  readonly username: string;
  readonly url: string;
  readonly secret: string;
  readonly notes: string;
  readonly projectIds: ReadonlyArray<ProjectId>;
}): VaultStore.VaultEntryFields => ({
  name: input.name,
  username: input.username,
  url: input.url,
  secret: input.secret,
  notes: input.notes,
  projectIds: input.projectIds,
});

const make = Effect.gen(function* () {
  const store = yield* VaultStore.VaultStore;
  const pin = yield* VaultPin.VaultPin;

  const status: Vault["Service"]["status"] = Effect.fn("Vault.status")(function* () {
    const availability = yield* store.availability();
    const pinStatus = yield* pin.status();
    return {
      availability,
      pinSet: pinStatus.pinSet,
      ...(pinStatus.lockedUntil === undefined ? {} : { lockedUntil: pinStatus.lockedUntil }),
    } satisfies VaultStatus;
  });

  const createPin: Vault["Service"]["createPin"] = Effect.fn("Vault.createPin")(
    function* (input, sessionId) {
      return yield* pin.create(input.pin, sessionId);
    },
  );

  const unlock: Vault["Service"]["unlock"] = Effect.fn("Vault.unlock")(
    function* (input, sessionId) {
      return yield* pin.unlock(input.pin, sessionId);
    },
  );

  const lock: Vault["Service"]["lock"] = Effect.fn("Vault.lock")(function* (token) {
    return yield* pin.lock(token);
  });

  const touch: Vault["Service"]["touch"] = Effect.fn("Vault.touch")(function* (token, sessionId) {
    return yield* pin.verifySession(token, sessionId);
  });

  const changePin: Vault["Service"]["changePin"] = Effect.fn("Vault.changePin")(
    function* (input, sessionId) {
      return yield* pin.change({
        token: input.token,
        currentPin: input.currentPin,
        newPin: input.newPin,
        sessionId,
      });
    },
  );

  const list: Vault["Service"]["list"] = Effect.fn("Vault.list")(function* (token, sessionId) {
    yield* pin.verifySession(token, sessionId);
    const entries = yield* store.list();
    return { entries: sortedSummaries(entries) } satisfies VaultListResult;
  });

  const get: Vault["Service"]["get"] = Effect.fn("Vault.get")(function* (input, sessionId) {
    yield* pin.verifySession(input.token, sessionId);
    const entries = yield* store.list();
    const found = entries.find((entry) => entry.id === input.id);
    if (found === undefined) return yield* new VaultError({ reason: "not_found" });
    return found;
  });

  const add: Vault["Service"]["add"] = Effect.fn("Vault.add")(function* (input, sessionId) {
    yield* pin.verifySession(input.token, sessionId);
    return yield* store.create(fieldsOf(input));
  });

  const edit: Vault["Service"]["edit"] = Effect.fn("Vault.edit")(function* (input, sessionId) {
    yield* pin.verifySession(input.token, sessionId);
    return yield* store.update(input.id, fieldsOf(input));
  });

  const remove: Vault["Service"]["delete"] = Effect.fn("Vault.delete")(
    function* (input, sessionId) {
      yield* pin.verifySession(input.token, sessionId);
      yield* store.remove(input.id);
    },
  );

  const agentList: Vault["Service"]["agentList"] = Effect.fn("Vault.agentList")(function* () {
    const entries = yield* store.list();
    return { entries: sortedSummaries(entries) } satisfies VaultListResult;
  });

  const agentRead: Vault["Service"]["agentRead"] = Effect.fn("Vault.agentRead")(function* (input) {
    return yield* store.findByName(input.name);
  });

  const agentSave: Vault["Service"]["agentSave"] = Effect.fn("Vault.agentSave")(function* (input) {
    const fields = fieldsOf(input);
    const existing = yield* store.findByName(input.name).pipe(
      Effect.catchTags({
        VaultError: (error) =>
          error.reason === "not_found" ? Effect.succeed(null) : Effect.fail(error),
      }),
    );
    return existing === null
      ? yield* store.create(fields)
      : yield* store.update(existing.id, fields);
  });

  return Vault.of({
    status,
    createPin,
    unlock,
    lock,
    touch,
    changePin,
    list,
    get,
    add,
    edit,
    delete: remove,
    agentList,
    agentRead,
    agentSave,
  });
});

export const layer = Layer.effect(Vault, make);
