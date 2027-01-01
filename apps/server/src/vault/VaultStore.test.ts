// oxlint-disable effecttsgo/node-builtin-import -- probes the local KeePassXC binary and creates temp state dirs
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { VaultEntryId } from "@t3tools/contracts/vault";
import * as Base64 from "effect/encoding/Base64";
import * as Effect from "effect/Effect";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Layer from "effect/Layer";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as VaultStore from "./VaultStore.ts";

const CLI_NAME = "keepassxc-cli";
const hasKeepassxc =
  NodeChildProcess.spawnSync(CLI_NAME, ["--version"], { encoding: "utf8" }).status === 0;

type Runner = ProcessRunner.ProcessRunner["Service"];
type RunInput = ProcessRunner.ProcessRunInput;
type RunOutput = ProcessRunner.ProcessRunOutput;
type RunError = ProcessRunner.ProcessRunError;
type RunnerWrap = (input: RunInput, real: Runner) => Effect.Effect<RunOutput, RunError>;

const runtimeLayer = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);

const makeRunnerLayer = (wrap?: RunnerWrap) => {
  const realLayer = ProcessRunner.layer.pipe(Layer.provide(runtimeLayer));
  if (wrap === undefined) return realLayer;
  return Layer.effect(
    ProcessRunner.ProcessRunner,
    Effect.gen(function* () {
      const real = yield* ProcessRunner.ProcessRunner;
      return ProcessRunner.ProcessRunner.of({ run: (input) => wrap(input, real) });
    }),
  ).pipe(Layer.provide(realLayer));
};

const makeStoreLayer = (baseDir: string, wrap?: RunnerWrap) => {
  const config = ServerConfig.layerTest(process.cwd(), baseDir).pipe(Layer.provide(runtimeLayer));
  const secrets = ServerSecretStore.layer.pipe(Layer.provide(config), Layer.provide(runtimeLayer));
  const runner = makeRunnerLayer(wrap).pipe(Layer.provide(runtimeLayer));
  return VaultStore.layer.pipe(
    Layer.provideMerge(Layer.mergeAll(config, secrets, runner, runtimeLayer)),
    Layer.orDie,
  );
};

