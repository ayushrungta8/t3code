import { ProjectId, TodoId } from "@t3tools/contracts/baseSchemas";
import { clampedPositiveInt, OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { TodoItem, TodoText } from "@t3tools/contracts/todo";
import * as Schema from "effect/Schema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import * as Todos from "../../../todos.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    Todos.TodoService,
  ],
};

const TodoWithLink = Schema.Struct({
  ...TodoItem.fields,
  link: Schema.optional(Schema.String),
});

const TodoAddTool = Tool.make("t3_todo_add", {
  ...shared,
  description:
    "Save a to-do: for something the user and agent agree to do later, never for the current turn's own steps. Uses this thread's project unless `projectId` is given.",
  parameters: Schema.Struct({
    text: TodoText,
    projectId: Schema.optionalKey(ProjectId),
  }),
  success: TodoWithLink,
})
  .annotate(Tool.Title, "Add a to-do")
  .annotate(Tool.Destructive, false);

const TodoListTool = Tool.make("t3_todo_list", {
  ...shared,
  description:
    "List to-dos across projects. `state` defaults to open. `query` matches text, project, or thread, ignoring case. `limit` defaults to 50, max 200; `truncated` says when more matched.",
  parameters: Schema.Struct({
    state: Schema.optionalKey(Schema.Literals(["open", "done", "all"])).annotate({
      description: "Default open.",
    }),
    projectId: Schema.optionalKey(ProjectId),
    query: Schema.optionalKey(Schema.String),
    limit: Schema.optionalKey(clampedPositiveInt(200)).annotate({
      description: "Default 50, max 200.",
    }),
  }),
  success: Schema.Struct({ items: Schema.Array(TodoWithLink), truncated: Schema.Boolean }),
})
  .annotate(Tool.Title, "List to-dos")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

const TodoUpdateTool = Tool.make("t3_todo_update", {
  ...shared,
  description:
    "Change a to-do's text, project (`null` clears it), or done state. Omit fields to keep them.",
  parameters: Schema.Struct({
    id: TodoId,
    text: Schema.optionalKey(TodoText),
    projectId: Schema.optionalKey(Schema.NullOr(ProjectId)).annotate({
      description: "Null clears the project.",
      advertiseNull: true,
    }),
    done: Schema.optionalKey(Schema.Boolean),
  }),
  success: TodoWithLink,
})
  .annotate(Tool.Title, "Update a to-do")
  .annotate(Tool.Destructive, false);

const TodoDeleteTool = Tool.make("t3_todo_delete", {
  ...shared,
  description: "Delete a to-do, only when the user asks.",
  parameters: Schema.Struct({ id: TodoId }),
  success: Schema.Struct({ id: TodoId }),
})
  .annotate(Tool.Title, "Delete a to-do")
  .annotate(Tool.Destructive, true);

export const TodoToolkit = Toolkit.make(TodoAddTool, TodoListTool, TodoUpdateTool, TodoDeleteTool);
