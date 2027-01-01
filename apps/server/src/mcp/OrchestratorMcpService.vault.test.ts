// oxlint-disable effecttsgo/node-builtin-import -- creates temp state dirs and writes a fixture file for vault saves
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  EventId,
  MessageId,
  NodeId,
  ProviderSessionId,
  ProjectId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2Run } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { SECRET_REQUEST_UNSAVED_NOTE } from "@t3tools/contracts/secretRequest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as Vault from "../vault/Vault.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";
import { idleThreadProjection, liveThreadShell } from "./McpToolAccess.testkit.ts";
import * as OrchestratorMcpService from "./OrchestratorMcpService.ts";

const hasKeepassxc =
  NodeChildProcess.spawnSync("keepassxc-cli", ["--version"], { encoding: "utf8" }).status === 0;

type CardRecord = Extract<
  import("@t3tools/contracts/orchestrationV2").OrchestrationV2ServerCommand,
  { readonly type: "secret_request.record" }
>;

const environmentId = EnvironmentId.make("environment-vault-mcp");
const projectId = ProjectId.make("project-vault-current");
const otherProjectId = ProjectId.make("project-vault-other");
const threadId = ThreadId.make("thread-vault-mcp");
const runId = RunId.make("run-vault-mcp");
const nodeId = NodeId.make("node-vault-mcp");
const providerInstanceId = ProviderInstanceId.make("codex");
const now = DateTime.makeUnsafe("2027-01-01T00:00:00.000Z");
const okScope = {
  environmentId,
  requestNamespace: "vault-mcp-session",
  thread: {
    threadId,
    providerSessionId: ProviderSessionId.make("vault-mcp-session"),
    providerInstanceId,
  },
  client: undefined,
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
} satisfies McpInvocationContext.McpInvocationScope;

const shell = {
  ...liveThreadShell(threadId, { activeRunId: runId }),
  projectId,
  title: "Vault test",
  creationSource: "mcp",
  providerInstanceId,
  modelSelection: { instanceId: providerInstanceId, model: "gpt-5.4" },
  latestRunId: runId,
  status: "running",
  createdAt: now,
  updatedAt: now,
} as const;

const run: OrchestrationV2Run = {
  id: runId,
  threadId,
  ordinal: 1,
  providerInstanceId,
  modelSelection: { instanceId: providerInstanceId, model: "gpt-5.4" },
  providerThreadId: null,
  userMessageId: MessageId.make("message-vault-mcp"),
  rootNodeId: nodeId,
  activeAttemptId: null,
  status: "running",
  requestedAt: now,
  startedAt: now,
  completedAt: null,
  checkpointId: null,
  contextHandoffId: null,
};

const layerBase = McpToolkitSupport.makeMcpTestBaseLayer({
  prefix: "t3-mcp-vault-test-",
  name: "mcp-vault-test",
});

