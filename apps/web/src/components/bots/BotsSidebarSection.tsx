import { useAtomValue } from "@effect/atom-react";
import { buildBotRosterView } from "@t3tools/client-runtime/state/bot-platform";
import { selectPendingBotDecisions } from "@t3tools/client-runtime/state/bot-platform-cockpit";
import type { BotId, BotProfile, EnvironmentId } from "@t3tools/contracts";
import { useParams } from "@tanstack/react-router";
import { PlusIcon } from "lucide-react";
import { useState } from "react";

import { useNowMinute } from "~/hooks/useNowMinute";
import { cn } from "~/lib/utils";
import { botPlatformEnvironment } from "~/state/botPlatform";
import { useEnvironmentQuery } from "~/state/query";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";
import { SidebarGroup, SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "../ui/sidebar";
import { BotAvatar } from "./BotAvatar";
import { countActiveTickets, countNeedsInputTickets } from "./botCrewLogic";
import { CreateBotDialog } from "./CreateBotDialog";
import {
  useBotList,
  useBotPendingDecisions,
  useBotSessions,
  useBotTickets,
  useBotTrackedWorkers,
  useOpenBotConversation,
} from "./useBotPlatform";

function UnreadDot({ className }: { readonly className?: string }) {
  return (
    <span
      role="status"
      aria-label={"Unread"}
      className={cn("size-1.5 shrink-0 rounded-full bg-primary", className)}
    />
  );
}

function PinnedBotTile({
  bot,
  active,
  pendingCount,
  needsInputCount,
  activeTicketCount,
  activeWorkerCount,
  onOpen,
}: {
  readonly bot: BotProfile;
  readonly active: boolean;
  readonly pendingCount: number;
  readonly needsInputCount: number;
  readonly activeTicketCount: number;
  readonly activeWorkerCount: number;
  readonly onOpen: () => void;
}) {
  const attentionCount = pendingCount + needsInputCount;
  const mood =
    attentionCount > 0 ? "waiting" : activeTicketCount + activeWorkerCount > 0 ? "working" : "idle";
  return (
    <button
      type="button"
      data-active={active}
      onClick={onOpen}
      className="relative flex min-w-0 cursor-pointer flex-col items-center gap-1 rounded-lg border border-sidebar-border/60 bg-sidebar-control-surface px-1 pt-2 pb-1.5 outline-none transition-colors hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-[active=true]:bg-sidebar-row-selected"
    >
      <BotAvatar avatar={bot.avatar} size="lg" primary={bot.isPrimary} mood={mood} />
      <span className="w-full truncate text-center text-2xs font-medium text-sidebar-foreground">
        {bot.name}
      </span>
      {attentionCount > 0 ? (
        <span className="absolute top-1 left-1">
          <Badge
            variant="warning"
            size="sm"
            aria-label={
              attentionCount === 1
                ? "1 item needs attention"
                : `${attentionCount} items need attention`
            }
          >
            {attentionCount}
          </Badge>
        </span>
      ) : bot.unread ? (
        <UnreadDot className="absolute top-1.5 left-1.5" />
      ) : null}
    </button>
  );
}

function BotRow({
  bot,
  active,
  pendingCount,
  needsInputCount,
  activeTicketCount,
  activeWorkerCount,
  onOpen,
}: {
  readonly bot: BotProfile;
  readonly active: boolean;
  readonly pendingCount: number;
  readonly needsInputCount: number;
  readonly activeTicketCount: number;
  readonly activeWorkerCount: number;
  readonly onOpen: () => void;
}) {
  const attentionCount = pendingCount + needsInputCount;
  const subtitle =
    needsInputCount > 0
      ? needsInputCount === 1
        ? "1 ticket needs input"
        : `${needsInputCount} tickets need input`
      : activeTicketCount > 0
        ? activeTicketCount === 1
          ? "1 ticket running"
          : `${activeTicketCount} tickets running`
        : activeWorkerCount > 0
          ? activeWorkerCount === 1
            ? "1 worker running"
            : `${activeWorkerCount} workers running`
          : bot.description;
  const mood =
    attentionCount > 0 ? "waiting" : activeTicketCount + activeWorkerCount > 0 ? "working" : "idle";
  return (
    <SidebarMenuItem>
      <SidebarMenuButton size="lg" isActive={active} onClick={onOpen}>
        <BotAvatar avatar={bot.avatar} size="md" primary={bot.isPrimary} mood={mood} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-sidebar-foreground">{bot.name}</span>
          {subtitle.length > 0 ? (
            <span className="truncate text-xs font-normal text-sidebar-muted-foreground">
              {subtitle}
            </span>
          ) : null}
        </span>
        {attentionCount > 0 ? (
          <Badge
            variant="warning"
            size="sm"
            aria-label={
              attentionCount === 1
                ? "1 item needs attention"
                : `${attentionCount} items need attention`
            }
          >
            {attentionCount}
          </Badge>
        ) : bot.unread ? (
          <UnreadDot />
        ) : null}
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}

export function BotsSidebarSection({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const nowMs = Date.parse(`${useNowMinute()}:00.000Z`);
  const [expanded, setExpanded] = useState(true);
  const [creating, setCreating] = useState(false);
  const bots = useBotList(environmentId);
  const sections = useEnvironmentQuery(
    bots.supported ? botPlatformEnvironment.sectionsList({ environmentId, input: {} }) : null,
  );
  const sessions = useBotSessions(environmentId);
  const workers = useBotTrackedWorkers(environmentId);
  const pendingDecisions = useBotPendingDecisions(environmentId);
  const tickets = useBotTickets(environmentId);
  const canCreate = useAtomValue(botPlatformEnvironment.botsCreate.permissionAtom(environmentId));
  const routeThreadId = useParams({ strict: false, select: (params) => params.threadId });
  const { openConversation } = useOpenBotConversation();

  // Servers without the bot platform skip or fail these queries; the sidebar then shows no Bots section.
  if (bots.data === null) return null;
  const roster = buildBotRosterView({
    bots: bots.data.bots.filter((bot) => !bot.hidden),
    sections: sections.data?.sections ?? [],
  });
  const pendingCountByBotId = new Map<BotId, number>();
  for (const decision of selectPendingBotDecisions(pendingDecisions.data?.decisions ?? [], nowMs)) {
    pendingCountByBotId.set(decision.botId, (pendingCountByBotId.get(decision.botId) ?? 0) + 1);
  }
  const activeWorkerCountByBotId = new Map<BotId, number>();
  for (const worker of workers.data?.workers ?? []) {
    if (worker.state === "running" || worker.state === "waiting_approval") {
      activeWorkerCountByBotId.set(
        worker.botId,
        (activeWorkerCountByBotId.get(worker.botId) ?? 0) + 1,
      );
    }
  }
  const activeTicketCountByBotId = new Map<BotId, number>();
  const needsInputCountByBotId = new Map<BotId, number>();
  for (const bot of bots.data.bots) {
    const botTickets = (tickets.data?.tickets ?? []).filter((ticket) => ticket.botId === bot.id);
    const activeCount = countActiveTickets(botTickets);
    if (activeCount > 0) activeTicketCountByBotId.set(bot.id, activeCount);
    const needsInputCount = countNeedsInputTickets(botTickets);
    if (needsInputCount > 0) needsInputCountByBotId.set(bot.id, needsInputCount);
  }
  const activeBotId =
    routeThreadId === undefined
      ? null
      : (sessions.data?.sessions.find((session) => session.threadId === routeThreadId)?.botId ??
        workers.data?.workers.find((worker) => worker.workerThreadId === routeThreadId)?.botId ??
        null);
  const open = (bot: BotProfile) => void openConversation(environmentId, bot.id);
  const isEmpty = bots.data.bots.every((bot) => bot.deletedAt !== null || bot.hidden);
  if (isEmpty && !canCreate) return null;

  return (
    <SidebarGroup role="region" aria-label={"Bots"}>
      <div className="flex flex-col gap-1">
        <div className="flex items-center gap-1">
          <div className="min-w-0 flex-1">
            <CollapsibleSectionHeader expanded={expanded} onClick={() => setExpanded(!expanded)}>
              Bots
            </CollapsibleSectionHeader>
          </div>
          {canCreate && !isEmpty ? (
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={"New bot"}
              onClick={() => setCreating(true)}
            >
              <PlusIcon />
            </Button>
          ) : null}
        </div>
        {expanded ? (
          <>
            {isEmpty && canCreate ? (
              <Button size="sm" variant="ghost-muted" onClick={() => setCreating(true)}>
                <PlusIcon />
                New bot
              </Button>
            ) : null}
            {roster.pinnedBots.length > 0 ? (
              <div className="grid grid-cols-4 gap-1.5 px-1">
                {roster.pinnedBots.map((bot) => (
                  <PinnedBotTile
                    key={bot.id}
                    bot={bot}
                    active={bot.id === activeBotId}
                    pendingCount={pendingCountByBotId.get(bot.id) ?? 0}
                    needsInputCount={needsInputCountByBotId.get(bot.id) ?? 0}
                    activeTicketCount={activeTicketCountByBotId.get(bot.id) ?? 0}
                    activeWorkerCount={activeWorkerCountByBotId.get(bot.id) ?? 0}
                    onOpen={() => open(bot)}
                  />
                ))}
              </div>
            ) : null}
            {roster.groupedSections
              .filter((group) => group.bots.length > 0)
              .map((group) => (
                <div key={group.section.id} className="flex flex-col">
                  <span className="px-2 pt-1.5 pb-0.5 text-3xs font-medium tracking-wide text-sidebar-muted-foreground uppercase">
                    {group.section.name}
                  </span>
                  <SidebarMenu>
                    {group.bots.map((bot) => (
                      <BotRow
                        key={bot.id}
                        bot={bot}
                        active={bot.id === activeBotId}
                        pendingCount={pendingCountByBotId.get(bot.id) ?? 0}
                        needsInputCount={needsInputCountByBotId.get(bot.id) ?? 0}
                        activeTicketCount={activeTicketCountByBotId.get(bot.id) ?? 0}
                        activeWorkerCount={activeWorkerCountByBotId.get(bot.id) ?? 0}
                        onOpen={() => open(bot)}
                      />
                    ))}
                  </SidebarMenu>
                </div>
              ))}
            {roster.ungroupedBots.length > 0 ? (
              <SidebarMenu>
                {roster.ungroupedBots.map((bot) => (
                  <BotRow
                    key={bot.id}
                    bot={bot}
                    active={bot.id === activeBotId}
                    pendingCount={pendingCountByBotId.get(bot.id) ?? 0}
                    needsInputCount={needsInputCountByBotId.get(bot.id) ?? 0}
                    activeTicketCount={activeTicketCountByBotId.get(bot.id) ?? 0}
                    activeWorkerCount={activeWorkerCountByBotId.get(bot.id) ?? 0}
                    onOpen={() => open(bot)}
                  />
                ))}
              </SidebarMenu>
            ) : null}
          </>
        ) : null}
        {creating ? (
          <CreateBotDialog
            environmentId={environmentId}
            open={creating}
            onOpenChange={setCreating}
          />
        ) : null}
      </div>
    </SidebarGroup>
  );
}
