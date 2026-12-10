# Agent Maintenance & CI Guide for `LieuGroup/t3code`

This guide defines the engineering rules every coding agent (SWE 2.1 / Devin, Pi, Antigravity, Claude Code, or advisor models) must follow when building the Bot Platform on `LieuGroup/t3code` so we never break upstream T3 Code or block upstream merges.

See [docs/bots/README.md](./bots/README.md) for the platform's vision, custom ACP harness boundary, and model/reasoning allocation rules ([02_working_rules_and_models.md](./bots/02_working_rules_and_models.md)).

---

## 1. Engine Scope (Current Focus)

- **Active bot engines:** Claude Code, Antigravity (ACP), and Pi (including localhost models).
- **Future bot engine:** Standalone local custom ACP harnesses plugged in via upstream `acpRegistry` (`source: "local"`). The `acpRegistry` hook is already enabled in `BotPlatformServer.ts` and `ProviderSessionManager.ts`, so a local custom ACP agent can be attached today; the standalone harness repo itself remains optional. See [docs/bots/01_custom_harness.md](./bots/01_custom_harness.md).
- **Repo agent routing:** Default to **Pi · DeepSeek (`hpc-deepseek/deepseek-v4.1-flash`)** for all local work (bots, workers, routines, coding), reserve **SWE 2.1** for **Devin cloud** sessions (max 4 concurrent cloud sessions), use Neon/Antigravity selectively for UI/UX design or deep review passes, and escalate hard problems to advisor models (such as Carbon), scaling reasoning effort to each task. See [docs/bots/02_working_rules_and_models.md](./bots/02_working_rules_and_models.md).
- **Out of scope for now:** Codex (do not add Codex-specific bot work, memory hacks, or tests unless explicitly requested).

---

## 2. Bot Platform Architecture and Upstream-Safety Rules

Upstream `pingdotgg/t3code` moves fast. Every agent working in `LieuGroup/t3code` must follow these non-negotiable rules.

### Rule 1: Build an Independent Fork Platform in `packages/bot-*`

- Put bot platform logic in new workspace packages:
  - `packages/bot-core` (domain logic, SQLite migrations, memory compiler and review worker, workspace management, MCP gateway, OAuth credential handling)
  - `packages/bot-ui` (optional shared React components for bot roster, memory, sessions, and sign-in UX)
- Never scatter bot helpers across `apps/server/src/orchestration-v2/` or `apps/web/src/`.
- Keep the platform independent and capable of coexisting with upstream T3 Code, including any future upstream `bots` feature. In `packages/contracts`, use `botPlatform` naming (`botPlatform.ts`, `botPlatform.*` RPC methods) so our wire contracts never collide with a future upstream `bots.ts` or `bots.*` namespace.

### Rule 2: Engines Are Execution Only

The Bot Platform owns memory, service access, session policy, and workspace policy. Claude Code and Antigravity are execution engines, not memory or MCP control planes.

- Claude Code runs with engine-native memory disabled (`CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`) and an isolated `CLAUDE_CONFIG_DIR` owned by the platform.
- Antigravity runs with an isolated profile directory owned by the platform.
- Engine MCP configuration is strictly isolated and points only to the app's `/bot/mcp` gateway. Do not expose arbitrary user MCP configuration directly to an engine.
- Pass platform memory and tool restrictions through existing adapter prompt/config/env inputs (`antigravityAppendsSystemPrompt`, Claude CLI flags / isolated settings) rather than rewriting provider internals.
- Treat `ClaudeProvider.ts`, `AntigravityAdapterV2.ts`, `AntigravityProvider.ts`, and `packages/provider-acp` as upstream-owned unless a thin hook is strictly required.

### Rule 3: Preserve the 3-Layer Session Model

1. **Bot identity** — the durable Bot the user talks to.
2. **Bot conversation/session projection** — one continuous main conversation per Bot, with explicit "New session" reset dividers, plus optional side/project threads.
3. **Underlying execution threads** — T3 Code `OrchestrationV2` threads that execute turns for the projected bot sessions.

Do not leak execution-thread details into user-facing bot concepts except where the platform intentionally exposes history or debugging.

### Rule 4: Keep Workspaces Bot-Owned

- Each Bot gets a dedicated workspace at `<userdata>/bot-workspaces/<botId>` with mode `0700`.
- Bots may additionally bind to T3 Projects through `bot_project_bindings`.
- Never use the developer's live T3 user data as test data or mutation scratch space.

### Rule 5: Memory Is Platform-Owned, Autonomous, and Cache-Safe

