import { useAtomValue } from "@effect/atom-react";
import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import { buildBotRosterView } from "@t3tools/client-runtime/state/bot-platform";
import type { BotProfile, BotTicket, EnvironmentId, ThreadId } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { useMemo, useState } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { Notice } from "../../components/ui/Notice";
import { cn } from "../../lib/cn";
import { botPlatformEnvironment } from "../../state/botPlatform";
import { useEnvironments } from "../../state/environments";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { BotPinnedRow, BotRow } from "./BotRosterItems";
import { countBotTickets, EMPTY_BOT_TICKET_COUNTS, type BotTicketCounts } from "./bot-crew.logic";
import { CreateBotSheet } from "./CreateBotSheet";
import {
  useBotPendingDecisionCounts,
  useBotRoster,
  useBotThread,
  useBotTickets,
  useBotTrackedWorkers,
  useOpenBotConversation,
} from "./use-bot-platform";

function matchesQuery(bot: BotProfile, query: string) {
  const needle = query.trim().toLowerCase();
  return (
    needle.length === 0 ||
    bot.name.toLowerCase().includes(needle) ||
    bot.description.toLowerCase().includes(needle)
  );
}

function paneTones(pane: "screen" | "sidebar") {
  return pane === "sidebar"
    ? {
        text: "text-drawer-foreground-muted",
        tint: "accent-drawer-foreground-muted",
        gutter: "pl-3 pr-1",
      }
    : {
        text: "text-foreground-muted",
        tint: "accent-foreground-muted",
        gutter: "pl-5 pr-3",
      };
}

/** One environment's bots, pinned first, as rows of the unified Chats list. */
function EnvironmentBots(props: {
  readonly environmentId: EnvironmentId;
  readonly label: string | null;
  readonly query: string;
  readonly selectedBotId: string | null;
  readonly busyBotId: string | null;
  readonly pane: "screen" | "sidebar";
  readonly onOpen: (environmentId: EnvironmentId, bot: BotProfile) => void;
}) {
  const roster = useBotRoster(props.environmentId);
  const pendingCounts = useBotPendingDecisionCounts(props.environmentId);
  const workers = useBotTrackedWorkers(props.environmentId);
  const tickets = useBotTickets(props.environmentId, null, false);
  const activeWorkerCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const worker of workers.data?.workers ?? []) {
      if (worker.state !== "running" && worker.state !== "waiting_approval") continue;
      counts.set(worker.botId, (counts.get(worker.botId) ?? 0) + 1);
    }
    return counts;
  }, [workers.data]);
  // One clean row per bot: the list says how many tickets need a person, Crew shows them.
  const ticketCounts = useMemo(() => {
    const grouped = new Map<string, BotTicket[]>();
    for (const ticket of tickets.tickets) {
      const group = grouped.get(ticket.botId);
      if (group === undefined) grouped.set(ticket.botId, [ticket]);
      else group.push(ticket);
    }
    const counts = new Map<string, BotTicketCounts>();
    for (const [botId, group] of grouped) counts.set(botId, countBotTickets(group));
    return counts;
  }, [tickets.tickets]);
  const visible = roster.bots.filter((bot) => !bot.hidden && matchesQuery(bot, props.query));
  const view = buildBotRosterView({ bots: visible, sections: roster.sections });
  if (roster.unavailable || roster.loading || visible.length === 0) return null;
  const open = (bot: BotProfile) => props.onOpen(props.environmentId, bot);
  const tones = paneTones(props.pane);
  const groups = [
    ...view.groupedSections
      .filter((group) => group.bots.length > 0)
      .map((group) => ({
        key: group.section.id as string,
        title: group.section.name as string | undefined,
        bots: group.bots,
      })),
    ...(view.ungroupedBots.length > 0
      ? [
          {
            key: "ungrouped",
            title: view.groupedSections.length > 0 ? "Other bots" : undefined,
            bots: view.ungroupedBots,
          },
        ]
      : []),
  ];
  return (
    <View className="gap-1">
      {props.label === null ? null : (
        <Text className={cn("px-3 pt-1 font-t3-medium text-2xs", tones.text)}>{props.label}</Text>
      )}
      <BotPinnedRow
        bots={view.pinnedBots}
        busyBotId={props.busyBotId}
        selectedBotId={props.selectedBotId}
        pane={props.pane}
        pendingCounts={pendingCounts}
        activeWorkerCounts={activeWorkerCounts}
        ticketCounts={ticketCounts}
        onOpen={open}
      />
      {groups.map((group) => (
        <View key={group.key}>
          {group.title === undefined ? null : (
            <Text className={cn("px-3 pt-2 font-t3-medium text-2xs", tones.text)}>
              {group.title}
            </Text>
          )}
          {group.bots.map((bot, index) => (
            <BotRow
              key={bot.id}
              bot={bot}
              busy={props.busyBotId === bot.id}
              separated={index > 0}
              selected={props.selectedBotId === bot.id}
              pane={props.pane}
              pendingCount={pendingCounts.get(bot.id) ?? 0}
              activeWorkerCount={activeWorkerCounts.get(bot.id) ?? 0}
              ticketCount={ticketCounts.get(bot.id) ?? EMPTY_BOT_TICKET_COUNTS}
              onPress={() => open(bot)}
            />
          ))}
        </View>
      ))}
    </View>
  );
}