const withTempDir = <A, E>(use: (dir: string) => Effect.Effect<A, E>): Effect.Effect<A, E> =>
  Effect.acquireRelease(
    Effect.sync(() => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-vault-flow-"))),
    (dir) => Effect.sync(() => NodeFS.rmSync(dir, { recursive: true, force: true })),
  ).pipe(Effect.flatMap(use), Effect.scoped);

const seedThreadAndRun = Effect.gen(function* () {
  const store = yield* ProjectionStore.ProjectionStoreV2;
  const projection = idleThreadProjection(shell as never);
  yield* store.apply({
    id: EventId.make("seed-vault-thread"),
    type: "thread.created",
    threadId,
    occurredAt: now,
    payload: projection.thread,
  });
  yield* store.apply({
    id: EventId.make("seed-vault-run"),
    type: "run.created",
    threadId,
    occurredAt: now,
    payload: run,
  });
});

const makeServiceLayer = (cards: Queue.Queue<CardRecord>) =>
  OrchestratorMcpService.layer.pipe(
    Layer.provide(
      Layer.effect(
        ThreadManagementService.ThreadManagementService,
        Effect.map(ThreadManagementService.ThreadManagementService, (real) =>
          ThreadManagementService.ThreadManagementService.of({
            ...real,
            dispatch: (command) =>
              real
                .dispatch(command)
                .pipe(
                  Effect.tap(() =>
                    command.type === "secret_request.record" && command.secretStatus === "pending"
                      ? Queue.offer(cards, command)
                      : Effect.void,
                  ),
                ),
          }),
        ),
      ),
    ),
  );

it.layer(layerBase)("vault MCP flow", (it) => {
  it.effect.skipIf(!hasKeepassxc)(
    "same-project use opens no card, other-project use asks once and does not add the project",
    () =>
      Effect.gen(function* () {
        yield* seedThreadAndRun;
        const cards = yield* Queue.unbounded<CardRecord>();
        const service = yield* OrchestratorMcpService.OrchestratorMcpService.pipe(
          Effect.provide(makeServiceLayer(cards)),
        );
        const vault = yield* Vault.Vault;
        const secretRequests = yield* SecretRequests.SecretRequests;
        yield* vault.agentSave({
          name: "Same Project FAKE",
          secret: "FAKE_SAME_SECRET",
          projectId,
        });
        yield* vault.agentSave({
          name: "Other Project FAKE",
          secret: "FAKE_OTHER_SECRET",
          projectId: otherProjectId,
        });

        const listed = yield* service.vaultList(okScope, {});
        expect(listed.entries).toEqual([
          { name: "Other Project FAKE", username: "", url: "", needsApproval: true },
          { name: "Same Project FAKE", username: "", url: "", needsApproval: false },
        ]);

        const direct = yield* service.vaultUse(okScope, {
          name: "Same Project FAKE",
          reason: "Use it now.",
          clientRequestId: "same-direct",
        });
        expect(direct).toMatchObject({ status: "saved" });
        expect("file" in direct && typeof direct.file === "string").toBe(true);
        if ("file" in direct && direct.file !== undefined) {
          expect(yield* Effect.promise(() => NodeFS.promises.readFile(direct.file!, "utf8"))).toBe(
            "FAKE_SAME_SECRET",
          );
        }
        expect(JSON.stringify(direct)).not.toContain("FAKE_SAME_SECRET");
        const noCard = yield* Queue.poll(cards);
        expect(noCard._tag).toBe("None");

        const ask = yield* service
          .vaultUse(okScope, {
            name: "Other Project FAKE",
            reason: "Deploy with it.",
            clientRequestId: "other-1",
          })
          .pipe(Effect.forkChild({ startImmediately: true }));
        const card = yield* Queue.take(cards);
        expect(card).toMatchObject({
          type: "secret_request.record",
          secretStatus: "pending",
          label: "Other Project FAKE",
          reason: "Deploy with it.",
          vault: {
            action: "use",
            name: "Other Project FAKE",
            project: projectId,
            input: false,
          },
        });
        expect(JSON.stringify(card)).not.toContain("FAKE_OTHER_SECRET");

        yield* secretRequests.answer({
          threadId,
          turnItemId: card.turnItemId,
          answer: { type: "approve" },
        });
        yield* TestClock.adjust("1 second");
        const approved = yield* Fiber.join(ask);
        expect(approved).toMatchObject({ status: "saved" });
        expect("file" in approved && typeof approved.file === "string").toBe(true);
        if ("file" in approved && approved.file !== undefined) {
          expect(
            yield* Effect.promise(() => NodeFS.promises.readFile(approved.file!, "utf8")),
          ).toBe("FAKE_OTHER_SECRET");
        }
        expect(JSON.stringify(approved)).not.toContain("FAKE_OTHER_SECRET");
        const stillOther = yield* vault.agentRead({ name: "Other Project FAKE" });
        expect(stillOther.projectIds).toEqual([otherProjectId]);

        const second = yield* service
          .vaultUse(okScope, {
            name: "Other Project FAKE",
            reason: "Use it again.",
            clientRequestId: "other-2",
          })
          .pipe(Effect.forkChild({ startImmediately: true }));
        const secondCard = yield* Queue.take(cards);
        yield* secretRequests.answer({
          threadId,
          turnItemId: secondCard.turnItemId,
          answer: { type: "decline" },
        });
        yield* TestClock.adjust("1 second");
        const declined = yield* Fiber.join(second);
        expect(declined).toEqual({
          status: "declined",
          note: SECRET_REQUEST_UNSAVED_NOTE.declined,
        });
        expect("file" in declined).toBe(false);
        expect("secretRef" in declined).toBe(false);
        expect((yield* vault.agentRead({ name: "Other Project FAKE" })).projectIds).toEqual([
          otherProjectId,
        ]);
      }),
  );

  it.effect.skipIf(!hasKeepassxc)(
    "other-project use returns nothing on timeout or a cancelled run",
    () =>
      Effect.gen(function* () {
        yield* seedThreadAndRun;
        const cards = yield* Queue.unbounded<CardRecord>();
        const service = yield* OrchestratorMcpService.OrchestratorMcpService.pipe(
          Effect.provide(makeServiceLayer(cards)),
        );
        const vault = yield* Vault.Vault;
        yield* vault.agentSave({
          name: "Timed Out FAKE",
          secret: "FAKE_TIMED_SECRET",
          projectId: otherProjectId,
        });

        const timedOut = yield* service
          .vaultUse(okScope, {
            name: "Timed Out FAKE",
            reason: "No answer.",
            timeoutMs: 1_000,
            clientRequestId: "timeout-1",
          })
          .pipe(Effect.forkChild({ startImmediately: true }));
        yield* Queue.take(cards);
        yield* TestClock.adjust("2 seconds");
        const timeoutResult = yield* Fiber.join(timedOut);
        expect(timeoutResult).toEqual({
          status: "timed_out",
          note: SECRET_REQUEST_UNSAVED_NOTE.timed_out,
        });
        expect("file" in timeoutResult).toBe(false);

        const cancelled = yield* service
          .vaultUse(okScope, {
            name: "Timed Out FAKE",
            reason: "Run ends.",
            timeoutMs: 60_000,
            clientRequestId: "cancel-1",
          })
          .pipe(Effect.forkChild({ startImmediately: true }));
        const cancelledCard = yield* Queue.take(cards);
        expect(cancelledCard.vault?.action).toBe("use");
        const store = yield* ProjectionStore.ProjectionStoreV2;
        yield* store.apply({
          id: EventId.make("seed-vault-run-done"),
          type: "run.updated",
          threadId,
          occurredAt: now,
          payload: { ...run, status: "completed", completedAt: now },
        });
        yield* TestClock.adjust("1 second");
        const cancelledResult = yield* Fiber.join(cancelled);
        expect(cancelledResult).toEqual({
          status: "cancelled",
          note: SECRET_REQUEST_UNSAVED_NOTE.cancelled,
        });
        expect("file" in cancelledResult).toBe(false);
      }),
  );

  it.effect.skipIf(!hasKeepassxc)(
    "save always asks, keeps the secret out of events, projections, and the tool result, and approval-only files keep their value",
    () =>
      Effect.gen(function* () {
        yield* seedThreadAndRun;
        const cards = yield* Queue.unbounded<CardRecord>();
        const service = yield* OrchestratorMcpService.OrchestratorMcpService.pipe(
          Effect.provide(makeServiceLayer(cards)),
        );
        const vault = yield* Vault.Vault;
        const secretRequests = yield* SecretRequests.SecretRequests;
        const sql = yield* SqlClient.SqlClient;

        const secretValue = "FAKE_SAVED_INPUT_SECRET";
        const saving = yield* service
          .vaultSave(okScope, {
            name: "Input Saved FAKE",
            username: "alice",
            url: "https://vault.example/input",
            reason: "Save the token.",
            clientRequestId: "save-input",
          })
          .pipe(Effect.forkChild({ startImmediately: true }));
        const inputCard = yield* Queue.take(cards);
        expect(inputCard).toMatchObject({
          type: "secret_request.record",
          secretStatus: "pending",
          label: "Input Saved FAKE",
          reason: "Save the token.",
          vault: {
            action: "save",
            name: "Input Saved FAKE",
            project: projectId,
            input: true,
          },
        });
        expect(inputCard.vault?.replaces).toBeUndefined();
        yield* secretRequests.answer({
          threadId,
          turnItemId: inputCard.turnItemId,
          answer: { type: "save", secret: secretValue },
        });
        yield* TestClock.adjust("1 second");
        const saved = yield* Fiber.join(saving);
        expect(saved).toEqual({
          status: "saved",
          name: "Input Saved FAKE",
          replaced: false,
        });
        expect(JSON.stringify(saved)).not.toContain(secretValue);
        expect(JSON.stringify(inputCard)).not.toContain(secretValue);
        const stored = yield* vault.agentRead({ name: "Input Saved FAKE" });
        expect(stored.secret).toBe(secretValue);
        expect(stored.username).toBe("alice");
        expect(stored.url).toBe("https://vault.example/input");
        expect(stored.projectIds).toEqual([projectId]);

        yield* withTempDir((dir) =>
          Effect.gen(function* () {
            const file = NodePath.join(dir, "secret.txt");
            NodeFS.writeFileSync(file, "FAKE_FROM_FILE\n");
            const fileSaving = yield* service
              .vaultSave(okScope, {
                name: "Input Saved FAKE",
                file,
                reason: "Replace from file.",
                clientRequestId: "save-file",
              })
              .pipe(Effect.forkChild({ startImmediately: true }));
            const fileCard = yield* Queue.take(cards);
            expect(fileCard).toMatchObject({
              type: "secret_request.record",
              label: "Input Saved FAKE",
              reason: "Replace from file.",
              vault: {
                action: "save",
                name: "Input Saved FAKE",
                project: projectId,
                replaces: true,
                file,
                input: false,
              },
            });
            expect(JSON.stringify(fileCard)).not.toContain("FAKE_FROM_FILE");
            yield* secretRequests.answer({
              threadId,
              turnItemId: fileCard.turnItemId,
              answer: { type: "approve" },
            });
            yield* TestClock.adjust("1 second");
            const replaced = yield* Fiber.join(fileSaving);
            expect(replaced).toEqual({
              status: "saved",
              name: "Input Saved FAKE",
              replaced: true,
            });
            expect(JSON.stringify(replaced)).not.toContain("FAKE_FROM_FILE");
            const afterReplace = yield* vault.agentRead({ name: "Input Saved FAKE" });
            expect(afterReplace.secret).toBe("FAKE_FROM_FILE");
            expect(afterReplace.username).toBe("alice");
            expect(afterReplace.url).toBe("https://vault.example/input");
            expect(afterReplace.projectIds).toEqual([projectId]);
          }),
        );

        const tables = yield* sql<{ readonly name: string }>`
          SELECT name FROM sqlite_master
          WHERE type = 'table' AND name LIKE 'orchestration%'
        `;
        let persisted = "";
        for (const table of tables) {
          persisted += JSON.stringify(yield* sql`SELECT * FROM ${sql(table.name)}`);
        }
        expect(persisted).not.toContain(secretValue);
        expect(persisted).not.toContain("FAKE_FROM_FILE");
        expect(persisted).not.toContain("FAKE_OTHER_SECRET");
      }),
  );
});
