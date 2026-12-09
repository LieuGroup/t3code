import { useAtomValue } from "@effect/atom-react";
import {
  buildBotConnectionRows,
  selectLiveBotSignInCards,
} from "@t3tools/client-runtime/state/bot-platform";
import { selectPendingBotDecisions } from "@t3tools/client-runtime/state/bot-platform-cockpit";
import { StackActions, useNavigation } from "@react-navigation/native";
import { ThreadId, type EnvironmentId } from "@t3tools/contracts";
import { useState } from "react";
import { Platform, Pressable, ScrollView, StyleSheet, View } from "react-native";
import Animated, { useAnimatedStyle, type DerivedValue } from "react-native-reanimated";
import { useResolveClassNames } from "uniwind";

import { AppText as Text } from "../../components/ui/AppText";
import { useNowMinuteMs } from "../../lib/clock";
import { botPlatformEnvironment } from "../../state/botPlatform";
import { useEnvironmentQuery } from "../../state/query";
import { ThreadContextDivider } from "../threads/thread-context-divider";
import { BotDecisionCard } from "./BotDecisionCard";
import { BotSignInCard } from "./BotSignInCard";
import { useBotDecisionQueue, useBotThread } from "./use-bot-platform";

/** Opens a bot session's feed: a "New session" divider that links to the one before it. */
export function BotSessionBanner(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: string;
}) {
  const navigation = useNavigation();
  const iconColor = useResolveClassNames("text-icon-subtle").color ?? "gray";
  const context = useBotThread(props.environmentId, props.threadId);
  if (context === null || context.session.kind !== "main") return null;
  const index = context.mainSessions.findIndex((session) => session.id === context.session.id);
  const previous = index > 0 ? context.mainSessions[index - 1] : undefined;
  if (previous === undefined || previous.threadId === context.session.threadId) return null;
  return (
    <ThreadContextDivider label={"New session"} icon="plus.bubble" iconColor={iconColor}>
      <Text className="text-xs text-foreground-muted">·</Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={"Open previous session"}
        onPress={() =>
          navigation.dispatch(
            StackActions.push("Thread", {
              environmentId: props.environmentId,
              threadId: previous.threadId,
            }),
          )
        }
        className="justify-center px-3 active:opacity-70"
        style={{ minHeight: 44 }}
      >
        <Text className="font-t3-medium text-xs text-foreground">{"Previous session"}</Text>
      </Pressable>
    </ThreadContextDivider>
  );
}

/**
 * The decisions a bot waits on, stacked inside the composer overlay above the composer and any
 * model notices so cards never collide with them and the feed lifts cleanly above the whole panel.
 */
export function BotThreadDecisionCards(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: string;
  readonly maxHeight: DerivedValue<number>;
}) {
  const context = useBotThread(props.environmentId, props.threadId);
  const nowMs = useNowMinuteMs();
  const queue = useBotDecisionQueue(props.environmentId, context?.bot.id ?? null);
  const { maxHeight } = props;
  const heightStyle = useAnimatedStyle(() => ({
    maxHeight: Math.min(360, Math.max(0, maxHeight.value * 0.65)),
  }));
  if (context === null) return null;
  const pending = selectPendingBotDecisions(queue.decisions, nowMs);
  if (pending.length === 0 && queue.error === null) return null;
  return (
    <Animated.View style={heightStyle} className="shrink-0 overflow-hidden">
      <View
        pointerEvents="none"
        className={
          Platform.OS === "android"
            ? "absolute inset-0 bg-screen"
            : "absolute inset-0 bg-linear-to-b from-screen/0 via-screen/85 to-screen/95"
        }
      />
      <ScrollView
        keyboardShouldPersistTaps="handled"
        nestedScrollEnabled
        style={{ flexShrink: 1 }}
        contentContainerClassName="gap-3 px-4 pt-2 pb-3"
      >
        {pending.length === 0 ? null : (
          <View className="flex-row items-center justify-between px-1">
            <Text className="font-t3-bold text-sm text-foreground">{"Waiting on you"}</Text>
            <Text className="text-xs text-foreground-muted">{pending.length}</Text>
          </View>
        )}
        {pending.map((decision) => (
          <BotDecisionCard
            key={decision.id}
            decision={decision}
            botName={context.bot.name}
            protectedDomains={queue.protectedDomains}
            busy={queue.busyDecisionId === decision.id}
            onResolve={(resolution, note) => queue.resolveDecision(decision, resolution, note)}
          />
        ))}
        {queue.error === null ? null : (
          <Text accessibilityRole="alert" className="px-1 text-sm text-danger-foreground">
            {queue.error}
          </Text>
        )}
      </ScrollView>
    </Animated.View>
  );
}

/**
 * An empty bot session: the "New session" divider and a calm invitation to chat, in place of the
 * coding thread's placeholder. Only the centered block takes touches, so sign-in cards below work.
 */
