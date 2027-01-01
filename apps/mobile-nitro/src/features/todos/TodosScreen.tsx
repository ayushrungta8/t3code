import { useAtomValue } from "@effect/atom-react";
import { formatCompactRelativeTime } from "@t3tools/client-runtime/relative-time";
import {
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
  runAtomCommand,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import {
  connectedTodoEnvironments,
  filterTodosByProject,
  mergeTodos,
  todoAvailabilityMessage,
  todoPageState,
  type TodoEnvironmentList,
  type TodoRow,
} from "@t3tools/client-runtime/todos";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { TodoItem } from "@t3tools/contracts/todo";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg } from "gt-i18n";
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { type StackNavigationProp, useNavigation } from "nitro-ui-navigation";
import { Text, TextInput, type TextInputRef, View } from "nitro-ui-renderer";

import { type MessageResolver, useMessages } from "../../i18n/messages.ts";
import { selectSplitDetail, useSplitRole } from "../../navigation/splitView.ts";
import type { DetailRoutes } from "../../routes.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { environmentProjects, environmentThreadShells } from "../../state/threads.ts";
import { ActivityIndicator } from "../../ui/ActivityIndicator.tsx";
import { Button } from "../../ui/Button.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { FilterMenuChip } from "../../ui/MenuChips.tsx";
import { NavigationBar, type NavigationFilter } from "../../ui/NavigationBar.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { useListBottomPadding } from "../../ui/bottomInsets.ts";
import { useTheme } from "../../ui/theme.ts";
import { useTextRoles } from "../../ui/typography.ts";
import { showAlert } from "../../ui/uikit.ts";
import { useForgeListTitle } from "../forge/forgeList.tsx";
import { ListMessage } from "../forge/ForgeUI.tsx";
import { useNowMinuteMs } from "../usage/UsageLimits.tsx";
import { EllipsisMenu } from "../settings/EllipsisMenu.tsx";

const NO_PROJECT = "__no_project__";
const NO_THREAD_SHELL = Atom.make<null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("nitro:todos:no-thread-shell"),
);

interface ProjectOption {
  readonly key: string;
  readonly title: string;
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
}

function projectKey(environmentId: EnvironmentId, projectId: ProjectId) {
  return `${environmentId}:${projectId}`;
}

function failureMessage(
  result: AtomCommandResult<unknown, unknown>,
  m: MessageResolver,
  fallback: string,
): string | null {
  if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return null;
  return atomCommandFailureMessage(result, m) || fallback;
}

function unpaddedMeta(item: TodoItem, done: boolean) {
  return done ? (item.completedAt ?? item.updatedAt) : item.createdAt;
}

// Moving focus lays the list out, and Nitro crashes when that happens inside a React commit.
function focusAfterCommit(input: { readonly current: TextInputRef | null }) {
  const timer = setTimeout(() => input.current?.focus(), 0);
  return () => clearTimeout(timer);
}

function TodoTextEditor(props: {
  readonly row: TodoRow;
  readonly canEdit: boolean;
  readonly onDone: () => void;
  readonly onError: (message: string | null) => void;
}) {
  const { row } = props;
  const m = useMessages();
  const theme = useTheme();
  const ref = useRef<TextInputRef | null>(null);
  const draft = useRef(row.item.text);
  const saving = useRef(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => focusAfterCommit(ref), []);

  const commit = async () => {
    if (saving.current || !props.canEdit) return;
    const next = draft.current.trim();
    if (next === "" || next === row.item.text) {
      props.onDone();
      return;
    }
    saving.current = true;
    setBusy(true);
    props.onError(null);
    const result = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.editTodo,
      { environmentId: row.environmentId, input: { id: row.item.id, text: next } },
      { reportFailure: false },
    );
    saving.current = false;
    setBusy(false);
    const failure = failureMessage(result, m, m(msg("Could not save the to-do.")));
    if (failure === null) props.onDone();
    else props.onError(failure);
  };

  const commitRef = useRef(commit);
  useLayoutEffect(() => {
    commitRef.current = commit;
  });
  // Nitro's text input exposes no blur event; watch focus while this row is the editor.
  useEffect(() => {
    let sawFocus = false;
    const timer = setInterval(() => {
      const input = ref.current;
      if (input === null) return;
      if (input.isFocused) {
        sawFocus = true;
        return;
      }
      if (!sawFocus) return;
      sawFocus = false;
      if (!saving.current) void commitRef.current();
    }, 120);
    return () => clearInterval(timer);
  }, []);

  return (
    <View layout={{ flexDirection: "row", alignItems: "flex-start", gap: 4 }}>
      <View
        layout={{
          flex: 1,
          paddingLeft: 10,
          paddingRight: 10,
          paddingTop: 4,
          paddingBottom: 4,
          borderWidth: 1,
        }}
        style={{
          background: theme.inputBackground,
          borderColor: theme.inputBorder,
          cornerRadius: 12,
        }}
      >
        <TextInput
          ref={ref}
          defaultValue={row.item.text}
          multiline
          onTextChanged={(change) => {
            draft.current = change.text;
          }}
          onBeforeTextChange={(edit) => (props.canEdit && !busy ? edit.proposedText : edit.text)}
          layout={{ height: 72 }}
          style={{ background: theme.inputBackground }}
        />
      </View>
      <Pressable
        onPress={() => void commit()}
        disabled={busy}
        accessibilityTitle={m(msg("Save to-do"))}
        layout={{ width: 40, height: 40, alignItems: "center", justifyContent: "center" }}
      >
        <Icon name="checkmark" size={18} color={theme.primaryText} />
      </Pressable>
    </View>
  );
}

