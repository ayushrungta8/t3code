// oxlint-disable effecttsgo/node-builtin-import -- probes the local KeePassXC binary and creates temp state dirs
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as Vault from "./Vault.ts";
import * as VaultPin from "./VaultPin.ts";
import * as VaultStore from "./VaultStore.ts";

const hasKeepassxc =
  NodeChildProcess.spawnSync("keepassxc-cli", ["--version"], { encoding: "utf8" }).status === 0;

const makeLayer = (baseDir: string) => {
  const runtime = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
  const config = ServerConfig.layerTest(process.cwd(), baseDir).pipe(Layer.provide(runtime));
  const secrets = ServerSecretStore.layer.pipe(Layer.provide(config), Layer.provide(runtime));
  const runner = ProcessRunner.layer.pipe(Layer.provide(runtime));
  const base = Layer.mergeAll(config, secrets, runner, runtime);
  const store = VaultStore.layer.pipe(Layer.provideMerge(base), Layer.orDie);
  const pin = VaultPin.layer.pipe(Layer.provideMerge(base), Layer.orDie);
  return {
    vaultLayer: Vault.layer.pipe(Layer.provideMerge(Layer.mergeAll(store, pin)), Layer.orDie),
    storeLayer: store,
  };
};

it.live.skipIf(!hasKeepassxc)(
  "agentSave creates with the project and replaces keeping notes, projects, and omitted fields",
  () =>
    Effect.acquireRelease(
      Effect.sync(() => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-vault-svc-"))),
      (dir) => Effect.sync(() => NodeFS.rmSync(dir, { recursive: true, force: true })),
    ).pipe(
      Effect.flatMap((baseDir) => {
        const layers = makeLayer(baseDir);
        return Effect.gen(function* () {
          const vault = yield* Vault.Vault;
          const store = yield* VaultStore.VaultStore;
          const firstProject = ProjectId.make("project:first");
          const secondProject = ProjectId.make("project:second");
          const thirdProject = ProjectId.make("project:third");

          const created = yield* vault.agentSave({
            name: "API",
            username: "first-user",
            url: "https://first.example",
            secret: "FAKE_FIRST",
            projectId: firstProject,
          });
          assert.strictEqual(created.name, "API");
          assert.strictEqual(created.username, "first-user");
          assert.strictEqual(created.url, "https://first.example");
          assert.strictEqual(created.secret, "FAKE_FIRST");
          assert.strictEqual(created.notes, "");
          assert.deepStrictEqual(created.projectIds, [firstProject]);

          yield* store.update(created.id, {
            name: created.name,
            username: created.username,
            url: created.url,
            secret: created.secret,
            notes: "keep these notes FAKE",
            projectIds: [secondProject, thirdProject],
          });

          const replaced = yield* vault.agentSave({
            name: "API",
            secret: "FAKE_SECOND",
            projectId: firstProject,
          });
          assert.strictEqual(replaced.id, created.id);
          assert.strictEqual(replaced.username, "first-user");
          assert.strictEqual(replaced.url, "https://first.example");
          assert.strictEqual(replaced.secret, "FAKE_SECOND");
          assert.strictEqual(replaced.notes, "keep these notes FAKE");
          assert.deepStrictEqual(replaced.projectIds, [secondProject, thirdProject]);

          const fresh = yield* vault.agentSave({
            name: "Fresh",
            secret: "FAKE_THIRD",
            projectId: firstProject,
          });
          assert.deepStrictEqual(fresh.projectIds, [firstProject]);
          assert.strictEqual(fresh.username, "");
          assert.strictEqual(fresh.url, "");
          assert.strictEqual(fresh.notes, "");
        }).pipe(Effect.provide(layers.vaultLayer));
      }),
    ),
);
