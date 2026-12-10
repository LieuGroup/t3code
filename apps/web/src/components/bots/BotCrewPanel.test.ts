import type {
  BotId,
  BotTicket,
  BotTicketId,
  BotTicketStatus,
  BotTrackedWorker,
  BotTrackedWorkerState,
  ThreadId,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  countActiveTickets,
  countNeedsInputTickets,
  describeTicketStatus,
  describeWorkerState,
  findTicketByThreadId,
  groupBotCrew,
  isActiveTicket,
} from "./botCrewLogic";

const botId = "bot-1" as BotId;

const makeTicket = (input: {
  readonly number: number;
  readonly status?: BotTicketStatus;
  readonly unread?: boolean;
  readonly updatedAt?: string;
}): BotTicket => ({
  id: `ticket-${input.number}` as BotTicketId,
  botId,
  number: input.number,
  title: `Ticket ${input.number}`,
  brief: "",
  status: input.status ?? "open",
  sessionId: `session-${input.number}` as BotTicket["sessionId"],
  threadId: `thread-${input.number}` as ThreadId,
  parentThreadId: null,
  summary: null,
  unread: input.unread ?? false,
  createdAt: "2026-12-07T08:00:00.000Z",
  updatedAt: input.updatedAt ?? "2026-12-07T08:00:00.000Z",
  closedAt: null,
});

const makeWorker = (input: {
  readonly workerThreadId: string;
  readonly ownerThreadId?: string | null;
  readonly state?: BotTrackedWorkerState;
  readonly updatedAt?: string;
}): BotTrackedWorker => ({
  botId,
  workerThreadId: input.workerThreadId as ThreadId,
  projectId: null,
  ownerThreadId:
    input.ownerThreadId === undefined || input.ownerThreadId === null
      ? null
      : (input.ownerThreadId as ThreadId),
  purpose: `Worker ${input.workerThreadId}`,
  state: input.state ?? "running",
  callbackDeliveredAt: null,
  lastSummary: null,
  createdAt: "2026-12-07T08:00:00.000Z",
  updatedAt: input.updatedAt ?? "2026-12-07T08:00:00.000Z",
});

describe("groupBotCrew", () => {
  it("splits active tickets from closed ones and keeps unread closed tickets pinned", () => {
    const groups = groupBotCrew({
      tickets: [
        makeTicket({ number: 1, status: "open" }),
        makeTicket({ number: 2, status: "running" }),
        makeTicket({ number: 3, status: "needs_input" }),
        makeTicket({
          number: 4,
          status: "done",
          unread: true,
          updatedAt: "2026-12-07T08:04:00.000Z",
        }),
        makeTicket({
          number: 5,
          status: "failed",
          unread: false,
          updatedAt: "2026-12-07T08:05:00.000Z",
        }),
        makeTicket({
          number: 6,
          status: "cancelled",
          unread: false,
          updatedAt: "2026-12-07T08:06:00.000Z",
        }),
      ],
      workers: [],
    });

    expect(groups.active.map((group) => group.ticket.number)).toEqual([3, 2, 1]);
    expect(groups.recentlyClosedUnread.map((group) => group.ticket.number)).toEqual([4]);
    expect(groups.closed.map((group) => group.ticket.number)).toEqual([6, 5]);
  });

  it("nests workers under the ticket that owns their thread", () => {
    const groups = groupBotCrew({
      tickets: [makeTicket({ number: 1, status: "running" })],
      workers: [
        makeWorker({ workerThreadId: "worker-a", ownerThreadId: "thread-1" as ThreadId }),
        makeWorker({ workerThreadId: "worker-b", ownerThreadId: "thread-1" as ThreadId }),
      ],
    });

    expect(groups.active).toHaveLength(1);
    expect(groups.active[0]?.workers.map((worker) => worker.workerThreadId)).toEqual([
      "worker-a",
      "worker-b",
    ]);
    expect(groups.directWorkers).toEqual([]);
  });

  it("keeps workers whose owner is not a ticket as direct workers", () => {
    const groups = groupBotCrew({
      tickets: [makeTicket({ number: 1, status: "running" })],
      workers: [
        makeWorker({ workerThreadId: "worker-ticket", ownerThreadId: "thread-1" as ThreadId }),
        makeWorker({ workerThreadId: "worker-main", ownerThreadId: "thread-main" as ThreadId }),
        makeWorker({ workerThreadId: "worker-unknown", ownerThreadId: null }),
      ],
    });

    expect(groups.directWorkers.map((worker) => worker.workerThreadId)).toEqual([
      "worker-main",
      "worker-unknown",
    ]);
  });

  it("orders nested workers with active ones first", () => {
    const groups = groupBotCrew({
      tickets: [makeTicket({ number: 1, status: "running" })],
      workers: [
        makeWorker({
          workerThreadId: "worker-done",
          ownerThreadId: "thread-1" as ThreadId,
          state: "completed",
          updatedAt: "2026-12-07T09:00:00.000Z",
        }),
        makeWorker({
          workerThreadId: "worker-running",
          ownerThreadId: "thread-1" as ThreadId,
          state: "running",
          updatedAt: "2026-12-07T08:00:00.000Z",
        }),
      ],
    });

    expect(groups.active[0]?.workers.map((worker) => worker.workerThreadId)).toEqual([
      "worker-running",
      "worker-done",
    ]);
  });

  it("returns an empty board when there are no tickets", () => {
    const groups = groupBotCrew({ tickets: [], workers: [] });
    expect(groups).toEqual({
      active: [],
      recentlyClosedUnread: [],
      closed: [],
      directWorkers: [],
    });
  });
});

