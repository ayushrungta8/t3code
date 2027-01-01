import {
  VAULT_ENTRY_LIMITS,
  isMultilineVaultSecret,
  isVaultEntryDirty,
  normalizeVaultEntryForm,
  normalizeVaultProjectIds,
  safeVaultHttpUrl,
  validateVaultEntryForm,
  vaultSecretLineCount,
  type VaultEntryDraft,
  type VaultEntryFormField,
} from "@t3tools/client-runtime/vault";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { VaultEntry } from "@t3tools/contracts/vault";
import { T, Var, part, plural, useGT, useMessages } from "gt-react";
import {
  ArrowLeftIcon,
  CheckIcon,
  CopyIcon,
  ExternalLinkIcon,
  EyeIcon,
  EyeOffIcon,
  Trash2Icon,
} from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import { writeTextToClipboard } from "../../hooks/useCopyToClipboard";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button, InlineButton } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import { VAULT_FORM_ISSUE_COPY } from "./vaultErrors";

export interface VaultProjectOption {
  readonly id: ProjectId;
  readonly title: string;
}

export interface VaultSaveResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly field?: VaultEntryFormField;
}

export function VaultEntryEditor({
  mode,
  initialEntry,
  loading,
  loadError,
  projects,
  saving,
  deleting,
  onDirtyChange,
  onSave,
  onDelete,
  onCancel,
  onRetryLoad,
  onBack,
  showBack,
}: {
  readonly mode: "create" | "edit";
  readonly initialEntry: VaultEntry | null;
  readonly loading: boolean;
  readonly loadError: string | null;
  readonly projects: ReadonlyArray<VaultProjectOption>;
  readonly saving: boolean;
  readonly deleting: boolean;
  readonly onDirtyChange: (dirty: boolean) => void;
  readonly onSave: (draft: VaultEntryDraft) => Promise<VaultSaveResult>;
  readonly onDelete: () => Promise<string | null>;
  readonly onCancel: () => void;
  readonly onRetryLoad: () => void;
  readonly onBack: () => void;
  readonly showBack: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const nameId = useId();
  const secretId = useId();
  const usernameId = useId();
  const urlId = useId();
  const notesId = useId();

  const baseline: VaultEntryDraft = {
    name: initialEntry?.name ?? "",
    username: initialEntry?.username ?? "",
    url: initialEntry?.url ?? "",
    secret: initialEntry?.secret ?? "",
    notes: initialEntry?.notes ?? "",
    projectIds: normalizeVaultProjectIds(initialEntry?.projectIds ?? []),
  };

  const [name, setName] = useState(baseline.name);
  const [secret, setSecret] = useState(baseline.secret);
  const [username, setUsername] = useState(baseline.username);
  const [url, setUrl] = useState(baseline.url);
  const [notes, setNotes] = useState(baseline.notes);
  const [projectIds, setProjectIds] = useState<ProjectId[]>(() => [...baseline.projectIds]);
  const [secretVisible, setSecretVisible] = useState(false);
  const [multilineMode, setMultilineMode] = useState(() => isMultilineVaultSecret(baseline.secret));
  const [submitted, setSubmitted] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [copiedField, setCopiedField] = useState<"secret" | "username" | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const current: VaultEntryDraft = {
    name,
    username,
    url,
    secret,
    notes,
    projectIds,
  };
  const dirty = loading || loadError !== null ? false : isVaultEntryDirty(baseline, current);
  const formErrors = validateVaultEntryForm(current);
  const hasValidationErrors = Object.keys(formErrors).length > 0;
  const isMultiline = multilineMode || isMultilineVaultSecret(secret);
  const secretLineCount = vaultSecretLineCount(secret);
  const externalUrl = safeVaultHttpUrl(url);

  const knownProjectIds = new Set(projects.map((project) => project.id));
  const unknownProjectIds = projectIds.filter((id) => !knownProjectIds.has(id));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reports dirty state to parent navigation guard
  useEffect(() => {
    onDirtyChange(dirty);
  }, [dirty, onDirtyChange]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the copied indicator timer on unmount
  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const copySilently = (field: "secret" | "username", value: string) => {
    if (value.length === 0) return;
    void writeTextToClipboard(value).then(
      (ok) => {
        if (!ok) return;
        setCopiedField(field);
        if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
        copyTimerRef.current = setTimeout(() => {
          setCopiedField(null);
          copyTimerRef.current = null;
        }, 2000);
      },
      () => undefined,
    );
  };

  const toggleProject = (projectId: ProjectId, checked: boolean) => {
    setProjectIds((prev) =>
      checked
        ? normalizeVaultProjectIds([...prev, projectId])
        : prev.filter((id) => id !== projectId),
    );
    if (serverError !== null) setServerError(null);
  };

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSubmitted(true);
    setServerError(null);
    if (saving || deleting || hasValidationErrors) return;
    const normalized = normalizeVaultEntryForm(current);
    const result = await onSave({
      ...normalized,
      projectIds: normalizeVaultProjectIds(projectIds),
    });
    if (!result.ok && result.error !== undefined) {
      setServerError(result.error);
    }
  };

  const handleConfirmDelete = async () => {
    setDeleteError(null);
    const err = await onDelete();
    if (err !== null) {
      setDeleteError(err);
      return;
    }
    setDeleteDialogOpen(false);
  };

  const fieldError = (field: VaultEntryFormField): string | null => {
    if (!submitted) return null;
    const issue = formErrors[field];
    return issue === undefined ? null : m(VAULT_FORM_ISSUE_COPY[issue]);
  };

  if (loading) {
    return (
      <div className="flex flex-1 flex-col">
        {showBack ? (
          <div className="flex shrink-0 items-center border-b px-4 py-2.5 md:hidden">
            <Button type="button" variant="ghost-muted" size="sm" onClick={onBack}>
              <ArrowLeftIcon aria-hidden />
              <T>Back</T>
            </Button>
          </div>
        ) : null}
        <div
          role="status"
          className="flex flex-1 items-center justify-center gap-2 py-12 text-muted-foreground text-sm"
        >
          <Spinner />
          <T>Loading secret…</T>
        </div>
      </div>
    );
  }

  if (loadError !== null) {
    return (
      <div className="flex flex-1 flex-col">
        {showBack ? (
          <div className="flex shrink-0 items-center border-b px-4 py-2.5 md:hidden">
            <Button type="button" variant="ghost-muted" size="sm" onClick={onBack}>
              <ArrowLeftIcon aria-hidden />
              <T>Back</T>
            </Button>
          </div>
        ) : null}
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
          <p role="alert" className="text-destructive text-sm">
            {loadError}
          </p>
          <Button type="button" variant="outline" size="sm" onClick={onRetryLoad}>
            <T>Try again</T>
          </Button>
        </div>
      </div>
    );
  }

  const nameError = fieldError("name");
  const secretError = fieldError("secret");
  const usernameError = fieldError("username");
  const urlError = fieldError("url");
  const notesError = fieldError("notes");

  return (
    <form
      autoComplete="off"
      className="flex min-h-0 flex-1 flex-col"
      noValidate
      onSubmit={handleSubmit}
    >
      <div className="flex shrink-0 items-center justify-between gap-2 border-b px-4 py-2.5 sm:px-6">
        <div className="flex min-w-0 items-center gap-2">
          {showBack ? (
            <span className="md:hidden">
              <Button
                type="button"
                variant="ghost-muted"
                size="icon-sm"
                aria-label={gt`Back to secrets`}
                onClick={onBack}
              >
                <ArrowLeftIcon aria-hidden />
              </Button>
            </span>
          ) : null}
          <h2 dir="auto" className="truncate font-semibold text-sm">
            {mode === "create" ? (
              <T>Add secret</T>
            ) : initialEntry?.name ? (
              initialEntry.name
            ) : (
              <T>Edit secret</T>
            )}
          </h2>
        </div>
        {dirty ? (
          <span className="shrink-0 text-muted-foreground text-xs">
            <T>Unsaved changes</T>
          </span>
        ) : null}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-5 sm:px-6">
        <div className="flex max-w-xl flex-col gap-5">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={nameId}>
              <T>Name</T>
            </Label>
            <Input
              id={nameId}
              name="vault-entry-name"
              autoComplete="off"
              autoFocus={mode === "create"}
              maxLength={VAULT_ENTRY_LIMITS.name}
              value={name}
              disabled={saving || deleting}
              aria-invalid={nameError !== null}
              placeholder={gt`e.g. Stripe production API key`}
              onChange={(event) => {
                setName(event.target.value);
                if (serverError !== null) setServerError(null);
              }}
            />
            {nameError !== null ? (
              <p role="alert" className="text-destructive text-xs">
                {nameError}
              </p>
            ) : null}
          </div>

          <div className="flex flex-col gap-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Label htmlFor={secretId}>
                <T>Secret</T>
              </Label>
              <div className="flex items-center gap-3 text-sm">
                <InlineButton
                  type="button"
                  tone="muted"
                  disabled={saving || deleting || (isMultilineVaultSecret(secret) && multilineMode)}
                  onClick={() => {
                    if (isMultilineVaultSecret(secret)) return;
                    setMultilineMode((current) => !current);
                  }}
                >
                  {isMultiline ? <T>Single line</T> : <T>Multi-line</T>}
                </InlineButton>
              </div>
            </div>

            {isMultiline && !secretVisible ? (
              <div className="flex items-center justify-between gap-2 rounded-lg border bg-muted/30 px-3 py-2.5">
                <span className="min-w-0 truncate font-mono text-muted-foreground text-sm">
                  {secret.length === 0 ? (
                    <T>Empty</T>
                  ) : (
                    <>
                      <span aria-hidden>••••••••••••</span>{" "}
                      <span className="font-sans text-xs">
                        {gt`(${plural(
                          { count: secretLineCount },
                          {
                            one: part`${{ count: secretLineCount }} line`,
                            other: part`${{ count: secretLineCount }} lines`,
                          },
                        )})`}
                      </span>
                    </>
                  )}
                </span>
                <div className="flex shrink-0 items-center gap-1">
                  <Button
                    type="button"
                    variant="ghost-muted"
                    size="xs"
                    onClick={() => setSecretVisible(true)}
                  >
                    <EyeIcon aria-hidden />
                    <T>Show</T>
                  </Button>
                  <Button
                    type="button"
                    variant="ghost-muted"
                    size="xs"
                    disabled={secret.length === 0}
                    onClick={() => copySilently("secret", secret)}
                  >
                    {copiedField === "secret" ? (
                      <>
                        <CheckIcon aria-hidden />
                        <T>Copied</T>
                      </>
                    ) : (
                      <>
                        <CopyIcon aria-hidden />
                        <T>Copy</T>
                      </>
                    )}
                  </Button>
                </div>
              </div>
            ) : isMultiline ? (
              <div className="flex flex-col gap-1.5">
                <div className="font-mono">
                  <Textarea
                    id={secretId}
                    name="vault-entry-secret"
                    autoComplete="new-password"
                    rows={5}
                    maxLength={VAULT_ENTRY_LIMITS.secret}
                    value={secret}
                    disabled={saving || deleting}
                    aria-invalid={secretError !== null}
                    placeholder={gt`Paste a private key or multi-line secret`}
                    onChange={(event) => {
                      setSecret(event.target.value);
                      if (serverError !== null) setServerError(null);
                    }}
                  />
                </div>
                <div className="flex items-center justify-end gap-1">
                  <Button
                    type="button"
                    variant="ghost-muted"
                    size="xs"
                    onClick={() => setSecretVisible(false)}
                  >
                    <EyeOffIcon aria-hidden />
                    <T>Hide</T>
                  </Button>
                  <Button
                    type="button"
                    variant="ghost-muted"
                    size="xs"
                    disabled={secret.length === 0}
                    onClick={() => copySilently("secret", secret)}
                  >
                    {copiedField === "secret" ? (
                      <>
                        <CheckIcon aria-hidden />
                        <T>Copied</T>
                      </>
                    ) : (
                      <>
                        <CopyIcon aria-hidden />
                        <T>Copy</T>
                      </>
                    )}
                  </Button>
                </div>
              </div>
            ) : (
              <div className="flex items-center gap-1.5">
                <Input
                  id={secretId}
                  name="vault-entry-secret"
                  type={secretVisible ? "text" : "password"}
                  font="mono"
                  autoComplete="new-password"
                  maxLength={VAULT_ENTRY_LIMITS.secret}
                  value={secret}
                  disabled={saving || deleting}
                  aria-invalid={secretError !== null}
                  placeholder={gt`Secret value`}
                  className="min-w-0 flex-1"
                  onChange={(event) => {
                    setSecret(event.target.value);
                    if (serverError !== null) setServerError(null);
                  }}
                />
                <Button
                  type="button"
                  variant="outline"
                  size="icon-sm"
                  aria-label={secretVisible ? gt`Hide secret` : gt`Show secret`}
                  aria-pressed={secretVisible}
                  onClick={() => setSecretVisible((current) => !current)}
                >
                  {secretVisible ? <EyeOffIcon aria-hidden /> : <EyeIcon aria-hidden />}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="icon-sm"
                  disabled={secret.length === 0}
                  aria-label={copiedField === "secret" ? gt`Secret copied` : gt`Copy secret`}
                  onClick={() => copySilently("secret", secret)}
                >
                  {copiedField === "secret" ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
                </Button>
              </div>
            )}

            {secretError !== null ? (
              <p role="alert" className="text-destructive text-xs">
                {secretError}
              </p>
            ) : null}
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor={usernameId}>
              <T>Username</T>
            </Label>
            <div className="flex items-center gap-1.5">
              <Input
                id={usernameId}
                name="vault-entry-username"
                autoComplete="off"
                maxLength={VAULT_ENTRY_LIMITS.username}
                value={username}
                disabled={saving || deleting}
                aria-invalid={usernameError !== null}
                placeholder={gt`Optional`}
                className="min-w-0 flex-1"
                onChange={(event) => {
                  setUsername(event.target.value);
                  if (serverError !== null) setServerError(null);
                }}
              />
              {username.length > 0 ? (
                <Button
                  type="button"
                  variant="outline"
                  size="icon-sm"
                  aria-label={copiedField === "username" ? gt`Username copied` : gt`Copy username`}
                  onClick={() => copySilently("username", username)}
                >
                  {copiedField === "username" ? (
                    <CheckIcon aria-hidden />
                  ) : (
                    <CopyIcon aria-hidden />
                  )}
                </Button>
              ) : null}
            </div>
            {usernameError !== null ? (
              <p role="alert" className="text-destructive text-xs">
                {usernameError}
              </p>
            ) : null}
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor={urlId}>
              <T>URL</T>
            </Label>
            <div className="flex items-center gap-1.5">
              <Input
                id={urlId}
                name="vault-entry-url"
                type="url"
                autoComplete="off"
                dir="ltr"
                maxLength={VAULT_ENTRY_LIMITS.url}
                value={url}
                disabled={saving || deleting}
                aria-invalid={urlError !== null}
                placeholder={gt`https://example.com`}
                className="min-w-0 flex-1"
                onChange={(event) => {
                  setUrl(event.target.value);
                  if (serverError !== null) setServerError(null);
                }}
              />
              {externalUrl !== null ? (
                <Button
                  variant="outline"
                  size="icon-sm"
                  aria-label={gt`Open URL`}
                  render={<a href={externalUrl} target="_blank" rel="noreferrer noopener" />}
                >
                  <ExternalLinkIcon aria-hidden />
                </Button>
              ) : null}
            </div>
            {urlError !== null ? (
              <p role="alert" className="text-destructive text-xs">
                {urlError}
              </p>
            ) : null}
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor={notesId}>
              <T>Notes</T>
            </Label>
            <Textarea
              id={notesId}
              name="vault-entry-notes"
              autoComplete="off"
              rows={3}
              maxLength={VAULT_ENTRY_LIMITS.notes}
              value={notes}
              disabled={saving || deleting}
              aria-invalid={notesError !== null}
              placeholder={gt`Optional context or recovery notes`}
              onChange={(event) => {
                setNotes(event.target.value);
                if (serverError !== null) setServerError(null);
              }}
            />
            {notesError !== null ? (
              <p role="alert" className="text-destructive text-xs">
                {notesError}
              </p>
            ) : null}
          </div>

          <fieldset className="flex flex-col gap-2.5 border-t pt-4">
            <div className="flex flex-col gap-0.5">
              <legend className="font-medium text-sm">
                <T>Projects</T>
              </legend>
              <p className="text-muted-foreground text-xs">
                <T>
                  Agents in selected projects can use this secret without asking. Other projects
                  always require approval.
                </T>
              </p>
            </div>
            {projects.length === 0 && unknownProjectIds.length === 0 ? (
              <p className="text-muted-foreground text-xs">
                <T>No projects on this environment yet.</T>
              </p>
            ) : (
              <div className="flex flex-col gap-2">
                {projects.map((project) => {
                  const checked = projectIds.includes(project.id);
                  return (
                    <label
                      key={project.id}
                      className="flex cursor-pointer items-center gap-2 text-sm text-foreground"
                    >
                      <Checkbox
                        checked={checked}
                        disabled={saving || deleting}
                        onCheckedChange={(next) => toggleProject(project.id, next === true)}
                      />
                      <span dir="auto" className="truncate">
                        {project.title}
                      </span>
                    </label>
                  );
                })}
                {unknownProjectIds.map((projectId) => (
                  <label
                    key={projectId}
                    className="flex cursor-pointer items-center gap-2 text-sm text-muted-foreground"
                  >
                    <Checkbox
                      checked={projectIds.includes(projectId)}
                      disabled={saving || deleting}
                      onCheckedChange={(next) => toggleProject(projectId, next === true)}
                    />
                    <span dir="ltr" className="truncate font-mono text-xs">
                      <T>
                        Removed project (<Var>{projectId}</Var>)
                      </T>
                    </span>
                  </label>
                ))}
              </div>
            )}
          </fieldset>

          {serverError !== null ? (
            <p role="alert" className="text-destructive text-sm">
              {serverError}
            </p>
          ) : null}
        </div>
      </div>

      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t px-4 py-3 sm:px-6">
        <div className="flex items-center gap-2">
          {mode === "edit" && initialEntry !== null ? (
            <Button
              type="button"
              variant="ghost-destructive"
              size="sm"
              disabled={saving || deleting}
              onClick={() => {
                setDeleteError(null);
                setDeleteDialogOpen(true);
              }}
            >
              <Trash2Icon aria-hidden />
              <T>Delete</T>
            </Button>
          ) : null}
        </div>

        <div className="flex items-center gap-2">
          {mode === "create" || dirty ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={saving || deleting}
              onClick={onCancel}
            >
              {mode === "create" ? <T>Cancel</T> : <T>Discard</T>}
            </Button>
          ) : null}
          <Button
            type="submit"
            size="sm"
            disabled={saving || deleting || (mode === "edit" && !dirty)}
          >
            {saving ? <T>Saving…</T> : <T>Save</T>}
          </Button>
        </div>
      </div>

      <AlertDialog open={deleteDialogOpen} onOpenChange={setDeleteDialogOpen}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <T>Delete secret?</T>
            </AlertDialogTitle>
            <AlertDialogDescription>
              <T>
                This permanently removes{" "}
                <bdi dir="auto" className="font-medium text-foreground">
                  <Var>{initialEntry?.name ?? ""}</Var>
                </bdi>{" "}
                from the vault. There is no recycle bin.
              </T>
            </AlertDialogDescription>
            {deleteError !== null ? (
              <p role="alert" className="text-destructive text-sm">
                {deleteError}
              </p>
            ) : null}
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose
              render={<Button type="button" variant="outline" disabled={deleting} />}
            >
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              type="button"
              variant="destructive"
              disabled={deleting}
              onClick={() => void handleConfirmDelete()}
            >
              {deleting ? <T>Deleting…</T> : <T>Delete</T>}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </form>
  );
}
