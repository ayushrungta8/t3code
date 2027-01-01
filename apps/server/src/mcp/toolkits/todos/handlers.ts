import {
  TASKWARRIOR_INSTALL_MESSAGE,
  taskwarriorOutdatedMessage,
  type TodoError,
  type TodoItem,
} from "@t3tools/contracts/todo";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";
import * as Todos from "../../../todos.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { TodoToolkit } from "./tools.ts";

const toFailure = (error: TodoError) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message: error.message });

const linkedCallers = { refused: "change this environment's to-dos" } as const;

const withLinks = Effect.fnUntraced(function* (
  scope: McpInvocationContext.McpInvocationScope,
  threads: ThreadManagementService.ThreadManagementService["Service"],
  items: ReadonlyArray<TodoItem>,
) {
  const threadIds = [
    ...new Set(items.flatMap((item) => (item.threadId === undefined ? [] : [item.threadId]))),
  ];
  const shells = yield* Effect.forEach(
    threadIds,
    (threadId) => threads.getThreadShell(threadId).pipe(Effect.orElseSucceed(() => null)),
    { concurrency: "unbounded" },
  );
  const titles = new Map(
    shells.flatMap((shell) => (shell === null ? [] : [[shell.id, shell.title] as const])),
  );
  return items.map((item) => ({
    ...item,
    ...(item.threadId === undefined
      ? {}
      : {
          link: McpInvocationContext.threadLinkFor(scope, item.threadId, titles.get(item.threadId)),
        }),
  }));
});

const searchText = (item: TodoItem) =>
  [
    item.id,
    item.text,
    item.projectId ?? "",
    item.threadId ?? "",
    item.createdAt,
    item.updatedAt,
    item.completedAt ?? "",
    item.done ? "done" : "open",
  ]
    .join("\n")
    .toLowerCase();

export const layer = McpToolAccess.toLayer(TodoToolkit, {
  t3_todo_add: McpToolAccess.writes(
    ({ text, projectId }) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const threads = yield* ThreadManagementService.ThreadManagementService;
        const todos = yield* Todos.TodoService;
        const threadId = scope.thread?.threadId;
        let resolvedProjectId = projectId;
        if (resolvedProjectId === undefined && threadId !== undefined) {
          const shell = yield* threads
            .getThreadShell(threadId)
            .pipe(Effect.orElseSucceed(() => null));
          if (shell !== null) resolvedProjectId = shell.projectId;
        }
        const item = yield* todos
          .add({
            text,
            ...(resolvedProjectId === undefined ? {} : { projectId: resolvedProjectId }),
            ...(threadId === undefined ? {} : { threadId }),
          })
          .pipe(Effect.mapError(toFailure));
        const [withLink] = yield* withLinks(scope, threads, [item]);
        return withLink!;
      }),
    { linkedCallers },
  ),
  t3_todo_list: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const threads = yield* ThreadManagementService.ThreadManagementService;
      const todos = yield* Todos.TodoService;
      const { availability, items } = yield* todos.list().pipe(Effect.mapError(toFailure));
      if (availability.status === "missing") {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: TASKWARRIOR_INSTALL_MESSAGE,
        });
      }
      if (availability.status === "outdated") {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: taskwarriorOutdatedMessage(availability.version),
        });
      }
      const state = input.state ?? "open";
      const limit = input.limit ?? 50;
      const query = input.query?.trim().toLowerCase();
      const matched = items.filter((item) => {
        if (state === "open" && item.done) return false;
        if (state === "done" && !item.done) return false;
        if (input.projectId !== undefined && item.projectId !== input.projectId) return false;
        if (query !== undefined && query !== "" && !searchText(item).includes(query)) return false;
        return true;
      });
      return {
        items: yield* withLinks(scope, threads, matched.slice(0, limit)),
        truncated: matched.length > limit,
      };
    }),
  ),
  t3_todo_update: McpToolAccess.writes(
    ({ id, text, projectId, done }) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const threads = yield* ThreadManagementService.ThreadManagementService;
        const todos = yield* Todos.TodoService;
        if (text === undefined && projectId === undefined && done === undefined) {
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: "Give `text`, `projectId`, or `done`.",
          });
        }
        let item: TodoItem | undefined;
        if (text !== undefined || projectId !== undefined) {
          item = yield* todos
            .edit({
              id,
              ...(text === undefined ? {} : { text }),
              ...(projectId === undefined ? {} : { projectId }),
            })
            .pipe(Effect.mapError(toFailure));
        }
        if (done !== undefined) {
          item = yield* todos.setDone({ id, done }).pipe(Effect.mapError(toFailure));
        }
        const [withLink] = yield* withLinks(scope, threads, [item!]);
        return withLink!;
      }),
    { linkedCallers },
  ),
  t3_todo_delete: McpToolAccess.writes(
    ({ id }) =>
      Todos.TodoService.pipe(
        Effect.flatMap((todos) => todos.delete(id)),
        Effect.mapError(toFailure),
      ),
    { linkedCallers },
  ),
});
