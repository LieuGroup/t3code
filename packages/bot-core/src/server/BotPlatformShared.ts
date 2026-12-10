import {
  BOT_PLATFORM_PUSH_CHANNELS,
  type BotId,
  type BotPlatformPushEvent,
  type BotProfile,
  type BotSession,
  type BotTicket,
  type BotTrackedWorkerState,
  type BotUsageRecordItem,
  type ModelSelection,
  type ProjectId,
  type ThreadId,
  type TurnId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Stream from "effect/Stream";

import { writeBotCredentialFile } from "../credentials.ts";
import {
  BOT_MCP_ENDPOINT_PATH,
  BOT_MCP_THREAD_HEADER,
  BOT_ROUTINE_SESSION_TITLE,
  BOT_WORKSPACE_DIR_MODE,
} from "../constants.ts";
import {
  mintBotMcpToken,
  verifyBotMcpToken,
  type BotSystemMcpRuntime,
} from "../mcp/BotSystemMcp.ts";
import { buildBotSystemNote as buildStaticBotSystemNote } from "../registry/BotRegistryService.ts";
import * as BotCockpitServiceModule from "../cockpit/BotCockpitService.ts";
import * as BotDecisionServiceModule from "../decisions/BotDecisionService.ts";
import * as BotLoopServiceModule from "../loops/BotLoopService.ts";
import * as BotMemoryServiceModule from "../memory/BotMemoryService.ts";
import * as BotMemoryReviewerModule from "../memory/BotMemoryReviewer.ts";
import * as BotPlaybookServiceModule from "../playbooks/BotPlaybookService.ts";
import * as BotRegistryServiceModule from "../registry/BotRegistryService.ts";
import * as BotSessionServiceModule from "../sessions/BotSessionService.ts";
import * as BotTicketServiceModule from "../tickets/BotTicketService.ts";
import * as BotMcpConnectionsServiceModule from "../mcp/BotMcpConnectionsService.ts";
import * as BotUsageLogServiceModule from "../telemetry/BotUsageLogService.ts";

export { mintBotMcpToken, verifyBotMcpToken };

export class BotPlatformConfig extends Context.Service<
  BotPlatformConfig,
  {
    readonly stateDir: string;
    readonly loopbackPort: number;
  }
>()("@t3tools/bot-core/server/BotPlatformShared/BotPlatformConfig") {}

export const layerConfig = (input: { readonly stateDir: string; readonly loopbackPort: number }) =>
  Layer.succeed(BotPlatformConfig, input);

export class BotPlatformEventBus extends Context.Service<
  BotPlatformEventBus,
  {
    readonly publish: (event: BotPlatformPushEvent) => Effect.Effect<void>;
    readonly subscribe: Stream.Stream<BotPlatformPushEvent>;
  }
>()("@t3tools/bot-core/server/BotPlatformShared/BotPlatformEventBus") {}

export const layerEventBus = Layer.effect(
  BotPlatformEventBus,
  Effect.gen(function* () {
    const pubSub = yield* PubSub.unbounded<BotPlatformPushEvent>();
    return BotPlatformEventBus.of({
      publish: Effect.fn("BotPlatformEventBus.publish")((event: BotPlatformPushEvent) =>
        PubSub.publish(pubSub, event).pipe(Effect.asVoid),
      ),
      subscribe: Stream.fromPubSub(pubSub),
    });
  }),
);

export type BotWorkspaceSnapshotFn = (botId: BotId) => Effect.Effect<string | null>;

/**
 * Late-bound registry allowing `BotPlatformServer` (which has live `ProjectService` and
 * `ProjectionStoreV2`) to supply compact `<t3_workspace>` ambient snapshots to `BotPlatformHooks`
 * without introducing a circular layer dependency.
 */
export class BotWorkspaceContextRegistry extends Context.Service<
  BotWorkspaceContextRegistry,
  {
    readonly register: (provider: BotWorkspaceSnapshotFn) => Effect.Effect<void>;
    readonly snapshotForBot: BotWorkspaceSnapshotFn;
  }
>()("@t3tools/bot-core/server/BotPlatformShared/BotWorkspaceContextRegistry") {}

export const layerWorkspaceContextRegistry = Layer.effect(
  BotWorkspaceContextRegistry,
  Effect.gen(function* () {
    const ref = yield* Ref.make<BotWorkspaceSnapshotFn | null>(null);
    return BotWorkspaceContextRegistry.of({
      register: Effect.fn("BotWorkspaceContextRegistry.register")(
        (provider: BotWorkspaceSnapshotFn) => Ref.set(ref, provider),
      ),
      snapshotForBot: Effect.fn("BotWorkspaceContextRegistry.snapshotForBot")(function* (
        botId: BotId,
      ) {
        const provider = yield* Ref.get(ref);
        return provider === null ? null : yield* provider(botId);
      }),
    });
  }),
);

export interface BotWorkerWakeupEvent {
  readonly botId: BotId;
  readonly workerThreadId: ThreadId;
  readonly projectId: ProjectId | null;
  /** The Main or Ticket thread that dispatched the worker; null when it was never recorded. */
  readonly ownerThreadId: ThreadId | null;
  readonly purpose: string;
  readonly state: BotTrackedWorkerState;
  readonly summary: string | null;
  readonly occurredAt: string;
}

export interface BotRoutineTurnCompletedEvent {
  readonly botId: BotId;
  readonly threadId: ThreadId;
  readonly assistantText: string;
  readonly occurredAt: string;
}

export interface BotRoutineRunFailedEvent {
  readonly botId: BotId;
  readonly threadId: ThreadId;
  readonly state: "failed" | "cancelled";
  readonly occurredAt: string;
}

export interface BotDecisionPendingEvent {
  readonly botId: BotId;
  readonly decisionId: string;
  readonly threadId: ThreadId | null;
  readonly title: string;
  readonly createdAt: string;
}

export interface BotWorkerLifecycleDelegate {
  readonly readWorkerSummary?: (input: {
    readonly workerThreadId: ThreadId;
    readonly state: BotTrackedWorkerState;
  }) => Effect.Effect<string | null>;
  readonly notifyBot?: (event: BotWorkerWakeupEvent) => Effect.Effect<void>;
  readonly onRoutineTurnCompleted?: (event: BotRoutineTurnCompletedEvent) => Effect.Effect<void>;
  readonly onRoutineRunFailed?: (event: BotRoutineRunFailedEvent) => Effect.Effect<void>;
  readonly onDecisionPending?: (event: BotDecisionPendingEvent) => Effect.Effect<void>;
}

/**
 * Late-bound registry allowing `BotPlatformServer` (which holds `ProjectionStoreV2`,
 * `ThreadManagementService`, and `MilestoneHub`) to extract worker summaries, settle routine
 * side-session runs, emit decision milestones, and wake the owning bot thread without coupling
 * `bot-core` to server orchestration.
 */
export class BotWorkerLifecycleRegistry extends Context.Service<
  BotWorkerLifecycleRegistry,
  {
    readonly register: (delegate: BotWorkerLifecycleDelegate) => Effect.Effect<void>;
    readonly readWorkerSummary: (input: {
      readonly workerThreadId: ThreadId;
      readonly state: BotTrackedWorkerState;
    }) => Effect.Effect<string | null>;
    readonly notifyBot: (event: BotWorkerWakeupEvent) => Effect.Effect<void>;
    readonly onRoutineTurnCompleted: (event: BotRoutineTurnCompletedEvent) => Effect.Effect<void>;
    readonly onRoutineRunFailed: (event: BotRoutineRunFailedEvent) => Effect.Effect<void>;
    readonly onDecisionPending: (event: BotDecisionPendingEvent) => Effect.Effect<void>;
  }
>()("@t3tools/bot-core/server/BotPlatformShared/BotWorkerLifecycleRegistry") {}

export const layerWorkerLifecycleRegistry = Layer.effect(
  BotWorkerLifecycleRegistry,
  Effect.gen(function* () {
    const ref = yield* Ref.make<BotWorkerLifecycleDelegate | null>(null);
    return BotWorkerLifecycleRegistry.of({
      register: Effect.fn("BotWorkerLifecycleRegistry.register")(
        (delegate: BotWorkerLifecycleDelegate) => Ref.set(ref, delegate),
      ),
      readWorkerSummary: Effect.fn("BotWorkerLifecycleRegistry.readWorkerSummary")(
        function* (input) {
          const delegate = yield* Ref.get(ref);
          return delegate?.readWorkerSummary === undefined
            ? null
            : yield* delegate.readWorkerSummary(input);
        },
      ),
      notifyBot: Effect.fn("BotWorkerLifecycleRegistry.notifyBot")(function* (event) {
        const delegate = yield* Ref.get(ref);
        if (delegate?.notifyBot !== undefined) {
          yield* delegate.notifyBot(event);
        }
      }),
      onRoutineTurnCompleted: Effect.fn("BotWorkerLifecycleRegistry.onRoutineTurnCompleted")(
        function* (event) {
          const delegate = yield* Ref.get(ref);
          if (delegate?.onRoutineTurnCompleted !== undefined) {
            yield* delegate.onRoutineTurnCompleted(event);
          }
        },
      ),
      onRoutineRunFailed: Effect.fn("BotWorkerLifecycleRegistry.onRoutineRunFailed")(
        function* (event) {
          const delegate = yield* Ref.get(ref);
          if (delegate?.onRoutineRunFailed !== undefined) {
            yield* delegate.onRoutineRunFailed(event);
          }
        },
      ),
      onDecisionPending: Effect.fn("BotWorkerLifecycleRegistry.onDecisionPending")(
        function* (event) {
          const delegate = yield* Ref.get(ref);
          if (delegate?.onDecisionPending !== undefined) {
            yield* delegate.onDecisionPending(event);
          }
        },
      ),
    });
  }),
);

export class BotPlatformMasterSecretError extends Schema.TaggedError<BotPlatformMasterSecretError>()(
  "BotPlatformMasterSecretError",
  { cause: Schema.optional(Schema.Defect()) },
) {
  override get message(): string {
    return "Failed to load the bot MCP master secret.";
  }
}

export const loadBotMcpMasterSecret = Effect.fn("BotPlatform.loadMasterSecret")(function* (
  stateDir: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const filePath = path.join(stateDir, "bot-mcp-secret");
  const existing = yield* fileSystem.readFileString(filePath).pipe(
    Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed(null)),
    Effect.mapError((cause) => new BotPlatformMasterSecretError({ cause })),
  );
  if (existing !== null && existing.trim().length >= 32) return existing.trim();
  const secret = (yield* random.uuidV4()) + (yield* random.uuidV4());
  yield* fileSystem
    .makeDirectory(stateDir, { recursive: true })
    .pipe(Effect.mapError((cause) => new BotPlatformMasterSecretError({ cause })));
  yield* writeBotCredentialFile({ filePath, contents: `${secret.replaceAll("-", "")}\n` }).pipe(
    Effect.provideService(FileSystem.FileSystem, fileSystem),
    Effect.provideService(Path.Path, path),
    Effect.mapError((cause) => new BotPlatformMasterSecretError({ cause })),
  );
  return secret.replaceAll("-", "");
});

