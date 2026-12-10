// @effect-diagnostics anyUnknownInErrorContext:off -- the MCP runtime adapter exposes opaque error channels by design, and these tests assert on its results directly.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
  BOT_PLATFORM_WS_METHODS,
  CLIENT_GUARDED_RPC_SCOPES,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  TurnId,
  type BotId,
  type MilestoneEvent,
  type ServerProvider,
} from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as BotMcpConnectionsService from "@t3tools/bot-core/mcp/connections";
import * as BotMcpCredentialStore from "@t3tools/bot-core/mcp/credential-store";
import * as BotMcpHttp from "@t3tools/bot-core/mcp/http";
import { handleBotMcpRequest, mintBotMcpToken } from "@t3tools/bot-core/mcp/system";
import * as BotCockpitService from "@t3tools/bot-core/cockpit/BotCockpitService";
import * as BotDecisionService from "@t3tools/bot-core/decisions/BotDecisionService";
import * as BotLoopService from "@t3tools/bot-core/loops/BotLoopService";
import * as BotMemoryReviewer from "@t3tools/bot-core/memory/BotMemoryReviewer";
import * as BotMemoryService from "@t3tools/bot-core/memory/BotMemoryService";
import * as BotPlaybookService from "@t3tools/bot-core/playbooks/BotPlaybookService";
import * as BotTicketService from "@t3tools/bot-core/tickets/BotTicketService";
import * as BotRegistryService from "@t3tools/bot-core/registry/BotRegistryService";
import * as BotSessionService from "@t3tools/bot-core/sessions/BotSessionService";
import * as BotUsageLogService from "@t3tools/bot-core/telemetry/BotUsageLogService";
import {
  BotPlatformHooks,
  BotWorkerLifecycleRegistry,
  buildBotSessionIsolationConfig,
  layerConfig,
  layerEventBus,
  layerHooks,
  layerWorkerLifecycleRegistry,
  makeBotSystemMcpRuntime,
  type BotWorkerWakeupEvent,
} from "@t3tools/bot-core/server/BotPlatformShared";
import { requiredScopeForRpcMethod } from "../auth/RpcAuthorization.ts";
import * as ServerConfig from "../config.ts";
import * as AgentAwarenessRelay from "../relay/AgentAwarenessRelay.ts";
import * as MilestoneHub from "../milestones/MilestoneHub.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import {
  BotPlatformServer,
  layer as botPlatformServerLayer,
  resolveBotSessionModelSelection,
} from "./BotPlatformServer.ts";

const servicesLayer = (rootDir: string) => {
  const platform = Layer.mergeAll(
    NodeServices.layer,
    NodeCrypto.layerSecureRandom,
    NodeSqliteClient.layer({ filename: ":memory:" }),
    BotRegistryService.layerWorkspacesConfig(`${rootDir}/workspaces`),
    Layer.succeed(BotMcpHttp.BotMcpHttpTransport, {
      execute: () =>
        Effect.succeed({
          status: 200,
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, result: { tools: [] } }),
        }),
    }),
    Layer.succeed(BotMcpHttp.BotMcpDnsResolver, {
      lookup: () => Effect.succeed(["127.0.0.1"]),
    }),
  );
  const base = BotMcpCredentialStore.layer({ stateDir: rootDir }).pipe(
    Layer.provideMerge(platform),
  );
  return Layer.mergeAll(
    BotRegistryService.layer,
    BotSessionService.layer,
    BotCockpitService.layer,
    BotDecisionService.layer,
    BotLoopService.layer,
    BotMemoryService.layer,
    BotPlaybookService.layer,
    BotTicketService.layer,
    BotMcpConnectionsService.layer({ redirectUri: "http://127.0.0.1:13773/bot/oauth/callback" }),
    BotUsageLogService.layer,
  ).pipe(Layer.provideMerge(base));
};

type TestServices =
  | BotRegistryService.BotRegistryService
  | BotSessionService.BotSessionService
  | BotCockpitService.BotCockpitService
  | BotDecisionService.BotDecisionService
  | BotLoopService.BotLoopService
  | BotMemoryService.BotMemoryService
  | BotPlaybookService.BotPlaybookService
  | BotTicketService.BotTicketService
  | BotMcpConnectionsService.BotMcpConnectionsService
  | BotUsageLogService.BotUsageLogService
  | FileSystem.FileSystem;

const withServices = <A, E>(effect: Effect.Effect<A, E, TestServices | Scope.Scope>) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const rootDir = yield* fileSystem.makeTempDirectoryScoped({
      prefix: "t3-bot-platform-test-",
    });
    return yield* effect.pipe(Effect.provide(servicesLayer(rootDir)));
  }).pipe(Effect.provide(NodeServices.layer));

const serverServicesLayer = (rootDir: string) => {
  const platform = Layer.mergeAll(
    NodeServices.layer,
    NodeCrypto.layerSecureRandom,
    NodeSqliteClient.layer({ filename: ":memory:" }),
    BotRegistryService.layerWorkspacesConfig(`${rootDir}/workspaces`),
    Layer.succeed(BotMcpHttp.BotMcpHttpTransport, {
      execute: () =>
        Effect.succeed({
          status: 200,
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, result: { tools: [] } }),
        }),
    }),
    Layer.succeed(BotMcpHttp.BotMcpDnsResolver, {
      lookup: () => Effect.succeed(["127.0.0.1"]),
    }),
    Layer.succeed(ServerConfig.ServerConfig, {
      port: 13773,
      stateDir: rootDir,
    } as unknown as ServerConfig.ServerConfig["Service"]),
  );
  const base = BotMcpCredentialStore.layer({ stateDir: rootDir }).pipe(
    Layer.provideMerge(platform),
  );
  const reviewer = BotMemoryReviewer.layer.pipe(
    Layer.provide(BotMemoryService.layer),
    Layer.provide(
      Layer.succeed(
        BotMemoryReviewer.BotMemoryReviewExecutor,
        BotMemoryReviewer.BotMemoryReviewExecutor.of({
          execute: () => Effect.succeed(null),
        }),
      ),
    ),
  );
  const domain = Layer.mergeAll(
    BotRegistryService.layer,
    BotSessionService.layer,
    BotCockpitService.layer,
    BotDecisionService.layer,
    BotLoopService.layer,
    BotMemoryService.layer,
    BotPlaybookService.layer,
    BotTicketService.layer,
    reviewer,
    BotMcpConnectionsService.layer({ redirectUri: "http://127.0.0.1:13773/bot/oauth/callback" }),
    BotUsageLogService.layer.pipe(
      Layer.provide(
        BotUsageLogService.layerConfig({ jsonlPath: `${rootDir}/bot-usage-events.jsonl` }),
      ),
    ),
  ).pipe(Layer.provideMerge(base));
  const platformConfig = layerConfig({ stateDir: rootDir, loopbackPort: 13773 });
  const hooks = layerHooks.pipe(
    Layer.provide(domain),
    Layer.provide(platformConfig),
    Layer.provide(layerEventBus),
    Layer.provide(layerWorkerLifecycleRegistry),
  );
  const core = Layer.mergeAll(
    platformConfig,
    layerEventBus,
    layerWorkerLifecycleRegistry,
    domain,
    hooks,
  );
  return botPlatformServerLayer.pipe(Layer.provideMerge(core));
};

type ServerTestServices =
  | TestServices
  | BotPlatformServer
  | BotPlatformHooks
  | BotWorkerLifecycleRegistry
  | BotMemoryReviewer.BotMemoryReviewer;

const withServerServices = <A, E>(effect: Effect.Effect<A, E, ServerTestServices | Scope.Scope>) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const rootDir = yield* fileSystem.makeTempDirectoryScoped({
      prefix: "t3-bot-server-test-",
    });
    return yield* effect.pipe(Effect.provide(serverServicesLayer(rootDir)));
  }).pipe(Effect.provide(NodeServices.layer));

