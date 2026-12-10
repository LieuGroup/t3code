import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export const ensureBotTicketsSchema = Effect.fn("BotTickets.ensureSchema")(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE IF NOT EXISTS bot_tickets (
      id TEXT PRIMARY KEY,
      bot_id TEXT NOT NULL,
      number INTEGER NOT NULL,
      title TEXT NOT NULL,
      brief TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL CHECK (status IN ('open', 'running', 'needs_input', 'done', 'failed', 'cancelled')),
      session_id TEXT NOT NULL,
      thread_id TEXT NOT NULL,
      parent_thread_id TEXT,
      summary TEXT,
      unread INTEGER NOT NULL DEFAULT 0 CHECK (unread IN (0, 1)),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      closed_at TEXT
    )
  `;
  // Per-bot ticket numbers are user-facing (`#1`, `#2`, ...) and must never collide.
  yield* sql`
    CREATE UNIQUE INDEX IF NOT EXISTS bot_tickets_bot_number
    ON bot_tickets(bot_id, number)
  `;
  // One ticket per execution thread: the thread is the ticket's workspace.
  yield* sql`
    CREATE UNIQUE INDEX IF NOT EXISTS bot_tickets_thread
    ON bot_tickets(thread_id)
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS bot_tickets_bot_status_updated
    ON bot_tickets(bot_id, status, updated_at DESC)
  `;
});
