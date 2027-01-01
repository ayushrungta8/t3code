import * as Schema from "effect/Schema";

import {
  ForwardCompatibleArray,
  IsoDateTime,
  ProjectId,
  ThreadId,
  TodoId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";

export const TASKWARRIOR_INSTALL_MESSAGE =
  "Install Taskwarrior 3 on this computer so that `task` is on the T3 Code server's PATH.";

export const taskwarriorOutdatedMessage = (version: string) =>
  `Taskwarrior ${version} is older than 3. ${TASKWARRIOR_INSTALL_MESSAGE}`;

export const TodoText = TrimmedNonEmptyString.check(Schema.isMaxLength(4000));
export type TodoText = typeof TodoText.Type;

export const TodoAvailability = Schema.Union([
  Schema.Struct({ status: Schema.Literal("ready") }),
  Schema.Struct({ status: Schema.Literal("missing") }),
  Schema.Struct({ status: Schema.Literal("outdated"), version: Schema.String }),
]);
export type TodoAvailability = typeof TodoAvailability.Type;

export const TodoItem = Schema.Struct({
  id: TodoId,
  text: TodoText,
  done: Schema.Boolean,
  projectId: Schema.optional(ProjectId),
  threadId: Schema.optional(ThreadId),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  completedAt: Schema.optional(IsoDateTime),
});
export type TodoItem = typeof TodoItem.Type;

export const TodoListInput = Schema.Struct({});
export type TodoListInput = typeof TodoListInput.Type;

export const TodoListResult = Schema.Struct({
  availability: TodoAvailability,
  items: ForwardCompatibleArray(TodoItem),
});
export type TodoListResult = typeof TodoListResult.Type;

export const TodoAddInput = Schema.Struct({
  text: TodoText,
  projectId: Schema.optionalKey(ProjectId),
  threadId: Schema.optionalKey(ThreadId),
});
export type TodoAddInput = typeof TodoAddInput.Type;

export const TodoEditInput = Schema.Struct({
  id: TodoId,
  text: Schema.optionalKey(TodoText),
  projectId: Schema.optionalKey(Schema.NullOr(ProjectId)),
});
export type TodoEditInput = typeof TodoEditInput.Type;

export const TodoSetDoneInput = Schema.Struct({
  id: TodoId,
  done: Schema.Boolean,
});
export type TodoSetDoneInput = typeof TodoSetDoneInput.Type;

export const TodoDeleteInput = Schema.Struct({ id: TodoId });
export type TodoDeleteInput = typeof TodoDeleteInput.Type;

export const TodoDeleteResult = Schema.Struct({ id: TodoId });
export type TodoDeleteResult = typeof TodoDeleteResult.Type;

export class TodoError extends Schema.TaggedError<TodoError>()("TodoError", {
  message: Schema.String,
  todoId: Schema.optional(TodoId),
  cause: Schema.optional(Schema.Defect()),
}) {}
