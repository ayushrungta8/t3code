import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { TodoAvailability, TodoItem, TodoListResult } from "@t3tools/contracts/todo";

export interface TodoEnvironmentList {
  readonly environmentId: EnvironmentId;
  /** Missing until this environment's live list has arrived. */
  readonly list: TodoListResult | undefined;
}

export interface TodoRow {
  readonly environmentId: EnvironmentId;
  readonly item: TodoItem;
}

export interface UnavailableTodoEnvironment {
  readonly environmentId: EnvironmentId;
  readonly availability: Exclude<TodoAvailability, { readonly status: "ready" }>;
}

export interface MergedTodos {
  /** Newest first. */
  readonly open: ReadonlyArray<TodoRow>;
  /** Most recently finished first. */
  readonly done: ReadonlyArray<TodoRow>;
  readonly unavailable: ReadonlyArray<UnavailableTodoEnvironment>;
  readonly readyEnvironments: number;
  readonly loading: boolean;
}

export type TodoPageState =
  | { readonly kind: "loading" }
  | { readonly kind: "missing"; readonly environments: ReadonlyArray<UnavailableTodoEnvironment> }
  | { readonly kind: "empty" }
  | {
      readonly kind: "ready";
      readonly open: ReadonlyArray<TodoRow>;
      readonly done: ReadonlyArray<TodoRow>;
    };

const compareDesc = (a: string, b: string) => (a === b ? 0 : a < b ? 1 : -1);

const compareRows = (a: TodoRow, b: TodoRow) =>
  a.environmentId.localeCompare(b.environmentId) || a.item.id.localeCompare(b.item.id);

export function mergeTodos(lists: ReadonlyArray<TodoEnvironmentList>): MergedTodos {
  const open: TodoRow[] = [];
  const done: TodoRow[] = [];
  const unavailable: UnavailableTodoEnvironment[] = [];
  let readyEnvironments = 0;
  let loading = false;

  for (const { environmentId, list } of lists) {
    if (list === undefined) {
      loading = true;
      continue;
    }
    if (list.availability.status !== "ready") {
      unavailable.push({ environmentId, availability: list.availability });
      continue;
    }
    readyEnvironments++;
    for (const item of list.items) {
      (item.done ? done : open).push({ environmentId, item });
    }
  }

  open.sort(
    (a, b) =>
      compareDesc(a.item.createdAt, b.item.createdAt) ||
      compareDesc(a.item.updatedAt, b.item.updatedAt) ||
      compareRows(a, b),
  );
  done.sort(
    (a, b) =>
      compareDesc(a.item.completedAt ?? a.item.updatedAt, b.item.completedAt ?? b.item.updatedAt) ||
      compareDesc(a.item.createdAt, b.item.createdAt) ||
      compareRows(a, b),
  );

  return { open, done, unavailable, readyEnvironments, loading };
}

/** `null` or `undefined` keeps every project. */
export function filterTodosByProject(
  todos: MergedTodos,
  projectId: ProjectId | null | undefined,
): MergedTodos {
  if (projectId === undefined || projectId === null) return todos;
  return {
    ...todos,
    open: todos.open.filter(({ item }) => item.projectId === projectId),
    done: todos.done.filter(({ item }) => item.projectId === projectId),
  };
}

/**
 * The page shows rows when there are any. With none, it waits while a list is missing, before
 * showing that Taskwarrior is missing when no environment is ready.
 */
export function todoPageState(todos: MergedTodos): TodoPageState {
  if (todos.open.length > 0 || todos.done.length > 0) {
    return { kind: "ready", open: todos.open, done: todos.done };
  }
  if (todos.loading) return { kind: "loading" };
  if (todos.readyEnvironments === 0 && todos.unavailable.length > 0) {
    return { kind: "missing", environments: todos.unavailable };
  }
  return { kind: "empty" };
}