export type BotExecutionEngine = "claude" | "antigravity" | "pi" | "acp";

export interface BotSessionIsolationConfig {
  readonly engine: BotExecutionEngine;
  readonly botId: BotId;
  readonly threadId: ThreadId;
  readonly environment: Readonly<Record<string, string>>;
  readonly claudeConfigDir?: string;
  readonly profileDirectory?: string;
  readonly strictMcpConfig: boolean;
  readonly settingSources: ReadonlyArray<string>;
  readonly systemPromptAppend: string;
  readonly mcpServer: {
    readonly name: string;
    readonly type: "http";
    readonly url: string;
    readonly headers: Readonly<Record<string, string>>;
  };
}

export const buildBotSessionIsolationConfig = (input: {
  readonly bot: BotProfile;
  readonly threadId: ThreadId;
  readonly engine: BotExecutionEngine;
  readonly masterSecret: string;
  readonly loopbackPort: number;
  readonly stateDir: string;
  readonly connectedServiceNames?: ReadonlyArray<string>;
  readonly boundProjectHints?: ReadonlyArray<string>;
}): BotSessionIsolationConfig => {
  const token = mintBotMcpToken(input.masterSecret, input.bot.id);
  const url = `http://127.0.0.1:${input.loopbackPort}${BOT_MCP_ENDPOINT_PATH}`;
  const systemPromptAppend = [
    input.bot.instructions.trim(),
    buildStaticBotSystemNote(
      input.bot,
      input.connectedServiceNames ?? [],
      input.boundProjectHints ?? [],
    ),
  ]
    .filter((part) => part.length > 0)
    .join("\n\n");
  return {
    engine: input.engine,
    botId: input.bot.id,
    threadId: input.threadId,
    // Preserve engine OAuth credentials (host ~/.claude/.credentials.json or macOS Keychain for
    // Claude; T3's private authenticated GEMINI_HOME for Antigravity) while disabling auto-memory,
    // host settings/plugins/CLAUDE.md, and host MCP servers.
    environment:
      input.engine === "claude"
        ? {
            CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
          }
        : {},
    // /bot/mcp is the only allowed MCP server for both engines, so strict config always applies.
    strictMcpConfig: true,
    settingSources: [],
    systemPromptAppend,
    mcpServer: {
      name: "t3-bot-platform",
      type: "http",
      url,
      headers: {
        authorization: `Bearer ${token}`,
        // Binds every MCP call to the thread that issued it so worker wakeups stay thread-scoped.
        [BOT_MCP_THREAD_HEADER]: input.threadId,
      },
    },
  };
};

/**
 * Structural equality for model selections, used as the echo-loop guard in both directions of the
 * Main thread <-> `bot.modelSelection` sync. Options are compared element-wise (never via JSON).
 */
export const sameModelSelection = (left: ModelSelection, right: ModelSelection): boolean => {
  if (left.instanceId !== right.instanceId || left.model !== right.model) return false;
  const leftOptions = left.options ?? [];
  const rightOptions = right.options ?? [];
  if (leftOptions.length !== rightOptions.length) return false;
  return leftOptions.every((option, index) => {
    const other = rightOptions[index];
    return other !== undefined && option.id === other.id && option.value === other.value;
  });
};