/**
 * The Bots section of the unified Chats list: every bot on the connected environments, pinned
 * ones first, filtered by the list's own search. A tap opens that bot's chat in the detail column.
 */
export function BotsListSection(props: {
  readonly searchQuery: string;
  readonly selectedThreadKey: string | null;
  readonly selectedEnvironmentId?: EnvironmentId | null;
  readonly pane?: "screen" | "sidebar";
}) {
  const { environments } = useEnvironments();
  const visibleEnvironments =
    props.selectedEnvironmentId != null
      ? environments.filter(
          (environment) => environment.environmentId === props.selectedEnvironmentId,
        )
      : environments;
  const [collapsed, setCollapsed] = useState(false);
  const [creating, setCreating] = useState(false);
  const [busyBotId, setBusyBotId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const selectDetail = useSelectWorkspaceDetail();
  const conversation = useOpenBotConversation(
    (environmentId: EnvironmentId, threadId: ThreadId) => {
      selectDetail({ name: "Thread", params: { environmentId, threadId } });
    },
  );
  const selectedRef = parseScopedThreadKey(props.selectedThreadKey ?? "");
  const openBotThread = useBotThread(
    selectedRef?.environmentId ?? null,
    selectedRef?.threadId ?? null,
  );
  const selectedBotId = openBotThread?.bot.id ?? null;
  const environmentIdsKey = JSON.stringify(
    environments.map((environment) => environment.environmentId),
  );
  const creatableAtom = useMemo(() => {
    const ids: readonly EnvironmentId[] = JSON.parse(environmentIdsKey);
    return Atom.make((get) =>
      ids.filter((id) => get(botPlatformEnvironment.botsCreate.permissionAtom(id))),
    );
  }, [environmentIdsKey]);
  const creatable = useAtomValue(creatableAtom);
  const targets = environments.filter((environment) =>
    creatable.includes(environment.environmentId),
  );
  const openBot = async (environmentId: EnvironmentId, bot: BotProfile) => {
    setBusyBotId(bot.id);
    setError(null);
    const failure = await conversation.open(environmentId, bot);
    setBusyBotId(null);
    setError(failure);
  };
  if (visibleEnvironments.length === 0) return null;
  const pane = props.pane ?? "screen";
  const tones = paneTones(pane);
  const canCreate = targets.length > 0;
  return (
    <View className="pb-1">
      <View className={cn("min-h-8 flex-row items-center gap-1", tones.gutter)}>
        <Pressable
          accessibilityLabel="Bots"
          accessibilityRole="button"
          accessibilityState={{ expanded: !collapsed }}
          className="min-h-8 flex-1 flex-row items-center gap-2"
          onPress={() => setCollapsed((value) => !value)}
          style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
        >
          <Text className={cn("text-xs font-t3-medium", tones.text)}>Bots</Text>
          <SymbolView
            name="chevron.down"
            size={12}
            tintColorClassName={tones.tint}
            type="monochrome"
            style={{ transform: [{ rotate: collapsed ? "-90deg" : "0deg" }] }}
          />
        </Pressable>
        <Pressable
          accessibilityLabel="New bot"
          accessibilityRole="button"
          accessibilityState={{ disabled: !canCreate }}
          className="h-8 w-8 items-center justify-center"
          disabled={!canCreate}
          onPress={() => setCreating(true)}
          style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
        >
          <SymbolView
            name="plus"
            size={14}
            tintColorClassName={canCreate ? tones.tint : "accent-icon-subtle"}
            type="monochrome"
          />
        </Pressable>
      </View>
      {collapsed ? null : (
        <View className="gap-1">
          {error === null ? null : (
            <View className="px-3 pb-1">
              <Notice
                tone="danger"
                message={error}
                onDismiss={() => setError(null)}
                dismissLabel="Dismiss"
              />
            </View>
          )}
          {visibleEnvironments.map((environment) => (
            <EnvironmentBots
              key={environment.environmentId}
              environmentId={environment.environmentId}
              label={visibleEnvironments.length > 1 ? environment.label : null}
              query={props.searchQuery}
              selectedBotId={selectedBotId}
              busyBotId={busyBotId}
              pane={pane}
              onOpen={(environmentId, bot) => void openBot(environmentId, bot)}
            />
          ))}
        </View>
      )}
      {creating ? (
        <CreateBotSheet
          targets={targets.map((environment) => ({
            environmentId: environment.environmentId,
            label: environment.label,
          }))}
          onClose={() => setCreating(false)}
          onCreated={(environmentId, bot) => {
            setCreating(false);
            void openBot(environmentId, bot);
          }}
        />
      ) : null}
    </View>
  );
}