- Memory lives in `bot_memory_facts` with FTS5 search, plus a best-effort read-only `<workspace>/MEMORY.md` mirror synced on mutations and consolidation runs.
- Fact dimensions: `profile` | `journal`; `shared` | `bot` | `project` scope; `essential` | `searchable` prompt tier; `active` | `paused` | `forgotten` soft-delete state; `user_locked` protection.
- Bots autonomously curate unlocked facts (`bot_memory_save`, `bot_memory_patch`, `bot_memory_forget`) without approval gates; only `user_locked` and `foreign-bot-private` remain protected.
- Memory injection must include a linear-time safety guard.
- Prompt injection uses a **Frozen Snapshot** pattern: inject `<bot_memory>` (with live 8 KB byte-budget reporting) once at session start, return `null` on subsequent turns in the same session so mid-session writes never bust the KV cache prefix, and only re-inject a fresh snapshot after session rotation (`New session`) or compaction (`/compact`).
- Cross-session history recall uses 2-stage `bot_history_search` (`discover` FTS5 search + `scroll`/`read` window around `aroundEntryId`), demoting `routine` entries below `interactive` and `worker` entries.
- Background consolidation (`BotMemoryReviewer`) is a durable post-turn / session-rotation worker that prefers **local Pi first**, then Claude Code, then Antigravity, persists run status in `bot_memory_review_status`, and wraps/unwraps the `TextGeneration` envelope without upstream hooks.

### Rule 6: MCP Access Goes Through the App-Owned Lazy Gateway

- The app owns a shared MCP service catalog, per-bot service switches, OAuth 2.1 PKCE flow state, and a credential store written with mode `0600`.
- OAuth sign-in appears to users as in-chat Sign-in Cards.
- Engines see only the lazy gateway at `/bot/mcp`, through `bot_service_search` and `bot_service_call`.
- The lazy gateway should cost roughly 100 tokens per turn and must not bust the prompt cache when service catalog entries or credentials change.
- Never put OAuth access tokens, refresh tokens, PKCE verifiers, or other secrets into wire contracts, logs, prompts, or client-visible connection/card payloads.

### Rule 7: Stay Inside Thin, Marked Upstream Hook Points

Agents may only touch upstream files at thin, explicit hook points that call into `packages/bot-core`:

1. `apps/server/src/orchestration-v2/ProviderTurnStartService.ts` — route bot threads through `startWithHandoffs` (`carriesPendingContext || isBotThread`) so the Frozen Snapshot memory hook always runs on Turn 1 and resets on compaction/rotation, even when no upstream context handoff is pending.
2. `apps/server/src/orchestration-v2/ProviderSessionManager.ts` — configure engine memory isolation, isolated profiles/config, and the `/bot/mcp` gateway for Claude Code and Antigravity.
3. `apps/server/src/orchestration-v2/Orchestrator.ts` — register `bot-core` event handlers and outbox effects.
4. `apps/server/src/mcp/McpHttpServer.ts` (or the upstream file that owns the MCP HTTP listener) — mount the app-owned `/bot/mcp` gateway without disturbing upstream MCP routes.
5. `apps/web` / `apps/mobile` — mount bot roster, memory, session, service, and Sign-in Card UI at narrow composition points.
6. `apps/server/src/relay/AgentAwarenessRelay.ts` — `LILBOT-HOOK: bot-decision-awareness` forwards pending Decision Cards to Mobile Push without changing upstream relay behavior.
7. `apps/mobile/app.config.ts` — `LILBOT-HOOK: lilbot-ios-release` toggles the standalone LilBot TestFlight iOS config behind `LILBOT_IOS_RELEASE=1`.
8. `packages/shared/src/cliRelease.ts` — `LILBOT-HOOK: fork-release-repository` points `CLI_RELEASE_REPOSITORY` at `LieuGroup/t3code`, so every native update check (server CLI, Mobile, Desktop feed) reads the fork's releases.
9. `apps/web/src/components/settings/ConnectionsSettings.tsx` — `LILBOT-HOOK: web-server-update-check` (import + `Version` row control) swaps the static version label for `WebServerUpdateCheckControl` when a browser talks to a server that can update itself. Web served by its own server never sees a client/server version mismatch, so this row is the only browser path into the native self-update flow. The component and its `findWebServerUpdate` helper live in fork-owned `apps/web/src/components/bots/`.

If a task appears to require editing more than 10 lines in an upstream file, extract the logic into `packages/bot-core` and leave a 1–3 line call site in the upstream file. Every upstream edit must be wrapped in clearly marked comments:

```ts
// BEGIN LILBOT-HOOK: bot-memory-injection
...
// END LILBOT-HOOK
```

This makes `git merge upstream/main` conflict resolution mechanical and fast.

