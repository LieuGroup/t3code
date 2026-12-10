import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { StackActions, useNavigation } from "@react-navigation/native";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { botPlatformSupport } from "@t3tools/client-runtime/state/bot-platform";
import { selectPendingBotDecisions } from "@t3tools/client-runtime/state/bot-platform-cockpit";
import {
  type AtomCommandResult,
  executeAtomQuery,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  BotTriggerId,
  DEFAULT_BOT_PROTECTED_DOMAINS,
  type BotAutonomyPolicy,
  type BotAutonomyPolicySetInput,
  type BotDecision,
  type BotDecisionId,
  type BotDecisionResolution,
  type BotId,
  type BotProfile,
  type BotSession,
  type BotTicket,
  type BotTicketId,
  type BotTicketsUpdateInput,
  type BotTrackedWorker,
  type BotTrigger,
  type EnvironmentId,
  type ThreadId,
} from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { useContext, useEffect, useEffectEvent, useMemo, useState } from "react";

import { useNowMinuteMs } from "../../lib/clock";
import { botPlatformEnvironment } from "../../state/botPlatform";
import { useEnvironmentServerConfig } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";

/** Every session the environment knows, so a thread can be traced to its bot. */
const SESSION_INDEX_INPUT = { includeEnded: true, limit: 200 } as const;

/** Enough recent decisions to cover a bot's queue without paging on a phone. */
const DECISION_LIST_LIMIT = 50;

const COMMAND_OPTIONS = { reportFailure: false } as const;

/** Whether the server runs bots: null until its config loads, false on older servers. */
function useBotPlatformSupport(environmentId: EnvironmentId | null) {
  return botPlatformSupport(useEnvironmentServerConfig(environmentId));
}

export function useBotRoster(environmentId: EnvironmentId | null) {
  const support = useBotPlatformSupport(environmentId);
  const botEnvironmentId = support === true ? environmentId : null;
  const bots = useEnvironmentQuery(
    botEnvironmentId === null
      ? null
      : botPlatformEnvironment.botsList({ environmentId: botEnvironmentId, input: {} }),
  );
  const sections = useEnvironmentQuery(
    botEnvironmentId === null
      ? null
      : botPlatformEnvironment.sectionsList({ environmentId: botEnvironmentId, input: {} }),
  );
  const unavailable = support === false || bots.failure !== null;
  return {
    bots: bots.data?.bots ?? [],
    sections: sections.data?.sections ?? [],
    // Servers without the bot platform say so in their capabilities or fail the query.
    unavailable,
    loading: !unavailable && bots.data === null,
    refresh: bots.refresh,
  };
}

/** Tracked worker threads launched by bots on this environment. */
export function useBotTrackedWorkers(environmentId: EnvironmentId | null) {
  const botEnvironmentId = useBotPlatformSupport(environmentId) === true ? environmentId : null;
  return useEnvironmentQuery(
    botEnvironmentId === null
      ? null
      : botPlatformEnvironment.workersList({ environmentId: botEnvironmentId, input: {} }),
  );
}

/** A bot's tickets, refreshed by the server's `ticketsChanged` push. */
export function useBotTickets(
  environmentId: EnvironmentId | null,
  botId?: BotId | null,
  includeClosed = true,
) {
  const botEnvironmentId = useBotPlatformSupport(environmentId) === true ? environmentId : null;
  const query = useEnvironmentQuery(
    botEnvironmentId === null
      ? null
      : botPlatformEnvironment.ticketsList({
          environmentId: botEnvironmentId,
          input: { ...(botId == null ? {} : { botId }), includeClosed },
        }),
  );
  return {
    tickets: query.data?.tickets ?? [],
    loading: query.isPending,
    error: query.error,
    refresh: query.refresh,
  };
}

export interface BotTicketActions {
  readonly creating: boolean;
  readonly busyTicketId: BotTicketId | null;
  readonly error: string | null;
  /** Creates a ticket and starts its thread; null when the write failed or was refused. */
  readonly createTicket: (input: {
    readonly title: string;
    readonly brief?: string;
  }) => Promise<BotTicket | null>;
  readonly updateTicket: (input: BotTicketsUpdateInput) => void;
  readonly markRead: (ticketId: BotTicketId) => void;
}