export type BotPlatformHooksError =
  | BotSessionServiceModule.BotSessionError
  | BotRegistryServiceModule.BotRegistryError
  | BotMemoryServiceModule.BotMemoryServiceError
  | BotMemoryReviewerModule.BotMemoryReviewerError
  | BotMcpConnectionsServiceModule.BotMcpConnectionsError
  | BotLoopServiceModule.BotLoopError
  | BotTicketServiceModule.BotTicketError
  | BotPlatformMasterSecretError;

/**
 * Maps an orchestration run status to the tracked-worker milestone a bot cares about: a run
 * parked on a pending runtime request is `waiting_approval`; terminal statuses pass through.
 */
export const workerMilestoneStateFromRunStatus = (status: string): BotTrackedWorkerState | null =>
  status === "waiting"
    ? "waiting_approval"
    : status === "completed" || status === "failed" || status === "cancelled"
      ? status
      : null;

export class BotPlatformHooks extends Context.Service<
  BotPlatformHooks,
  {
    readonly sessionForThread: (
      threadId: ThreadId,
    ) => Effect.Effect<Option.Option<BotSession>, BotPlatformHooksError>;
    readonly isolationForThread: (input: {
      readonly threadId: ThreadId;
      readonly engine: BotExecutionEngine;
    }) => Effect.Effect<BotSessionIsolationConfig | null, BotPlatformHooksError>;
    readonly turnMemoryContext: (
      threadId: ThreadId,
    ) => Effect.Effect<
      import("../memory/BotMemoryService.ts").BotMemoryTurnContext | null,
      BotPlatformHooksError
    >;
    readonly markContextReset: (threadId: ThreadId) => Effect.Effect<void, BotPlatformHooksError>;
    readonly consumePendingFreshContext: (
      threadId: ThreadId,
    ) => Effect.Effect<boolean, BotPlatformHooksError>;
    readonly recordCompletedTurn: (input: {
      readonly threadId: ThreadId;
      readonly turnId: TurnId;
      readonly userText: string;
      readonly assistantText: string;
      readonly occurredAt?: string;
      readonly hidden?: boolean;
    }) => Effect.Effect<void, BotPlatformHooksError>;
    readonly recordWorkerThreadMilestone: (input: {
      readonly threadId: ThreadId;
      readonly state: BotTrackedWorkerState;
      readonly summary?: string | undefined;
      readonly occurredAt?: string | undefined;
    }) => Effect.Effect<void, BotPlatformHooksError>;
    /**
     * Mirrors a composer model switch on the bot's Main thread back onto `bot.modelSelection` so
     * Bot Setup and newly launched sessions/tickets stop using a stale engine. Side sessions
     * (Tickets, Routines) are deliberately ignored: switching there is temporary.
     */
    readonly syncModelFromThread: (input: {
      readonly threadId: ThreadId;
      readonly modelSelection: ModelSelection;
    }) => Effect.Effect<void, BotPlatformHooksError>;
  }
>()("@t3tools/bot-core/server/BotPlatformShared/BotPlatformHooks") {}

