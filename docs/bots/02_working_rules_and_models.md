# Working rules and model routing

Operational rules for agents and maintainers working on `LieuGroup/t3code` and `t3bots`. Read
[BOT_FORK_GUIDE.md](../BOT_FORK_GUIDE.md) alongside this page before editing code.

## Model and engine allocation

Match the provider, model, and harness to the kind of work rather than defaulting every task to the
most expensive frontier session:

1. **Pi · DeepSeek (`hpc-deepseek/deepseek-v4.1-flash`) — default local execution workhorse.**
   - Default to **DeepSeek via Pi** for all local work: bot chat turns, local coding workers
     (`coderModelSelection` / `t3_thread_launch`), routine/loop sessions, memory consolidation,
     feature slices, refactors, test suites, and bug fixes.
   - Fast, zero marginal cost on Phoenix HPC, and unconstrained by cloud session caps—scale local
     parallelism to host CPU/RAM limits. Other local Pi models (`localhost` / HPC Qwen) may be used
     for lightweight local utility tasks.
2. **SWE 2.1 (Devin) — Devin cloud only.**
   - Reserve **SWE 2.1** for **Devin cloud** sessions (where remote sandboxes and cloud automation
     fit best). Avoid dispatching local ACP SWE 2.1 workers when Pi DeepSeek is available, as local
     ACP SWE 2.1 is significantly slower than local DeepSeek/Neon.
   - **Cloud concurrency limit: maximum 4 concurrent cloud Devin sessions.** Do not fan out past 4
     active cloud Devin runs; queue or serialize additional cloud work instead.
3. **Neon and Antigravity models — UI/UX design and selective deep passes.**
   - Use **Neon** when doing UI/UX design, layout/visual hierarchy, frontend and mobile polish
     (especially alongside Paper Desktop, browser preview, and mobile device inspection), or
     high-leverage architecture/code-review passes.
   - Other **Antigravity** models may be used for multimodal checks or orchestration when needed.
4. **Advisor escalation (Carbon or stronger) — hard problems only.**
   - Escalate to higher-tier models such as **Carbon** as an advisor, architecture reviewer, or
     tie-breaker when a task is genuinely difficult—subtle orchestration/Effect/SQLite invariants,
     security/OAuth boundaries, persistent bugs, or high-leverage design decisions.
   - Keep routine execution on Pi DeepSeek (local) or SWE 2.1 (Devin cloud); bring in an advisor to
     unblock or review, not to write boilerplate.
5. **Scale reasoning effort to the task.**
   - Never leave reasoning effort pinned to maximum for trivial work, and do not starve hard bugs
     with minimal reasoning:
     - **Low / Minimal:** renames, copy/i18n edits, formatting, simple lookups, mechanical wiring.
     - **Medium (default):** standard feature slices, unit/integration tests, scoped bug fixes,
       routine PR reviews.
     - **High / XHigh:** cross-cutting architecture, concurrency/state-machine bugs, security or
       credential boundaries, upstream conflict resolution, and advisor passes.

## Repository discipline

Every agent working in this repo must preserve upstream mergeability and stay within host memory
limits:

- **Fork isolation.** Put bot domain logic in `packages/bot-*` and server wiring in
  `apps/server/src/botPlatform/`. Keep wire contracts in `packages/contracts/src/botPlatform.ts`
  under the `botPlatform.*` namespace.
- **Thin upstream hooks.** Never scatter fork logic into upstream files. Keep upstream edits under
  10 lines, delegate into `packages/bot-core`, and wrap every upstream edit in
  `// BEGIN LILBOT-HOOK: <name>` ... `// END LILBOT-HOOK`.
- **Execution-only engines.** Do not enable engine-native memory or expose host MCP configs to
  bots; memory, workspace policy, and `/bot/mcp` credentials belong strictly to the platform.
- **Upstream syncs.** Always merge `upstream/main` with a merge commit (never rebase `main`), keep
  only `.github/workflows/ci.yml`, and resolve non-hook conflicts in favor of upstream.
- **Targeted LilBot checks only.** Never run bare `vp lint`, `vp run lint`, `knip`, full `apps/web`
  production builds, or repo-wide suites (`vp check`, `vp run -r test`)—full-repo lint has hit
  4.4 GB RAM on the 16 GB host and upstream code is trusted from `pingdotgg/t3code`. Verify with
  `node scripts/verify-bot.ts` (or `./node_modules/.bin/vp run verify:bot [--format] [--all] [--build-server]`),
  which runs `vp fmt`, `vp lint --type-aware --type-check --threads=2`, `contracts`/`bot-core`
  typecheck, and LilBot + touched-hook tests in seconds.
- **Never touch live state.** `~/.t3/userdata` is the developer's active installation; copy fixtures
  into isolated test state instead of running dev servers or tests against it. When starting
  `vp run dev` from the main checkout, always set `T3CODE_HOME=<repo>/.t3` explicitly (otherwise it
  defaults to `~/.t3`).
- **Keep bot docs in sync.** When a durable architecture decision, `LILBOT-HOOK` invariant, or
  milestone state changes, update `docs/bots/` and `docs/BOT_FORK_GUIDE.md` before finishing the
  task.
