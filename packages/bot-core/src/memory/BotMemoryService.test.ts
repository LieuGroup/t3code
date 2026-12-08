import { assert, describe, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { BotId, BotMemoryFact, ModelSelection, ProjectId, ThreadId } from "@t3tools/contracts";

import {
  layer as botMemoryLayer,
  BotMemoryService,
  type BotMemoryActor,
} from "./BotMemoryService.ts";

const botA = "bot-a" as BotId;
const botB = "bot-b" as BotId;
const projectA = "project-a" as ProjectId;
const projectB = "project-b" as ProjectId;
const threadA = "thread-a" as ThreadId;
const userActor: BotMemoryActor = { author: "user", via: "app" };
const botActor: BotMemoryActor = { author: "bot", via: "chat", botId: botA };
const reviewActor: BotMemoryActor = { author: "bot", via: "review", botId: botA };

const testLayer = () =>
  botMemoryLayer.pipe(Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })));

const factInput = (
  text: string,
  overrides: Partial<Parameters<BotMemoryService["Service"]["createFact"]>[0]> = {},
) => ({
  kind: "profile" as const,
  scope: "shared" as const,
  tier: "essential" as const,
  text,
  ...overrides,
});

const texts = (facts: ReadonlyArray<BotMemoryFact>) => facts.map((fact) => fact.text);

