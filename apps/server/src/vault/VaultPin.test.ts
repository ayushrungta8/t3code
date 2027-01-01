// oxlint-disable effecttsgo/node-builtin-import -- tests create isolated temp state dirs and corrupt the stored PIN file
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { AuthSessionId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as VaultPin from "./VaultPin.ts";

const runtimeLayer = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);

const makePinLayer = (baseDir: string) => {
  const config = ServerConfig.layerTest(process.cwd(), baseDir).pipe(Layer.provide(runtimeLayer));
  const secrets = ServerSecretStore.layer.pipe(Layer.provide(config), Layer.provide(runtimeLayer));
  return VaultPin.layer.pipe(
    Layer.provideMerge(Layer.mergeAll(config, secrets, runtimeLayer)),
    Layer.orDie,
  );
};

const withTempDir = <A, E>(use: (baseDir: string) => Effect.Effect<A, E>): Effect.Effect<A, E> =>
  Effect.acquireRelease(
    Effect.sync(() => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-vault-pin-"))),
    (dir) => Effect.sync(() => NodeFS.rmSync(dir, { recursive: true, force: true })),
  ).pipe(Effect.flatMap(use), Effect.scoped);

const withPin = <A, E>(
  baseDir: string,
  use: (pin: VaultPin.VaultPin["Service"]) => Effect.Effect<A, E>,
): Effect.Effect<A, E> =>
  Effect.gen(function* () {
    const pin = yield* VaultPin.VaultPin;
    return yield* use(pin);
  }).pipe(Effect.provide(makePinLayer(baseDir)));

const sessionA = AuthSessionId.make("session-a");
const sessionB = AuthSessionId.make("session-b");
const PIN = "123456";
const OTHER_PIN = "654321";
const WRONG_PIN = "000000";

it.effect("creates a PIN once and binds tokens to the auth session", () =>
  withTempDir((baseDir) =>
    withPin(baseDir, (pin) =>
      Effect.gen(function* () {
        const unset = yield* pin.status();
        assert.deepStrictEqual(unset, { pinSet: false });
        const notSet = yield* pin.unlock(PIN, sessionA).pipe(Effect.flip);
        assert.strictEqual(notSet.reason, "pin_not_set");

        const session = yield* pin.create(PIN, sessionA);
        assert.isAbove(session.token.length, 32);
        assert.strictEqual(session.idleMs, 5 * 60_000);

        const alreadySet = yield* pin.create(PIN, sessionA).pipe(Effect.flip);
        assert.strictEqual(alreadySet.reason, "pin_already_set");

        yield* pin.verifySession(session.token, sessionA);
        const otherSession = yield* pin.verifySession(session.token, sessionB).pipe(Effect.flip);
        assert.strictEqual(otherSession.reason, "session_expired");
        yield* pin.verifySession(session.token, sessionA);

        yield* pin.lock(session.token);
        const locked = yield* pin.verifySession(session.token, sessionA).pipe(Effect.flip);
        assert.strictEqual(locked.reason, "session_expired");
      }),
    ),
  ),
);

it.effect(
  "five wrong PINs lock, parallel guesses cannot exceed the limit, the lock survives a rebuild, and the right PIN is refused while locked",
  () =>
    withTempDir((baseDir) =>
      withPin(baseDir, (pin) =>
        Effect.gen(function* () {
          yield* pin.create(PIN, sessionA);

          const failures = yield* Effect.forEach(
            Array.from({ length: 10 }, () => 0),
            () => pin.unlock(WRONG_PIN, sessionA).pipe(Effect.flip),
            { concurrency: "unbounded" },
          );
          const wrong = failures.filter((failure) => failure.reason === "wrong_pin");
          const locked = failures.filter((failure) => failure.reason === "locked_out");
          assert.strictEqual(wrong.length, 4);
          assert.strictEqual(locked.length, 6);
          assert.deepStrictEqual(wrong.map((failure) => failure.attemptsLeft).sort(), [1, 2, 3, 4]);
          for (const failure of locked) assert.isDefined(failure.lockedUntil);

          const status = yield* pin.status();
          assert.isTrue(status.pinSet);
          assert.isDefined(status.lockedUntil);
          const expectedLockedUntil = status.lockedUntil;

          const rightWhileLocked = yield* pin.unlock(PIN, sessionA).pipe(Effect.flip);
          assert.strictEqual(rightWhileLocked.reason, "locked_out");
          assert.strictEqual(rightWhileLocked.lockedUntil, expectedLockedUntil);

          const rebuiltStatusAndUnlock = yield* withPin(baseDir, (rebuilt) =>
            Effect.gen(function* () {
              const rebuiltStatus = yield* rebuilt.status();
              assert.strictEqual(rebuiltStatus.lockedUntil, expectedLockedUntil);
              const attempt = yield* rebuilt.unlock(PIN, sessionA).pipe(Effect.flip);
              return attempt;
            }),
          );
          assert.strictEqual(rebuiltStatusAndUnlock.reason, "locked_out");
          assert.strictEqual(rebuiltStatusAndUnlock.lockedUntil, expectedLockedUntil);

          yield* TestClock.adjust("1 minute");
          const afterLock = yield* pin.unlock(PIN, sessionA);
          yield* pin.verifySession(afterLock.token, sessionA);
        }),
      ),
    ),
);

it.effect(
  "idle expiry is slid by authenticated calls and ends the session after five idle minutes",
  () =>
    withTempDir((baseDir) =>
      withPin(baseDir, (pin) =>
        Effect.gen(function* () {
          const created = yield* pin.create(PIN, sessionA);
          yield* TestClock.adjust("4 minutes");
          yield* pin.verifySession(created.token, sessionA);
          yield* TestClock.adjust("4 minutes");
          yield* pin.verifySession(created.token, sessionA);
          yield* TestClock.adjust("5 minutes");
          const expired = yield* pin.verifySession(created.token, sessionA).pipe(Effect.flip);
          assert.strictEqual(expired.reason, "session_expired");

          const renewed = yield* pin.unlock(PIN, sessionA);
          const oldToken = yield* pin.verifySession(created.token, sessionA).pipe(Effect.flip);
          assert.strictEqual(oldToken.reason, "session_expired");
          yield* pin.verifySession(renewed.token, sessionA);
        }),
      ),
    ),
);

it.effect("changePin counts a wrong current PIN as a failure and replaces all sessions", () =>
  withTempDir((baseDir) =>
    withPin(baseDir, (pin) =>
      Effect.gen(function* () {
        const first = yield* pin.create(PIN, sessionA);

        const wrongChange = yield* pin
          .change({
            token: first.token,
            currentPin: WRONG_PIN,
            newPin: OTHER_PIN,
            sessionId: sessionA,
          })
          .pipe(Effect.flip);
        assert.strictEqual(wrongChange.reason, "wrong_pin");
        assert.strictEqual(wrongChange.attemptsLeft, 4);

        const wrongUnlock = yield* pin.unlock(WRONG_PIN, sessionA).pipe(Effect.flip);
        assert.strictEqual(wrongUnlock.reason, "wrong_pin");
        assert.strictEqual(wrongUnlock.attemptsLeft, 3);

        const changed = yield* pin.change({
          token: first.token,
          currentPin: PIN,
          newPin: OTHER_PIN,
          sessionId: sessionA,
        });
        assert.notStrictEqual(changed.token, first.token);
        const oldSession = yield* pin.verifySession(first.token, sessionA).pipe(Effect.flip);
        assert.strictEqual(oldSession.reason, "session_expired");
        yield* pin.verifySession(changed.token, sessionA);

        const oldPin = yield* pin.unlock(PIN, sessionA).pipe(Effect.flip);
        assert.strictEqual(oldPin.reason, "wrong_pin");
        assert.strictEqual(oldPin.attemptsLeft, 4);
        yield* pin.unlock(OTHER_PIN, sessionA);
      }),
    ),
  ),
);

it.effect("treats a corrupt record as an error rather than an unset PIN", () =>
  withTempDir((baseDir) =>
    withPin(baseDir, (pin) =>
      Effect.gen(function* () {
        const secretPath = NodePath.join(baseDir, "userdata", "secrets", "vault-pin.bin");
        NodeFS.mkdirSync(NodePath.dirname(secretPath), { recursive: true });
        NodeFS.writeFileSync(secretPath, "{not json");

        const status = yield* pin.status().pipe(Effect.flip);
        assert.strictEqual(status.reason, "pin_unreadable");
        const create = yield* pin.create(PIN, sessionA).pipe(Effect.flip);
        assert.strictEqual(create.reason, "pin_unreadable");
        const unlock = yield* pin.unlock(PIN, sessionA).pipe(Effect.flip);
        assert.strictEqual(unlock.reason, "pin_unreadable");
      }),
    ),
  ),
);
