// @effect-diagnostics nodeBuiltinImport:off globalTimersInEffect:off -- runs a bounded 0-token shell preflight command inside the bot workspace via node:child_process, and the kill timer lives inside Effect.callback where a host timer is the point.
import * as NodeChildProcess from "node:child_process";

import type { BotId, BotTriggerId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

export const BOT_LOOP_PREFLIGHT_TIMEOUT_MS = 15_000;
export const BOT_LOOP_PREFLIGHT_MAX_OUTPUT_CHARS = 4_000;

export type BotLoopPreflightResult =
  | { readonly status: "proceed"; readonly output: string }
  | { readonly status: "noop"; readonly exitCode: number; readonly output: string }
  | { readonly status: "failed"; readonly detail: string };

export interface BotLoopPreflightInput {
  readonly command: string;
  readonly cwd: string;
  readonly botId: BotId;
  readonly triggerId: BotTriggerId | null;
  readonly webhookPayload?: string | undefined;
  readonly timeoutMs?: number | undefined;
}

const appendCapped = (current: string, chunk: string, limit: number): string => {
  if (current.length >= limit) return current;
  return current + chunk.slice(0, limit - current.length);
};

const PREFLIGHT_SAFE_ENV_KEYS = [
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TERM",
  "TZ",
  "TMPDIR",
  "XDG_CONFIG_HOME",
  "XDG_CACHE_HOME",
  "XDG_DATA_HOME",
] as const;

export const buildScrubbedPreflightEnv = (
  sourceEnv: NodeJS.ProcessEnv,
  input: Pick<BotLoopPreflightInput, "botId" | "cwd" | "triggerId" | "webhookPayload">,
): NodeJS.ProcessEnv => {
  const scrubbed: NodeJS.ProcessEnv = {};
  for (const key of PREFLIGHT_SAFE_ENV_KEYS) {
    const value = sourceEnv[key];
    if (value !== undefined) scrubbed[key] = value;
  }
  scrubbed.BOT_ID = input.botId;
  scrubbed.BOT_WORKSPACE_PATH = input.cwd;
  if (input.triggerId !== null) scrubbed.BOT_TRIGGER_ID = input.triggerId;
  if (input.webhookPayload !== undefined) scrubbed.BOT_WEBHOOK_PAYLOAD = input.webhookPayload;
  return scrubbed;
};

/**
 * Runs a trigger's optional 0-token preflight command inside the bot's workspace.
 * Exit code 0 proceeds to the routine LLM turn (forwarding stdout as context); any non-zero exit
 * skips the turn with `skipped_noop` at zero LLM cost. Timeouts or spawn errors report `failed`.
 */
export const runBotLoopPreflight = (
  input: BotLoopPreflightInput,
): Effect.Effect<BotLoopPreflightResult> =>
  Effect.callback<BotLoopPreflightResult>((resume) => {
    const timeoutMs = input.timeoutMs ?? BOT_LOOP_PREFLIGHT_TIMEOUT_MS;

    let settled = false;
    let timedOut = false;
    let stdout = "";
    let stderr = "";

    const child = NodeChildProcess.spawn(input.command, {
      shell: true,
      cwd: input.cwd,
      env: buildScrubbedPreflightEnv(process.env, input),
      stdio: ["ignore", "pipe", "pipe"],
    });

    const finish = (result: BotLoopPreflightResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resume(Effect.succeed(result));
    };

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
      finish({
        status: "failed",
        detail: `Preflight timed out after ${Math.round(timeoutMs / 1000)}s.`,
      });
    }, timeoutMs);

    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      stdout = appendCapped(stdout, chunk, BOT_LOOP_PREFLIGHT_MAX_OUTPUT_CHARS);
    });
    child.stderr?.on("data", (chunk: string) => {
      stderr = appendCapped(stderr, chunk, BOT_LOOP_PREFLIGHT_MAX_OUTPUT_CHARS);
    });
    child.on("error", (error) => {
      finish({ status: "failed", detail: `Preflight failed to start: ${error.message}` });
    });
    child.on("close", (code, signal) => {
      if (timedOut) return;
      if (signal !== null) {
        finish({ status: "failed", detail: `Preflight terminated by signal ${signal}.` });
        return;
      }
      const trimmedOut = stdout.trim();
      const trimmedErr = stderr.trim();
      if (code === 0) {
        finish({ status: "proceed", output: trimmedOut });
        return;
      }
      finish({
        status: "noop",
        exitCode: code ?? 1,
        output: trimmedOut.length > 0 ? trimmedOut : trimmedErr,
      });
    });

    return Effect.sync(() => {
      clearTimeout(timer);
      if (!settled) {
        settled = true;
        child.kill("SIGKILL");
      }
    });
  });

