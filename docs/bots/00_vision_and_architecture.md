# Vision and architecture

**LilBot** (`t3bots`) is LieuGroup's personal superapp layer on top of T3 Code: a local-first
operating system for working with AI agents across both engineering and non-engineering work.

Cloud-VM bot products (such as Grok Bot) own sandboxed, always-on SaaS automation, but they lock
work into one vendor's model pool and stay blind to local hardware, desktop apps, and private data.
LilBot runs in parallel with them rather than duplicating or replacing that lane. Its advantage is
sitting directly on the user's execution plane—local machines, linked SSH/Tailscale peers, Git
worktrees, real browsers (via T3 Code's built-in desktop Browser Panel + BrowserImport, not a
separate Xfce/VNC daemon), iOS/Android devices, desktop MCP servers, and bring-your-own
subscriptions across multiple ACP engines—while owning the Web, Desktop, and Mobile UI.

### Product shape (non-negotiable simplicity rules)

- **1 Bot = 1 Mission + anonymous Staff.** Keep bots flat and focused; do not add a Chief of Staff
  orchestration tier or a global "Needs You" inbox.
- **Single `New session` control.** Do not add a separate "Handoff" header button—upstream already
  uses "handoff" (`threadHandoff`) to mean _Continue on another machine_.
- **T3 App Push only.** Away-from-desk notifications go through T3 App Push; do not build Telegram
  or Slack bridges.

## Three-layer ownership

Keep these boundaries strict so upstream T3 Code stays easy to merge:

1. **Upstream T3 Code (`apps/*`, `packages/provider-*`, `packages/client-runtime`).** Owns the
   multi-surface app shell, `OrchestrationV2`, worktrees, preview browser, device control,
   scheduled tasks/webhooks, peer links, and upstream provider/ACP adapters.
2. **Fork Bot Platform (`packages/bot-*`, `apps/server/src/botPlatform`, `botPlatform` contracts).**
   Owns bot identity, continuous sessions, platform memory and playbooks, the lazy `/bot/mcp`
   gateway, OAuth/static credentials, ambient workspace awareness, and the superapp UX (Living
   Cockpits, Decision Cards, closed-loop triggers). Touches upstream only at thin, marked
   `LILBOT-HOOK` call sites; see [BOT_FORK_GUIDE.md](../BOT_FORK_GUIDE.md).
3. **Standalone custom harness (separate repo, optional).** Any custom operator runtime lives
   outside this repository as a standard local ACP agent rather than a fork-maintained provider
   driver. See [01 · Custom ACP harness](./01_custom_harness.md).

## Shipped foundation

The platform already establishes the core invariants that later superapp layers build on:

- **Engines are execution only.** Isolation, prompt assembly, and MCP scoping live in
  [BotPlatformShared.ts](../../packages/bot-core/src/server/BotPlatformShared.ts) and
  [ProviderSessionManager.ts](../../apps/server/src/orchestration-v2/ProviderSessionManager.ts).
  Active engines are Claude Code, Antigravity (ACP), and Pi; switching engines preserves bot
  identity, memory, and service access.
- **Three-layer session model.** A durable bot owns one continuous main conversation (rotated
  in-place with fresh-context dividers in
  [BotPlatformServer.ts](../../apps/server/src/botPlatform/BotPlatformServer.ts)), optional `side`
  sessions for isolated assignments, and hidden `review` sessions.
- **Platform-owned, autonomous, cache-safe memory.** Curated facts live in SQLite + FTS5
  ([BotMemoryService.ts](../../packages/bot-core/src/memory/BotMemoryService.ts)) with a read-only
  `<workspace>/MEMORY.md` mirror. Bots autonomously curate unlocked facts (`bot_memory_save`,
  `bot_memory_patch`, `bot_memory_forget`; only `userLocked` and `foreign-bot-private` remain
  protected). Prompt injection uses a **Frozen Snapshot** (`<bot_memory>` with live 8 KB byte
  budget sent once per session, zero mid-session prefix mutation, refreshed on `New session` or
  `/compact`). Cross-session history recall uses 2-stage `bot_history_search` (`discover` +
  `scroll`/`read`, demoting `routine` below `interactive`/`worker`), and post-turn / session-end
  consolidation runs asynchronously via **Pi local first** (falling back to Claude Code /
  Antigravity) with persisted status in `bot_memory_review_status`.
