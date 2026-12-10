import {
  BotId,
  BotSessionId,
  BotTicketId,
  BotTriggerId,
  ThreadId,
  type BotTicket,
  type BotTicketStatus,
  type BotTrackedWorker,
  type BotTrackedWorkerState,
  type BotTrigger,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  botRowSubtitle,
  countActiveBotWorkers,
  countBotTickets,
  countEnabledBotTriggers,
  directBotWorkers,
  groupWorkersByOwnerThread,
  isTicketActive,
  splitBotTickets,
  ticketStatusLabel,
  ticketStatusTone,
  ticketThreadIds,
} from "./bot-crew.logic";

const trigger = (id: string, enabled: boolean): BotTrigger => ({
  id: BotTriggerId.make(id),
  botId: BotId.make("bot-1"),
  name: id,
  kind: "interval",
  enabled,
  prompt: "check the inbox",
  everyMinutes: 30,
  timeOfDay: null,
  weekdays: [],
  webhookKey: null,
  cooldownSeconds: 0,
  consecutiveFailures: 0,
  pausedReason: null,
  pausedAt: null,
  lastTriggeredAt: null,
  nextRunAt: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
});

const worker = (
  workerThreadId: string,
  state: BotTrackedWorkerState,
  ownerThreadId: string | null = null,
  updatedAt = "2026-01-01T00:00:00.000Z",
): BotTrackedWorker => ({
  botId: BotId.make("bot-1"),
  workerThreadId: ThreadId.make(workerThreadId),
  projectId: null,
  ownerThreadId: ownerThreadId === null ? null : ThreadId.make(ownerThreadId),
  purpose: workerThreadId,
  state,
  callbackDeliveredAt: null,
  lastSummary: null,
  createdAt: updatedAt,
  updatedAt,
});

const ticket = (input: {
  readonly id: string;
  readonly number: number;
  readonly status: BotTicketStatus;
  readonly unread?: boolean;
  readonly updatedAt?: string;
}): BotTicket => ({
  id: BotTicketId.make(input.id),
  botId: BotId.make("bot-1"),
  number: input.number,
  title: `Ticket ${input.number}`,
  brief: "",
  status: input.status,
  sessionId: BotSessionId.make(`session-${input.id}`),
  threadId: ThreadId.make(`thread-${input.id}`),
  parentThreadId: null,
  summary: null,
  unread: input.unread ?? false,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: input.updatedAt ?? "2026-01-01T00:00:00.000Z",
  closedAt: null,
});

describe("bot crew tickets", () => {
  it("labels and tones every ticket status", () => {
    expect(ticketStatusLabel("needs_input")).toBe("Needs you");
    expect(ticketStatusLabel("running")).toBe("Running");
    expect(ticketStatusLabel("open")).toBe("Open");
    expect(ticketStatusLabel("done")).toBe("Done");
    expect(ticketStatusLabel("failed")).toBe("Failed");
    expect(ticketStatusLabel("cancelled")).toBe("Cancelled");
    expect(ticketStatusTone("needs_input")).toBe("warning");
    expect(ticketStatusTone("running")).toBe("primary");
    expect(ticketStatusTone("failed")).toBe("danger");
    expect(ticketStatusTone("done")).toBe("neutral");
  });

  it("keeps running and unread-closed tickets on the active board", () => {
    expect(isTicketActive(ticket({ id: "a", number: 1, status: "running" }))).toBe(true);
    expect(isTicketActive(ticket({ id: "b", number: 2, status: "open" }))).toBe(true);
    expect(isTicketActive(ticket({ id: "c", number: 3, status: "needs_input" }))).toBe(true);
    expect(isTicketActive(ticket({ id: "d", number: 4, status: "done", unread: true }))).toBe(true);
    expect(isTicketActive(ticket({ id: "e", number: 5, status: "done" }))).toBe(false);
    expect(isTicketActive(ticket({ id: "f", number: 6, status: "failed" }))).toBe(false);
  });

  it("sorts the active board by urgency and the closed list newest first", () => {
    const board = splitBotTickets([
      ticket({ id: "open", number: 1, status: "open", updatedAt: "2026-01-04T00:00:00.000Z" }),
      ticket({ id: "done", number: 2, status: "done", updatedAt: "2026-01-02T00:00:00.000Z" }),
      ticket({ id: "run", number: 3, status: "running", updatedAt: "2026-01-03T00:00:00.000Z" }),
      ticket({
        id: "needs",
        number: 4,
        status: "needs_input",
        updatedAt: "2026-01-01T00:00:00.000Z",
      }),
      ticket({ id: "fail", number: 5, status: "failed", updatedAt: "2026-01-05T00:00:00.000Z" }),
    ]);
    expect(board.active.map((entry) => entry.id)).toEqual([
      BotTicketId.make("needs"),
      BotTicketId.make("run"),
      BotTicketId.make("open"),
    ]);
    expect(board.closed.map((entry) => entry.id)).toEqual([
      BotTicketId.make("fail"),
      BotTicketId.make("done"),
    ]);
  });

  it("counts active, running, and needs-input tickets", () => {
    expect(
      countBotTickets([
        ticket({ id: "a", number: 1, status: "running" }),
        ticket({ id: "b", number: 2, status: "needs_input" }),
        ticket({ id: "c", number: 3, status: "open" }),
        ticket({ id: "d", number: 4, status: "done" }),
        ticket({ id: "e", number: 5, status: "failed", unread: true }),
      ]),
    ).toEqual({ active: 4, running: 1, needsInput: 1 });
    expect(countBotTickets([])).toEqual({ active: 0, running: 0, needsInput: 0 });
  });

  it("exposes ticket thread ids for History filtering", () => {
    const ids = ticketThreadIds([ticket({ id: "a", number: 1, status: "running" })]);
    expect(ids.has("thread-a")).toBe(true);
    expect(ids.has("thread-b")).toBe(false);
  });
});

