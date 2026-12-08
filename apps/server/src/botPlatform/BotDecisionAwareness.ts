import { RuntimeRequestId, type BotId, type ThreadId } from "@t3tools/contracts";
import type { SubagentRequestAwareness } from "@t3tools/shared/agentAwareness";
import * as DateTime from "effect/DateTime";

export interface PendingBotDecisionAwarenessEntry {
  readonly decisionId: string;
  readonly botId: BotId;
  readonly threadId: ThreadId;
  readonly createdAt: string;
}

const threadByDecisionId = new Map<string, ThreadId>();
const decisionIdsByThreadId = new Map<ThreadId, Set<string>>();
const createdAtByDecisionId = new Map<string, string>();

const removeDecisionIndex = (decisionId: string): ThreadId | null => {
  const threadId = threadByDecisionId.get(decisionId);
  if (threadId === undefined) return null;
  threadByDecisionId.delete(decisionId);
  createdAtByDecisionId.delete(decisionId);
  const decisionIds = decisionIdsByThreadId.get(threadId);
  if (decisionIds !== undefined) {
    decisionIds.delete(decisionId);
    if (decisionIds.size === 0) decisionIdsByThreadId.delete(threadId);
  }
  return threadId;
};

const uniqueThreadIds = (threadIds: Iterable<ThreadId | null>): ReadonlyArray<ThreadId> => {
  const unique = new Set<ThreadId>();
  for (const threadId of threadIds) {
    if (threadId !== null) unique.add(threadId);
  }
  return [...unique];
};

export const upsertPendingBotDecision = (
  entry: PendingBotDecisionAwarenessEntry,
): ReadonlyArray<ThreadId> => {
  const previousThreadId = removeDecisionIndex(entry.decisionId);
  threadByDecisionId.set(entry.decisionId, entry.threadId);
  createdAtByDecisionId.set(entry.decisionId, entry.createdAt);
  const decisionIds = decisionIdsByThreadId.get(entry.threadId) ?? new Set<string>();
  decisionIds.add(entry.decisionId);
  decisionIdsByThreadId.set(entry.threadId, decisionIds);
  return uniqueThreadIds([previousThreadId, entry.threadId]);
};

export const removePendingBotDecision = (decisionId: string): ReadonlyArray<ThreadId> =>
  uniqueThreadIds([removeDecisionIndex(decisionId)]);

export const syncPendingBotDecisions = (
  entries: ReadonlyArray<PendingBotDecisionAwarenessEntry>,
): ReadonlyArray<ThreadId> => {
  const nextDecisionIds = new Set(entries.map((entry) => entry.decisionId));
  const impacted: Array<ThreadId | null> = [];
  for (const decisionId of threadByDecisionId.keys()) {
    if (!nextDecisionIds.has(decisionId)) {
      impacted.push(removeDecisionIndex(decisionId));
    }
  }
  for (const entry of entries) {
    impacted.push(...upsertPendingBotDecision(entry));
  }
  return uniqueThreadIds(impacted);
};

export const clearPendingBotDecisions = (): ReadonlyArray<ThreadId> =>
  uniqueThreadIds(
    [...threadByDecisionId.keys()].map((decisionId) => removeDecisionIndex(decisionId)),
  );

export const pendingBotDecisionThreadIds = (): ReadonlyArray<ThreadId> => [
  ...decisionIdsByThreadId.keys(),
];

export const appendPendingThreadIds = (
  activeThreadIds: ReadonlyArray<ThreadId>,
): ReadonlyArray<ThreadId> => {
  const listed = new Set(activeThreadIds);
  const extra = pendingBotDecisionThreadIds().filter((threadId) => !listed.has(threadId));
  return extra.length === 0 ? activeThreadIds : [...activeThreadIds, ...extra];
};

export const overlayForThread = (threadId: ThreadId): SubagentRequestAwareness | null => {
  const decisionIds = decisionIdsByThreadId.get(threadId);
  if (decisionIds === undefined || decisionIds.size === 0) return null;
  let newestDecisionId: string | undefined;
  let newestCreatedAt = "";
  for (const decisionId of decisionIds) {
    const createdAt = createdAtByDecisionId.get(decisionId) ?? "";
    if (newestDecisionId === undefined || createdAt > newestCreatedAt) {
      newestDecisionId = decisionId;
      newestCreatedAt = createdAt;
    }
  }
  if (newestDecisionId === undefined) return null;
  return {
    requestId: RuntimeRequestId.make(`bot-decision:${newestDecisionId}`),
    updatedAt: DateTime.makeUnsafe(newestCreatedAt),
    waitsForInput: true,
  };
};
