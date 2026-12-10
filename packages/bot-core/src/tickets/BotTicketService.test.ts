import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, describe, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import type { BotId, BotSessionId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { BotTicketService, layer as botTicketLayer } from "./BotTicketService.ts";

const botA = "bot-a" as BotId;
const botB = "bot-b" as BotId;
const sessionA = "session-a" as BotSessionId;
const threadA = "thread-a" as ThreadId;
const threadB = "thread-b" as ThreadId;

const testLayer = () =>
  botTicketLayer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        NodeCrypto.layerSecureRandom,
        NodeSqliteClient.layer({ filename: ":memory:" }),
      ),
    ),
  );

const createTicket = (
  tickets: BotTicketService["Service"],
  input: {
    readonly botId?: BotId;
    readonly title: string;
    readonly threadId: ThreadId;
    readonly status?: "open" | "running" | "needs_input" | "done" | "failed" | "cancelled";
    readonly brief?: string;
  },
) =>
  tickets.createTicket({
    botId: input.botId ?? botA,
    title: input.title,
    ...(input.brief === undefined ? {} : { brief: input.brief }),
    ...(input.status === undefined ? {} : { status: input.status }),
    sessionId: sessionA,
    threadId: input.threadId,
  });

describe("BotTicketService", () => {
  it.effect("assigns per-bot sequential numbers starting at 1", () =>
    Effect.gen(function* () {
      const tickets = yield* BotTicketService;
      const first = yield* createTicket(tickets, { title: "First", threadId: threadA });
      const second = yield* createTicket(tickets, { title: "Second", threadId: threadB });
      assert.strictEqual(first.number, 1);
      assert.strictEqual(second.number, 2);
      assert.strictEqual(first.status, "open");
      assert.strictEqual(first.brief, "");
      assert.isFalse(first.unread);
      assert.isNull(first.closedAt);

      // Numbering is per bot, so another bot restarts at 1.
      const otherBot = yield* createTicket(tickets, {
        botId: botB,
        title: "Other bot first",
        threadId: "thread-other" as ThreadId,
      });
      assert.strictEqual(otherBot.number, 1);
    }).pipe(Effect.provide(testLayer())),
  );

  it.effect("lists active tickets before closed ones, newest first within each band", () =>
    Effect.gen(function* () {
      const tickets = yield* BotTicketService;
      const open = yield* createTicket(tickets, { title: "Open", threadId: threadA });
      const running = yield* createTicket(tickets, {
        title: "Running",
        threadId: threadB,
        status: "running",
      });
      const done = yield* createTicket(tickets, {
        title: "Done",
        threadId: "thread-c" as ThreadId,
        status: "done",
      });
      const needsInput = yield* createTicket(tickets, {
        title: "Needs input",
        threadId: "thread-d" as ThreadId,
        status: "needs_input",
      });

      const all = yield* tickets.listTickets({ botId: botA });
      assert.deepStrictEqual(
        all.map((ticket) => ticket.id),
        [needsInput.id, running.id, open.id, done.id],
      );

      const activeOnly = yield* tickets.listTickets({ botId: botA, includeClosed: false });
      assert.deepStrictEqual(
        activeOnly.map((ticket) => ticket.id),
        [needsInput.id, running.id, open.id],
      );

      const limited = yield* tickets.listTickets({ botId: botA, limit: 2 });
      assert.strictEqual(limited.length, 2);

      // Another bot's board stays empty.
      assert.deepStrictEqual(yield* tickets.listTickets({ botId: botB }), []);
    }).pipe(Effect.provide(testLayer())),
  );

  it.effect("looks tickets up by id, per-bot number, and owning thread", () =>
    Effect.gen(function* () {
      const tickets = yield* BotTicketService;
      const created = yield* createTicket(tickets, { title: "Lookup", threadId: threadA });

      const byId = yield* tickets.getTicket({ ticketId: created.id });
      assert.strictEqual(byId.id, created.id);

      const byNumber = yield* tickets.getTicketByNumber({ botId: botA, number: created.number });
      assert.strictEqual(byNumber.id, created.id);

      const byThread = yield* tickets.getTicketByThreadId({ threadId: threadA });
      assert.strictEqual(byThread.id, created.id);

      const missingNumber = yield* Effect.flip(
        tickets.getTicketByNumber({ botId: botA, number: 99 }),
      );
      assert.strictEqual(missingNumber._tag, "BotTicketNotFoundError");

      const wrongBotNumber = yield* Effect.flip(
        tickets.getTicketByNumber({ botId: botB, number: created.number }),
      );
      assert.strictEqual(wrongBotNumber._tag, "BotTicketNotFoundError");

      const missingThread = yield* Effect.flip(
        tickets.getTicketByThreadId({ threadId: "thread-missing" as ThreadId }),
      );
      assert.strictEqual(missingThread._tag, "BotTicketNotFoundError");
    }).pipe(Effect.provide(testLayer())),
  );

  it.effect("sets and clears closedAt across close and reopen transitions", () =>
    Effect.gen(function* () {
      const tickets = yield* BotTicketService;
      const created = yield* createTicket(tickets, { title: "Lifecycle", threadId: threadA });
      assert.isNull(created.closedAt);

      const running = yield* tickets.updateTicket({ ticketId: created.id, status: "running" });
      assert.isNull(running.closedAt);

      const done = yield* tickets.updateTicket({ ticketId: created.id, status: "done" });
      assert.isNotNull(done.closedAt);

      const reopened = yield* tickets.updateTicket({ ticketId: created.id, status: "open" });
      assert.isNull(reopened.closedAt);

      const failed = yield* tickets.updateTicket({ ticketId: created.id, status: "failed" });
      assert.isNotNull(failed.closedAt);

      const cancelled = yield* tickets.updateTicket({ ticketId: created.id, status: "cancelled" });
      assert.isNotNull(cancelled.closedAt);
    }).pipe(Effect.provide(testLayer())),
  );

  it.effect("auto-marks unread on needs_input/done/failed unless the caller overrides it", () =>
    Effect.gen(function* () {
      const tickets = yield* BotTicketService;
      const created = yield* createTicket(tickets, { title: "Unread", threadId: threadA });
      assert.isFalse(created.unread);

      const needsInput = yield* tickets.updateTicket({
        ticketId: created.id,
        status: "needs_input",
      });
      assert.isTrue(needsInput.unread);

      const read = yield* tickets.markTicketRead({ ticketId: created.id });
      assert.isFalse(read.unread);

      // Re-entering the same status is not a transition, so unread stays as it was.
      const sameStatus = yield* tickets.updateTicket({
        ticketId: created.id,
        status: "needs_input",
      });
      assert.isFalse(sameStatus.unread);

      const done = yield* tickets.updateTicket({ ticketId: created.id, status: "done" });
      assert.isTrue(done.unread);

      const failedQuiet = yield* tickets.updateTicket({
        ticketId: created.id,
        status: "failed",
        unread: false,
      });
      assert.isFalse(failedQuiet.unread);

      // Running is not an unread-on-entry status.
      const running = yield* tickets.updateTicket({ ticketId: created.id, status: "running" });
      assert.isFalse(running.unread);
    }).pipe(Effect.provide(testLayer())),
  );

  it.effect("updates title and summary without disturbing status or unread", () =>
    Effect.gen(function* () {
      const tickets = yield* BotTicketService;
      const created = yield* createTicket(tickets, {
        title: "Original",
        threadId: threadA,
        status: "running",
      });

      const updated = yield* tickets.updateTicket({
        ticketId: created.id,
        title: "Renamed",
        summary: "Shipped the model sync.",
      });
      assert.strictEqual(updated.title, "Renamed");
      assert.strictEqual(updated.summary, "Shipped the model sync.");
      assert.strictEqual(updated.status, "running");
      assert.isFalse(updated.unread);

      const cleared = yield* tickets.updateTicket({ ticketId: created.id, summary: null });
      assert.isNull(cleared.summary);
    }).pipe(Effect.provide(testLayer())),
  );

  it.effect("rejects blank titles and unknown tickets", () =>
    Effect.gen(function* () {
      const tickets = yield* BotTicketService;
      const blank = yield* Effect.flip(
        tickets.createTicket({
          botId: botA,
          title: "   ",
          sessionId: sessionA,
          threadId: threadA,
        }),
      );
      assert.strictEqual(blank._tag, "BotTicketValidationError");

      const missing = yield* Effect.flip(
        tickets.updateTicket({
          ticketId: "ticket-missing" as never,
          status: "done",
        }),
      );
      assert.strictEqual(missing._tag, "BotTicketNotFoundError");
    }).pipe(Effect.provide(testLayer())),
  );

  it.effect("enforces one ticket per thread", () =>
    Effect.gen(function* () {
      const tickets = yield* BotTicketService;
      yield* createTicket(tickets, { title: "First", threadId: threadA });
      const duplicate = yield* Effect.flip(
        createTicket(tickets, { title: "Second", threadId: threadA }),
      );
      assert.strictEqual(duplicate._tag, "BotTicketStorageError");
    }).pipe(Effect.provide(testLayer())),
  );
});
