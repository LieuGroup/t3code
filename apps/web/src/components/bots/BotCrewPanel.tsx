import { useAtomValue } from "@effect/atom-react";
import { selectPendingBotDecisions } from "@t3tools/client-runtime/state/bot-platform-cockpit";
import type {
  BotProfile,
  BotTicket,
  BotTicketStatus,
  BotTrackedWorker,
  EnvironmentId,
  ScopedThreadRef,
  ThreadId,
} from "@t3tools/contracts";
import { useRouter } from "@tanstack/react-router";
import {
  CheckIcon,
  ChevronRightIcon,
  CornerDownRightIcon,
  MoreHorizontalIcon,
  PlusIcon,
  RotateCcwIcon,
  ShieldAlertIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import { useNowMinute } from "~/hooks/useNowMinute";
import { cn } from "~/lib/utils";
import { botPlatformEnvironment } from "~/state/botPlatform";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";
import { formatRelativeTimeLabel } from "~/timestampFormat";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Textarea } from "../ui/textarea";
import { BotWorkersList } from "./BotAutonomyControls";
import { BotDecisionQueue } from "./BotDecisionQueue";
import {
  describeTicketStatus,
  describeWorkerState,
  groupBotCrew,
  isActiveTicket,
  type BotCrewTicketGroup,
} from "./botCrewLogic";
import { stripInlineMarkdown } from "./botSummaryText";
import { useBotSessionForThread } from "./useBotPlatform";
import { useResolveBotDecision } from "./useResolveBotDecision";

const CREW_DECISIONS_LIMIT = 20;

function UnreadDot() {
  return <span className="size-1.5 shrink-0 rounded-full bg-primary" aria-label={"Unread"} />;
}

function NestedWorker({
  worker,
  onOpen,
}: {
  readonly worker: BotTrackedWorker;
  readonly onOpen: () => void;
}) {
  const badge = describeWorkerState(worker.state);
  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        className="flex w-full cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-0.5 text-left text-2xs transition-colors hover:bg-accent/50"
      >
        <CornerDownRightIcon className="size-3 shrink-0 text-muted-foreground" aria-hidden />
        <span className="min-w-0 flex-1 truncate text-foreground">{worker.purpose}</span>
        <Badge variant={badge.variant} size="sm">
          {badge.label}
        </Badge>
      </button>
    </li>
  );
}

function TicketCard({
  group,
  nowMs,
  canOperate,
  onOpenTicket,
  onOpenWorker,
  onSetStatus,
}: {
  readonly group: BotCrewTicketGroup;
  readonly nowMs: number;
  readonly canOperate: boolean;
  readonly onOpenTicket: (ticket: BotTicket) => void;
  readonly onOpenWorker: (worker: BotTrackedWorker) => void;
  readonly onSetStatus: (ticket: BotTicket, status: BotTicketStatus) => void;
}) {
  const { ticket, workers } = group;
  const status = describeTicketStatus(ticket.status);
  const summarySource =
    ticket.summary !== null && ticket.summary.trim().length > 0
      ? ticket.summary
      : ticket.status === "running"
        ? ticket.brief
        : "";
  const summary = stripInlineMarkdown(summarySource);

  return (
    <li className="flex flex-col" data-slot="bot-crew-ticket">
      <div className="group flex items-start gap-1 rounded-md px-1.5 py-1 transition-colors hover:bg-accent/50">
        <button
          type="button"
          onClick={() => onOpenTicket(ticket)}
          className="flex min-w-0 flex-1 cursor-pointer flex-col items-start gap-0.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <span className="flex w-full items-center gap-1.5 text-xs">
            <span className="shrink-0 font-mono text-muted-foreground">#{ticket.number}</span>
            <span className="min-w-0 flex-1 truncate text-foreground">{ticket.title}</span>
            {ticket.unread ? <UnreadDot /> : null}
            <Badge variant={status.variant} size="sm">
              {status.label}
            </Badge>
          </span>
          <span className="flex w-full items-center gap-1.5 text-2xs text-muted-foreground">
            {summary.length > 0 ? (
              <span className="min-w-0 flex-1 truncate">{summary}</span>
            ) : (
              <span className="flex-1" />
            )}
            <span className="shrink-0 tabular-nums">
              {formatRelativeTimeLabel(ticket.updatedAt, nowMs)}
            </span>
          </span>
        </button>
        {canOperate ? (
          <Menu>
            <MenuTrigger
              render={
                <Button
                  size="icon-tiny"
                  variant="ghost-muted"
                  aria-label={`Ticket #${ticket.number} actions`}
                />
              }
            >
              <MoreHorizontalIcon />
            </MenuTrigger>
            <MenuPopup align="end">
              {isActiveTicket(ticket) ? (
                <>
                  <MenuItem onClick={() => onSetStatus(ticket, "done")}>
                    <CheckIcon />
                    Mark done
                  </MenuItem>
                  <MenuItem onClick={() => onSetStatus(ticket, "cancelled")}>
                    <XIcon />
                    Cancel
                  </MenuItem>
                </>
              ) : (
                <MenuItem onClick={() => onSetStatus(ticket, "open")}>
                  <RotateCcwIcon />
                  Reopen
                </MenuItem>
              )}
            </MenuPopup>
          </Menu>
        ) : null}
      </div>
      {workers.length > 0 ? (
        <ul className="ms-3 flex flex-col border-s border-border ps-2">
          {workers.map((worker) => (
            <NestedWorker
              key={worker.workerThreadId}
              worker={worker}
              onOpen={() => onOpenWorker(worker)}
            />
          ))}
        </ul>
      ) : null}
    </li>
  );
}