/** The writes the Crew board makes: a new ticket, a status change, and clearing its unread dot. */
export function useBotTicketActions(
  environmentId: EnvironmentId,
  botId: BotId | null,
): BotTicketActions {
  const createCommand = useAtomCommand(botPlatformEnvironment.ticketsCreate, COMMAND_OPTIONS);
  const updateCommand = useAtomCommand(botPlatformEnvironment.ticketsUpdate, COMMAND_OPTIONS);
  const markReadCommand = useAtomCommand(botPlatformEnvironment.ticketsMarkRead, COMMAND_OPTIONS);
  const [creating, setCreating] = useState(false);
  const [busyTicketId, setBusyTicketId] = useState<BotTicketId | null>(null);
  const [error, setError] = useState<string | null>(null);
  const createTicket = async (input: {
    readonly title: string;
    readonly brief?: string;
  }): Promise<BotTicket | null> => {
    const title = input.title.trim();
    if (botId === null || creating || title.length === 0) return null;
    const brief = input.brief?.trim() ?? "";
    setCreating(true);
    setError(null);
    const result = await createCommand({
      environmentId,
      input: { botId, title, ...(brief.length === 0 ? {} : { brief }) },
    });
    setCreating(false);
    if (result._tag !== "Success") {
      setError(botCommandError(result));
      return null;
    }
    return result.value.ticket;
  };
  const updateTicket = (input: BotTicketsUpdateInput) => {
    if (busyTicketId !== null) return;
    setBusyTicketId(input.ticketId);
    setError(null);
    void updateCommand({ environmentId, input }).then((result) => {
      setBusyTicketId(null);
      setError(botCommandError(result));
    });
  };
  const markRead = (ticketId: BotTicketId) => {
    setError(null);
    void markReadCommand({ environmentId, input: { ticketId } }).then((result) => {
      setError(botCommandError(result));
    });
  };
  return { creating, busyTicketId, error, createTicket, updateTicket, markRead };
}

/** Scoped thread keys (`environmentId:workerThreadId`) for tracked bot workers across environments. */
export function useHiddenBotWorkerThreadKeys(
  environmentIds: ReadonlyArray<EnvironmentId>,
): ReadonlySet<string> {
  const idsKey = JSON.stringify(environmentIds);
  const hiddenKeysAtom = useMemo(() => {
    const ids: readonly EnvironmentId[] = JSON.parse(idsKey);
    return Atom.make((get) => {
      const keys = new Set<string>();
      for (const environmentId of ids) {
        if (botPlatformSupport(get(serverEnvironment.configValueAtom(environmentId))) !== true) {
          continue;
        }
        const workersResult = get(botPlatformEnvironment.workersList({ environmentId, input: {} }));
        const listed = AsyncResult.getOrElse(workersResult, () => null);
        for (const worker of listed?.workers ?? []) {
          keys.add(`${environmentId}:${worker.workerThreadId}`);
        }
      }
      return keys;
    });
  }, [idsKey]);
  return useAtomValue(hiddenKeysAtom);
}

/** How many approvals each bot waits on, keyed by bot id. */
export function useBotPendingDecisionCounts(
  environmentId: EnvironmentId | null,
): ReadonlyMap<BotId, number> {
  const botEnvironmentId = useBotPlatformSupport(environmentId) === true ? environmentId : null;
  const list = useEnvironmentQuery(
    botEnvironmentId === null
      ? null
      : botPlatformEnvironment.decisionsList({
          environmentId: botEnvironmentId,
          input: { state: "pending", limit: DECISION_LIST_LIMIT },
        }),
  );
  const nowMs = useNowMinuteMs();
  return useMemo(() => {
    const counts = new Map<BotId, number>();
    for (const decision of selectPendingBotDecisions(list.data?.decisions ?? [], nowMs)) {
      counts.set(decision.botId, (counts.get(decision.botId) ?? 0) + 1);
    }
    return counts;
  }, [list.data, nowMs]);
}

export function useBotSessionIndex(environmentId: EnvironmentId | null) {
  const botEnvironmentId = useBotPlatformSupport(environmentId) === true ? environmentId : null;
  const sessions = useEnvironmentQuery(
    botEnvironmentId === null
      ? null
      : botPlatformEnvironment.sessionsList({
          environmentId: botEnvironmentId,
          input: SESSION_INDEX_INPUT,
        }),
  );
  return sessions.data?.sessions ?? [];
}