function TodoRowView(props: {
  readonly row: TodoRow;
  readonly done: boolean;
  readonly projectName: string | null;
  readonly environmentLabel: string | null;
  readonly now: number;
}) {
  const { row, done } = props;
  const { item } = row;
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const splitRole = useSplitRole();
  const theme = useTheme();
  const m = useMessages();
  const canToggle = useAtomValue(serverEnvironment.setTodoDone.permissionAtom(row.environmentId));
  const canEdit = useAtomValue(serverEnvironment.editTodo.permissionAtom(row.environmentId));
  const canDelete = useAtomValue(serverEnvironment.deleteTodo.permissionAtom(row.environmentId));
  const threadRef = item.threadId
    ? { environmentId: row.environmentId, threadId: item.threadId }
    : null;
  const thread = useAtomValue(
    threadRef === null ? NO_THREAD_SHELL : environmentThreadShells.threadShellAtom(threadRef),
  );
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const saving = useRef(false);

  const toggle = async () => {
    if (!canToggle || saving.current) return;
    saving.current = true;
    setBusy(true);
    setError(null);
    const result = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.setTodoDone,
      { environmentId: row.environmentId, input: { id: item.id, done: !item.done } },
      { reportFailure: false },
    );
    saving.current = false;
    setBusy(false);
    const failure = failureMessage(result, m, m(msg("Could not update the to-do.")));
    if (failure !== null) setError(failure);
  };

  const remove = async () => {
    if (saving.current) return;
    saving.current = true;
    setBusy(true);
    setError(null);
    const result = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.deleteTodo,
      { environmentId: row.environmentId, input: { id: item.id } },
      { reportFailure: false },
    );
    saving.current = false;
    setBusy(false);
    const failure = failureMessage(result, m, m(msg("Could not delete the to-do.")));
    if (failure !== null) setError(failure);
  };

  const confirmDelete = () => {
    if (!canDelete || saving.current) return;
    void showAlert(m(msg("Delete to-do?")), item.text, [
      { title: m(msg("Cancel")), style: "cancel" },
      { title: m(msg("Delete")), style: "destructive" },
    ]).then((choice) => {
      if (choice === 1) void remove();
    });
  };

  const meta: Array<{ readonly key: string; readonly node: ReactNode }> = [];
  if (props.environmentLabel !== null) {
    meta.push({
      key: "environment",
      node: (
        <Text
          fontSize={12}
          color={theme.muted}
          numberOfLines={1}
          ellipsizeMode="tail"
          layout={{ flexShrink: 0, maxWidth: "35%" }}
        >
          {props.environmentLabel}
        </Text>
      ),
    });
  }
  if (props.projectName !== null) {
    meta.push({
      key: "project",
      node: (
        <Text
          fontSize={12}
          color={theme.muted}
          numberOfLines={1}
          ellipsizeMode="tail"
          layout={{ flexShrink: 0, maxWidth: "35%" }}
        >
          {props.projectName}
        </Text>
      ),
    });
  } else if (item.projectId === undefined) {
    meta.push({
      key: "project",
      node: (
        <Text fontSize={12} color={theme.muted}>
          {m(msg("No project"))}
        </Text>
      ),
    });
  }
  if (item.threadId !== undefined) {
    if (thread !== null) {
      const threadId = item.threadId;
      meta.push({
        key: "thread",
        node: (
          <Pressable
            onPress={() =>
              // In this screen's own stack, so Back returns to the list.
              selectSplitDetail<DetailRoutes, "Thread">(navigation, splitRole, "Thread", {
                environmentId: row.environmentId,
                threadId,
                title: thread.title,
                subtitle: props.projectName ?? "",
              })
            }
            accessibilityTitle={m(msg("Open original thread"))}
            layout={{ flexShrink: 1, minWidth: 0 }}
          >
            <Text fontSize={12} color={theme.primaryText} numberOfLines={1} ellipsizeMode="tail">
              {thread.title || m(msg("Original thread"))}
            </Text>
          </Pressable>
        ),
      });
    } else {
      meta.push({
        key: "thread",
        node: (
          <Text fontSize={12} color={theme.muted} numberOfLines={1}>
            {m(msg("Original thread"))}
          </Text>
        ),
      });
    }
  }
  meta.push({
    key: "age",
    node: (
      <Text fontSize={12} color={theme.muted}>
        {formatCompactRelativeTime(unpaddedMeta(item, done), m, props.now)}
      </Text>
    ),
  });

  return (
    <View
      layout={{
        flexDirection: "row",
        alignItems: "flex-start",
        gap: 4,
        paddingLeft: 16,
        paddingRight: 10,
        paddingTop: 12,
        paddingBottom: 12,
      }}
      style={done ? { opacity: 0.75 } : undefined}
    >
      <Pressable
        disabled={!canToggle || busy}
        onPress={() => void toggle()}
        accessibilityTitle={
          done
            ? m(msg`Mark ${{ todo: item.text }} as not done`)
            : m(msg`Mark ${{ todo: item.text }} as done`)
        }
        layout={{ width: 44, height: 44, alignItems: "center", justifyContent: "center" }}
      >
        <Icon
          name={done ? "checkmark.circle.fill" : "circle"}
          size={22}
          color={done ? theme.primaryText : theme.muted}
        />
      </Pressable>
      <View layout={{ flex: 1, gap: 4, paddingTop: 6, minWidth: 0 }}>
        {editing ? (
          <TodoTextEditor
            row={row}
            canEdit={canEdit}
            onDone={() => {
              setEditing(false);
              setError(null);
            }}
            onError={setError}
          />
        ) : (
          <Pressable
            disabled={!canEdit}
            onPress={() => {
              if (canEdit && !busy) {
                setError(null);
                setEditing(true);
              }
            }}
            accessibilityTitle={canEdit ? m(msg`Edit ${{ todo: item.text }}`) : undefined}
            layout={{ minHeight: 28, justifyContent: "center" }}
          >
            <Text fontSize={16} color={done ? theme.muted : theme.foreground} numberOfLines={0}>
              {item.text}
            </Text>
          </Pressable>
        )}
        <View
          layout={{
            flexDirection: "row",
            alignItems: "center",
            columnGap: 6,
          }}
        >
          {meta.map((part, index) => (
            <Fragment key={part.key}>
              {index === 0 ? null : (
                <Text fontSize={12} color={theme.muted}>
                  ·
                </Text>
              )}
              {part.node}
            </Fragment>
          ))}
        </View>
        {error === null ? null : (
          <Text fontSize={13} color={theme.danger} numberOfLines={0}>
            {error}
          </Text>
        )}
      </View>
      {canDelete ? (
        <EllipsisMenu
          accessibilityTitle={m(msg`Delete ${{ todo: item.text }}`)}
          items={[{ id: "delete", title: m(msg("Delete")), destructive: true }]}
          onSelect={(id) => {
            if (id === "delete") confirmDelete();
          }}
        />
      ) : (
        <View layout={{ width: 44, height: 44 }} />
      )}
    </View>
  );
}

