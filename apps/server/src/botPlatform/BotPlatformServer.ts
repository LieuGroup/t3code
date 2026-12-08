// @effect-diagnostics effectFnOpportunity:off catchToIgnore:off anyUnknownInErrorContext:off -- thin RPC boundary delegates ownership of domain errors and keeps wrappers deliberately uniform.
import {
  BotPlatformError,
  CommandId,
  isProviderAvailable,
  MessageId,
  MilestoneId,
  normalizeBotAppAccess,
  ProjectId,
  ProviderInstanceId,
  RunId,
  RuntimeRequestId,
  type BotDecision,
  type BotDecisionResolution,
  type BotId,
  type BotLoopRun,
  type BotLoopRunId,
  type BotPlatformPushEvent,
  type BotPlatformRpcSchemas,
  type BotProfile,
  type BotTrigger,
  type BotUsageRecordItem,
  type ModelSelection,
  type ServerProvider,
  type ThreadId,
} from "@t3tools/contracts";
import {
  BOT_ROUTINE_SESSION_MAX_AGE_MS,
  BOT_ROUTINE_SESSION_TITLE,
} from "@t3tools/bot-core/constants";
import {
  BotPlatformEventBus,
  BotWorkerLifecycleRegistry,
  BotWorkspaceContextRegistry,
  makeBotSystemMcpRuntime,
  syncWorkspaceMemoryMirror,
  type BotDecisionPendingEvent,
  type BotWorkerWakeupEvent,
} from "@t3tools/bot-core/server/BotPlatformShared";
import * as BotCockpitServiceModule from "@t3tools/bot-core/cockpit/BotCockpitService";
import * as BotDecisionServiceModule from "@t3tools/bot-core/decisions/BotDecisionService";
import * as BotLoopServiceModule from "@t3tools/bot-core/loops/BotLoopService";
import * as BotRegistryServiceModule from "@t3tools/bot-core/registry/BotRegistryService";
import * as BotSessionServiceModule from "@t3tools/bot-core/sessions/BotSessionService";
import * as BotMemoryServiceModule from "@t3tools/bot-core/memory/BotMemoryService";
import * as BotMemoryReviewerModule from "@t3tools/bot-core/memory/BotMemoryReviewer";
import * as BotPlaybookServiceModule from "@t3tools/bot-core/playbooks/BotPlaybookService";
import * as BotMcpConnectionsServiceModule from "@t3tools/bot-core/mcp/connections";
import * as BotUsageLogServiceModule from "@t3tools/bot-core/telemetry/BotUsageLogService";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import type * as Stream from "effect/Stream";

import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as AgentAwarenessRelayModule from "../relay/AgentAwarenessRelay.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as MilestoneHub from "../milestones/MilestoneHub.ts";
import * as McpSessionRegistry from "../mcp/McpSessionRegistry.ts";
import * as ServerConfig from "../config.ts";
import {
  compactRoutineText,
  formatRoutinePrompt,
  parseRoutineOutcome,
  runBotLoopPreflight,
} from "./BotLoopPreflight.ts";
import {
  formatBotWorkspaceContextBlock,
  makeBotT3AppBridge,
  type BotT3AppBridge,
} from "./BotT3AppBridge.ts";
import { BOT_T3_CODE_SERVICE_KEY, type BotSystemMcpRuntime } from "@t3tools/bot-core/mcp/system";
import {
  clearPendingBotDecisions,
  removePendingBotDecision,
  syncPendingBotDecisions,
  upsertPendingBotDecision,
} from "./BotDecisionAwareness.ts";

const WORKER_SUMMARY_MAX_CHARS = 1_500;
const WORKER_WAKEUP_BATCH_DELAY = "1500 millis";

const compactWorkerSummary = (raw: string): string => {
  const normalized = raw.replace(/\s+/g, " ").trim();
  if (normalized.length <= WORKER_SUMMARY_MAX_CHARS) return normalized;
  return `${normalized.slice(0, 950)} … ${normalized.slice(-500)}`;
};

const formatWorkerWakeupPrompt = (events: ReadonlyArray<BotWorkerWakeupEvent>): string => {
  const lines = events.map((event) => {
    const summaryPart =
      event.summary !== null && event.summary.trim().length > 0
        ? `: ${compactWorkerSummary(event.summary)}`
        : "";
    return `- [${event.state}] ${event.purpose} (threadId: ${event.workerThreadId})${summaryPart}`;
  });
  return [
    "[Worker update]",
    ...lines,
    "",
    "Review the result (use t3_thread_read if you need full details), update memory or Cockpit if relevant, and report concisely to the user or continue the next step.",
  ].join("\n");
};

const formatRoutineEscalationPrompt = (input: {
  readonly triggerName: string | null;
  readonly workerThreadId: ThreadId;
  readonly summary: string;
}): string => {
  const header =
    input.triggerName === null
      ? `[Routine update] (threadId: ${input.workerThreadId})`
      : `[Routine update: ${input.triggerName}] (threadId: ${input.workerThreadId})`;
  return [
    header,
    compactRoutineText(input.summary),
    "",
    "Report this concisely to the user in the main conversation and suggest or start any follow-up if needed.",
  ].join("\n");
};

const formatLoopCircuitBreakerPrompt = (trigger: BotTrigger): string =>
  [
    `[Loop circuit breaker: ${trigger.name}]`,
    `This trigger was auto-paused after ${trigger.consecutiveFailures} consecutive failures.`,
    trigger.pausedReason ?? "No failure summary was recorded.",
    "Fix the underlying issue, then re-enable the trigger in Bot Inspector.",
  ].join("\n");

const formatDecisionResolvedPrompt = (input: {
  readonly decision: BotDecision;
  readonly resolution: BotDecisionResolution;
  readonly note?: string | undefined;
  readonly executionOutcome?: { readonly ok: boolean; readonly text: string } | null | undefined;
}): string => {
  const lines: Array<string> = [
    `[Decision resolved: ${input.decision.title}]`,
    `Resolution: ${input.resolution} (state: ${input.decision.state})`,
    `Action: ${input.decision.actionKind} · ${input.decision.actionClass}`,
  ];
  if (input.note !== undefined && input.note.trim().length > 0) {
    lines.push(`User note: ${input.note.trim()}`);
  }
  if (input.executionOutcome !== undefined && input.executionOutcome !== null) {
    lines.push(
      `Platform execution: ${input.executionOutcome.ok ? "succeeded" : "failed"}: ${compactWorkerSummary(input.executionOutcome.text)}`,
      "",
      "The approved external tool call was already executed by the platform. Do not run it again; report the outcome concisely or continue the next step.",
    );
  } else if (input.resolution === "approve" || input.resolution === "approve_auto") {
    lines.push(
      "",
      "The user approved this action. Proceed with executing it now and report the result concisely.",
    );
  } else if (input.resolution === "tweak") {
    lines.push(
      "",
      "The user requested adjustments. Follow the user note above and continue or propose an updated decision.",
    );
  } else {
    lines.push(
      "",
      "The user rejected this action. Do not execute it; acknowledge briefly and adjust your plan if needed.",
    );
  }
  return lines.join("\n");
};

const BOT_SESSION_ALLOWED_DRIVERS: ReadonlySet<string> = new Set([
  "claudeAgent",
  "antigravity",
  "pi",
  "acpRegistry",
]);

// Automatic fallback stays on native bot engines; local ACP harnesses are opt-in per bot so
// bots never silently fall back onto unisolated remote ACP registry coding CLIs.
const BOT_SESSION_FALLBACK_DRIVER_RANK: Readonly<Record<string, number>> = {
  pi: 0,
  claudeAgent: 1,
  antigravity: 2,
};

const FALLBACK_BOT_MODEL_SELECTION: ModelSelection = {
  instanceId: ProviderInstanceId.make("claudeAgent"),
  model: "claude-haiku-5-5",
};

const isEnabledBotModelSelection = (
  selection: ModelSelection,
  snapshots: ReadonlyArray<ServerProvider>,
): boolean => {
  if (snapshots.length === 0) return true;
  const match = snapshots.find((snapshot) => snapshot.instanceId === selection.instanceId);
  if (match === undefined) return false;
  return BOT_SESSION_ALLOWED_DRIVERS.has(match.driver) && match.enabled === true;
};

/**
 * Resolves the model selection for a new bot session. Prefers the active thread's current model
 * (when the user switched models in the composer), then the bot profile's saved model, then the
 * highest-ranked enabled bot engine (Claude Code -> Antigravity -> Pi -> local ACP harness, never Codex).
 */
export const resolveBotSessionModelSelection = (
  preferred: ModelSelection | null,
  snapshots: ReadonlyArray<ServerProvider>,
  activeThreadModel: ModelSelection | null = null,
):
  | { readonly ok: true; readonly modelSelection: ModelSelection }
  | { readonly ok: false; readonly detail: string } => {
  if (activeThreadModel !== null && isEnabledBotModelSelection(activeThreadModel, snapshots)) {
    return { ok: true, modelSelection: activeThreadModel };
  }

  if (preferred !== null && isEnabledBotModelSelection(preferred, snapshots)) {
    return { ok: true, modelSelection: preferred };
  }

  const enabledCandidates = snapshots
    .filter(
      (snapshot) =>
        Object.hasOwn(BOT_SESSION_FALLBACK_DRIVER_RANK, snapshot.driver) &&
        snapshot.enabled === true &&
        isProviderAvailable(snapshot),
    )
    .toSorted(
      (left, right) =>
        (BOT_SESSION_FALLBACK_DRIVER_RANK[left.driver] ?? 99) -
        (BOT_SESSION_FALLBACK_DRIVER_RANK[right.driver] ?? 99),
    );

  for (const snapshot of enabledCandidates) {
    const model =
      (snapshot.driver === "pi"
        ? snapshot.models.find(
            (entry) =>
              entry.isLegacy !== true &&
              entry.slug.trim().length > 0 &&
              (/deepseek/i.test(entry.slug) || /deepseek/i.test(entry.name)),
          )
        : undefined) ??
      snapshot.models.find((entry) => entry.isLegacy !== true && entry.slug.trim().length > 0) ??
      snapshot.models.find((entry) => entry.slug.trim().length > 0);
    if (model !== undefined) {
      return {
        ok: true,
        modelSelection: {
          instanceId: snapshot.instanceId,
          model: model.slug,
        },
      };
    }
  }

  if (snapshots.length > 0) {
    return {
      ok: false,
      detail:
        "No bot engine (Claude Code, Antigravity, Pi, or a local ACP harness) is enabled in Settings. Enable one to start a session.",
    };
  }
  return { ok: true, modelSelection: FALLBACK_BOT_MODEL_SELECTION };
};

const isBotPlatformError = Schema.is(BotPlatformError);

const rpcError = (error: unknown) =>
  isBotPlatformError(error)
    ? error
    : new BotPlatformError({
        detail: error instanceof Error ? error.message : String(error),
      });
const mapRpcError = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.mapError(rpcError));
const publish = (events: BotPlatformEventBus["Service"], type: BotPlatformPushEvent["type"]) =>
  events.publish({ type });

// Webhook keys are trigger credentials; they never cross the RPC boundary in either direction.
const McpToolProposedActionSchema = Schema.fromJsonString(
  Schema.Struct({
    serviceKey: Schema.String,
    toolName: Schema.String,
    arguments: Schema.optional(Schema.Unknown),
  }),
);
const decodeMcpToolProposedAction = Schema.decodeUnknownOption(McpToolProposedActionSchema);

const redactTriggerKey = (trigger: BotTrigger): BotTrigger => ({ ...trigger, webhookKey: null });

