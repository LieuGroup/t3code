import {
  BotTicket,
  BotTicketId,
  type BotSessionId,
  type BotTicketStatus,
  type BotId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlError from "effect/sql/SqlError";

import { ensureBotTicketsSchema } from "./schema.ts";

export class BotTicketStorageError extends Schema.TaggedError<BotTicketStorageError>()(
  "BotTicketStorageError",
  {
    operation: Schema.String,
    entityId: Schema.NullOr(Schema.String),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Bot ticket storage failed during ${this.operation}.`;
  }
}

export class BotTicketNotFoundError extends Schema.TaggedError<BotTicketNotFoundError>()(
  "BotTicketNotFoundError",
  {
    entityKind: Schema.String,
    entityId: Schema.String,
  },
) {
  override get message(): string {
    return `The bot ticket ${this.entityKind} does not exist.`;
  }
}

export class BotTicketValidationError extends Schema.TaggedError<BotTicketValidationError>()(
  "BotTicketValidationError",
  {
    detail: Schema.String,
  },
) {
  override get message(): string {
    return this.detail;
  }
}

export type BotTicketError =
  | BotTicketStorageError
  | BotTicketNotFoundError
  | BotTicketValidationError;

export interface BotTicketCreateInput {
  readonly botId: BotId;
  readonly title: string;
  readonly brief?: string | undefined;
  readonly status?: BotTicketStatus | undefined;
  readonly sessionId: BotSessionId;
  readonly threadId: ThreadId;
  readonly parentThreadId?: ThreadId | null | undefined;
  readonly summary?: string | null | undefined;
}

export interface BotTicketListInput {
  readonly botId?: BotId | undefined;
  readonly includeClosed?: boolean | undefined;
  readonly limit?: number | undefined;
}

export interface BotTicketUpdateInput {
  readonly ticketId: BotTicketId;
  readonly title?: string | undefined;
  readonly status?: BotTicketStatus | undefined;
  readonly summary?: string | null | undefined;
  readonly unread?: boolean | undefined;
}

export class BotTicketService extends Context.Service<
  BotTicketService,
  {
    readonly createTicket: (
      input: BotTicketCreateInput,
    ) => Effect.Effect<BotTicket, BotTicketError>;
    readonly listTickets: (
      input: BotTicketListInput,
    ) => Effect.Effect<ReadonlyArray<BotTicket>, BotTicketError>;
    readonly getTicket: (input: {
      readonly ticketId: BotTicketId;
    }) => Effect.Effect<BotTicket, BotTicketError>;
    readonly getTicketByNumber: (input: {
      readonly botId: BotId;
      readonly number: number;
    }) => Effect.Effect<BotTicket, BotTicketError>;
    readonly getTicketByThreadId: (input: {
      readonly threadId: ThreadId;
    }) => Effect.Effect<BotTicket, BotTicketError>;
    readonly updateTicket: (
      input: BotTicketUpdateInput,
    ) => Effect.Effect<BotTicket, BotTicketError>;
    readonly markTicketRead: (input: {
      readonly ticketId: BotTicketId;
    }) => Effect.Effect<BotTicket, BotTicketError>;
  }
>()("@t3tools/bot-core/tickets/BotTicketService") {}

/** Default page size for ticket boards; keeps the Main ambient block small. */
export const BOT_TICKET_LIST_DEFAULT_LIMIT = 50;

const CLOSED_TICKET_STATUSES: ReadonlyArray<BotTicketStatus> = ["done", "failed", "cancelled"];
/** Statuses that flip a ticket to unread when entered, so the user notices the outcome. */
const UNREAD_ON_ENTRY_STATUSES: ReadonlyArray<BotTicketStatus> = ["needs_input", "done", "failed"];

interface BotTicketRow {
  readonly id: string;
  readonly bot_id: string;
  readonly number: number;
  readonly title: string;
  readonly brief: string;
  readonly status: string;
  readonly session_id: string;
  readonly thread_id: string;
  readonly parent_thread_id: string | null;
  readonly summary: string | null;
  readonly unread: number;
  readonly created_at: string;
  readonly updated_at: string;
  readonly closed_at: string | null;
}

const decodeBotTicket = Schema.decodeUnknownEffect(BotTicket);

const decodeTicketRow = Effect.fnUntraced(function* (row: BotTicketRow) {
  return yield* decodeBotTicket({
    id: row.id,
    botId: row.bot_id,
    number: row.number,
    title: row.title,
    brief: row.brief,
    status: row.status,
    sessionId: row.session_id,
    threadId: row.thread_id,
    parentThreadId: row.parent_thread_id,
    summary: row.summary,
    unread: row.unread === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    closedAt: row.closed_at,
  });
});

const mapStorageErrors =
  (operation: string, entityId: string | null) =>
  <A, R>(
    effect: Effect.Effect<A, BotTicketError | SqlError.SqlError | Schema.SchemaError, R>,
  ): Effect.Effect<A, BotTicketError, R> =>
    Effect.catchIf(
      effect,
      (cause): cause is SqlError.SqlError | Schema.SchemaError =>
        SqlError.isSqlError(cause) || Schema.isSchemaError(cause),
      (cause) => Effect.fail(new BotTicketStorageError({ operation, entityId, cause })),
    );

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;
  yield* ensureBotTicketsSchema();

  const nowIso = Effect.fnUntraced(function* () {
    return DateTime.formatIso(yield* DateTime.now);
  });

  const requireTicketRow = Effect.fnUntraced(function* (ticketId: BotTicketId) {
    const rows = yield* sql<BotTicketRow>`
      SELECT * FROM bot_tickets WHERE id = ${ticketId} LIMIT 1
    `;
    const row = rows[0];
    if (row === undefined) {
      return yield* new BotTicketNotFoundError({ entityKind: "ticket", entityId: ticketId });
    }
    return row;
  });

  const createTicket: BotTicketService["Service"]["createTicket"] = Effect.fn(
    "BotTicketService.createTicket",
  )(
    function* (input: BotTicketCreateInput) {
      const title = input.title.trim();
      if (title.length === 0) {
        return yield* new BotTicketValidationError({ detail: "A ticket needs a title." });
      }
      const status = input.status ?? "open";
      const now = yield* nowIso();
      const id = BotTicketId.make(yield* random.uuidV4());
      return yield* sql.withTransaction(
        Effect.gen(function* () {
          // Number assignment is per bot and must stay gap-free under concurrent creates.
          const numberRows = yield* sql<{ readonly next_number: number }>`
            SELECT COALESCE(MAX(number), 0) + 1 AS next_number
            FROM bot_tickets
            WHERE bot_id = ${input.botId}
          `;
          const number = numberRows[0]?.next_number ?? 1;
          const row: BotTicketRow = {
            id,
            bot_id: input.botId,
            number,
            title,
            brief: input.brief ?? "",
            status,
            session_id: input.sessionId,
            thread_id: input.threadId,
            parent_thread_id: input.parentThreadId ?? null,
            summary: input.summary ?? null,
            unread: 0,
            created_at: now,
            updated_at: now,
            closed_at: CLOSED_TICKET_STATUSES.includes(status) ? now : null,
          };
          yield* sql`
            INSERT INTO bot_tickets (
              id, bot_id, number, title, brief, status, session_id, thread_id, parent_thread_id,
              summary, unread, created_at, updated_at, closed_at
            ) VALUES (
              ${row.id}, ${row.bot_id}, ${row.number}, ${row.title}, ${row.brief}, ${row.status},
              ${row.session_id}, ${row.thread_id}, ${row.parent_thread_id}, ${row.summary},
              ${row.unread}, ${row.created_at}, ${row.updated_at}, ${row.closed_at}
            )
          `;
          return yield* decodeTicketRow(row);
        }),
      );
    },
    (effect, input) => effect.pipe(mapStorageErrors("createTicket", input.botId)),
  );

  const listTickets: BotTicketService["Service"]["listTickets"] = Effect.fn(
    "BotTicketService.listTickets",
  )(
    function* (input: BotTicketListInput) {
      const limit = input.limit ?? BOT_TICKET_LIST_DEFAULT_LIMIT;
      const includeClosed = input.includeClosed ?? true;
      // Active work sorts first so a board never buries something that needs the user.
      const rows =
        input.botId === undefined
          ? includeClosed
            ? yield* sql<BotTicketRow>`
                SELECT * FROM bot_tickets
                ORDER BY CASE status
                    WHEN 'needs_input' THEN 0
                    WHEN 'running' THEN 1
                    WHEN 'open' THEN 2
                    WHEN 'done' THEN 3
                    WHEN 'failed' THEN 4
                    ELSE 5
                  END ASC,
                  updated_at DESC, number DESC
                LIMIT ${limit}
              `
            : yield* sql<BotTicketRow>`
                SELECT * FROM bot_tickets
                WHERE status IN ('needs_input', 'running', 'open')
                ORDER BY CASE status
                    WHEN 'needs_input' THEN 0
                    WHEN 'running' THEN 1
                    ELSE 2
                  END ASC,
                  updated_at DESC, number DESC
                LIMIT ${limit}
              `
          : includeClosed
            ? yield* sql<BotTicketRow>`
                SELECT * FROM bot_tickets
                WHERE bot_id = ${input.botId}
                ORDER BY CASE status
                    WHEN 'needs_input' THEN 0
                    WHEN 'running' THEN 1
                    WHEN 'open' THEN 2
                    WHEN 'done' THEN 3
                    WHEN 'failed' THEN 4
                    ELSE 5
                  END ASC,
                  updated_at DESC, number DESC
                LIMIT ${limit}
              `
            : yield* sql<BotTicketRow>`
                SELECT * FROM bot_tickets
                WHERE bot_id = ${input.botId}
                  AND status IN ('needs_input', 'running', 'open')
                ORDER BY CASE status
                    WHEN 'needs_input' THEN 0
                    WHEN 'running' THEN 1
                    ELSE 2
                  END ASC,
                  updated_at DESC, number DESC
                LIMIT ${limit}
              `;
      return yield* Effect.forEach(rows, (row) => decodeTicketRow(row));
    },
    mapStorageErrors("listTickets", null),
  );

  const getTicket: BotTicketService["Service"]["getTicket"] = Effect.fn(
    "BotTicketService.getTicket",
  )(
    function* (input: { readonly ticketId: BotTicketId }) {
      return yield* decodeTicketRow(yield* requireTicketRow(input.ticketId));
    },
    (effect, input) => effect.pipe(mapStorageErrors("getTicket", input.ticketId)),
  );

  const getTicketByNumber: BotTicketService["Service"]["getTicketByNumber"] = Effect.fn(
    "BotTicketService.getTicketByNumber",
  )(
    function* (input: { readonly botId: BotId; readonly number: number }) {
      const rows = yield* sql<BotTicketRow>`
        SELECT * FROM bot_tickets
        WHERE bot_id = ${input.botId} AND number = ${input.number}
        LIMIT 1
      `;
      const row = rows[0];
      if (row === undefined) {
        return yield* new BotTicketNotFoundError({
          entityKind: "number",
          entityId: `#${input.number}`,
        });
      }
      return yield* decodeTicketRow(row);
    },
    (effect, input) => effect.pipe(mapStorageErrors("getTicketByNumber", input.botId)),
  );

  const getTicketByThreadId: BotTicketService["Service"]["getTicketByThreadId"] = Effect.fn(
    "BotTicketService.getTicketByThreadId",
  )(
    function* (input: { readonly threadId: ThreadId }) {
      const rows = yield* sql<BotTicketRow>`
        SELECT * FROM bot_tickets WHERE thread_id = ${input.threadId} LIMIT 1
      `;
      const row = rows[0];
      if (row === undefined) {
        return yield* new BotTicketNotFoundError({
          entityKind: "thread",
          entityId: input.threadId,
        });
      }
      return yield* decodeTicketRow(row);
    },
    (effect, input) => effect.pipe(mapStorageErrors("getTicketByThreadId", input.threadId)),
  );

  const updateTicket: BotTicketService["Service"]["updateTicket"] = Effect.fn(
    "BotTicketService.updateTicket",
  )(
    function* (input: BotTicketUpdateInput) {
      const row = yield* requireTicketRow(input.ticketId);
      const now = yield* nowIso();
      const currentStatus = row.status as BotTicketStatus;
      const nextStatus = input.status ?? currentStatus;
      const statusChanged = input.status !== undefined && input.status !== currentStatus;
      const closing = CLOSED_TICKET_STATUSES.includes(nextStatus);
      const closedAt = closing ? (row.closed_at ?? now) : null;
      const autoUnread = statusChanged && UNREAD_ON_ENTRY_STATUSES.includes(nextStatus);
      const unread = input.unread ?? (autoUnread ? true : row.unread === 1);
      const title = input.title === undefined ? row.title : input.title.trim();
      if (title.length === 0) {
        return yield* new BotTicketValidationError({ detail: "A ticket needs a title." });
      }
      const summary = input.summary === undefined ? row.summary : input.summary;
      yield* sql`
        UPDATE bot_tickets
        SET title = ${title}, status = ${nextStatus}, summary = ${summary},
            unread = ${unread ? 1 : 0}, closed_at = ${closedAt}, updated_at = ${now}
        WHERE id = ${input.ticketId}
      `;
      return yield* decodeTicketRow({
        ...row,
        title,
        status: nextStatus,
        summary,
        unread: unread ? 1 : 0,
        closed_at: closedAt,
        updated_at: now,
      });
    },
    (effect, input) => effect.pipe(mapStorageErrors("updateTicket", input.ticketId)),
  );

  const markTicketRead: BotTicketService["Service"]["markTicketRead"] = Effect.fn(
    "BotTicketService.markTicketRead",
  )(
    function* (input: { readonly ticketId: BotTicketId }) {
      const row = yield* requireTicketRow(input.ticketId);
      if (row.unread === 0) return yield* decodeTicketRow(row);
      yield* sql`
        UPDATE bot_tickets SET unread = 0 WHERE id = ${input.ticketId}
      `;
      return yield* decodeTicketRow({ ...row, unread: 0 });
    },
    (effect, input) => effect.pipe(mapStorageErrors("markTicketRead", input.ticketId)),
  );

  return BotTicketService.of({
    createTicket,
    listTickets,
    getTicket,
    getTicketByNumber,
    getTicketByThreadId,
    updateTicket,
    markTicketRead,
  });
});

export const layer = Layer.effect(BotTicketService, make);
