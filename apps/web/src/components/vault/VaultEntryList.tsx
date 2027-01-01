import { extractVaultUrlHost, filterAndSortVaultEntries } from "@t3tools/client-runtime/vault";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { VaultEntryId, VaultEntrySummary } from "@t3tools/contracts/vault";
import { T, Var, useGT } from "gt-react";
import { KeyRoundIcon, PlusIcon, SearchIcon } from "lucide-react";

import { cn } from "../../lib/utils";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../ui/empty";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { Spinner } from "../ui/spinner";

const MAX_VISIBLE_PROJECT_CHIPS = 2;

export function VaultEntryList({
  entries,
  loading,
  error,
  search,
  selectedId,
  projectNames,
  onSearchChange,
  onSelect,
  onAdd,
  onRetry,
}: {
  readonly entries: ReadonlyArray<VaultEntrySummary>;
  readonly loading: boolean;
  readonly error: string | null;
  readonly search: string;
  readonly selectedId: VaultEntryId | null;
  readonly projectNames: ReadonlyMap<ProjectId, string>;
  readonly onSearchChange: (value: string) => void;
  readonly onSelect: (id: VaultEntryId) => void;
  readonly onAdd: () => void;
  readonly onRetry: () => void;
}) {
  const gt = useGT();
  const visibleEntries = filterAndSortVaultEntries(entries, search);
  const hasSearch = search.trim().length > 0;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b px-3 py-2.5">
        <InputGroup className="min-w-0 flex-1">
          <InputGroupAddon align="inline-start">
            <SearchIcon aria-hidden />
          </InputGroupAddon>
          <InputGroupInput
            type="search"
            autoComplete="off"
            aria-label={gt`Search secrets`}
            placeholder={gt`Search secrets`}
            value={search}
            onChange={(event) => onSearchChange(event.target.value)}
          />
        </InputGroup>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={onAdd}
          aria-label={gt`Add secret`}
        >
          <PlusIcon aria-hidden />
          <T>Add</T>
        </Button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {loading ? (
          <div
            role="status"
            className="flex items-center justify-center gap-2 px-4 py-10 text-muted-foreground text-sm"
          >
            <Spinner />
            <T>Loading secrets…</T>
          </div>
        ) : error !== null ? (
          <div className="flex flex-col items-center gap-3 px-4 py-10 text-center">
            <p role="alert" className="text-destructive text-sm">
              {error}
            </p>
            <Button type="button" variant="outline" size="sm" onClick={onRetry}>
              <T>Try again</T>
            </Button>
          </div>
        ) : entries.length === 0 ? (
          <Empty size="compact">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <KeyRoundIcon aria-hidden />
              </EmptyMedia>
              <EmptyTitle>
                <T>No secrets yet</T>
              </EmptyTitle>
              <EmptyDescription>
                <T>Store API keys, passwords, and private keys for agents in your projects.</T>
              </EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <Button type="button" size="sm" onClick={onAdd}>
                <PlusIcon aria-hidden />
                <T>Add secret</T>
              </Button>
            </EmptyContent>
          </Empty>
        ) : visibleEntries.length === 0 && hasSearch ? (
          <div className="flex flex-col items-center gap-3 px-4 py-10 text-center">
            <p className="text-muted-foreground text-sm">
              <T>No secrets match your search.</T>
            </p>
            <Button type="button" variant="outline" size="sm" onClick={() => onSearchChange("")}>
              <T>Clear search</T>
            </Button>
          </div>
        ) : (
          <ul aria-label={gt`Secrets`} className="flex flex-col divide-y divide-border/60">
            {visibleEntries.map((entry) => {
              const host = extractVaultUrlHost(entry.url);
              const isSelected = entry.id === selectedId;
              const visibleProjectIds = entry.projectIds.slice(0, MAX_VISIBLE_PROJECT_CHIPS);
              const extraProjects = entry.projectIds.length - visibleProjectIds.length;
              const secondaryParts = [entry.username.trim(), host].filter(
                (value) => value.length > 0,
              );

              return (
                <li key={entry.id}>
                  <button
                    type="button"
                    aria-current={isSelected ? "true" : undefined}
                    onClick={() => onSelect(entry.id)}
                    className={cn(
                      "flex w-full cursor-pointer flex-col gap-1 px-3.5 py-2.5 text-left outline-none transition-colors focus-visible:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                      isSelected ? "bg-accent text-accent-foreground" : "hover:bg-muted/50",
                    )}
                  >
                    <span dir="auto" className="truncate font-medium text-sm">
                      {entry.name}
                    </span>
                    {secondaryParts.length > 0 ? (
                      <span className="flex min-w-0 items-center gap-1.5 text-muted-foreground text-xs">
                        {entry.username.trim().length > 0 ? (
                          <span dir="auto" className="truncate">
                            {entry.username}
                          </span>
                        ) : null}
                        {entry.username.trim().length > 0 && host.length > 0 ? (
                          <span aria-hidden className="shrink-0 opacity-60">
                            ·
                          </span>
                        ) : null}
                        {host.length > 0 ? (
                          <span dir="ltr" className="truncate font-mono">
                            {host}
                          </span>
                        ) : null}
                      </span>
                    ) : null}
                    {entry.projectIds.length > 0 ? (
                      <span className="flex flex-wrap items-center gap-1 pt-0.5">
                        {visibleProjectIds.map((projectId) => (
                          <Badge key={projectId} variant="secondary">
                            <span dir="auto" className="max-w-36 truncate leading-normal">
                              {projectNames.get(projectId) ?? projectId}
                            </span>
                          </Badge>
                        ))}
                        {extraProjects > 0 ? (
                          <Badge variant="outline">
                            <T>
                              +<Var>{extraProjects}</Var>
                            </T>
                          </Badge>
                        ) : null}
                      </span>
                    ) : null}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