const ROUTINE_NO_ACTION_PREFIX = /^NO_ACTION\s*[:\-–—]?\s*/i;
const ROUTINE_NOTIFY_PREFIX = /^NOTIFY\s*[:\-–—]?\s*/i;
const ROUTINE_SUMMARY_MAX_CHARS = 1_200;

export const compactRoutineText = (raw: string): string => {
  const normalized = raw.replace(/\s+/g, " ").trim();
  if (normalized.length <= ROUTINE_SUMMARY_MAX_CHARS) return normalized;
  return `${normalized.slice(0, 750)} … ${normalized.slice(-400)}`;
};

/**
 * Parses a routine side-session reply into quiet (`NO_ACTION:`) vs user-notifying (`NOTIFY:`).
 * Unprefixed non-empty replies default to notifying so urgent findings are never silently dropped.
 */
export const parseRoutineOutcome = (
  assistantText: string,
): { readonly notifyUser: boolean; readonly summary: string } => {
  const trimmed = assistantText.trim();
  if (trimmed.length === 0) {
    return { notifyUser: false, summary: "Routine finished with no output." };
  }
  if (ROUTINE_NO_ACTION_PREFIX.test(trimmed)) {
    const body = trimmed.replace(ROUTINE_NO_ACTION_PREFIX, "").trim();
    return {
      notifyUser: false,
      summary: compactRoutineText(body.length > 0 ? body : "No action needed."),
    };
  }
  if (ROUTINE_NOTIFY_PREFIX.test(trimmed)) {
    const body = trimmed.replace(ROUTINE_NOTIFY_PREFIX, "").trim();
    return {
      notifyUser: true,
      summary: compactRoutineText(body.length > 0 ? body : "Routine update ready."),
    };
  }
  return { notifyUser: true, summary: compactRoutineText(trimmed) };
};

export const formatRoutinePrompt = (input: {
  readonly triggerName: string;
  readonly triggerKind: string;
  readonly prompt: string;
  readonly preflightOutput?: string | undefined;
  readonly webhookPayload?: string | undefined;
}): string => {
  const sections: Array<string> = [
    `[Scheduled routine: ${input.triggerName} (${input.triggerKind})]`,
    input.prompt.trim(),
  ];
  if (input.preflightOutput !== undefined && input.preflightOutput.trim().length > 0) {
    sections.push("", "<preflight_output>", input.preflightOutput.trim(), "</preflight_output>");
  }
  if (input.webhookPayload !== undefined && input.webhookPayload.trim().length > 0) {
    sections.push("", "<webhook_payload>", input.webhookPayload.trim(), "</webhook_payload>");
  }
  sections.push(
    "",
    "Run quietly in this routine side session. Update Cockpit state (`bot_state`) or memory if helpful, launch Staff workers (`t3_thread_launch`) for code work, and only open a Decision Card (`bot_decision`) when an action spends money or hits an explicitly protected domain.",
    "Reply with `NO_ACTION: <1-line summary>` if nothing needs the user's attention, or `NOTIFY: <concise update>` if the user should be alerted in the main conversation.",
  );
  return sections.join("\n");
};
