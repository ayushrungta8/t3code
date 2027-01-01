import { useAtomValue } from "@effect/atom-react";
import {
  filterTodosByProject,
  mergeTodos,
  todoPageState,
  type MergedTodos,
  type TodoEnvironmentList,
} from "@t3tools/client-runtime/todos";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useGT, Var } from "gt-react";
import { ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import { useState } from "react";

import { isElectron } from "../../env";
import { useNowMinute } from "../../hooks/useNowMinute";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { environmentAtomList, environmentIdsKey } from "../../state/environmentAtomList";
import { useProjects } from "../../state/entities";
import { useEnvironments, usePrimaryEnvironmentId } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SidebarInset } from "../ui/sidebar";
import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "../WorkspaceBreadcrumb";
import { WorkspacePageContainer } from "../WorkspacePageContainer";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { TodoAddForm } from "./TodoAddForm";
import { TodoRow } from "./TodoRow";
import { TodosEmpty, TodosLoading, TodosUnavailable } from "./TodoStatus";
import { todoProjectKey, todoProjectLabel, type TodoProjectOption } from "./todoProjects";

const ALL_PROJECTS = "all";

const todoListsAtom = environmentAtomList("web-todo-lists", (environmentId) =>
  serverEnvironment.todosLive({ environmentId, input: {} }),
);

export function TodosPage() {
  const gt = useGT();
  const nowMinute = useNowMinute();
  const nowMs = Date.parse(`${nowMinute}:00.000Z`);
  const { environments } = useEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const projects = useProjects();
  const environmentLabels = new Map(
    environments.map((environment) => [environment.environmentId, environment.label]),
  );
  const todoEnvironmentIds = environments
    .filter(
      (environment) =>
        environment.connection.phase === "connected" &&
        environment.serverConfig?.environment.capabilities.todos === true,
    )
    .map((environment) => environment.environmentId);
  const queries = useAtomValue(todoListsAtom(environmentIdsKey(todoEnvironmentIds)));
  const lists: ReadonlyArray<TodoEnvironmentList> = todoEnvironmentIds.map(
    (environmentId, index) => {
      const query = queries[index];
      const list = query === undefined ? null : AsyncResult.getOrElse(query, () => null);
      return { environmentId, list: list ?? undefined };
    },
  );
  const merged = mergeTodos(lists);
  const projectOptions: ReadonlyArray<TodoProjectOption> = projects.filter((project) =>
    todoEnvironmentIds.includes(project.environmentId),
  );
  const projectNames = new Map(
    projects.map((project) => [todoProjectKey(project), project.title] as const),
  );
  const [projectFilter, setProjectFilter] = useState(ALL_PROJECTS);
  const activeProjectId =
    projectFilter !== ALL_PROJECTS && projectOptions.some((project) => project.id === projectFilter)
      ? (projectFilter as ProjectId)
      : null;
  const filtered = filterTodosByProject(merged, activeProjectId);
  const state = todoPageState(filtered);
  const includeEnvironment = todoEnvironmentIds.length > 1;
  const shownEnvironments = new Set(
    [...filtered.open, ...filtered.done].map((row) => row.environmentId),
  );
  const showEnvironment = shownEnvironments.size > 1;
  const [doneOpen, setDoneOpen] = useState(false);

  const renderRows = (rows: MergedTodos["open"]) =>
    rows.map((row) => {
      const projectId = row.item.projectId;
      return (
        <TodoRow
          key={`${row.environmentId}:${row.item.id}`}
          row={row}
          projectName={
            projectId === undefined
              ? undefined
              : projectNames.get(`${row.environmentId}:${projectId}`)
          }
          environmentName={environmentLabels.get(row.environmentId) ?? row.environmentId}
          showEnvironment={showEnvironment}
          nowMs={nowMs}
        />
      );
    });

  return (
    <SidebarInset
      {...workspaceAreaProps("todos", 1)}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="flex min-h-0 min-w-0 flex-1">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
          <WorkspacePageHeader electron={isElectron} className="border-b">
            <WorkspaceBreadcrumb ariaLabel={gt`To-do breadcrumb`} className="flex-1">
              <WorkspaceBreadcrumbItem current>
                <h1 className="truncate">
                  <T>To-do</T>
                </h1>
              </WorkspaceBreadcrumbItem>
            </WorkspaceBreadcrumb>
            {projectOptions.length > 0 ? (
              <Select
                value={activeProjectId ?? ALL_PROJECTS}
                onValueChange={(value) => setProjectFilter(value ?? ALL_PROJECTS)}
              >
                <SelectTrigger
                  size="sm"
                  className="w-auto max-w-64"
                  aria-label={gt`Filter by project`}
                >
                  <SelectValue>
                    {activeProjectId === null
                      ? gt`All projects`
                      : (projectOptions.find((project) => project.id === activeProjectId)?.title ??
                        gt`All projects`)}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  <SelectItem value={ALL_PROJECTS}>
                    <T>All projects</T>
                  </SelectItem>
                  {projectOptions.map((project) => (
                    <SelectItem key={todoProjectKey(project)} value={project.id}>
                      <span dir="auto">
                        {todoProjectLabel(project, environmentLabels, includeEnvironment)}
                      </span>
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            ) : null}
          </WorkspacePageHeader>
          <div className="min-h-0 flex-1 overflow-y-auto">
            <WorkspacePageContainer width="readable" className="min-h-full gap-4">
              <TodoAddForm
                projectOptions={projectOptions}
                environmentIds={todoEnvironmentIds}
                primaryEnvironmentId={primaryEnvironmentId}
                environmentLabels={environmentLabels}
                key={activeProjectId ?? ALL_PROJECTS}
                filteredProject={projectOptions.find((project) => project.id === activeProjectId)}
              />
              {state.kind === "loading" ? (
                <TodosLoading />
              ) : state.kind === "missing" ? (
                <TodosUnavailable
                  environments={state.environments}
                  environmentLabels={environmentLabels}
                />
              ) : state.kind === "empty" ? (
                <TodosEmpty />
              ) : (
                <>
                  {state.open.length > 0 ? (
                    <ul className="flex flex-col divide-y divide-border/50">
                      {renderRows(state.open)}
                    </ul>
                  ) : null}
                  {state.done.length > 0 ? (
                    <Collapsible open={doneOpen} onOpenChange={setDoneOpen}>
                      <CollapsibleTrigger render={<Button variant="ghost-muted" size="sm" />}>
                        {doneOpen ? (
                          <ChevronDownIcon aria-hidden />
                        ) : (
                          <ChevronRightIcon aria-hidden />
                        )}
                        <T>
                          Done (<Var>{state.done.length}</Var>)
                        </T>
                      </CollapsibleTrigger>
                      <CollapsiblePanel>
                        <ul className="flex flex-col divide-y divide-border/50 pt-1">
                          {renderRows(state.done)}
                        </ul>
                      </CollapsiblePanel>
                    </Collapsible>
                  ) : null}
                </>
              )}
            </WorkspacePageContainer>
          </div>
        </div>
      </div>
    </SidebarInset>
  );
}
