import { expect, it } from "@effect/vitest";
import { EnvironmentId, ProjectId, ThreadId, TodoId } from "@t3tools/contracts/baseSchemas";
import { TodoError, type TodoAddInput } from "@t3tools/contracts/todo";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as McpToolkitSupport from "../../../../testkit/McpToolkitSupport.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as Todos from "../../../todos.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { liveThreadShell } from "../../McpToolAccess.testkit.ts";
import * as TodoHandlers from "./handlers.ts";
import { TodoToolkit } from "./tools.ts";

const environmentId = EnvironmentId.make("environment:todos");
const threadId = ThreadId.make("thread:todos");
const projectId = ProjectId.make("project:todos");
const otherProjectId = ProjectId.make("project:other");
const todoId = TodoId.make("11111111-1111-4111-8111-111111111111");

const shell = { ...liveThreadShell(threadId), projectId, title: "Plan the week" };

it.effect("t3_todo_add records the caller's thread and defaults to its project", () => {
  const added: TodoAddInput[] = [];
  const fakeTodos = Todos.TodoService.of({
    list: () => Effect.succeed({ availability: { status: "ready" }, items: [] }),
    subscribeList: () => Stream.empty,
    add: (input) => {
      added.push(input);
      return Effect.succeed({
        id: todoId,
        text: input.text,
        done: false,
        ...(input.projectId === undefined ? {} : { projectId: input.projectId }),
        ...(input.threadId === undefined ? {} : { threadId: input.threadId }),
        createdAt: "2027-01-01T00:00:00.000Z",
        updatedAt: "2027-01-01T00:00:00.000Z",
      });
    },
    edit: () => Effect.fail(new TodoError({ message: "Not used in this test." })),
    setDone: () => Effect.fail(new TodoError({ message: "Not used in this test." })),
    delete: () => Effect.fail(new TodoError({ message: "Not used in this test." })),
  });

  const layerBase = McpToolkitSupport.makeMcpTestBaseLayer({
    prefix: "t3-mcp-todos-",
    name: "mcp-todos",
    environmentDescriptor: {
      environmentId,
      label: "Test",
      platform: { os: "linux", arch: "x64" },
      serverVersion: "0.0.0",
      capabilities: { repositoryIdentity: false, todos: true },
    },
  });
  const layerThreads = Layer.effect(
    ThreadManagementService.ThreadManagementService,
    Effect.map(ThreadManagementService.ThreadManagementService, (real) =>
      ThreadManagementService.ThreadManagementService.of({
        ...real,
        getThreadShell: (id) => Effect.succeed(id === threadId ? shell : null),
      }),
    ),
  ).pipe(Layer.provide(layerBase));
  const scope: McpInvocationContext.McpInvocationScope = {
    environmentId,
    requestNamespace: "mcp-todos-session",
    thread: {
      threadId,
      providerSessionId: "mcp-todos-session",
      providerInstanceId: ProviderInstanceId.make("codex"),
    },
    client: undefined,
    capabilities: new Set(["orchestration"]),
    issuedAt: 0,
  };
  const layer = McpToolAccess.HandlersLayer.layer(TodoHandlers.layer).pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        layerThreads,
        Layer.succeed(Todos.TodoService, fakeTodos),
        Layer.succeed(McpInvocationContext.McpInvocationContext, scope),
      ),
    ),
  );

  return Effect.gen(function* () {
    const toolkit = yield* TodoToolkit;
    const first = yield* toolkit
      .handle("t3_todo_add", { text: "Call mom" })
      .pipe(Stream.unwrap, Stream.runCollect);
    const firstResult = first.at(-1)?.result;
    expect(firstResult).toMatchObject({
      text: "Call mom",
      projectId,
      threadId,
      done: false,
    });
    expect(typeof (firstResult as { link?: unknown }).link).toBe("string");
    expect(added[0]).toEqual({ text: "Call mom", projectId, threadId });

    const second = yield* toolkit
      .handle("t3_todo_add", { text: "Book flights", projectId: otherProjectId })
      .pipe(Stream.unwrap, Stream.runCollect);
    expect(second.at(-1)?.result).toMatchObject({
      text: "Book flights",
      projectId: otherProjectId,
      threadId,
    });
    expect(added[1]).toEqual({
      text: "Book flights",
      projectId: otherProjectId,
      threadId,
    });
  }).pipe(Effect.provide(layer));
});