describe("bot crew workers", () => {
  it("groups workers under the ticket thread that dispatched them", () => {
    const groups = groupWorkersByOwnerThread([
      worker("w1", "running", "thread-a"),
      worker("w2", "completed", "thread-a"),
      worker("w3", "running", "thread-b"),
      worker("w4", "running", null),
    ]);
    expect(groups.get("thread-a")?.map((entry) => entry.workerThreadId)).toEqual([
      ThreadId.make("w1"),
      ThreadId.make("w2"),
    ]);
    expect(groups.get("thread-b")?.map((entry) => entry.workerThreadId)).toEqual([
      ThreadId.make("w3"),
    ]);
    expect(groups.has("thread-c")).toBe(false);
  });

  it("keeps only workers no ticket owns as direct workers", () => {
    const tickets = [ticket({ id: "a", number: 1, status: "running" })];
    const direct = directBotWorkers(
      [
        worker("w1", "running", "thread-a"),
        worker("w2", "running", null),
        worker("w3", "running", "thread-unknown"),
      ],
      tickets,
    );
    expect(direct.map((entry) => entry.workerThreadId)).toEqual([
      ThreadId.make("w2"),
      ThreadId.make("w3"),
    ]);
  });

  it("counts only switched-on triggers", () => {
    expect(countEnabledBotTriggers([trigger("a", true), trigger("b", false)])).toBe(1);
    expect(countEnabledBotTriggers([])).toBe(0);
  });

  it("counts workers that are running or waiting on a person", () => {
    expect(
      countActiveBotWorkers([
        worker("w1", "running"),
        worker("w2", "waiting_approval"),
        worker("w3", "completed"),
        worker("w4", "failed"),
        worker("w5", "cancelled"),
      ]),
    ).toBe(2);
    expect(countActiveBotWorkers([])).toBe(0);
  });
});

describe("bot row subtitle", () => {
  it("puts the most urgent fact first", () => {
    expect(
      botRowSubtitle({
        needsInputTicketCount: 2,
        runningTicketCount: 3,
        activeWorkerCount: 4,
        description: "Chief of staff",
      }),
    ).toBe("2 need input");
    expect(
      botRowSubtitle({
        needsInputTicketCount: 1,
        runningTicketCount: 3,
        activeWorkerCount: 4,
        description: "Chief of staff",
      }),
    ).toBe("1 needs input");
    expect(
      botRowSubtitle({
        needsInputTicketCount: 0,
        runningTicketCount: 3,
        activeWorkerCount: 4,
        description: "Chief of staff",
      }),
    ).toBe("3 tickets running");
    expect(
      botRowSubtitle({
        needsInputTicketCount: 0,
        runningTicketCount: 0,
        activeWorkerCount: 1,
        description: "Chief of staff",
      }),
    ).toBe("1 worker running");
    expect(
      botRowSubtitle({
        needsInputTicketCount: 0,
        runningTicketCount: 0,
        activeWorkerCount: 0,
        description: "  Chief of staff  ",
      }),
    ).toBe("Chief of staff");
    expect(
      botRowSubtitle({
        needsInputTicketCount: 0,
        runningTicketCount: 0,
        activeWorkerCount: 0,
        description: "   ",
      }),
    ).toBeNull();
  });
});