function ConnectedBotCrew({
  environmentId,
  bot,
  targetThreadId,
}: {
  readonly environmentId: EnvironmentId;
  readonly bot: BotProfile;
  readonly targetThreadId: ThreadId;
}) {
  const router = useRouter();
  const nowMs = Date.parse(`${useNowMinute()}:00.000Z`);
  const ticketsQuery = useEnvironmentQuery(
    botPlatformEnvironment.ticketsList({
      environmentId,
      input: { botId: bot.id, includeClosed: true },
    }),
  );
  const workersQuery = useEnvironmentQuery(
    botPlatformEnvironment.workersList({ environmentId, input: { botId: bot.id } }),
  );
  const decisionsQuery = useEnvironmentQuery(
    botPlatformEnvironment.decisionsList({
      environmentId,
      input: { botId: bot.id, limit: CREW_DECISIONS_LIMIT },
    }),
  );
  const policyQuery = useEnvironmentQuery(
    botPlatformEnvironment.autonomyGetPolicy({ environmentId, input: { botId: bot.id } }),
  );

  const canCreate = useAtomValue(
    botPlatformEnvironment.ticketsCreate.permissionAtom(environmentId),
  );
  const canUpdate = useAtomValue(
    botPlatformEnvironment.ticketsUpdate.permissionAtom(environmentId),
  );
  const createTicket = useAtomCommand(botPlatformEnvironment.ticketsCreate);
  const updateTicket = useAtomCommand(botPlatformEnvironment.ticketsUpdate);
  const markRead = useAtomCommand(botPlatformEnvironment.ticketsMarkRead, {
    reportFailure: false,
  });

  const [adding, setAdding] = useState(false);
  const [title, setTitle] = useState("");
  const [brief, setBrief] = useState("");
  const [creating, setCreating] = useState(false);
  const [closedOpen, setClosedOpen] = useState(false);

  const tickets = ticketsQuery.data?.tickets ?? [];
  const workers = workersQuery.data?.workers ?? [];
  const decisions = decisionsQuery.data?.decisions ?? [];
  const pendingDecisions = selectPendingBotDecisions(decisions, nowMs);
  const groups = groupBotCrew({ tickets, workers });
  const { busyDecisionId, resolve } = useResolveBotDecision({
    environmentId,
    botId: bot.id,
    botName: bot.name,
    targetThreadId,
    decisions,
  });

  const openThread = (threadId: ThreadId) =>
    void router.navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId, threadId },
    });

  const openTicket = (ticket: BotTicket) => {
    if (ticket.unread) void markRead({ environmentId, input: { ticketId: ticket.id } });
    openThread(ticket.threadId);
  };

  const openWorker = (worker: BotTrackedWorker) => openThread(worker.workerThreadId);

  const setStatus = (ticket: BotTicket, status: BotTicketStatus) => {
    if (!canUpdate) return;
    void updateTicket({ environmentId, input: { ticketId: ticket.id, status } });
  };

  const submitTicket = async () => {
    const trimmedTitle = title.trim();
    if (trimmedTitle.length === 0 || creating || !canCreate) return;
    setCreating(true);
    const trimmedBrief = brief.trim();
    const result = await createTicket({
      environmentId,
      input: {
        botId: bot.id,
        title: trimmedTitle,
        ...(trimmedBrief.length > 0 ? { brief: trimmedBrief } : {}),
      },
    });
    setCreating(false);
    if (result._tag !== "Success") return;
    setTitle("");
    setBrief("");
    setAdding(false);
    openThread(result.value.ticket.threadId);
  };

  const activeCount = groups.active.length;
  const hasBoard = activeCount > 0 || groups.recentlyClosedUnread.length > 0;

  return (
    <div
      className="flex h-full min-h-0 flex-col overflow-y-auto bg-background"
      data-slot="bot-crew-panel"
    >
      {pendingDecisions.length > 0 ? (
        <div
          className="border-b border-warning/32 bg-warning/8 px-3 py-2.5"
          data-slot="bot-crew-approvals"
        >
          <div className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-warning-foreground">
            <ShieldAlertIcon className="size-3.5 shrink-0" aria-hidden />
            {pendingDecisions.length === 1
              ? "1 approval waiting"
              : `${pendingDecisions.length} approvals waiting`}
          </div>
          <BotDecisionQueue
            decisions={decisions}
            onResolve={(input) => void resolve(input)}
            busyDecisionId={busyDecisionId}
            showFilter={false}
            {...(policyQuery.data !== null
              ? { protectedDomains: policyQuery.data.policy.protectedDomains }
              : {})}
          />
        </div>
      ) : null}

      <div className="flex items-center justify-between gap-2 px-3 pt-3 pb-1.5">
        <div className="flex min-w-0 items-center gap-1.5">
          <h3 className="text-xs font-semibold text-foreground">Tickets</h3>
          {activeCount > 0 ? (
            <Badge variant="secondary" size="sm">
              {activeCount}
            </Badge>
          ) : null}
        </div>
        {canCreate ? (
          <Button
            size="micro"
            variant="ghost-muted"
            aria-expanded={adding}
            onClick={() => setAdding((current) => !current)}
          >
            <PlusIcon />
            New
          </Button>
        ) : null}
      </div>

      {adding && canCreate ? (
        <form
          className="flex flex-col gap-1.5 px-3 pb-2"
          onSubmit={(event) => {
            event.preventDefault();
            void submitTicket();
          }}
        >
          <Input
            size="sm"
            autoFocus
            aria-label={"Ticket title"}
            placeholder={"What should the bot work on?"}
            value={title}
            onChange={(event) => setTitle(event.target.value)}
          />
          <Textarea
            aria-label={"Ticket brief"}
            placeholder={"Optional brief, constraints, or links."}
            rows={2}
            value={brief}
            onChange={(event) => setBrief(event.target.value)}
          />
          <div className="flex justify-end gap-1">
            <Button
              size="xs"
              variant="ghost"
              onClick={() => {
                setAdding(false);
                setTitle("");
                setBrief("");
              }}
            >
              Cancel
            </Button>
            <Button size="xs" type="submit" disabled={creating || title.trim().length === 0}>
              Create
            </Button>
          </div>
        </form>
      ) : null}

      <div className="flex flex-col px-1.5 pb-2">
        {hasBoard ? (
          <ul className="flex flex-col gap-0.5" data-slot="bot-crew-active-tickets">
            {groups.active.map((group) => (
              <TicketCard
                key={group.ticket.id}
                group={group}
                nowMs={nowMs}
                canOperate={canUpdate}
                onOpenTicket={openTicket}
                onOpenWorker={openWorker}
                onSetStatus={setStatus}
              />
            ))}
            {groups.recentlyClosedUnread.map((group) => (
              <TicketCard
                key={group.ticket.id}
                group={group}
                nowMs={nowMs}
                canOperate={canUpdate}
                onOpenTicket={openTicket}
                onOpenWorker={openWorker}
                onSetStatus={setStatus}
              />
            ))}
          </ul>
        ) : (
          <p className="px-1.5 py-2 text-xs text-muted-foreground">
            No active tickets. Ask the bot to split tasks or create one above.
          </p>
        )}
      </div>

      {groups.closed.length > 0 ? (
        <div className="border-t border-border">
          <button
            type="button"
            aria-expanded={closedOpen}
            onClick={() => setClosedOpen((current) => !current)}
            className="flex w-full cursor-pointer items-center gap-1.5 px-3 py-2 text-left text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            <ChevronRightIcon
              aria-hidden
              className={cn("size-3.5 shrink-0 transition-transform", closedOpen && "rotate-90")}
            />
            <span className="font-medium">Done &amp; closed ({groups.closed.length})</span>
          </button>
          {closedOpen ? (
            <ul className="flex flex-col px-1.5 pb-2" data-slot="bot-crew-closed-tickets">
              {groups.closed.map((group) => (
                <TicketCard
                  key={group.ticket.id}
                  group={group}
                  nowMs={nowMs}
                  canOperate={canUpdate}
                  onOpenTicket={openTicket}
                  onOpenWorker={openWorker}
                  onSetStatus={setStatus}
                />
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      {groups.directWorkers.length > 0 ? (
        <div className="border-t border-border px-3 py-2.5" data-slot="bot-crew-direct-workers">
          <h3 className="mb-1.5 text-xs font-semibold text-foreground">Direct workers</h3>
          <BotWorkersList
            workers={groups.directWorkers}
            onOpenWorkerThread={(workerThreadId) => openThread(workerThreadId)}
          />
        </div>
      ) : null}
    </div>
  );
}

export function BotCrewPanel({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const { environmentId, threadId } = threadRef;
  const match = useBotSessionForThread(environmentId, threadId);
  if (match === null) {
    return (
      <p className="p-4 text-sm text-muted-foreground">This thread does not belong to a bot.</p>
    );
  }
  const activeThreadId =
    match.mainSessions.find((candidate) => candidate.endedAt === null)?.threadId ?? threadId;
  return (
    <ConnectedBotCrew
      environmentId={environmentId}
      bot={match.bot}
      targetThreadId={activeThreadId}
    />
  );
}