export const layerHooks = Layer.effect(
  BotPlatformHooks,
  Effect.gen(function* () {
    const sessions = yield* BotSessionServiceModule.BotSessionService;
    const registry = yield* BotRegistryServiceModule.BotRegistryService;
    const memory = yield* BotMemoryServiceModule.BotMemoryService;
    const reviewer = yield* BotMemoryReviewerModule.BotMemoryReviewer;
    const connections = yield* BotMcpConnectionsServiceModule.BotMcpConnectionsService;
    const loops = yield* BotLoopServiceModule.BotLoopService;
    const eventsOption = yield* Effect.serviceOption(BotPlatformEventBus);
    const ticketsOption = yield* Effect.serviceOption(BotTicketServiceModule.BotTicketService);
    const workspaceContextOption = yield* Effect.serviceOption(BotWorkspaceContextRegistry);
    const workerLifecycleOption = yield* Effect.serviceOption(BotWorkerLifecycleRegistry);
    const usageLogOption = yield* Effect.serviceOption(BotUsageLogServiceModule.BotUsageLogService);
    const trackUsage = (event: BotUsageRecordItem) =>
      usageLogOption._tag === "Some" ? usageLogOption.value.recordBestEffort(event) : Effect.void;
    const config = yield* BotPlatformConfig;
    const masterSecret = yield* loadBotMcpMasterSecret(config.stateDir);
    const lastWorkspaceSnapshotByThread = new Map<ThreadId, string>();
    // Ticket context is delta-cached so unchanged boards never re-spam every turn.
    const lastTicketContextByThread = new Map<ThreadId, string>();
    const lastTicketBoardByBot = new Map<BotId, string>();

    const compactTicketSummary = (summary: string): string => {
      const normalized = summary.replace(/\s+/g, " ").trim();
      return normalized.length <= 120 ? normalized : `${normalized.slice(0, 119)}…`;
    };

    /**
     * Ambient ticket context: a ticket thread sees its own ticket line, while Main sees a compact
     * board of active plus recently finished tickets. Both are delta-cached per thread/bot.
     */
    const ticketContextFor = Effect.fnUntraced(function* (session: BotSession) {
      if (Option.isNone(ticketsOption)) return null;
      const tickets = ticketsOption.value;
      const ownTicket = yield* tickets
        .getTicketByThreadId({ threadId: session.threadId })
        .pipe(Effect.orElseSucceed(() => null));
      if (ownTicket !== null) {
        const line = `[Internal Ticket #${ownTicket.number}: ${ownTicket.title} (status: ${ownTicket.status})]`;
        if (lastTicketContextByThread.get(session.threadId) === line) return null;
        lastTicketContextByThread.set(session.threadId, line);
        return line;
      }
      if (session.kind !== "main") return null;
      const listed = yield* tickets
        .listTickets({ botId: session.botId, includeClosed: true, limit: 20 })
        .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<BotTicket>));
      const active = listed.filter(
        (ticket) =>
          ticket.status === "needs_input" ||
          ticket.status === "running" ||
          ticket.status === "open",
      );
      const recentlyDone = listed.filter((ticket) => ticket.status === "done");
      const rows = [...active.slice(0, 10), ...recentlyDone.slice(0, 3)];
      if (rows.length === 0) return null;
      const lines = rows.map((ticket) => {
        const summary =
          ticket.summary !== null && ticket.summary.trim().length > 0
            ? ` · ${compactTicketSummary(ticket.summary)}`
            : "";
        return `#${ticket.number} [${ticket.status}] ${ticket.title}${summary}`;
      });
      const block = ["<bot_tickets>", ...lines, "</bot_tickets>"].join("\n");
      if (lastTicketBoardByBot.get(session.botId) === block) return null;
      lastTicketBoardByBot.set(session.botId, block);
      return block;
    });

    const sessionForThread: BotPlatformHooks["Service"]["sessionForThread"] = (threadId) =>
      sessions.getSessionByThreadId(threadId);

    const boundProjects = Effect.fnUntraced(function* (botId: BotId) {
      const bindings = yield* registry.listProjectBindings({ botId });
      return bindings.bindings
        .map((binding) => binding.projectId)
        .filter((projectId) => !projectId.startsWith("project:bot:"));
    });

    const isolationForThread: BotPlatformHooks["Service"]["isolationForThread"] = Effect.fn(
      "BotPlatformHooks.isolationForThread",
    )(function* (input) {
      const session = yield* sessions.getSessionByThreadId(input.threadId);
      if (Option.isNone(session) || session.value.kind === "review") return null;
      const bot = yield* registry.getBot(session.value.botId);
      const connected = yield* connections
        .listConnections({ botId: bot.id })
        .pipe(Effect.orElseSucceed(() => ({ connections: [], switches: [] })));
      const enabled = new Set(
        connected.switches.filter((entry) => entry.enabled).map((entry) => entry.connectionId),
      );
      const focusProjects = (yield* boundProjects(bot.id)).filter(
        (projectId) => !projectId.startsWith("project:bot:"),
      );
      return buildBotSessionIsolationConfig({
        bot,
        threadId: input.threadId,
        engine: input.engine,
        masterSecret,
        loopbackPort: config.loopbackPort,
        stateDir: config.stateDir,
        connectedServiceNames: connected.connections
          .filter((connection) => enabled.has(connection.id))
          .map((connection) => connection.name),
        boundProjectHints: focusProjects,
      });
    });

    const turnMemoryContext: BotPlatformHooks["Service"]["turnMemoryContext"] = Effect.fn(
      "BotPlatformHooks.turnMemoryContext",
    )(function* (threadId) {
      const session = yield* sessions.getSessionByThreadId(threadId);
      if (Option.isNone(session) || session.value.kind === "review") return null;
      const memoryContext = yield* memory.buildTurnMemoryContext({
        threadId,
        botId: session.value.botId,
        boundProjectIds: yield* boundProjects(session.value.botId),
      });
      const workspaceSnapshot = Option.isSome(workspaceContextOption)
        ? yield* workspaceContextOption.value
            .snapshotForBot(session.value.botId)
            .pipe(Effect.orElseSucceed(() => null))
        : null;
      let workspaceDelta: string | null = null;
      if (
        workspaceSnapshot !== null &&
        workspaceSnapshot.trim().length > 0 &&
        lastWorkspaceSnapshotByThread.get(threadId) !== workspaceSnapshot
      ) {
        lastWorkspaceSnapshotByThread.set(threadId, workspaceSnapshot);
        workspaceDelta = workspaceSnapshot;
      }
      const ticketDelta = yield* ticketContextFor(session.value);
      if (memoryContext === null && workspaceDelta === null && ticketDelta === null) return null;
      const combinedText = [workspaceDelta, ticketDelta, memoryContext?.text]
        .filter((part): part is string => part !== null && part !== undefined && part.length > 0)
        .join("\n\n");
      if (memoryContext !== null) {
        return {
          ...memoryContext,
          text: combinedText,
        };
      }
      return {
        kind: "update" as const,
        text: combinedText,
        factCount: 0,
        omittedEssentialCount: 0,
        omittedSearchableCount: 0,
      };
    });

    const recordCompletedTurn: BotPlatformHooks["Service"]["recordCompletedTurn"] = Effect.fn(
      "BotPlatformHooks.recordCompletedTurn",
    )(function* (input) {
      if (input.hidden === true) return;
      const session = yield* sessions.getSessionByThreadId(input.threadId);
      if (Option.isNone(session) || session.value.kind === "review") return;
      const occurredAt = input.occurredAt ?? DateTime.formatIso(yield* DateTime.now);
      const isRoutineSession =
        session.value.kind === "side" && session.value.title === BOT_ROUTINE_SESSION_TITLE;
      const historySource = isRoutineSession ? ("routine" as const) : ("interactive" as const);
      if (input.userText.trim().length > 0) {
        yield* sessions.indexHistoryTurn({
          sessionId: session.value.id,
          botId: session.value.botId,
          role: "user",
          source: historySource,
          text: input.userText,
          occurredAt,
        });
      }
      if (input.assistantText.trim().length > 0) {
        yield* sessions.indexHistoryTurn({
          sessionId: session.value.id,
          botId: session.value.botId,
          role: "assistant",
          source: historySource,
          text: input.assistantText,
          occurredAt,
        });
      }
      if (!isRoutineSession) {
        yield* reviewer.enqueueTurn({
          botId: session.value.botId,
          threadId: input.threadId,
          turnId: input.turnId,
          userText: input.userText,
          assistantText: input.assistantText,
          occurredAt,
        });
      } else if (Option.isSome(workerLifecycleOption)) {
        yield* workerLifecycleOption.value
          .onRoutineTurnCompleted({
            botId: session.value.botId,
            threadId: input.threadId,
            assistantText: input.assistantText,
            occurredAt,
          })
          .pipe(Effect.ignore);
      }
      // Character counts only; message bodies never enter usage telemetry.
      yield* trackUsage({
        surface: "server",
        category: "turn",
        eventType: "turn.completed",
        botId: session.value.botId,
        sessionId: session.value.id,
        threadId: input.threadId,
        occurredAt,
        payload: {
          userChars: input.userText.length,
          assistantChars: input.assistantText.length,
        },
      });
      // A turn may author or update <workspace>/app/index.html on disk without calling bot_state,
      // and enqueuing the turn updates the pending memory-consolidation counter.
      if (Option.isSome(eventsOption)) {
        yield* eventsOption.value.publish({ type: "cockpitChanged" });
        yield* eventsOption.value.publish({ type: "memoryChanged" });
        yield* eventsOption.value.publish({ type: "playbooksChanged" });
      }
    });

    return BotPlatformHooks.of({
      sessionForThread,
      isolationForThread,
      turnMemoryContext,
      markContextReset: Effect.fn("BotPlatformHooks.markContextReset")(function* (
        threadId: ThreadId,
      ) {
        lastWorkspaceSnapshotByThread.delete(threadId);
        lastTicketContextByThread.delete(threadId);
        yield* memory.markContextReset(threadId);
      }),
      consumePendingFreshContext: Effect.fn("BotPlatformHooks.consumePendingFreshContext")(
        function* (threadId: ThreadId) {
          const consumed = yield* sessions.consumePendingFreshContext(threadId);
          if (consumed && Option.isSome(eventsOption)) {
            yield* eventsOption.value.publish({ type: "botsChanged" });
          }
          return consumed;
        },
      ),
      recordCompletedTurn,
      syncModelFromThread: Effect.fn("BotPlatformHooks.syncModelFromThread")(function* (input: {
        readonly threadId: ThreadId;
        readonly modelSelection: ModelSelection;
      }) {
        const session = yield* sessions.getSessionByThreadId(input.threadId);
        if (Option.isNone(session)) return;
        // Only the bot's live Main thread owns `bot.modelSelection`. A model switch inside a
        // Ticket or Routine side session is temporary and must never rewrite the saved engine.
        if (session.value.kind !== "main" || session.value.endedAt !== null) return;
        const bot = yield* registry.getBot(session.value.botId);
        if (
          bot.modelSelection !== null &&
          sameModelSelection(bot.modelSelection, input.modelSelection)
        ) {
          // Already in sync: returning here breaks the Bot -> Main -> Bot echo loop.
          return;
        }
        yield* registry.updateBot({
          botId: bot.id,
          modelSelection: input.modelSelection,
        });
        if (Option.isSome(eventsOption)) {
          yield* eventsOption.value.publish({ type: "botsChanged" });
        }
      }),
      recordWorkerThreadMilestone: Effect.fn("BotPlatformHooks.recordWorkerThreadMilestone")(
        function* (input) {
          // Worker threads are ordinary non-bot threads; routine side sessions settle their own
          // loop run when a run fails or is cancelled, while main bot sessions never emit worker
          // milestones.
          const session = yield* sessions.getSessionByThreadId(input.threadId);
          if (Option.isSome(session)) {
            if (
              session.value.kind === "side" &&
              session.value.title === BOT_ROUTINE_SESSION_TITLE &&
              (input.state === "failed" || input.state === "cancelled") &&
              Option.isSome(workerLifecycleOption)
            ) {
              const occurredAt = input.occurredAt ?? DateTime.formatIso(yield* DateTime.now);
              yield* workerLifecycleOption.value
                .onRoutineRunFailed({
                  botId: session.value.botId,
                  threadId: input.threadId,
                  state: input.state,
                  occurredAt,
                })
                .pipe(Effect.ignore);
            }
            return;
          }
          const trackedWorkers = yield* loops.listTrackedWorkers({ activeOnly: false });
          if (!trackedWorkers.some((worker) => worker.workerThreadId === input.threadId)) return;
          const occurredAt = input.occurredAt ?? DateTime.formatIso(yield* DateTime.now);
          const resolvedSummary =
            input.summary !== undefined
              ? input.summary
              : Option.isSome(workerLifecycleOption)
                ? yield* workerLifecycleOption.value
                    .readWorkerSummary({ workerThreadId: input.threadId, state: input.state })
                    .pipe(Effect.orElseSucceed(() => null))
                : null;
          const delivered = yield* loops.recordWorkerMilestone({
            workerThreadId: input.threadId,
            state: input.state,
            ...(resolvedSummary === null ? {} : { summary: resolvedSummary }),
            nowIso: occurredAt,
          });
          if (delivered.length === 0) return;
          for (const worker of delivered) {
            const effectiveSummary = resolvedSummary ?? worker.lastSummary;
            if (effectiveSummary !== null && effectiveSummary.trim().length > 0) {
              const conversation = yield* sessions
                .getMainConversation({ botId: worker.botId })
                .pipe(Effect.orElseSucceed(() => null));
              const activeSessionId = conversation?.activeSessionId ?? null;
              if (activeSessionId !== null) {
                yield* sessions
                  .indexHistoryTurn({
                    sessionId: activeSessionId,
                    botId: worker.botId,
                    role: "system",
                    source: "worker",
                    text: `[Worker ${input.state}] ${worker.purpose}: ${effectiveSummary.trim()}`,
                    occurredAt,
                  })
                  .pipe(Effect.ignore);
              }
            }
            if (Option.isSome(workerLifecycleOption)) {
              yield* workerLifecycleOption.value
                .notifyBot({
                  botId: worker.botId,
                  workerThreadId: input.threadId,
                  projectId: worker.projectId,
                  ownerThreadId: worker.ownerThreadId,
                  purpose: worker.purpose,
                  state: input.state,
                  summary: effectiveSummary,
                  occurredAt,
                })
                .pipe(Effect.ignore);
            }
            yield* trackUsage({
              surface: "server",
              category: "worker",
              eventType: "worker.milestone",
              botId: worker.botId,
              threadId: input.threadId,
              occurredAt,
              payload: { state: input.state },
            });
          }
          if (input.state === "waiting_approval" || input.state === "failed") {
            for (const worker of delivered) {
              yield* registry.setUnread({ botId: worker.botId, unread: true });
            }
          }
          if (Option.isNone(eventsOption)) return;
          yield* eventsOption.value.publish({ type: "loopsChanged" });
          if (input.state === "waiting_approval" || input.state === "failed") {
            yield* eventsOption.value.publish({ type: "botsChanged" });
          }
        },
      ),
    });
  }),
);

