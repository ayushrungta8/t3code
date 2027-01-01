import { LegendList } from "@legendapp/list/react-native";
import { useAtomValue } from "@effect/atom-react";
import {
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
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
import { StackActions, useNavigation } from "@react-navigation/native";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Option from "effect/Option";
import { T, useGT, useMessages } from "gt-react-native";
import { Fragment, useRef, useState, type ReactNode } from "react";
import { Platform, Pressable, View, type TextInputInstance } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { RelativeTime } from "../../components/RelativeTime";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { EmptyState } from "../../components/ui/EmptyState";
import { KeyboardPaddedBody } from "../../components/ui/KeyboardPaddedBody";
import { Menu } from "../../components/ui/Menu";
import { Notice } from "../../components/ui/Notice";
import { cn } from "../../lib/cn";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { useProjects, useThreadShell } from "../../state/entities";
import { environmentPresentations } from "../../state/presentation";
import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { ListFilterMenu } from "../layout/workspace/ListFilterMenu";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import type { MessageResolver } from "../../i18n/messages";

const NO_PROJECT = "__no_project__";

interface ProjectOption {
  readonly key: string;
  readonly title: string;
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
}

function projectKey(environmentId: EnvironmentId, projectId: ProjectId) {
  return `${environmentId}:${projectId}`;
}

function menuActions(
  items: ReadonlyArray<{ readonly id: string; readonly title: string; readonly selected: boolean }>,
) {
  return items.map((item) => ({
    id: item.id,
    title: item.title,
    state: item.selected ? ("on" as const) : ("off" as const),
  }));
}

function failureMessage(
  result: AtomCommandResult<unknown, unknown>,
  m: MessageResolver,
  fallback: string,
): string | null {
  if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return null;
  return atomCommandFailureMessage(result, m) || fallback;
}

function TodoRowView(props: {
  readonly row: TodoRow;
  readonly projectName: string | null;
  readonly environmentLabel: string | null;
  readonly done: boolean;
}) {
  const { row, done } = props;
  const { item } = row;
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const canToggle = useAtomValue(serverEnvironment.setTodoDone.permissionAtom(row.environmentId));
  const canEdit = useAtomValue(serverEnvironment.editTodo.permissionAtom(row.environmentId));
  const canDelete = useAtomValue(serverEnvironment.deleteTodo.permissionAtom(row.environmentId));
  const setDone = useAtomCommand(serverEnvironment.setTodoDone, { reportFailure: false });
  const editTodo = useAtomCommand(serverEnvironment.editTodo, { reportFailure: false });
  const deleteTodo = useAtomCommand(serverEnvironment.deleteTodo, { reportFailure: false });
  const threadRef = item.threadId
    ? { environmentId: row.environmentId, threadId: item.threadId }
    : null;
  const thread = useThreadShell(threadRef);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(item.text);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const saving = useRef(false);
  const draftRef = useRef(item.text);
  const editInputRef = useRef<TextInputInstance>(null);

  const toggle = async () => {
    if (!canToggle || saving.current) return;
    saving.current = true;
    setBusy(true);
    setError(null);
    const result = await setDone({
      environmentId: row.environmentId,
      input: { id: item.id, done: !item.done },
    });
    saving.current = false;
    setBusy(false);
    const failure = failureMessage(result, m, gt`Could not update the to-do.`);
    if (failure !== null) setError(failure);
  };

  const commitEdit = async () => {
    if (!editing || saving.current) return;
    const next = draftRef.current.trim();
    if (next === "" || next === item.text) {
      setEditing(false);
      setError(null);
      return;
    }
    saving.current = true;
    setBusy(true);
    setError(null);
    const result = await editTodo({
      environmentId: row.environmentId,
      input: { id: item.id, text: next },
    });
    saving.current = false;
    setBusy(false);
    const failure = failureMessage(result, m, gt`Could not save the to-do.`);
    if (failure === null) {
      setEditing(false);
    } else {
      setError(failure);
    }
  };

  const startEditing = () => {
    if (!canEdit || saving.current) return;
    setDraft(item.text);
    draftRef.current = item.text;
    setError(null);
    setEditing(true);
  };

  const confirmDelete = () => {
    if (!canDelete || saving.current) return;
    Dialog.alert(gt`Delete to-do?`, item.text, [
      { text: gt`Cancel`, style: "cancel" },
      {
        text: gt`Delete`,
        style: "destructive",
        onPress: () => {
          if (saving.current) return;
          saving.current = true;
          setBusy(true);
          setError(null);
          void deleteTodo({
            environmentId: row.environmentId,
            input: { id: item.id },
          }).then((result) => {
            saving.current = false;
            const failure = failureMessage(result, m, gt`Could not delete the to-do.`);
            if (failure === null) {
              setBusy(false);
            } else {
              setBusy(false);
              setError(failure);
            }
          });
        },
      },
    ]);
  };

  const meta: Array<{ readonly key: string; readonly node: ReactNode }> = [];
  if (props.environmentLabel !== null) {
    meta.push({
      key: "environment",
      node: (
        <Text className="max-w-[35%] shrink-0 text-xs text-foreground-muted" numberOfLines={1}>
          {props.environmentLabel}
        </Text>
      ),
    });
  }
  if (props.projectName !== null) {
    meta.push({
      key: "project",
      node: (
        <Text className="max-w-[35%] shrink-0 text-xs text-foreground-muted" numberOfLines={1}>
          {props.projectName}
        </Text>
      ),
    });
  } else if (item.projectId === undefined) {
    meta.push({
      key: "project",
      node: (
        <Text className="text-xs text-foreground-muted">
          <T>No project</T>
        </Text>
      ),
    });
  }
  if (item.threadId !== undefined) {
    if (thread !== null && threadRef !== null) {
      meta.push({
        key: "thread",
        node: (
          <Pressable
            accessibilityRole="link"
            accessibilityLabel={gt`Open thread ${{ title: thread.title || gt`Original thread` }}`}
            hitSlop={6}
            onPress={() =>
              navigation.dispatch(
                StackActions.push("Thread", {
                  environmentId: threadRef.environmentId,
                  threadId: threadRef.threadId,
                  title: thread.title,
                  subtitle: props.projectName ?? "",
                }),
              )
            }
            className="min-w-0 shrink active:opacity-60"
          >
            <Text className="text-xs text-primary" numberOfLines={1}>
              {thread.title || gt`Original thread`}
            </Text>
          </Pressable>
        ),
      });
    } else {
      meta.push({
        key: "thread",
        node: (
          <Text className="text-xs text-foreground-muted" numberOfLines={1}>
            <T>Original thread</T>
          </Text>
        ),
      });
    }
  }
  meta.push({
    key: "age",
    node: (
      <Text className="text-xs text-foreground-muted">
        <RelativeTime timestamp={done ? (item.completedAt ?? item.updatedAt) : item.createdAt} />
      </Text>
    ),
  });

  const iconSize = 22;
  return (
    <View
      className={cn(
        "flex-row items-start gap-1 border-b border-border-subtle px-4 py-3",
        done && "opacity-75",
      )}
    >
      <Pressable
        accessibilityRole="checkbox"
        accessibilityLabel={
          done
            ? gt`Mark ${{ todo: item.text }} as not done`
            : gt`Mark ${{ todo: item.text }} as done`
        }
        accessibilityState={{ checked: done, disabled: !canToggle || busy }}
        disabled={!canToggle || busy}
        onPress={() => void toggle()}
        hitSlop={6}
        className={cn(
          "h-11 w-11 items-center justify-center active:opacity-60",
          (!canToggle || busy) && "opacity-45",
        )}
      >
        <SymbolView
          name={done ? "checkmark.circle.fill" : "circle"}
          size={iconSize}
          tintColorClassName={done ? "accent-primary" : "accent-icon-muted"}
          type="monochrome"
        />
      </Pressable>
      <View className="min-w-0 flex-1 gap-1 pt-1.5">
        {editing ? (
          <View className="flex-row items-start gap-2">
            <TextInput
              ref={editInputRef}
              value={draft}
              multiline
              autoFocus
              editable={canEdit && !busy}
              onChangeText={(value) => {
                draftRef.current = value;
                setDraft(value);
              }}
              onBlur={() => void commitEdit()}
              submitBehavior="blurAndSubmit"
              returnKeyType="done"
              accessibilityLabel={gt`Edit to-do`}
              className="min-h-10 flex-1 rounded-xl px-3 py-2 text-base"
            />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt`Save to-do`}
              disabled={busy}
              onPress={() => void commitEdit()}
              hitSlop={6}
              className="h-11 w-11 items-center justify-center active:opacity-60"
            >
              <SymbolView
                name="checkmark"
                size={20}
                tintColorClassName="accent-primary"
                type="monochrome"
              />
            </Pressable>
          </View>
        ) : (
          <Pressable
            accessibilityRole={canEdit ? "button" : undefined}
            accessibilityLabel={canEdit ? gt`Edit ${{ todo: item.text }}` : undefined}
            disabled={!canEdit}
            onPress={startEditing}
            className={cn("min-h-8 justify-center", canEdit && "active:opacity-60")}
          >
            <Text
              className={cn(
                "text-base leading-normal text-foreground",
                done && "text-foreground-muted line-through",
              )}
            >
              {item.text}
            </Text>
          </Pressable>
        )}
        <View className="flex-row items-center gap-x-1.5">
          {meta.flatMap((part, index) =>
            index === 0
              ? [<Fragment key={part.key}>{part.node}</Fragment>]
              : [
                  <Text key={`sep-${part.key}`} className="text-xs text-foreground-muted">
                    ·
                  </Text>,
                  <Fragment key={part.key}>{part.node}</Fragment>,
                ],
          )}
        </View>
        {error === null ? null : (
          <Text className="text-sm text-danger-foreground" accessibilityRole="alert">
            {error}
          </Text>
        )}
      </View>
      {canDelete ? (
        <Menu
          title={gt`To-do actions`}
          actions={[{ id: "delete", title: gt`Delete`, attributes: { destructive: true } }]}
          onPressAction={({ nativeEvent }) => {
            if (nativeEvent.event === "delete") confirmDelete();
          }}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`Delete ${{ todo: item.text }}`}
            disabled={busy}
            hitSlop={6}
            className={cn(
              "h-11 w-11 items-center justify-center active:opacity-60",
              busy && "opacity-45",
            )}
          >
            <SymbolView
              name="ellipsis"
              size={18}
              tintColorClassName="accent-icon"
              type="monochrome"
            />
          </Pressable>
        </Menu>
      ) : (
        <View className="h-11 w-11" />
      )}
    </View>
  );
}

