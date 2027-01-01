import { useAtomValue } from "@effect/atom-react";
import {
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T, useGT, useMessages } from "gt-react";
import { useRef, useState } from "react";

import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { todoProjectKey, todoProjectLabel, type TodoProjectOption } from "./todoProjects";

const NO_PROJECT = "no-project";

export function TodoAddForm({
  projectOptions,
  environmentIds,
  primaryEnvironmentId,
  environmentLabels,
  filteredProject,
}: {
  readonly projectOptions: ReadonlyArray<TodoProjectOption>;
  readonly environmentIds: ReadonlyArray<EnvironmentId>;
  readonly primaryEnvironmentId: EnvironmentId | null;
  readonly environmentLabels: ReadonlyMap<EnvironmentId, string>;
  /** New items go here until another project is picked, so they stay in the filtered list. */
  readonly filteredProject: TodoProjectOption | undefined;
}) {
  const gt = useGT();
  const messages = useMessages();
  const [pickedProjectValue, setPickedProjectValue] = useState<string | null>(null);
  const selectedProjectValue =
    pickedProjectValue ??
    (filteredProject === undefined ? NO_PROJECT : todoProjectKey(filteredProject));
  const selectedProject = projectOptions.find(
    (project) => todoProjectKey(project) === selectedProjectValue,
  );
  const targetEnvironmentId =
    selectedProject?.environmentId ??
    (primaryEnvironmentId !== null && environmentIds.includes(primaryEnvironmentId)
      ? primaryEnvironmentId
      : (environmentIds[0] ?? null));
  const canAddPermission = useAtomValue(
    serverEnvironment.addTodo.permissionAtom(targetEnvironmentId),
  );
  const canAdd = canAddPermission && targetEnvironmentId !== null;
  const addTodo = useAtomCommand(serverEnvironment.addTodo, {
    label: "to-do add",
    reportFailure: false,
  });
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [draft, setDraft] = useState("");
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const includeEnvironment = environmentIds.length > 1;
  const projectLabel = (project: TodoProjectOption) =>
    todoProjectLabel(project, environmentLabels, includeEnvironment);
  const selectedProjectLabel = selectedProject === undefined ? null : projectLabel(selectedProject);

  const submit = async () => {
    const text = draft.trim();
    if (text.length === 0 || adding || !canAdd || targetEnvironmentId === null) return;
    setAdding(true);
    setError(null);
    const result = await addTodo({
      environmentId: targetEnvironmentId,
      input: {
        text,
        ...(selectedProject === undefined ? {} : { projectId: selectedProject.id }),
      },
    });
    setAdding(false);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        setError(atomCommandFailureMessage(result, messages));
      }
      return;
    }
    setDraft("");
    inputRef.current?.focus();
  };

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <Input
          ref={inputRef}
          value={draft}
          disabled={!canAdd}
          readOnly={adding}
          aria-label={gt`New to-do`}
          placeholder={gt`Add a to-do`}
          aria-invalid={error !== null}
          className="min-w-48 flex-1 max-sm:basis-full"
          onChange={(event) => {
            setDraft(event.target.value);
            if (error !== null) setError(null);
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Enter") {
              event.preventDefault();
              void submit();
            }
          }}
        />
        <Select
          value={selectedProject === undefined ? NO_PROJECT : selectedProjectValue}
          itemToStringValue={(value) => value || NO_PROJECT}
          onValueChange={(value) => setPickedProjectValue(value ?? NO_PROJECT)}
        >
          <SelectTrigger
            size="sm"
            className="w-auto max-w-64"
            aria-label={gt`Project for new to-do`}
          >
            <SelectValue>{selectedProjectLabel ?? <T>No project</T>}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            <SelectItem value={NO_PROJECT}>
              <T>No project</T>
            </SelectItem>
            {projectOptions.map((project) => (
              <SelectItem key={todoProjectKey(project)} value={todoProjectKey(project)}>
                <span dir="auto">{projectLabel(project)}</span>
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
        <Button
          type="button"
          size="sm"
          disabled={!canAdd || adding || draft.trim().length === 0}
          onClick={() => void submit()}
        >
          <T>Add</T>
        </Button>
      </div>
      {error !== null ? (
        <p role="alert" className="text-destructive text-xs">
          {error}
        </p>
      ) : null}
    </div>
  );
}