export interface BotThreadContext {
  readonly environmentId: EnvironmentId;
  readonly bot: BotProfile;
  readonly session: BotSession;
  /** The bot's main sessions, oldest first. */
  readonly mainSessions: ReadonlyArray<BotSession>;
}

/** The bot a thread belongs to, or null for ordinary threads and servers without bots. */
export function useBotThread(
  environmentId: EnvironmentId | null,
  threadId: string | null,
): BotThreadContext | null {
  const sessions = useBotSessionIndex(threadId === null ? null : environmentId);
  const matching = sessions
    .filter((candidate) => candidate.threadId === threadId)
    .sort(
      (left, right) =>
        Number(left.endedAt !== null) - Number(right.endedAt !== null) ||
        right.startedAt.localeCompare(left.startedAt),
    );
  const session = matching[0] ?? null;
  const { bots } = useBotRoster(session === null ? null : environmentId);
  const bot =
    session === null ? null : (bots.find((candidate) => candidate.id === session.botId) ?? null);
  if (environmentId === null || session === null || bot === null) return null;
  const mainSessions = sessions
    .filter((candidate) => candidate.botId === bot.id && candidate.kind === "main")
    .sort((left, right) => left.startedAt.localeCompare(right.startedAt));
  return { environmentId, bot, session, mainSessions };
}

export interface BotDecisionQueue {
  readonly decisions: ReadonlyArray<BotDecision>;
  /** Domains that always ask first, so "auto-allow" stays off for their action classes. */
  readonly protectedDomains: ReadonlyArray<string>;
  readonly busyDecisionId: BotDecisionId | null;
  readonly error: string | null;
  readonly resolveDecision: (
    decision: BotDecision,
    resolution: BotDecisionResolution,
    note?: string,
  ) => void;
}

/**
 * The decisions a bot waits on, with the policy that decides whether "auto-allow" may be offered.
 * The chat chrome and Crew share it, so an answer lands in both.
 */
export function useBotDecisionQueue(
  environmentId: EnvironmentId,
  botId: BotId | null,
): BotDecisionQueue {
  const list = useEnvironmentQuery(
    botId === null
      ? null
      : botPlatformEnvironment.decisionsList({
          environmentId,
          input: { botId, limit: DECISION_LIST_LIMIT },
        }),
  );
  const policy = useEnvironmentQuery(
    botId === null
      ? null
      : botPlatformEnvironment.autonomyGetPolicy({ environmentId, input: { botId } }),
  );
  const resolve = useAtomCommand(botPlatformEnvironment.decisionsResolve, COMMAND_OPTIONS);
  const [busyDecisionId, setBusyDecisionId] = useState<BotDecisionId | null>(null);
  const [error, setError] = useState<string | null>(null);
  const resolveDecision = (
    decision: BotDecision,
    resolution: BotDecisionResolution,
    note?: string,
  ) => {
    if (busyDecisionId !== null) return;
    setBusyDecisionId(decision.id);
    setError(null);
    void resolve({
      environmentId,
      input: {
        decisionId: decision.id,
        resolution,
        ...(note === undefined || note.length === 0 ? {} : { note }),
      },
    }).then((result) => {
      setBusyDecisionId(null);
      setError(botCommandError(result));
    });
  };
  return {
    decisions: list.data?.decisions ?? [],
    protectedDomains: policy.data?.policy.protectedDomains ?? DEFAULT_BOT_PROTECTED_DOMAINS,
    busyDecisionId,
    error,
    resolveDecision,
  };
}

export interface BotAutonomyView {
  readonly policy: BotAutonomyPolicy | null;
  readonly triggers: ReadonlyArray<BotTrigger>;
  readonly workers: ReadonlyArray<BotTrackedWorker>;
  readonly busyTriggerId: BotTriggerId | null;
  readonly togglingTriggerId: BotTriggerId | null;
  readonly error: string | null;
  readonly canRunTrigger: boolean;
  readonly canUpdateTrigger: boolean;
  readonly setPolicy: (patch: Omit<BotAutonomyPolicySetInput, "botId">) => void;
  readonly runTriggerNow: (triggerId?: BotTriggerId | string) => void;
  readonly setTriggerEnabled: (triggerId: BotTriggerId, enabled: boolean) => void;
}