type ListItem =
  | { readonly kind: "row"; readonly key: string; readonly row: TodoRow; readonly done: boolean }
  | { readonly kind: "done"; readonly key: string; readonly count: number };

function DoneHeader(props: {
  readonly count: number;
  readonly expanded: boolean;
  readonly onPress: () => void;
}) {
  const gt = useGT();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={gt`Done (${{ count: props.count }})`}
      accessibilityState={{ expanded: props.expanded }}
      onPress={props.onPress}
      className="flex-row items-center gap-2 border-b border-border-subtle bg-subtle px-4 py-2.5 active:opacity-70"
    >
      <SymbolView
        name={props.expanded ? "chevron.down" : "chevron.right"}
        size={12}
        tintColorClassName="accent-icon-muted"
        type="monochrome"
      />
      <Text className="font-t3-medium text-sm text-foreground-muted">
        {gt`Done (${{ count: props.count }})`}
      </Text>
    </Pressable>
  );
}

export function TodosScreen() {
  const gt = useGT();
  const m = useMessages();
  const insets = useSafeAreaInsets();
  const presentations = useAtomValue(environmentPresentations.presentationsAtom);
  const todoEnvironments = connectedTodoEnvironments(presentations.values());
  const environmentLabels = new Map(
    todoEnvironments.map((environment) => [environment.environmentId, environment.label]),
  );
  const environmentIdsKey = JSON.stringify(
    todoEnvironments.map((environment) => environment.environmentId),
  );
  const live = useAtomValue(serverEnvironment.todosLiveAcross(environmentIdsKey));
  const projects = useProjects();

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
        message: formatEnvironmentQueryError(entry.result.cause, m),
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
  const addTodo = useAtomCommand(serverEnvironment.addTodo, { reportFailure: false });
  const addInputRef = useRef<TextInputInstance>(null);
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
    const result = await addTodo({
      environmentId: targetEnvironmentId,
      input: {
        text,
        ...(selectedAddProject === null ? {} : { projectId: selectedAddProject.projectId }),
      },
    });
    addingRef.current = false;
    setAdding(false);
    if (result._tag === "Success") {
      // Typing stays possible while the add is saving.
      setAddText((current) => (current.trim() === text ? "" : current));
      setAddError(null);
      addInputRef.current?.focus();
      return;
    }
    const failure = failureMessage(result, m, gt`Could not add the to-do.`);
    if (failure !== null) setAddError(failure);
  };

  const noProjectLabel = gt({ context: "to-do project picker" })`No project`;
  const addPickerLabel = selectedAddProject?.title ?? noProjectLabel;
  const addProjectActions = menuActions([
    { id: NO_PROJECT, title: noProjectLabel, selected: selectedAddProject === null },
    ...addProjectOptions.map((option) => ({
      id: option.key,
      title:
        todoEnvironments.length > 1
          ? `${option.title} · ${environmentLabels.get(option.environmentId) ?? option.environmentId}`
          : option.title,
      selected: option.key === selectedAddProject?.key,
    })),
  ]);
  const filterLabel =
    activeProjectId === null
      ? gt`All projects`
      : (filterProjects.get(activeProjectId)?.title ?? gt`All projects`);
  const filterActions = menuActions([
    { id: NO_PROJECT, title: gt`All projects`, selected: activeProjectId === null },
    ...filterOptions.map((option) => ({
      id: option.id,
      title: option.title,
      selected: option.id === activeProjectId,
    })),
  ]);

  const items: ListItem[] = [];
  if (pageState.kind === "ready") {
    for (const row of pageState.open) {
      items.push({ kind: "row", key: `${row.environmentId}:${row.item.id}`, row, done: false });
    }
    if (pageState.done.length > 0) {
      items.push({ kind: "done", key: "done-header", count: pageState.done.length });
      if (doneExpanded) {
        for (const row of pageState.done) {
          items.push({ kind: "row", key: `${row.environmentId}:${row.item.id}`, row, done: true });
        }
      }
    }
  }

  const emptyContent = (() => {
    if (pageState.kind === "loading") {
      return <AppActivityIndicator className="my-10" />;
    }
    if (pageState.kind === "missing") {
      const message = pageState.environments
        .map(({ environmentId, availability }) => {
          const text = todoAvailabilityMessage(availability, m);
          const label = environmentLabels.get(environmentId);
          return todoEnvironments.length > 1 && label !== undefined ? `${label}: ${text}` : text;
        })
        .join("\n");
      return <EmptyState variant="plain" title={gt`To-dos unavailable`} detail={message} />;
    }
    return activeProjectId !== null ? (
      <EmptyState
        variant="plain"
        title={gt`No to-dos in this project`}
        detail={gt`Try all projects, or add one above.`}
      />
    ) : (
      <EmptyState
        variant="plain"
        title={gt`No to-dos yet`}
        detail={gt`Add one above, or ask an agent to save one for later.`}
      />
    );
  })();

  const header = (
    <View className="gap-3 px-4 pt-4 pb-3">
      {showAddForm ? (
        <View className="gap-2">
          <View className="flex-row items-center gap-2">
            <TextInput
              ref={addInputRef}
              value={addText}
              onChangeText={(value) => {
                setAddText(value);
                if (addError !== null) setAddError(null);
              }}
              editable={canAdd}
              placeholder={gt`Add a to-do`}
              accessibilityLabel={gt`Add a to-do`}
              returnKeyType="done"
              submitBehavior="submit"
              onSubmitEditing={() => void submitAdd()}
              className="min-h-11 flex-1"
            />
            <Button
              label={gt`Add`}
              size="compact"
              onPress={() => void submitAdd()}
              disabled={!canAdd || adding || addText.trim() === ""}
            />
          </View>
          <View className="flex-row flex-wrap items-center gap-2">
            <ListFilterMenu
              label={addPickerLabel}
              accessibilityLabel={gt`To-do project: ${{ project: addPickerLabel }}`}
              active={selectedAddProject !== null}
              selectionIcon="folder"
              actions={addProjectActions}
              onSelect={(id) => {
                setSelectedAddKey(id);
              }}
            />
            {canAdd ? null : (
              <Text className="text-xs text-foreground-muted">
                <T>This connection can’t add to-dos.</T>
              </Text>
            )}
          </View>
          {addError === null ? null : <Notice tone="danger" message={addError} />}
        </View>
      ) : null}
      {filterOptions.length > 0 ? (
        <View className="flex-row items-center gap-2">
          <ListFilterMenu
            label={filterLabel}
            accessibilityLabel={gt`Filter to-dos by project: ${{ project: filterLabel }}`}
            active={activeProjectId !== null}
            icon
            actions={filterActions}
            onSelect={(id) => {
              setSelectedAddKey(null);
              if (id === NO_PROJECT) setSelectedProjectId(null);
              else setSelectedProjectId(id as ProjectId);
            }}
          />
        </View>
      ) : null}
      {environmentErrors.map(({ environmentId, message }) => (
        <Text key={environmentId} className="text-sm text-danger-foreground">
          {todoEnvironments.length > 1
            ? `${environmentLabels.get(environmentId) ?? environmentId}: ${message}`
            : message}
        </Text>
      ))}
    </View>
  );

  return (
    <SettingsScreen title={gt`To-do`}>
      <View className="flex-1">
        {header}
        <KeyboardPaddedBody>
          <LegendList
            renderScrollComponent={NativeScrollView}
            className="flex-1"
            data={items}
            keyExtractor={(item) => item.key}
            getItemType={(item) => item.kind}
            extraData={{ doneExpanded, showEnvironmentNames, filtered, projects }}
            estimatedItemSize={76}
            contentInsetAdjustmentBehavior="automatic"
            automaticallyAdjustKeyboardInsets={Platform.OS === "ios"}
            keyboardDismissMode={Platform.OS === "ios" ? "interactive" : "on-drag"}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
            contentContainerStyle={{
              paddingBottom: Math.max(insets.bottom, 16) + 24,
            }}
            ListEmptyComponent={<View className="px-4">{emptyContent}</View>}
            renderItem={({ item }) =>
              item.kind === "done" ? (
                <DoneHeader
                  count={item.count}
                  expanded={doneExpanded}
                  onPress={() => setDoneExpanded((current) => !current)}
                />
              ) : (
                <TodoRowView
                  row={item.row}
                  done={item.done}
                  projectName={
                    item.row.item.projectId === undefined
                      ? null
                      : (projectByKey.get(
                          projectKey(item.row.environmentId, item.row.item.projectId),
                        )?.title ?? null)
                  }
                  environmentLabel={
                    showEnvironmentNames
                      ? (environmentLabels.get(item.row.environmentId) ?? item.row.environmentId)
                      : null
                  }
                />
              )
            }
          />
        </KeyboardPaddedBody>
      </View>
    </SettingsScreen>
  );
}
