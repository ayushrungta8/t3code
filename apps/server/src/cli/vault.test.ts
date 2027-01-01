// oxlint-disable effecttsgo/node-builtin-import -- tests replace process.stdin with a pipe and create temp state dirs
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeStream from "node:stream";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { AuthSessionId } from "@t3tools/contracts/baseSchemas";
import * as NetService from "@t3tools/shared/Net";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as TestConsole from "effect/testing/TestConsole";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import { runCliWith } from "../binCli.ts";
import * as ServerConfig from "../config.ts";
import * as VaultPin from "../vault/VaultPin.ts";

const runtimeLayer = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);

const makePinLayer = (baseDir: string) => {
  const config = ServerConfig.layerTest(process.cwd(), baseDir).pipe(Layer.provide(runtimeLayer));
  const secrets = ServerSecretStore.layer.pipe(Layer.provide(config), Layer.provide(runtimeLayer));
  return VaultPin.layer.pipe(
    Layer.provideMerge(Layer.mergeAll(config, secrets, runtimeLayer)),
    Layer.orDie,
  );
};

const runCli = (args: ReadonlyArray<string>) =>
  runCliWith(args, { version: "0.0.0" }).pipe(
    Effect.provide(
      Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        NetService.layer,
        FetchHttpClient.layer,
        Layer.fresh(TestConsole.layer),
      ),
    ),
  );

const withPipedStdin = <A, E>(input: string, effect: Effect.Effect<A, E>) =>
  Effect.acquireUseRelease(
    Effect.sync(() => {
      const original = Object.getOwnPropertyDescriptor(process, "stdin");
      const stream = new NodeStream.PassThrough();
      Object.defineProperty(stream, "isTTY", { configurable: true, value: false });
      stream.end(input);
      Object.defineProperty(process, "stdin", {
        configurable: true,
        enumerable: true,
        value: stream,
      });
      return original;
    }),
    () => effect,
    (original) =>
      Effect.sync(() => {
        if (original === undefined) Reflect.deleteProperty(process, "stdin");
        else Object.defineProperty(process, "stdin", original);
      }),
  );

const withTempDir = <A, E>(use: (baseDir: string) => Effect.Effect<A, E>): Effect.Effect<A, E> =>
  Effect.acquireRelease(
    Effect.sync(() => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-vault-cli-"))),
    (dir) => Effect.sync(() => NodeFS.rmSync(dir, { recursive: true, force: true })),
  ).pipe(Effect.flatMap(use), Effect.scoped);

const session = AuthSessionId.make("session-cli");

it.effect("CLI reset-pin sets the new PIN and invalidates a live token", () =>
  withTempDir((baseDir) =>
    Effect.gen(function* () {
      const pin = yield* VaultPin.VaultPin;
      const created = yield* pin.create("123456", session);
      yield* pin.verifySession(created.token, session);

      const invalid = yield* withPipedStdin(
        "123\n",
        runCli(["vault", "reset-pin", "--base-dir", baseDir]),
      ).pipe(Effect.flip);
      assert.isDefined(invalid);
      yield* pin.verifySession(created.token, session);

      yield* withPipedStdin("654321\n", runCli(["vault", "reset-pin", "--base-dir", baseDir]));
      const expired = yield* pin.verifySession(created.token, session).pipe(Effect.flip);
      assert.strictEqual(expired.reason, "session_expired");

      const oldPin = yield* pin.unlock("123456", session).pipe(Effect.flip);
      assert.strictEqual(oldPin.reason, "wrong_pin");
      const newPin = yield* pin.unlock("654321", session);
      yield* pin.verifySession(newPin.token, session);

      const secretPath = NodePath.join(baseDir, "userdata", "secrets", "vault-pin.bin");
      NodeFS.writeFileSync(secretPath, "{corrupt");
      yield* withPipedStdin("654321\n", runCli(["vault", "reset-pin", "--base-dir", baseDir]));
      yield* pin.unlock("654321", session);
    }).pipe(Effect.provide(makePinLayer(baseDir))),
  ),
);
