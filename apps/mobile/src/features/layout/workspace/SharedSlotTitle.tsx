import { msg, useGT, useMessages } from "gt-react-native";
import { useNavigation } from "@react-navigation/native";
import { Platform, Pressable } from "react-native";
import { useAtomValue } from "@effect/atom-react";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { connectedTodoEnvironments } from "@t3tools/client-runtime/todos";
import { environmentPresentations } from "../../../state/presentation";
import { mobilePreferencesAtom } from "../../../state/preferences";
import { openSettings } from "../../settings/settings-navigation";

import { SymbolView } from "../../../components/ui/AppSymbol";
import { AppText as Text } from "../../../components/ui/AppText";
import { Menu } from "../../../components/ui/Menu";
import { useAndroidControlSizing } from "../../../components/ui/useAndroidControlSizing";
import { isSharedSlotTab, type SharedSlotTab } from "./navigation-tab-order";
import { useSelectWorkspaceTab } from "./useSelectWorkspaceTab";

const TITLES = {
  pullRequests: msg("Pull requests"),
  issues: msg({ context: "screen title, list of issues" })`Issues`,
} as const;

/** The header title of the tab pull requests and issues share: names the list and switches it. */
export function SharedSlotTitle(props: { readonly tab: SharedSlotTab }) {
  const gt = useGT();
  const messages = useMessages();
  const navigation = useNavigation();
  const selectTab = useSelectWorkspaceTab();
  const { scale } = useAndroidControlSizing();
  const preferences = useAtomValue(mobilePreferencesAtom);
  const hasTodos = useAtomValue(
    environmentPresentations.presentationsAtom,
    (presentations) => connectedTodoEnvironments(presentations.values()).length > 0,
  );
  const hidden = AsyncResult.isSuccess(preferences)
    ? (preferences.value.hiddenNavigationTabs ?? [])
    : [];
  const title = (
    <Text
      allowFontScaling={Platform.OS === "ios"}
      maxFontSizeMultiplier={1.4}
      numberOfLines={1}
      className="font-t3-bold text-foreground"
      style={{ fontSize: 20 * scale, letterSpacing: -0.4 * scale }}
    >
      {messages(TITLES[props.tab])}
    </Text>
  );
  if (hidden.includes(props.tab === "issues" ? "pullRequests" : "issues")) return title;
  return (
    <Menu
      actions={[
        ...Object.entries(TITLES)
          .filter(([id]) => !hidden.includes(id))
          .map(([id, title]) => ({
            id,
            title: messages(title),
            state: id === props.tab ? ("on" as const) : ("off" as const),
          })),
        ...(hasTodos
          ? [{ id: "todos", title: messages(msg("To-do")), state: "off" as const }]
          : []),
      ]}
      onPressAction={({ nativeEvent }) => {
        const id = nativeEvent.event;
        if (id === "todos") openSettings(navigation, "SettingsTodo");
        else if (isSharedSlotTab(id) && id !== props.tab) selectTab(id);
      }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt`${{ list: messages(TITLES[props.tab]) }}, switch list`}
        hitSlop={8}
        className="flex-row items-center gap-1.5"
      >
        {title}
        <SymbolView
          name="chevron.down"
          size={Math.round(12 * scale)}
          tintColorClassName="accent-icon-muted"
          type="monochrome"
          weight="semibold"
        />
      </Pressable>
    </Menu>
  );
}
