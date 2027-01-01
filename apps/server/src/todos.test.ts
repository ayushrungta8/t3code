// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/process-env-in-effect -- probes the local Taskwarrior binary, creates temp state dirs and hides task from PATH for the missing-state test
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProjectId, ThreadId, TodoId } from "@t3tools/contracts/baseSchemas";
import { TASKWARRIOR_INSTALL_MESSAGE, type TodoItem } from "@t3tools/contracts/todo";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import * as ServerConfig from "./config.ts";
import * as ProcessRunner from "./processRunner.ts";
import * as Todos from "./todos.ts";

const hasTask =
  NodeChildProcess.spawnSync("task", ["--version"], { encoding: "utf8" }).status === 0;

const isoDate = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

const layerFor = (baseDir: string) =>
  Todos.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        ProcessRunner.layer,
        NodeCrypto.layerSecureRandom,
        ServerConfig.layerTest(process.cwd(), baseDir),
      ).pipe(Layer.provideMerge(NodeServices.layer)),
    ),
    Layer.orDie,
  );

const withTempDir = <A, E>(use: (baseDir: string) => Effect.Effect<A, E>): Effect.Effect<A, E> =>
  Effect.acquireRelease(
    Effect.sync(() => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-todos-"))),
    (dir) => Effect.sync(() => NodeFS.rmSync(dir, { recursive: true, force: true })),
  ).pipe(Effect.flatMap(use), Effect.scoped);

interface TodoTestEnvironment {
  readonly todos: Todos.TodoService["Service"];
  readonly config: ServerConfig.ServerConfig["Service"];
  readonly runner: ProcessRunner.ProcessRunner["Service"];
  readonly path: Path.Path;
}

const withTodos = <A, E>(
  use: (env: TodoTestEnvironment, baseDir: string) => Effect.Effect<A, E>,
): Effect.Effect<A, E> =>
  withTempDir((baseDir) =>
    Effect.gen(function* () {
      const todos = yield* Todos.TodoService;
      const config = yield* ServerConfig.ServerConfig;
      const runner = yield* ProcessRunner.ProcessRunner;
      const path = yield* Path.Path;
      return yield* use({ todos, config, runner, path }, baseDir);
    }).pipe(Effect.provide(layerFor(baseDir))),
  );

const byText = (items: ReadonlyArray<TodoItem>, text: string) =>
  items.find((item) => item.text === text);

it.live.skipIf(!hasTask)("adds, edits, finishes, reopens, and deletes to-dos", () =>
  withTodos(({ todos }) =>
    Effect.gen(function* () {
      const initial = yield* todos.list();
      assert.strictEqual(initial.availability.status, "ready");
      assert.deepStrictEqual(initial.items, []);

      const added = yield* todos.add({ text: "  Buy milk  " });
      assert.strictEqual(added.text, "Buy milk");
      assert.isFalse(added.done);
      assert.isUndefined(added.projectId);
      assert.isUndefined(added.threadId);
      assert.isUndefined(added.completedAt);
      assert.isTrue(isoDate.test(added.createdAt));
      assert.isTrue(isoDate.test(added.updatedAt));

      const projectId = ProjectId.make("project:home");
      const threadId = ThreadId.make("thread:kitchen");
      const withProject = yield* todos.add({
        text: "Water plants",
        projectId,
        threadId,
      });
      assert.strictEqual(withProject.projectId, projectId);
      assert.strictEqual(withProject.threadId, threadId);

      const edited = yield* todos.edit({
        id: added.id,
        text: "Buy oat milk",
        projectId,
      });
      assert.strictEqual(edited.text, "Buy oat milk");
      assert.strictEqual(edited.projectId, projectId);
      assert.strictEqual(edited.createdAt, added.createdAt);

      const textOnly = yield* todos.edit({ id: added.id, text: "Buy soy milk" });
      assert.strictEqual(textOnly.projectId, projectId);

      const cleared = yield* todos.edit({ id: added.id, projectId: null });
      assert.strictEqual(cleared.text, "Buy soy milk");
      assert.isUndefined(cleared.projectId);

      const keptThread = yield* todos.edit({ id: withProject.id, text: "Water ferns" });
      assert.strictEqual(keptThread.threadId, threadId);
      assert.strictEqual(keptThread.projectId, projectId);

      const done = yield* todos.setDone({ id: added.id, done: true });
      assert.isTrue(done.done);
      assert.isDefined(done.completedAt);
      const doneAgain = yield* todos.setDone({ id: added.id, done: true });
      assert.deepStrictEqual(doneAgain, done);

      const finished = yield* todos.list();
      assert.strictEqual(finished.items.find((item) => item.id === added.id)?.done, true);
      assert.strictEqual(finished.items.at(-1)?.id, added.id);

      const reopened = yield* todos.setDone({ id: added.id, done: false });
      assert.isFalse(reopened.done);
      assert.isUndefined(reopened.completedAt);
      const reopenedAgain = yield* todos.setDone({ id: added.id, done: false });
      assert.deepStrictEqual(reopenedAgain, reopened);

      const deleted = yield* todos.delete(added.id);
      assert.deepStrictEqual(deleted, { id: added.id });
      const afterDelete = yield* todos.list();
      assert.isUndefined(afterDelete.items.find((item) => item.id === added.id));

      const deletedAgain = yield* todos.delete(added.id).pipe(Effect.flip);
      assert.include(deletedAgain.message, "was deleted");
      const unknown = TodoId.make("00000000-0000-4000-8000-000000000000");
      const unknownDelete = yield* todos.delete(unknown).pipe(Effect.flip);
      assert.include(unknownDelete.message, "No to-do item has id");
      const unknownEdit = yield* todos.edit({ id: unknown, text: "x" }).pipe(Effect.flip);
      assert.include(unknownEdit.message, "No to-do item has id");
      const unknownDone = yield* todos.setDone({ id: unknown, done: true }).pipe(Effect.flip);
      assert.include(unknownDone.message, "No to-do item has id");
    }),
  ),
);

it.live.skipIf(!hasTask)("round-trips odd text without Taskwarrior parsing it", () =>
  withTodos(({ todos, config, runner, path }) =>
    Effect.gen(function* () {
      const taskrc = path.join(config.stateDir, "todos", "taskrc");
      const taskdata = path.join(config.stateDir, "todos", "data");
      const texts = [
        "project:evil +tag due:tomorrow",
        "rc.data.location=/tmp/x",
        `quotes " ' \\ back\\slash`,
        "-- -rf /; $(touch /tmp/pwn) `id`",
        "line1\nline2\ttab",
        "emoji 🚀 हिंदी العربية",
        '[brackets] {"json":1} &open; &dquot;',
        "<b>&amp;</b>",
        "/from/to/g (a or b) and 1+1",
        "https://x.y/?a=b&c=d#e",
      ];

      for (const text of texts) {
        const added = yield* todos.add({ text });
        assert.strictEqual(added.text, text);
        const raw = yield* runner.run({
          command: "task",
          args: [added.id, "export"],
          env: { TASKRC: taskrc, TASKDATA: taskdata },
          timeout: "15 seconds",
        });
        assert.strictEqual(raw.code, 0);
        const tasks = JSON.parse(raw.stdout) as Array<Record<string, unknown>>;
        assert.strictEqual(tasks.length, 1);
        assert.strictEqual(tasks[0]?.description, text);
        assert.isFalse("tags" in tasks[0]!);
        assert.isFalse("due" in tasks[0]!);
      }

      const listed = yield* todos.list();
      assert.strictEqual(listed.items.length, texts.length);
      for (const text of texts) {
        assert.isDefined(byText(listed.items, text));
      }

      const trimmed = yield* todos.add({ text: "  lead trail  " });
      assert.strictEqual(trimmed.text, "lead trail");
    }),
  ),
);

it.live.skipIf(!hasTask)("keeps all 20 concurrent adds", () =>
  withTodos(({ todos }) =>
    Effect.gen(function* () {
      const created = yield* Effect.forEach(
        Array.from({ length: 20 }, (_, index) => index),
        (index) => todos.add({ text: `Concurrent ${index}` }),
        { concurrency: "unbounded" },
      );
      assert.strictEqual(new Set(created.map((item) => item.id)).size, 20);
      const listed = yield* todos.list();
      const concurrent = listed.items.filter((item) => item.text.startsWith("Concurrent "));
      assert.strictEqual(concurrent.length, 20);
      assert.strictEqual(new Set(concurrent.map((item) => item.text)).size, 20);
    }),
  ),
);

it.live.skipIf(!hasTask)("a second service instance sees the same data", () =>
  withTempDir((baseDir) =>
    Effect.gen(function* () {
      const added = yield* Effect.gen(function* () {
        const todos = yield* Todos.TodoService;
        return yield* todos.add({ text: "Survives restart" });
      }).pipe(Effect.provide(layerFor(baseDir)));

      const listed = yield* Effect.gen(function* () {
        const todos = yield* Todos.TodoService;
        return yield* todos.list();
      }).pipe(Effect.provide(layerFor(baseDir)));

      assert.strictEqual(listed.availability.status, "ready");
      const found = listed.items.find((item) => item.id === added.id);
      assert.strictEqual(found?.text, "Survives restart");
      assert.isFalse(found?.done);
    }),
  ),
);

it.live.skipIf(!hasTask)("subscribeList emits the initial list and after a write", () =>
  withTodos(({ todos }) =>
    Effect.gen(function* () {
      const first = yield* Deferred.make<void>();
      const seen = yield* todos.subscribeList().pipe(
        Stream.tap((list) =>
          list.items.length === 0
            ? Deferred.succeed(first, undefined).pipe(Effect.asVoid)
            : Effect.void,
        ),
        Stream.take(2),
        Stream.runCollect,
        Effect.forkChild,
      );
      yield* Deferred.await(first);
      yield* todos.add({ text: "Watched" });
      const lists = Array.from(yield* Fiber.join(seen));
      assert.strictEqual(lists.length, 2);
      assert.deepStrictEqual(lists[0]?.items, []);
      assert.deepStrictEqual(
        lists[1]?.items.map((item) => item.text),
        ["Watched"],
      );
    }),
  ),
);

it.live("reports missing Taskwarrior and fails writes with the install fix", () =>
  withTodos(({ todos }, baseDir) =>
    Effect.gen(function* () {
      const originalPath = process.env.PATH;
      process.env.PATH = baseDir;
      yield* Effect.gen(function* () {
        assert.deepStrictEqual(yield* todos.list(), {
          availability: { status: "missing" },
          items: [],
        });
        const [initial] = Array.from(
          yield* todos.subscribeList().pipe(Stream.take(1), Stream.runCollect),
        );
        assert.deepStrictEqual(initial, { availability: { status: "missing" }, items: [] });
        const failure = yield* todos.add({ text: "Needs Taskwarrior" }).pipe(Effect.flip);
        assert.strictEqual(failure.message, TASKWARRIOR_INSTALL_MESSAGE);
        const editFailure = yield* todos
          .edit({ id: TodoId.make("00000000-0000-4000-8000-000000000000"), text: "x" })
          .pipe(Effect.flip);
        assert.strictEqual(editFailure.message, TASKWARRIOR_INSTALL_MESSAGE);
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            if (originalPath === undefined) delete process.env.PATH;
            else process.env.PATH = originalPath;
          }),
        ),
      );
    }),
  ),
);