/** A bot's operating posture and the loops it runs, with the writes that change them. */
export function useBotAutonomy(environmentId: EnvironmentId, botId: BotId | null): BotAutonomyView {
  const policy = useEnvironmentQuery(
    botId === null
      ? null
      : botPlatformEnvironment.autonomyGetPolicy({ environmentId, input: { botId } }),
  );
  const triggers = useEnvironmentQuery(
    botId === null
      ? null
      : botPlatformEnvironment.triggersList({ environmentId, input: { botId } }),
  );
  const workers = useEnvironmentQuery(
    botId === null ? null : botPlatformEnvironment.workersList({ environmentId, input: { botId } }),
  );
  const setPolicyCommand = useAtomCommand(
    botPlatformEnvironment.autonomySetPolicy,
    COMMAND_OPTIONS,
  );
  const runNowCommand = useAtomCommand(botPlatformEnvironment.triggersRunNow, COMMAND_OPTIONS);
  const updateTriggerCommand = useAtomCommand(
    botPlatformEnvironment.triggersUpdate,
    COMMAND_OPTIONS,
  );
  const canRunTrigger = useAtomValue(
    botPlatformEnvironment.triggersRunNow.permissionAtom(environmentId),
  );
  const canUpdateTrigger = useAtomValue(
    botPlatformEnvironment.triggersUpdate.permissionAtom(environmentId),
  );
  const [busy, setBusy] = useState(false);
  const [busyTriggerId, setBusyTriggerId] = useState<BotTriggerId | null>(null);
  const [togglingTriggerId, setTogglingTriggerId] = useState<BotTriggerId | null>(null);
  const [error, setError] = useState<string | null>(null);
  const setPolicy = (patch: Omit<BotAutonomyPolicySetInput, "botId">) => {
    if (botId === null || busy) return;
    setBusy(true);
    setError(null);
    void setPolicyCommand({ environmentId, input: { botId, ...patch } }).then((result) => {
      setBusy(false);
      setError(botCommandError(result));
    });
  };
  const runTriggerNow = (triggerId?: BotTriggerId | string) => {
    if (botId === null || busyTriggerId !== null) return;
    const trimmed = triggerId?.trim() ?? "";
    const resolvedId = trimmed.length > 0 ? BotTriggerId.make(trimmed) : undefined;
    if (resolvedId !== undefined) setBusyTriggerId(resolvedId);
    setError(null);
    void runNowCommand({
      environmentId,
      input: resolvedId === undefined ? { botId } : { botId, triggerId: resolvedId },
    }).then((result) => {
      setBusyTriggerId(null);
      setError(botCommandError(result));
    });
  };
  const setTriggerEnabled = (triggerId: BotTriggerId, enabled: boolean) => {
    if (botId === null || togglingTriggerId !== null) return;
    setTogglingTriggerId(triggerId);
    setError(null);
    void updateTriggerCommand({ environmentId, input: { triggerId, enabled } }).then((result) => {
      setTogglingTriggerId(null);
      setError(botCommandError(result));
    });
  };
  return {
    policy: policy.data?.policy ?? null,
    triggers: triggers.data?.triggers ?? [],
    workers: workers.data?.workers ?? [],
    busyTriggerId,
    togglingTriggerId,
    error,
    canRunTrigger,
    canUpdateTrigger,
    setPolicy,
    runTriggerNow,
    setTriggerEnabled,
  };
}

/**
 * Clears a bot's unread dot once its conversation is on screen. The server pushes `botsChanged`,
 * so one write settles both the roster and this hook.
 */
export function useMarkBotRead(context: BotThreadContext | null): void {
  const markRead = useAtomCommand(botPlatformEnvironment.botsMarkRead, {
    label: "mark bot read",
    reportFailure: false,
  });
  const environmentId = context?.environmentId ?? null;
  const botId = context?.bot.id ?? null;
  const unread = context?.bot.unread === true;
  const canMarkRead = useAtomValue(
    botPlatformEnvironment.botsMarkRead.permissionAtom(environmentId),
  );
  const markReadOnce = useEffectEvent(() => {
    if (environmentId === null || botId === null) return;
    void markRead({ environmentId, input: { botId } });
  });
  // One key per unread conversation on screen, so switching bots marks the new one too.
  const readKey = unread && canMarkRead && botId !== null ? `${environmentId}:${botId}` : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opening a bot conversation tells the server it was read, which clears the roster's unread dot
  useEffect(() => {
    if (readKey !== null) markReadOnce();
  }, [readKey]);
}