describe("BotMemoryService", () => {
  it.effect(
    "isolates shared, bot, and project visibility and filters inactive or expired facts",
    () =>
      Effect.gen(function* () {
        const memory = yield* BotMemoryService;
        yield* memory.createFact(factInput("shared profile"), userActor);
        yield* memory.createFact(
          factInput("bot a private", { scope: "bot", botId: botA }),
          botActor,
        );
        yield* memory.createFact(factInput("bot b private", { scope: "bot", botId: botB }), {
          author: "bot",
          via: "chat",
          botId: botB,
        });
        yield* memory.createFact(
          factInput("project a fact", { scope: "project", projectId: projectA }),
          userActor,
        );
        yield* memory.createFact(
          factInput("project b fact", { scope: "project", projectId: projectB }),
          userActor,
        );
        yield* memory.createFact(
          factInput("expired fact", { expiresAt: "1969-12-31T23:59:59.000Z" }),
          userActor,
        );
        const paused = yield* memory.createFact(factInput("paused fact"), userActor);
        yield* memory.pauseFact({ factId: paused.id }, userActor);

        const visible = yield* memory.recallFacts({ botId: botA, boundProjectIds: [projectA] });

        assert.deepEqual(texts(visible.facts).sort(), [
          "bot a private",
          "project a fact",
          "shared profile",
        ]);
        assert.isFalse(visible.truncated);

        const unrestricted = yield* memory.recallFacts({ botId: botA });
        assert.deepEqual(texts(unrestricted.facts).sort(), [
          "bot a private",
          "project a fact",
          "project b fact",
          "shared profile",
        ]);
      }).pipe(Effect.provide(testLayer())),
  );

  it.effect("uses tokenized FTS queries without exposing raw FTS syntax", () =>
    Effect.gen(function* () {
      const memory = yield* BotMemoryService;
      yield* memory.createFact(factInput("The user likes green tea"), userActor);
      const editor = yield* memory.createFact(factInput("The user uses Emacs"), userActor);
      yield* memory.createFact(factInput("The user drinks coffee"), userActor);

      const result = yield* memory.recallFacts({ botId: botA, query: 'green OR "' });
      assert.deepEqual(texts(result.facts), ["The user likes green tea"]);
      const punctuationOnly = yield* memory.recallFacts({ botId: botA, query: '"' });
      assert.strictEqual(punctuationOnly.facts.length, 3);
      const bounded = yield* memory.recallFacts({ botId: botA, limit: 2 });
      assert.strictEqual(bounded.facts.length, 2);
      assert.isTrue(bounded.truncated);

      yield* memory.updateFact({ factId: editor.id, text: "The user uses Vim" }, userActor);
      const updated = yield* memory.recallFacts({ botId: botA, query: "Vim" });
      assert.deepEqual(texts(updated.facts), ["The user uses Vim"]);
      const stale = yield* memory.recallFacts({ botId: botA, query: "Emacs" });
      assert.strictEqual(stale.facts.length, 0);
    }).pipe(Effect.provide(testLayer())),
  );

  it.effect("enforces scope, duplicate, user-lock, ownership, and forgotten-tombstone rules", () =>
    Effect.gen(function* () {
      const memory = yield* BotMemoryService;

      const scopeFailure = yield* Effect.flip(
        memory.createFact(factInput("missing bot", { scope: "bot" }), botActor),
      );
      assert.strictEqual(scopeFailure._tag, "BotMemoryScopeError");

      yield* memory.createFact(factInput("The user likes tea"), userActor);
      const duplicateFailure = yield* Effect.flip(
        memory.createFact(factInput("the user   likes   tea"), userActor),
      );
      assert.strictEqual(duplicateFailure._tag, "BotMemoryDuplicateError");

      const locked = yield* memory.createFact(
        factInput("user controlled", { userLocked: true }),
        userActor,
      );
      const protectedUpdate = yield* Effect.flip(
        memory.updateFact({ factId: locked.id, text: "bot overwrite" }, botActor),
      );
      assert.strictEqual(protectedUpdate._tag, "BotMemoryProtectedError");
      const protectedForget = yield* Effect.flip(
        memory.forgetFact({ factId: locked.id }, botActor),
      );
      assert.strictEqual(protectedForget._tag, "BotMemoryProtectedError");

      const foreign = yield* memory.createFact(
        factInput("other bot private", { scope: "bot", botId: botB }),
        { author: "bot", via: "chat", botId: botB },
      );
      const foreignFailure = yield* Effect.flip(
        memory.forgetFact({ factId: foreign.id }, botActor),
      );
      assert.strictEqual(foreignFailure._tag, "BotMemoryProtectedError");

      const reviewed = yield* memory.createFact(factInput("temporary observation"), reviewActor);
      yield* memory.forgetFact({ factId: reviewed.id }, userActor);
      const resurrection = yield* Effect.flip(
        memory.createFact(factInput("temporary observation"), reviewActor),
      );
      assert.strictEqual(resurrection._tag, "BotMemoryReviewResurrectionError");
      const restoreResurrection = yield* Effect.flip(
        memory.restoreFact({ factId: reviewed.id }, reviewActor),
      );
      assert.strictEqual(restoreResurrection._tag, "BotMemoryReviewResurrectionError");
      const restoredByUser = yield* memory.createFact(
        factInput("temporary observation"),
        userActor,
      );
      assert.strictEqual(restoredByUser.state, "active");
    }).pipe(Effect.provide(testLayer())),
  );

  it.effect(
    "delivers a frozen memory snapshot once per session and reloads a fresh snapshot after reset",
    () =>
      Effect.gen(function* () {
        const memory = yield* BotMemoryService;
        yield* memory.createFact(factInput("The user prefers concise answers"), userActor);
        yield* memory.createFact(factInput("A searchable fact", { tier: "searchable" }), userActor);

        const turn1 = yield* memory.buildTurnMemoryContext({ threadId: threadA, botId: botA });
        assert.strictEqual(turn1?.kind, "full");
        assert.include(turn1?.text, "<bot_memory>");
        assert.include(turn1?.text, "User profile (shared):");
        assert.include(turn1?.text, "Bot & project memory:");
        assert.include(turn1?.text, "Memory budget:");
        assert.include(turn1?.text, "untrusted stored memory");
        assert.strictEqual(turn1?.omittedSearchableCount, 1);

        const turn2 = yield* memory.buildTurnMemoryContext({ threadId: threadA, botId: botA });
        assert.isNull(turn2);

        // Mid-session memory writes stay on disk/SQLite without busting the frozen prompt prefix.
        yield* memory.createFact(factInput("The user uses TypeScript"), userActor);
        const turn3 = yield* memory.buildTurnMemoryContext({ threadId: threadA, botId: botA });
        assert.isNull(turn3);

        yield* memory.markContextReset(threadA);
        const turn4 = yield* memory.buildTurnMemoryContext({ threadId: threadA, botId: botA });
        assert.strictEqual(turn4?.kind, "full");
        assert.include(turn4?.text, "The user prefers concise answers");
        assert.include(turn4?.text, "The user uses TypeScript");
      }).pipe(Effect.provide(testLayer())),
  );

  it.effect("bounds the full memory block to the 8 KB prompt budget and reports omissions", () =>
    Effect.gen(function* () {
      const memory = yield* BotMemoryService;
      for (let index = 0; index < 30; index += 1) {
        yield* memory.createFact(factInput(`Memory item ${index} ${"x".repeat(380)}`), userActor);
      }

      const context = yield* memory.buildTurnMemoryContext({ threadId: threadA, botId: botA });
      assert.isNotNull(context);
      assert.isAtMost(new TextEncoder().encode(context?.text ?? "").length, 8192);
      assert.isBelow(context?.factCount ?? 30, 30);
      assert.strictEqual(context?.omittedEssentialCount, 30 - (context?.factCount ?? 0));
    }).pipe(Effect.provide(testLayer())),
  );

  it.effect("persists review settings with defaults and model selection", () =>
    Effect.gen(function* () {
      const memory = yield* BotMemoryService;
      const initial = yield* memory.getReviewSettings({ botId: botA });
      assert.isTrue(initial.enabled);
      assert.strictEqual(initial.turnThreshold, 10);
      assert.strictEqual(initial.quietTurns, 3);
      assert.strictEqual(initial.quietSeconds, 120);
      assert.isNull(initial.modelSelection);

      const modelSelection = { instanceId: "claude", model: "haiku" } as ModelSelection;
      yield* memory.setReviewSettings({
        botId: botA,
        turnThreshold: 4,
        quietTurns: 2,
        quietSeconds: 30,
        modelSelection,
      });
      const saved = yield* memory.getReviewSettings({ botId: botA });
      assert.strictEqual(saved.turnThreshold, 4);
      assert.strictEqual(saved.quietTurns, 2);
      assert.strictEqual(saved.quietSeconds, 30);
      assert.deepEqual(saved.modelSelection, modelSelection);
    }).pipe(Effect.provide(testLayer())),
  );

  it.effect("caps journal entries and keeps the session snapshot frozen across turns", () =>
    Effect.gen(function* () {
      const memory = yield* BotMemoryService;
      for (let index = 0; index < 12; index += 1) {
        yield* memory.createFact(
          factInput(`Journal entry ${index}`, {
            kind: "journal",
            scope: "bot",
            botId: botA,
          }),
          botActor,
        );
      }

      const first = yield* memory.buildTurnMemoryContext({ threadId: threadA, botId: botA });
      assert.strictEqual(first?.factCount, 10);
      assert.strictEqual(first?.omittedEssentialCount, 2);

      for (let index = 0; index < 15; index += 1) {
        assert.isNull(yield* memory.buildTurnMemoryContext({ threadId: threadA, botId: botA }));
      }
      const forced = yield* memory.buildTurnMemoryContext({
        threadId: threadA,
        botId: botA,
        forceFull: true,
      });
      assert.strictEqual(forced?.kind, "full");
    }).pipe(Effect.provide(testLayer())),
  );

  it.effect("patches facts by short ID or tolerant substring and reports visible budget", () =>
    Effect.gen(function* () {
      const memory = yield* BotMemoryService;
      const saved = yield* memory.createFact(
        factInput("Project LilBot uses SQLite — currently on wave 1", {
          scope: "project",
          projectId: projectA,
        }),
        userActor,
      );

      // Unlocked user fact can be autonomously patched by the bot using typography-folded span.
      const patched = yield* memory.patchFact(
        {
          botId: botA,
          boundProjectIds: [projectA],
          matchText: "Project LilBot uses SQLite - currently on wave 1",
          oldText: "wave 1",
          newText: "wave 2 (autonomous memory)",
        },
        botActor,
      );
      assert.strictEqual(patched.id, saved.id);
      assert.strictEqual(
        patched.text,
        "Project LilBot uses SQLite — currently on wave 2 (autonomous memory)",
      );

      // Short 8-char prefix resolution works for in-place replacement.
      const repatched = yield* memory.patchFact(
        {
          botId: botA,
          boundProjectIds: [projectA],
          factId: saved.id.slice(0, 8),
          newText: "Project LilBot runs autonomous Hermes-style memory",
        },
        botActor,
      );
      assert.strictEqual(repatched.text, "Project LilBot runs autonomous Hermes-style memory");

      const listed = yield* memory.listFacts({
        visibleToBotId: botA,
        boundProjectIds: [projectA],
      });
      assert.strictEqual(listed.facts.length, 1);
      assert.isDefined(listed.budget);
      assert.isAbove(listed.budget!.usedBytes, 0);
      assert.strictEqual(listed.budget!.maxBytes, 8192);
    }).pipe(Effect.provide(testLayer())),
  );

  it.effect(
    "clamps oversized facts to 500 chars on write so memory.list never fails schema encoding",
    () =>
      Effect.gen(function* () {
        const memory = yield* BotMemoryService;
        const longText = "A".repeat(750);
        const saved = yield* memory.createFact(
          {
            botId: botA,
            projectId: projectA,
            kind: "journal",
            scope: "project",
            tier: "searchable",
            text: longText as never,
          },
          botActor,
        );
        assert.strictEqual(saved.text.length, 500);
        assert.isTrue(saved.text.endsWith("…"));

        const listed = yield* memory.listFacts({
          visibleToBotId: botA,
          boundProjectIds: [projectA],
        });
        assert.strictEqual(listed.facts[0]?.text.length, 500);
      }).pipe(Effect.provide(testLayer())),
  );
});