- **Lazy `/bot/mcp` gateway and in-chat auth.** Connected external services are discovered and
  called on demand ([BotSystemMcp.ts](../../packages/bot-core/src/mcp/BotSystemMcp.ts)) without
  busting prompt caches or leaking secrets into contracts, prompts, or client payloads. OAuth flows
  surface as stateful in-chat cards ([BotSignInCard.tsx](../../apps/web/src/components/bots/BotSignInCard.tsx)).
- **Ambient workspace awareness, native T3 Code dispatch, and worker wakeup.** Bots with app access
  receive compact `<t3_workspace>` delta snapshots and call scoped T3 Code tools via
  [BotT3AppBridge.ts](../../apps/server/src/botPlatform/BotT3AppBridge.ts) (`off` | `read` |
  `work`, plus opt-in browser and device toggles). Ephemeral `/mcp` tokens bind to the bot's live
  active thread and `providerInstanceId` while a run is in flight (passing upstream `McpToolAccess`
  `loadCaller` / `assertLiveCaller` checks for native tools such as `t3_thread_launch`,
  `t3_thread_send`, and `delegate_task`), fall back to synthetic `thread:bot-bridge:${botId}` for
  out-of-turn reads, and preserve the Streamable HTTP `mcp-session-id` across `initialize` →
  `tools/list` → `tools/call`. `t3_thread_launch` auto-defaults `projectId` (sole bound code
  project) and `modelSelection` (`coderModelSelection`), then auto-registers the worker in
  `bot_tracked_workers`. When a tracked worker completes, fails, or pauses for approval,
  `BotWorkerLifecycleRegistry` reads its summary from `ProjectionStoreV2`, indexes `source: "worker"`
  history, and wakes the owning bot's active thread via `ThreadManagementService.sendToThread`
  (`mode: "queue"`, 1.5 s per-bot batching) while surfacing clickable worker links in the Bot
  Inspector.
- **Closed-loop routines, 0-token preflight, decision wakeups, and MilestoneHub push.**
  Recurring triggers (`interval`, `fixed_time`) and webhook triggers (`POST /bot/hooks/:webhookKey`
  in [BotMcpRoute.ts](../../apps/server/src/botPlatform/BotMcpRoute.ts)) run an optional bounded
  shell `preflightCommand` ([BotLoopPreflight.ts](../../apps/server/src/botPlatform/BotLoopPreflight.ts))
  inside the bot workspace first: non-zero exits settle immediately as `skipped_noop` (0 LLM tokens,
  excluded from daily `maxRunsPerDay` caps), while exit 0 passes stdout into a dedicated reusable
  routine `side` session (`kind: "side"`, `title: "Routine"`, preferring `loopModelSelection`) that
  keeps main chat clean, indexes history under `source: "routine"`, and auto-archives/rotates after
  3 days. Quiet `NO_ACTION:` replies stay silent; `NOTIFY:` replies, failures, or opened Decision
  Cards mark the bot unread, publish to upstream
  [MilestoneHub.ts](../../apps/server/src/milestones/MilestoneHub.ts), and escalate concisely to
  the main conversation. Resolving a Decision Card (`decisionsResolve`) wakes the owning bot thread
  with the resolution, user note, and any platform-executed MCP tool outcome, while publishing
  `thread.input_resolved` to `MilestoneHub`.
- **Self-analytics usage log.** Bot lifecycle, cockpit, decision, loop, and MCP tool events land in
  the `bot_usage_events` SQLite table plus a `<stateDir>/bot-usage-events.jsonl` NDJSON mirror
  (`0600`, scrubbed metadata only — no prompts, secrets, or raw tool arguments) via
  [BotUsageLogService.ts](../../packages/bot-core/src/telemetry/BotUsageLogService.ts). Query with
  `botPlatform.usage.list` / `botPlatform.usage.summary`, or analyze the JSONL directly with
  Python/DuckDB.
- **Living Cockpit (front of glass).** Each bot owns a live interactive view backed by a
  platform-managed `bot_state` KV table and bot-authored files under `<workspace>/app/index.html`.
  It renders inside a sandboxed iframe on Web and an air-gapped WebView on Mobile
  ([BotCockpitPane.tsx](../../apps/mobile/src/features/bots/BotCockpitPane.tsx)) with a narrow,
  user-activated host bridge (`readState`, `sendPrompt`, `triggerRun`). Decision Cards and policy
  mutations stay in trusted host chrome and are never exposed over `postMessage`.