class BotMcpInvalidInputError extends Schema.TaggedError<BotMcpInvalidInputError>()(
  "BotMcpInvalidInputError",
  { detail: Schema.String },
) {
  override get message(): string {
    return this.detail;
  }
}
const failInvalidInput = (message: string) =>
  Effect.fail(new BotMcpInvalidInputError({ detail: message }));

const memoryKind = (
  value: string | undefined,
): Effect.Effect<"profile" | "journal", BotMcpInvalidInputError> =>
  value === undefined
    ? Effect.succeed("journal")
    : value === "profile" || value === "journal"
      ? Effect.succeed(value)
      : failInvalidInput("kind must be profile or journal");
const memoryScope = (
  value: string | undefined,
): Effect.Effect<"shared" | "bot" | "project", BotMcpInvalidInputError> =>
  value === undefined
    ? Effect.succeed("bot")
    : value === "shared" || value === "bot" || value === "project"
      ? Effect.succeed(value)
      : failInvalidInput("scope must be shared, bot, or project");

const READ_ONLY_SERVICE_TOOL =
  /^(get|list|read|search|fetch|query|describe|inspect|find|check)[_-]/i;
const SENSITIVE_READ_DOMAIN = /(secret|credential|key|token|password|auth|pii)/i;
const HIGH_RISK_SERVICE_TOOL =
  /(delete|remove|drop|destroy|refund|charge|pay|purchase|buy|spend|transfer|wire|payout|invoice|bill|subscribe|cancel[_-]?subscription|send|publish|post|tweet|email|broadcast|merge|deploy|release|revoke|grant)/i;

const encodeProposedServiceAction = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const resolveActiveMainThreadId = (
  sessions: BotSessionServiceModule.BotSessionService["Service"] | undefined,
  botId: BotId,
) =>
  sessions === undefined
    ? Effect.succeed<ThreadId | undefined>(undefined)
    : sessions.getMainConversation({ botId }).pipe(
        Effect.map((conversation) => {
          const active = conversation.sessions.find(
            (session) => session.id === conversation.activeSessionId,
          );
          return active?.threadId;
        }),
        Effect.orElseSucceed((): ThreadId | undefined => undefined),
      );

/**
 * Server-side execution gate for external `bot_service_call` tools: safe reads run freely, while
 * sensitive reads and mutating/spending calls require policy approval or a one-time approved grant.
 */
