import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { UnavailableTodoEnvironment } from "@t3tools/client-runtime/todos";
import { T, Var } from "gt-react";
import { ListTodoIcon } from "lucide-react";

import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";

function AvailabilityMessage({
  availability,
}: {
  readonly availability: UnavailableTodoEnvironment["availability"];
}) {
  if (availability.status === "missing") {
    return (
      <T>Install Taskwarrior 3 on this computer so that `task` is on the T3 Code server's PATH.</T>
    );
  }
  return (
    <T>
      Taskwarrior <Var>{availability.version}</Var> is older than 3. Install Taskwarrior 3 on this
      computer so that `task` is on the T3 Code server's PATH.
    </T>
  );
}

export function TodosLoading() {
  return (
    <p role="status" className="py-6 text-muted-foreground text-sm">
      <T>Loading to-dos…</T>
    </p>
  );
}

export function TodosUnavailable({
  environments,
  environmentLabels,
}: {
  readonly environments: ReadonlyArray<UnavailableTodoEnvironment>;
  readonly environmentLabels: ReadonlyMap<EnvironmentId, string>;
}) {
  return (
    <Empty size="compact">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <ListTodoIcon />
        </EmptyMedia>
        <EmptyTitle>
          <T>To-dos need Taskwarrior</T>
        </EmptyTitle>
        <EmptyDescription>
          <span className="flex flex-col gap-1.5">
            {environments.map(({ environmentId, availability }) => (
              <span key={environmentId}>
                {environments.length > 1 ? (
                  <>
                    <bdi dir="auto">{environmentLabels.get(environmentId) ?? environmentId}</bdi>
                    {": "}
                  </>
                ) : null}
                <AvailabilityMessage availability={availability} />
              </span>
            ))}
          </span>
        </EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

export function TodosEmpty() {
  return (
    <Empty size="compact">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <ListTodoIcon />
        </EmptyMedia>
        <EmptyTitle>
          <T>No to-dos</T>
        </EmptyTitle>
        <EmptyDescription>
          <T>Nothing here yet. Add one above, or ask an agent to save something for later.</T>
        </EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}