/**
 * The ticket a thread belongs to, or null for Main and ordinary threads. Opening an unread ticket
 * clears its dot once, so the Crew board and the Chats list agree with what is on screen.
 */
export function useActiveBotTicket(
  environmentId: EnvironmentId | null,
  threadId: string | null,
): BotTicket | null {
  const { tickets } = useBotTickets(environmentId, null, true);
  const ticket =
    threadId === null
      ? null
      : (tickets.find((candidate) => candidate.threadId === threadId) ?? null);
  useMarkBotTicketRead(environmentId, ticket);
  return ticket;
}

/** Clears a ticket's unread dot once its thread is on screen. */
export function useMarkBotTicketRead(
  environmentId: EnvironmentId | null,
  ticket: BotTicket | null,
): void {
  const markRead = useAtomCommand(botPlatformEnvironment.ticketsMarkRead, {
    label: "mark ticket read",
    reportFailure: false,
  });
  const canMarkRead = useAtomValue(
    botPlatformEnvironment.ticketsMarkRead.permissionAtom(environmentId),
  );
  const ticketId = ticket?.id ?? null;
  const unread = ticket?.unread === true;
  const markReadOnce = useEffectEvent(() => {
    if (environmentId === null || ticketId === null) return;
    void markRead({ environmentId, input: { ticketId } });
  });
  // One key per unread ticket on screen, so switching tickets marks the new one too.
  const readKey =
    unread && canMarkRead && ticketId !== null ? `${environmentId}:${ticketId}` : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opening a ticket thread tells the server it was read, which clears its unread dot
  useEffect(() => {
    if (readKey !== null) markReadOnce();
  }, [readKey]);
}

export function botCommandError(result: AtomCommandResult<unknown, unknown>): string | null {
  if (result._tag === "Success" || isAtomCommandInterrupted(result)) return null;
  return errorDisplayMessage(squashAtomCommandFailure(result)) ?? "That didn't work. Try again.";
}

/**
 * Opens a bot's main conversation: its active session's thread, or a fresh session when it has
 * none yet. `replace` swaps the current thread for the new one, as after "New session".
 * `showThreadPage` shows that thread the way the caller's list selects one, such as the workspace
 * detail column, instead of pushing a stack screen.
 */
export function useOpenBotConversation(
  showThreadPage?: (environmentId: EnvironmentId, threadId: ThreadId) => void,
) {
  const navigation = useNavigation();
  const registry = useContext(RegistryContext);
  const startNewSession = useAtomCommand(botPlatformEnvironment.sessionsStartNewSession, {
    label: "start bot session",
    reportFailure: false,
  });
  const recordUsage = useAtomCommand(botPlatformEnvironment.usageRecord, {
    label: "record bot usage",
    reportFailure: false,
    reportDefect: false,
  });
  const openThread = (environmentId: EnvironmentId, session: BotSession, replace: boolean) => {
    if (showThreadPage !== undefined) {
      showThreadPage(environmentId, session.threadId);
      return;
    }
    const params = { environmentId, threadId: session.threadId };
    navigation.dispatch(
      replace ? StackActions.replace("Thread", params) : StackActions.push("Thread", params),
    );
  };
  const startSession = async (
    environmentId: EnvironmentId,
    bot: BotProfile,
    options: { readonly replace: boolean; readonly currentThreadId?: string },
  ): Promise<string | null> => {
    const started = await startNewSession({ environmentId, input: { botId: bot.id } });
    if (started._tag !== "Success") return botCommandError(started);
    if (started.value.session.threadId !== options.currentThreadId) {
      openThread(environmentId, started.value.session, options.replace);
    }
    return null;
  };
  const open = async (environmentId: EnvironmentId, bot: BotProfile): Promise<string | null> => {
    void recordUsage({
      environmentId,
      input: {
        events: [{ surface: "mobile", category: "bot", eventType: "bot.opened", botId: bot.id }],
      },
    });
    const main = await executeAtomQuery(
      registry,
      botPlatformEnvironment.sessionsGetMainConversation({
        environmentId,
        input: { botId: bot.id },
      }),
      { refresh: true, reportFailure: false },
    );
    if (main._tag !== "Success") return botCommandError(main);
    const active = main.value.sessions.find((session) => session.id === main.value.activeSessionId);
    if (active !== undefined) {
      openThread(environmentId, active, false);
      return null;
    }
    return startSession(environmentId, bot, { replace: false });
  };
  return { open, startSession };
}
