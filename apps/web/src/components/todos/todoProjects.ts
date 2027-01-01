import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationProjectShell } from "@t3tools/contracts/orchestrationProject";

export type TodoProjectOption = Pick<OrchestrationProjectShell, "id" | "title"> & {
  readonly environmentId: EnvironmentId;
};

export const todoProjectKey = (project: Pick<TodoProjectOption, "environmentId" | "id">) =>
  `${project.environmentId}:${project.id}`;

export const todoProjectLabel = (
  project: TodoProjectOption,
  environmentLabels: ReadonlyMap<EnvironmentId, string>,
  includeEnvironment: boolean,
) => {
  if (!includeEnvironment) return project.title;
  const environmentLabel = environmentLabels.get(project.environmentId) ?? project.environmentId;
  return `${project.title} · ${environmentLabel}`;
};
