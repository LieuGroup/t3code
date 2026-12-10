// @effect-diagnostics nodeBuiltinImport:off -- tests create isolated temporary SQLite files for schema migration coverage.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, describe, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { BOT_TRIGGER_MAX_CONSECUTIVE_FAILURES } from "@t3tools/contracts";
import type { BotId, ProjectId, ThreadId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import {
  BOT_MAX_ACTIVE_TRACKED_WORKERS,
  BOT_MIN_TRIGGER_INTERVAL_MINUTES,
  computeNextTriggerRunAt,
  layer as botLoopLayer,
  BotLoopService,
} from "./BotLoopService.ts";

const botA = "bot-a" as BotId;
const botB = "bot-b" as BotId;
const projectA = "project-a" as ProjectId;
const threadA = "thread-a" as ThreadId;

// 2026-01-05 is a Monday (getUTCDay() === 1).
const monday = "2026-01-05T09:00:00.000Z";

const testLayer = () =>
  botLoopLayer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        NodeCrypto.layerSecureRandom,
        NodeSqliteClient.layer({ filename: ":memory:" }),
      ),
    ),
  );

describe("computeNextTriggerRunAt", () => {
  it("advances interval triggers by everyMinutes", () => {
    assert.strictEqual(
      computeNextTriggerRunAt({ kind: "interval", everyMinutes: 30, fromIso: monday }),
      "2026-01-05T09:30:00.000Z",
    );
    assert.isNull(
      computeNextTriggerRunAt({ kind: "interval", everyMinutes: null, fromIso: monday }),
    );
  });

  it("schedules fixed_time triggers in UTC with an optional weekday filter", () => {
    assert.strictEqual(
      computeNextTriggerRunAt({ kind: "fixed_time", timeOfDay: "10:30", fromIso: monday }),
      "2026-01-05T10:30:00.000Z",
    );
    assert.strictEqual(
      computeNextTriggerRunAt({
        kind: "fixed_time",
        timeOfDay: "10:30",
        fromIso: "2026-01-05T10:30:00.000Z",
      }),
      "2026-01-06T10:30:00.000Z",
    );
    // Monday 09:00 with weekends only (0 = Sunday, 6 = Saturday) lands on Saturday.
    assert.strictEqual(
      computeNextTriggerRunAt({
        kind: "fixed_time",
        timeOfDay: "08:00",
        weekdays: [0, 6],
        fromIso: monday,
      }),
      "2026-01-10T08:00:00.000Z",
    );
    assert.isNull(
      computeNextTriggerRunAt({ kind: "fixed_time", timeOfDay: "25:00", fromIso: monday }),
    );
    assert.isNull(computeNextTriggerRunAt({ kind: "webhook", fromIso: monday }));
    assert.isNull(computeNextTriggerRunAt({ kind: "worker_milestone", fromIso: monday }));
  });
});

