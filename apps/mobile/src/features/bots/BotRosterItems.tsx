import type { BotProfile } from "@t3tools/contracts";
import { Pressable, ScrollView, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { BotAvatar } from "./BotAvatar";

function UnreadDot() {
  return <View className="size-2.5 rounded-full bg-primary" />;
}

function PendingBadge(props: { readonly count: number }) {
  return (
    <View
      accessibilityLabel={
        props.count === 1 ? "1 approval waiting" : `${props.count} approvals waiting`
      }
      className="rounded-full bg-warning px-1.5 py-0.5"
    >
      <Text className="font-t3-medium text-2xs text-warning-foreground">{props.count}</Text>
    </View>
  );
}

function workerSubtitle(activeWorkerCount: number): string | null {
  if (activeWorkerCount === 0) return null;
  return activeWorkerCount === 1 ? "1 worker running" : `${activeWorkerCount} workers running`;
}

function botAccessibilityLabel(bot: BotProfile, pendingCount: number, subtitle: string | null) {
  return [
    bot.name,
    bot.isPrimary ? "Primary bot" : null,
    pendingCount > 0
      ? pendingCount === 1
        ? "1 approval waiting"
        : `${pendingCount} approvals waiting`
      : bot.unread
        ? "Unread"
        : null,
    subtitle,
  ]
    .filter(Boolean)
    .join(", ");
}

/** A pinned bot: a rounded dark tile with its face and name. */
function BotTile(props: {
  readonly bot: BotProfile;
  readonly busy: boolean;
  readonly selected: boolean;
  readonly pane: "screen" | "sidebar";
  readonly pendingCount: number;
  readonly activeWorkerCount: number;
  readonly onPress: () => void;
}) {
  const label = botAccessibilityLabel(props.bot, props.pendingCount, null);
  const mood =
    props.pendingCount > 0 ? "waiting" : props.activeWorkerCount > 0 ? "working" : "idle";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ busy: props.busy, selected: props.selected }}
      disabled={props.busy}
      onPress={props.onPress}
      className={`w-26 items-center gap-2 rounded-2xl border-continuous px-2 pb-2.5 pt-3 active:opacity-70 ${
        props.selected ? "bg-thread-selected" : "bg-grouped-card"
      }`}
    >
      <View>
        <BotAvatar avatar={props.bot.avatar} size={48} primary={props.bot.isPrimary} mood={mood} />
        {props.pendingCount > 0 ? (
          <View className="absolute -left-1 -top-1">
            <PendingBadge count={props.pendingCount} />
          </View>
        ) : props.bot.unread ? (
          <View className="absolute -right-0.5 -top-0.5 rounded-full border-2 border-screen">
            <UnreadDot />
          </View>
        ) : null}
      </View>
      <Text
        className={`text-center font-t3-medium text-xs ${
          props.selected
            ? "text-thread-selected-foreground"
            : props.pane === "sidebar"
              ? "text-drawer-foreground"
              : "text-foreground"
        }`}
        numberOfLines={2}
      >
        {props.bot.name}
      </Text>
    </Pressable>
  );
}

export function BotPinnedRow(props: {
  readonly bots: ReadonlyArray<BotProfile>;
  readonly busyBotId: string | null;
  readonly selectedBotId?: string | null;
  readonly pane?: "screen" | "sidebar";
  readonly pendingCounts: ReadonlyMap<string, number>;
  readonly activeWorkerCounts?: ReadonlyMap<string, number>;
  readonly onOpen: (bot: BotProfile) => void;
}) {
  if (props.bots.length === 0) return null;
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerClassName={props.pane === "sidebar" ? "gap-2.5 px-2" : "gap-2.5 px-4"}
    >
      {props.bots.map((bot) => (
        <BotTile
          key={bot.id}
          bot={bot}
          busy={props.busyBotId === bot.id}
          selected={props.selectedBotId === bot.id}
          pane={props.pane ?? "screen"}
          pendingCount={props.pendingCounts.get(bot.id) ?? 0}
          activeWorkerCount={props.activeWorkerCounts?.get(bot.id) ?? 0}
          onPress={() => props.onOpen(bot)}
        />
      ))}
    </ScrollView>
  );
}

export function BotRow(props: {
  readonly bot: BotProfile;
  readonly busy: boolean;
  readonly separated: boolean;
  readonly selected?: boolean;
  readonly pane?: "screen" | "sidebar";
  readonly pendingCount: number;
  readonly activeWorkerCount: number;
  readonly onPress: () => void;
}) {
  const workerLabel = workerSubtitle(props.activeWorkerCount);
  const subtitle = workerLabel ?? props.bot.description.trim();
  const label = botAccessibilityLabel(props.bot, props.pendingCount, subtitle || null);
  const selected = props.selected === true;
  const sidebarPane = props.pane === "sidebar";
  const mood =
    props.pendingCount > 0 ? "waiting" : props.activeWorkerCount > 0 ? "working" : "idle";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ busy: props.busy, selected }}
      disabled={props.busy}
      onPress={props.onPress}
      className={`min-h-16 flex-row items-center gap-3 ${
        sidebarPane ? "mx-1 rounded-xl px-3 py-2" : "px-4 py-2.5"
      } ${selected ? "bg-thread-selected" : "active:bg-subtle"} ${
        props.separated && !sidebarPane ? "border-t border-border-subtle" : ""
      }`}
    >
      <BotAvatar avatar={props.bot.avatar} size={40} primary={props.bot.isPrimary} mood={mood} />
      <View className="min-w-0 flex-1 gap-0.5">
        <Text
          className={`font-t3-medium text-base ${
            selected
              ? "text-thread-selected-foreground"
              : sidebarPane
                ? "text-drawer-foreground"
                : "text-foreground"
          }`}
          numberOfLines={1}
        >
          {props.bot.name}
        </Text>
        {subtitle ? (
          <Text
            className={`text-sm ${
              selected
                ? "text-thread-selected-foreground-muted"
                : sidebarPane
                  ? "text-drawer-foreground-muted"
                  : "text-foreground-muted"
            }`}
            numberOfLines={1}
          >
            {subtitle}
          </Text>
        ) : null}
      </View>
      {props.pendingCount > 0 ? (
        <PendingBadge count={props.pendingCount} />
      ) : props.bot.unread ? (
        <UnreadDot />
      ) : null}
    </Pressable>
  );
}