describe("BotPlatform server integration", () => {
  it.effect("creates isolated bot workspaces and indexes searchable session history", () =>
    withServices(
      Effect.gen(function* () {
        const registry = yield* BotRegistryService.BotRegistryService;
        const sessions = yield* BotSessionService.BotSessionService;
        const fileSystem = yield* FileSystem.FileSystem;
        const bot = (yield* registry.createBot({ name: "Integration" })).bot;
        const threadId = ThreadId.make("thread:bot-integration");
        const started = yield* sessions.startNewSession({ botId: bot.id, threadId, title: "Main" });
        const occurredAt = DateTime.formatIso(yield* DateTime.now);
        yield* sessions.indexHistoryTurn({
          sessionId: started.session.id,
          botId: bot.id,
          role: "user",
          text: "remember the blue deployment key",
          occurredAt,
        });
        const hits = yield* sessions.searchHistory({ botId: bot.id, query: "deployment" });
        assert.strictEqual(hits.hits.length, 1);
        const conversation = yield* sessions.getMainConversation({ botId: bot.id });
        assert.strictEqual(conversation.activeSessionId, started.session.id);
        const stat = yield* fileSystem.stat(bot.workspacePath);
        assert.strictEqual(stat.mode & 0o777, 0o700);
      }),
    ),
  );

  it.effect("injects memory once, resends after reset, and builds strict engine isolation", () =>
    withServices(
      Effect.gen(function* () {
        const registry = yield* BotRegistryService.BotRegistryService;
        const memory = yield* BotMemoryService.BotMemoryService;
        const bot = (yield* registry.createBot({
          name: "Isolated",
          instructions: "Follow the bot contract.",
        })).bot;
        const threadId = ThreadId.make("thread:memory-injection");
        yield* memory.createFact(
          {
            kind: "profile",
            scope: "shared",
            tier: "essential",
            text: "The user prefers concise updates",
          },
          { author: "user", via: "app" },
        );
        const first = yield* memory.buildTurnMemoryContext({ threadId, botId: bot.id });
        assert.include(first?.text ?? "", "<bot_memory>");
        assert.isNull(yield* memory.buildTurnMemoryContext({ threadId, botId: bot.id }));
        yield* memory.markContextReset(threadId);
        assert.strictEqual(
          (yield* memory.buildTurnMemoryContext({ threadId, botId: bot.id }))?.kind,
          "full",
        );

        for (const engine of ["claude", "antigravity"] as const) {
          const isolation = buildBotSessionIsolationConfig({
            bot,
            threadId,
            engine,
            stateDir: "/tmp/t3-state",
            loopbackPort: 13773,
            masterSecret: "secret",
          });
          assert.strictEqual(isolation.mcpServer.url, "http://127.0.0.1:13773/bot/mcp");
          assert.match(isolation.mcpServer.headers.authorization ?? "", /^Bearer /);
          assert.include(isolation.systemPromptAppend, "Follow the bot contract.");
          if (engine === "claude") {
            assert.strictEqual(isolation.environment.CLAUDE_CODE_DISABLE_AUTO_MEMORY, "1");
            assert.isUndefined(isolation.environment.CLAUDE_CONFIG_DIR);
            assert.strictEqual(isolation.strictMcpConfig, true);
            assert.deepStrictEqual(isolation.settingSources, []);
          } else {
            assert.isUndefined(isolation.environment.GEMINI_HOME);
            assert.strictEqual(isolation.strictMcpConfig, true);
          }
        }
      }),
    ),
  );

  it.effect("authenticates /bot/mcp per bot, exposes 13 lean tools, and refuses deleted bots", () =>
    withServices(
      Effect.gen(function* () {
        const registry = yield* BotRegistryService.BotRegistryService;
        const sessions = yield* BotSessionService.BotSessionService;
        const memory = yield* BotMemoryService.BotMemoryService;
        const connections = yield* BotMcpConnectionsService.BotMcpConnectionsService;
        const bot = (yield* registry.createBot({ name: "McpBot" })).bot;
        const runtime = makeBotSystemMcpRuntime({ memory, sessions, registry, connections });
        const masterSecret = "a".repeat(64);
        const token = mintBotMcpToken(masterSecret, bot.id);

        const listReply = yield* handleBotMcpRequest({
          masterSecret,
          authorization: `Bearer ${token}`,
          knownBotIds: [bot.id],
          body: { jsonrpc: "2.0", id: 1, method: "tools/list" },
          runtime,
          connections,
        });
        assert.strictEqual(listReply.status, 200);
        const tools = (listReply.body as { result: { tools: Array<{ name: string }> } }).result
          .tools;
        assert.strictEqual(tools.length, 20);
        assert.include(
          tools.map((tool) => tool.name),
          "bot_playbook",
        );
        assert.include(
          tools.map((tool) => tool.name),
          "bot_memory_patch",
        );
        assert.include(
          tools.map((tool) => tool.name),
          "bot_service_search",
        );
        assert.include(
          tools.map((tool) => tool.name),
          "bot_decision",
        );

        const saveReply = yield* handleBotMcpRequest({
          masterSecret,
          authorization: `Bearer ${token}`,
          knownBotIds: [bot.id],
          body: {
            jsonrpc: "2.0",
            id: 2,
            method: "tools/call",
            params: {
              name: "bot_memory_save",
              arguments: {
                text: "Deployments target Adelaide timezone",
                kind: "profile",
                scope: "bot",
              },
            },
          },
          runtime,
          connections,
        });
        assert.strictEqual(saveReply.status, 200);
        const listed = yield* memory.listFacts({ botId: bot.id });
        assert.strictEqual(listed.facts.length, 1);

        const refusedReply = yield* handleBotMcpRequest({
          masterSecret,
          authorization: `Bearer ${token}`,
          knownBotIds: [],
          body: { jsonrpc: "2.0", id: 3, method: "tools/list" },
          runtime,
          connections,
        });
        assert.strictEqual(refusedReply.status, 401);
      }),
    ),
  );

  it.effect("runs cockpit state, decisions, triggers, and workers through the MCP runtime", () =>
    withServices(
      Effect.gen(function* () {
        const registry = yield* BotRegistryService.BotRegistryService;
        const sessions = yield* BotSessionService.BotSessionService;
        const cockpit = yield* BotCockpitService.BotCockpitService;
        const decisions = yield* BotDecisionService.BotDecisionService;
        const loops = yield* BotLoopService.BotLoopService;
        const memory = yield* BotMemoryService.BotMemoryService;
        const connections = yield* BotMcpConnectionsService.BotMcpConnectionsService;
        const bot = (yield* registry.createBot({ name: "CockpitBot" })).bot;
        const runtime = makeBotSystemMcpRuntime({
          memory,
          sessions,
          registry,
          connections,
          cockpit,
          decisions,
          loops,
        });
        const masterSecret = "b".repeat(64);
        const token = mintBotMcpToken(masterSecret, bot.id);
        const call = (id: number, name: string, args: Record<string, unknown>) =>
          handleBotMcpRequest({
            masterSecret,
            authorization: `Bearer ${token}`,
            knownBotIds: [bot.id],
            body: {
              jsonrpc: "2.0",
              id,
              method: "tools/call",
              params: { name, arguments: args },
            },
            runtime,
            connections,
          });

        const stateReply = yield* call(1, "bot_state", {
          action: "set",
          key: "focus",
          valueJson: '{"task":"wave2"}',
        });
        assert.strictEqual(stateReply.status, 200);
        const entries = yield* cockpit.listState({ botId: bot.id });
        assert.strictEqual(entries.entries.length, 1);
        assert.strictEqual(entries.entries[0]?.updatedBy, "bot");
        const snapshot = yield* cockpit.readAppSnapshot({
          botId: bot.id,
          workspacePath: bot.workspacePath,
        });
        assert.strictEqual(snapshot.hasApp, false);
        assert.strictEqual(snapshot.state.length, 1);

        const decisionReply = yield* call(2, "bot_decision", {
          action: "propose",
          actionClass: "launch_thread",
          title: "Run the migration",
          proposedActionJson: '{"thread":"x"}',
          risk: "low",
        });
        assert.strictEqual(decisionReply.status, 200);
        const pending = yield* decisions.listDecisions({ botId: bot.id, state: "pending" });
        assert.strictEqual(pending.decisions.length, 1);
        const unreadBot = yield* registry.getBot(bot.id);
        assert.strictEqual(unreadBot.unread, true);

        const resolved = yield* decisions.resolveDecision({
          decisionId: pending.decisions[0]!.id,
          resolution: "approve",
        });
        assert.strictEqual(resolved.decision.state, "approved");

        const policy = yield* decisions.setAutonomyPolicy({ botId: bot.id, level: "co-pilot" });
        assert.strictEqual(policy.level, "co-pilot");

        const triggerReply = yield* call(3, "bot_trigger", {
          action: "create",
          name: "hourly",
          kind: "interval",
          prompt: "check in",
          everyMinutes: 60,
        });
        assert.strictEqual(triggerReply.status, 200);
        const triggers = yield* loops.listTriggers({ botId: bot.id });
        assert.strictEqual(triggers.triggers.length, 1);
        assert.strictEqual(triggers.triggers[0]?.kind, "interval");

        const workerReply = yield* call(4, "bot_worker_track", {
          action: "track",
          workerThreadId: "thread:worker-1",
          purpose: "build the thing",
        });
        assert.strictEqual(workerReply.status, 200);
        const workers = yield* loops.listTrackedWorkers({ botId: bot.id });
        assert.strictEqual(workers.length, 1);
        assert.strictEqual(workers[0]?.state, "running");
      }),
    ),
  );

  it("assigns bot RPC methods to the intended client and server scopes", () => {
    assert.strictEqual(
      CLIENT_GUARDED_RPC_SCOPES[BOT_PLATFORM_WS_METHODS.botsCreate],
      AuthOrchestrationOperateScope,
    );
    assert.strictEqual(
      CLIENT_GUARDED_RPC_SCOPES[BOT_PLATFORM_WS_METHODS.memoryCreate],
      AuthOrchestrationOperateScope,
    );
    assert.strictEqual(
      CLIENT_GUARDED_RPC_SCOPES[BOT_PLATFORM_WS_METHODS.connectionsAdd],
      AuthProvidersManageScope,
    );
    assert.strictEqual(
      CLIENT_GUARDED_RPC_SCOPES[BOT_PLATFORM_WS_METHODS.connectionsRefresh],
      AuthProvidersManageScope,
    );
    assert.strictEqual(
      CLIENT_GUARDED_RPC_SCOPES[BOT_PLATFORM_WS_METHODS.signInStart],
      AuthProvidersManageScope,
    );
    assert.strictEqual(
      requiredScopeForRpcMethod(BOT_PLATFORM_WS_METHODS.botsList),
      AuthOrchestrationReadScope,
    );
    assert.strictEqual(
      requiredScopeForRpcMethod(BOT_PLATFORM_WS_METHODS.botsCreate),
      AuthOrchestrationOperateScope,
    );
    assert.strictEqual(
      requiredScopeForRpcMethod(BOT_PLATFORM_WS_METHODS.connectionsAdd),
      AuthProvidersManageScope,
    );
    assert.strictEqual(
      requiredScopeForRpcMethod(BOT_PLATFORM_WS_METHODS.connectionsRefresh),
      AuthProvidersManageScope,
    );
    assert.strictEqual(
      CLIENT_GUARDED_RPC_SCOPES[BOT_PLATFORM_WS_METHODS.signInList],
      AuthOrchestrationReadScope,
    );
    assert.strictEqual(
      requiredScopeForRpcMethod(BOT_PLATFORM_WS_METHODS.signInList),
      AuthOrchestrationReadScope,
    );
    assert.strictEqual(
      CLIENT_GUARDED_RPC_SCOPES[BOT_PLATFORM_WS_METHODS.cockpitRead],
      AuthOrchestrationReadScope,
    );
    assert.strictEqual(
      CLIENT_GUARDED_RPC_SCOPES[BOT_PLATFORM_WS_METHODS.stateSet],
      AuthOrchestrationOperateScope,
    );
    assert.strictEqual(
      CLIENT_GUARDED_RPC_SCOPES[BOT_PLATFORM_WS_METHODS.autonomySetPolicy],
      AuthSettingsWriteScope,
    );
    assert.strictEqual(
      CLIENT_GUARDED_RPC_SCOPES[BOT_PLATFORM_WS_METHODS.triggersRunNow],
      AuthOrchestrationOperateScope,
    );
    assert.strictEqual(
      requiredScopeForRpcMethod(BOT_PLATFORM_WS_METHODS.decisionsList),
      AuthOrchestrationReadScope,
    );
    assert.strictEqual(
      requiredScopeForRpcMethod(BOT_PLATFORM_WS_METHODS.decisionsResolve),
      AuthOrchestrationOperateScope,
    );
    assert.strictEqual(
      requiredScopeForRpcMethod(BOT_PLATFORM_WS_METHODS.autonomySetPolicy),
      AuthSettingsWriteScope,
    );
    assert.strictEqual(
      requiredScopeForRpcMethod(BOT_PLATFORM_WS_METHODS.loopRunsList),
      AuthOrchestrationReadScope,
    );
    assert.strictEqual(
      CLIENT_GUARDED_RPC_SCOPES[BOT_PLATFORM_WS_METHODS.usageRecord],
      AuthOrchestrationOperateScope,
    );
    assert.strictEqual(
      CLIENT_GUARDED_RPC_SCOPES[BOT_PLATFORM_WS_METHODS.usageList],
      AuthOrchestrationReadScope,
    );
    assert.strictEqual(
      CLIENT_GUARDED_RPC_SCOPES[BOT_PLATFORM_WS_METHODS.usageSummary],
      AuthOrchestrationReadScope,
    );
    assert.strictEqual(
      requiredScopeForRpcMethod(BOT_PLATFORM_WS_METHODS.usageRecord),
      AuthOrchestrationOperateScope,
    );
    assert.strictEqual(
      requiredScopeForRpcMethod(BOT_PLATFORM_WS_METHODS.usageList),
      AuthOrchestrationReadScope,
    );
    assert.strictEqual(
      requiredScopeForRpcMethod(BOT_PLATFORM_WS_METHODS.usageSummary),
      AuthOrchestrationReadScope,
    );
    // Internal tickets: reads are read-scope, mutations are operate-scope.
    assert.strictEqual(
      CLIENT_GUARDED_RPC_SCOPES[BOT_PLATFORM_WS_METHODS.ticketsList],
      AuthOrchestrationReadScope,
    );
    assert.strictEqual(
      requiredScopeForRpcMethod(BOT_PLATFORM_WS_METHODS.ticketsList),
      AuthOrchestrationReadScope,
    );
    for (const method of [
      BOT_PLATFORM_WS_METHODS.ticketsCreate,
      BOT_PLATFORM_WS_METHODS.ticketsUpdate,
      BOT_PLATFORM_WS_METHODS.ticketsMarkRead,
    ] as const) {
      assert.strictEqual(CLIENT_GUARDED_RPC_SCOPES[method], AuthOrchestrationOperateScope, method);
      assert.strictEqual(requiredScopeForRpcMethod(method), AuthOrchestrationOperateScope, method);
    }
  });

  it.effect("records usage events end-to-end with scrubbed payloads and a NDJSON mirror", () =>
    withServerServices(
      Effect.gen(function* () {
        const botPlatform = yield* BotPlatformServer;
        const fileSystem = yield* FileSystem.FileSystem;
        const created = yield* botPlatform.botsCreate({ name: "Telemetry" });
        // Server-side lifecycle instrumentation lands automatically.
        const auto = yield* botPlatform.usageList({ botId: created.bot.id });
        assert.strictEqual(auto.events.length, 1);
        assert.strictEqual(auto.events[0]?.eventType, "bot.created");
        assert.strictEqual(auto.events[0]?.surface, "server");

        const recorded = yield* botPlatform.usageRecord({
          events: [
            {
              surface: "web",
              category: "ui",
              eventType: "ui.cockpit_toggled",
              botId: created.bot.id,
              outcome: "ok",
              durationMs: 5,
            },
            {
              surface: "desktop",
              category: "cockpit",
              eventType: "cockpit.opened",
              payload: { token: "never-stored", note: "hello" },
            },
          ],
        });
        assert.strictEqual(recorded.recorded, 2);

        const uiEvents = yield* botPlatform.usageList({ category: "ui" });
        assert.strictEqual(uiEvents.events.length, 1);
        const cockpitEvents = yield* botPlatform.usageList({ surface: "desktop" });
        assert.strictEqual(cockpitEvents.events[0]?.payloadJson.includes("never-stored"), false);
        assert.strictEqual(cockpitEvents.events[0]?.payloadJson.includes("[redacted]"), true);

        const summary = yield* botPlatform.usageSummary({});
        assert.strictEqual(summary.totalEvents, 3);
        assert.strictEqual(summary.avgDurationMs, 5);
        assert.strictEqual(
          summary.byEventType.some((entry) => entry.key === "bot.created" && entry.count === 1),
          true,
        );
        assert.strictEqual(summary.jsonlPath !== null, true);

        const raw = yield* fileSystem.readFileString(summary.jsonlPath ?? "");
        assert.strictEqual(raw.trim().split("\n").length, 3);
        assert.strictEqual(raw.includes("never-stored"), false);
      }),
    ),
  );

  it("carries over active thread model, falls back when saved engine is disabled, and excludes Codex", () => {
    const provider = (
      instanceId: string,
      driver: ServerProvider["driver"],
      enabled: boolean,
      modelSlug: string,
    ): ServerProvider => ({
      instanceId: ProviderInstanceId.make(instanceId),
      driver,
      displayName: instanceId === "claudeAgent" ? "Claude Code" : instanceId,
      enabled,
      installed: true,
      version: "1.0.0",
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-12-06T00:00:00.000Z",
      models: [{ slug: modelSlug, name: modelSlug, isCustom: false, capabilities: null }],
      slashCommands: [],
      skills: [],
    });

    const snapshots = [
      provider("codex", ProviderDriverKind.make("codex"), true, "gpt-5.4"),
      provider("claudeAgent", ProviderDriverKind.make("claudeAgent"), false, "claude-opus-5-5"),
      provider("pi", ProviderDriverKind.make("pi"), true, "hpc-deepseek/deepseek-v4.1-flash"),
    ];

    const autoSelected = resolveBotSessionModelSelection(null, snapshots);
    assert.isTrue(autoSelected.ok);
    if (autoSelected.ok) {
      assert.strictEqual(autoSelected.modelSelection.instanceId, "pi");
      assert.strictEqual(autoSelected.modelSelection.model, "hpc-deepseek/deepseek-v4.1-flash");
    }

    const fromActiveThread = resolveBotSessionModelSelection(
      { instanceId: ProviderInstanceId.make("claudeAgent"), model: "claude-opus-5-5" },
      snapshots,
      {
        instanceId: ProviderInstanceId.make("pi"),
        model: "hpc/qwen4-35b-a3b",
        options: [{ id: "thinking", value: "low" }],
      },
    );
    assert.isTrue(fromActiveThread.ok);
    if (fromActiveThread.ok) {
      assert.strictEqual(fromActiveThread.modelSelection.instanceId, "pi");
      assert.strictEqual(fromActiveThread.modelSelection.model, "hpc/qwen4-35b-a3b");
      assert.deepStrictEqual(fromActiveThread.modelSelection.options, [
        { id: "thinking", value: "low" },
      ]);
    }

    const fallbackFromDisabled = resolveBotSessionModelSelection(
      { instanceId: ProviderInstanceId.make("claudeAgent"), model: "claude-opus-5-5" },
      snapshots,
    );
    assert.isTrue(fallbackFromDisabled.ok);
    if (fallbackFromDisabled.ok) {
      assert.strictEqual(fallbackFromDisabled.modelSelection.instanceId, "pi");
      assert.strictEqual(
        fallbackFromDisabled.modelSelection.model,
        "hpc-deepseek/deepseek-v4.1-flash",
      );
    }

    const onlyCodexEnabled = resolveBotSessionModelSelection(
      { instanceId: ProviderInstanceId.make("claudeAgent"), model: "claude-opus-5-5" },
      [
        provider("codex", ProviderDriverKind.make("codex"), true, "gpt-5.4"),
        provider("claudeAgent", ProviderDriverKind.make("claudeAgent"), false, "claude-opus-5-5"),
      ],
    );
    assert.isFalse(onlyCodexEnabled.ok);
  });

  it("accepts explicit local ACP harnesses without auto-falling back to them, and rejects Codex", () => {
    const provider = (
      instanceId: string,
      driver: ServerProvider["driver"],
      enabled: boolean,
      modelSlug: string,
    ): ServerProvider => ({
      instanceId: ProviderInstanceId.make(instanceId),
      driver,
      displayName: instanceId,
      enabled,
      installed: true,
      version: "1.0.0",
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-12-06T00:00:00.000Z",
      models: [{ slug: modelSlug, name: modelSlug, isCustom: false, capabilities: null }],
      slashCommands: [],
      skills: [],
    });

    const acpOnly = resolveBotSessionModelSelection(null, [
      provider("acpRegistry", ProviderDriverKind.make("acpRegistry"), true, "local-operator"),
    ]);
    assert.isFalse(acpOnly.ok);

    const allEnabled = resolveBotSessionModelSelection(null, [
      provider("acpRegistry", ProviderDriverKind.make("acpRegistry"), true, "local-operator"),
      provider("pi", ProviderDriverKind.make("pi"), true, "hpc/qwen4-35b-a3b"),
      provider("antigravity", ProviderDriverKind.make("antigravity"), true, "neon-pro"),
      provider("claudeAgent", ProviderDriverKind.make("claudeAgent"), true, "claude-opus-5-5"),
    ]);
    assert.isTrue(allEnabled.ok);
    if (allEnabled.ok) {
      assert.strictEqual(allEnabled.modelSelection.instanceId, "pi");
    }

    const noPi = resolveBotSessionModelSelection(null, [
      provider("acpRegistry", ProviderDriverKind.make("acpRegistry"), true, "local-operator"),
      provider("antigravity", ProviderDriverKind.make("antigravity"), true, "neon-pro"),
      provider("claudeAgent", ProviderDriverKind.make("claudeAgent"), true, "claude-opus-5-5"),
    ]);
    assert.isTrue(noPi.ok);
    if (noPi.ok) {
      assert.strictEqual(noPi.modelSelection.instanceId, "claudeAgent");
    }

    const antigravityAndAcp = resolveBotSessionModelSelection(null, [
      provider("acpRegistry", ProviderDriverKind.make("acpRegistry"), true, "local-operator"),
      provider("antigravity", ProviderDriverKind.make("antigravity"), true, "neon-pro"),
    ]);
    assert.isTrue(antigravityAndAcp.ok);
    if (antigravityAndAcp.ok) {
      assert.strictEqual(antigravityAndAcp.modelSelection.instanceId, "antigravity");
    }

    const preferredAcp = resolveBotSessionModelSelection(
      { instanceId: ProviderInstanceId.make("acpRegistry"), model: "local-operator" },
      [provider("acpRegistry", ProviderDriverKind.make("acpRegistry"), true, "local-operator")],
    );
    assert.isTrue(preferredAcp.ok);

    const preferredCodex = resolveBotSessionModelSelection(
      { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
      [provider("codex", ProviderDriverKind.make("codex"), true, "gpt-5.4")],
    );
    assert.isFalse(preferredCodex.ok);
  });

  it.effect("wires worker milestones and manual trigger runs through the live platform", () =>
    withServerServices(
      Effect.gen(function* () {
        const server = yield* BotPlatformServer;
        const hooks = yield* BotPlatformHooks;
        const registry = yield* BotRegistryService.BotRegistryService;
        const loops = yield* BotLoopService.BotLoopService;
        const sessions = yield* BotSessionService.BotSessionService;
        const bot = (yield* registry.createBot({ name: "Wired" })).bot;

        const trigger = yield* loops.createTrigger({
          botId: bot.id,
          name: "pulse",
          kind: "interval",
          prompt: "check in",
          everyMinutes: 30,
        });
        const first = yield* server.triggersRunNow({ botId: bot.id, triggerId: trigger.id });
        assert.strictEqual(first.run.status, "started");
        assert.strictEqual(first.run.triggerId, trigger.id);
        assert.isNotNull(
          (yield* loops.listTriggers({ botId: bot.id })).triggers[0]?.lastTriggeredAt,
        );
        const second = yield* server.triggersRunNow({ botId: bot.id, triggerId: trigger.id });
        assert.strictEqual(second.run.status, "skipped_cooldown");
        const wrongBot = yield* Effect.flip(
          server.triggersRunNow({ botId: "bot-other" as BotId, triggerId: trigger.id }),
        );
        assert.strictEqual(wrongBot._tag, "BotPlatformError");

        const workerThreadId = ThreadId.make("thread:worker-wired");
        yield* loops.trackWorkerThread({
          botId: bot.id,
          workerThreadId,
          purpose: "wire the loop",
        });
        yield* hooks.recordWorkerThreadMilestone({
          threadId: workerThreadId,
          state: "waiting_approval",
          summary: "needs a deploy approval",
        });
        const waitingWorker = (yield* loops.listTrackedWorkers({ botId: bot.id }))[0];
        assert.strictEqual(waitingWorker?.state, "waiting_approval");
        assert.strictEqual(waitingWorker?.lastSummary, "needs a deploy approval");
        assert.strictEqual((yield* registry.getBot(bot.id)).unread, true);

        yield* registry.setUnread({ botId: bot.id, unread: false });
        yield* hooks.recordWorkerThreadMilestone({
          threadId: workerThreadId,
          state: "completed",
          summary: "shipped",
        });
        const completedWorker = (yield* loops.listTrackedWorkers({ botId: bot.id }))[0];
        assert.strictEqual(completedWorker?.state, "completed");
        assert.strictEqual((yield* registry.getBot(bot.id)).unread, false);

        yield* loops.trackWorkerThread({
          botId: bot.id,
          workerThreadId,
          purpose: "wire the loop again",
        });
        yield* hooks.recordWorkerThreadMilestone({
          threadId: workerThreadId,
          state: "failed",
          summary: "deploy exploded",
        });
        assert.strictEqual((yield* registry.getBot(bot.id)).unread, true);
        assert.strictEqual(
          (yield* loops.listTrackedWorkers({ botId: bot.id }))[0]?.state,
          "failed",
        );

        const sessionThreadId = ThreadId.make("thread:bot-session-wired");
        yield* sessions.startNewSession({
          botId: bot.id,
          threadId: sessionThreadId,
          title: "Main",
        });
        yield* loops.trackWorkerThread({
          botId: bot.id,
          workerThreadId: sessionThreadId,
          purpose: "accidental self track",
        });
        yield* registry.setUnread({ botId: bot.id, unread: false });
        yield* hooks.recordWorkerThreadMilestone({
          threadId: sessionThreadId,
          state: "failed",
          summary: "must be ignored",
        });
        const selfTracked = (yield* loops.listTrackedWorkers({ botId: bot.id })).find(
          (worker) => worker.workerThreadId === sessionThreadId,
        );
        assert.strictEqual(selfTracked?.state, "running");
        assert.strictEqual((yield* registry.getBot(bot.id)).unread, false);

        const lifecycle = yield* BotWorkerLifecycleRegistry;
        const wakeups: Array<BotWorkerWakeupEvent> = [];
        yield* lifecycle.register({
          readWorkerSummary: ({ workerThreadId }) =>
            Effect.succeed(`Extracted final reply from ${workerThreadId}`),
          notifyBot: (event) =>
            Effect.sync(() => {
              wakeups.push(event);
            }),
        });
        const wakeupWorkerId = ThreadId.make("thread:worker-wakeup-1");
        yield* loops.trackWorkerThread({
          botId: bot.id,
          workerThreadId: wakeupWorkerId,
          purpose: "run tests and summarize",
        });
        yield* hooks.recordWorkerThreadMilestone({
          threadId: wakeupWorkerId,
          state: "completed",
        });
        const updatedWorker = (yield* loops.listTrackedWorkers({ botId: bot.id })).find(
          (worker) => worker.workerThreadId === wakeupWorkerId,
        );
        assert.strictEqual(
          updatedWorker?.lastSummary,
          "Extracted final reply from thread:worker-wakeup-1",
        );
        assert.strictEqual(wakeups.length, 1);
        assert.strictEqual(wakeups[0]?.workerThreadId, wakeupWorkerId);
        assert.strictEqual(wakeups[0]?.state, "completed");
        assert.strictEqual(
          wakeups[0]?.summary,
          "Extracted final reply from thread:worker-wakeup-1",
        );
        const historyHits = yield* sessions.searchHistory({
          botId: bot.id,
          query: "Extracted final reply",
        });
        assert.strictEqual(historyHits.hits.length, 1);
        assert.strictEqual(historyHits.hits[0]?.source, "worker");
      }),
    ),
  );

  it.effect(
    "executes 0-token preflight, reuses and 3-day-rotates routine side sessions, escalates NOTIFY, wakes decisions, and emits milestones",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const rootDir = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "t3-bot-closed-loop-test-",
        });
        const sentMessages: Array<{ readonly threadId: ThreadId; readonly text: string }> = [];
        const archivedThreads: Array<ThreadId> = [];
        const publishedMilestones: Array<MilestoneEvent> = [];
        const liveShells = new Map<
          ThreadId,
          {
            readonly id: ThreadId;
            readonly projectId: ProjectId;
            readonly deletedAt: null;
            readonly archivedAt: string | null;
            readonly activeRunId: null;
            readonly providerInstanceId: ProviderInstanceId;
          }
        >();
        let launchedCounter = 0;
        const publishedAwarenessThreads: Array<ThreadId> = [];

        const orchestrationMocks = Layer.mergeAll(
          Layer.succeed(ProjectService.ProjectService, {
            bootstrap: (input: { readonly projectId: ProjectId }) =>
              Effect.succeed({ project: { id: input.projectId } }),
          } as unknown as ProjectService.ProjectService["Service"]),
          Layer.succeed(ThreadLaunchService.ThreadLaunchService, {
            launch: (input: { readonly projectId: ProjectId }) =>
              Effect.sync(() => {
                launchedCounter += 1;
                const threadId = ThreadId.make(`thread:routine-launched-${launchedCounter}`);
                liveShells.set(threadId, {
                  id: threadId,
                  projectId: input.projectId,
                  deletedAt: null,
                  archivedAt: null,
                  activeRunId: null,
                  providerInstanceId: ProviderInstanceId.make("pi"),
                });
                return { threadId };
              }),
          } as unknown as ThreadLaunchService.ThreadLaunchService["Service"]),
          Layer.succeed(ThreadManagementService.ThreadManagementService, {
            sendToThread: (input: { readonly threadId: ThreadId; readonly text: string }) =>
              Effect.sync(() => {
                sentMessages.push({ threadId: input.threadId, text: input.text });
                return {};
              }),
            dispatch: (command: { readonly type: string; readonly threadId?: ThreadId }) =>
              Effect.sync(() => {
                if (command.type === "thread.archive" && command.threadId !== undefined) {
                  archivedThreads.push(command.threadId);
                  const existing = liveShells.get(command.threadId);
                  if (existing !== undefined) {
                    liveShells.set(command.threadId, {
                      ...existing,
                      archivedAt: "2026-12-08T00:00:00.000Z",
                    });
                  }
                }
                return { sequence: 1 };
              }),
          } as unknown as ThreadManagementService.ThreadManagementService["Service"]),
          Layer.succeed(AgentAwarenessRelay.AgentAwarenessRelay, {
            publishThread: (threadId: ThreadId) =>
              Effect.sync(() => {
                publishedAwarenessThreads.push(threadId);
              }),
            drain: Effect.void,
            requestCatchUp: () => Effect.void,
            start: () => Effect.void,
          } as unknown as AgentAwarenessRelay.AgentAwarenessRelay["Service"]),
          Layer.succeed(ProjectionStore.ProjectionStoreV2, {
            getThreadShell: (threadId: ThreadId) =>
              Effect.succeed(liveShells.get(threadId) ?? null),
            getShellSnapshot: () => Effect.succeed({ threads: [] }),
            getThreadRecords: () => Effect.succeed({ messages: [], runtimeRequests: [] }),
          } as unknown as ProjectionStore.ProjectionStoreV2["Service"]),
          Layer.succeed(MilestoneHub.MilestoneHub, {
            publish: (event: MilestoneEvent) =>
              Effect.sync(() => {
                publishedMilestones.push(event);
              }),
          } as unknown as MilestoneHub.MilestoneHub["Service"]),
        );

        const fullLayer = serverServicesLayer(rootDir).pipe(Layer.provideMerge(orchestrationMocks));

        yield* Effect.gen(function* () {
          const server = yield* BotPlatformServer;
          const hooks = yield* BotPlatformHooks;
          const registry = yield* BotRegistryService.BotRegistryService;
          const sessions = yield* BotSessionService.BotSessionService;
          const loops = yield* BotLoopService.BotLoopService;
          const sql = yield* SqlClient.SqlClient;

          const bot = (yield* registry.createBot({
            name: "Ops Runner",
            modelSelection: {
              instanceId: ProviderInstanceId.make("pi"),
              model: "hpc-deepseek/deepseek-v4.1-flash",
            },
          })).bot;

          // Seed a live main thread for escalation & decision wakeups.
          const mainThreadId = ThreadId.make("thread:main-ops-1");
          liveShells.set(mainThreadId, {
            id: mainThreadId,
            projectId: ProjectId.make(`project:bot:${bot.id}`),
            deletedAt: null,
            archivedAt: null,
            activeRunId: null,
            providerInstanceId: ProviderInstanceId.make("pi"),
          });
          yield* sessions.startNewSession({
            botId: bot.id,
            threadId: mainThreadId,
            title: "Main",
          });

          // 1. 0-token preflight no-op: exits 1 -> skipped_noop without launching a thread or burning budget.
          const noopTrigger = yield* loops.createTrigger({
            botId: bot.id,
            name: "quiet-check",
            kind: "interval",
            prompt: "Check alerts.",
            preflightCommand: "echo 'all green' && exit 1",
            everyMinutes: 10,
          });
          const noopRun = yield* server.triggersRunNow({
            botId: bot.id,
            triggerId: noopTrigger.id,
          });
          assert.strictEqual(noopRun.run.status, "skipped_noop");
          assert.isNull(noopRun.run.workerThreadId);
          assert.strictEqual(launchedCounter, 0);
          assert.strictEqual(sentMessages.length, 0);

          // 2. Passing preflight launches a reusable routine side session and attaches stdout.
          const activeTrigger = yield* loops.createTrigger({
            botId: bot.id,
            name: "pr-watch",
            kind: "interval",
            prompt: "Inspect open PRs.",
            preflightCommand: "echo '2 PRs waiting'",
            everyMinutes: 15,
          });
          const run1 = yield* server.triggersRunNow({
            botId: bot.id,
            triggerId: activeTrigger.id,
          });
          assert.strictEqual(run1.run.status, "started");
          assert.strictEqual(run1.run.workerThreadId, ThreadId.make("thread:routine-launched-1"));
          assert.strictEqual(launchedCounter, 1);
          assert.strictEqual(sentMessages.length, 1);
          assert.include(sentMessages[0]?.text ?? "", "<preflight_output>\n2 PRs waiting");

          // Quiet NO_ACTION completion settles the loop run without waking main or setting unread.
          yield* hooks.recordCompletedTurn({
            threadId: ThreadId.make("thread:routine-launched-1"),
            turnId: TurnId.make("turn-routine-1"),
            userText: sentMessages[0]?.text ?? "",
            assistantText: "NO_ACTION: both PRs are still draft",
          });
          const afterQuiet = (yield* loops.listLoopRuns({ botId: bot.id, limit: 10 })).runs.find(
            (run) => run.id === run1.run.id,
          );
          assert.strictEqual(afterQuiet?.status, "completed");
          assert.strictEqual(afterQuiet?.notifiedUser, false);
          assert.strictEqual(afterQuiet?.summary, "both PRs are still draft");
          assert.strictEqual((yield* registry.getBot(bot.id)).unread, false);
          assert.strictEqual(sentMessages.length, 1);
          const routineHistory = yield* sessions.searchHistory({
            botId: bot.id,
            query: "both PRs are still draft",
          });
          assert.strictEqual(routineHistory.hits[0]?.source, "routine");

          // 3. Running again within 3 days reuses the same routine side session; NOTIFY escalates.
          const createdWebhook = yield* server.triggersCreate({
            botId: bot.id,
            name: "ci-hook",
            kind: "webhook",
            prompt: "Investigate webhook alert.",
          });
          assert.isNull(createdWebhook.trigger.webhookKey);
          assert.isString(createdWebhook.revealedWebhookKey);
          const listedHooks = yield* server.triggersList({ botId: bot.id });
          const listedCiHook = listedHooks.triggers.find((t) => t.id === createdWebhook.trigger.id);
          assert.isNull(listedCiHook?.webhookKey);
          const rotatedWebhook = yield* server.triggersUpdate({
            triggerId: createdWebhook.trigger.id,
            rotateWebhookKey: true,
          });
          assert.isString(rotatedWebhook.revealedWebhookKey);
          assert.notStrictEqual(
            rotatedWebhook.revealedWebhookKey,
            createdWebhook.revealedWebhookKey,
          );
          const hookTrigger = rotatedWebhook.trigger;
          const hookOutcome = yield* server.triggerWebhook({
            webhookKey: rotatedWebhook.revealedWebhookKey!,
            payload: '{"build":"red"}',
          });
          assert.strictEqual(hookOutcome.status, "started");
          assert.strictEqual(launchedCounter, 1);
          assert.strictEqual(sentMessages.length, 2);
          assert.strictEqual(sentMessages[1]?.threadId, ThreadId.make("thread:routine-launched-1"));
          assert.include(sentMessages[1]?.text ?? "", '<webhook_payload>\n{"build":"red"}');

          yield* hooks.recordCompletedTurn({
            threadId: ThreadId.make("thread:routine-launched-1"),
            turnId: TurnId.make("turn-routine-2"),
            userText: sentMessages[1]?.text ?? "",
            assistantText: "NOTIFY: main build failed on lint",
          });
          const afterNotify = (yield* loops.listLoopRuns({ botId: bot.id, limit: 10 })).runs.find(
            (run) => run.id === hookOutcome.runId,
          );
          assert.strictEqual(afterNotify?.status, "completed");
          assert.strictEqual(afterNotify?.notifiedUser, true);
          assert.strictEqual((yield* registry.getBot(bot.id)).unread, true);
          assert.strictEqual(sentMessages.length, 3);
          assert.strictEqual(sentMessages[2]?.threadId, mainThreadId);
          assert.include(sentMessages[2]?.text ?? "", "[Routine update: ci-hook]");
          assert.include(sentMessages[2]?.text ?? "", "main build failed on lint");
          assert.isTrue(
            publishedMilestones.some(
              (event) =>
                event.type === "thread.run_settled" &&
                event.threadId === ThreadId.make("thread:routine-launched-1"),
            ),
          );

          // 4. Routine side session older than 3 days auto-archives and rotates to a fresh thread.
          const activeRoutine = yield* sessions.findActiveRoutineSession(bot.id);
          assert.isTrue(Option.isSome(activeRoutine));
          if (Option.isSome(activeRoutine)) {
            const fourDaysBeforeStarted = DateTime.formatIso(
              DateTime.add(DateTime.makeUnsafe(activeRoutine.value.startedAt), { days: -4 }),
            );
            yield* sql`
              UPDATE bot_sessions
              SET started_at = ${fourDaysBeforeStarted}
              WHERE id = ${activeRoutine.value.id}
            `;
          }
          const runAfterExpiry = yield* server.triggersRunNow({
            botId: bot.id,
            triggerId: activeTrigger.id,
          });
          assert.strictEqual(runAfterExpiry.run.status, "started");
          assert.strictEqual(
            runAfterExpiry.run.workerThreadId,
            ThreadId.make("thread:routine-launched-2"),
          );
          assert.deepEqual(archivedThreads, [ThreadId.make("thread:routine-launched-1")]);
          // Settle run 2 via failure hook to verify failed routine cleanup too.
          yield* hooks.recordWorkerThreadMilestone({
            threadId: ThreadId.make("thread:routine-launched-2"),
            state: "failed",
          });
          const failedRoutine = (yield* loops.listLoopRuns({ botId: bot.id, limit: 10 })).runs.find(
            (run) => run.id === runAfterExpiry.run.id,
          );
          assert.strictEqual(failedRoutine?.status, "failed");

          // 5. Pending Decision Card emits MilestoneHub thread.needs_input; resolving emits
          // thread.input_resolved and wakes the bot thread with the user's feedback note.
          // @effect-diagnostics-next-line anyUnknownInErrorContext:off - the optional runtime hook keeps its upstream error type opaque in this integration harness.
          const proposed = (yield* server.botMcpRuntime.decisionPropose!({
            botId: bot.id,
            actionClass: "deploy.staging",
            actionKind: "deploy",
            title: "Deploy release 1.4 to staging",
            summary: "All tests green; ready to ship staging.",
            proposedActionJson: JSON.stringify({ env: "staging" }),
            risk: "high",
          })) as { readonly id: string };
          assert.isTrue(
            publishedMilestones.some(
              (event) =>
                event.type === "thread.needs_input" &&
                event.requestId === `bot-decision:${proposed.id}`,
            ),
          );
          assert.deepEqual(publishedAwarenessThreads, [mainThreadId]);

          const beforeResolveMessages = sentMessages.length;
          yield* server.decisionsResolve({
            decisionId: proposed.id as never,
            resolution: "tweak",
            note: "Deploy canary first and watch error rate for 10m.",
          });
          assert.strictEqual(sentMessages.length, beforeResolveMessages + 1);
          const wakeup = sentMessages.at(-1);
          assert.strictEqual(wakeup?.threadId, mainThreadId);
          assert.include(wakeup?.text ?? "", "[Decision resolved: Deploy release 1.4 to staging]");
          assert.include(wakeup?.text ?? "", "Resolution: tweak");
          assert.include(wakeup?.text ?? "", "Deploy canary first and watch error rate for 10m.");
          assert.isTrue(
            publishedMilestones.some(
              (event) =>
                event.type === "thread.input_resolved" &&
                event.requestId === `bot-decision:${proposed.id}` &&
                event.resolution === "resolved",
            ),
          );
          assert.deepEqual(publishedAwarenessThreads, [mainThreadId, mainThreadId]);

          // 6. Three consecutive preflight failures trip the loop circuit breaker, pause the
          // trigger, and notify the user on the bot's main thread.
          const failingTrigger = yield* loops.createTrigger({
            botId: bot.id,
            name: "broken-preflight",
            kind: "interval",
            prompt: "Check broken deployment.",
            preflightCommand: "kill -TERM $$",
            everyMinutes: 15,
          });
          yield* registry.setUnread({ botId: bot.id, unread: false });
          const beforeCircuitMessages = sentMessages.length;
          for (let failure = 1; failure <= 3; failure += 1) {
            const failedRun = yield* server.triggersRunNow({
              botId: bot.id,
              triggerId: failingTrigger.id,
            });
            assert.strictEqual(failedRun.run.status, "failed");
          }
          const pausedTrigger = (yield* server.triggersList({ botId: bot.id })).triggers.find(
            (trigger) => trigger.id === failingTrigger.id,
          );
          assert.strictEqual(pausedTrigger?.enabled, false);
          assert.strictEqual(pausedTrigger?.consecutiveFailures, 3);
          assert.isNull(pausedTrigger?.nextRunAt);
          assert.include(
            pausedTrigger?.pausedReason ?? "",
            "Auto-paused after 3 consecutive failures",
          );
          assert.strictEqual((yield* registry.getBot(bot.id)).unread, true);
          assert.strictEqual(sentMessages.length, beforeCircuitMessages + 1);
          const circuitNotice = sentMessages.at(-1);
          assert.strictEqual(circuitNotice?.threadId, mainThreadId);
          assert.include(circuitNotice?.text ?? "", "[Loop circuit breaker: broken-preflight]");
          assert.include(circuitNotice?.text ?? "", "re-enable the trigger in Bot Inspector");

          const reenabledTrigger = yield* server.triggersUpdate({
            triggerId: failingTrigger.id,
            enabled: true,
          });
          assert.strictEqual(reenabledTrigger.trigger.enabled, true);
          assert.strictEqual(reenabledTrigger.trigger.consecutiveFailures, 0);
          assert.isNull(reenabledTrigger.trigger.pausedReason);
          assert.strictEqual(hookTrigger.kind, "webhook");
        }).pipe(Effect.provide(fullLayer));
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "supports Playbooks RPC CRUD, bot_playbook MCP round-trip, and playbooksChanged push",
    () =>
      withServerServices(
        Effect.gen(function* () {
          const server = yield* BotPlatformServer;
          const connections = yield* BotMcpConnectionsService.BotMcpConnectionsService;
          const bot = (yield* server.botsCreate({ name: "Playbook Bot" })).bot;

          assert.strictEqual(
            CLIENT_GUARDED_RPC_SCOPES[BOT_PLATFORM_WS_METHODS.playbooksList],
            AuthOrchestrationReadScope,
          );
          assert.strictEqual(
            CLIENT_GUARDED_RPC_SCOPES[BOT_PLATFORM_WS_METHODS.playbooksRead],
            AuthOrchestrationReadScope,
          );
          assert.strictEqual(
            CLIENT_GUARDED_RPC_SCOPES[BOT_PLATFORM_WS_METHODS.playbooksSave],
            AuthOrchestrationOperateScope,
          );
          assert.strictEqual(
            CLIENT_GUARDED_RPC_SCOPES[BOT_PLATFORM_WS_METHODS.playbooksDelete],
            AuthOrchestrationOperateScope,
          );
          assert.strictEqual(
            requiredScopeForRpcMethod(BOT_PLATFORM_WS_METHODS.playbooksSave),
            AuthOrchestrationOperateScope,
          );

          const initial = yield* server.playbooksList({ botId: bot.id });
          assert.deepStrictEqual(initial.playbooks, []);

          // Subscribe to push events before mutating via RPC and MCP.
          const eventsFiber = yield* server.subscribe.pipe(
            Stream.filter((event) => event.type === "playbooksChanged"),
            Stream.take(3),
            Stream.runCollect,
            Effect.forkChild,
          );
          yield* Effect.yieldNow;

          // 1. Save, list, and read via WS RPC.
          const savedRpc = yield* server.playbooksSave({
            botId: bot.id,
            slug: "incident-response",
            content: "# Incident Response\n\nPage the on-call engineer and open a status update.",
          });
          assert.strictEqual(savedRpc.playbook.slug, "incident-response");
          assert.strictEqual(savedRpc.playbook.title, "Incident Response");

          const listedAfterRpc = yield* server.playbooksList({ botId: bot.id });
          assert.deepStrictEqual(
            listedAfterRpc.playbooks.map((item) => item.slug),
            ["incident-response"],
          );

          const readRpc = yield* server.playbooksRead({
            botId: bot.id,
            slug: "incident-response",
          });
          assert.strictEqual(readRpc.playbook.content, savedRpc.playbook.content);

          // 2. Round-trip via /bot/mcp bot_playbook tool.
          const masterSecret = "p".repeat(64);
          const token = mintBotMcpToken(masterSecret, bot.id);
          const callMcp = (id: number, args: Record<string, unknown>) =>
            handleBotMcpRequest({
              masterSecret,
              authorization: `Bearer ${token}`,
              knownBotIds: [bot.id],
              body: {
                jsonrpc: "2.0",
                id,
                method: "tools/call",
                params: { name: "bot_playbook", arguments: args },
              },
              runtime: server.botMcpRuntime,
              connections,
            });

          const mcpSave = yield* callMcp(1, {
            action: "save",
            slug: "weekly-brief",
            content: "# Weekly Brief\n\nSummarize metrics every Monday morning.",
          });
          assert.strictEqual(mcpSave.status, 200);
          assert.isFalse("error" in (mcpSave.body as Record<string, unknown>));

          const mcpList = yield* callMcp(2, { action: "list" });
          const listedPayload = (
            mcpList.body as {
              result: { structuredContent: { result: { playbooks: Array<{ slug: string }> } } };
            }
          ).result.structuredContent.result;
          assert.deepStrictEqual(
            listedPayload.playbooks.map((item) => item.slug),
            ["incident-response", "weekly-brief"],
          );

          const mcpRead = yield* callMcp(3, { action: "read", slug: "weekly-brief" });
          const readPayload = (
            mcpRead.body as {
              result: {
                structuredContent: { result: { playbook: { title: string; content: string } } };
              };
            }
          ).result.structuredContent.result;
          assert.strictEqual(readPayload.playbook.title, "Weekly Brief");
          assert.include(readPayload.playbook.content, "Monday morning");

          // 3. Delete via WS RPC and verify both playbooksChanged events arrived (save RPC + save MCP + delete RPC).
          const deleted = yield* server.playbooksDelete({
            botId: bot.id,
            slug: "incident-response",
          });
          assert.deepStrictEqual(deleted, { deleted: true, slug: "incident-response" });

          const collected = yield* Fiber.join(eventsFiber);
          assert.strictEqual(collected.length, 3);

          const remaining = yield* server.playbooksList({ botId: bot.id });
          assert.deepStrictEqual(
            remaining.playbooks.map((item) => item.slug),
            ["weekly-brief"],
          );
        }),
      ),
  );

  it.effect(
    "syncs the composer model back onto the bot, guards the echo loop, and ignores side sessions",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const rootDir = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "t3-bot-model-sync-test-",
        });
        const dispatched: Array<{ readonly type: string; readonly threadId?: ThreadId }> = [];
        const liveShells = new Map<
          ThreadId,
          {
            readonly id: ThreadId;
            readonly projectId: ProjectId;
            readonly deletedAt: null;
            readonly archivedAt: string | null;
            readonly activeRunId: null;
            readonly providerInstanceId: ProviderInstanceId;
            modelSelection: { instanceId: ProviderInstanceId; model: string };
          }
        >();
        const orchestrationMocks = Layer.mergeAll(
          Layer.succeed(ProjectService.ProjectService, {
            bootstrap: (input: { readonly projectId: ProjectId }) =>
              Effect.succeed({ project: { id: input.projectId } }),
          } as unknown as ProjectService.ProjectService["Service"]),
          Layer.succeed(ThreadLaunchService.ThreadLaunchService, {
            launch: () =>
              Effect.sync(() => ({ threadId: ThreadId.make("thread:launched-model-sync") })),
          } as unknown as ThreadLaunchService.ThreadLaunchService["Service"]),
          Layer.succeed(ThreadManagementService.ThreadManagementService, {
            sendToThread: () => Effect.succeed({}),
            dispatch: (command: { readonly type: string; readonly threadId?: ThreadId }) =>
              Effect.sync(() => {
                dispatched.push(command);
                return { sequence: 1 };
              }),
          } as unknown as ThreadManagementService.ThreadManagementService["Service"]),
          Layer.succeed(ProjectionStore.ProjectionStoreV2, {
            getThreadShell: (threadId: ThreadId) =>
              Effect.succeed(liveShells.get(threadId) ?? null),
            getShellSnapshot: () => Effect.succeed({ threads: [] }),
            getThreadRecords: () => Effect.succeed({ messages: [], runtimeRequests: [] }),
          } as unknown as ProjectionStore.ProjectionStoreV2["Service"]),
        );
        const fullLayer = serverServicesLayer(rootDir).pipe(Layer.provideMerge(orchestrationMocks));

        yield* Effect.gen(function* () {
          const server = yield* BotPlatformServer;
          const hooks = yield* BotPlatformHooks;
          const registry = yield* BotRegistryService.BotRegistryService;
          const sessions = yield* BotSessionService.BotSessionService;

          const initialModel = {
            instanceId: ProviderInstanceId.make("pi"),
            model: "hpc/qwen4-35b-a3b",
          };
          const bot = (yield* registry.createBot({
            name: "Model Sync",
            modelSelection: initialModel,
          })).bot;

          const mainThreadId = ThreadId.make("thread:main-model-sync");
          liveShells.set(mainThreadId, {
            id: mainThreadId,
            projectId: ProjectId.make(`project:bot:${bot.id}`),
            deletedAt: null,
            archivedAt: null,
            activeRunId: null,
            providerInstanceId: ProviderInstanceId.make("pi"),
            modelSelection: initialModel,
          });
          yield* sessions.startNewSession({ botId: bot.id, threadId: mainThreadId, title: "Main" });

          // 1. A composer switch on Main reaches `bot.modelSelection`.
          const switched = {
            instanceId: ProviderInstanceId.make("claudeAgent"),
            model: "claude-opus-5-5",
            options: [{ id: "thinking", value: "high" }],
          };
          yield* hooks.syncModelFromThread({ threadId: mainThreadId, modelSelection: switched });
          const afterSwitch = yield* registry.getBot(bot.id);
          assert.strictEqual(afterSwitch.modelSelection?.instanceId, "claudeAgent");
          assert.strictEqual(afterSwitch.modelSelection?.model, "claude-opus-5-5");
          assert.deepStrictEqual(afterSwitch.modelSelection?.options, [
            { id: "thinking", value: "high" },
          ]);

          // 2. Repeating the same switch is a no-op (no echo loop, no extra write).
          yield* hooks.syncModelFromThread({ threadId: mainThreadId, modelSelection: switched });
          const afterRepeat = yield* registry.getBot(bot.id);
          assert.strictEqual(afterRepeat.updatedAt, afterSwitch.updatedAt);

          // 3. Bot -> Main dispatch is skipped when the shell already shows that model.
          liveShells.set(mainThreadId, {
            ...liveShells.get(mainThreadId)!,
            modelSelection: switched,
          });
          yield* server.botsUpdate({ botId: bot.id, modelSelection: switched });
          assert.deepStrictEqual(dispatched, []);

          // 4. A different model does dispatch to the Main thread.
          const nextModel = {
            instanceId: ProviderInstanceId.make("pi"),
            model: "hpc-deepseek/deepseek-v4.1-flash",
          };
          yield* server.botsUpdate({ botId: bot.id, modelSelection: nextModel });
          assert.strictEqual(dispatched.length, 1);
          assert.strictEqual(dispatched[0]?.type, "thread.model-selection.set");
          assert.strictEqual(dispatched[0]?.threadId, mainThreadId);

          // 5. A model switch inside a Ticket side session never rewrites the bot profile.
          const ticketThreadId = ThreadId.make("thread:ticket-model-sync");
          yield* sessions.attachSideSession({
            botId: bot.id,
            threadId: ticketThreadId,
            title: "Ticket work",
          });
          const beforeSideSwitch = yield* registry.getBot(bot.id);
          yield* hooks.syncModelFromThread({
            threadId: ticketThreadId,
            modelSelection: {
              instanceId: ProviderInstanceId.make("antigravity"),
              model: "neon-pro",
            },
          });
          const afterSideSwitch = yield* registry.getBot(bot.id);
          assert.strictEqual(afterSideSwitch.modelSelection?.instanceId, "pi");
          assert.strictEqual(afterSideSwitch.updatedAt, beforeSideSwitch.updatedAt);
        }).pipe(Effect.provide(fullLayer));
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "creates, lists, reads, steers, and closes internal tickets with thread-scoped wakeups",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const rootDir = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "t3-bot-ticket-test-",
        });
        const sentMessages: Array<{ readonly threadId: ThreadId; readonly text: string }> = [];
        const publishedMilestones: Array<MilestoneEvent> = [];
        const liveShells = new Map<
          ThreadId,
          {
            readonly id: ThreadId;
            readonly projectId: ProjectId;
            readonly deletedAt: null;
            readonly archivedAt: string | null;
            readonly activeRunId: null;
            readonly providerInstanceId: ProviderInstanceId;
          }
        >();
        let launchedCounter = 0;
        const orchestrationMocks = Layer.mergeAll(
          Layer.succeed(ProjectService.ProjectService, {
            bootstrap: (input: { readonly projectId: ProjectId }) =>
              Effect.succeed({ project: { id: input.projectId } }),
          } as unknown as ProjectService.ProjectService["Service"]),
          Layer.succeed(ThreadLaunchService.ThreadLaunchService, {
            launch: (input: { readonly projectId: ProjectId }) =>
              Effect.sync(() => {
                launchedCounter += 1;
                const threadId = ThreadId.make(`thread:ticket-launched-${launchedCounter}`);
                liveShells.set(threadId, {
                  id: threadId,
                  projectId: input.projectId,
                  deletedAt: null,
                  archivedAt: null,
                  activeRunId: null,
                  providerInstanceId: ProviderInstanceId.make("pi"),
                });
                return { threadId };
              }),
          } as unknown as ThreadLaunchService.ThreadLaunchService["Service"]),
          Layer.succeed(ThreadManagementService.ThreadManagementService, {
            sendToThread: (input: { readonly threadId: ThreadId; readonly text: string }) =>
              Effect.sync(() => {
                sentMessages.push({ threadId: input.threadId, text: input.text });
                return {};
              }),
            dispatch: () => Effect.succeed({ sequence: 1 }),
          } as unknown as ThreadManagementService.ThreadManagementService["Service"]),
          Layer.succeed(ProjectionStore.ProjectionStoreV2, {
            getThreadShell: (threadId: ThreadId) =>
              Effect.succeed(liveShells.get(threadId) ?? null),
            getShellSnapshot: () => Effect.succeed({ threads: [] }),
            getThreadRecords: () =>
              Effect.succeed({
                messages: [
                  { role: "user", text: "start" },
                  { role: "assistant", text: "working on it" },
                ],
                runtimeRequests: [],
              }),
          } as unknown as ProjectionStore.ProjectionStoreV2["Service"]),
          Layer.succeed(MilestoneHub.MilestoneHub, {
            publish: (event: MilestoneEvent) =>
              Effect.sync(() => {
                publishedMilestones.push(event);
              }),
          } as unknown as MilestoneHub.MilestoneHub["Service"]),
        );
        const fullLayer = serverServicesLayer(rootDir).pipe(Layer.provideMerge(orchestrationMocks));

        yield* Effect.gen(function* () {
          const server = yield* BotPlatformServer;
          const hooks = yield* BotPlatformHooks;
          const registry = yield* BotRegistryService.BotRegistryService;
          const sessions = yield* BotSessionService.BotSessionService;
          const loops = yield* BotLoopService.BotLoopService;

          const bot = (yield* registry.createBot({
            name: "Ticket Runner",
            modelSelection: {
              instanceId: ProviderInstanceId.make("pi"),
              model: "hpc-deepseek/deepseek-v4.1-flash",
            },
          })).bot;

          const mainThreadId = ThreadId.make("thread:main-ticket-1");
          liveShells.set(mainThreadId, {
            id: mainThreadId,
            projectId: ProjectId.make(`project:bot:${bot.id}`),
            deletedAt: null,
            archivedAt: null,
            activeRunId: null,
            providerInstanceId: ProviderInstanceId.make("pi"),
          });
          yield* sessions.startNewSession({ botId: bot.id, threadId: mainThreadId, title: "Main" });

          // 1. Create: a dedicated thread, side session, running ticket, and an execution prompt.
          const created = yield* server.ticketsCreate({
            botId: bot.id,
            title: "Parallel migration",
            brief: "Move the schema in one pass.",
          });
          assert.strictEqual(created.ticket.number, 1);
          assert.strictEqual(created.ticket.status, "running");
          assert.strictEqual(created.ticket.threadId, ThreadId.make("thread:ticket-launched-1"));
          assert.strictEqual(created.ticket.parentThreadId, null);
          assert.isNull(created.ticket.closedAt);
          const ticketSession = yield* sessions.getSessionByThreadId(created.ticket.threadId);
          assert.isTrue(Option.isSome(ticketSession));
          if (Option.isSome(ticketSession)) {
            assert.strictEqual(ticketSession.value.kind, "side");
            assert.strictEqual(ticketSession.value.id, created.ticket.sessionId);
          }
          assert.strictEqual(sentMessages.length, 1);
          assert.strictEqual(sentMessages[0]?.threadId, created.ticket.threadId);
          assert.include(sentMessages[0]?.text ?? "", "[Internal Ticket #1: Parallel migration]");
          assert.include(sentMessages[0]?.text ?? "", "Move the schema in one pass.");
          assert.include(sentMessages[0]?.text ?? "", "bot_ticket_update");

          // 2. List + read through the MCP runtime, defaulting to the calling thread's ticket.
          const listed = yield* server.ticketsList({ botId: bot.id });
          assert.deepStrictEqual(
            listed.tickets.map((ticket) => ticket.number),
            [1],
          );
          const read = (yield* server.botMcpRuntime
            .tickets!.read({
              botId: bot.id,
              callerThreadId: created.ticket.threadId,
            })
            .pipe(Effect.orDie)) as {
            readonly ticket: { readonly number: number };
            readonly recentMessages: ReadonlyArray<{ readonly role: string }>;
          };
          assert.strictEqual(read.ticket.number, 1);
          assert.strictEqual(read.recentMessages.length, 2);

          // 3. Send: queues a follow-up into the ticket thread and keeps it running.
          const sent = (yield* server.botMcpRuntime
            .tickets!.send({
              botId: bot.id,
              callerThreadId: created.ticket.threadId,
              message: "Also update the fixtures.",
            })
            .pipe(Effect.orDie)) as {
            readonly queued: boolean;
            readonly ticket: { readonly status: string };
          };
          assert.isTrue(sent.queued);
          assert.strictEqual(sent.ticket.status, "running");
          assert.strictEqual(sentMessages.at(-1)?.threadId, created.ticket.threadId);
          assert.include(sentMessages.at(-1)?.text ?? "", "Also update the fixtures.");

          // 4. A worker dispatched from the ticket wakes the ticket thread, never Main.
          const workerThreadId = ThreadId.make("thread:ticket-worker-1");
          yield* loops.trackWorkerThread({
            botId: bot.id,
            workerThreadId,
            purpose: "edit the migration files",
            callerThreadId: created.ticket.threadId,
          });
          const trackedWorker = (yield* loops.listTrackedWorkers({ botId: bot.id })).find(
            (worker) => worker.workerThreadId === workerThreadId,
          );
          assert.strictEqual(trackedWorker?.ownerThreadId, created.ticket.threadId);

          const beforeWakeup = sentMessages.length;
          yield* hooks.recordWorkerThreadMilestone({
            threadId: workerThreadId,
            state: "completed",
            summary: "migration applied",
          });
          // Wakeups are batched behind a short delay before flushing to the owning thread.
          yield* TestClock.adjust("2 seconds");
          assert.strictEqual(sentMessages.length, beforeWakeup + 1);
          const wakeup = sentMessages.at(-1);
          assert.strictEqual(wakeup?.threadId, created.ticket.threadId);
          assert.include(wakeup?.text ?? "", "[Worker update]");
          assert.include(wakeup?.text ?? "", "migration applied");
          assert.isFalse(
            sentMessages.some(
              (message) =>
                message.threadId === mainThreadId && message.text.includes("[Worker update]"),
            ),
          );

          // 5. `done` stays quiet in Main; the ticket just turns unread.
          const doneTicket = (yield* server.botMcpRuntime
            .tickets!.update({
              botId: bot.id,
              callerThreadId: created.ticket.threadId,
              status: "done",
              summary: "Migration shipped.",
            })
            .pipe(Effect.orDie)) as {
            readonly ticket: { readonly status: string; readonly unread: boolean };
          };
          assert.strictEqual(doneTicket.ticket.status, "done");
          assert.isTrue(doneTicket.ticket.unread);
          assert.isFalse(sentMessages.some((message) => message.threadId === mainThreadId));

          // 6. `needs_input` notifies Main and fires the mobile push milestone.
          const second = yield* server.ticketsCreate({
            botId: bot.id,
            title: "Needs a decision",
            autoStart: false,
          });
          assert.strictEqual(second.ticket.status, "open");
          const needsInput = (yield* server.botMcpRuntime
            .tickets!.update({
              botId: bot.id,
              callerThreadId: second.ticket.threadId,
              status: "needs_input",
              summary: "Pick a rollout window.",
            })
            .pipe(Effect.orDie)) as { readonly ticket: { readonly unread: boolean } };
          assert.isTrue(needsInput.ticket.unread);
          const mainNotice = sentMessages.find(
            (message) => message.threadId === mainThreadId && message.text.includes("[Ticket #2"),
          );
          assert.isDefined(mainNotice);
          assert.include(mainNotice?.text ?? "", "needs input");
          assert.include(mainNotice?.text ?? "", "Pick a rollout window.");
          assert.isTrue(
            publishedMilestones.some(
              (event) =>
                event.type === "thread.needs_input" &&
                event.threadId === second.ticket.threadId &&
                event.kind === "user_input",
            ),
          );
          assert.strictEqual((yield* registry.getBot(bot.id)).unread, true);

          // 7. Mark read + close via the WS RPC surface.
          const markedRead = yield* server.ticketsMarkRead({ ticketId: second.ticket.id });
          assert.isFalse(markedRead.ticket.unread);
          const closed = yield* server.ticketsUpdate({
            ticketId: second.ticket.id,
            status: "cancelled",
          });
          assert.strictEqual(closed.ticket.status, "cancelled");
          assert.isNotNull(closed.ticket.closedAt);
          const activeOnly = yield* server.ticketsList({ botId: bot.id, includeClosed: false });
          assert.deepStrictEqual(activeOnly.tickets, []);
        }).pipe(Effect.provide(fullLayer));
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});
