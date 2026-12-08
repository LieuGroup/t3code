import { useAtomValue } from "@effect/atom-react";
import {
  filterBotMemoryFacts,
  selectLiveBotSignInCards,
} from "@t3tools/client-runtime/state/bot-platform";
import type {
  BotAutonomyPolicySetInput,
  BotProfile,
  BotTrigger,
  BotTriggerCreateInput,
  BotTriggerId,
  EnvironmentId,
  ScopedThreadRef,
  ThreadId,
} from "@t3tools/contracts";
import { Link, useRouter } from "@tanstack/react-router";
import { LayoutDashboardIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { requestConfirmDialog } from "~/confirmDialog";
import { useRightPanelStore } from "~/rightPanelStore";
import { botPlatformEnvironment } from "~/state/botPlatform";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { BotAutonomyControls } from "./BotAutonomyControls";
import { BotDecisionQueue } from "./BotDecisionQueue";
import { BotInspectorAppAccess } from "./BotInspectorAppAccess";
import { BotInspectorIdentity } from "./BotInspectorIdentity";
import { BotInspectorPlaybooks } from "./BotInspectorPlaybooks";
import { BotInspectorSessions } from "./BotInspectorSessions";
import { BotMemoryAddFact } from "./BotMemoryAddFact";
import { BotMemoryFactRow } from "./BotMemoryFactRow";
import { BotServiceRow } from "./BotServiceRow";
import { useBotSessionForThread } from "./useBotPlatform";
import { useResolveBotDecision } from "./useResolveBotDecision";

const INSPECTOR_MEMORY_LIMIT = 100;
const INSPECTOR_DECISIONS_LIMIT = 50;

function InspectorSection({
  title,
  settingsLink,
  children,
}: {
  readonly title: string;
  readonly settingsLink?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-2 border-b border-border px-3 py-3 last:border-b-0">
      <div className="flex items-center gap-2">
        <h3 className="min-w-0 flex-1 text-xs font-semibold text-foreground">{title}</h3>
        {settingsLink}
      </div>
      {children}
    </section>
  );
}

const SETTINGS_LINK_CLASS = "text-xs text-muted-foreground hover:text-foreground hover:underline";

function formatBytesCompact(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

function formatReviewSummary(
  settings: {
    readonly enabled: boolean;
    readonly pendingTurnCount?: number | undefined;
    readonly lastRun?:
      | {
          readonly status: "done" | "empty" | "disabled" | "retry-scheduled" | "failed";
          readonly modelSelection: { readonly instanceId: string; readonly model: string } | null;
          readonly appliedAddCount: number;
          readonly appliedUpdateCount: number;
          readonly appliedForgetCount: number;
          readonly error: string | null;
        }
      | null
      | undefined;
  } | null,
): { readonly label: string; readonly isError: boolean } | null {
  if (settings === null) return null;
  const pending = settings.pendingTurnCount ?? 0;
  const queuedSuffix = pending > 0 ? ` · ${pending} queued` : "";
  if (!settings.enabled) {
    return { label: `Auto-consolidation paused${queuedSuffix}`, isError: false };
  }
  const last = settings.lastRun ?? null;
  if (last === null) {
    return pending > 0
      ? {
          label: `${pending === 1 ? "1 turn" : `${pending} turns`} queued for consolidation`,
          isError: false,
        }
      : { label: "Auto-consolidation ready", isError: false };
  }
  const model = last.modelSelection ? ` via ${last.modelSelection.model}` : "";
  if (last.status === "failed" || last.status === "retry-scheduled") {
    const detail = last.error ? `: ${last.error}` : "";
    return {
      label: `Consolidation ${last.status === "failed" ? "failed" : "retrying"}${model}${detail}${queuedSuffix}`,
      isError: true,
    };
  }
  const changes: Array<string> = [];
  if (last.appliedAddCount > 0) changes.push(`+${last.appliedAddCount}`);
  if (last.appliedUpdateCount > 0) changes.push(`~${last.appliedUpdateCount}`);
  if (last.appliedForgetCount > 0) changes.push(`-${last.appliedForgetCount}`);
  const diff = changes.length > 0 ? ` (${changes.join(" ")})` : " (no changes)";
  return {
    label: `Consolidated${diff}${model}${queuedSuffix}`,
    isError: false,
  };
}

function BotInspectorMemory({
  environmentId,
  bot,
}: {
  readonly environmentId: EnvironmentId;
  readonly bot: BotProfile;
}) {
  const facts = useEnvironmentQuery(
    botPlatformEnvironment.memoryList({
      environmentId,
      input: { visibleToBotId: bot.id, limit: INSPECTOR_MEMORY_LIMIT },
    }),
  );
  const reviewSettings = useEnvironmentQuery(
    botPlatformEnvironment.memoryGetReviewSettings({
      environmentId,
      input: { botId: bot.id },
    }),
  );
  const view = filterBotMemoryFacts(facts.data?.facts ?? [], { state: "active" });
  const budget = facts.data?.budget;
  const reviewStatus = formatReviewSummary(reviewSettings.data);
  return (
    <>
      {budget !== undefined ? (
        <div className="flex flex-col gap-1">
          <div className="flex items-center justify-between text-2xs text-muted-foreground">
            <span>{`Budget ${formatBytesCompact(budget.usedBytes)} / ${formatBytesCompact(budget.maxBytes)} (${budget.usagePercent}%)`}</span>
            <span>{`${budget.essentialCount} essential · ${budget.searchableCount} searchable`}</span>
          </div>
          <div className="h-1 w-full overflow-hidden rounded-full bg-muted">
            <div
              className="h-full rounded-full bg-foreground/60"
              style={{ width: `${Math.min(100, budget.usagePercent)}%` }}
            />
          </div>
        </div>
      ) : null}
      {reviewStatus !== null ? (
        <p
          className={
            reviewStatus.isError ? "text-2xs text-destructive" : "text-2xs text-muted-foreground"
          }
        >
          {reviewStatus.label}
        </p>
      ) : null}
      {view.facts.length === 0 ? (
        <p className="text-xs text-muted-foreground">{`${bot.name} has no memories yet.`}</p>
      ) : (
        <ul className="-mx-3 divide-y divide-border">
          {view.facts.map((fact) => (
            <BotMemoryFactRow key={fact.id} environmentId={environmentId} fact={fact} />
          ))}
        </ul>
      )}
      {view.counts.paused > 0 ? (
        <p className="text-xs text-muted-foreground">
          {view.counts.paused === 1 ? "1 paused memory" : `${view.counts.paused} paused memories`}
        </p>
      ) : null}
      <div className="-mx-3">
        <BotMemoryAddFact environmentId={environmentId} bots={[bot]} defaultBotId={bot.id} />
      </div>
    </>
  );
}

function BotInspectorServices({
  environmentId,
  bot,
  threadId,
}: {
  readonly environmentId: EnvironmentId;
  readonly bot: BotProfile;
  readonly threadId: ThreadId;
}) {
  const list = useEnvironmentQuery(
    botPlatformEnvironment.connectionsList({ environmentId, input: { botId: bot.id } }),
  ).data;
  const cards = useEnvironmentQuery(
    botPlatformEnvironment.signInList({ environmentId, input: { botId: bot.id } }),
  ).data;
  const liveCards = selectLiveBotSignInCards(cards?.cards ?? [], threadId);
  if (list === null || list.connections.length === 0) {
    return <p className="text-xs text-muted-foreground">{"No services added yet."}</p>;
  }
  return (
    <ul className="-mx-3 divide-y divide-border">
      {list.connections.map((connection) => (
        <BotServiceRow
          key={connection.id}
          environmentId={environmentId}
          connection={connection}
          switches={list.switches}
          bots={[bot]}
          liveCard={liveCards.find((card) => card.connectionId === connection.id) ?? null}
        />
      ))}
    </ul>
  );
}

function BotInspectorDecisions({
  environmentId,
  bot,
  targetThreadId,
}: {
  readonly environmentId: EnvironmentId;
  readonly bot: BotProfile;
  readonly targetThreadId: ThreadId;
}) {
  const decisionsQuery = useEnvironmentQuery(
    botPlatformEnvironment.decisionsList({
      environmentId,
      input: { botId: bot.id, limit: INSPECTOR_DECISIONS_LIMIT },
    }),
  );
  const policyQuery = useEnvironmentQuery(
    botPlatformEnvironment.autonomyGetPolicy({ environmentId, input: { botId: bot.id } }),
  );
  const decisions = decisionsQuery.data?.decisions ?? [];
  const { busyDecisionId, resolve } = useResolveBotDecision({
    environmentId,
    botId: bot.id,
    botName: bot.name,
    targetThreadId,
    decisions,
  });

  return (
    <BotDecisionQueue
      decisions={decisions}
      onResolve={(input) => void resolve(input)}
      busyDecisionId={busyDecisionId}
      showEmptyState
      {...(policyQuery.data !== null
        ? { protectedDomains: policyQuery.data.policy.protectedDomains }
        : {})}
    />
  );
}

function BotInspectorAutonomy({
  environmentId,
  bot,
}: {
  readonly environmentId: EnvironmentId;
  readonly bot: BotProfile;
}) {
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const [busyTriggerId, setBusyTriggerId] = useState<BotTriggerId | null>(null);
  const policyQuery = useEnvironmentQuery(
    botPlatformEnvironment.autonomyGetPolicy({ environmentId, input: { botId: bot.id } }),
  );
  const triggersQuery = useEnvironmentQuery(
    botPlatformEnvironment.triggersList({ environmentId, input: { botId: bot.id } }),
  );
  const workersQuery = useEnvironmentQuery(
    botPlatformEnvironment.workersList({ environmentId, input: { botId: bot.id } }),
  );
  const loopRunsQuery = useEnvironmentQuery(
    botPlatformEnvironment.loopRunsList({ environmentId, input: { botId: bot.id, limit: 20 } }),
  );
  const canSetPolicy = useAtomValue(
    botPlatformEnvironment.autonomySetPolicy.permissionAtom(environmentId),
  );
  const canCreateTrigger = useAtomValue(
    botPlatformEnvironment.triggersCreate.permissionAtom(environmentId),
  );
  const canUpdateTrigger = useAtomValue(
    botPlatformEnvironment.triggersUpdate.permissionAtom(environmentId),
  );
  const canDeleteTrigger = useAtomValue(
    botPlatformEnvironment.triggersDelete.permissionAtom(environmentId),
  );
  const canRunTrigger = useAtomValue(
    botPlatformEnvironment.triggersRunNow.permissionAtom(environmentId),
  );
  const setPolicy = useAtomCommand(botPlatformEnvironment.autonomySetPolicy);
  const createTrigger = useAtomCommand(botPlatformEnvironment.triggersCreate);
  const updateTrigger = useAtomCommand(botPlatformEnvironment.triggersUpdate);
  const deleteTrigger = useAtomCommand(botPlatformEnvironment.triggersDelete);
  const runTrigger = useAtomCommand(botPlatformEnvironment.triggersRunNow);

  const handleUpdatePolicy = async (input: BotAutonomyPolicySetInput) => {
    if (!canSetPolicy || saving) return;
    setSaving(true);
    await setPolicy({ environmentId, input });
    setSaving(false);
  };

  const handleCreateTrigger = async (input: BotTriggerCreateInput) => {
    if (!canCreateTrigger || saving) return null;
    setSaving(true);
    const result = await createTrigger({ environmentId, input });
    setSaving(false);
    if (result._tag !== "Success") return null;
    toastManager.add({
      type: "success",
      title: "Trigger created",
      description: input.name,
    });
    return { revealedWebhookKey: result.value.revealedWebhookKey ?? null };
  };

  const handleDeleteTrigger = async (trigger: BotTrigger) => {
    if (!canDeleteTrigger || saving) return;
    const confirmed = await (requestConfirmDialog(
      `Delete trigger "${trigger.name}"? This cannot be undone.`,
      { variant: "destructive" },
    ) ?? Promise.resolve(false));
    if (!confirmed) return;
    setSaving(true);
    await deleteTrigger({ environmentId, input: { triggerId: trigger.id } });
    setSaving(false);
  };

  const handleRotateWebhookKey = async (trigger: BotTrigger): Promise<string | null> => {
    if (!canUpdateTrigger || saving) return null;
    setSaving(true);
    const result = await updateTrigger({
      environmentId,
      input: { triggerId: trigger.id, rotateWebhookKey: true },
    });
    setSaving(false);
    if (result._tag !== "Success") return null;
    return result.value.revealedWebhookKey ?? null;
  };

  const handleToggleTrigger = async (trigger: BotTrigger) => {
    if (!canUpdateTrigger || saving) return;
    setSaving(true);
    await updateTrigger({
      environmentId,
      input: { triggerId: trigger.id, enabled: !trigger.enabled },
    });
    setSaving(false);
  };

  const handleRunTrigger = async (triggerId: BotTriggerId) => {
    if (!canRunTrigger || busyTriggerId !== null) return;
    setBusyTriggerId(triggerId);
    const result = await runTrigger({
      environmentId,
      input: { botId: bot.id, triggerId },
    });
    setBusyTriggerId(null);
    if (result._tag !== "Success") return;
    const status = result.value.run.status;
    if (status === "started") {
      toastManager.add({
        type: "info",
        title: "Routine started",
        description: `${bot.name} is running this trigger in its routine side session.`,
      });
    } else if (status === "skipped_noop") {
      toastManager.add({
        type: "info",
        title: "No action needed",
        description:
          result.value.run.summary ?? "Preflight check found no work (0 LLM tokens used).",
      });
    } else if (status === "failed") {
      toastManager.add({
        type: "error",
        title: "Routine failed",
        description: result.value.run.summary ?? "Trigger failed before starting.",
      });
    } else if (status === "skipped_cooldown") {
      toastManager.add({
        type: "info",
        title: "Trigger is cooling down",
        description: "Another routine run is in flight or cooling down.",
      });
    } else if (status === "skipped_budget") {
      toastManager.add({
        type: "warning",
        title: "Daily run cap reached",
        description: "Raise max runs per day to run more routines today.",
      });
    }
  };

  if (policyQuery.data === null) {
    return (
      <p className="text-xs text-muted-foreground">
        {policyQuery.isPending ? "Loading autonomy policy…" : "Autonomy policy unavailable."}
      </p>
    );
  }

  return (
    <BotAutonomyControls
      policy={policyQuery.data.policy}
      triggers={triggersQuery.data?.triggers ?? []}
      workers={workersQuery.data?.workers ?? []}
      loopRuns={loopRunsQuery.data?.runs ?? []}
      busyTriggerId={busyTriggerId}
      disabled={!canSetPolicy || saving}
      defaultExpanded={false}
      onUpdatePolicy={(input) => void handleUpdatePolicy(input)}
      {...(canCreateTrigger ? { onCreateTrigger: handleCreateTrigger } : {})}
      {...(canDeleteTrigger
        ? { onDeleteTrigger: (trigger) => void handleDeleteTrigger(trigger) }
        : {})}
      {...(canUpdateTrigger ? { onRotateWebhookKey: handleRotateWebhookKey } : {})}
      {...(canRunTrigger ? { onRunTrigger: (triggerId) => void handleRunTrigger(triggerId) } : {})}
      {...(canUpdateTrigger
        ? { onToggleTrigger: (trigger) => void handleToggleTrigger(trigger) }
        : {})}
      onOpenWorkerThread={(workerThreadId) =>
        void router.navigate({
          to: "/$environmentId/$threadId",
          params: { environmentId, threadId: workerThreadId },
        })
      }
    />
  );
}

export function BotInspectorPanel({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const { environmentId, threadId } = threadRef;
  const match = useBotSessionForThread(environmentId, threadId);
  if (match === null) {
    return (
      <p className="p-4 text-sm text-muted-foreground">This thread does not belong to a bot.</p>
    );
  }
  const { bot } = match;
  const activeThreadId =
    match.mainSessions.find((candidate) => candidate.endedAt === null)?.threadId ?? threadId;
  const settingsSearch = { machine: environmentId };
  return (
    <div className="flex h-full min-h-0 flex-col overflow-y-auto" data-slot="bot-inspector">
      <InspectorSection
        title={"Bot"}
        settingsLink={
          <Button
            size="micro"
            variant="ghost-muted"
            onClick={() => useRightPanelStore.getState().open(threadRef, "bot-cockpit")}
          >
            <LayoutDashboardIcon />
            Cockpit
          </Button>
        }
      >
        <BotInspectorIdentity environmentId={environmentId} bot={bot} />
      </InspectorSection>
      <InspectorSection title={"Approvals"}>
        <BotInspectorDecisions
          environmentId={environmentId}
          bot={bot}
          targetThreadId={activeThreadId}
        />
      </InspectorSection>
      <InspectorSection title={"Autonomy & loops"}>
        <BotInspectorAutonomy environmentId={environmentId} bot={bot} />
      </InspectorSection>
      <InspectorSection
        title={"Memory"}
        settingsLink={
          <Link to="/settings/memory" search={settingsSearch} className={SETTINGS_LINK_CLASS}>
            Manage
          </Link>
        }
      >
        <BotInspectorMemory environmentId={environmentId} bot={bot} />
      </InspectorSection>
      <InspectorSection title={"Playbooks"}>
        <BotInspectorPlaybooks key={bot.id} environmentId={environmentId} bot={bot} />
      </InspectorSection>
      <InspectorSection
        title={"Services"}
        settingsLink={
          <Link to="/settings/bot-services" search={settingsSearch} className={SETTINGS_LINK_CLASS}>
            Manage
          </Link>
        }
      >
        <BotInspectorServices environmentId={environmentId} bot={bot} threadId={threadId} />
      </InspectorSection>
      <InspectorSection title={"Sessions & history"}>
        <BotInspectorSessions environmentId={environmentId} bot={bot} threadId={threadId} />
      </InspectorSection>
      <InspectorSection title={"Permissions"}>
        <BotInspectorAppAccess environmentId={environmentId} bot={bot} />
      </InspectorSection>
    </div>
  );
}