export class BotPlatformServer extends Context.Service<
  BotPlatformServer,
  {
    readonly botsList: (
      input: typeof BotPlatformRpcSchemas.botsList.input.Type,
    ) => Effect.Effect<typeof BotPlatformRpcSchemas.botsList.output.Type, BotPlatformError>;
    readonly botsCreate: (
      input: typeof BotPlatformRpcSchemas.botsCreate.input.Type,
    ) => Effect.Effect<typeof BotPlatformRpcSchemas.botsCreate.output.Type, BotPlatformError>;
    readonly botsUpdate: (
      input: typeof BotPlatformRpcSchemas.botsUpdate.input.Type,
    ) => Effect.Effect<typeof BotPlatformRpcSchemas.botsUpdate.output.Type, BotPlatformError>;
    readonly botsDelete: (
      input: typeof BotPlatformRpcSchemas.botsDelete.input.Type,
    ) => Effect.Effect<typeof BotPlatformRpcSchemas.botsDelete.output.Type, BotPlatformError>;
    readonly botsSetRosterPrefs: (
      input: typeof BotPlatformRpcSchemas.botsSetRosterPrefs.input.Type,
    ) => Effect.Effect<
      typeof BotPlatformRpcSchemas.botsSetRosterPrefs.output.Type,
      BotPlatformError
    >;
    readonly botsSetPrimary: (
      input: typeof BotPlatformRpcSchemas.botsSetPrimary.input.Type,
    ) => Effect.Effect<typeof BotPlatformRpcSchemas.botsSetPrimary.output.Type, BotPlatformError>;
    readonly sectionsList: (
      input: typeof BotPlatformRpcSchemas.sectionsList.input.Type,
    ) => Effect.Effect<typeof BotPlatformRpcSchemas.sectionsList.output.Type, BotPlatformError>;
    readonly sectionsCreate: (
      input: typeof BotPlatformRpcSchemas.sectionsCreate.input.Type,
    ) => Effect.Effect<typeof BotPlatformRpcSchemas.sectionsCreate.output.Type, BotPlatformError>;
    readonly sectionsUpdate: (
      input: typeof BotPlatformRpcSchemas.sectionsUpdate.input.Type,
    ) => Effect.Effect<typeof BotPlatformRpcSchemas.sectionsUpdate.output.Type, BotPlatformError>;
    readonly sectionsDelete: (
      input: typeof BotPlatformRpcSchemas.sectionsDelete.input.Type,
    ) => Effect.Effect<typeof BotPlatformRpcSchemas.sectionsDelete.output.Type, BotPlatformError>;
    readonly projectBindingsSet: (
      input: typeof BotPlatformRpcSchemas.projectBindingsSet.input.Type,
    ) => Effect.Effect<
      typeof BotPlatformRpcSchemas.projectBindingsSet.output.Type,
      BotPlatformError
    >;
    readonly projectBindingsList: (
      input: typeof BotPlatformRpcSchemas.projectBindingsList.input.Type,
    ) => Effect.Effect<
      typeof BotPlatformRpcSchemas.projectBindingsList.output.Type,
      BotPlatformError
    >;
    readonly sessionsGetMainConversation: (
      input: typeof BotPlatformRpcSchemas.sessionsGetMainConversation.input.Type,
    ) => Effect.Effect<
      typeof BotPlatformRpcSchemas.sessionsGetMainConversation.output.Type,
      BotPlatformError
    >;
    readonly sessionsStartNewSession: (
      input: typeof BotPlatformRpcSchemas.sessionsStartNewSession.input.Type,
    ) => Effect.Effect<
      typeof BotPlatformRpcSchemas.sessionsStartNewSession.output.Type,
      BotPlatformError
    >;
    readonly sessionsList: (
      input: typeof BotPlatformRpcSchemas.sessionsList.input.Type,
    ) => Effect.Effect<typeof BotPlatformRpcSchemas.sessionsList.output.Type, BotPlatformError>;
    readonly sessionsSearchHistory: (
      input: typeof BotPlatformRpcSchemas.sessionsSearchHistory.input.Type,
    ) => Effect.Effect<
      typeof BotPlatformRpcSchemas.sessionsSearchHistory.output.Type,
      BotPlatformError
    >;
    readonly memoryList: (
      input: typeof BotPlatformRpcSchemas.memoryList.input.Type,
    ) => Effect.Effect<typeof BotPlatformRpcSchemas.memoryList.output.Type, BotPlatformError>;
    readonly memoryCreate: (
      input: typeof BotPlatformRpcSchemas.memoryCreate.input.Type,
    ) => Effect.Effect<typeof BotPlatformRpcSchemas.memoryCreate.output.Type, BotPlatformError>;
    readonly memoryUpdate: (
      input: typeof BotPlatformRpcSchemas.memoryUpdate.input.Type,
    ) => Effect.Effect<typeof BotPlatformRpcSchemas.memoryUpdate.output.Type, BotPlatformError>;
    readonly memoryPause: (
      input: typeof BotPlatformRpcSchemas.memoryPause.input.Type,
    ) => Effect.Effect<typeof BotPlatformRpcSchemas.memoryPause.output.Type, BotPlatformError>;
    readonly memoryRestore: (
      input: typeof BotPlatformRpcSchemas.memoryRestore.input.Type,
    ) => Effect.Effect<typeof BotPlatformRpcSchemas.memoryRestore.output.Type, BotPlatformError>;
    readonly memoryForget: (
      input: typeof BotPlatformRpcSchemas.memoryForget.input.Type,
    ) => Effect.Effect<typeof BotPlatformRpcSchemas.memoryForget.output.Type, BotPlatformError>;
    readonly memoryRecall: (
      input: typeof BotPlatformRpcSchemas.memoryRecall.input.Type,
    ) => Effect.Effect<typeof BotPlatformRpcSchemas.memoryRecall.output.Type, BotPlatformError>;
    readonly memoryGetReviewSettings: (
      input: typeof BotPlatformRpcSchemas.memoryGetReviewSettings.input.Type,
    ) => Effect.Effect<
      typeof BotPlatformRpcSchemas.memoryGetReviewSettings.output.Type,
      BotPlatformError
    >;
    readonly memorySetReviewSettings: (
      input: typeof BotPlatformRpcSchemas.memorySetReviewSettings.input.Type,
    ) => Effect.Effect<
      typeof BotPlatformRpcSchemas.memorySetReviewSettings.output.Type,
      BotPlatformError
    >;
    readonly connectionsList: (
      input: typeof BotPlatformRpcSchemas.connectionsList.input.Type,
    ) => Effect.Effect<typeof BotPlatformRpcSchemas.connectionsList.output.Type, BotPlatformError>;
    readonly connectionsAdd: (
      input: typeof BotPlatformRpcSchemas.connectionsAdd.input.Type,
    ) => Effect.Effect<typeof BotPlatformRpcSchemas.connectionsAdd.output.Type, BotPlatformError>;
    readonly connectionsRefresh: (
      input: typeof BotPlatformRpcSchemas.connectionsRefresh.input.Type,
    ) => Effect.Effect<
      typeof BotPlatformRpcSchemas.connectionsRefresh.output.Type,
      BotPlatformError
    >;
    readonly connectionsRemove: (
      input: typeof BotPlatformRpcSchemas.connectionsRemove.input.Type,
    ) => Effect.Effect<
      typeof BotPlatformRpcSchemas.connectionsRemove.output.Type,
      BotPlatformError
    >;
    readonly connectionsSetBotSwitch: (
      input: typeof BotPlatformRpcSchemas.connectionsSetBotSwitch.input.Type,
    ) => Effect.Effect<
      typeof BotPlatformRpcSchemas.connectionsSetBotSwitch.output.Type,
      BotPlatformError
    >;
    readonly signInStart: (
      input: typeof BotPlatformRpcSchemas.signInStart.input.Type,
    ) => Effect.Effect<typeof BotPlatformRpcSchemas.signInStart.output.Type, BotPlatformError>;
    readonly signInOpen: (
      input: typeof BotPlatformRpcSchemas.signInOpen.input.Type,
    ) => Effect.Effect<typeof BotPlatformRpcSchemas.signInOpen.output.Type, BotPlatformError>;
    readonly signInFinish: (
      input: typeof BotPlatformRpcSchemas.signInFinish.input.Type,
    ) => Effect.Effect<typeof BotPlatformRpcSchemas.signInFinish.output.Type, BotPlatformError>;
    readonly signInCancel: (
      input: typeof BotPlatformRpcSchemas.signInCancel.input.Type,
    ) => Effect.Effect<typeof BotPlatformRpcSchemas.signInCancel.output.Type, BotPlatformError>;
    readonly signInRestart: (
      input: typeof BotPlatformRpcSchemas.signInRestart.input.Type,
    ) => Effect.Effect<typeof BotPlatformRpcSchemas.signInRestart.output.Type, BotPlatformError>;
    readonly signInList: (
      input: typeof BotPlatformRpcSchemas.signInList.input.Type,
    ) => Effect.Effect<typeof BotPlatformRpcSchemas.signInList.output.Type, BotPlatformError>;
    readonly botsMarkRead: (
      input: typeof BotPlatformRpcSchemas.botsMarkRead.input.Type,
    ) => Effect.Effect<typeof BotPlatformRpcSchemas.botsMarkRead.output.Type, BotPlatformError>;
    readonly cockpitRead: (
      input: typeof BotPlatformRpcSchemas.cockpitRead.input.Type,
    ) => Effect.Effect<typeof BotPlatformRpcSchemas.cockpitRead.output.Type, BotPlatformError>;
    readonly stateList: (
      input: typeof BotPlatformRpcSchemas.stateList.input.Type,
    ) => Effect.Effect<typeof BotPlatformRpcSchemas.stateList.output.Type, BotPlatformError>;
    readonly stateSet: (
      input: typeof BotPlatformRpcSchemas.stateSet.input.Type,
    ) => Effect.Effect<typeof BotPlatformRpcSchemas.stateSet.output.Type, BotPlatformError>;
    readonly stateDelete: (
      input: typeof BotPlatformRpcSchemas.stateDelete.input.Type,
    ) => Effect.Effect<typeof BotPlatformRpcSchemas.stateDelete.output.Type, BotPlatformError>;
    readonly decisionsList: (
      input: typeof BotPlatformRpcSchemas.decisionsList.input.Type,
    ) => Effect.Effect<typeof BotPlatformRpcSchemas.decisionsList.output.Type, BotPlatformError>;
    readonly decisionsResolve: (
      input: typeof BotPlatformRpcSchemas.decisionsResolve.input.Type,
    ) => Effect.Effect<typeof BotPlatformRpcSchemas.decisionsResolve.output.Type, BotPlatformError>;
    readonly autonomyGetPolicy: (
      input: typeof BotPlatformRpcSchemas.autonomyGetPolicy.input.Type,
    ) => Effect.Effect<
      typeof BotPlatformRpcSchemas.autonomyGetPolicy.output.Type,
      BotPlatformError
    >;
    readonly autonomySetPolicy: (
      input: typeof BotPlatformRpcSchemas.autonomySetPolicy.input.Type,
    ) => Effect.Effect<
      typeof BotPlatformRpcSchemas.autonomySetPolicy.output.Type,
      BotPlatformError
    >;
    readonly triggersList: (
      input: typeof BotPlatformRpcSchemas.triggersList.input.Type,
    ) => Effect.Effect<typeof BotPlatformRpcSchemas.triggersList.output.Type, BotPlatformError>;
    readonly triggersCreate: (
      input: typeof BotPlatformRpcSchemas.triggersCreate.input.Type,
    ) => Effect.Effect<typeof BotPlatformRpcSchemas.triggersCreate.output.Type, BotPlatformError>;
    readonly triggersUpdate: (
      input: typeof BotPlatformRpcSchemas.triggersUpdate.input.Type,
    ) => Effect.Effect<typeof BotPlatformRpcSchemas.triggersUpdate.output.Type, BotPlatformError>;
    readonly triggersDelete: (
      input: typeof BotPlatformRpcSchemas.triggersDelete.input.Type,
    ) => Effect.Effect<typeof BotPlatformRpcSchemas.triggersDelete.output.Type, BotPlatformError>;
    readonly triggersRunNow: (
      input: typeof BotPlatformRpcSchemas.triggersRunNow.input.Type,
    ) => Effect.Effect<typeof BotPlatformRpcSchemas.triggersRunNow.output.Type, BotPlatformError>;
    readonly triggerWebhook: (input: {
      readonly webhookKey: string;
      readonly payload?: string | undefined;
    }) => Effect.Effect<
      {
        readonly status: BotLoopRun["status"] | "disabled";
        readonly runId: BotLoopRunId | null;
      },
      BotPlatformError
    >;
    readonly workersList: (
      input: typeof BotPlatformRpcSchemas.workersList.input.Type,
    ) => Effect.Effect<typeof BotPlatformRpcSchemas.workersList.output.Type, BotPlatformError>;
    readonly loopRunsList: (
      input: typeof BotPlatformRpcSchemas.loopRunsList.input.Type,
    ) => Effect.Effect<typeof BotPlatformRpcSchemas.loopRunsList.output.Type, BotPlatformError>;
    readonly usageRecord: (
      input: typeof BotPlatformRpcSchemas.usageRecord.input.Type,
    ) => Effect.Effect<typeof BotPlatformRpcSchemas.usageRecord.output.Type, BotPlatformError>;
    readonly usageList: (
      input: typeof BotPlatformRpcSchemas.usageList.input.Type,
    ) => Effect.Effect<typeof BotPlatformRpcSchemas.usageList.output.Type, BotPlatformError>;
    readonly usageSummary: (
      input: typeof BotPlatformRpcSchemas.usageSummary.input.Type,
    ) => Effect.Effect<typeof BotPlatformRpcSchemas.usageSummary.output.Type, BotPlatformError>;
    readonly playbooksList: (
      input: typeof BotPlatformRpcSchemas.playbooksList.input.Type,
    ) => Effect.Effect<typeof BotPlatformRpcSchemas.playbooksList.output.Type, BotPlatformError>;
    readonly playbooksRead: (
      input: typeof BotPlatformRpcSchemas.playbooksRead.input.Type,
    ) => Effect.Effect<typeof BotPlatformRpcSchemas.playbooksRead.output.Type, BotPlatformError>;
    readonly playbooksSave: (
      input: typeof BotPlatformRpcSchemas.playbooksSave.input.Type,
    ) => Effect.Effect<typeof BotPlatformRpcSchemas.playbooksSave.output.Type, BotPlatformError>;
    readonly playbooksDelete: (
      input: typeof BotPlatformRpcSchemas.playbooksDelete.input.Type,
    ) => Effect.Effect<typeof BotPlatformRpcSchemas.playbooksDelete.output.Type, BotPlatformError>;
    readonly subscribe: Stream.Stream<BotPlatformPushEvent>;
    readonly botMcpRuntime: BotSystemMcpRuntime;
    readonly t3AppBridge: BotT3AppBridge;
  }