### Rule 8: Keep Upstream Merges Small and Frequent

- Never rebase `main` onto upstream (it rewrites history for all agents). Always use a merge commit:
  ```bash
  git fetch upstream
  git checkout -b sync/upstream-YYYY-MM-DD
  git merge upstream/main
  ```
- Resolve conflicts strictly in favor of upstream outside `LILBOT-HOOK` blocks, `packages/bot-*`, and fork-owned CI/docs.
- Run lint, typecheck, and `packages/bot-core` + affected server tests before merging the sync PR.

### Rule 9: Required Verification Before Any Agent Opens a PR

Before opening a PR (or pushing to `main`), run `node scripts/verify-bot.ts` (or `./node_modules/.bin/vp run verify:bot [--format] [--all] [--build-server]`). It verifies strictly LilBot surfaces without triggering `knip`, full-app `effect-tsgo tsrs` hangs, or full `apps/web` production builds:

1. Format + type-aware lint & tsgo type-check (`vp lint --type-aware --type-check --threads=2`) on changed/LilBot files.
2. Package typecheck (`vp run typecheck`) on `packages/contracts` and `packages/bot-core` when touched.
3. Unit & integration tests for `packages/bot-core`, `apps/server/src/botPlatform`, and any touched `apps/server/src/orchestration-v2/*.ts` hook test counterpart.
4. Optional `--build-server` (`apps/server` `vp run build:bundle`, ~5s). Upstream-owned code (non-bot providers, source-control/issue-tracker adapters, Office/EPUB viewers, Shiki/TipTap/Speech web bundles) stays untouched on disk for clean upstream merges and is trusted from upstream rather than rebuilt/retested on every bot change.
5. Diff hygiene & docs sync: `git diff --stat` confirms edits stay within fork-owned paths and approved `LILBOT-HOOK` sites, and [docs/BOT_FORK_GUIDE.md](./BOT_FORK_GUIDE.md) / [docs/bots/](./bots/README.md) stay synced when durable boundaries change.

Never run a bare `vp lint` or `vp run lint`: a full-repo lint with JS plugins has hit 4.4 GB on the 16 GB leader.

### Rule 10: Put These Rules in `AGENTS.md` at Repo Root

- Keep a dedicated `## LieuGroup Fork Rules` section at the top of `AGENTS.md` in `LieuGroup/t3code` so Claude Code, Antigravity, and Devin automatically load these rules on every session start.

---

## 3. Fork CI Baseline (Post-PR #1)

PR #1 already removed the 28 upstream-only workflow files. `.github/workflows/` now intentionally contains only two fork-owned workflows — `ci.yml` and `lilbot-release.yml` — plus `README.md`; do not recreate the removed upstream release, mobile EAS, relay deploy, OSS governance, or niche telemetry workflows during ordinary feature work.

The remaining `ci.yml` is fork-owned, lean, and strictly LilBot-scoped (triggered on `pull_request` and `workflow_dispatch` — never burning minutes on routine `push: main` or doc-only changes):

- `workflow-guard` fails if any workflow other than `ci.yml` or `lilbot-release.yml` reappears.
- `changes` uses inline `git diff --name-only` path detection in the workflow itself (no `dorny/paths-filter`).
- `bot-core` lints, typechecks, and tests `packages/bot-*` and `packages/contracts/src/botPlatform.ts`.
- `server-bot-check` runs type-aware lint/type-check on `apps/server/src/botPlatform` + touched server files, runs `src/botPlatform` + **only** touched `orchestration-v2` hook test files (not all 125 upstream orchestration tests), and builds `apps/server` (`vp run build:bundle`).
- `web-bot-check` and `mobile-bot-check` run `vp lint --type-aware --type-check --threads=2` on LilBot UI surfaces (`apps/web/src/components/bots` + touched web files, `apps/mobile/src/features/bots`) rather than linting or rebuilding all of upstream `apps/web`.
- Jobs run on standard GitHub `ubuntu-24.04` runners, not Blacksmith runners.

`lilbot-release.yml` is the fork's release pipeline and the source of every native update:

- `push: main` (ignoring `docs/**`, `**.md`, `.agents/**`) builds a `nightly` prerelease for that commit; `workflow_dispatch` takes `channel` (`nightly` | `stable`) and, for `stable`, an exact `X.Y.Z` `version`.
- One `linux-x64` job builds the Web bundle, the server bundle, the Node SEA executable, and the Rust `t3-resource-monitor`, packages the CLI archive, smoke-tests it, writes `SHA256SUMS`, and publishes with `gh release create` (`--prerelease --latest=false` for nightlies, `--latest` for stable).
- Nightly releases beyond the newest 15 are pruned; only prerelease tags matching `^v[0-9]+\.[0-9]+\.[0-9]+-nightly\.` are ever deleted.
- `packages/shared/src/cliRelease.ts` (`LILBOT-HOOK: fork-release-repository`) makes the app read these releases instead of upstream's, so the workflow and the hook must always land together.