describe("ticket status presentation", () => {
  it("labels each status with a compact badge", () => {
    expect(describeTicketStatus("open")).toEqual({ label: "Open", variant: "secondary" });
    expect(describeTicketStatus("running")).toEqual({ label: "Running", variant: "info" });
    expect(describeTicketStatus("needs_input")).toEqual({
      label: "Needs you",
      variant: "warning",
    });
    expect(describeTicketStatus("done")).toEqual({ label: "Done", variant: "success" });
    expect(describeTicketStatus("failed")).toEqual({ label: "Failed", variant: "error" });
    expect(describeTicketStatus("cancelled")).toEqual({
      label: "Cancelled",
      variant: "secondary",
    });
  });

  it("uses the chat header's longer needs-input label when asked", () => {
    expect(describeTicketStatus("needs_input", { needsInputLabel: "Needs input" }).label).toBe(
      "Needs input",
    );
  });

  it("labels worker states", () => {
    const states: ReadonlyArray<BotTrackedWorkerState> = [
      "running",
      "waiting_approval",
      "completed",
      "failed",
      "cancelled",
    ];
    expect(states.map((state) => describeWorkerState(state).label)).toEqual([
      "Running",
      "Waiting",
      "Done",
      "Failed",
      "Cancelled",
    ]);
  });
});

describe("ticket helpers", () => {
  it("recognizes active statuses", () => {
    const statuses: ReadonlyArray<BotTicketStatus> = [
      "open",
      "running",
      "needs_input",
      "done",
      "failed",
      "cancelled",
    ];
    expect(statuses.filter((status) => isActiveTicket(makeTicket({ number: 1, status })))).toEqual([
      "open",
      "running",
      "needs_input",
    ]);
  });

  it("counts active and needs-input tickets", () => {
    const tickets = [
      makeTicket({ number: 1, status: "open" }),
      makeTicket({ number: 2, status: "running" }),
      makeTicket({ number: 3, status: "needs_input" }),
      makeTicket({ number: 4, status: "done" }),
    ];
    expect(countActiveTickets(tickets)).toBe(3);
    expect(countNeedsInputTickets(tickets)).toBe(1);
  });

  it("finds the ticket behind a thread", () => {
    const tickets = [makeTicket({ number: 1 }), makeTicket({ number: 2 })];
    expect(findTicketByThreadId(tickets, "thread-2" as ThreadId)?.number).toBe(2);
    expect(findTicketByThreadId(tickets, "thread-missing" as ThreadId)).toBeNull();
    expect(findTicketByThreadId(tickets, null)).toBeNull();
  });
});
