import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export const ensureBotLoopsSchema = Effect.fn("BotLoops.ensureSchema")(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE IF NOT EXISTS bot_triggers (
      id TEXT PRIMARY KEY,
      bot_id TEXT NOT NULL,
      name TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('interval', 'fixed_time', 'webhook', 'worker_milestone')),
      enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
      prompt TEXT NOT NULL,
      preflight_command TEXT,
      every_minutes INTEGER,
      time_of_day TEXT,
      weekdays_json TEXT NOT NULL DEFAULT '[]',
      webhook_key TEXT,
      cooldown_seconds INTEGER NOT NULL DEFAULT 0,
      last_triggered_at TEXT,
      next_run_at TEXT,
      consecutive_failures INTEGER NOT NULL DEFAULT 0,
      paused_reason TEXT,
      paused_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;
  const triggerColumns = yield* sql<{ readonly name: string }>`PRAGMA table_info(bot_triggers)`;
  if (!triggerColumns.some((column) => column.name === "preflight_command")) {
    yield* sql`ALTER TABLE bot_triggers ADD COLUMN preflight_command TEXT`;
  }
  if (!triggerColumns.some((column) => column.name === "consecutive_failures")) {
    yield* sql`ALTER TABLE bot_triggers ADD COLUMN consecutive_failures INTEGER NOT NULL DEFAULT 0`;
  }
  if (!triggerColumns.some((column) => column.name === "paused_reason")) {
    yield* sql`ALTER TABLE bot_triggers ADD COLUMN paused_reason TEXT`;
  }
  if (!triggerColumns.some((column) => column.name === "paused_at")) {
    yield* sql`ALTER TABLE bot_triggers ADD COLUMN paused_at TEXT`;
  }
  yield* sql`
    CREATE INDEX IF NOT EXISTS bot_triggers_bot_enabled
    ON bot_triggers(bot_id, enabled)
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS bot_triggers_enabled_next_run
    ON bot_triggers(enabled, next_run_at)
  `;
  yield* sql`
    CREATE UNIQUE INDEX IF NOT EXISTS bot_triggers_webhook_key
    ON bot_triggers(webhook_key)
    WHERE webhook_key IS NOT NULL
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS bot_tracked_workers (
      bot_id TEXT NOT NULL,
      worker_thread_id TEXT NOT NULL,
      project_id TEXT,
      purpose TEXT NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('running', 'waiting_approval', 'completed', 'failed', 'cancelled')),
      callback_delivered_at TEXT,
      last_summary TEXT,
      owner_thread_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (bot_id, worker_thread_id)
    )
  `;
  const workerColumns = yield* sql<{ readonly name: string }>`
    PRAGMA table_info(bot_tracked_workers)
  `;
  if (!workerColumns.some((column) => column.name === "owner_thread_id")) {
    yield* sql`ALTER TABLE bot_tracked_workers ADD COLUMN owner_thread_id TEXT`;
  }
  yield* sql`
    CREATE INDEX IF NOT EXISTS bot_tracked_workers_thread
    ON bot_tracked_workers(worker_thread_id)
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS bot_loop_runs (
      id TEXT PRIMARY KEY,
      bot_id TEXT NOT NULL,
      trigger_id TEXT,
      worker_thread_id TEXT,
      status TEXT NOT NULL CHECK (status IN ('started', 'completed', 'failed', 'skipped_noop', 'skipped_cooldown', 'skipped_budget')),
      summary TEXT,
      notified_user INTEGER NOT NULL DEFAULT 0 CHECK (notified_user IN (0, 1)),
      started_at TEXT NOT NULL,
      finished_at TEXT
    )
  `;
  const loopRunsDdl = yield* sql<{ readonly sql: string | null }>`
    SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'bot_loop_runs'
  `;
  const existingLoopRunsSql = loopRunsDdl[0]?.sql ?? "";
  if (existingLoopRunsSql.length > 0 && !existingLoopRunsSql.includes("'skipped_noop'")) {
    yield* sql.withTransaction(
      Effect.gen(function* () {
        yield* sql`
          CREATE TABLE bot_loop_runs_v2 (
            id TEXT PRIMARY KEY,
            bot_id TEXT NOT NULL,
            trigger_id TEXT,
            worker_thread_id TEXT,
            status TEXT NOT NULL CHECK (status IN ('started', 'completed', 'failed', 'skipped_noop', 'skipped_cooldown', 'skipped_budget')),
            summary TEXT,
            notified_user INTEGER NOT NULL DEFAULT 0 CHECK (notified_user IN (0, 1)),
            started_at TEXT NOT NULL,
            finished_at TEXT
          )
        `;
        yield* sql`
          INSERT INTO bot_loop_runs_v2 (
            id, bot_id, trigger_id, worker_thread_id, status, summary, notified_user, started_at,
            finished_at
          )
          SELECT
            id, bot_id, trigger_id, worker_thread_id, status, summary, notified_user, started_at,
            finished_at
          FROM bot_loop_runs
        `;
        yield* sql`DROP TABLE bot_loop_runs`;
        yield* sql`ALTER TABLE bot_loop_runs_v2 RENAME TO bot_loop_runs`;
      }),
    );
  }
  yield* sql`
    CREATE INDEX IF NOT EXISTS bot_loop_runs_bot_started
    ON bot_loop_runs(bot_id, started_at)
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS bot_loop_runs_worker_started
    ON bot_loop_runs(worker_thread_id, status, started_at)
    WHERE worker_thread_id IS NOT NULL
  `;
});