function DoneHeader(props: {
  readonly count: number;
  readonly expanded: boolean;
  readonly onPress: () => void;
}) {
  const theme = useTheme();
  const m = useMessages();
  const size = useTextRoles();
  return (
    <Pressable
      onPress={props.onPress}
      accessibilityTitle={m(msg`Toggle done to-dos`)}
      layout={{
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        minHeight: 38,
        paddingLeft: 16,
        paddingRight: 16,
        paddingTop: 8,
        paddingBottom: 8,
      }}
      style={{ background: theme.subtle }}
    >
      <Icon
        name={props.expanded ? "chevron.down" : "chevron.right"}
        size={12}
        color={theme.muted}
      />
      <Text fontSize={size("footnote")} fontWeight="medium" color={theme.muted}>
        {m(msg`Done (${{ count: props.count }})`)}
      </Text>
    </Pressable>
  );
}

/**
 * apps/mobile's To-do page: add, edit, complete and delete Taskwarrior-backed to-dos across
 * connected environments. Pass `standalone` when pushed directly so it shows a plain title.
 */
export function TodosScreen(props?: { readonly standalone?: boolean }) {
  const theme = useTheme();
  const m = useMessages();
  const listBottomPadding = useListBottomPadding(28);
  const now = useNowMinuteMs();
  const forgeTitle = useForgeListTitle("todos");
  const presentations = useAtomValue(environmentPresentations.presentationsAtom);
  const todoEnvironments = connectedTodoEnvironments(presentations.values());
  const environmentLabels = new Map(
    todoEnvironments.map((environment) => [environment.environmentId, environment.label]),
  );
  const environmentIdsKey = JSON.stringify(
    todoEnvironments.map((environment) => environment.environmentId),
  );
  const live = useAtomValue(serverEnvironment.todosLiveAcross(environmentIdsKey));
  const projects = useAtomValue(environmentProjects.projectsAtom);
  const projectByKey = new Map(
    projects.map((project) => [projectKey(project.environmentId, project.id), project]),
  );

  const environmentLists: TodoEnvironmentList[] = [];
  const environmentErrors: Array<{
    readonly environmentId: EnvironmentId;
    readonly message: string;
  }> = [];
  for (const entry of live) {
    if (entry.result._tag === "Failure") {
      environmentErrors.push({
        environmentId: entry.environmentId,
        message: m(msg("The environment request failed.")),
      });
      continue;
    }
    environmentLists.push({
      environmentId: entry.environmentId,
      list: Option.getOrUndefined(AsyncResult.value(entry.result)),
    });
  }
  const merged = mergeTodos(environmentLists);
  const unavailableIds = new Set(merged.unavailable.map((entry) => entry.environmentId));
  const environmentsWithItems = new Set(
    [...merged.open, ...merged.done].map((row) => row.environmentId),
  );
  const showEnvironmentNames = environmentsWithItems.size > 1;

  const filterProjects = new Map<ProjectId, { readonly id: ProjectId; readonly title: string }>();
  for (const row of [...merged.open, ...merged.done]) {
    if (row.item.projectId === undefined) continue;
    const project = projectByKey.get(projectKey(row.environmentId, row.item.projectId));
    if (project !== undefined) {
      filterProjects.set(project.id, { id: project.id, title: project.title });
    }
  }
  const filterOptions = [...filterProjects.values()].sort((left, right) =>
    left.title.localeCompare(right.title),
  );
  const [selectedProjectId, setSelectedProjectId] = useState<ProjectId | null>(null);
  const activeProjectId =
    selectedProjectId !== null && filterProjects.has(selectedProjectId) ? selectedProjectId : null;
  const filtered = filterTodosByProject(merged, activeProjectId);
  const pageState = todoPageState(filtered);

  const addProjectOptions: ProjectOption[] = projects
    .filter(
      (project) =>
        environmentLabels.has(project.environmentId) &&
        project.archivedAt == null &&
        project.isScratch !== true &&
        !unavailableIds.has(project.environmentId),
    )
    .map((project) => ({
      key: projectKey(project.environmentId, project.id),
      title: project.title,
      environmentId: project.environmentId,
      projectId: project.id,
    }));
  const [selectedAddKey, setSelectedAddKey] = useState<string | null>(null);
  // Until a project is picked, new items go to the filtered one so they stay in the list.
  const selectedAddProject =
    addProjectOptions.find((option) =>
      selectedAddKey === null
        ? option.projectId === activeProjectId
        : option.key === selectedAddKey,
    ) ?? null;
  const defaultEnvironmentId =
    todoEnvironments.find((environment) => !unavailableIds.has(environment.environmentId))
      ?.environmentId ?? null;
  const targetEnvironmentId = selectedAddProject?.environmentId ?? defaultEnvironmentId;
  const canAdd = useAtomValue(serverEnvironment.addTodo.permissionAtom(targetEnvironmentId));
  // `setText` waits for the word being typed to end, so each add starts a fresh input instead.
  const [addCount, setAddCount] = useState(0);
  const addInput = useRef<TextInputRef | null>(null);
  useEffect(() => (addCount === 0 ? undefined : focusAfterCommit(addInput)), [addCount]);
  const [scrollToTop, setScrollToTop] = useState<{ readonly key: "top" } | null>(null);
  const [addText, setAddText] = useState("");
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  const [doneExpanded, setDoneExpanded] = useState(false);
  const addingRef = useRef(false);
  const showAddForm = pageState.kind !== "missing" && targetEnvironmentId !== null;

  const submitAdd = async () => {
    const text = addText.trim();
    if (
      addingRef.current ||
      text === "" ||
      !canAdd ||
      targetEnvironmentId === null ||
      !showAddForm
    ) {
      return;
    }
    addingRef.current = true;
    setAdding(true);
    setAddError(null);
    const result = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.addTodo,
      {
        environmentId: targetEnvironmentId,
        input: {
          text,
          ...(selectedAddProject === null ? {} : { projectId: selectedAddProject.projectId }),
        },
      },
      { reportFailure: false },
    );
    addingRef.current = false;
    setAdding(false);
    if (result._tag === "Success") {
      setAddText("");
      setAddError(null);
      setAddCount((count) => count + 1);
      setScrollToTop({ key: "top" });
      return;
    }
    const failure = failureMessage(result, m, m(msg("Could not add the to-do.")));
    if (failure !== null) setAddError(failure);
  };

  const noProjectLabel = m(msg({ context: "to-do project picker" })`No project`);
  const addPickerLabel = selectedAddProject?.title ?? noProjectLabel;
  const addProjectItems: NavigationFilter[] = [
    { id: NO_PROJECT, title: noProjectLabel, group: "", on: selectedAddProject === null },
    ...addProjectOptions.map((option) => ({
      id: option.key,
      title:
        todoEnvironments.length > 1
          ? `${option.title} · ${environmentLabels.get(option.environmentId) ?? option.environmentId}`
          : option.title,
      group: "",
      on: option.key === selectedAddProject?.key,
    })),
  ];
  const filterLabel =
    activeProjectId === null
      ? m(msg("All projects"))
      : (filterProjects.get(activeProjectId)?.title ?? m(msg("All projects")));
  const filterItems: NavigationFilter[] = [
    { id: NO_PROJECT, title: m(msg("All projects")), group: "", on: activeProjectId === null },
    ...filterOptions.map((option) => ({
      id: option.id,
      title: option.title,
      group: "",
      on: option.id === activeProjectId,
    })),
  ];

  const rows: ReactNode[] = [];
  if (pageState.kind === "ready") {
    for (const row of pageState.open) {
      rows.push(
        <TodoRowView
          key={`${row.environmentId}:${row.item.id}`}
          row={row}
          done={false}
          now={now}
          projectName={
            row.item.projectId === undefined
              ? null
              : (projectByKey.get(projectKey(row.environmentId, row.item.projectId))?.title ?? null)
          }
          environmentLabel={
            showEnvironmentNames
              ? (environmentLabels.get(row.environmentId) ?? row.environmentId)
              : null
          }
        />,
      );
    }
    if (pageState.done.length > 0) {
      rows.push(
        <DoneHeader
          key="done-header"
          count={pageState.done.length}
          expanded={doneExpanded}
          onPress={() => setDoneExpanded((current) => !current)}
        />,
      );
      if (doneExpanded) {
        for (const row of pageState.done) {
          rows.push(
            <TodoRowView
              key={`${row.environmentId}:${row.item.id}`}
              row={row}
              done
              now={now}
              projectName={
                row.item.projectId === undefined
                  ? null
                  : (projectByKey.get(projectKey(row.environmentId, row.item.projectId))?.title ??
                    null)
              }
              environmentLabel={
                showEnvironmentNames
                  ? (environmentLabels.get(row.environmentId) ?? row.environmentId)
                  : null
              }
            />,
          );
        }
      }
    }
  }

  const header = (
    <View layout={{ gap: 12, paddingLeft: 16, paddingRight: 16, paddingTop: 12 }}>
      {showAddForm ? (
        <View
          layout={{ gap: 10, padding: 12 }}
          style={{ background: theme.groupedCard, cornerRadius: 20 }}
        >
          <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <View
              layout={{
                flex: 1,
                minWidth: 0,
                paddingLeft: 12,
                paddingRight: 12,
                justifyContent: "center",
                borderWidth: 1,
              }}
              style={{
                background: theme.inputBackground,
                borderColor: theme.inputBorder,
                cornerRadius: 12,
                opacity: canAdd ? 1 : 0.5,
              }}
            >
              <TextInput
                key={addCount}
                ref={addInput}
                placeholder={m(msg("Add a to-do"))}
                onBeforeTextChange={(edit) => (canAdd && !adding ? edit.proposedText : edit.text)}
                onTextChanged={(change) => {
                  setAddText(change.text);
                  if (addError !== null) setAddError(null);
                }}
                layout={{ height: 42 }}
                style={{ background: theme.inputBackground }}
              />
            </View>
            <Button
              compact
              label={m(msg("Add"))}
              disabled={!canAdd || adding || addText.trim() === ""}
              onPress={() => void submitAdd()}
            />
          </View>
          <View layout={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
            <FilterMenuChip
              label={addPickerLabel}
              active={selectedAddProject !== null}
              selectionIcon="folder"
              accessibilityTitle={m(msg`To-do project: ${{ project: addPickerLabel }}`)}
              items={addProjectItems}
              onSelect={(id) => {
                setSelectedAddKey(id);
              }}
            />
            {canAdd ? null : (
              <Text fontSize={12} color={theme.muted}>
                {m(msg("This connection can’t add to-dos."))}
              </Text>
            )}
          </View>
          {addError === null ? null : (
            <Text fontSize={13} color={theme.danger} numberOfLines={0}>
              {addError}
            </Text>
          )}
        </View>
      ) : null}
      {filterOptions.length > 0 ? (
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <FilterMenuChip
            label={filterLabel}
            active={activeProjectId !== null}
            icon
            accessibilityTitle={m(msg`Filter to-dos by project: ${{ project: filterLabel }}`)}
            items={filterItems}
            onSelect={(id) => {
              setSelectedAddKey(null);
              if (id === NO_PROJECT) setSelectedProjectId(null);
              else setSelectedProjectId(id as ProjectId);
            }}
          />
        </View>
      ) : null}
      {environmentErrors.map(({ environmentId, message }) => (
        <Text
          key={environmentId}
          fontSize={13}
          color={theme.danger}
          numberOfLines={0}
          layout={{ paddingLeft: 2, paddingRight: 2 }}
        >
          {todoEnvironments.length > 1
            ? `${environmentLabels.get(environmentId) ?? environmentId}: ${message}`
            : message}
        </Text>
      ))}
    </View>
  );

  const empty = (() => {
    if (pageState.kind === "loading") {
      return (
        <View layout={{ paddingTop: 72, alignItems: "center" }}>
          <ActivityIndicator />
        </View>
      );
    }
    if (pageState.kind === "missing") {
      const message = pageState.environments
        .map(({ environmentId, availability }) => {
          const text = todoAvailabilityMessage(availability, m);
          const label = environmentLabels.get(environmentId);
          return todoEnvironments.length > 1 && label !== undefined ? `${label}: ${text}` : text;
        })
        .join("\n");
      return (
        <ListMessage
          icon="exclamationmark.triangle"
          title={m(msg("To-dos unavailable"))}
          detail={message}
        />
      );
    }
    if (activeProjectId !== null) {
      return (
        <ListMessage
          icon="checkmark.circle"
          title={m(msg("No to-dos in this project"))}
          detail={m(msg("Try all projects, or add one above."))}
        />
      );
    }
    return (
      <ListMessage
        icon="checkmark.circle"
        title={m(msg("No to-dos yet"))}
        detail={m(msg("Add one above, or ask an agent to save one for later."))}
      />
    );
  })();

  return (
    <View layout={{ flex: 1 }} style={{ background: theme.screen }}>
      <NavigationBar
        title={props?.standalone ? { text: m(msg("To-do")) } : forgeTitle}
        railCompose={!props?.standalone}
      />
      {header}
      <ScrollPage lazy paddingBottom={listBottomPadding} scrollTo={scrollToTop}>
        <View key="top" layout={{ height: 1 }} />
        {rows}
        {pageState.kind === "ready" ? null : empty}
      </ScrollPage>
    </View>
  );
}
