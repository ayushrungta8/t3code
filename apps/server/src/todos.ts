import { ProjectId, ThreadId, TodoId } from "@t3tools/contracts/baseSchemas";
import {
  TASKWARRIOR_INSTALL_MESSAGE,
  taskwarriorOutdatedMessage,
  TodoError,
  type TodoAddInput,
  type TodoAvailability,
  type TodoEditInput,
  type TodoItem,
  type TodoListResult,
  type TodoSetDoneInput,
} from "@t3tools/contracts/todo";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SecureRandom from "effect/crypto/SecureRandom";

import * as ServerConfig from "./config.ts";
import * as ProcessRunner from "./processRunner.ts";

const TASK_TIMEOUT = "15 seconds";

export class TodoService extends Context.Service<
  TodoService,
  {
    readonly list: () => Effect.Effect<TodoListResult, TodoError>;
    readonly subscribeList: () => Stream.Stream<TodoListResult, TodoError>;
    readonly add: (input: TodoAddInput) => Effect.Effect<TodoItem, TodoError>;
    readonly edit: (input: TodoEditInput) => Effect.Effect<TodoItem, TodoError>;
    readonly setDone: (input: TodoSetDoneInput) => Effect.Effect<TodoItem, TodoError>;
    readonly delete: (id: TodoId) => Effect.Effect<{ readonly id: TodoId }, TodoError>;
  }
>()("t3/todos/TodoService") {}

const StoredTask = Schema.Struct({
  uuid: TodoId,
  description: Schema.String,
  status: Schema.String,
  entry: Schema.optional(Schema.String),
  modified: Schema.optional(Schema.String),
  end: Schema.optional(Schema.String),
  t3project: Schema.optional(Schema.String),
  t3thread: Schema.optional(Schema.String),
});
type StoredTask = typeof StoredTask.Type;

const decodeStoredTask = Schema.decodeUnknownOption(StoredTask);
const decodeExport = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Array(Schema.Record(Schema.String, Schema.Json))),
);
const decodeTodoId = Schema.decodeUnknownEffect(TodoId);

type RawTask = Record<string, unknown>;

const fail = (message: string, extra?: { todoId?: TodoId; cause?: unknown }) =>
  new TodoError({ message, ...extra });

const isTaskNotFound = (error: ProcessRunner.ProcessRunError) =>
  error._tag === "ProcessSpawnError" &&
  PlatformError.isPlatformError(error.cause) &&
  error.cause.reason._tag === "NotFound";

const parseTaskDate = (value: string | undefined): string | undefined => {
  if (value === undefined) return undefined;
  const match = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(value);
  if (match !== null) {
    return `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}.000Z`;
  }
  return /^\d{4}-\d{2}-\d{2}T/.test(value) ? value : undefined;
};

const toTodoItem = (task: StoredTask): TodoItem | undefined => {
  const createdAt = parseTaskDate(task.entry ?? task.modified);
  const updatedAt = parseTaskDate(task.modified ?? task.entry);
  if (createdAt === undefined || updatedAt === undefined) return undefined;
  const completedAt = task.status === "completed" ? parseTaskDate(task.end) : undefined;
  return {
    id: task.uuid,
    text: task.description,
    done: task.status === "completed",
    ...(task.t3project === undefined || task.t3project === ""
      ? {}
      : { projectId: ProjectId.make(task.t3project) }),
    ...(task.t3thread === undefined || task.t3thread === ""
      ? {}
      : { threadId: ThreadId.make(task.t3thread) }),
    createdAt,
    updatedAt,
    ...(completedAt === undefined ? {} : { completedAt }),
  };
};

const compareDesc = (a: string, b: string) => (a === b ? 0 : a < b ? 1 : -1);

const compareTodoItems = (a: TodoItem, b: TodoItem) => compareDesc(a.id, b.id);