- **Decision & Approval Cards + Autonomy Guardrails.** Structured `bot_decisions` cards carry
  evidence, proposed action, risk, and one-tap responses. Slice 4 hardening re-derives the canonical
  MCP `actionClass`/risk server-side on `decisionsResolve`
  ([BotDecisionService.ts](../../packages/bot-core/src/decisions/BotDecisionService.ts)), shares one
  protected-domain predicate in `@t3tools/contracts`
  ([botPlatform.ts](../../packages/contracts/src/botPlatform.ts)), bounds auto-allow grants to 7
  days, scrubs the preflight env, and supports webhook key reveal/rotate. Bots default to an
  Autonomous (`autopilot`) spend-only posture with a `billing` / `payment` / `spend`
  protected-domain floor. On Mobile a compact 1-line approval pill opens a Sheet so decisions never
  hijack the chat viewport
  ([BotSessionBanner.tsx](../../apps/mobile/src/features/bots/BotSessionBanner.tsx)).
- **Slice 5A & 5B: resilient loops and Playbooks.** Per-tool `BotT3AppBridge` timeouts, Mobile Push
  for pending Decision Cards via `AgentAwarenessRelay`
  ([BotDecisionAwareness.ts](../../apps/server/src/botPlatform/BotDecisionAwareness.ts)), and a
  3-failure loop circuit breaker that auto-pauses the trigger with UI badges
  ([BotLoopService.ts](../../packages/bot-core/src/loops/BotLoopService.ts)). Playbooks/SOPs live in
  `<workspace>/playbooks/<slug>.md` with a 64 KB / 100-file cap and symlink-safe atomic writes
  ([BotPlaybookService.ts](../../packages/bot-core/src/playbooks/BotPlaybookService.ts)), exposed
  through the `bot_playbook` MCP tool, `botPlatform.playbooks.*` WS RPC, and Web/Mobile Inspector
  panels.
- **Web & Mobile UI parity and standalone iOS release prep.** Compact collapsible Web Inspector
  ([BotInspectorSection.tsx](../../apps/web/src/components/bots/BotInspectorSection.tsx)), a unified
  Mobile Chats list ([BotsListSection.tsx](../../apps/mobile/src/features/bots/BotsListSection.tsx)),
  3D Frenchie avatars ([BotAvatar.tsx](../../apps/web/src/components/bots/BotAvatar.tsx)), and a
  standalone LilBot TestFlight iOS config gated by `LILBOT_IOS_RELEASE=1`
  ([app.config.ts](../../apps/mobile/app.config.ts)).
- **Local custom ACP harness hook.** `acpRegistry` is enabled in
  [BotPlatformServer.ts](../../apps/server/src/botPlatform/BotPlatformServer.ts) and
  [ProviderSessionManager.ts](../../apps/server/src/orchestration-v2/ProviderSessionManager.ts) so a
  local custom ACP agent can be plugged in without a fork-maintained provider driver.

## Remaining evolution

Living Cockpit and the Closed-Loop Conductor core (triggers, worker callbacks, Decision Cards, the
Autonomy Ladder, and Playbooks) are now shipped; see "Shipped foundation" above. The remaining open
evolution items are deliberately narrow:

- **`worker_milestone` trigger execution.** Let a trigger fire on a worker-thread milestone
  (completion, failure, approval pause) rather than only `interval` / `fixed_time` / webhook, so
  loops can react to delegated work without polling.
- **Multi-asset Cockpit RPC.** Extend the Cockpit bridge beyond `readState` / `sendPrompt` /
  `triggerRun` to stream multiple named assets (charts, tables, files) with typed payloads.
- **Mobile trigger create/delete parity.** Bring Mobile up to Web for authoring and removing
  triggers, not just inspecting and running them.
- **Optional standalone custom ACP Operator Harness.** Only if dogfooding hits a ceiling the in-repo
  `acpRegistry` hook cannot clear; keep it a separate local ACP agent rather than a fork-maintained
  provider driver (see [01 · Custom ACP harness](./01_custom_harness.md)).