const withTempDir = <A, E>(use: (baseDir: string) => Effect.Effect<A, E>): Effect.Effect<A, E> =>
  Effect.acquireRelease(
    Effect.sync(() => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-vault-store-"))),
    (dir) => Effect.sync(() => NodeFS.rmSync(dir, { recursive: true, force: true })),
  ).pipe(Effect.flatMap(use), Effect.scoped);

const paths = (baseDir: string) => {
  const stateDir = NodePath.join(baseDir, "userdata");
  const secretsDir = NodePath.join(stateDir, "secrets");
  const vaultDir = NodePath.join(stateDir, "vault");
  return {
    stateDir,
    secretsDir,
    vaultDir,
    vaultPath: NodePath.join(vaultDir, "vault.kdbx"),
    keyPath: NodePath.join(secretsDir, "vault-key.bin"),
  };
};

const baseFields = (
  overrides?: Partial<VaultStore.VaultEntryFields>,
): VaultStore.VaultEntryFields => ({
  name: "Entry",
  username: "user",
  url: "https://example.test",
  secret: "FAKE secret",
  notes: "notes",
  projectIds: [],
  ...overrides,
});

const listPartials = (baseDir: string) => {
  const dir = paths(baseDir).vaultDir;
  if (!NodeFS.existsSync(dir)) return [];
  return NodeFS.readdirSync(dir).filter((name) => name.endsWith(".partial"));
};

const failedRun = (stderr: string): RunOutput => ({
  stdout: "",
  stderr,
  code: ChildProcessSpawner.ExitCode(1),
  timedOut: false,
  stdoutTruncated: false,
  stderrTruncated: false,
  stdoutInvalidUtf8: false,
  stderrInvalidUtf8: false,
});

const attachmentImport = (baseDir: string, entryName: string, name: string, contents: string) => {
  const { keyPath, vaultPath } = paths(baseDir);
  const filePath = NodePath.join(baseDir, `attachment-${process.pid}-${name}`);
  NodeFS.writeFileSync(filePath, contents);
  const result = NodeChildProcess.spawnSync(
    "keepassxc-cli",
    [
      "attachment-import",
      "-q",
      "--no-password",
      "-k",
      keyPath,
      vaultPath,
      entryName,
      name,
      filePath,
    ],
    { encoding: "utf8" },
  );
  NodeFS.rmSync(filePath, { force: true });
  assert.strictEqual(result.status, 0, result.stderr);
};

const exportXml = (baseDir: string): string => {
  const { keyPath, vaultPath } = paths(baseDir);
  const result = NodeChildProcess.spawnSync(
    "keepassxc-cli",
    ["export", "-q", "--no-password", "-k", keyPath, "-f", "xml", vaultPath],
    { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  assert.strictEqual(result.status, 0, result.stderr);
  return result.stdout;
};

const importExternal = (baseDir: string, xml: string) => {
  const { keyPath, vaultPath } = paths(baseDir);
  const target = `${vaultPath}.external-${process.pid}`;
  const fixturePath = NodePath.join(baseDir, "external-fixture.xml");
  NodeFS.writeFileSync(fixturePath, xml);
  NodeFS.rmSync(target, { force: true });
  const result = NodeChildProcess.spawnSync(
    "keepassxc-cli",
    ["import", "-q", "--set-key-file", keyPath, fixturePath, target],
    { encoding: "utf8" },
  );
  NodeFS.rmSync(fixturePath, { force: true });
  assert.strictEqual(result.status, 0, result.stderr);
  NodeFS.renameSync(target, vaultPath);
};

const uuid = (fill: number) => Base64.encode(new Uint8Array(16).fill(fill));

const timesXml = (when: string) =>
  `<Times><LastModificationTime>${when}</LastModificationTime><CreationTime>${when}</CreationTime><LastAccessTime>${when}</LastAccessTime><ExpiryTime>${when}</ExpiryTime><Expires>False</Expires><UsageCount>0</UsageCount><LocationChanged>${when}</LocationChanged></Times>`;

const entryXml = (input: {
  readonly uuid: string;
  readonly name: string;
  readonly secret: string;
  readonly extraStrings?: string;
  readonly history?: string;
  readonly when?: string;
}) => {
  const when = input.when ?? "2026-01-01T00:00:00Z";
  return `<Entry><UUID>${input.uuid}</UUID><IconID>0</IconID>${timesXml(when)}<String><Key>Title</Key><Value>${input.name}</Value></String><String><Key>UserName</Key><Value>user</Value></String><String><Key>Password</Key><Value ProtectInMemory="True">${input.secret}</Value></String><String><Key>URL</Key><Value></Value></String><String><Key>Notes</Key><Value></Value></String>${input.extraStrings ?? ""}${input.history ?? ""}</Entry>`;
};

it.live.skipIf(!hasKeepassxc)(
  "round-trips tabs, newlines, quotes, markup, emoji, and edge spaces",
  () =>
    withTempDir((baseDir) =>
      Effect.gen(function* () {
        const store = yield* VaultStore.VaultStore;
        const name = 'FAKE <&>"]]> entry';
        const username = '  user\tname\nline "\' <&>"]]> 🚀 हिंदी العربية  ';
        const url = "https://example.test/a?x=1&y=2#frag\r\nnext";
        const secret = 'FAKE-<&>"]]> 🚀\nline2\tend  ';
        const notes = "  leading\ntrailing  \r\nCRLF\rloneCR\ttab 😀 ";
        const projectId = ProjectId.make("project:alpha");

        const created = yield* store.create({
          name,
          username,
          url,
          secret,
          notes,
          projectIds: [projectId],
        });
        assert.strictEqual(created.name, name);
        assert.strictEqual(created.username, username);
        assert.strictEqual(created.url, "https://example.test/a?x=1&y=2#frag\nnext");
        assert.strictEqual(created.secret, secret);
        assert.strictEqual(created.notes, "  leading\ntrailing  \nCRLF\nloneCR\ttab 😀 ");
        assert.deepStrictEqual(created.projectIds, [projectId]);

        const listed = yield* store.list();
        assert.deepStrictEqual(listed, [created]);

        const { vaultDir, vaultPath, keyPath } = paths(baseDir);
        assert.strictEqual(NodeFS.statSync(vaultDir).mode & 0o777, 0o700);
        assert.strictEqual(NodeFS.statSync(vaultPath).mode & 0o777, 0o600);
        assert.strictEqual(NodeFS.statSync(keyPath).mode & 0o777, 0o600);

        const updatedName = 'Edited "quoted" FAKE <&> ]]>\t';
        const updated = yield* store.update(created.id, {
          name: updatedName,
          username: "  spaced  ",
          url: "https://example.test/next",
          secret: 'FAKE "quoted" <&> ]]> 🚀\nnext\tline  ',
          notes: "  trailing and leading  \ntabs\there",
          projectIds: [],
        });
        assert.strictEqual(updated.name, updatedName);
        assert.strictEqual(updated.secret, 'FAKE "quoted" <&> ]]> 🚀\nnext\tline  ');
        assert.deepStrictEqual(yield* store.list(), [updated]);
        assert.deepStrictEqual(yield* store.findByName(updatedName), updated);

        const invalid = yield* store
          .create(baseFields({ name: "Bad", notes: "bad\u0000text" }))
          .pipe(Effect.flip);
        assert.strictEqual(invalid.reason, "invalid_text");
        assert.deepStrictEqual(yield* store.list(), [updated]);
      }).pipe(Effect.provide(makeStoreLayer(baseDir))),
    ),
);

it.live.skipIf(!hasKeepassxc)(
  "keeps an unrelated custom field and nested-group entry through an edit, and hides history and recycle-bin entries",
  () =>
    withTempDir((baseDir) =>
      Effect.gen(function* () {
        const store = yield* VaultStore.VaultStore;
        yield* store.create(baseFields({ name: "Bootstrap" }));

        const recycleUuid = uuid(9);
        const appUuid = uuid(2);
        const historyUuid = uuid(3);
        const nestedGroupUuid = uuid(4);
        const nestedEntryUuid = uuid(5);
        const trashUuid = uuid(6);
        const customField =
          "<String><Key>Custom Field</Key><Value>keep this FAKE custom</Value></String>";
        const historyEntry = entryXml({
          uuid: historyUuid,
          name: "History FAKE",
          secret: "HISTORY_SECRET_FAKE",
        });
        const xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><KeePassFile><Meta><Generator>KeePassXC</Generator><DatabaseName>External</DatabaseName><RecycleBinEnabled>True</RecycleBinEnabled><RecycleBinUUID>${recycleUuid}</RecycleBinUUID></Meta><Root><Group><UUID>${uuid(1)}</UUID><Name>Root</Name>${timesXml("2026-01-01T00:00:00Z")}<Entry><UUID>${appUuid}</UUID><IconID>0</IconID>${timesXml("2026-01-01T00:00:00Z")}<String><Key>Title</Key><Value>App Entry FAKE</Value></String><String><Key>UserName</Key><Value>appuser</Value></String><String><Key>Password</Key><Value ProtectInMemory="True">OLD_APP_SECRET_FAKE</Value></String><String><Key>URL</Key><Value></Value></String><String><Key>Notes</Key><Value></Value></String>${customField}<String><Key>T3 Projects</Key><Value>[&quot;project:alpha&quot;]</Value></String><History>${historyEntry}</History></Entry><Group><UUID>${nestedGroupUuid}</UUID><Name>Nested</Name>${timesXml("2026-01-01T00:00:00Z")}${entryXml({ uuid: nestedEntryUuid, name: "Nested Entry FAKE", secret: "NESTED_SECRET_FAKE" })}</Group><Group><UUID>${recycleUuid}</UUID><Name>Recycle Bin</Name>${entryXml({ uuid: trashUuid, name: "Trash FAKE", secret: "TRASH_SECRET_FAKE" })}</Group></Group></Root></KeePassFile>`;
        importExternal(baseDir, xml);

        const listed = yield* store.list();
        assert.deepStrictEqual(listed.map((entry) => entry.name).sort(), [
          "App Entry FAKE",
          "Nested Entry FAKE",
        ]);
        assert.deepStrictEqual(listed.find((entry) => entry.id === appUuid)?.projectIds, [
          ProjectId.make("project:alpha"),
        ]);

        const updated = yield* store.update(VaultEntryId.make(appUuid), {
          name: "App Entry Edited FAKE",
          username: "newuser",
          url: "https://example.test/new",
          secret: "NEW_APP_SECRET_FAKE",
          notes: "new notes",
          projectIds: [ProjectId.make("project:beta")],
        });
        assert.strictEqual(updated.id, appUuid);

        const raw = exportXml(baseDir);
        assert.include(raw, "keep this FAKE custom");
        assert.include(raw, "Nested Entry FAKE");
        assert.include(raw, "NESTED_SECRET_FAKE");
        assert.include(raw, "App Entry Edited FAKE");
        assert.notInclude(raw, "OLD_APP_SECRET_FAKE");
        assert.notInclude(raw, "History FAKE");
        assert.notInclude(raw, "HISTORY_SECRET_FAKE");
      }).pipe(Effect.provide(makeStoreLayer(baseDir))),
    ),
);

it.live.skipIf(!hasKeepassxc)("deleting removes the entry's values from an export", () =>
  withTempDir((baseDir) =>
    Effect.gen(function* () {
      const store = yield* VaultStore.VaultStore;
      const created = yield* store.create(
        baseFields({
          name: "Delete Me FAKE",
          username: "DELETED_USER_FAKE",
          url: "https://delete-me.example/FAKE",
          secret: "DELETED_SECRET_FAKE",
          notes: "DELETED_NOTES_FAKE",
        }),
      );
      yield* store.remove(created.id);
      assert.deepStrictEqual(yield* store.list(), []);
      const raw = exportXml(baseDir);
      assert.notInclude(raw, "Delete Me FAKE");
      assert.notInclude(raw, "DELETED_USER_FAKE");
      assert.notInclude(raw, "DELETED_SECRET_FAKE");
      assert.notInclude(raw, "DELETED_NOTES_FAKE");
      assert.notInclude(raw, "delete-me.example");
    }).pipe(Effect.provide(makeStoreLayer(baseDir))),
  ),
);

it.live.skipIf(!hasKeepassxc)(
  "failed import and failed verification leave the original vault byte-identical",
  () =>
    withTempDir((baseDir) =>
      Effect.gen(function* () {
        let mode: "pass" | "failImport" | "tamper" | "corruptOther" = "pass";
        const wrap: RunnerWrap = (input, real) => {
          const isImport =
            (input.command === CLI_NAME && input.args[0] === "import") ||
            (input.command === "sh" &&
              input.args.some((arg) => arg.includes(CLI_NAME) && arg.includes(" import ")));
          if (mode === "failImport" && isImport) {
            return Effect.succeed(failedRun("FAKE CLI import failure output"));
          }
          if (
            mode === "tamper" &&
            isImport &&
            input.stdin !== undefined &&
            input.stdin.includes("FAKE_NEW_SECRET")
          ) {
            return real.run({
              ...input,
              stdin: input.stdin.replaceAll("FAKE_NEW_SECRET", "FAKE_TAMPERED_SECRET"),
            });
          }
          if (
            mode === "corruptOther" &&
            isImport &&
            input.stdin !== undefined &&
            input.stdin.includes("FAKE_OTHER_SECRET")
          ) {
            return real.run({
              ...input,
              stdin: input.stdin.replaceAll("FAKE_OTHER_SECRET", "FAKE_CORRUPTED_OTHER"),
            });
          }
          return real.run(input);
        };
        yield* Effect.gen(function* () {
          const store = yield* VaultStore.VaultStore;
          const created = yield* store.create(
            baseFields({ name: "Original", secret: "FAKE_OLD_SECRET" }),
          );
          const other = yield* store.create(
            baseFields({ name: "Other", secret: "FAKE_OTHER_SECRET" }),
          );
          const originalEntries = yield* store.list();
          const vaultPath = paths(baseDir).vaultPath;
          const originalBytes = NodeFS.readFileSync(vaultPath);

          mode = "failImport";
          const importFailure = yield* store
            .update(created.id, baseFields({ name: "Changed", secret: "FAKE_NEW_SECRET" }))
            .pipe(Effect.flip);
          assert.strictEqual(importFailure.reason, "write_failed");
          assert.notInclude(importFailure.message, "FAKE CLI import failure output");
          assert.deepStrictEqual(NodeFS.readFileSync(vaultPath), originalBytes);
          assert.deepStrictEqual(listPartials(baseDir), []);

          mode = "tamper";
          const verifyFailure = yield* store
            .update(created.id, baseFields({ name: "Changed", secret: "FAKE_NEW_SECRET" }))
            .pipe(Effect.flip);
          assert.strictEqual(verifyFailure.reason, "write_failed");
          assert.deepStrictEqual(NodeFS.readFileSync(vaultPath), originalBytes);
          assert.deepStrictEqual(listPartials(baseDir), []);
          assert.deepStrictEqual(yield* store.list(), originalEntries);

          mode = "corruptOther";
          const otherFailure = yield* store
            .update(created.id, baseFields({ name: "Changed", secret: "FAKE_NEW_SECRET" }))
            .pipe(Effect.flip);
          assert.strictEqual(otherFailure.reason, "write_failed");
          assert.deepStrictEqual(NodeFS.readFileSync(vaultPath), originalBytes);
          assert.deepStrictEqual(listPartials(baseDir), []);
          assert.deepStrictEqual(yield* store.list(), originalEntries);
          assert.strictEqual((yield* store.findByName(other.name)).secret, "FAKE_OTHER_SECRET");
        }).pipe(Effect.provide(makeStoreLayer(baseDir, wrap)));
      }),
    ),
);

it.live.skipIf(!hasKeepassxc)("an attachment added with keepassxc-cli survives an edit", () =>
  withTempDir((baseDir) =>
    Effect.gen(function* () {
      const store = yield* VaultStore.VaultStore;
      const created = yield* store.create(
        baseFields({ name: "With Attachment", secret: "FAKE_OLD_SECRET" }),
      );
      attachmentImport(baseDir, created.name, "note.txt", "FAKE attachment contents");
      const tagged = yield* store.findByName(created.name);
      yield* store.update(tagged.id, {
        name: tagged.name,
        username: tagged.username,
        url: tagged.url,
        secret: "FAKE_NEW_SECRET",
        notes: tagged.notes,
        projectIds: tagged.projectIds,
      });
      const raw = exportXml(baseDir);
      assert.include(raw, "<Key>note.txt</Key>");
      assert.include(raw, 'Ref="');
      assert.strictEqual((yield* store.findByName(created.name)).secret, "FAKE_NEW_SECRET");
    }).pipe(Effect.provide(makeStoreLayer(baseDir))),
  ),
);

it.live.skipIf(!hasKeepassxc)(
  "refuses a vault with a missing key and never creates a new key or file",
  () =>
    withTempDir((baseDir) =>
      Effect.gen(function* () {
        const store = yield* VaultStore.VaultStore;
        yield* store.create(baseFields({ name: "Keep", secret: "FAKE_KEEP" }));
        const { keyPath, vaultPath } = paths(baseDir);
        NodeFS.rmSync(keyPath, { force: true });
        const originalVault = NodeFS.readFileSync(vaultPath);

        assert.strictEqual(yield* store.availability(), "key_missing");
        const listFailure = yield* store.list().pipe(Effect.flip);
        assert.strictEqual(listFailure.reason, "key_missing");
        const createFailure = yield* store.create(baseFields({ name: "New" })).pipe(Effect.flip);
        assert.strictEqual(createFailure.reason, "key_missing");
        assert.isFalse(NodeFS.existsSync(keyPath));
        assert.deepStrictEqual(NodeFS.readFileSync(vaultPath), originalVault);
      }).pipe(Effect.provide(makeStoreLayer(baseDir))),
    ),
);

it.live.skipIf(!hasKeepassxc)(
  "refuses a missing vault when its key exists and never creates a vault",
  () =>
    withTempDir((baseDir) =>
      Effect.gen(function* () {
        const store = yield* VaultStore.VaultStore;
        yield* store.create(baseFields({ name: "Keep", secret: "FAKE_KEEP" }));
        const { keyPath, vaultPath } = paths(baseDir);
        NodeFS.rmSync(vaultPath, { force: true });
        assert.strictEqual(yield* store.availability(), "vault_missing");
        const failure = yield* store.list().pipe(Effect.flip);
        assert.strictEqual(failure.reason, "vault_missing");
        assert.isFalse(NodeFS.existsSync(vaultPath));
        assert.isTrue(NodeFS.existsSync(keyPath));
      }).pipe(Effect.provide(makeStoreLayer(baseDir))),
    ),
);

it.live.skipIf(!hasKeepassxc)("never puts entry fields in spawned process arguments", () =>
  withTempDir((baseDir) => {
    const calls: Array<{ args: ReadonlyArray<string>; env: NodeJS.ProcessEnv | undefined }> = [];
    const wrap: RunnerWrap = (input, real) => {
      calls.push({ args: input.args, env: input.env });
      return real.run(input);
    };
    return Effect.gen(function* () {
      const store = yield* VaultStore.VaultStore;
      const sentinels = [
        "NAME_SENTINEL_FAKE",
        "USER_SENTINEL_FAKE",
        "URL_SENTINEL_FAKE",
        "SECRET_SENTINEL_FAKE",
        "NOTES_SENTINEL_FAKE",
        "PROJECT_SENTINEL_FAKE",
      ];
      const created = yield* store.create({
        name: sentinels[0]!,
        username: sentinels[1]!,
        url: sentinels[2]!,
        secret: sentinels[3]!,
        notes: sentinels[4]!,
        projectIds: [ProjectId.make(sentinels[5]!)],
      });
      yield* store.update(created.id, {
        name: `${sentinels[0]}_2`,
        username: sentinels[1]!,
        url: sentinels[2]!,
        secret: sentinels[3]!,
        notes: sentinels[4]!,
        projectIds: [ProjectId.make(sentinels[5]!)],
      });
      yield* store.list();
      yield* store.remove(created.id);

      assert.isAbove(calls.length, 0);
      for (const call of calls) {
        const argv = [call.args.join("\u0000"), JSON.stringify(call.env ?? {})].join("\u0000");
        for (const sentinel of sentinels) assert.notInclude(argv, sentinel);
      }
    }).pipe(Effect.provide(makeStoreLayer(baseDir, wrap)));
  }),
);