>()("t3/botPlatform/BotPlatformServer") {}

export const layer = Layer.effect(
  BotPlatformServer,
  Effect.gen(function* () {
    const registry = yield* BotRegistryServiceModule.BotRegistryService;
    const sessions = yield* BotSessionServiceModule.BotSessionService;
    const cockpit = yield* BotCockpitServiceModule.BotCockpitService;
    const decisions = yield* BotDecisionServiceModule.BotDecisionService;
    const loops = yield* BotLoopServiceModule.BotLoopService;
    const memory = yield* BotMemoryServiceModule.BotMemoryService;
    const playbooks = yield* BotPlaybookServiceModule.BotPlaybookService;
    const reviewer = yield* BotMemoryReviewerModule.BotMemoryReviewer;
    const connections = yield* BotMcpConnectionsServiceModule.BotMcpConnectionsService;
    const events = yield* BotPlatformEventBus;
    const projectsOption = yield* Effect.serviceOption(ProjectService.ProjectService);
    const providerRegistryOption = yield* Effect.serviceOption(
      ProviderInstanceRegistry.ProviderInstanceRegistry,
    );
    const launchThreadOption = yield* Effect.serviceOption(ThreadLaunchService.ThreadLaunchService);
    const threadManagementOption = yield* Effect.serviceOption(
      ThreadManagementService.ThreadManagementService,
    );
    const threadProjectionsOption = yield* Effect.serviceOption(ProjectionStore.ProjectionStoreV2);
    const milestoneHubOption = yield* Effect.serviceOption(MilestoneHub.MilestoneHub);
    const mcpSessionsOption = yield* Effect.serviceOption(McpSessionRegistry.McpSessionRegistry);
    const workspaceContextRegistryOption = yield* Effect.serviceOption(BotWorkspaceContextRegistry);
    const workerLifecycleRegistryOption = yield* Effect.serviceOption(BotWorkerLifecycleRegistry);
    const usageLogOption = yield* Effect.serviceOption(BotUsageLogServiceModule.BotUsageLogService);
    const awarenessRelayOption = yield* Effect.serviceOption(
      AgentAwarenessRelayModule.AgentAwarenessRelay,
    );
    const fileSystemOption = yield* Effect.serviceOption(FileSystem.FileSystem);
    const pathOption = yield* Effect.serviceOption(Path.Path);
    const fileSystem = fileSystemOption._tag === "Some" ? fileSystemOption.value : undefined;
    const path = pathOption._tag === "Some" ? pathOption.value : undefined;
    const syncMirrorForBot = (botId: BotId) =>
      syncWorkspaceMemoryMirror({
        botId,
        registry,
        memory,
        fileSystem,
        path,
      });
    const syncMirrorForFact = (fact: { readonly botId: BotId | null }) =>
      fact.botId !== null
        ? syncMirrorForBot(fact.botId)
        : registry.listBots().pipe(
            Effect.flatMap((list) =>
              Effect.forEach(
                list.bots.filter((bot) => bot.deletedAt === null),
                (bot) => syncMirrorForBot(bot.id),
                { discard: true },
              ),
            ),
            Effect.ignore,
          );
    const loadBoundProjectIds = (botId: BotId) =>
      registry.listProjectBindings({ botId }).pipe(
        Effect.map((result) => result.bindings.map((binding) => binding.projectId)),
        Effect.orElseSucceed(() => []),
      );
    // Telemetry is strictly observational: best-effort writes that never block or fail an RPC.
    const trackUsage = (event: BotUsageRecordItem) =>
      usageLogOption._tag === "Some" ? usageLogOption.value.recordBestEffort(event) : Effect.void;
    const config = yield* ServerConfig.ServerConfig;
    const random = yield* SecureRandom.SecureRandom;
    const serverScope = yield* Effect.scope;
    const nowIso = DateTime.formatIso(yield* DateTime.now);

    yield* connections.expireStaleCards(nowIso).pipe(
      Effect.tap(() => publish(events, "signInCardChanged")),
      Effect.catchCause(() => Effect.void),
    );
    yield* decisions.expireStaleDecisions(nowIso).pipe(
      Effect.tap((expired) => (expired > 0 ? publish(events, "decisionsChanged") : Effect.void)),
      Effect.catchCause(() => Effect.void),
    );
    const loadProviderSnapshots = () =>
      providerRegistryOption._tag === "Some"
        ? providerRegistryOption.value.listInstances.pipe(
            Effect.flatMap((instances) =>
              Effect.forEach(instances, (instance) =>
                instance.snapshot.getSnapshot.pipe(Effect.option),
              ),
            ),
            Effect.map((items) =>
              items.flatMap((item) => (item._tag === "Some" ? [item.value] : [])),
            ),
            Effect.orElseSucceed(() => [] as ReadonlyArray<ServerProvider>),
          )
        : Effect.succeed([] as ReadonlyArray<ServerProvider>);

    const resolveLiveThreadShell = (threadId: ThreadId) =>
      threadProjectionsOption._tag !== "Some"
        ? Effect.succeed(null)
        : threadProjectionsOption.value.getThreadShell(threadId).pipe(
            Effect.map((shell) =>
              shell === null || shell.deletedAt !== null || shell.archivedAt !== null
                ? null
                : shell,
            ),
            Effect.orElseSucceed(() => null),
          );

    const resolveActiveMainThreadShell = Effect.fn(
      "BotPlatformServer.resolveActiveMainThreadShell",
    )(function* (botId: BotId) {
      if (threadProjectionsOption._tag !== "Some") return null;
      const conversation = yield* sessions
        .getMainConversation({ botId })
        .pipe(Effect.orElseSucceed(() => null));
      const activeSession =
        conversation === null
          ? undefined
          : (conversation.sessions.find((s) => s.id === conversation.activeSessionId) ??
            conversation.sessions.at(-1));
      if (activeSession === undefined) return null;
      return yield* resolveLiveThreadShell(activeSession.threadId);
    });

    const resolveActiveMainThreadId = Effect.fn("BotPlatformServer.resolveActiveMainThreadId")(
      function* (botId: BotId) {
        const conversation = yield* sessions
          .getMainConversation({ botId })
          .pipe(Effect.orElseSucceed(() => null));
        const activeSession =
          conversation === null
            ? undefined
            : (conversation.sessions.find(
                (session) => session.id === conversation.activeSessionId,
              ) ?? conversation.sessions.at(-1));
        return activeSession?.threadId ?? null;
      },
    );

    const publishDecisionAwarenessThreads = (threadIds: ReadonlyArray<ThreadId>) => {
      const uniqueThreadIds = [...new Set(threadIds)];
      return awarenessRelayOption._tag === "Some" && uniqueThreadIds.length > 0
        ? Effect.forEach(uniqueThreadIds, awarenessRelayOption.value.publishThread, {
            discard: true,
          }).pipe(Effect.ignore)
        : Effect.void;
    };

    const registerDecisionAwareness = Effect.fn("BotPlatformServer.registerDecisionAwareness")(
      function* (input: {
        readonly botId: BotId;
        readonly decisionId: string;
        readonly threadId: ThreadId | null;
        readonly createdAt: string;
      }) {
        const threadId = input.threadId ?? (yield* resolveActiveMainThreadId(input.botId));
        if (threadId === null) return;
        yield* publishDecisionAwarenessThreads(
          upsertPendingBotDecision({
            decisionId: input.decisionId,
            botId: input.botId,
            threadId,
            createdAt: input.createdAt,
          }),
        );
      },
      (effect) => effect.pipe(Effect.ignore),
    );

    const removeDecisionAwareness = Effect.fn("BotPlatformServer.removeDecisionAwareness")(
      function* (decisionId: string) {
        yield* publishDecisionAwarenessThreads(removePendingBotDecision(decisionId));
      },
      (effect) => effect.pipe(Effect.ignore),
    );

    const reconcileDecisionAwareness: Effect.Effect<void> = Effect.gen(function* () {
      const pending = yield* decisions
        .listDecisions({ state: "pending", limit: 200 })
        .pipe(Effect.orElseSucceed(() => ({ decisions: [] as ReadonlyArray<BotDecision> })));
      const entries = yield* Effect.forEach(pending.decisions, (decision) =>
        Effect.map(resolveActiveMainThreadId(decision.botId), (fallbackThreadId) => {
          const threadId = decision.threadId ?? fallbackThreadId;
          return threadId === null
            ? null
            : {
                decisionId: decision.id,
                botId: decision.botId,
                threadId,
                createdAt: decision.createdAt,
              };
        }),
      );
      yield* publishDecisionAwarenessThreads(
        syncPendingBotDecisions(
          entries.filter((entry): entry is NonNullable<typeof entry> => entry !== null),
        ),
      );
    }).pipe(Effect.ignore);

    yield* reconcileDecisionAwareness;
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => clearPendingBotDecisions()).pipe(Effect.asVoid),
    );

    const queueSystemMessageToThread = Effect.fn("BotPlatformServer.queueSystemMessageToThread")(
      function* (input: {
        readonly projectId: ProjectId;
        readonly threadId: ThreadId;
        readonly commandPrefix: string;
        readonly text: string;
      }) {
        if (threadManagementOption._tag !== "Some") return false;
        const id = yield* random.uuidV4();
        const sent = yield* Effect.result(
          threadManagementOption.value.sendToThread({
            projectId: input.projectId,
            commandId: CommandId.make(`${input.commandPrefix}:${id}`),
            threadId: input.threadId,
            messageId: MessageId.make(`${input.commandPrefix}:${id}`),
            text: input.text,
            attachments: [],
            mode: "queue",
            createdBy: "system",
            creationSource: "server",
          }),
        );
        return sent._tag === "Success";
      },
      (effect) => effect.pipe(Effect.orElseSucceed(() => false)),
    );

    const publishDecisionPendingMilestone = Effect.fn(
      "BotPlatformServer.publishDecisionPendingMilestone",
    )(
      function* (event: BotDecisionPendingEvent) {
        if (milestoneHubOption._tag !== "Some") return;
        const bot = yield* registry.getBot(event.botId).pipe(Effect.orElseSucceed(() => null));
        yield* milestoneHubOption.value.publish({
          id: MilestoneId.make(`bot.decision.pending:${event.decisionId}`),
          occurredAt: event.createdAt,
          projectId: ProjectId.make(`project:bot:${event.botId}`),
          threadId: event.threadId,
          parentThreadId: null,
          actor: {
            type: "agent",
            id: event.botId,
            ...(bot === null ? {} : { label: bot.name }),
          },
          isSubagentChild: false,
          type: "thread.needs_input",
          requestId: RuntimeRequestId.make(`bot-decision:${event.decisionId}`),
          kind: "approval",
        });
      },
      (effect) => effect.pipe(Effect.ignore),
    );

    const handleDecisionPending = Effect.fn("BotPlatformServer.handleDecisionPending")(
      function* (event: BotDecisionPendingEvent) {
        yield* registerDecisionAwareness(event);
        yield* publishDecisionPendingMilestone(event);
      },
      (effect) => effect.pipe(Effect.ignore),
    );

    const publishDecisionResolvedMilestone = Effect.fn(
      "BotPlatformServer.publishDecisionResolvedMilestone",
    )(
      function* (decision: BotDecision, occurredAt: string) {
        if (milestoneHubOption._tag !== "Some") return;
        yield* milestoneHubOption.value.publish({
          id: MilestoneId.make(`bot.decision.resolved:${decision.id}:${decision.state}`),
          occurredAt,
          projectId: ProjectId.make(`project:bot:${decision.botId}`),
          threadId: decision.threadId,
          parentThreadId: null,
          actor: { type: "user" },
          isSubagentChild: false,
          type: "thread.input_resolved",
          requestId: RuntimeRequestId.make(`bot-decision:${decision.id}`),
          kind: "approval",
          resolution:
            decision.state === "expired"
              ? "expired"
              : decision.state === "rejected"
                ? "cancelled"
                : "resolved",
        });
      },
      (effect) => effect.pipe(Effect.ignore),
    );

    const publishRoutineMilestone = Effect.fn("BotPlatformServer.publishRoutineMilestone")(
      function* (input: {
        readonly botId: BotId;
        readonly runId: BotLoopRunId;
        readonly threadId: ThreadId;
        readonly outcome: "completed" | "failed";
        readonly occurredAt: string;
      }) {
        if (milestoneHubOption._tag !== "Some") return;
        const bot = yield* registry.getBot(input.botId).pipe(Effect.orElseSucceed(() => null));
        yield* milestoneHubOption.value.publish({
          id: MilestoneId.make(`bot.routine.${input.outcome}:${input.runId}`),
          occurredAt: input.occurredAt,
          projectId: ProjectId.make(`project:bot:${input.botId}`),
          threadId: input.threadId,
          parentThreadId: null,
          actor: {
            type: "agent",
            id: input.botId,
            ...(bot === null ? {} : { label: bot.name }),
          },
          isSubagentChild: false,
          type: "thread.run_settled",
          runId: RunId.make(`bot-loop-run:${input.runId}`),
          outcome: input.outcome,
        });
      },
      (effect) => effect.pipe(Effect.ignore),
    );

    const archiveRoutineThread = Effect.fn("BotPlatformServer.archiveRoutineThread")(
      function* (threadId: ThreadId) {
        if (threadManagementOption._tag !== "Some") return;
        const id = yield* random.uuidV4();
        yield* threadManagementOption.value
          .dispatch({
            type: "thread.archive",
            commandId: CommandId.make(`bot-routine-archive:${id}`),
            threadId,
          })
          .pipe(Effect.ignore);
      },
      (effect) => effect.pipe(Effect.ignore),
    );

    const archiveExpiredRoutineSessions = Effect.fn(
      "BotPlatformServer.archiveExpiredRoutineSessions",
    )(
      function* (atIso: string) {
        const cutoffIso = DateTime.formatIso(
          DateTime.makeUnsafe(
            DateTime.toEpochMillis(DateTime.makeUnsafe(atIso)) - BOT_ROUTINE_SESSION_MAX_AGE_MS,
          ),
        );
        const expiredSessions = yield* sessions.listExpiredRoutineSessions(cutoffIso);
        if (expiredSessions.length === 0) return;
        let archivedCount = 0;
        for (const routineSession of expiredSessions) {
          const shell = yield* resolveLiveThreadShell(routineSession.threadId);
          // Do not archive a routine thread while a run is actively executing in it.
          if (shell !== null && shell.activeRunId !== null) continue;
          yield* sessions.archiveSession({ sessionId: routineSession.id, endedAt: atIso });
          if (shell !== null) {
            yield* archiveRoutineThread(shell.id);
          }
          archivedCount += 1;
          yield* trackUsage({
            surface: "server",
            category: "loop",
            eventType: "loop.routine_session_archived",
            botId: routineSession.botId,
            sessionId: routineSession.id,
            threadId: routineSession.threadId,
          });
        }
        if (archivedCount > 0) {
          yield* publish(events, "botsChanged");
        }
      },
      (effect) => effect.pipe(Effect.ignoreCause({ log: true })),
    );

    const ensureRoutineSideSession = Effect.fn("BotPlatformServer.ensureRoutineSideSession")(
      function* (bot: BotProfile, atIso: string) {
        const existing = yield* sessions
          .findActiveRoutineSession(bot.id)
          .pipe(Effect.orElseSucceed(() => ({ _tag: "None" as const })));
        if (existing._tag === "Some") {
          const ageMs =
            DateTime.toEpochMillis(DateTime.makeUnsafe(atIso)) -
            DateTime.toEpochMillis(DateTime.makeUnsafe(existing.value.startedAt));
          const shell = yield* resolveLiveThreadShell(existing.value.threadId);
          if (shell !== null && ageMs < BOT_ROUTINE_SESSION_MAX_AGE_MS) {
            return { threadId: shell.id, projectId: shell.projectId };
          }
          // Older than 3 days or thread missing/archived: close the old side session and rotate.
          if (shell === null || shell.activeRunId === null) {
            yield* sessions
              .archiveSession({ sessionId: existing.value.id, endedAt: atIso })
              .pipe(Effect.ignore);
            if (shell !== null) {
              yield* archiveRoutineThread(shell.id);
            }
          } else {
            return { threadId: shell.id, projectId: shell.projectId };
          }
        }
        if (projectsOption._tag !== "Some" || launchThreadOption._tag !== "Some") {
          return null;
        }
        const snapshots = yield* loadProviderSnapshots();
        const preferredModel = bot.loopModelSelection ?? bot.modelSelection;
        const resolvedModel = resolveBotSessionModelSelection(preferredModel, snapshots);
        if (!resolvedModel.ok) {
          return yield* new BotPlatformError({ detail: resolvedModel.detail });
        }
        const dedicatedProjectId = ProjectId.make(`project:bot:${bot.id}`);
        const bootstrapped = yield* projectsOption.value.bootstrap({
          commandId: CommandId.make(`bot-project:${yield* random.uuidV4()}`),
          projectId: dedicatedProjectId,
          title: `Bot: ${bot.name}`,
          workspaceRoot: bot.workspacePath,
          createWorkspaceRootIfMissing: true,
          defaultModelSelection: resolvedModel.modelSelection,
          scripts: [],
          trackedFolders: [],
        });
        const launched = yield* launchThreadOption.value.launch({
          commandId: CommandId.make(`bot-routine:${yield* random.uuidV4()}`),
          projectId: bootstrapped.project.id,
          title: `${bot.name} · ${BOT_ROUTINE_SESSION_TITLE}`,
          modelSelection: resolvedModel.modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          workspaceStrategy: { type: "root" },
          createdBy: "system",
          creationSource: "server",
          generateTitle: false,
        });
        yield* sessions.attachSideSession({
          botId: bot.id,
          threadId: launched.threadId,
          title: BOT_ROUTINE_SESSION_TITLE,
        });
        yield* publish(events, "botsChanged");
        return { threadId: launched.threadId, projectId: bootstrapped.project.id };
      },
    );

    const escalateCircuitBreakerPause = Effect.fn("BotPlatformServer.escalateCircuitBreakerPause")(
      function* (input: { readonly botId: BotId; readonly trigger: BotTrigger }) {
        yield* registry.setUnread({ botId: input.botId, unread: true }).pipe(Effect.ignore);
        yield* publish(events, "loopsChanged");
        yield* publish(events, "botsChanged");
        yield* trackUsage({
          surface: "server",
          category: "loop",
          eventType: "loop.circuit_breaker_paused",
          botId: input.botId,
          outcome: "error",
          payload: {
            triggerId: input.trigger.id,
            triggerName: input.trigger.name,
            consecutiveFailures: input.trigger.consecutiveFailures,
          },
        });
        const mainShell = yield* resolveActiveMainThreadShell(input.botId);
        if (mainShell !== null) {
          yield* queueSystemMessageToThread({
            projectId: mainShell.projectId,
            threadId: mainShell.id,
            commandPrefix: "bot-loop-circuit-breaker",
            text: formatLoopCircuitBreakerPrompt(input.trigger),
          });
        }
      },
      (effect) => effect.pipe(Effect.ignoreCause({ log: true })),
    );

    const finishLoopRunWithEscalation = Effect.fn("BotPlatformServer.finishLoopRunWithEscalation")(
      function* (input: {
        readonly botId: BotId;
        readonly fallbackRun: BotLoopRun;
        readonly finish: Parameters<
          BotLoopServiceModule.BotLoopService["Service"]["finishLoopRunWithCircuitBreaker"]
        >[0];
      }) {
        const finished = yield* loops
          .finishLoopRunWithCircuitBreaker(input.finish)
          .pipe(Effect.orElseSucceed(() => null));
        if (finished === null) return input.fallbackRun;
        if (finished.autoPausedTrigger !== null) {
          yield* escalateCircuitBreakerPause({
            botId: input.botId,
            trigger: finished.autoPausedTrigger,
          });
        }
        return finished.run;
      },
    );

    const executeClaimedLoopRun = Effect.fn("BotPlatformServer.executeClaimedLoopRun")(
      function* (input: {
        readonly botId: BotId;
        readonly trigger: BotTrigger | null;
        readonly run: BotLoopRun;
        readonly webhookPayload?: string | undefined;
      }): Effect.fn.Return<BotLoopRun> {
        const atIso = DateTime.formatIso(yield* DateTime.now);
        const bot = yield* registry.getBot(input.botId).pipe(Effect.orElseSucceed(() => null));
        if (bot === null || bot.deletedAt !== null) {
          const failed = yield* loops
            .finishLoopRun({
              runId: input.run.id,
              status: "failed",
              summary: "Bot no longer exists.",
              notifiedUser: false,
              finishedAt: atIso,
            })
            .pipe(Effect.orElseSucceed(() => input.run));
          yield* publish(events, "loopsChanged");
          return failed;
        }
        let preflightOutput: string | undefined;
        const preflightCommand = input.trigger?.preflightCommand ?? null;
        if (preflightCommand !== null && preflightCommand.trim().length > 0) {
          const preflight = yield* runBotLoopPreflight({
            command: preflightCommand,
            cwd: bot.workspacePath,
            botId: bot.id,
            triggerId: input.trigger?.id ?? null,
            webhookPayload: input.webhookPayload,
          });
          if (preflight.status === "noop") {
            const summary =
              preflight.output.length > 0
                ? compactRoutineText(`Preflight no-op: ${preflight.output}`)
                : `Preflight exited ${preflight.exitCode} (0-token no-op).`;
            const finished = yield* loops
              .finishLoopRun({
                runId: input.run.id,
                status: "skipped_noop",
                summary,
                notifiedUser: false,
                finishedAt: DateTime.formatIso(yield* DateTime.now),
              })
              .pipe(Effect.orElseSucceed(() => input.run));
            yield* publish(events, "loopsChanged");
            yield* trackUsage({
              surface: "server",
              category: "loop",
              eventType: "loop.preflight_noop",
              botId: bot.id,
              outcome: "skipped",
              payload: { exitCode: preflight.exitCode },
            });
            return finished;
          }
          if (preflight.status === "failed") {
            const finished = yield* finishLoopRunWithEscalation({
              botId: bot.id,
              fallbackRun: input.run,
              finish: {
                runId: input.run.id,
                status: "failed",
                summary: preflight.detail,
                notifiedUser: true,
                finishedAt: DateTime.formatIso(yield* DateTime.now),
              },
            });
            yield* registry.setUnread({ botId: bot.id, unread: true }).pipe(Effect.ignore);
            yield* publish(events, "loopsChanged");
            yield* publish(events, "botsChanged");
            yield* trackUsage({
              surface: "server",
              category: "loop",
              eventType: "loop.preflight_failed",
              botId: bot.id,
              outcome: "error",
            });
            return finished;
          }
          preflightOutput = preflight.output;
        }

        // In lightweight server test rigs without orchestration wired, leave the claimed run active.
        if (threadManagementOption._tag !== "Some") {
          return input.run;
        }

        const routineSessionResult = yield* Effect.result(ensureRoutineSideSession(bot, atIso));
        if (routineSessionResult._tag === "Failure" || routineSessionResult.success === null) {
          const detail =
            routineSessionResult._tag === "Failure"
              ? `Could not start routine side session: ${
                  routineSessionResult.failure instanceof Error
                    ? routineSessionResult.failure.message
                    : String(routineSessionResult.failure)
                }`
              : "Routine side session launcher is unavailable.";
          const finished = yield* finishLoopRunWithEscalation({
            botId: bot.id,
            fallbackRun: input.run,
            finish: {
              runId: input.run.id,
              status: "failed",
              summary: detail,
              notifiedUser: true,
              finishedAt: DateTime.formatIso(yield* DateTime.now),
            },
          });
          yield* registry.setUnread({ botId: bot.id, unread: true }).pipe(Effect.ignore);
          yield* publish(events, "loopsChanged");
          yield* publish(events, "botsChanged");
          return finished;
        }

        const target = routineSessionResult.success;
        const boundRun = yield* loops
          .setLoopRunWorkerThread({ runId: input.run.id, workerThreadId: target.threadId })
          .pipe(Effect.orElseSucceed(() => input.run));
        const routinePrompt = formatRoutinePrompt({
          triggerName: input.trigger?.name ?? "Manual check",
          triggerKind: input.trigger?.kind ?? "manual",
          prompt:
            input.trigger?.prompt ??
            "Review your Cockpit, active work, and pending checks; report only if something needs attention.",
          preflightOutput,
          webhookPayload: input.webhookPayload,
        });
        const queued = yield* queueSystemMessageToThread({
          projectId: target.projectId,
          threadId: target.threadId,
          commandPrefix: "bot-routine-run",
          text: routinePrompt,
        });
        if (!queued) {
          const finished = yield* finishLoopRunWithEscalation({
            botId: bot.id,
            fallbackRun: boundRun,
            finish: {
              runId: input.run.id,
              status: "failed",
              summary: "Could not enqueue routine turn onto side session.",
              notifiedUser: true,
              finishedAt: DateTime.formatIso(yield* DateTime.now),
            },
          });
          yield* registry.setUnread({ botId: bot.id, unread: true }).pipe(Effect.ignore);
          yield* publish(events, "loopsChanged");
          yield* publish(events, "botsChanged");
          return finished;
        }
        yield* publish(events, "loopsChanged");
        yield* trackUsage({
          surface: "server",
          category: "loop",
          eventType: "loop.routine_dispatched",
          botId: bot.id,
          threadId: target.threadId,
          payload: {
            kind: input.trigger?.kind ?? "manual",
            hadPreflight: preflightCommand !== null,
          },
        });
        return boundRun;
      },
      (effect, input) => effect.pipe(Effect.orElseSucceed(() => input.run)),
    );

    const tick = Effect.gen(function* () {
      const at = DateTime.formatIso(yield* DateTime.now);
      const expired = yield* connections.expireStaleCards(at);
      if (expired > 0) yield* publish(events, "signInCardChanged");
      const expiredDecisions = yield* decisions.expireStaleDecisions(at);
      if (expiredDecisions > 0) {
        yield* publish(events, "decisionsChanged");
        yield* reconcileDecisionAwareness;
      }
      yield* archiveExpiredRoutineSessions(at);
      const botList = yield* registry.listBots();
      const maxRunsPerDayByBot = new Map<string, number>();
      for (const bot of botList.bots) {
        const policy = yield* decisions.getAutonomyPolicy({ botId: bot.id });
        maxRunsPerDayByBot.set(bot.id, policy.maxRunsPerDay);
      }
      const claimed = yield* loops.claimDueTriggers({
        nowIso: at,
        maxRunsPerDayByBot: (botId) =>
          maxRunsPerDayByBot.get(botId) ?? BotDecisionServiceModule.DEFAULT_MAX_RUNS_PER_DAY,
      });
      if (claimed.length > 0) {
        yield* publish(events, "loopsChanged");
        yield* trackUsage({
          surface: "server",
          category: "loop",
          eventType: "loop.due_claimed",
          payload: { count: claimed.length },
        });
        for (const item of claimed) {
          yield* executeClaimedLoopRun({
            botId: item.trigger.botId,
            trigger: item.trigger,
            run: item.run,
          }).pipe(Effect.forkIn(serverScope));
        }
      }
      const reviewed = yield* reviewer.evaluateDueBots(at);
      if (reviewed.length > 0) {
        for (const item of reviewed) {
          yield* syncMirrorForBot(item.botId);
        }
        yield* publish(events, "memoryChanged");
      }
    }).pipe(Effect.catchCause(() => Effect.void));
    yield* Effect.repeat(tick, Schedule.spaced("30 seconds")).pipe(Effect.forkScoped);

    const t3AppBridge = makeBotT3AppBridge({
      registry,
      sessions,
      port: config.port,
      ...(projectsOption._tag === "Some" ? { projects: projectsOption.value } : {}),
      ...(threadProjectionsOption._tag === "Some"
        ? {
            threads: {
              getShellSnapshot: () =>
                threadProjectionsOption.value.getShellSnapshot({ location: "active" }),
              getThreadShell: (threadId) => threadProjectionsOption.value.getThreadShell(threadId),
              countPendingRequests: (threadId) =>
                threadProjectionsOption.value
                  .getThreadRecords(threadId, ["runtimeRequests"], {
                    runtimeRequestStatuses: ["pending"],
                  })
                  .pipe(
                    Effect.map((records) => records.runtimeRequests.length),
                    Effect.orElseSucceed(() => 0),
                  ),
            },
          }
        : {}),
      ...(mcpSessionsOption._tag === "Some" ? { mcpSessions: mcpSessionsOption.value } : {}),
      onWorkerLaunched: Effect.fn("BotPlatformServer.onWorkerLaunched")(
        function* ({ botId, workerThreadId, projectId, purpose }) {
          const now = DateTime.formatIso(yield* DateTime.now);
          yield* loops.trackWorkerThread({
            botId,
            workerThreadId,
            ...(projectId === null ? {} : { projectId }),
            purpose,
          });
          yield* publish(events, "loopsChanged");
          yield* trackUsage({
            surface: "server",
            category: "worker",
            eventType: "worker.tracked",
            botId,
            threadId: workerThreadId,
            occurredAt: now,
          });
        },
        (effect) => effect.pipe(Effect.ignore),
      ),
    });

    if (workspaceContextRegistryOption._tag === "Some") {
      yield* workspaceContextRegistryOption.value.register((botId) =>
        t3AppBridge.workContext({ botId }).pipe(
          Effect.map(formatBotWorkspaceContextBlock),
          Effect.orElseSucceed(() => null),
        ),
      );
    }

    if (workerLifecycleRegistryOption._tag === "Some") {
      const pendingWakeupsByBot = new Map<BotId, Array<BotWorkerWakeupEvent>>();
      const scheduledWakeupBots = new Set<BotId>();
      const flushBotWakeups = Effect.fn("BotPlatformServer.flushBotWakeups")(
        function* (botId: BotId) {
          const batch = pendingWakeupsByBot.get(botId);
          pendingWakeupsByBot.delete(botId);
          scheduledWakeupBots.delete(botId);
          if (batch === undefined || batch.length === 0) return;
          if (threadManagementOption._tag !== "Some" || threadProjectionsOption._tag !== "Some") {
            return;
          }
          const bot = yield* registry.getBot(botId).pipe(Effect.orElseSucceed(() => null));
          if (bot === null || bot.deletedAt !== null) return;
          if (normalizeBotAppAccess(bot.appAccess).level === "off") return;
          const shell = yield* resolveActiveMainThreadShell(botId);
          if (shell === null) return;
          const sent = yield* queueSystemMessageToThread({
            projectId: shell.projectId,
            threadId: shell.id,
            commandPrefix: "bot-worker-wakeup",
            text: formatWorkerWakeupPrompt(batch),
          });
          if (sent) {
            yield* trackUsage({
              surface: "server",
              category: "worker",
              eventType: "worker.bot_woken",
              botId,
              threadId: shell.id,
              payload: { count: batch.length },
            });
          }
        },
        (effect) => effect.pipe(Effect.ignoreCause({ log: true })),
      );

      yield* workerLifecycleRegistryOption.value.register({
        readWorkerSummary: ({ workerThreadId, state }) => {
          if (threadProjectionsOption._tag !== "Some") return Effect.succeed(null);
          return threadProjectionsOption.value
            .getThreadRecords(workerThreadId, ["messages", "runtimeRequests"])
            .pipe(
              Effect.map((records) => {
                if (state === "waiting_approval") {
                  const pending = records.runtimeRequests.filter((req) => req.status === "pending");
                  if (pending.length > 0) {
                    const kinds = [...new Set(pending.map((req) => req.kind))].join(", ");
                    return `Waiting for user approval (${pending.length} pending: ${kinds}).`;
                  }
                }
                for (let index = records.messages.length - 1; index >= 0; index -= 1) {
                  const message = records.messages[index];
                  if (message?.role === "assistant" && message.text.trim().length > 0) {
                    return compactWorkerSummary(message.text);
                  }
                }
                return state === "failed"
                  ? "Worker run failed before producing a final assistant reply."
                  : null;
              }),
              Effect.orElseSucceed(() => null),
            );
        },
        notifyBot: (event) =>
          Effect.sync(() => {
            const list = pendingWakeupsByBot.get(event.botId);
            if (list === undefined) {
              pendingWakeupsByBot.set(event.botId, [event]);
            } else {
              list.push(event);
            }
            if (scheduledWakeupBots.has(event.botId)) return false;
            scheduledWakeupBots.add(event.botId);
            return true;
          }).pipe(
            Effect.flatMap((shouldSchedule) =>
              shouldSchedule
                ? Effect.sleep(WORKER_WAKEUP_BATCH_DELAY).pipe(
                    Effect.andThen(flushBotWakeups(event.botId)),
                    Effect.forkIn(serverScope),
                    Effect.asVoid,
                  )
                : Effect.void,
            ),
          ),
        onRoutineTurnCompleted: Effect.fn("BotPlatformServer.onRoutineTurnCompleted")(
          function* (event) {
            const activeRun = yield* loops
              .findActiveLoopRunByWorkerThread(event.threadId)
              .pipe(Effect.orElseSucceed(() => null));
            if (activeRun === null) return;
            const parsed = parseRoutineOutcome(event.assistantText);
            const pendingDecisions = yield* decisions
              .listDecisions({ botId: event.botId, state: "pending", limit: 5 })
              .pipe(Effect.orElseSucceed(() => ({ decisions: [] })));
            const openedDecisionDuringRun = pendingDecisions.decisions.some(
              (decision) => decision.createdAt >= activeRun.startedAt,
            );
            const notifyUser = parsed.notifyUser || openedDecisionDuringRun;
            yield* loops
              .finishLoopRun({
                runId: activeRun.id,
                status: "completed",
                summary: parsed.summary,
                notifiedUser: notifyUser,
                finishedAt: event.occurredAt,
              })
              .pipe(Effect.ignore);
            yield* publish(events, "loopsChanged");
            yield* trackUsage({
              surface: "server",
              category: "loop",
              eventType: "loop.run_completed",
              botId: event.botId,
              threadId: event.threadId,
              payload: { notifiedUser: notifyUser },
            });
            if (!notifyUser) return;
            yield* registry.setUnread({ botId: event.botId, unread: true }).pipe(Effect.ignore);
            yield* publish(events, "botsChanged");
            yield* publishRoutineMilestone({
              botId: event.botId,
              runId: activeRun.id,
              threadId: event.threadId,
              outcome: "completed",
              occurredAt: event.occurredAt,
            });
            const triggerName =
              activeRun.triggerId === null
                ? null
                : yield* loops.listTriggers({ botId: event.botId }).pipe(
                    Effect.map(
                      (list) =>
                        list.triggers.find((trigger) => trigger.id === activeRun.triggerId)?.name ??
                        null,
                    ),
                    Effect.orElseSucceed(() => null),
                  );
            const mainShell = yield* resolveActiveMainThreadShell(event.botId);
            if (mainShell !== null && mainShell.id !== event.threadId) {
              yield* queueSystemMessageToThread({
                projectId: mainShell.projectId,
                threadId: mainShell.id,
                commandPrefix: "bot-routine-escalation",
                text: formatRoutineEscalationPrompt({
                  triggerName,
                  workerThreadId: event.threadId,
                  summary: parsed.summary,
                }),
              });
            }
          },
          (effect) => effect.pipe(Effect.ignoreCause({ log: true })),
        ),
        onRoutineRunFailed: Effect.fn("BotPlatformServer.onRoutineRunFailed")(
          function* (event) {
            const activeRun = yield* loops
              .findActiveLoopRunByWorkerThread(event.threadId)
              .pipe(Effect.orElseSucceed(() => null));
            if (activeRun === null) return;
            const summary =
              event.state === "cancelled"
                ? "Routine run was cancelled."
                : "Routine run failed before producing a reply.";
            yield* finishLoopRunWithEscalation({
              botId: event.botId,
              fallbackRun: activeRun,
              finish: {
                runId: activeRun.id,
                status: "failed",
                summary,
                notifiedUser: true,
                finishedAt: event.occurredAt,
              },
            });
            yield* registry.setUnread({ botId: event.botId, unread: true }).pipe(Effect.ignore);
            yield* publish(events, "loopsChanged");
            yield* publish(events, "botsChanged");
            yield* publishRoutineMilestone({
              botId: event.botId,
              runId: activeRun.id,
              threadId: event.threadId,
              outcome: "failed",
              occurredAt: event.occurredAt,
            });
            yield* trackUsage({
              surface: "server",
              category: "loop",
              eventType: "loop.run_failed",
              botId: event.botId,
              threadId: event.threadId,
              outcome: "error",
              payload: { state: event.state },
            });
          },
          (effect) => effect.pipe(Effect.ignoreCause({ log: true })),
        ),
        onDecisionPending: (event) => handleDecisionPending(event),
      });
    }

    const userActor = { author: "user" as const, via: "app" as const };
    const botsChanged = publish(events, "botsChanged");
    const memoryChanged = publish(events, "memoryChanged");
    const connectionsChanged = publish(events, "connectionsChanged");
    const signInCardChanged = publish(events, "signInCardChanged");
    const cockpitChanged = publish(events, "cockpitChanged");
    const decisionsChanged = publish(events, "decisionsChanged");
    const loopsChanged = publish(events, "loopsChanged");
    const playbooksChanged = publish(events, "playbooksChanged");

    const syncMainThreadModelSelection = Effect.fn(
      "BotPlatformServer.syncMainThreadModelSelection",
    )(function* (botId: BotId, modelSelection: ModelSelection | null) {
      if (modelSelection === null || threadManagementOption._tag !== "Some") return;
      const conversation = yield* sessions
        .getMainConversation({ botId })
        .pipe(Effect.orElseSucceed(() => null));
      const activeMain =
        conversation?.sessions.find((s) => s.id === conversation.activeSessionId) ??
        conversation?.sessions.at(-1);
      if (activeMain === undefined) return;
      const commandId = CommandId.make(`bot-model:${yield* random.uuidV4()}`);
      yield* threadManagementOption.value
        .dispatch({
          type: "thread.model-selection.set",
          commandId,
          threadId: activeMain.threadId,
          modelSelection,
        })
        .pipe(Effect.ignoreCause({ log: true }));
    });

    const service = BotPlatformServer.of({
      botsList: () => mapRpcError(registry.listBots()),
      botsCreate: (input) =>
        mapRpcError(
          registry.createBot(input).pipe(
            Effect.tap(() => botsChanged),
            Effect.tap((result) =>
              trackUsage({
                surface: "server",
                category: "bot",
                eventType: "bot.created",
                botId: result.bot.id,
              }),
            ),
          ),
        ),
      botsUpdate: (input) =>
        mapRpcError(
          registry.updateBot(input).pipe(
            Effect.tap((result) =>
              input.modelSelection !== undefined
                ? syncMainThreadModelSelection(input.botId, result.bot.modelSelection)
                : Effect.void,
            ),
            Effect.tap(() => botsChanged),
            Effect.tap(() =>
              trackUsage({
                surface: "server",
                category: "bot",
                eventType: "bot.updated",
                botId: input.botId,
              }),
            ),
          ),
        ),
      botsDelete: (input) =>
        mapRpcError(
          registry.deleteBot(input).pipe(
            Effect.tap(() => botsChanged),
            Effect.tap(() =>
              trackUsage({
                surface: "server",
                category: "bot",
                eventType: "bot.deleted",
                botId: input.botId,
              }),
            ),
          ),
        ),
      botsSetRosterPrefs: (input) =>
        mapRpcError(registry.setRosterPrefs(input).pipe(Effect.tap(() => botsChanged))),
      botsSetPrimary: (input) =>
        mapRpcError(registry.setPrimary(input).pipe(Effect.tap(() => botsChanged))),
      sectionsList: () => mapRpcError(registry.listSections()),
      sectionsCreate: (input) =>
        mapRpcError(registry.createSection(input).pipe(Effect.tap(() => botsChanged))),
      sectionsUpdate: (input) =>
        mapRpcError(registry.updateSection(input).pipe(Effect.tap(() => botsChanged))),
      sectionsDelete: (input) =>
        mapRpcError(registry.deleteSection(input).pipe(Effect.tap(() => botsChanged))),
      projectBindingsSet: (input) =>
        mapRpcError(registry.setProjectBindings(input).pipe(Effect.tap(() => botsChanged))),
      projectBindingsList: (input) => mapRpcError(registry.listProjectBindings(input)),
      sessionsGetMainConversation: (input) => mapRpcError(sessions.getMainConversation(input)),
      sessionsStartNewSession: (input) =>
        mapRpcError(
          Effect.gen(function* () {
            const bot = yield* registry.getBot(input.botId);
            const conversation = yield* sessions.getMainConversation({ botId: input.botId });
            const existingMain =
              conversation.sessions.find((s) => s.id === conversation.activeSessionId) ??
              conversation.sessions.at(-1);
            const existingLiveThread =
              existingMain !== undefined && threadProjectionsOption._tag === "Some"
                ? yield* threadProjectionsOption.value
                    .findThread(existingMain.threadId)
                    .pipe(Effect.orElseSucceed(() => null))
                : null;

            // Fast in-place path: keep one continuous thread, rotate to a new bot_sessions row in
            // SQLite, arm freshContext for the next turn, and run memory review in the background.
            if (
              existingMain !== undefined &&
              existingLiveThread !== null &&
              existingLiveThread.deletedAt === null
            ) {
              if (existingMain.endedAt === null && existingMain.pendingFreshContext === true) {
                return { session: existingMain, endedSession: null };
              }
              const result = yield* sessions.startNewSession({
                botId: input.botId,
                threadId: existingMain.threadId,
                title: input.title,
                markPendingFreshContext: true,
              });
              yield* memory
                .markContextReset(existingMain.threadId)
                .pipe(Effect.ignoreCause({ log: true }));
              yield* syncMainThreadModelSelection(input.botId, bot.modelSelection);
              if (result.endedSession !== null) {
                yield* reviewer
                  .triggerImmediateReview({
                    botId: input.botId,
                    threadId: result.endedSession.threadId,
                  })
                  .pipe(
                    Effect.tap(() => syncMirrorForBot(input.botId)),
                    Effect.tap(() => memoryChanged),
                    Effect.ignoreCause({ log: true }),
                    Effect.forkIn(serverScope),
                  );
              }
              yield* trackUsage({
                surface: "server",
                category: "bot",
                eventType: "bot.session_started",
                botId: input.botId,
                sessionId: result.session.id,
                threadId: result.session.threadId,
                // Engine metadata only; prompts never enter usage telemetry.
                payload:
                  bot.modelSelection === null
                    ? {}
                    : {
                        instanceId: bot.modelSelection.instanceId,
                        model: bot.modelSelection.model,
                      },
              });
              yield* botsChanged;
              return result;
            }

            if (projectsOption._tag !== "Some") {
              return yield* new BotPlatformError({ detail: "Project service is unavailable." });
            }
            if (launchThreadOption._tag !== "Some") {
              return yield* new BotPlatformError({
                detail: "Thread launch service is unavailable.",
              });
            }
            const snapshots: ReadonlyArray<ServerProvider> =
              providerRegistryOption._tag === "Some"
                ? yield* providerRegistryOption.value.listInstances.pipe(
                    Effect.flatMap((instances) =>
                      Effect.forEach(instances, (instance) =>
                        instance.snapshot.getSnapshot.pipe(Effect.option),
                      ),
                    ),
                    Effect.map((items) =>
                      items.flatMap((item) => (item._tag === "Some" ? [item.value] : [])),
                    ),
                    Effect.orElseSucceed(() => [] as ReadonlyArray<ServerProvider>),
                  )
                : [];
            const resolvedModel = resolveBotSessionModelSelection(bot.modelSelection, snapshots);
            if (!resolvedModel.ok) {
              return yield* new BotPlatformError({ detail: resolvedModel.detail });
            }
            if (
              bot.modelSelection !== null &&
              (bot.modelSelection.instanceId !== resolvedModel.modelSelection.instanceId ||
                bot.modelSelection.model !== resolvedModel.modelSelection.model)
            ) {
              yield* registry
                .updateBot({ botId: bot.id, modelSelection: resolvedModel.modelSelection })
                .pipe(Effect.ignoreCause({ log: true }));
            }
            // Main bot sessions always live in the bot's own dedicated `project:bot:<id>` project,
            // never inside a user project bound for work context.
            const dedicatedProjectId = ProjectId.make(`project:bot:${bot.id}`);
            const bootstrapped = yield* projectsOption.value.bootstrap({
              commandId: CommandId.make(`bot-project:${yield* random.uuidV4()}`),
              projectId: dedicatedProjectId,
              title: `Bot: ${bot.name}`,
              workspaceRoot: bot.workspacePath,
              createWorkspaceRootIfMissing: true,
              defaultModelSelection: resolvedModel.modelSelection,
              scripts: [],
              trackedFolders: [],
            });
            const launched = yield* launchThreadOption.value
              .launch({
                commandId: CommandId.make(`bot-session:${yield* random.uuidV4()}`),
                projectId: bootstrapped.project.id,
                title: `${bot.name} session`,
                modelSelection: resolvedModel.modelSelection,
                runtimeMode: "full-access",
                interactionMode: "default",
                workspaceStrategy: { type: "root" },
                createdBy: "system",
                creationSource: "server",
                generateTitle: false,
              })
              .pipe(
                Effect.mapError((error) =>
                  typeof error === "object" &&
                  error !== null &&
                  "_tag" in error &&
                  error._tag === "ThreadManagementProviderInstanceDisabledError"
                    ? new BotPlatformError({
                        detail: `Engine "${resolvedModel.modelSelection.instanceId}" is disabled in Settings. Enable it in Settings or switch this bot's engine in Bot details.`,
                      })
                    : error,
                ),
              );
            const result = yield* sessions.startNewSession({
              botId: input.botId,
              threadId: launched.threadId,
              title: input.title,
            });
            if (result.endedSession !== null) {
              yield* reviewer
                .triggerImmediateReview({
                  botId: input.botId,
                  threadId: result.endedSession.threadId,
                })
                .pipe(
                  Effect.tap(() => syncMirrorForBot(input.botId)),
                  Effect.tap(() => memoryChanged),
                  Effect.ignoreCause({ log: true }),
                  Effect.forkIn(serverScope),
                );
            }
            yield* trackUsage({
              surface: "server",
              category: "bot",
              eventType: "bot.session_started",
              botId: input.botId,
              sessionId: result.session.id,
              threadId: result.session.threadId,
              // Engine metadata only; prompts never enter usage telemetry.
              payload: {
                instanceId: resolvedModel.modelSelection.instanceId,
                model: resolvedModel.modelSelection.model,
              },
            });
            yield* botsChanged;
            return result;
          }),
        ),
      sessionsList: (input) => mapRpcError(sessions.listSessions(input)),
      sessionsSearchHistory: (input) => mapRpcError(sessions.searchHistory(input)),
      memoryList: (input) =>
        mapRpcError(
          Effect.gen(function* () {
            const boundProjectIds =
              input.visibleToBotId === undefined
                ? undefined
                : yield* loadBoundProjectIds(input.visibleToBotId);
            return yield* memory.listFacts({
              ...input,
              ...(boundProjectIds === undefined ? {} : { boundProjectIds }),
            });
          }),
        ),
      memoryCreate: (input) =>
        mapRpcError(
          memory.createFact(input, userActor).pipe(
            Effect.tap((fact) => syncMirrorForFact(fact)),
            Effect.map((fact) => ({ fact })),
            Effect.tap(() => memoryChanged),
          ),
        ),
      memoryUpdate: (input) =>
        mapRpcError(
          memory.updateFact(input, userActor).pipe(
            Effect.tap((fact) => syncMirrorForFact(fact)),
            Effect.map((fact) => ({ fact })),
            Effect.tap(() => memoryChanged),
          ),
        ),
      memoryPause: (input) =>
        mapRpcError(
          memory.pauseFact(input, userActor).pipe(
            Effect.tap((fact) => syncMirrorForFact(fact)),
            Effect.map((fact) => ({ fact })),
            Effect.tap(() => memoryChanged),
          ),
        ),
      memoryRestore: (input) =>
        mapRpcError(
          memory.restoreFact(input, userActor).pipe(
            Effect.tap((fact) => syncMirrorForFact(fact)),
            Effect.map((fact) => ({ fact })),
            Effect.tap(() => memoryChanged),
          ),
        ),
      memoryForget: (input) =>
        mapRpcError(
          memory.forgetFact(input, userActor).pipe(
            Effect.tap((fact) => syncMirrorForFact(fact)),
            Effect.map((fact) => ({ fact })),
            Effect.tap(() => memoryChanged),
          ),
        ),
      memoryRecall: (input) =>
        mapRpcError(
          Effect.gen(function* () {
            const boundProjectIds = yield* loadBoundProjectIds(input.botId);
            return yield* memory.recallFacts({ ...input, boundProjectIds });
          }),
        ),
      memoryGetReviewSettings: (input) => mapRpcError(memory.getReviewSettings(input)),
      memorySetReviewSettings: (input) =>
        mapRpcError(memory.setReviewSettings(input).pipe(Effect.tap(() => memoryChanged))),
      connectionsList: (input) => mapRpcError(connections.listConnections(input)),
      connectionsAdd: (input) =>
        mapRpcError(
          connections.addConnection(input).pipe(
            Effect.map((connection) => ({ connection })),
            Effect.tap(() => connectionsChanged),
          ),
        ),
      connectionsRefresh: (input) =>
        mapRpcError(
          connections.refreshConnection(input).pipe(
            Effect.map((connection) => ({ connection })),
            Effect.tap(() => connectionsChanged),
          ),
        ),
      connectionsRemove: (input) =>
        mapRpcError(
          connections.removeConnection(input).pipe(
            Effect.as({ connectionId: input.connectionId }),
            Effect.tap(() => connectionsChanged),
          ),
        ),
      connectionsSetBotSwitch: (input) =>
        mapRpcError(
          connections.setBotSwitch(input).pipe(
            Effect.map((botSwitch) => ({ switch: botSwitch })),
            Effect.tap(() => connectionsChanged),
          ),
        ),
      signInStart: (input) =>
        mapRpcError(
          connections.startSignIn(input).pipe(
            Effect.map((card) => ({ card })),
            Effect.tap(() => signInCardChanged),
          ),
        ),
      signInOpen: (input) => mapRpcError(connections.openSignIn(input)),
      signInFinish: (input) =>
        mapRpcError(
          connections.finishSignIn(input).pipe(
            Effect.map((card) => ({ card })),
            Effect.tap(() => signInCardChanged),
          ),
        ),
      signInCancel: (input) =>
        mapRpcError(
          connections.cancelSignIn(input).pipe(
            Effect.map((card) => ({ card })),
            Effect.tap(() => signInCardChanged),
          ),
        ),
      signInRestart: (input) =>
        mapRpcError(
          connections.restartSignIn(input).pipe(
            Effect.map((card) => ({ card })),
            Effect.tap(() => signInCardChanged),
          ),
        ),
      signInList: (input) =>
        mapRpcError(
          Effect.gen(function* () {
            // Expire here too, or this read would hide the expiry from the next tick's push.
            const expired = yield* connections.expireStaleCards(
              DateTime.formatIso(yield* DateTime.now),
            );
            if (expired > 0) yield* signInCardChanged;
            return { cards: yield* connections.listSignInCards(input) };
          }),
        ),
      botsMarkRead: (input) =>
        mapRpcError(
          registry.setUnread({ botId: input.botId, unread: false }).pipe(
            Effect.tap(() => botsChanged),
            Effect.tap(() =>
              trackUsage({
                surface: "server",
                category: "bot",
                eventType: "bot.marked_read",
                botId: input.botId,
              }),
            ),
          ),
        ),
      cockpitRead: (input) =>
        mapRpcError(
          Effect.gen(function* () {
            const bot = yield* registry.getBot(input.botId);
            const snapshot = yield* cockpit.readAppSnapshot({
              botId: input.botId,
              workspacePath: bot.workspacePath,
            });
            yield* trackUsage({
              surface: "server",
              category: "cockpit",
              eventType: "cockpit.read",
              botId: input.botId,
              payload: { hasApp: snapshot.hasApp, stateCount: snapshot.state.length },
            });
            return snapshot;
          }),
        ),
      stateList: (input) => mapRpcError(cockpit.listState(input)),
      stateSet: (input) =>
        mapRpcError(
          cockpit.setState({ ...input, updatedBy: "user" }).pipe(
            Effect.map((entry) => ({ entry })),
            Effect.tap(() => cockpitChanged),
            Effect.tap(() =>
              trackUsage({
                surface: "server",
                category: "cockpit",
                eventType: "cockpit.state_set",
                botId: input.botId,
                payload: { key: input.key, updatedBy: "user" },
              }),
            ),
          ),
        ),
      stateDelete: (input) =>
        mapRpcError(
          cockpit.deleteState(input).pipe(
            Effect.map((deleted) => ({ botId: input.botId, key: input.key, deleted })),
            Effect.tap(() => cockpitChanged),
            Effect.tap(() =>
              trackUsage({
                surface: "server",
                category: "cockpit",
                eventType: "cockpit.state_deleted",
                botId: input.botId,
                payload: { key: input.key },
              }),
            ),
          ),
        ),
      decisionsList: (input) =>
        mapRpcError(
          Effect.gen(function* () {
            // Expire here too, or this read would hide the expiry from the next tick's push.
            const expired = yield* decisions.expireStaleDecisions(
              DateTime.formatIso(yield* DateTime.now),
            );
            if (expired > 0) {
              yield* decisionsChanged;
              yield* reconcileDecisionAwareness;
            }
            return yield* decisions.listDecisions(input);
          }),
        ),
      decisionsResolve: (input) =>
        mapRpcError(
          Effect.gen(function* () {
            const result = yield* decisions.resolveDecision(input);
            yield* removeDecisionAwareness(result.decision.id);
            yield* decisionsChanged;
            yield* botsChanged;
            yield* trackUsage({
              surface: "server",
              category: "decision",
              eventType: "decision.resolved",
              botId: result.decision.botId,
              ...(result.decision.threadId === null ? {} : { threadId: result.decision.threadId }),
              payload: {
                resolution: input.resolution,
                state: result.decision.state,
                promotedActionClass: result.promotedActionClass,
                risk: result.decision.risk,
                actionKind: result.decision.actionKind,
              },
            });
            // When the user approves a gated external MCP tool call, execute it immediately once.
            let executionOutcome: { readonly ok: boolean; readonly text: string } | null = null;
            if (
              (input.resolution === "approve" || input.resolution === "approve_auto") &&
              result.decision.actionKind === "mcp_tool"
            ) {
              const parsed = decodeMcpToolProposedAction(result.decision.proposedActionJson);
              if (
                parsed._tag === "Some" &&
                parsed.value.serviceKey.trim().length > 0 &&
                parsed.value.serviceKey !== BOT_T3_CODE_SERVICE_KEY &&
                parsed.value.toolName.trim().length > 0
              ) {
                const claimed = yield* decisions
                  .markExecuted({ decisionId: result.decision.id })
                  .pipe(Effect.orElseSucceed(() => false));
                if (claimed) {
                  const callResult = yield* Effect.result(
                    connections.callToolForBot({
                      botId: result.decision.botId,
                      serviceKey: parsed.value.serviceKey,
                      toolName: parsed.value.toolName,
                      arguments: parsed.value.arguments,
                    }),
                  );
                  executionOutcome =
                    callResult._tag === "Success"
                      ? {
                          ok: callResult.success.status === "ok",
                          text: callResult.success.text,
                        }
                      : {
                          ok: false,
                          text:
                            callResult.failure instanceof Error
                              ? callResult.failure.message
                              : String(callResult.failure),
                        };
                  yield* trackUsage({
                    surface: "server",
                    category: "decision",
                    eventType: "decision.executed",
                    botId: result.decision.botId,
                    ...(result.decision.threadId === null
                      ? {}
                      : { threadId: result.decision.threadId }),
                    outcome: executionOutcome.ok ? "ok" : "error",
                    payload: {
                      serviceKey: parsed.value.serviceKey,
                      toolName: parsed.value.toolName,
                    },
                  });
                }
              }
            }
            const resolvedAt = DateTime.formatIso(yield* DateTime.now);
            yield* publishDecisionResolvedMilestone(result.decision, resolvedAt);
            const targetShell =
              (result.decision.threadId !== null
                ? yield* resolveLiveThreadShell(result.decision.threadId)
                : null) ?? (yield* resolveActiveMainThreadShell(result.decision.botId));
            if (targetShell !== null) {
              const woke = yield* queueSystemMessageToThread({
                projectId: targetShell.projectId,
                threadId: targetShell.id,
                commandPrefix: "bot-decision-resolved",
                text: formatDecisionResolvedPrompt({
                  decision: result.decision,
                  resolution: input.resolution,
                  note: input.note,
                  executionOutcome,
                }),
              });
              if (woke) {
                yield* trackUsage({
                  surface: "server",
                  category: "decision",
                  eventType: "decision.bot_woken",
                  botId: result.decision.botId,
                  threadId: targetShell.id,
                  payload: { resolution: input.resolution },
                });
              }
            }
            return {
              ...result,
              ...(executionOutcome === null
                ? {}
                : {
                    executionOutcome: executionOutcome.ok
                      ? { ok: true, summary: compactWorkerSummary(executionOutcome.text) }
                      : { ok: false, error: compactWorkerSummary(executionOutcome.text) },
                  }),
            };
          }),
        ),
      autonomyGetPolicy: (input) =>
        mapRpcError(decisions.getAutonomyPolicy(input).pipe(Effect.map((policy) => ({ policy })))),
      autonomySetPolicy: (input) =>
        mapRpcError(
          decisions.setAutonomyPolicy(input).pipe(
            Effect.map((policy) => ({ policy })),
            Effect.tap(() => decisionsChanged),
            Effect.tap((result) =>
              trackUsage({
                surface: "server",
                category: "autonomy",
                eventType: "autonomy.policy_updated",
                botId: input.botId,
                payload: {
                  level: result.policy.level,
                  maxRunsPerDay: result.policy.maxRunsPerDay,
                },
              }),
            ),
          ),
        ),
      triggersList: (input) =>
        mapRpcError(
          loops
            .listTriggers(input)
            .pipe(Effect.map((result) => ({ triggers: result.triggers.map(redactTriggerKey) }))),
        ),
      triggersCreate: (input) =>
        mapRpcError(
          Effect.gen(function* () {
            // Webhook triggers need a credential; mint one server-side when the caller omits it.
            const generatedKey =
              input.webhookKey === undefined && input.kind === "webhook"
                ? yield* random.uuidV4()
                : undefined;
            const webhookKey = (input.webhookKey ??
              generatedKey ??
              null) as BotTrigger["webhookKey"];
            const trigger = yield* loops.createTrigger({ ...input, webhookKey });
            yield* loopsChanged;
            yield* trackUsage({
              surface: "server",
              category: "loop",
              eventType: "loop.trigger_created",
              botId: input.botId,
              payload: { kind: trigger.kind },
            });
            return {
              trigger: redactTriggerKey(trigger),
              ...(trigger.kind === "webhook" && trigger.webhookKey !== null
                ? { revealedWebhookKey: trigger.webhookKey }
                : {}),
            };
          }),
        ),
      triggersUpdate: (input) =>
        mapRpcError(
          Effect.gen(function* () {
            const rotatedKey =
              input.rotateWebhookKey === true
                ? ((yield* random.uuidV4()) as BotTrigger["webhookKey"])
                : undefined;
            const trigger = yield* loops.updateTrigger({
              ...input,
              ...(rotatedKey === undefined ? {} : { webhookKey: rotatedKey }),
            });
            yield* loopsChanged;
            yield* trackUsage({
              surface: "server",
              category: "loop",
              eventType: "loop.trigger_updated",
              botId: trigger.botId,
            });
            return {
              trigger: redactTriggerKey(trigger),
              ...(rotatedKey !== undefined && trigger.kind === "webhook"
                ? { revealedWebhookKey: rotatedKey }
                : {}),
            };
          }),
        ),
      triggersDelete: (input) =>
        mapRpcError(
          loops.deleteTrigger(input).pipe(
            Effect.as({ triggerId: input.triggerId }),
            Effect.tap(() => loopsChanged),
            Effect.tap(() =>
              trackUsage({
                surface: "server",
                category: "loop",
                eventType: "loop.trigger_deleted",
                payload: { triggerId: input.triggerId },
              }),
            ),
          ),
        ),
      triggersRunNow: (input) =>
        mapRpcError(
          Effect.gen(function* () {
            const policy = yield* decisions.getAutonomyPolicy({ botId: input.botId });
            const result = yield* loops.runNow({
              botId: input.botId,
              ...(input.triggerId === undefined ? {} : { triggerId: input.triggerId }),
              nowIso: DateTime.formatIso(yield* DateTime.now),
              maxRunsPerDay: policy.maxRunsPerDay,
            });
            const effectiveRun =
              result.status === "started"
                ? yield* executeClaimedLoopRun({
                    botId: input.botId,
                    trigger: result.trigger,
                    run: result.run,
                  })
                : result.run;
            yield* loopsChanged;
            yield* trackUsage({
              surface: "server",
              category: "loop",
              eventType: "loop.trigger_run_now",
              botId: input.botId,
              payload: { status: effectiveRun.status },
            });
            return { run: effectiveRun };
          }),
        ),
      triggerWebhook: (input) =>
        mapRpcError(
          Effect.gen(function* () {
            const allTriggers = yield* loops.listTriggers({});
            const matched = allTriggers.triggers.find(
              (trigger) => trigger.webhookKey === input.webhookKey,
            );
            const policy =
              matched === undefined
                ? null
                : yield* decisions.getAutonomyPolicy({ botId: matched.botId });
            const result = yield* loops.triggerWebhook({
              webhookKey: input.webhookKey,
              nowIso: DateTime.formatIso(yield* DateTime.now),
              maxRunsPerDay:
                policy?.maxRunsPerDay ?? BotDecisionServiceModule.DEFAULT_MAX_RUNS_PER_DAY,
            });
            if (result.status !== "started" || result.run === null) {
              yield* loopsChanged;
              return { status: result.status, runId: result.run?.id ?? null };
            }
            const effectiveRun = yield* executeClaimedLoopRun({
              botId: result.trigger.botId,
              trigger: result.trigger,
              run: result.run,
              webhookPayload: input.payload,
            });
            yield* loopsChanged;
            yield* trackUsage({
              surface: "server",
              category: "loop",
              eventType: "loop.webhook_received",
              botId: result.trigger.botId,
              payload: { status: effectiveRun.status },
            });
            return { status: effectiveRun.status, runId: effectiveRun.id };
          }),
        ),
      workersList: (input) =>
        mapRpcError(loops.listTrackedWorkers(input).pipe(Effect.map((workers) => ({ workers })))),
      loopRunsList: (input) => mapRpcError(loops.listLoopRuns(input)),
      usageRecord: (input) =>
        usageLogOption._tag === "Some"
          ? mapRpcError(usageLogOption.value.recordBatch(input))
          : Effect.fail(new BotPlatformError({ detail: "Usage logging is unavailable." })),
      usageList: (input) =>
        usageLogOption._tag === "Some"
          ? mapRpcError(usageLogOption.value.listEvents(input))
          : Effect.fail(new BotPlatformError({ detail: "Usage logging is unavailable." })),
      usageSummary: (input) =>
        usageLogOption._tag === "Some"
          ? mapRpcError(usageLogOption.value.summarize(input))
          : Effect.fail(new BotPlatformError({ detail: "Usage logging is unavailable." })),
      playbooksList: (input) =>
        mapRpcError(
          Effect.gen(function* () {
            const bot = yield* registry.getBot(input.botId);
            return yield* playbooks.listPlaybooks({
              botId: input.botId,
              workspacePath: bot.workspacePath,
            });
          }),
        ),
      playbooksRead: (input) =>
        mapRpcError(
          Effect.gen(function* () {
            const bot = yield* registry.getBot(input.botId);
            return yield* playbooks.readPlaybook({
              botId: input.botId,
              workspacePath: bot.workspacePath,
              slug: input.slug,
            });
          }),
        ),
      playbooksSave: (input) =>
        mapRpcError(
          Effect.gen(function* () {
            const bot = yield* registry.getBot(input.botId);
            const saved = yield* playbooks.savePlaybook({
              botId: input.botId,
              workspacePath: bot.workspacePath,
              slug: input.slug,
              content: input.content,
            });
            yield* playbooksChanged;
            yield* trackUsage({
              surface: "server",
              category: "playbook",
              eventType: "playbook.saved",
              botId: input.botId,
              payload: {
                slug: saved.playbook.slug,
                sizeBytes: saved.playbook.sizeBytes,
              },
            });
            return saved;
          }),
        ),
      playbooksDelete: (input) =>
        mapRpcError(
          Effect.gen(function* () {
            const bot = yield* registry.getBot(input.botId);
            const deleted = yield* playbooks.deletePlaybook({
              botId: input.botId,
              workspacePath: bot.workspacePath,
              slug: input.slug,
            });
            yield* playbooksChanged;
            yield* trackUsage({
              surface: "server",
              category: "playbook",
              eventType: "playbook.deleted",
              botId: input.botId,
              payload: {
                slug: deleted.slug,
                deleted: deleted.deleted,
              },
            });
            return deleted;
          }),
        ),
      subscribe: events.subscribe,
      botMcpRuntime: makeBotSystemMcpRuntime({
        memory,
        sessions,
        registry,
        connections,
        cockpit,
        playbooks,
        decisions,
        loops,
        events,
        workContext: t3AppBridge.workContext,
        onDecisionPending: handleDecisionPending,
        generateWebhookKey: () => random.uuidV4(),
        ...(usageLogOption._tag === "Some" ? { usageLog: usageLogOption.value } : {}),
        ...(fileSystem === undefined ? {} : { fileSystem }),
        ...(path === undefined ? {} : { path }),
      }),
      t3AppBridge,
    });
    return service;
  }),
);
