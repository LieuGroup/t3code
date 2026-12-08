// @effect-diagnostics anyUnknownInErrorContext:off anyUnknownInRequirementsContext:off -- review executor adapts heterogeneous provider text generation errors into a single transient domain error.
import * as BotMemoryReviewer from "@t3tools/bot-core/memory/BotMemoryReviewer";
import {
  isProviderAvailable,
  isProviderTextGenerationCapable,
  ProviderInstanceId,
  type ModelSelection,
  type ServerProvider,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";

import * as ServerConfig from "../config.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";

export const DEFAULT_BOT_MEMORY_REVIEW_MODEL: ModelSelection = {
  instanceId: ProviderInstanceId.make("claudeAgent"),
  model: "claude-haiku-5-5",
};

const ALLOWED_FALLBACK_DRIVERS = new Set(["claudeAgent", "antigravity", "pi"]);

// Prefer local zero-marginal-cost Pi models first, then Claude Code, then Antigravity.
const DRIVER_RANK: Readonly<Record<string, number>> = {
  pi: 0,
  claudeAgent: 1,
  antigravity: 2,
};

const FAST_MODEL_TOKEN = /(?:^|[-_/])(haiku|flash|mini|lite)(?:$|[-_/])/;
const MID_MODEL_TOKEN = /(?:^|[-_/])(carbon|sonnet|qwen)(?:$|[-_/])/;
const HEAVY_MODEL_TOKEN = /(?:^|[-_/])(neon|deepseek)(?:$|[-_/])/;

const modelCostRank = (slug: string): number => {
  const lower = slug.toLowerCase();
  if (FAST_MODEL_TOKEN.test(lower)) return 0;
  if (MID_MODEL_TOKEN.test(lower)) return 1;
  if (HEAVY_MODEL_TOKEN.test(lower)) return 2;
  return 3;
};

const selectionKey = (selection: ModelSelection): string =>
  `${selection.instanceId}\u0000${selection.model}`;

// `TextGeneration.generateTranscriptionPostProcessing` validates `{"transcription": string}`
// across all providers. Wrap the review prompt so models emit the memory operations JSON string
// inside that exact envelope without touching upstream text-generation schemas.
export const wrapMemoryReviewPromptForEnvelope = (prompt: string): string =>
  [
    prompt,
    "",
    "IMPORTANT OUTPUT ENVELOPE:",
    'Return ONLY a single JSON object matching {"transcription": "<escaped JSON string>"} with no markdown fences.',
    'The value of "transcription" MUST be a JSON-encoded string containing ONLY the minified review operations object {"add":[...],"update":[...],"forget":[...]}.',
    'Example: {"transcription":"{\\"add\\":[],\\"update\\":[],\\"forget\\":[]}"}',
  ].join("\n");

const sanitizeExecutorError = (cause: unknown): string => {
  if (
    typeof cause === "object" &&
    cause !== null &&
    "detail" in cause &&
    typeof (cause as { readonly detail?: unknown }).detail === "string"
  ) {
    return (cause as { readonly detail: string }).detail.slice(0, 200);
  }
  if (cause instanceof Error && cause.message.trim().length > 0) {
    return cause.message.trim().slice(0, 200);
  }
  return "No eligible review model succeeded.";
};

/**
 * Picks non-Codex review models from healthy, text-generation-capable provider snapshots.
 * Excludes Codex strictly per fork policy and omits any already-attempted primary selection.
 */
export const selectFallbackReviewModels = (input: {
  readonly primary: ModelSelection | null;
  readonly snapshots: ReadonlyArray<ServerProvider>;
}): ReadonlyArray<ModelSelection> => {
  const seen = new Set<string>(input.primary === null ? [] : [selectionKey(input.primary)]);
  const candidates: Array<{
    readonly selection: ModelSelection;
    readonly driverRank: number;
    readonly modelRank: number;
  }> = [];

  for (const snapshot of input.snapshots) {
    if (!ALLOWED_FALLBACK_DRIVERS.has(snapshot.driver)) continue;
    if (
      snapshot.enabled !== true ||
      !snapshot.installed ||
      snapshot.auth.status === "unauthenticated" ||
      snapshot.status === "error" ||
      !isProviderAvailable(snapshot) ||
      !isProviderTextGenerationCapable(snapshot)
    ) {
      continue;
    }
    const driverRank = DRIVER_RANK[snapshot.driver] ?? 99;
    const eligibleModels = snapshot.models
      .filter((model) => model.supportsTextGeneration !== false && model.slug.trim().length > 0)
      .toSorted((a, b) => modelCostRank(a.slug) - modelCostRank(b.slug));

    for (const model of eligibleModels) {
      const selection: ModelSelection = {
        instanceId: snapshot.instanceId,
        model: model.slug,
      };
      const key = selectionKey(selection);
      if (seen.has(key)) continue;
      seen.add(key);
      candidates.push({
        selection,
        driverRank,
        modelRank: modelCostRank(model.slug),
      });
    }
  }

  return candidates
    .toSorted((a, b) => a.driverRank - b.driverRank || a.modelRank - b.modelRank)
    .map((entry) => entry.selection);
};

export const layerReviewExecutor = Layer.effect(
  BotMemoryReviewer.BotMemoryReviewExecutor,
  Effect.gen(function* () {
    const textGenerationOption = yield* Effect.serviceOption(TextGeneration.TextGeneration);
    const registryOption = yield* Effect.serviceOption(
      ProviderInstanceRegistry.ProviderInstanceRegistry,
    );
    const config = yield* ServerConfig.ServerConfig;

    const loadSnapshots = Effect.fnUntraced(function* () {
      if (Option.isNone(registryOption)) return [] as ReadonlyArray<ServerProvider>;
      const instances = yield* registryOption.value.listInstances.pipe(
        Effect.orElseSucceed(() => []),
      );
      return yield* Effect.forEach(instances, (instance) =>
        instance.snapshot.getSnapshot.pipe(Effect.option),
      ).pipe(
        Effect.map((items) => items.flatMap((item) => (Option.isSome(item) ? [item.value] : []))),
      );
    });

    return BotMemoryReviewer.BotMemoryReviewExecutor.of({
      execute: Effect.fn("BotMemoryReviewExecutor.execute")(function* (input) {
        if (Option.isNone(textGenerationOption)) {
          return yield* new BotMemoryReviewer.BotMemoryReviewExecutorError({
            botId: input.botId,
            transient: true,
            detail: "Text generation service is unavailable.",
          });
        }

        const envelopedPrompt = wrapMemoryReviewPromptForEnvelope(input.prompt);
        const attempt = (modelSelection: ModelSelection) =>
          textGenerationOption.value
            .generateTranscriptionPostProcessing({
              cwd: config.stateDir,
              prompt: envelopedPrompt,
              modelSelection,
            })
            .pipe(Effect.map((result) => result.transcription));

        const snapshots = yield* loadSnapshots();
        const candidates: ReadonlyArray<ModelSelection> =
          input.modelSelection !== null
            ? [
                input.modelSelection,
                ...selectFallbackReviewModels({ primary: input.modelSelection, snapshots }),
              ]
            : (() => {
                const discovered = selectFallbackReviewModels({ primary: null, snapshots });
                return discovered.length > 0 ? discovered : [DEFAULT_BOT_MEMORY_REVIEW_MODEL];
              })();

        let lastCause: unknown = undefined;
        let lastSelection: ModelSelection | null = null;
        for (const candidate of candidates) {
          lastSelection = candidate;
          const result = yield* Effect.result(attempt(candidate));
          if (Result.isSuccess(result)) {
            return {
              output: result.success,
              modelSelection: candidate,
            };
          }
          lastCause = result.failure;
        }

        return yield* new BotMemoryReviewer.BotMemoryReviewExecutorError({
          botId: input.botId,
          transient: true,
          detail: sanitizeExecutorError(lastCause),
          modelSelection: lastSelection,
          cause: lastCause,
        });
      }),
    });
  }),
);
