import {
  BOT_TICKET_ACTIVE_STATUSES,
  type BotTicket,
  type BotTicketStatus,
  type BotTrackedWorker,
  type BotTrigger,
} from "@t3tools/contracts";

/** Triggers switched on, which is what the autonomy summary counts as active. */
export function countEnabledBotTriggers(triggers: ReadonlyArray<BotTrigger>): number {
  return triggers.filter((trigger) => trigger.enabled).length;
}

/** Workers still doing something: running, or waiting on a person to answer. */
export function countActiveBotWorkers(workers: ReadonlyArray<BotTrackedWorker>): number {
  return workers.filter(
    (worker) => worker.state === "running" || worker.state === "waiting_approval",
  ).length;
}

const TICKET_STATUS_LABELS: Readonly<Record<BotTicketStatus, string>> = {
  open: "Open",
  running: "Running",
  needs_input: "Needs you",
  done: "Done",
  failed: "Failed",
  cancelled: "Cancelled",
};

export type BotTicketTone = "primary" | "warning" | "neutral" | "danger";

const TICKET_STATUS_TONES: Readonly<Record<BotTicketStatus, BotTicketTone>> = {
  open: "neutral",
  running: "primary",
  needs_input: "warning",
  done: "neutral",
  failed: "danger",
  cancelled: "neutral",
};

export function ticketStatusLabel(status: BotTicketStatus): string {
  return TICKET_STATUS_LABELS[status];
}

export function ticketStatusTone(status: BotTicketStatus): BotTicketTone {
  return TICKET_STATUS_TONES[status];
}

const ACTIVE_STATUSES: ReadonlySet<BotTicketStatus> = new Set(BOT_TICKET_ACTIVE_STATUSES);

/**
 * A ticket stays on the active board while it runs, and a freshly closed one stays there until it
 * is read, so a finish or a failure is never missed.
 */
export function isTicketActive(ticket: BotTicket): boolean {
  return ACTIVE_STATUSES.has(ticket.status) || ticket.unread;
}

/** What a person should see first: a ticket that needs them, then running, then merely open. */
const ACTIVE_STATUS_ORDER: Readonly<Record<BotTicketStatus, number>> = {
  needs_input: 0,
  running: 1,
  open: 2,
  done: 3,
  failed: 4,
  cancelled: 5,
};

export interface BotTicketBoard {
  readonly active: ReadonlyArray<BotTicket>;
  readonly closed: ReadonlyArray<BotTicket>;
}

/** Splits a bot's tickets into the active board and the collapsed closed list, each sorted. */
export function splitBotTickets(tickets: ReadonlyArray<BotTicket>): BotTicketBoard {
  const active: BotTicket[] = [];
  const closed: BotTicket[] = [];
  for (const ticket of tickets) {
    if (isTicketActive(ticket)) active.push(ticket);
    else closed.push(ticket);
  }
  active.sort(
    (left, right) =>
      ACTIVE_STATUS_ORDER[left.status] - ACTIVE_STATUS_ORDER[right.status] ||
      right.updatedAt.localeCompare(left.updatedAt),
  );
  closed.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  return { active, closed };
}

/** The thread ids ticket side sessions own, so History never repeats what Crew already shows. */
export function ticketThreadIds(tickets: ReadonlyArray<BotTicket>): ReadonlySet<string> {
  return new Set(tickets.map((ticket) => ticket.threadId as string));
}

const isActiveWorker = (worker: BotTrackedWorker): boolean =>
  worker.state === "running" || worker.state === "waiting_approval";

function sortWorkers(workers: ReadonlyArray<BotTrackedWorker>): ReadonlyArray<BotTrackedWorker> {
  return [...workers].sort((left, right) => {
    const activeDiff = Number(isActiveWorker(right)) - Number(isActiveWorker(left));
    if (activeDiff !== 0) return activeDiff;
    return (
      right.updatedAt.localeCompare(left.updatedAt) || right.createdAt.localeCompare(left.createdAt)
    );
  });
}

/** Workers a ticket thread dispatched, keyed by that ticket thread id. */
export function groupWorkersByOwnerThread(
  workers: ReadonlyArray<BotTrackedWorker>,
): ReadonlyMap<string, ReadonlyArray<BotTrackedWorker>> {
  const groups = new Map<string, BotTrackedWorker[]>();
  for (const worker of workers) {
    if (worker.ownerThreadId === null) continue;
    const key = worker.ownerThreadId as string;
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [worker]);
    else group.push(worker);
  }
  const sorted = new Map<string, ReadonlyArray<BotTrackedWorker>>();
  for (const [key, group] of groups) sorted.set(key, sortWorkers(group));
  return sorted;
}

/** Workers no ticket owns: Main's own, or ones whose owner thread is unknown. */
export function directBotWorkers(
  workers: ReadonlyArray<BotTrackedWorker>,
  tickets: ReadonlyArray<BotTicket>,
): ReadonlyArray<BotTrackedWorker> {
  const owned = ticketThreadIds(tickets);
  return sortWorkers(
    workers.filter(
      (worker) => worker.ownerThreadId === null || !owned.has(worker.ownerThreadId as string),
    ),
  );
}

export interface BotTicketCounts {
  /** Tickets on the active board, including a freshly closed one nobody has read. */
  readonly active: number;
  readonly running: number;
  readonly needsInput: number;
}

export const EMPTY_BOT_TICKET_COUNTS: BotTicketCounts = {
  active: 0,
  running: 0,
  needsInput: 0,
};

export function countBotTickets(tickets: ReadonlyArray<BotTicket>): BotTicketCounts {
  let active = 0;
  let running = 0;
  let needsInput = 0;
  for (const ticket of tickets) {
    if (!isTicketActive(ticket)) continue;
    active += 1;
    if (ticket.status === "running") running += 1;
    else if (ticket.status === "needs_input") needsInput += 1;
  }
  return { active, running, needsInput };
}

/** The one line under a bot's name in the Chats list, most urgent fact first. */
export function botRowSubtitle(input: {
  readonly needsInputTicketCount: number;
  readonly runningTicketCount: number;
  readonly activeWorkerCount: number;
  readonly description: string;
}): string | null {
  if (input.needsInputTicketCount > 0) {
    return input.needsInputTicketCount === 1
      ? "1 needs input"
      : `${input.needsInputTicketCount} need input`;
  }
  if (input.runningTicketCount > 0) {
    return input.runningTicketCount === 1
      ? "1 ticket running"
      : `${input.runningTicketCount} tickets running`;
  }
  if (input.activeWorkerCount > 0) {
    return input.activeWorkerCount === 1
      ? "1 worker running"
      : `${input.activeWorkerCount} workers running`;
  }
  const description = input.description.trim();
  return description.length === 0 ? null : description;
}
