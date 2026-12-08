import { assert, describe, it } from "@effect/vitest";
import { BotId, BotTriggerId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as NodeOS from "node:os";

import {
  formatRoutinePrompt,
  parseRoutineOutcome,
  runBotLoopPreflight,
} from "./BotLoopPreflight.ts";

describe("BotLoopPreflight", () => {
  it.effect("proceeds on exit 0 with stdout and passes bot environment variables", () =>
    Effect.gen(function* () {
      const result = yield* runBotLoopPreflight({
        command:
          'printf "id=%s trig=%s body=%s" "$BOT_ID" "$BOT_TRIGGER_ID" "$BOT_WEBHOOK_PAYLOAD"',
        cwd: NodeOS.tmpdir(),
        botId: BotId.make("bot-preflight-1"),
        triggerId: BotTriggerId.make("trig-1"),
        webhookPayload: '{"ok":true}',
      });
      assert.strictEqual(result.status, "proceed");
      if (result.status !== "proceed") return;
      assert.strictEqual(result.output, 'id=bot-preflight-1 trig=trig-1 body={"ok":true}');
    }),
  );

  it.effect("returns noop (0-token skip) on non-zero exit code", () =>
    Effect.gen(function* () {
      const result = yield* runBotLoopPreflight({
        command: 'echo "nothing changed" && exit 1',
        cwd: NodeOS.tmpdir(),
        botId: BotId.make("bot-preflight-2"),
        triggerId: null,
      });
      assert.strictEqual(result.status, "noop");
      if (result.status !== "noop") return;
      assert.strictEqual(result.exitCode, 1);
      assert.strictEqual(result.output, "nothing changed");
    }),
  );

  it.effect("fails cleanly when preflight exceeds its timeout", () =>
    Effect.gen(function* () {
      const result = yield* runBotLoopPreflight({
        command: "sleep 5",
        cwd: NodeOS.tmpdir(),
        botId: BotId.make("bot-preflight-3"),
        triggerId: null,
        timeoutMs: 100,
      });
      assert.strictEqual(result.status, "failed");
      if (result.status !== "failed") return;
      assert.include(result.detail, "timed out");
    }),
  );

  it("parses NO_ACTION vs NOTIFY routine replies and formats preflight/webhook prompts", () => {
    const quiet = parseRoutineOutcome("NO_ACTION: queue is empty");
    assert.strictEqual(quiet.notifyUser, false);
    assert.strictEqual(quiet.summary, "queue is empty");

    const loud = parseRoutineOutcome("NOTIFY: 2 failing builds on main");
    assert.strictEqual(loud.notifyUser, true);
    assert.strictEqual(loud.summary, "2 failing builds on main");

    const unprefixed = parseRoutineOutcome("Found an urgent regression in checkout.");
    assert.strictEqual(unprefixed.notifyUser, true);
    assert.strictEqual(unprefixed.summary, "Found an urgent regression in checkout.");

    const prompt = formatRoutinePrompt({
      triggerName: "CI watch",
      triggerKind: "interval",
      prompt: "Inspect failed checks.",
      preflightOutput: "run #42 failed",
      webhookPayload: '{"ref":"main"}',
    });
    assert.include(prompt, "[Scheduled routine: CI watch (interval)]");
    assert.include(prompt, "<preflight_output>\nrun #42 failed\n</preflight_output>");
    assert.include(prompt, '<webhook_payload>\n{"ref":"main"}\n</webhook_payload>');
    assert.include(prompt, "NO_ACTION:");
    assert.include(prompt, "NOTIFY:");
  });
});