describe("BotLoopService", () => {
  it.effect("validates kind-specific fields and supports trigger CRUD", () =>
    Effect.gen(function* () {
      const loops = yield* BotLoopService;

      const missingInterval = yield* Effect.flip(
        loops.createTrigger({
          botId: botA,
          name: "standup",
          kind: "interval",
          prompt: "run standup",
        }),
      );
      assert.strictEqual(missingInterval._tag, "BotLoopValidationError");

      const badTime = yield* Effect.flip(
        loops.createTrigger({
          botId: botA,
          name: "daily",
          kind: "fixed_time",
          prompt: "digest",
          timeOfDay: "9am",
        }),
      );
      assert.strictEqual(badTime._tag, "BotLoopValidationError");

      const missingKey = yield* Effect.flip(
        loops.createTrigger({
          botId: botA,
          name: "hook",
          kind: "webhook",
          prompt: "react",
        }),
      );
      assert.strictEqual(missingKey._tag, "BotLoopValidationError");

      const trigger = yield* loops.createTrigger({
        botId: botA,
        name: "standup",
        kind: "interval",
        prompt: "run standup",
        everyMinutes: 45,
        cooldownSeconds: 60,
      });
      assert.strictEqual(trigger.botId, botA);
      assert.isTrue(trigger.enabled);
      assert.isNotNull(trigger.nextRunAt);
      assert.strictEqual(trigger.cooldownSeconds, 60);

      yield* loops.createTrigger({
        botId: botB,
        name: "other bot",
        kind: "worker_milestone",
        prompt: "watch workers",
      });
      const listA = yield* loops.listTriggers({ botId: botA });
      assert.strictEqual(listA.triggers.length, 1);
      const listAll = yield* loops.listTriggers({});
      assert.strictEqual(listAll.triggers.length, 2);

      const disabled = yield* loops.updateTrigger({ triggerId: trigger.id, enabled: false });
      assert.isFalse(disabled.enabled);
      assert.isNull(disabled.nextRunAt);
      const reenabled = yield* loops.updateTrigger({ triggerId: trigger.id, enabled: true });
      assert.isNotNull(reenabled.nextRunAt);
      const renamed = yield* loops.updateTrigger({ triggerId: trigger.id, name: "standup v2" });
      assert.strictEqual(renamed.name, "standup v2");

      const updateMissing = yield* Effect.flip(
        loops.updateTrigger({ triggerId: trigger.id, everyMinutes: null }),
      );
      assert.strictEqual(updateMissing._tag, "BotLoopValidationError");

      yield* loops.deleteTrigger({ triggerId: trigger.id });
      const afterDelete = yield* loops.listTriggers({ botId: botA });
      assert.strictEqual(afterDelete.triggers.length, 0);
      const deleteMissing = yield* Effect.flip(loops.deleteTrigger({ triggerId: trigger.id }));
      assert.strictEqual(deleteMissing._tag, "BotLoopNotFoundError");
    }).pipe(Effect.provide(testLayer())),
  );

  it.effect("claims due triggers with cooldown and daily budget enforcement", () =>
    Effect.gen(function* () {
      const loops = yield* BotLoopService;
      const trigger = yield* loops.createTrigger({
        botId: botA,
        name: "standup",
        kind: "interval",
        prompt: "run standup",
        everyMinutes: 5,
        cooldownSeconds: 3600,
      });
      const firstDueAt = trigger.nextRunAt;
      assert.isNotNull(firstDueAt);

      const firstClaim = yield* loops.claimDueTriggers({
        nowIso: firstDueAt ?? monday,
        maxRunsPerDayByBot: () => 10,
      });
      assert.strictEqual(firstClaim.length, 1);
      assert.strictEqual(firstClaim[0]?.run.status, "started");
      assert.strictEqual(firstClaim[0]?.run.triggerId, trigger.id);
      assert.strictEqual(firstClaim[0]?.trigger.lastTriggeredAt, firstDueAt);

      // Due again at the next interval, but the one-hour cooldown blocks it.
      const cooldownDueAt = firstClaim[0]?.trigger.nextRunAt;
      assert.isNotNull(cooldownDueAt);
      const cooldownClaim = yield* loops.claimDueTriggers({
        nowIso: cooldownDueAt ?? monday,
        maxRunsPerDayByBot: () => 10,
      });
      assert.strictEqual(cooldownClaim.length, 0);
      const runsAfterCooldown = yield* loops.listLoopRuns({ botId: botA });
      assert.deepEqual(runsAfterCooldown.runs.map((run) => run.status).sort(), [
        "skipped_cooldown",
        "started",
      ]);
      const cooldownTrigger = (yield* loops.listTriggers({ botId: botA })).triggers[0];
      assert.isNotNull(cooldownTrigger?.nextRunAt);
      assert.notStrictEqual(cooldownTrigger?.nextRunAt, cooldownDueAt);

      // A second bot with a daily budget of one skips its second due run.
      const budgetTrigger = yield* loops.createTrigger({
        botId: botB,
        name: "budgeted",
        kind: "interval",
        prompt: "spend carefully",
        everyMinutes: 5,
      });
      const budgetFirstDue = budgetTrigger.nextRunAt ?? monday;
      const budgetFirst = yield* loops.claimDueTriggers({
        nowIso: budgetFirstDue,
        maxRunsPerDayByBot: () => 1,
      });
      assert.strictEqual(budgetFirst.length, 1);
      const budgetSecondDue =
        (yield* loops.listTriggers({ botId: botB })).triggers[0]?.nextRunAt ?? monday;
      const budgetSecond = yield* loops.claimDueTriggers({
        nowIso: budgetSecondDue,
        maxRunsPerDayByBot: () => 1,
      });
      assert.strictEqual(budgetSecond.length, 0);
      const budgetRuns = yield* loops.listLoopRuns({ botId: botB });
      assert.deepEqual(budgetRuns.runs.map((run) => run.status).sort(), [
        "skipped_budget",
        "started",
      ]);
    }).pipe(Effect.provide(testLayer())),
  );

  it.effect("fires webhook triggers once per key with cooldown, budget, and disabled states", () =>
    Effect.gen(function* () {
      const loops = yield* BotLoopService;
      const trigger = yield* loops.createTrigger({
        botId: botA,
        name: "hook",
        kind: "webhook",
        prompt: "react",
        webhookKey: "hook-key-1",
        cooldownSeconds: 600,
      });

      const duplicateKey = yield* Effect.flip(
        loops.createTrigger({
          botId: botA,
          name: "hook clone",
          kind: "webhook",
          prompt: "react again",
          webhookKey: "hook-key-1",
        }),
      );
      assert.strictEqual(duplicateKey._tag, "BotLoopStorageError");

      const started = yield* loops.triggerWebhook({
        webhookKey: "hook-key-1",
        nowIso: monday,
        maxRunsPerDay: 10,
      });
      assert.strictEqual(started.status, "started");
      assert.strictEqual(started.run?.status, "started");
      assert.strictEqual(started.trigger.lastTriggeredAt, monday);

      const cooledDown = yield* loops.triggerWebhook({
        webhookKey: "hook-key-1",
        nowIso: "2026-01-05T09:05:00.000Z",
        maxRunsPerDay: 10,
      });
      assert.strictEqual(cooledDown.status, "skipped_cooldown");
      assert.strictEqual(cooledDown.run?.status, "skipped_cooldown");

      const overBudget = yield* loops.triggerWebhook({
        webhookKey: "hook-key-1",
        nowIso: "2026-01-05T10:30:00.000Z",
        maxRunsPerDay: 1,
      });
      assert.strictEqual(overBudget.status, "skipped_budget");

      yield* loops.updateTrigger({ triggerId: trigger.id, enabled: false });
      const disabled = yield* loops.triggerWebhook({
        webhookKey: "hook-key-1",
        nowIso: "2026-01-05T11:00:00.000Z",
        maxRunsPerDay: 10,
      });
      assert.strictEqual(disabled.status, "disabled");
      assert.isNull(disabled.run);

      const missing = yield* Effect.flip(
        loops.triggerWebhook({
          webhookKey: "unknown-key",
          nowIso: monday,
          maxRunsPerDay: 10,
        }),
      );
      assert.strictEqual(missing._tag, "BotLoopNotFoundError");
    }).pipe(Effect.provide(testLayer())),
  );

  it.effect("tracks workers and deduplicates terminal and approval callbacks", () =>
    Effect.gen(function* () {
      const loops = yield* BotLoopService;
      const workerA = yield* loops.trackWorkerThread({
        botId: botA,
        workerThreadId: threadA,
        projectId: projectA,
        purpose: "build feature x",
      });
      assert.strictEqual(workerA.state, "running");
      assert.isNull(workerA.callbackDeliveredAt);
      yield* loops.trackWorkerThread({
        botId: botB,
        workerThreadId: threadA,
        purpose: "same thread, other bot",
      });

      const active = yield* loops.listTrackedWorkers({ activeOnly: true });
      assert.strictEqual(active.length, 2);

      // Non-actionable milestone: state updates but no callbacks are delivered.
      const runningAgain = yield* loops.recordWorkerMilestone({
        workerThreadId: threadA,
        state: "running",
        summary: "still going",
        nowIso: monday,
      });
      assert.strictEqual(runningAgain.length, 0);

      const waiting = yield* loops.recordWorkerMilestone({
        workerThreadId: threadA,
        state: "waiting_approval",
        summary: "needs approval to deploy",
        nowIso: monday,
      });
      assert.strictEqual(waiting.length, 2);
      assert.strictEqual(waiting[0]?.callbackDeliveredAt, monday);

      // Duplicate approval milestone for the same state must not re-deliver.
      const waitingDupe = yield* loops.recordWorkerMilestone({
        workerThreadId: threadA,
        state: "waiting_approval",
        summary: "needs approval to deploy",
        nowIso: "2026-01-05T09:05:00.000Z",
      });
      assert.strictEqual(waitingDupe.length, 0);

      // A new terminal state is a fresh callback even after approval was delivered.
      const completed = yield* loops.recordWorkerMilestone({
        workerThreadId: threadA,
        state: "completed",
        summary: "shipped",
        nowIso: "2026-01-05T09:10:00.000Z",
      });
      assert.strictEqual(completed.length, 2);
      const completedDupe = yield* loops.recordWorkerMilestone({
        workerThreadId: threadA,
        state: "completed",
        summary: "shipped",
        nowIso: "2026-01-05T09:11:00.000Z",
      });
      assert.strictEqual(completedDupe.length, 0);

      const activeAfterDone = yield* loops.listTrackedWorkers({ activeOnly: true });
      assert.strictEqual(activeAfterDone.length, 0);
      const forBotA = yield* loops.listTrackedWorkers({ botId: botA });
      assert.strictEqual(forBotA.length, 1);
      assert.strictEqual(forBotA[0]?.state, "completed");
      assert.strictEqual(forBotA[0]?.lastSummary, "shipped");

      // Re-tracking the same thread resets it for a fresh run.
      const retracked = yield* loops.trackWorkerThread({
        botId: botA,
        workerThreadId: threadA,
        projectId: projectA,
        purpose: "build feature y",
      });
      assert.strictEqual(retracked.state, "running");
      assert.isNull(retracked.callbackDeliveredAt);
    }).pipe(Effect.provide(testLayer())),
  );

  it.effect("finishes loop runs and lists them newest first", () =>
    Effect.gen(function* () {
      const loops = yield* BotLoopService;
      const trigger = yield* loops.createTrigger({
        botId: botA,
        name: "standup",
        kind: "interval",
        prompt: "run standup",
        everyMinutes: 5,
      });
      const claimed = yield* loops.claimDueTriggers({
        nowIso: trigger.nextRunAt ?? monday,
        maxRunsPerDayByBot: () => 10,
      });
      const run = claimed[0]?.run;
      assert.isNotNull(run);
      if (run === undefined) return;

      const finished = yield* loops.finishLoopRun({
        runId: run.id,
        status: "completed",
        summary: "standup posted",
        notifiedUser: true,
        finishedAt: "2026-01-05T09:02:00.000Z",
      });
      assert.strictEqual(finished.status, "completed");
      assert.strictEqual(finished.summary, "standup posted");
      assert.isTrue(finished.notifiedUser);
      assert.strictEqual(finished.finishedAt, "2026-01-05T09:02:00.000Z");

      const runs = yield* loops.listLoopRuns({ botId: botA });
      assert.strictEqual(runs.runs.length, 1);
      assert.strictEqual(runs.runs[0]?.id, run.id);

      const missing = yield* Effect.flip(
        loops.finishLoopRun({
          runId: run.id.replace(/.$/, "z") as typeof run.id,
          status: "failed",
          summary: null,
          notifiedUser: false,
        }),
      );
      assert.strictEqual(missing._tag, "BotLoopNotFoundError");
    }).pipe(Effect.provide(testLayer())),
  );

  it.effect("enforces a minimum interval cadence on create and update", () =>
    Effect.gen(function* () {
      const loops = yield* BotLoopService;

      const tooFast = yield* Effect.flip(
        loops.createTrigger({
          botId: botA,
          name: "spam",
          kind: "interval",
          prompt: "spin",
          everyMinutes: 1,
        }),
      );
      assert.strictEqual(tooFast._tag, "BotLoopValidationError");

      const trigger = yield* loops.createTrigger({
        botId: botA,
        name: "steady",
        kind: "interval",
        prompt: "work",
        everyMinutes: BOT_MIN_TRIGGER_INTERVAL_MINUTES,
      });
      assert.strictEqual(trigger.everyMinutes, BOT_MIN_TRIGGER_INTERVAL_MINUTES);

      const updateTooFast = yield* Effect.flip(
        loops.updateTrigger({ triggerId: trigger.id, everyMinutes: 2 }),
      );
      assert.strictEqual(updateTooFast._tag, "BotLoopValidationError");

      const updated = yield* loops.updateTrigger({ triggerId: trigger.id, everyMinutes: 10 });
      assert.strictEqual(updated.everyMinutes, 10);
    }).pipe(Effect.provide(testLayer())),
  );

  it.effect("rejects bot self-referential and synthetic-bridge worker tracking", () =>
    Effect.gen(function* () {
      const loops = yield* BotLoopService;

      const botProject = yield* Effect.flip(
        loops.trackWorkerThread({
          botId: botA,
          workerThreadId: threadA,
          projectId: "project:bot:bot-a" as ProjectId,
          purpose: "self project",
        }),
      );
      assert.strictEqual(botProject._tag, "BotLoopValidationError");

      const bridgeThread = yield* Effect.flip(
        loops.trackWorkerThread({
          botId: botA,
          workerThreadId: "thread:bot-bridge:bot-a" as ThreadId,
          purpose: "bridge thread",
        }),
      );
      assert.strictEqual(bridgeThread._tag, "BotLoopValidationError");

      const selfTrack = yield* Effect.flip(
        loops.trackWorkerThread({
          botId: botA,
          workerThreadId: threadA,
          purpose: "self track",
          callerThreadId: threadA,
        }),
      );
      assert.strictEqual(selfTrack._tag, "BotLoopValidationError");

      const tracked = yield* loops.trackWorkerThread({
        botId: botA,
        workerThreadId: threadA,
        projectId: projectA,
        purpose: "real work",
        callerThreadId: "thread-main" as ThreadId,
      });
      assert.strictEqual(tracked.state, "running");
    }).pipe(Effect.provide(testLayer())),
  );

  it.effect("persists the dispatching thread as ownerThreadId and clears it on re-track", () =>
    Effect.gen(function* () {
      const loops = yield* BotLoopService;
      const ownerThreadId = "thread-ticket-12" as ThreadId;

      const tracked = yield* loops.trackWorkerThread({
        botId: botA,
        workerThreadId: threadA,
        projectId: projectA,
        purpose: "edit the repo for ticket 12",
        callerThreadId: ownerThreadId,
      });
      assert.strictEqual(tracked.ownerThreadId, ownerThreadId);

      // The owner survives a milestone update so wakeups keep routing to the ticket thread.
      yield* loops.recordWorkerMilestone({
        workerThreadId: threadA,
        state: "completed",
        summary: "shipped",
        nowIso: monday,
      });
      const afterMilestone = (yield* loops.listTrackedWorkers({ botId: botA }))[0];
      assert.strictEqual(afterMilestone?.ownerThreadId, ownerThreadId);

      // A dispatch without a caller thread records no owner, so wakeups fall back to Main.
      const retracked = yield* loops.trackWorkerThread({
        botId: botA,
        workerThreadId: threadA,
        purpose: "dispatched from an unknown caller",
      });
      assert.isNull(retracked.ownerThreadId);

      // A different owner replaces the previous one.
      const reowned = yield* loops.trackWorkerThread({
        botId: botA,
        workerThreadId: threadA,
        purpose: "now owned by ticket 13",
        callerThreadId: "thread-ticket-13" as ThreadId,
      });
      assert.strictEqual(reowned.ownerThreadId, "thread-ticket-13");
    }).pipe(Effect.provide(testLayer())),
  );

  it.effect("caps active tracked workers per bot while allowing re-tracks and completions", () =>
    Effect.gen(function* () {
      const loops = yield* BotLoopService;
      const workerId = (index: number) => `thread-worker-${index}` as ThreadId;

      for (let index = 0; index < BOT_MAX_ACTIVE_TRACKED_WORKERS; index += 1) {
        yield* loops.trackWorkerThread({
          botId: botA,
          workerThreadId: workerId(index),
          purpose: `job ${index}`,
        });
      }

      const overCap = yield* Effect.flip(
        loops.trackWorkerThread({
          botId: botA,
          workerThreadId: workerId(BOT_MAX_ACTIVE_TRACKED_WORKERS),
          purpose: "one too many",
        }),
      );
      assert.strictEqual(overCap._tag, "BotLoopValidationError");

      // The cap is per bot: another bot is unaffected.
      const otherBot = yield* loops.trackWorkerThread({
        botId: botB,
        workerThreadId: workerId(0),
        purpose: "other bot job",
      });
      assert.strictEqual(otherBot.state, "running");

      // Re-tracking an existing worker updates the row instead of inserting a new one.
      const retracked = yield* loops.trackWorkerThread({
        botId: botA,
        workerThreadId: workerId(0),
        purpose: "retracked job",
      });
      assert.strictEqual(retracked.purpose, "retracked job");

      // Completing a worker frees a slot for a fresh thread.
      yield* loops.recordWorkerMilestone({
        workerThreadId: workerId(1),
        state: "completed",
        summary: "done",
        nowIso: monday,
      });
      const afterCompletion = yield* loops.trackWorkerThread({
        botId: botA,
        workerThreadId: workerId(BOT_MAX_ACTIVE_TRACKED_WORKERS + 1),
        purpose: "freed slot",
      });
      assert.strictEqual(afterCompletion.state, "running");
    }).pipe(Effect.provide(testLayer())),
  );

  it.effect("skips due triggers while a loop run is in flight until the lease expires", () =>
    Effect.gen(function* () {
      const loops = yield* BotLoopService;
      const trigger = yield* loops.createTrigger({
        botId: botA,
        name: "standup",
        kind: "interval",
        prompt: "run standup",
        everyMinutes: 5,
      });
      const firstDueAt = trigger.nextRunAt ?? monday;

      const firstClaim = yield* loops.claimDueTriggers({
        nowIso: firstDueAt,
        maxRunsPerDayByBot: () => 10,
      });
      assert.strictEqual(firstClaim.length, 1);
      assert.strictEqual(firstClaim[0]?.run.status, "started");

      // The run never finished, so the next due tick is skipped as a single-flight guard.
      const nextDueAt = firstClaim[0]?.trigger.nextRunAt ?? monday;
      const blockedClaim = yield* loops.claimDueTriggers({
        nowIso: nextDueAt,
        maxRunsPerDayByBot: () => 10,
      });
      assert.strictEqual(blockedClaim.length, 0);
      const runsAfterBlock = yield* loops.listLoopRuns({ botId: botA });
      assert.deepEqual(runsAfterBlock.runs.map((run) => run.status).sort(), [
        "skipped_cooldown",
        "started",
      ]);

      // The skipped tick still advances next_run_at strictly past the claim time.
      const blockedTrigger = (yield* loops.listTriggers({ botId: botA })).triggers[0];
      assert.isNotNull(blockedTrigger?.nextRunAt);
      assert.isAbove(
        DateTime.toEpochMillis(DateTime.makeUnsafe(blockedTrigger?.nextRunAt ?? monday)),
        DateTime.toEpochMillis(DateTime.makeUnsafe(nextDueAt)),
      );

      // Once the in-flight run is older than the 30-minute lease, claiming resumes.
      const afterLeaseIso = DateTime.formatIso(
        DateTime.add(DateTime.makeUnsafe(firstDueAt), { minutes: 31 }),
      );
      const leaseClaim = yield* loops.claimDueTriggers({
        nowIso: afterLeaseIso,
        maxRunsPerDayByBot: () => 10,
      });
      assert.strictEqual(leaseClaim.length, 1);
      assert.strictEqual(leaseClaim[0]?.run.status, "started");
    }).pipe(Effect.provide(testLayer())),
  );

  it.effect("never plays catch-up after a long sleep, scheduling strictly from now", () =>
    Effect.gen(function* () {
      const loops = yield* BotLoopService;
      const trigger = yield* loops.createTrigger({
        botId: botA,
        name: "heartbeat",
        kind: "interval",
        prompt: "check in",
        everyMinutes: 15,
      });
      const firstDueAt = trigger.nextRunAt ?? monday;

      const firstClaim = yield* loops.claimDueTriggers({
        nowIso: firstDueAt,
        maxRunsPerDayByBot: () => 10,
      });
      assert.strictEqual(firstClaim.length, 1);
      const firstRun = firstClaim[0]?.run;
      assert.isNotNull(firstRun);
      if (firstRun === undefined) return;
      yield* loops.finishLoopRun({
        runId: firstRun.id,
        status: "completed",
        summary: "done",
        notifiedUser: false,
        finishedAt: firstDueAt,
      });

      // The laptop slept for two hours: eight 15-minute intervals elapsed, one run is claimed.
      const wakeIso = DateTime.formatIso(
        DateTime.add(DateTime.makeUnsafe(firstDueAt), { hours: 2 }),
      );
      const wakeClaim = yield* loops.claimDueTriggers({
        nowIso: wakeIso,
        maxRunsPerDayByBot: () => 10,
      });
      assert.strictEqual(wakeClaim.length, 1);
      assert.strictEqual(wakeClaim[0]?.run.startedAt, wakeIso);
      assert.strictEqual(
        wakeClaim[0]?.trigger.nextRunAt,
        DateTime.formatIso(DateTime.add(DateTime.makeUnsafe(wakeIso), { minutes: 15 })),
      );
    }).pipe(Effect.provide(testLayer())),
  );

  it.effect("runs triggers on demand with wrong-bot, single-flight, and budget guards", () =>
    Effect.gen(function* () {
      const loops = yield* BotLoopService;
      const trigger = yield* loops.createTrigger({
        botId: botA,
        name: "standup",
        kind: "interval",
        prompt: "run standup",
        everyMinutes: 30,
      });

      // A trigger owned by another bot is rejected the same as a missing one.
      const wrongBot = yield* Effect.flip(
        loops.runNow({ botId: botB, triggerId: trigger.id, nowIso: monday, maxRunsPerDay: 10 }),
      );
      assert.strictEqual(wrongBot._tag, "BotLoopNotFoundError");

      const started = yield* loops.runNow({
        botId: botA,
        triggerId: trigger.id,
        nowIso: monday,
        maxRunsPerDay: 10,
      });
      assert.strictEqual(started.status, "started");
      assert.strictEqual(started.run.status, "started");
      assert.strictEqual(started.run.triggerId, trigger.id);
      assert.strictEqual(started.trigger?.lastTriggeredAt, monday);
      const storedTrigger = (yield* loops.listTriggers({ botId: botA })).triggers[0];
      assert.strictEqual(storedTrigger?.lastTriggeredAt, monday);

      // The in-flight started run blocks a second manual run under the single-flight lease.
      const blocked = yield* loops.runNow({
        botId: botA,
        triggerId: trigger.id,
        nowIso: "2026-01-05T09:05:00.000Z",
        maxRunsPerDay: 10,
      });
      assert.strictEqual(blocked.status, "skipped_cooldown");
      assert.strictEqual(blocked.run.status, "skipped_cooldown");

      // Once the run finishes, manual runs resume, but the daily budget still applies.
      yield* loops.finishLoopRun({
        runId: started.run.id,
        status: "completed",
        summary: "done",
        notifiedUser: false,
        finishedAt: "2026-01-05T09:06:00.000Z",
      });
      const overBudget = yield* loops.runNow({
        botId: botA,
        triggerId: trigger.id,
        nowIso: "2026-01-05T09:10:00.000Z",
        maxRunsPerDay: 1,
      });
      assert.strictEqual(overBudget.status, "skipped_budget");
      assert.strictEqual(overBudget.run.status, "skipped_budget");

      // Manual runs without a trigger still record a run row.
      const freeform = yield* loops.runNow({ botId: botB, nowIso: monday, maxRunsPerDay: 10 });
      assert.strictEqual(freeform.status, "started");
      assert.isNull(freeform.trigger);
      assert.isNull(freeform.run.triggerId);

      const missing = yield* Effect.flip(
        loops.runNow({
          botId: botA,
          triggerId: trigger.id.replace(/.$/, "z") as typeof trigger.id,
          nowIso: monday,
          maxRunsPerDay: 10,
        }),
      );
      assert.strictEqual(missing._tag, "BotLoopNotFoundError");
    }).pipe(Effect.provide(testLayer())),
  );

  it.effect("skips webhook fires while a loop run is in flight", () =>
    Effect.gen(function* () {
      const loops = yield* BotLoopService;
      yield* loops.createTrigger({
        botId: botA,
        name: "hook",
        kind: "webhook",
        prompt: "react",
        webhookKey: "hook-single-flight",
      });

      const started = yield* loops.triggerWebhook({
        webhookKey: "hook-single-flight",
        nowIso: monday,
        maxRunsPerDay: 10,
      });
      assert.strictEqual(started.status, "started");
      const runId = started.run?.id;
      assert.isNotNull(runId);

      // No cooldown is configured; the in-flight started run is what blocks this fire.
      const blocked = yield* loops.triggerWebhook({
        webhookKey: "hook-single-flight",
        nowIso: "2026-01-05T09:05:00.000Z",
        maxRunsPerDay: 10,
      });
      assert.strictEqual(blocked.status, "skipped_cooldown");
      assert.strictEqual(blocked.run?.status, "skipped_cooldown");

      if (runId === undefined || runId === null) return;
      yield* loops.finishLoopRun({
        runId,
        status: "completed",
        summary: "reacted",
        notifiedUser: false,
        finishedAt: "2026-01-05T09:06:00.000Z",
      });
      const afterFinish = yield* loops.triggerWebhook({
        webhookKey: "hook-single-flight",
        nowIso: "2026-01-05T09:10:00.000Z",
        maxRunsPerDay: 10,
      });
      assert.strictEqual(afterFinish.status, "started");
    }).pipe(Effect.provide(testLayer())),
  );

  it.effect(
    "stores preflightCommand, binds routine worker threads, and excludes skipped_noop from daily budget",
    () =>
      Effect.gen(function* () {
        const loops = yield* BotLoopService;
        const created = yield* loops.createTrigger({
          botId: botA,
          name: "ci-watch",
          kind: "interval",
          prompt: "Inspect failures.",
          preflightCommand: "test -f alert.flag",
          everyMinutes: 15,
        });
        assert.strictEqual(created.preflightCommand, "test -f alert.flag");

        const updated = yield* loops.updateTrigger({
          triggerId: created.id,
          preflightCommand: "test -s queue.json",
        });
        assert.strictEqual(updated.preflightCommand, "test -s queue.json");

        // With daily cap = 1, a run finished as skipped_noop must not consume the LLM budget.
        const first = yield* loops.runNow({
          botId: botA,
          triggerId: created.id,
          nowIso: monday,
          maxRunsPerDay: 1,
        });
        assert.strictEqual(first.status, "started");
        const routineThreadId = "thread:routine-side-1" as ThreadId;
        const bound = yield* loops.setLoopRunWorkerThread({
          runId: first.run.id,
          workerThreadId: routineThreadId,
        });
        assert.strictEqual(bound.workerThreadId, routineThreadId);
        const foundActive = yield* loops.findActiveLoopRunByWorkerThread(routineThreadId);
        assert.strictEqual(foundActive?.id, first.run.id);

        yield* loops.finishLoopRun({
          runId: first.run.id,
          status: "skipped_noop",
          summary: "0-token preflight no-op",
          notifiedUser: false,
          finishedAt: "2026-01-05T09:00:02.000Z",
        });
        assert.isNull(yield* loops.findActiveLoopRunByWorkerThread(routineThreadId));

        const second = yield* loops.runNow({
          botId: botA,
          triggerId: created.id,
          nowIso: "2026-01-05T09:05:00.000Z",
          maxRunsPerDay: 1,
        });
        assert.strictEqual(second.status, "started");
      }).pipe(Effect.provide(testLayer())),
  );

  it.effect(
    "auto-pauses a trigger after three consecutive failures and re-enabling resets it",
    () =>
      Effect.gen(function* () {
        const loops = yield* BotLoopService;
        const trigger = yield* loops.createTrigger({
          botId: botA,
          name: "fragile-watch",
          kind: "interval",
          prompt: "Check a fragile system.",
          everyMinutes: 5,
        });

        for (let failure = 1; failure <= BOT_TRIGGER_MAX_CONSECUTIVE_FAILURES; failure += 1) {
          const started = yield* loops.runNow({
            botId: botA,
            triggerId: trigger.id,
            nowIso: `2026-01-05T09:0${failure}:00.000Z`,
            maxRunsPerDay: 10,
          });
          assert.strictEqual(started.status, "started");
          const finished = yield* loops.finishLoopRunWithCircuitBreaker({
            runId: started.run.id,
            status: "failed",
            summary: `failure ${failure}: command exited 1`,
            notifiedUser: true,
            finishedAt: `2026-01-05T09:0${failure}:30.000Z`,
          });
          assert.strictEqual(finished.autoPausedTrigger !== null, failure === 3);
        }

        const paused = (yield* loops.listTriggers({ botId: botA })).triggers[0];
        assert.isDefined(paused);
        assert.isFalse(paused?.enabled);
        assert.isNull(paused?.nextRunAt);
        assert.strictEqual(paused?.consecutiveFailures, BOT_TRIGGER_MAX_CONSECUTIVE_FAILURES);
        assert.strictEqual(paused?.pausedAt, "2026-01-05T09:03:30.000Z");
        assert.include(paused?.pausedReason ?? "", "Auto-paused after 3 consecutive failures");
        assert.include(paused?.pausedReason ?? "", "failure 3: command exited 1");

        const reenabled = yield* loops.updateTrigger({ triggerId: trigger.id, enabled: true });
        assert.isTrue(reenabled.enabled);
        assert.isNotNull(reenabled.nextRunAt);
        assert.strictEqual(reenabled.consecutiveFailures, 0);
        assert.isNull(reenabled.pausedReason);
        assert.isNull(reenabled.pausedAt);
      }).pipe(Effect.provide(testLayer())),
  );

  it.effect("completed and skipped_noop runs reset the failure streak", () =>
    Effect.gen(function* () {
      const loops = yield* BotLoopService;
      for (const resetStatus of ["completed", "skipped_noop"] as const) {
        const trigger = yield* loops.createTrigger({
          botId: resetStatus === "completed" ? botA : botB,
          name: `reset-${resetStatus}`,
          kind: "interval",
          prompt: "Check reset behavior.",
          everyMinutes: 5,
        });
        const botId = trigger.botId;
        const first = yield* loops.runNow({
          botId,
          triggerId: trigger.id,
          nowIso: "2026-01-05T10:00:00.000Z",
          maxRunsPerDay: 10,
        });
        yield* loops.finishLoopRun({
          runId: first.run.id,
          status: "failed",
          summary: "first failure",
          notifiedUser: false,
          finishedAt: "2026-01-05T10:01:00.000Z",
        });
        assert.strictEqual(
          (yield* loops.listTriggers({ botId })).triggers[0]?.consecutiveFailures,
          1,
        );

        const second = yield* loops.runNow({
          botId,
          triggerId: trigger.id,
          nowIso: "2026-01-05T10:02:00.000Z",
          maxRunsPerDay: 10,
        });
        yield* loops.finishLoopRun({
          runId: second.run.id,
          status: resetStatus,
          summary: resetStatus === "completed" ? "recovered" : "nothing to do",
          notifiedUser: false,
          finishedAt: "2026-01-05T10:03:00.000Z",
        });
        const reset = (yield* loops.listTriggers({ botId })).triggers[0];
        assert.strictEqual(reset?.consecutiveFailures, 0);
        assert.isNull(reset?.pausedReason);
        assert.isNull(reset?.pausedAt);
        assert.isTrue(reset?.enabled);
      }
    }).pipe(Effect.provide(testLayer())),
  );

  it.effect("migrates an existing bot_triggers table with circuit-breaker columns", () =>
    Effect.gen(function* () {
      const directory = NodeFS.mkdtempSync(
        NodePath.join(NodeOS.tmpdir(), "t3-bot-loop-migration-"),
      );
      const filename = NodePath.join(directory, "loops.sqlite");
      const sqlite = new NodeSqlite.DatabaseSync(filename);
      sqlite.exec(`
        CREATE TABLE bot_triggers (
          id TEXT PRIMARY KEY,
          bot_id TEXT NOT NULL,
          name TEXT NOT NULL,
          kind TEXT NOT NULL CHECK (kind IN ('interval', 'fixed_time', 'webhook', 'worker_milestone')),
          enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
          prompt TEXT NOT NULL,
          every_minutes INTEGER,
          time_of_day TEXT,
          weekdays_json TEXT NOT NULL DEFAULT '[]',
          webhook_key TEXT,
          cooldown_seconds INTEGER NOT NULL DEFAULT 0,
          last_triggered_at TEXT,
          next_run_at TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        INSERT INTO bot_triggers (
          id, bot_id, name, kind, enabled, prompt, every_minutes, weekdays_json,
          cooldown_seconds, created_at, updated_at
        ) VALUES (
          'trigger-old', 'bot-a', 'legacy', 'interval', 1, 'legacy prompt', 5, '[]',
          0, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'
        );
      `);
      sqlite.close();

      const migratedLayer = botLoopLayer.pipe(
        Layer.provideMerge(
          Layer.mergeAll(NodeCrypto.layerSecureRandom, NodeSqliteClient.layer({ filename })),
        ),
      );
      const triggers = yield* Effect.gen(function* () {
        const loops = yield* BotLoopService;
        return yield* loops.listTriggers({ botId: botA });
      }).pipe(Effect.provide(migratedLayer));
      const migrated = triggers.triggers[0];
      assert.strictEqual(migrated?.id, "trigger-old");
      assert.strictEqual(migrated?.consecutiveFailures, 0);
      assert.isNull(migrated?.pausedReason);
      assert.isNull(migrated?.pausedAt);
      assert.isNull(migrated?.preflightCommand ?? null);
    }),
  );
});