export const makeAuthorizeServiceCall = (
  decisions: BotDecisionServiceModule.BotDecisionService["Service"],
  options?: {
    readonly registry?: BotRegistryServiceModule.BotRegistryService["Service"] | undefined;
    readonly sessions?: BotSessionServiceModule.BotSessionService["Service"] | undefined;
    readonly events?: BotPlatformEventBus["Service"] | undefined;
    readonly onDecisionPending?:
      | ((event: BotDecisionPendingEvent) => Effect.Effect<void>)
      | undefined;
  },
) =>
  Effect.fn("BotPlatform.authorizeServiceCall")(function* ({
    botId,
    serviceKey,
    toolName,
    arguments: toolArgs,
  }: Parameters<NonNullable<BotSystemMcpRuntime["authorizeServiceCall"]>>[0]) {
    const actionClass = `mcp:${serviceKey}:${toolName}`.toLowerCase();
    const readOnly = READ_ONLY_SERVICE_TOOL.test(toolName);
    if (readOnly && !SENSITIVE_READ_DOMAIN.test(actionClass)) {
      return { allowed: true as const };
    }
    const policy = yield* decisions.getAutonomyPolicy({ botId });
    const risk = readOnly
      ? ("low" as const)
      : HIGH_RISK_SERVICE_TOOL.test(toolName)
        ? ("high" as const)
        : ("medium" as const);
    const evaluation = BotDecisionServiceModule.evaluateAutonomyDecision({
      policy,
      actionClass,
      risk,
    });
    if (evaluation.autoExecute) {
      return { allowed: true as const };
    }
    const approvedGrant = yield* decisions.consumeApprovedGrant({ botId, actionClass });
    if (Option.isSome(approvedGrant)) {
      return { allowed: true as const };
    }
    const existingPending = yield* decisions.findPendingByActionClass({ botId, actionClass });
    if (Option.isSome(existingPending)) {
      return {
        allowed: false as const,
        reason: evaluation.reason,
        decisionId: existingPending.value.id,
      };
    }
    const proposedActionJson = encodeProposedServiceAction({
      serviceKey,
      toolName,
      ...(toolArgs === undefined ? {} : { arguments: toolArgs }),
    });
    const activeThreadId = yield* resolveActiveMainThreadId(options?.sessions, botId);
    const created = yield* decisions.proposeDecision({
      botId,
      ...(activeThreadId === undefined ? {} : { threadId: activeThreadId }),
      actionClass: actionClass as never,
      actionKind: "mcp_tool",
      title: `Run ${serviceKey}.${toolName}` as never,
      summary: evaluation.reason,
      evidence: [`Service: ${serviceKey}`, `Tool: ${toolName}`],
      proposedActionJson,
      risk,
    });
    if (options?.events !== undefined) {
      yield* options.events.publish({ type: "decisionsChanged" });
    }
    if (options?.registry !== undefined) {
      yield* options.registry.setUnread({ botId, unread: true }).pipe(Effect.ignore);
      if (options.events !== undefined) {
        yield* options.events.publish({ type: "botsChanged" });
      }
    }
    if (created.state === "pending" && options?.onDecisionPending !== undefined) {
      yield* options
        .onDecisionPending({
          botId,
          decisionId: created.id,
          threadId: created.threadId,
          title: created.title,
          createdAt: created.createdAt,
        })
        .pipe(Effect.ignore);
    }
    return {
      allowed: false as const,
      reason: evaluation.reason,
      decisionId: created.id,
    };
  });

const memoryTier = (
  value: string | undefined,
): Effect.Effect<"essential" | "searchable", BotMcpInvalidInputError> =>
  value === undefined
    ? Effect.succeed("essential")
    : value === "essential" || value === "searchable"
      ? Effect.succeed(value)
      : failInvalidInput("tier must be 'essential' or 'searchable'.");

export const syncWorkspaceMemoryMirror = Effect.fn("BotMemory.syncWorkspaceMirror")(
  function* (input: {
    readonly botId: BotId;
    readonly registry: BotRegistryServiceModule.BotRegistryService["Service"];
    readonly memory: BotMemoryServiceModule.BotMemoryService["Service"];
    readonly fileSystem?: FileSystem.FileSystem | undefined;
    readonly path?: Path.Path | undefined;
  }) {
    if (input.fileSystem === undefined || input.path === undefined) return;
    const bot = yield* input.registry.getBot(input.botId).pipe(Effect.orElseSucceed(() => null));
    if (bot === null || bot.deletedAt !== null) return;
    const bindingsResult = yield* input.registry
      .listProjectBindings({ botId: input.botId })
      .pipe(Effect.orElseSucceed(() => ({ bindings: [] })));
    const boundProjectIds = bindingsResult.bindings.map((binding) => binding.projectId);
    const listed = yield* input.memory
      .listFacts({
        visibleToBotId: input.botId,
        boundProjectIds,
        state: "active",
        limit: 200,
      })
      .pipe(Effect.orElseSucceed(() => null));
    if (listed === null || listed.budget === undefined) return;
    const markdown = BotMemoryServiceModule.renderWorkspaceMemoryMarkdown({
      botName: bot.name,
      facts: listed.facts,
      budget: listed.budget,
    });
    const targetPath = input.path.join(bot.workspacePath, "MEMORY.md");
    const tempPath = `${targetPath}.tmp`;
    yield* input.fileSystem
      .makeDirectory(bot.workspacePath, { recursive: true, mode: BOT_WORKSPACE_DIR_MODE })
      .pipe(
        Effect.andThen(input.fileSystem.writeFileString(tempPath, markdown)),
        Effect.andThen(input.fileSystem.rename(tempPath, targetPath)),
        Effect.ignore,
      );
  },
);

