import {
  BOT_TICKET_ACTIVE_STATUSES,
  type BotTicket,
  type BotTicketStatus,
  type BotTrackedWorker,
  type BotTrackedWorkerState,
  type ThreadId,
} from "@t3tools/contracts";

export type BotCrewBadgeVariant = "info" | "warning" | "success" | "error" | "secondary";

export interface BotCrewTicketStatusPresentation {
  readonly label: string;
  readonly variant: BotCrewBadgeVariant;
}

const TICKET_STATUS_PRESENTATION: Readonly<
  Record<BotTicketStatus, BotCrewTicketStatusPresentation>
> = {
  open: { label: "Open", variant: "secondary" },
  running: { label: "Running", variant: "info" },
  needs_input: { label: "Needs you", variant: "warning" },
  done: { label: "Done", variant: "success" },
  failed: { label: "Failed", variant: "error" },
  cancelled: { label: "Cancelled", variant: "secondary" },
};

/** Status badge copy and tone; the chat header asks for the longer "Needs input" label. */
export function describeTicketStatus(
  status: BotTicketStatus,
  options: { readonly needsInputLabel?: string } = {},
): BotCrewTicketStatusPresentation {
  const base = TICKET_STATUS_PRESENTATION[status];
  if (status === "needs_input" && options.needsInputLabel !== undefined) {
    return { ...base, label: options.needsInputLabel };
  }
  return base;
}

export function isActiveTicket(ticket: BotTicket): boolean {
  return BOT_TICKET_ACTIVE_STATUSES.includes(ticket.status);
}

const WORKER_STATE_PRESENTATION: Readonly<
  Record<BotTrackedWorkerState, BotCrewTicketStatusPresentation>
> = {
  running: { label: "Running", variant: "info" },
  waiting_approval: { label: "Waiting", variant: "warning" },
  completed: { label: "Done", variant: "success" },
  failed: { label: "Failed", variant: "error" },
  cancelled: { label: "Cancelled", variant: "secondary" },
};

export function describeWorkerState(state: BotTrackedWorkerState): BotCrewTicketStatusPresentation {
  return WORKER_STATE_PRESENTATION[state];
}

export function findTicketByThreadId(
  tickets: ReadonlyArray<BotTicket>,
  threadId: ThreadId | null,
): BotTicket | null {
  if (threadId === null) return null;
  return tickets.find((ticket) => ticket.threadId === threadId) ?? null;
}

export interface BotCrewTicketGroup {
  readonly ticket: BotTicket;
  readonly workers: ReadonlyArray<BotTrackedWorker>;
}

export interface BotCrewGroups {
  /** Open, running, and needs-input tickets, most urgent first. */
  readonly active: ReadonlyArray<BotCrewTicketGroup>;
  /** Closed tickets the user has not opened yet, pinned below the active board. */
  readonly recentlyClosedUnread: ReadonlyArray<BotCrewTicketGroup>;
  /** Closed tickets already seen, collapsed by default. */
  readonly closed: ReadonlyArray<BotCrewTicketGroup>;
  /** Workers launched from Main rather than from a ticket thread. */
  readonly directWorkers: ReadonlyArray<BotTrackedWorker>;
}

const ACTIVE_STATUS_RANK: Readonly<Record<BotTicketStatus, number>> = {
  needs_input: 0,
  running: 1,
  open: 2,
  done: 3,
  failed: 4,
  cancelled: 5,
};

const workerIsActive = (worker: BotTrackedWorker): boolean =>
  worker.state === "running" || worker.state === "waiting_approval";

const byUpdatedDesc = (left: BotTicket, right: BotTicket): number =>
  right.updatedAt.localeCompare(left.updatedAt);

const byActivePriority = (left: BotTicket, right: BotTicket): number =>
  ACTIVE_STATUS_RANK[left.status] - ACTIVE_STATUS_RANK[right.status] || byUpdatedDesc(left, right);

const byWorkerPriority = (left: BotTrackedWorker, right: BotTrackedWorker): number =>
  Number(workerIsActive(right)) - Number(workerIsActive(left)) ||
  right.updatedAt.localeCompare(left.updatedAt) ||
  right.createdAt.localeCompare(left.createdAt);

/**
 * Splits a bot's tickets into the active board, freshly finished tickets, and the collapsed
 * archive, and nests each ticket's workers under it. Workers whose owner is not a ticket stay
 * visible as direct workers so Main-launched work never disappears.
 */
export function groupBotCrew({
  tickets,
  workers,
}: {
  readonly tickets: ReadonlyArray<BotTicket>;
  readonly workers: ReadonlyArray<BotTrackedWorker>;
}): BotCrewGroups {
  const workersByOwner = new Map<string, BotTrackedWorker[]>();
  for (const worker of workers) {
    if (worker.ownerThreadId === null) continue;
    const bucket = workersByOwner.get(worker.ownerThreadId);
    if (bucket === undefined) workersByOwner.set(worker.ownerThreadId, [worker]);
    else bucket.push(worker);
  }
  const ticketThreadIds = new Set<string>(tickets.map((ticket) => ticket.threadId));
  const group = (ticket: BotTicket): BotCrewTicketGroup => ({
    ticket,
    workers: (workersByOwner.get(ticket.threadId) ?? []).toSorted(byWorkerPriority),
  });

  const active = tickets.filter(isActiveTicket).toSorted(byActivePriority).map(group);
  const closedTickets = tickets.filter((ticket) => !isActiveTicket(ticket)).toSorted(byUpdatedDesc);
  const recentlyClosedUnread = closedTickets.filter((ticket) => ticket.unread).map(group);
  const closed = closedTickets.filter((ticket) => !ticket.unread).map(group);
  const directWorkers = workers
    .filter((worker) => worker.ownerThreadId === null || !ticketThreadIds.has(worker.ownerThreadId))
    .toSorted(byWorkerPriority);

  return { active, recentlyClosedUnread, closed, directWorkers };
}

export function countActiveTickets(tickets: ReadonlyArray<BotTicket>): number {
  return tickets.filter(isActiveTicket).length;
}

export function countNeedsInputTickets(tickets: ReadonlyArray<BotTicket>): number {
  return tickets.filter((ticket) => ticket.status === "needs_input").length;
}