When merging `upstream/main`, Git may try to re-add or conflict on `.github/workflows/`. During upstream syncs, delete any re-added upstream workflow files (or `git checkout --ours .github/workflows/ci.yml .github/workflows/lilbot-release.yml` when appropriate) before committing the merge. The `workflow-guard` job is the backstop, not the primary cleanup mechanism.

---

## 4. Delivery Waves After PR #1

PR #1 is complete: the upstream workflow noise is gone, the lean inline-diff CI exists, and this guide is linked from `AGENTS.md`.

Later bot-platform work should proceed in narrow waves:

1. Wave 0–2 (shipped): fork rules/CI alignment, `packages/bot-core`, `botPlatform` contracts, SQLite persistence, continuous sessions with single `New session` in-place rotation, autonomous Frozen Snapshot memory + `<workspace>/MEMORY.md` mirror + 2-stage `bot_history_search` + Pi-first consolidation with live budget/status UI, lazy `/bot/mcp` gateway + Sign-in Cards, Pi isolation, `<t3_workspace>` ambient awareness, Living Cockpit (`bot_state` + sandboxed `<workspace>/app/`), `BotT3AppBridge`, self-analytics usage log, native Bot → anonymous Staff delegation + automatic worker wakeup (`BotT3AppBridge` live-thread `/mcp` token binding + Streamable HTTP `mcp-session-id`, `t3_thread_launch` auto-defaulting & auto-tracking, `ProjectionStoreV2.layer` wiring in `apps/server/src/botPlatform/layers.ts`, and `BotWorkerLifecycleRegistry` summary extraction + batched wakeup via `ThreadManagementService.sendToThread`), and Closed-Loop Execution (0-token shell preflight `BotLoopPreflight.ts` with `skipped_noop` excluded from daily caps, reusable 3-day auto-archived routine `side` sessions using `loopModelSelection ?? modelSelection` with `source: "routine"` history + quiet `NO_ACTION:` / escalating `NOTIFY:` settlement, `POST /bot/hooks/:webhookKey` webhook ingress in `BotMcpRoute.ts`, `decisionsResolve` bot wakeup, `MilestoneHub` push events for pending/resolved decisions and routine alerts, and Bot Inspector trigger controls).
2. Slice 4 hardening + Autonomous spend-only defaults (shipped): server-side canonical MCP `actionClass`/risk re-derivation on `decisionsResolve`, shared protected-domain predicate in `@t3tools/contracts`, bounded 7-day auto-allow grants, scrubbed preflight env, webhook key reveal/rotate, default `autopilot` spend-only posture with a `billing` / `payment` / `spend` protected-domain floor, and a compact 1-line Mobile approval pill that opens a Sheet (`BotSessionBanner.tsx`).
3. Slice 5A (shipped): per-tool `BotT3AppBridge` timeouts, Mobile Push for pending Decision Cards via `AgentAwarenessRelay` (`BotDecisionAwareness.ts`), and a 3-failure loop circuit breaker with auto-pause and UI badges.
4. Slice 5B (shipped): Playbooks/SOPs (`BotPlaybookService.ts`, `<workspace>/playbooks/<slug>.md`, 64 KB / 100-file cap, symlink-safe atomic writes, `bot_playbook` MCP tool + `botPlatform.playbooks.*` WS RPC + Web/Mobile Inspector panels).
5. Web Inspector compact/dedupe + Mobile parity (shipped): compact collapsible Web Inspector, unified Mobile Chats list (`BotsListSection.tsx`), Mobile WebView Cockpit, iOS QA fixes, 3D Frenchie avatars, and the standalone LilBot iOS TestFlight config (`LILBOT_IOS_RELEASE=1` in `apps/mobile/app.config.ts`).
6. Remaining optional waves (see [docs/bots/00_vision_and_architecture.md](./bots/00_vision_and_architecture.md)): `worker_milestone` trigger execution, multi-asset Cockpit RPC, Mobile trigger create/delete parity, and an optional standalone custom ACP Operator Harness only if dogfooding hits a ceiling the in-repo `acpRegistry` hook cannot clear ([01_custom_harness.md](./bots/01_custom_harness.md)).
7. Every wave keeps the architecture boundaries in section 2 and verifies both upstream regression surfaces and new bot behavior before review.
