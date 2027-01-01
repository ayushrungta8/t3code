import { extractVaultUrlHost, filterAndSortVaultEntries } from "@t3tools/client-runtime/vault";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { VaultEntryId, VaultEntrySummary } from "@t3tools/contracts/vault";
import { T, useGT } from "gt-react-native";
import { useRef } from "react";
import { Pressable, View, type TextInputInstance } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { Notice } from "../../components/ui/Notice";
import { SearchField } from "../../components/ui/SearchField";
import { cn } from "../../lib/cn";

export function VaultEntryList(props: {
  readonly entries: ReadonlyArray<VaultEntrySummary>;
  readonly loading: boolean;
  readonly error: string | null;
  readonly search: string;
  readonly projectNames: ReadonlyMap<ProjectId, string>;
  readonly onSearchChange: (value: string) => void;
  readonly onSelect: (id: VaultEntryId) => void;
  readonly onAdd: () => void;
  readonly onRetry: () => void;
}) {
  const gt = useGT();
  const searchRef = useRef<TextInputInstance | null>(null);
  const visible = filterAndSortVaultEntries(props.entries, props.search);
  const hasSearch = props.search.trim().length > 0;

  return (
    <View className="gap-4">
      <View className="flex-row items-center gap-2">
        <SearchField
          inputRef={searchRef}
          autoFocus={false}
          accessibilityLabel={gt`Search secrets`}
          clearAccessibilityLabel={gt`Clear search`}
          placeholder={gt`Search secrets`}
          value={props.search}
          onChangeText={props.onSearchChange}
          onClear={() => props.onSearchChange("")}
        />
        <Button
          label={gt`Add`}
          icon="plus"
          tone="secondary"
          size="compact"
          accessibilityLabel={gt`Add secret`}
          onPress={props.onAdd}
        />
      </View>

      {props.loading ? (
        <View className="flex-row items-center justify-center gap-2 py-10">
          <AppActivityIndicator />
          <Text textRole="footnote" className="text-foreground-muted">
            <T>Loading secrets…</T>
          </Text>
        </View>
      ) : props.error !== null ? (
        <View className="gap-3">
          <Notice tone="danger" message={props.error} />
          <View className="self-start">
            <Button label={gt`Try again`} tone="secondary" size="compact" onPress={props.onRetry} />
          </View>
        </View>
      ) : props.entries.length === 0 ? (
        <EmptyState
          variant="plain"
          title={gt`No secrets yet`}
          detail={gt`Store API keys, passwords, and private keys for agents in your projects.`}
          actionLabel={gt`Add secret`}
          onAction={props.onAdd}
        />
      ) : visible.length === 0 && hasSearch ? (
        <View className="items-center gap-3 py-8">
          <Text textRole="body" className="text-center text-foreground-muted">
            <T>No secrets match your search.</T>
          </Text>
          <Button
            label={gt`Clear search`}
            tone="secondary"
            size="compact"
            onPress={() => props.onSearchChange("")}
          />
        </View>
      ) : (
        <View className="overflow-hidden rounded-[22px] border border-border bg-grouped-card">
          {visible.map((entry, index) => {
            const host = extractVaultUrlHost(entry.url);
            const secondary = [entry.username.trim(), host].filter((part) => part.length > 0);
            const projects = entry.projectIds
              .map((id) => props.projectNames.get(id) ?? id)
              .join(" · ");
            return (
              <Pressable
                key={entry.id}
                accessibilityRole="button"
                accessibilityLabel={[entry.name, ...secondary].filter(Boolean).join(", ")}
                onPress={() => props.onSelect(entry.id)}
                className={cn(
                  "min-h-14 gap-1 px-4 py-3 active:bg-subtle",
                  index > 0 && "border-t border-border-subtle",
                )}
              >
                <Text textRole="body" className="font-t3-medium text-foreground" numberOfLines={1}>
                  {entry.name}
                </Text>
                {secondary.length > 0 ? (
                  <Text textRole="footnote" className="text-foreground-muted" numberOfLines={1}>
                    {secondary.join(" · ")}
                  </Text>
                ) : null}
                {entry.projectIds.length > 0 ? (
                  <Text textRole="footnote" className="text-foreground-muted" numberOfLines={1}>
                    {projects}
                  </Text>
                ) : null}
              </Pressable>
            );
          })}
        </View>
      )}
    </View>
  );
}