const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const runner = yield* ProcessRunner.ProcessRunner;
  const config = yield* ServerConfig.ServerConfig;
  const random = yield* SecureRandom.SecureRandom;
  const changes = yield* PubSub.sliding<void>(1);
  const notifyChanged = PubSub.publish(changes, undefined).pipe(Effect.asVoid);
  const writes = yield* Semaphore.make(1);

  const todosDir = path.join(config.stateDir, "todos");
  const dataDir = path.join(todosDir, "data");
  const taskrcPath = path.join(todosDir, "taskrc");
  const taskrc = [
    `data.location=${dataDir}`,
    "confirmation=off",
    "bulk=0",
    "hooks=off",
    "verbose=nothing",
    "json.array=on",
    "recurrence=off",
    "recurrence.confirmation=no",
    "dependency.confirmation=no",
    "gc=off",
    "color=off",
    "news.version=99.0.0",
    "uda.t3project.type=string",
    "uda.t3project.label=project",
    "uda.t3thread.type=string",
    "uda.t3thread.label=thread",
    "",
  ].join("\n");

  yield* fileSystem.makeDirectory(dataDir, { recursive: true }).pipe(
    Effect.andThen(() => fileSystem.writeFileString(taskrcPath, taskrc)),
    Effect.orDie,
  );

  const runTask = (args: ReadonlyArray<string>, stdin?: string) =>
    runner.run({
      command: "task",
      args,
      ...(stdin === undefined ? {} : { stdin }),
      env: { TASKRC: taskrcPath, TASKDATA: dataDir },
      timeout: TASK_TIMEOUT,
    });

  const detectAvailability = Effect.fn("TodoService.detectAvailability")(function* () {
    const versionRun = yield* runTask(["--version"]).pipe(
      Effect.matchEffect({
        onSuccess: (result) => Effect.succeed({ found: true as const, result }),
        onFailure: (error) =>
          isTaskNotFound(error)
            ? Effect.succeed({ found: false as const })
            : Effect.fail(fail("Could not check for Taskwarrior.", { cause: error })),
      }),
    );
    if (!versionRun.found) {
      return { status: "missing" } satisfies TodoAvailability;
    }
    if (versionRun.result.code !== 0) {
      return yield* fail("Could not check for Taskwarrior.", {
        cause: new Error(versionRun.result.stderr.trim() || versionRun.result.stdout.trim()),
      });
    }
    const output = versionRun.result.stdout.trim() || versionRun.result.stderr.trim();
    const match = /(\d+)\.(\d+)(?:\.(\d+))?/.exec(output) ?? /(\d+)/.exec(output);
    const major = match?.[1] === undefined ? NaN : Number(match[1]);
    const version = match?.[0] ?? output;
    return major >= 3
      ? ({ status: "ready" } satisfies TodoAvailability)
      : ({ status: "outdated", version } satisfies TodoAvailability);
  });

  const requireReady = Effect.gen(function* () {
    const availability = yield* detectAvailability();
    if (availability.status === "missing") {
      return yield* fail(TASKWARRIOR_INSTALL_MESSAGE);
    }
    if (availability.status === "outdated") {
      return yield* fail(taskwarriorOutdatedMessage(availability.version));
    }
    return availability;
  });

  const runExport = (
    filter: ReadonlyArray<string>,
  ): Effect.Effect<ReadonlyArray<RawTask>, TodoError> =>
    runTask([...filter, "export"]).pipe(
      Effect.mapError((cause) => fail("Could not read to-do items.", { cause })),
      Effect.flatMap((result) => {
        if (result.code !== 0) {
          return Effect.fail(
            fail("Could not read to-do items.", {
              cause: new Error(result.stderr.trim() || result.stdout.trim()),
            }),
          );
        }
        return decodeExport(result.stdout).pipe(
          Effect.mapError((cause) => fail("Could not read to-do items.", { cause })),
        );
      }),
    );

  const findTask = (id: TodoId): Effect.Effect<RawTask | undefined, TodoError> =>
    runExport([id]).pipe(Effect.map((rows) => rows.find((row) => row.uuid === id)));

  const requireTask = Effect.fn("TodoService.requireTask")(function* (id: TodoId) {
    const raw = yield* findTask(id);
    if (raw === undefined) {
      return yield* fail(`No to-do item has id ${id}.`, { todoId: id });
    }
    if (raw.status === "deleted") {
      return yield* fail(`To-do item ${id} was deleted.`, { todoId: id });
    }
    return raw;
  });

  const requireItem = (raw: RawTask, id: TodoId): Effect.Effect<TodoItem, TodoError> => {
    const decoded = decodeStoredTask(raw);
    if (Option.isNone(decoded)) {
      return Effect.fail(fail("Could not read the to-do item.", { todoId: id }));
    }
    const item = toTodoItem(decoded.value);
    return item === undefined
      ? Effect.fail(fail("Could not read the to-do item.", { todoId: id }))
      : Effect.succeed(item);
  };

  const validateId = (id: TodoId) =>
    decodeTodoId(id).pipe(Effect.mapError(() => fail("That is not a valid to-do id.")));

  const cleanText = (value: string): Effect.Effect<string, TodoError> => {
    const text = value.trim();
    return text.length === 0 || text.length > 4000
      ? Effect.fail(fail("A to-do item needs between 1 and 4000 characters of text."))
      : Effect.succeed(text);
  };

  const importTask = (task: RawTask): Effect.Effect<void, TodoError> =>
    runTask(["import", "-"], JSON.stringify(task)).pipe(
      Effect.mapError((cause) => fail("Could not save the to-do item.", { cause })),
      Effect.flatMap((result) =>
        result.code === 0
          ? Effect.void
          : Effect.fail(
              fail("Could not save the to-do item.", {
                cause: new Error(result.stderr.trim() || result.stdout.trim()),
              }),
            ),
      ),
    );

  const list = Effect.fn("TodoService.list")(function* () {
    const availability = yield* detectAvailability();
    if (availability.status !== "ready") {
      return { availability, items: [] } satisfies TodoListResult;
    }
    const rows = yield* runExport(["(", "status:pending", "or", "status:completed", ")"]);
    const items = rows.flatMap((raw) => {
      const decoded = decodeStoredTask(raw);
      if (Option.isNone(decoded)) return [];
      const item = toTodoItem(decoded.value);
      return item === undefined ? [] : [item];
    });
    const open = items
      .filter((item) => !item.done)
      .sort(
        (a, b) =>
          compareDesc(a.createdAt, b.createdAt) ||
          compareDesc(a.updatedAt, b.updatedAt) ||
          compareTodoItems(a, b),
      );
    const done = items
      .filter((item) => item.done)
      .sort(
        (a, b) =>
          compareDesc(a.completedAt ?? a.updatedAt, b.completedAt ?? b.updatedAt) ||
          compareDesc(a.createdAt, b.createdAt) ||
          compareTodoItems(a, b),
      )
      .slice(0, 200);
    return { availability, items: [...open, ...done] } satisfies TodoListResult;
  });

  const subscribeList: TodoService["Service"]["subscribeList"] = () =>
    Stream.unwrap(
      Effect.gen(function* () {
        const subscription = yield* PubSub.subscribe(changes);
        return Stream.concat(
          Stream.fromEffect(list()),
          Stream.fromSubscription(subscription).pipe(Stream.mapEffect(() => list())),
        );
      }),
    );

  const exclusiveWrite = <A>(
    write: Effect.Effect<{ readonly value: A; readonly changed: boolean }, TodoError>,
  ): Effect.Effect<A, TodoError> =>
    Effect.uninterruptible(
      writes.withPermits(1)(
        write.pipe(
          Effect.tap(({ changed }) => (changed ? notifyChanged : Effect.void)),
          Effect.map(({ value }) => value),
        ),
      ),
    );

  const add: TodoService["Service"]["add"] = Effect.fn("TodoService.add")(function* (input) {
    const text = yield* cleanText(input.text);
    return yield* exclusiveWrite(
      Effect.gen(function* () {
        yield* requireReady;
        const id = yield* decodeTodoId(yield* random.uuidV4()).pipe(Effect.orDie);
        const task: RawTask = { uuid: id, description: text, status: "pending" };
        if (input.projectId !== undefined) task.t3project = input.projectId;
        if (input.threadId !== undefined) task.t3thread = input.threadId;
        yield* importTask(task);
        const raw = yield* requireTask(id);
        const item = yield* requireItem(raw, id);
        return { value: item, changed: true };
      }),
    );
  });

  const edit: TodoService["Service"]["edit"] = Effect.fn("TodoService.edit")(function* (input) {
    const id = yield* validateId(input.id);
    const text = input.text === undefined ? undefined : yield* cleanText(input.text);
    return yield* exclusiveWrite(
      Effect.gen(function* () {
        yield* requireReady;
        const raw = yield* requireTask(id);
        const next: RawTask = { ...raw };
        if (text !== undefined) next.description = text;
        if (input.projectId !== undefined) {
          if (input.projectId === null) delete next.t3project;
          else next.t3project = input.projectId;
        }
        yield* importTask(next);
        const saved = yield* requireTask(id);
        const item = yield* requireItem(saved, id);
        return { value: item, changed: true };
      }),
    );
  });

  const setDone: TodoService["Service"]["setDone"] = Effect.fn("TodoService.setDone")(
    function* (input) {
      const id = yield* validateId(input.id);
      return yield* exclusiveWrite(
        Effect.gen(function* () {
          yield* requireReady;
          const raw = yield* requireTask(id);
          const current = yield* requireItem(raw, id);
          if (current.done === input.done) {
            return { value: current, changed: false };
          }
          const result = yield* (
            input.done ? runTask([id, "done"]) : runTask([id, "modify", "status:pending"])
          ).pipe(
            Effect.mapError((cause) =>
              fail("Could not update the to-do item.", { todoId: id, cause }),
            ),
          );
          if (result.code !== 0) {
            return yield* fail("Could not update the to-do item.", {
              todoId: id,
              cause: new Error(result.stderr.trim() || result.stdout.trim()),
            });
          }
          const saved = yield* requireTask(id);
          const item = yield* requireItem(saved, id);
          return { value: item, changed: true };
        }),
      );
    },
  );

  const remove: TodoService["Service"]["delete"] = Effect.fn("TodoService.delete")(
    function* (inputId) {
      const id = yield* validateId(inputId);
      return yield* exclusiveWrite(
        Effect.gen(function* () {
          yield* requireReady;
          yield* requireTask(id);
          const result = yield* runTask([id, "delete"]).pipe(
            Effect.mapError((cause) =>
              fail("Could not delete the to-do item.", { todoId: id, cause }),
            ),
          );
          if (result.code !== 0) {
            return yield* fail("Could not delete the to-do item.", {
              todoId: id,
              cause: new Error(result.stderr.trim() || result.stdout.trim()),
            });
          }
          return { value: { id }, changed: true };
        }),
      );
    },
  );

  return TodoService.of({ list, subscribeList, add, edit, setDone, delete: remove });
});

export const layer = Layer.effect(TodoService, make);