export function BotFeedPlaceholder(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: string;
  readonly insets: {
    readonly top: number;
    readonly bottom: number;
    readonly left: number;
    readonly right: number;
    readonly horizontal: number;
  };
}) {
  const context = useBotThread(props.environmentId, props.threadId);
  const nowMs = useNowMinuteMs();
  const queue = useBotDecisionQueue(props.environmentId, context?.bot.id ?? null);
  if (context === null) return null;
  // The decision cards own the empty feed's bottom edge, so the invitation would only collide.
  if (selectPendingBotDecisions(queue.decisions, nowMs).length > 0) return null;
  const { insets } = props;
  const sessionIndex = context.mainSessions.findIndex(
    (session) => session.id === context.session.id,
  );
  const hasPreviousSession = context.session.kind === "main" && sessionIndex > 0;
  return (
    <View
      pointerEvents="box-none"
      style={[
        StyleSheet.absoluteFill,
        {
          left: insets.left,
          right: insets.right,
          alignItems: "center",
          justifyContent: "center",
          paddingTop: insets.top,
          paddingBottom: insets.bottom,
          paddingHorizontal: insets.horizontal + 24,
        },
      ]}
    >
      <View className="w-full max-w-[320px] items-center gap-2">
        <View className="w-full">
          <BotSessionBanner environmentId={props.environmentId} threadId={props.threadId} />
        </View>
        {hasPreviousSession ? (
          <Text className="text-center text-xs leading-normal text-foreground-muted">
            {`${context.bot.name} starts fresh from here. Memory and searchable history from earlier sessions stay available.`}
          </Text>
        ) : (
          <>
            <Text className="text-center font-t3-bold text-lg text-foreground">
              {`Chat with ${context.bot.name}`}
            </Text>
            <Text className="text-center text-sm leading-normal text-foreground-secondary">
              {context.bot.description.trim() || "Send a message to get started."}
            </Text>
          </>
        )}
      </View>
    </View>
  );
}

/**
 * Closes a bot's feed with a sign-in card for each of its services that needs one, opened on the
 * waiting card when the bot already asked for that sign-in.
 */
export function BotThreadSignInCards(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: string;
}) {
  const iconColor = useResolveClassNames("text-icon-subtle").color ?? "gray";
  const context = useBotThread(props.environmentId, props.threadId);
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(() => new Set());
  const list = useEnvironmentQuery(
    context === null
      ? null
      : botPlatformEnvironment.connectionsList({
          environmentId: props.environmentId,
          input: { botId: context.bot.id },
        }),
  );
  const canSignIn = useAtomValue(
    botPlatformEnvironment.signInOpen.permissionAtom(props.environmentId),
  );
  const cardList = useEnvironmentQuery(
    context === null || !canSignIn
      ? null
      : botPlatformEnvironment.signInList({
          environmentId: props.environmentId,
          input: { botId: context.bot.id },
        }),
  );
  if (context === null) return null;
  const showPendingFreshDivider =
    context.session.kind === "main" &&
    context.session.endedAt === null &&
    context.session.pendingFreshContext === true;
  const liveCards = selectLiveBotSignInCards(
    cardList.data?.cards ?? [],
    ThreadId.make(props.threadId),
  );
  const liveCardFor = (connectionId: string) =>
    liveCards.find((card) => card.connectionId === connectionId) ?? null;
  const pending =
    list.data === null
      ? []
      : buildBotConnectionRows({
          connections: list.data.connections,
          switches: list.data.switches,
          botId: context.bot.id,
        }).filter(
          (row) =>
            (liveCardFor(row.connection.id) !== null ||
              (row.enabled && (row.needsSignIn || row.expired))) &&
            !dismissed.has(row.connection.id),
        );
  if (pending.length === 0 && !showPendingFreshDivider) return null;
  return (
    <View className="mb-3 gap-3">
      {showPendingFreshDivider ? (
        <View className="items-center gap-1.5 py-1">
          <View className="w-full">
            <ThreadContextDivider label={"New session"} icon="plus.bubble" iconColor={iconColor} />
          </View>
          <Text className="px-4 text-center text-xs leading-normal text-foreground-muted">
            {`${context.bot.name} starts fresh from here. Memory and searchable history from earlier sessions stay available.`}
          </Text>
        </View>
      ) : null}
      {pending.map((row) => (
        <View key={row.connection.id} className="gap-1.5">
          <BotSignInCard
            environmentId={props.environmentId}
            connection={row.connection}
            botId={context.bot.id}
            threadId={ThreadId.make(props.threadId)}
            liveCard={liveCardFor(row.connection.id)}
          />
          <Pressable
            accessibilityRole="button"
            hitSlop={8}
            onPress={() => setDismissed(new Set([...dismissed, row.connection.id]))}
            className="self-end px-1 active:opacity-70"
          >
            <Text className="text-xs text-foreground-muted">{"Not now"}</Text>
          </Pressable>
        </View>
      ))}
    </View>
  );
}
