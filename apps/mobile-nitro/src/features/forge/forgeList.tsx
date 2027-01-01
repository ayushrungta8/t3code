import { useAtomValue } from "@effect/atom-react";
import * as Atom from "effect/reactivity/Atom";
import { msg, type Msg } from "gt-i18n";

import { connectedTodoEnvironments } from "@t3tools/client-runtime/todos";
import { useMessages } from "../../i18n/messages.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { IssuesScreen } from "../issues/IssuesScreen.tsx";
import { PullRequestsScreen } from "../pull-requests/PullRequestsScreen.tsx";
import { TodosScreen } from "../todos/TodosScreen.tsx";
import { WorkflowsScreen } from "../workflows/WorkflowsScreen.tsx";

export type ForgeList = "pulls" | "issues" | "workflows" | "todos";

export const forgeListAtom = Atom.make<ForgeList>("pulls").pipe(Atom.keepAlive);

export function selectForgeList(list: ForgeList): void {
  appAtomRegistry.set(forgeListAtom, list);
}

const LABELS: Record<ForgeList, string | Msg> = {
  pulls: msg("Pull requests"),
  issues: msg({ context: "screen title, list of issues" })`Issues`,
  workflows: msg({ context: "navigation tab, durable workflow runs" })`Workflows`,
  todos: msg("To-do"),
};

/** The forge tab's leading title, a dropdown between pull requests, issues, workflows, and to-dos. */
export function useForgeListTitle(list: ForgeList) {
  const m = useMessages();
  const hasTodos = useAtomValue(
    environmentPresentations.presentationsAtom,
    (presentations) => connectedTodoEnvironments(presentations.values()).length > 0,
  );
  return {
    text: m(LABELS[list]),
    menu: {
      items: (Object.keys(LABELS) as ForgeList[])
        .filter((id) => id !== "todos" || hasTodos)
        .map((id) => ({
          id,
          title: m(LABELS[id]),
          group: m(msg({ context: "menu section, pull requests or issues" })`List`),
          on: id === list,
        })),
      onSelect: (id: string) => selectForgeList(id as ForgeList),
    },
  };
}

/** The forge tab root: pull requests, issues, workflows, or to-dos, switched from the title menu. */
export function ForgeListScreen() {
  const list = useAtomValue(forgeListAtom);
  const hasTodos = useAtomValue(
    environmentPresentations.presentationsAtom,
    (presentations) => connectedTodoEnvironments(presentations.values()).length > 0,
  );
  if (list === "workflows") return <WorkflowsScreen />;
  if (list === "todos") return hasTodos ? <TodosScreen /> : <PullRequestsScreen />;
  return list === "pulls" ? <PullRequestsScreen /> : <IssuesScreen />;
}