export const makeBotSystemMcpRuntime = (input: {
  readonly memory: BotMemoryServiceModule.BotMemoryService["Service"];
  readonly sessions: BotSessionServiceModule.BotSessionService["Service"];
  readonly registry: BotRegistryServiceModule.BotRegistryService["Service"];
  readonly connections: BotMcpConnectionsServiceModule.BotMcpConnectionsService["Service"];
  readonly cockpit?: BotCockpitServiceModule.BotCockpitService["Service"];
  readonly playbooks?: BotPlaybookServiceModule.BotPlaybookService["Service"];
  readonly decisions?: BotDecisionServiceModule.BotDecisionService["Service"];
  readonly loops?: BotLoopServiceModule.BotLoopService["Service"];
  /**
   * Internal ticket tools, supplied by `BotPlatformServer` because creating and steering a ticket
   * needs thread launch, queueing, and milestone publishing. Absent in bot-core-only rigs.
   */
  readonly tickets?: BotSystemMcpRuntime["tickets"] | undefined;
  readonly events?: BotPlatformEventBus["Service"];
  readonly workContext?: BotSystemMcpRuntime["workContext"];
  readonly usageLog?: BotUsageLogServiceModule.BotUsageLogService["Service"];
  readonly onDecisionPending?:
    | ((event: BotDecisionPendingEvent) => Effect.Effect<void>)
    | undefined;
  readonly generateWebhookKey?: (() => Effect.Effect<string>) | undefined;
  readonly fileSystem?: FileSystem.FileSystem;
  readonly path?: Path.Path;
}): BotSystemMcpRuntime => {
  const loadBoundProjectIds = (botId: BotId) =>
    input.registry.listProjectBindings({ botId }).pipe(
      Effect.map((result) => result.bindings.map((binding) => binding.projectId)),
      Effect.orElseSucceed(() => []),
    );
  const mirrorAfterMutation = (botId: BotId) =>
    syncWorkspaceMemoryMirror({
      botId,
      registry: input.registry,
      memory: input.memory,
      fileSystem: input.fileSystem,
      path: input.path,
    });
  return {
    memoryRecall: Effect.fn("memoryRecall")(function* ({ botId, query, limit }) {
      const boundProjectIds = yield* loadBoundProjectIds(botId);
      return yield* input.memory.recallFacts({
        botId,
        boundProjectIds,
        ...(query === undefined ? {} : { query: query as never }),
        ...(limit === undefined ? {} : { limit: limit as never }),
      });
    }),
    memorySave: Effect.fn("memorySave")(function* ({ botId, text, kind, scope, tier, projectId }) {
      const boundProjectIds = yield* loadBoundProjectIds(botId);
      const resolvedScope = (yield* memoryScope(scope)) as "shared" | "bot" | "project";
      const resolvedProjectId =
        projectId !== undefined
          ? (projectId as never)
          : resolvedScope === "project" && boundProjectIds.length === 1
            ? boundProjectIds[0]
            : undefined;
      const fact = yield* input.memory.createFact(
        {
          botId,
          kind: (yield* memoryKind(kind)) as "journal" | "profile",
          scope: resolvedScope,
          tier: yield* memoryTier(tier),
          text: text as never,
          ...(resolvedProjectId === undefined ? {} : { projectId: resolvedProjectId }),
        },
        { author: "bot", via: "chat", botId },
      );
      const budget = yield* input.memory.getBudgetSummary({ botId, boundProjectIds });
      yield* mirrorAfterMutation(botId);
      yield* input.events?.publish({ type: "memoryChanged" }) ?? Effect.void;
      return { fact, budget };
    }),
    memoryPatch: Effect.fn("memoryPatch")(function* ({
      botId,
      factId,
      matchText,
      oldText,
      newText,
      kind,
      scope,
      tier,
      projectId,
    }) {
      const boundProjectIds = yield* loadBoundProjectIds(botId);
      const resolvedKind = kind === undefined ? undefined : yield* memoryKind(kind);
      const resolvedScope = scope === undefined ? undefined : yield* memoryScope(scope);
      const resolvedTier = tier === undefined ? undefined : yield* memoryTier(tier);
      const resolvedProjectId =
        projectId !== undefined
          ? (projectId as never)
          : resolvedScope === "project" && boundProjectIds.length === 1
            ? boundProjectIds[0]
            : undefined;
      const fact = yield* input.memory.patchFact(
        {
          botId,
          boundProjectIds,
          ...(factId === undefined ? {} : { factId }),
          ...(matchText === undefined ? {} : { matchText }),
          ...(oldText === undefined ? {} : { oldText }),
          newText,
          ...(resolvedKind === undefined ? {} : { kind: resolvedKind }),
          ...(resolvedScope === undefined ? {} : { scope: resolvedScope }),
          ...(resolvedTier === undefined ? {} : { tier: resolvedTier }),
          ...(resolvedProjectId === undefined ? {} : { projectId: resolvedProjectId }),
        },
        { author: "bot", via: "chat", botId },
      );
      const budget = yield* input.memory.getBudgetSummary({ botId, boundProjectIds });
      yield* mirrorAfterMutation(botId);
      yield* input.events?.publish({ type: "memoryChanged" }) ?? Effect.void;
      return { fact, budget };
    }),
    memoryForget: Effect.fn("memoryForget")(function* ({ botId, factId, matchText }) {
      const boundProjectIds = yield* loadBoundProjectIds(botId);
      const resolved = yield* input.memory.resolveFactForBot({
        botId,
        boundProjectIds,
        ...(factId === undefined ? {} : { factId }),
        ...(matchText === undefined ? {} : { matchText }),
      });
      const fact = yield* input.memory.forgetFact(
        { factId: resolved.id },
        { author: "bot", via: "chat", botId },
      );
      const budget = yield* input.memory.getBudgetSummary({ botId, boundProjectIds });
      yield* mirrorAfterMutation(botId);
      yield* input.events?.publish({ type: "memoryChanged" }) ?? Effect.void;
      return { fact, budget };
    }),
    historySearch: Effect.fn("historySearch")(function* ({
      botId,
      query,
      sessionId,
      aroundEntryId,
      window,
      limit,
    }) {
      if (sessionId !== undefined) {
        return yield* input.sessions.readHistoryWindow({
          botId,
          sessionId: sessionId as never,
          ...(aroundEntryId === undefined ? {} : { aroundEntryId }),
          ...(window === undefined ? {} : { window }),
          ...(limit === undefined ? {} : { limit }),
        });
      }
      return yield* input.sessions.searchHistory({
        botId,
        query: (query ?? "") as never,
        ...(limit === undefined ? {} : { limit: limit as never }),
      });
    }),
    about: Effect.fn("about")(function* ({ botId }) {
      const bot = yield* input.registry.getBot(botId);
      const conversation = yield* input.sessions.getMainConversation({ botId });
      return {
        bot,
        activeSessionId: conversation.activeSessionId,
        workspacePath: bot.workspacePath,
        platform: "t3-code-bot-platform",
      };
    }),
    connectionList: ({ botId }) => input.connections.listConnections({ botId }),
    connectionAdd: ({ botId, serviceKey, name, serverUrl }) =>
      input.connections
        .addConnection({
          serviceKey: serviceKey as never,
          name: name as never,
          serverUrl: serverUrl as never,
          enabledBotIds: [botId],
        })
        .pipe(
          Effect.tap(() => input.events?.publish({ type: "connectionsChanged" }) ?? Effect.void),
        ),
    connectionSignIn: ({ botId, connectionId, threadId }) =>
      input.connections
        .startSignIn({
          connectionId: connectionId as never,
          botId,
          ...(threadId === undefined ? {} : { threadId: threadId as never }),
        })
        .pipe(
          Effect.tap(() => input.events?.publish({ type: "signInCardChanged" }) ?? Effect.void),
        ),
    connectionRemove: ({ connectionId }) =>
      input.connections
        .removeConnection({ connectionId: connectionId as never })
        .pipe(
          Effect.tap(() => input.events?.publish({ type: "connectionsChanged" }) ?? Effect.void),
        ),
    ...(input.cockpit === undefined
      ? {}
      : {
          stateList: ({ botId, prefix }) =>
            input.cockpit!.listState({
              botId,
              ...(prefix === undefined ? {} : { prefix: prefix as never }),
            }),
          stateSet: ({ botId, key, valueJson }) =>
            input
              .cockpit!.setState({ botId, key: key as never, valueJson, updatedBy: "bot" })
              .pipe(
                Effect.tap(() => input.events?.publish({ type: "cockpitChanged" }) ?? Effect.void),
              ),
          stateDelete: ({ botId, key }) =>
            input
              .cockpit!.deleteState({ botId, key: key as never })
              .pipe(
                Effect.tap(() => input.events?.publish({ type: "cockpitChanged" }) ?? Effect.void),
              ),
        }),
    ...(input.playbooks === undefined
      ? {}
      : {
          playbookList: Effect.fn("playbookList")(function* ({ botId }) {
            const bot = yield* input.registry.getBot(botId);
            return yield* input.playbooks!.listPlaybooks({
              botId,
              workspacePath: bot.workspacePath,
            });
          }),
          playbookRead: Effect.fn("playbookRead")(function* ({ botId, slug }) {
            const bot = yield* input.registry.getBot(botId);
            return yield* input.playbooks!.readPlaybook({
              botId,
              workspacePath: bot.workspacePath,
              slug,
            });
          }),
          playbookSave: Effect.fn("playbookSave")(function* ({ botId, slug, content }) {
            const bot = yield* input.registry.getBot(botId);
            const saved = yield* input.playbooks!.savePlaybook({
              botId,
              workspacePath: bot.workspacePath,
              slug,
              content,
            });
            yield* input.events?.publish({ type: "playbooksChanged" }) ?? Effect.void;
            yield* (
              input.usageLog?.recordBestEffort({
                surface: "mcp",
                category: "playbook",
                eventType: "playbook.saved",
                botId,
                payload: {
                  slug: saved.playbook.slug,
                  sizeBytes: saved.playbook.sizeBytes,
                },
              }) ?? Effect.void
            );
            return saved;
          }),
          playbookDelete: Effect.fn("playbookDelete")(function* ({ botId, slug }) {
            const bot = yield* input.registry.getBot(botId);
            const deleted = yield* input.playbooks!.deletePlaybook({
              botId,
              workspacePath: bot.workspacePath,
              slug,
            });
            yield* input.events?.publish({ type: "playbooksChanged" }) ?? Effect.void;
            yield* (
              input.usageLog?.recordBestEffort({
                surface: "mcp",
                category: "playbook",
                eventType: "playbook.deleted",
                botId,
                payload: {
                  slug: deleted.slug,
                  deleted: deleted.deleted,
                },
              }) ?? Effect.void
            );
            return deleted;
          }),
        }),
    ...(input.decisions === undefined
      ? {}
      : {
          authorizeServiceCall: makeAuthorizeServiceCall(input.decisions, {
            registry: input.registry,
            sessions: input.sessions,
            events: input.events,
            ...(input.onDecisionPending === undefined
              ? {}
              : { onDecisionPending: input.onDecisionPending }),
          }),
          decisionPropose: Effect.fn("decisionPropose")(function* ({
            botId,
            actionClass,
            actionKind,
            title,
            summary,
            evidence,
            proposedActionJson,
            risk,
          }) {
            const activeThreadId = yield* resolveActiveMainThreadId(input.sessions, botId);
            const decision = yield* input.decisions!.proposeDecision({
              botId,
              ...(activeThreadId === undefined ? {} : { threadId: activeThreadId }),
              actionClass: actionClass as never,
              actionKind: (actionKind ?? "custom") as never,
              title: title as never,
              summary,
              ...(evidence === undefined ? {} : { evidence }),
              proposedActionJson,
              risk: (risk ?? "medium") as never,
            });
            yield* input.events?.publish({ type: "decisionsChanged" }) ?? Effect.void;
            if (decision.state === "pending") {
              yield* input.registry.setUnread({ botId, unread: true });
              yield* input.events?.publish({ type: "botsChanged" }) ?? Effect.void;
              if (input.onDecisionPending !== undefined) {
                yield* input
                  .onDecisionPending({
                    botId,
                    decisionId: decision.id,
                    threadId: decision.threadId,
                    title: decision.title,
                    createdAt: decision.createdAt,
                  })
                  .pipe(Effect.ignore);
              }
            }
            yield* (
              input.usageLog?.recordBestEffort({
                surface: "mcp",
                category: "decision",
                eventType: "decision.proposed",
                botId,
                payload: {
                  actionClass,
                  actionKind: actionKind ?? "custom",
                  risk: risk ?? "medium",
                  state: decision.state,
                },
              }) ?? Effect.void
            );
            return decision;
          }),
          decisionList: ({ botId, state, limit }) =>
            input.decisions!.listDecisions({
              botId,
              ...(state === undefined ? {} : { state: state as never }),
              ...(limit === undefined ? {} : { limit: limit as never }),
            }),
        }),
    ...(input.loops === undefined
      ? {}
      : {
          triggerList: ({ botId }) => input.loops!.listTriggers({ botId }),
          triggerCreate: Effect.fn("triggerCreate")(function* ({
            botId,
            name,
            kind,
            enabled,
            prompt,
            preflightCommand,
            everyMinutes,
            timeOfDay,
            weekdays,
            cooldownSeconds,
          }) {
            const webhookKey =
              kind === "webhook" && input.generateWebhookKey !== undefined
                ? yield* input.generateWebhookKey()
                : undefined;
            const created = yield* input.loops!.createTrigger({
              botId,
              name: name as never,
              kind: kind as never,
              ...(enabled === undefined ? {} : { enabled }),
              prompt: prompt as never,
              ...(preflightCommand === undefined
                ? {}
                : { preflightCommand: preflightCommand as never }),
              ...(everyMinutes === undefined ? {} : { everyMinutes: everyMinutes as never }),
              ...(timeOfDay === undefined ? {} : { timeOfDay: timeOfDay as never }),
              ...(weekdays === undefined ? {} : { weekdays }),
              ...(webhookKey === undefined ? {} : { webhookKey: webhookKey as never }),
              ...(cooldownSeconds === undefined
                ? {}
                : { cooldownSeconds: cooldownSeconds as never }),
            });
            if (input.events !== undefined) {
              yield* input.events.publish({ type: "loopsChanged" });
            }
            return created;
          }),
          triggerUpdate: ({
            triggerId,
            name,
            enabled,
            prompt,
            preflightCommand,
            everyMinutes,
            timeOfDay,
            weekdays,
            cooldownSeconds,
          }) =>
            input
              .loops!.updateTrigger({
                triggerId: triggerId as never,
                ...(name === undefined ? {} : { name: name as never }),
                ...(enabled === undefined ? {} : { enabled }),
                ...(prompt === undefined ? {} : { prompt: prompt as never }),
                ...(preflightCommand === undefined
                  ? {}
                  : { preflightCommand: preflightCommand as never }),
                ...(everyMinutes === undefined ? {} : { everyMinutes: everyMinutes as never }),
                ...(timeOfDay === undefined ? {} : { timeOfDay: timeOfDay as never }),
                ...(weekdays === undefined ? {} : { weekdays }),
                ...(cooldownSeconds === undefined
                  ? {}
                  : { cooldownSeconds: cooldownSeconds as never }),
              })
              .pipe(
                Effect.tap(() => input.events?.publish({ type: "loopsChanged" }) ?? Effect.void),
              ),
          triggerDelete: ({ triggerId }) =>
            input
              .loops!.deleteTrigger({ triggerId: triggerId as never })
              .pipe(
                Effect.tap(() => input.events?.publish({ type: "loopsChanged" }) ?? Effect.void),
              ),
          workerTrack: ({ botId, workerThreadId, projectId, purpose, callerThreadId }) =>
            input
              .loops!.trackWorkerThread({
                botId,
                workerThreadId: workerThreadId as never,
                ...(projectId === undefined ? {} : { projectId: projectId as never }),
                purpose: purpose as never,
                ...(callerThreadId === undefined ? {} : { callerThreadId }),
              })
              .pipe(
                Effect.tap(() => input.events?.publish({ type: "loopsChanged" }) ?? Effect.void),
              ),
          workerList: ({ botId, activeOnly }) =>
            input.loops!.listTrackedWorkers({
              botId,
              ...(activeOnly === undefined ? {} : { activeOnly }),
            }),
        }),
    ...(input.tickets === undefined ? {} : { tickets: input.tickets }),
    ...(input.workContext === undefined ? {} : { workContext: input.workContext }),
  };
};

export const botWorkspaceMode = BOT_WORKSPACE_DIR_MODE;
export const botPlatformPushChannels = BOT_PLATFORM_PUSH_CHANNELS;
