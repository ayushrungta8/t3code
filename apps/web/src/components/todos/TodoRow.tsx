import { useAtomValue } from "@effect/atom-react";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import {
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
} from "@t3tools/client-runtime/state/runtime";
import type { TodoRow as TodoRowModel } from "@t3tools/client-runtime/todos";
import { Link } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { Trash2Icon } from "lucide-react";
import { Fragment, useRef, useState, type ReactNode } from "react";

import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { textDirection } from "../../textDirection";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Textarea } from "../ui/textarea";

export function TodoRow({
  row,
  projectName,
  environmentName,
  showEnvironment,
  nowMs,
}: {
  readonly row: TodoRowModel;
  readonly projectName: string | undefined;
  readonly environmentName: string;
  readonly showEnvironment: boolean;
  readonly nowMs: number;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { environmentId, item } = row;
  const canEdit = useAtomValue(serverEnvironment.editTodo.permissionAtom(environmentId));
  const canToggle = useAtomValue(serverEnvironment.setTodoDone.permissionAtom(environmentId));
  const canDelete = useAtomValue(serverEnvironment.deleteTodo.permissionAtom(environmentId));
  const editTodo = useAtomCommand(serverEnvironment.editTodo, {
    label: "to-do edit",
    reportFailure: false,
  });
  const setTodoDone = useAtomCommand(serverEnvironment.setTodoDone, {
    label: "to-do set done",
    reportFailure: false,
  });
  const deleteTodo = useAtomCommand(serverEnvironment.deleteTodo, {
    label: "to-do delete",
    reportFailure: false,
  });
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(item.text);
  const cancelled = useRef(false);

  const handleToggle = async (done: boolean) => {
    if (pending || !canToggle) return;
    setPending(true);
    setError(null);
    const result = await setTodoDone({
      environmentId,
      input: { id: item.id, done },
    });
    setPending(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      setError(atomCommandFailureMessage(result, messages));
    }
  };

  const handleDelete = async () => {
    if (pending || !canDelete) return;
    setPending(true);
    setError(null);
    const result = await deleteTodo({
      environmentId,
      input: { id: item.id },
    });
    setPending(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      setError(atomCommandFailureMessage(result, messages));
    }
  };

  const beginEdit = () => {
    if (!canEdit || pending) return;
    cancelled.current = false;
    setDraft(item.text);
    setError(null);
    setEditing(true);
  };

  const commitEdit = async () => {
    const next = draft.trim();
    if (next === item.text) {
      setEditing(false);
      return;
    }
    if (next.length === 0) {
      setError(gt`A to-do needs some text.`);
      return;
    }
    if (pending || !canEdit) {
      setEditing(false);
      return;
    }
    setPending(true);
    setError(null);
    const result = await editTodo({
      environmentId,
      input: { id: item.id, text: next },
    });
    setPending(false);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        setError(atomCommandFailureMessage(result, messages));
      }
      return;
    }
    setEditing(false);
  };

  const handleBlur = () => {
    if (cancelled.current) {
      cancelled.current = false;
      setEditing(false);
      return;
    }
    void commitEdit();
  };

  const meta: Array<{ readonly key: string; readonly node: ReactNode }> = [];
  if (projectName !== undefined) {
    meta.push({
      key: "project",
      node: (
        <bdi dir="auto" className="min-w-0 break-words">
          {projectName}
        </bdi>
      ),
    });
  }
  if (showEnvironment) {
    meta.push({
      key: "environment",
      node: (
        <bdi dir="auto" className="min-w-0 break-words">
          {environmentName}
        </bdi>
      ),
    });
  }
  if (item.threadId !== undefined) {
    meta.push({
      key: "thread",
      node: (
        <Link
          to="/$environmentId/$threadId"
          params={{ environmentId, threadId: item.threadId }}
          className="rounded-sm underline underline-offset-2 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <T>Thread</T>
        </Link>
      ),
    });
  }
  const age = formatRelativeTimeLabel(item.createdAt, messages, nowMs);
  if (age.length > 0) {
    meta.push({ key: "age", node: <span>{age}</span> });
  }

  return (
    <li className="flex items-start gap-3 py-2.5">
      <Checkbox
        checked={item.done}
        disabled={!canToggle || pending}
        aria-label={item.done ? gt`Reopen to-do` : gt`Mark to-do as done`}
        className="mt-0.5"
        onCheckedChange={(checked) => void handleToggle(checked)}
      />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        {editing ? (
          <Textarea
            autoFocus
            rows={1}
            value={draft}
            aria-label={gt`Edit to-do`}
            disabled={pending}
            onBlur={handleBlur}
            onFocus={(event) => {
              const end = event.currentTarget.value.length;
              event.currentTarget.setSelectionRange(end, end);
            }}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                event.currentTarget.blur();
              } else if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                cancelled.current = true;
                setDraft(item.text);
                setEditing(false);
              }
            }}
          />
        ) : item.done ? (
          <span
            dir={textDirection(item.text)}
            className="min-w-0 whitespace-pre-wrap break-words text-muted-foreground text-sm line-through"
          >
            {item.text}
          </span>
        ) : canEdit ? (
          <button
            type="button"
            dir={textDirection(item.text)}
            onClick={beginEdit}
            className="min-w-0 cursor-text rounded-sm text-left text-sm break-words whitespace-pre-wrap outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            {item.text}
          </button>
        ) : (
          <span
            dir={textDirection(item.text)}
            className="min-w-0 break-words text-sm whitespace-pre-wrap"
          >
            {item.text}
          </span>
        )}
        {meta.length > 0 ? (
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-muted-foreground text-xs">
            {meta.map((part, index) => (
              <Fragment key={part.key}>
                {index > 0 ? <span aria-hidden>·</span> : null}
                {part.node}
              </Fragment>
            ))}
          </div>
        ) : null}
        {error !== null ? (
          <p role="alert" className="text-destructive text-xs">
            {error}
          </p>
        ) : null}
      </div>
      <Button
        type="button"
        variant="ghost-muted"
        size="icon-sm"
        aria-label={gt`Delete to-do`}
        disabled={!canDelete || pending}
        onClick={() => void handleDelete()}
      >
        <Trash2Icon aria-hidden />
      </Button>
    </li>
  );
}
