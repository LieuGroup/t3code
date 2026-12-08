import {
  DEFAULT_BOT_PROTECTED_DOMAINS,
  type BotAutonomyLevel,
  type BotAutonomyPolicy,
  type BotAutonomyPolicySetInput,
  type BotLoopRun,
  type BotLoopRunStatus,
  type BotTrackedWorker,
  type BotTrackedWorkerState,
  type BotTrigger,
  type BotTriggerCreateInput,
  type BotTriggerId,
  type BotTriggerKind,
  type ThreadId,
} from "@t3tools/contracts";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CopyIcon,
  KeyRoundIcon,
  LockIcon,
  PlayIcon,
  PlusIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import {
  NumberField,
  NumberFieldDecrement,
  NumberFieldGroup,
  NumberFieldIncrement,
  NumberFieldInput,
} from "../ui/number-field";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { Toggle, ToggleGroup } from "../ui/toggle-group";

const MAX_RUNS_PER_DAY_CAP = 500;
const MAX_PROTECTED_DOMAIN_CHARS = 64;
const MAX_VISIBLE_WORKERS = 6;
const expandedStateByBotId = new Map<string, boolean>();
const DEFAULT_PROTECTED_DOMAIN_SET = new Set(
  DEFAULT_BOT_PROTECTED_DOMAINS.map((domain) => domain.trim().toLowerCase()),
);

function stripInlineMarkdown(text: string): string {
  return text
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/^#+\s*/gm, "")
    .replace(/\s+/g, " ")
    .trim();
}

const LEVEL_OPTIONS: ReadonlyArray<{
  readonly value: BotAutonomyLevel;
  readonly label: string;
  readonly description: string;
}> = [
  {
    value: "co-build",
    label: "Co-Build",
    description: "Builds interactively with you and confirms structural or external changes.",
  },
  {
    value: "co-pilot",
    label: "Co-Pilot",
    description: "Runs recurring checks and proposes ranked actions as Decision Cards.",
  },
  {
    value: "autopilot",
    label: "Autopilot",
    description: "Runs auto-allowed action classes end-to-end inside daily caps and guardrails.",
  },
];

const WORKER_STATE_BADGES: Readonly<
  Record<
    BotTrackedWorkerState,
    {
      readonly label: string;
      readonly variant: "info" | "warning" | "success" | "error" | "secondary";
    }
  >
> = {
  running: { label: "Running", variant: "info" },
  waiting_approval: { label: "Waiting approval", variant: "warning" },
  completed: { label: "Completed", variant: "success" },
  failed: { label: "Failed", variant: "error" },
  cancelled: { label: "Cancelled", variant: "secondary" },
};

const LOOP_RUN_STATUS_BADGES: Readonly<
  Record<
    BotLoopRunStatus,
    {
      readonly label: string;
      readonly variant: "info" | "warning" | "success" | "error" | "secondary";
    }
  >
> = {
  started: { label: "Running", variant: "info" },
  completed: { label: "Done", variant: "success" },
  failed: { label: "Failed", variant: "error" },
  skipped_noop: { label: "No-op (0 tok)", variant: "secondary" },
  skipped_cooldown: { label: "Cooldown", variant: "secondary" },
  skipped_budget: { label: "Cap reached", variant: "warning" },
};

const isActiveWorker = (worker: BotTrackedWorker): boolean =>
  worker.state === "running" || worker.state === "waiting_approval";

export interface BotAutonomyControlsProps {
  readonly policy: BotAutonomyPolicy;
  readonly triggers: ReadonlyArray<BotTrigger>;
  readonly workers: ReadonlyArray<BotTrackedWorker>;
  readonly loopRuns?: ReadonlyArray<BotLoopRun>;
  readonly busyTriggerId?: BotTriggerId | null;
  readonly disabled?: boolean;
  readonly defaultExpanded?: boolean;
  readonly onUpdatePolicy: (input: BotAutonomyPolicySetInput) => void;
  readonly onCreateTrigger?: (
    input: BotTriggerCreateInput,
  ) => Promise<{ readonly revealedWebhookKey?: string | null } | null>;
  readonly onDeleteTrigger?: (trigger: BotTrigger) => void;
  readonly onRotateWebhookKey?: (trigger: BotTrigger) => Promise<string | null>;
  readonly onRunTrigger?: (triggerId: BotTriggerId) => void;
  readonly onToggleTrigger?: (trigger: BotTrigger) => void;
  readonly onOpenWorkerThread?: (workerThreadId: ThreadId) => void;
}

export function BotAutonomyControls({
  policy,
  triggers,
  workers,
  loopRuns = [],
  busyTriggerId = null,
  disabled = false,
  defaultExpanded = true,
  onUpdatePolicy,
  onCreateTrigger,
  onDeleteTrigger,
  onRotateWebhookKey,
  onRunTrigger,
  onToggleTrigger,
  onOpenWorkerThread,
}: BotAutonomyControlsProps) {
  const [expanded, setExpanded] = useState(
    () => expandedStateByBotId.get(policy.botId) ?? defaultExpanded,
  );
  const toggleExpanded = () => {
    setExpanded((current) => {
      const next = !current;
      expandedStateByBotId.set(policy.botId, next);
      return next;
    });
  };
  const [runsDraft, setRunsDraft] = useState<{
    readonly syncedFrom: number;
    readonly value: number | null;
  } | null>(null);
  const [domainDraft, setDomainDraft] = useState("");
  const [addingDomain, setAddingDomain] = useState(false);
  const [addingTrigger, setAddingTrigger] = useState(false);
  const [triggerName, setTriggerName] = useState("");
  const [triggerKind, setTriggerKind] =
    useState<Exclude<BotTriggerKind, "worker_milestone">>("interval");
  const [triggerEveryMinutes, setTriggerEveryMinutes] = useState("60");
  const [triggerTimeOfDay, setTriggerTimeOfDay] = useState("09:00");
  const [triggerPrompt, setTriggerPrompt] = useState("");
  const [triggerPreflight, setTriggerPreflight] = useState("");
  const [creatingTrigger, setCreatingTrigger] = useState(false);
  const [revealedWebhook, setRevealedWebhook] = useState<{
    readonly triggerName: string;
    readonly url: string;
  } | null>(null);
  const [copiedWebhook, setCopiedWebhook] = useState(false);

  const activeLevelOption =
    LEVEL_OPTIONS.find((option) => option.value === policy.level) ?? LEVEL_OPTIONS[0]!;
  const shownMaxRuns =
    runsDraft !== null && runsDraft.syncedFrom === policy.maxRunsPerDay
      ? runsDraft.value
      : policy.maxRunsPerDay;

  const enabledTriggersCount = triggers.filter((trigger) => trigger.enabled).length;
  const latestRunByTriggerId = new Map<BotTriggerId, BotLoopRun>();
  for (const run of loopRuns) {
    if (run.triggerId !== null && !latestRunByTriggerId.has(run.triggerId)) {
      latestRunByTriggerId.set(run.triggerId, run);
    }
  }
  const sortedWorkers = [...workers].sort((a, b) => {
    const activeDiff = Number(isActiveWorker(b)) - Number(isActiveWorker(a));
    if (activeDiff !== 0) return activeDiff;
    return b.updatedAt.localeCompare(a.updatedAt) || b.createdAt.localeCompare(a.createdAt);
  });
  const activeWorkers = sortedWorkers.filter(isActiveWorker);
  const visibleWorkers = sortedWorkers.slice(0, MAX_VISIBLE_WORKERS);

  const summaryParts = [
    activeLevelOption.label,
    `${policy.maxRunsPerDay}/day`,
    ...(enabledTriggersCount > 0
      ? [enabledTriggersCount === 1 ? "1 trigger" : `${enabledTriggersCount} triggers`]
      : []),
    ...(activeWorkers.length > 0
      ? [activeWorkers.length === 1 ? "1 worker" : `${activeWorkers.length} workers`]
      : []),
  ];

  const updatePolicy = (patch: Omit<BotAutonomyPolicySetInput, "botId">) => {
    if (disabled) return;
    onUpdatePolicy({ botId: policy.botId, ...patch });
  };

  const commitMaxRuns = (value: number | null) => {
    if (value === null) {
      setRunsDraft(null);
      return;
    }
    const clamped = Math.min(MAX_RUNS_PER_DAY_CAP, Math.max(1, Math.round(value)));
    setRunsDraft({ syncedFrom: policy.maxRunsPerDay, value: clamped });
    if (clamped !== policy.maxRunsPerDay) {
      updatePolicy({ maxRunsPerDay: clamped });
    }
  };

  const removeAutoAllowedClass = (actionClass: string) => {
    updatePolicy({
      autoAllowedClasses: policy.autoAllowedClasses.filter((entry) => entry !== actionClass),
    });
  };

  const removeProtectedDomain = (domain: string) => {
    updatePolicy({
      protectedDomains: policy.protectedDomains.filter((entry) => entry !== domain),
    });
  };

  const addProtectedDomain = () => {
    const normalized = domainDraft.trim().toLowerCase();
    if (normalized.length === 0) return;
    const alreadyPresent = policy.protectedDomains.some(
      (entry) => entry.trim().toLowerCase() === normalized,
    );
    setDomainDraft("");
    setAddingDomain(false);
    if (alreadyPresent) return;
    updatePolicy({
      protectedDomains: [...policy.protectedDomains, normalized],
    });
  };

  const describeTrigger = (trigger: BotTrigger): string => {
    switch (trigger.kind) {
      case "interval":
        return trigger.everyMinutes !== null ? `Every ${trigger.everyMinutes}m` : "Interval";
      case "fixed_time":
        return trigger.timeOfDay ? `Daily ${trigger.timeOfDay}` : "Schedule";
      case "webhook":
        return "Webhook";
      case "worker_milestone":
        return "Worker callback";
    }
  };

  const buildWebhookUrl = (key: string): string => {
    const origin = typeof window !== "undefined" ? window.location.origin : "";
    return `${origin}/bot/hooks/${key}`;
  };

  const resetTriggerForm = () => {
    setTriggerName("");
    setTriggerKind("interval");
    setTriggerEveryMinutes("60");
    setTriggerTimeOfDay("09:00");
    setTriggerPrompt("");
    setTriggerPreflight("");
    setAddingTrigger(false);
  };

  const submitCreateTrigger = async () => {
    if (onCreateTrigger === undefined || creatingTrigger) return;
    const name = triggerName.trim();
    const prompt = triggerPrompt.trim();
    if (name.length === 0 || prompt.length === 0) return;
    const everyMinutes = Number.parseInt(triggerEveryMinutes, 10);
    const preflight = triggerPreflight.trim();
    const input: BotTriggerCreateInput = {
      botId: policy.botId,
      name,
      kind: triggerKind,
      enabled: true,
      prompt,
      ...(preflight.length > 0 ? { preflightCommand: preflight } : {}),
      ...(triggerKind === "interval"
        ? { everyMinutes: Number.isFinite(everyMinutes) && everyMinutes >= 1 ? everyMinutes : 60 }
        : {}),
      ...(triggerKind === "fixed_time" ? { timeOfDay: triggerTimeOfDay.trim() || "09:00" } : {}),
    };
    setCreatingTrigger(true);
    const created = await onCreateTrigger(input);
    setCreatingTrigger(false);
    if (created === null) return;
    if (created.revealedWebhookKey) {
      setRevealedWebhook({
        triggerName: name,
        url: buildWebhookUrl(created.revealedWebhookKey),
      });
      setCopiedWebhook(false);
    }
    resetTriggerForm();
  };

  const copyRevealedWebhook = () => {
    if (revealedWebhook === null || typeof navigator === "undefined") return;
    void navigator.clipboard?.writeText(revealedWebhook.url).then(() => {
      setCopiedWebhook(true);
    });
  };

  return (
    <div className="flex flex-col gap-2.5" data-slot="bot-autonomy-controls">
      <button
        type="button"
        onClick={toggleExpanded}
        className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-1.5 py-1 text-left text-xs text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <span className="min-w-0 flex-1 truncate">{summaryParts.join(" · ")}</span>
        {expanded ? (
          <ChevronDownIcon className="size-3.5 shrink-0" />
        ) : (
          <ChevronRightIcon className="size-3.5 shrink-0" />
        )}
      </button>

      {expanded ? (
        <div className="flex flex-col gap-3.5 pt-0.5">
          <div className="flex flex-col gap-1.5">
            <ToggleGroup
              aria-label={"Autonomy level"}
              value={[policy.level]}
              disabled={disabled}
              onValueChange={(next) => {
                const selected = next[0];
                if (
                  selected === "co-build" ||
                  selected === "co-pilot" ||
                  selected === "autopilot"
                ) {
                  if (selected !== policy.level) updatePolicy({ level: selected });
                }
              }}
            >
              {LEVEL_OPTIONS.map((option) => (
                <Toggle key={option.value} value={option.value}>
                  {option.label}
                </Toggle>
              ))}
            </ToggleGroup>
            <p className="text-xs text-muted-foreground">{activeLevelOption.description}</p>
          </div>

          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs text-foreground">Max runs per day</span>
              <div className="w-28 shrink-0">
                <NumberField
                  size="sm"
                  min={1}
                  max={MAX_RUNS_PER_DAY_CAP}
                  step={1}
                  disabled={disabled}
                  value={shownMaxRuns}
                  onValueChange={(value) =>
                    setRunsDraft({ syncedFrom: policy.maxRunsPerDay, value })
                  }
                  onValueCommitted={commitMaxRuns}
                >
                  <NumberFieldGroup>
                    <NumberFieldDecrement aria-label={"Decrease max runs per day"} />
                    <NumberFieldInput
                      aria-label={"Max runs per day"}
                      onKeyDown={(event) => {
                        if (event.key !== "Enter") return;
                        const input = event.currentTarget;
                        input.blur();
                        input.focus();
                      }}
                    />
                    <NumberFieldIncrement aria-label={"Increase max runs per day"} />
                  </NumberFieldGroup>
                </NumberField>
              </div>
            </div>

            <div className="flex items-center justify-between gap-2">
              <span className="text-xs text-foreground">Require verification before shipping</span>
              <Switch
                size="sm"
                aria-label={"Require verification before shipping"}
                checked={policy.requireVerificationBeforeShip}
                disabled={disabled}
                onCheckedChange={(requireVerificationBeforeShip) =>
                  updatePolicy({ requireVerificationBeforeShip })
                }
              />
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-foreground">Auto-allowed actions</span>
              <span className="text-xs text-muted-foreground tabular-nums">
                {policy.autoAllowedClasses.length}
              </span>
            </div>
            {policy.autoAllowedClasses.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                None yet. Use Approve & auto-allow on a Decision Card to trust a class.
              </p>
            ) : (
              <div className="flex flex-wrap gap-1.5" data-slot="bot-auto-allowed-classes">
                {policy.autoAllowedClasses.map((actionClass) => (
                  <span
                    key={actionClass}
                    className="inline-flex max-w-full items-center gap-1 rounded-sm border border-border bg-secondary/60 py-0.5 ps-2 pe-1 text-xs text-secondary-foreground"
                  >
                    <span className="truncate font-mono text-2xs">{actionClass}</span>
                    {!disabled ? (
                      <Button
                        size="icon-tiny"
                        variant="ghost-muted"
                        aria-label={`Remove ${actionClass} from auto-allowed actions`}
                        onClick={() => removeAutoAllowedClass(actionClass)}
                      >
                        <XIcon />
                      </Button>
                    ) : null}
                  </span>
                ))}
              </div>
            )}
          </div>

          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1 text-xs font-medium text-foreground">
                <LockIcon className="size-3 text-muted-foreground" />
                Protected domains
              </span>
              {!disabled && !addingDomain ? (
                <Button size="micro" variant="ghost-muted" onClick={() => setAddingDomain(true)}>
                  <PlusIcon />
                  Add
                </Button>
              ) : null}
            </div>
            <p className="text-xs text-muted-foreground">
              Actions touching these domains always require manual approval.
            </p>
            <div className="flex flex-wrap gap-1.5" data-slot="bot-protected-domains">
              {policy.protectedDomains.map((domain) => {
                const isBaselineProtected = DEFAULT_PROTECTED_DOMAIN_SET.has(
                  domain.trim().toLowerCase(),
                );
                return (
                  <span
                    key={domain}
                    className={`inline-flex max-w-full items-center gap-1 rounded-sm border border-warning/32 bg-warning/8 py-0.5 ps-2 text-xs text-warning-foreground ${isBaselineProtected ? "pe-2" : "pe-1"}`}
                  >
                    {isBaselineProtected ? (
                      <LockIcon className="size-2.5 shrink-0 opacity-75" aria-hidden />
                    ) : null}
                    <span className="truncate font-mono text-2xs">{domain}</span>
                    {!disabled && !isBaselineProtected ? (
                      <Button
                        size="icon-tiny"
                        variant="ghost-muted"
                        aria-label={`Remove ${domain} from protected domains`}
                        onClick={() => removeProtectedDomain(domain)}
                      >
                        <XIcon />
                      </Button>
                    ) : null}
                  </span>
                );
              })}
            </div>
            {addingDomain && !disabled ? (
              <form
                className="flex items-center gap-1.5 pt-0.5"
                onSubmit={(event) => {
                  event.preventDefault();
                  addProtectedDomain();
                }}
              >
                <div className="min-w-0 flex-1">
                  <Input
                    size="compact"
                    autoFocus
                    maxLength={MAX_PROTECTED_DOMAIN_CHARS}
                    aria-label={"Protected domain"}
                    placeholder={"e.g. production, payments"}
                    value={domainDraft}
                    onChange={(event) => setDomainDraft(event.target.value)}
                  />
                </div>
                <Button size="xs" type="submit" disabled={domainDraft.trim().length === 0}>
                  Add
                </Button>
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => {
                    setDomainDraft("");
                    setAddingDomain(false);
                  }}
                >
                  Cancel
                </Button>
              </form>
            ) : null}
          </div>

          <div className="flex flex-col gap-1.5 border-t border-border pt-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-foreground">Triggers</span>
              <div className="flex items-center gap-1.5">
                <span className="text-xs text-muted-foreground tabular-nums">
                  {`${enabledTriggersCount}/${triggers.length} active`}
                </span>
                {onCreateTrigger !== undefined && !disabled && !addingTrigger ? (
                  <Button size="micro" variant="ghost-muted" onClick={() => setAddingTrigger(true)}>
                    <PlusIcon />
                    Add
                  </Button>
                ) : null}
              </div>
            </div>
            {revealedWebhook !== null ? (
              <div
                className="flex flex-col gap-1.5 rounded-md border border-border bg-muted/40 p-2 text-2xs"
                data-slot="bot-webhook-reveal"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-foreground">
                    {`Webhook URL for ${revealedWebhook.triggerName} (shown once)`}
                  </span>
                  <Button
                    size="icon-tiny"
                    variant="ghost-muted"
                    aria-label="Dismiss webhook URL"
                    onClick={() => setRevealedWebhook(null)}
                  >
                    <XIcon />
                  </Button>
                </div>
                <div className="flex items-center gap-1.5">
                  <code className="min-w-0 flex-1 truncate rounded bg-background px-1.5 py-1 font-mono text-2xs text-foreground">
                    {revealedWebhook.url}
                  </code>
                  <Button size="micro" variant="outline" onClick={copyRevealedWebhook}>
                    {copiedWebhook ? (
                      <CheckIcon className="size-3" />
                    ) : (
                      <CopyIcon className="size-3" />
                    )}
                    {copiedWebhook ? "Copied" : "Copy"}
                  </Button>
                </div>
              </div>
            ) : null}
            {addingTrigger && onCreateTrigger !== undefined && !disabled ? (
              <form
                className="flex flex-col gap-2 rounded-md border border-border bg-muted/20 p-2"
                data-slot="bot-trigger-create-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  void submitCreateTrigger();
                }}
              >
                <Input
                  size="compact"
                  autoFocus
                  aria-label="Trigger name"
                  placeholder="Trigger name (e.g. Morning PR check)"
                  value={triggerName}
                  onChange={(event) => setTriggerName(event.target.value)}
                />
                <ToggleGroup
                  aria-label="Trigger kind"
                  value={[triggerKind]}
                  onValueChange={(next) => {
                    const selected = next[0];
                    if (
                      selected === "interval" ||
                      selected === "fixed_time" ||
                      selected === "webhook"
                    ) {
                      setTriggerKind(selected);
                    }
                  }}
                >
                  <Toggle value="interval">Interval</Toggle>
                  <Toggle value="fixed_time">Daily</Toggle>
                  <Toggle value="webhook">Webhook</Toggle>
                </ToggleGroup>
                {triggerKind === "interval" ? (
                  <Input
                    size="compact"
                    type="number"
                    min={1}
                    aria-label="Every minutes"
                    placeholder="Every N minutes (e.g. 60)"
                    value={triggerEveryMinutes}
                    onChange={(event) => setTriggerEveryMinutes(event.target.value)}
                  />
                ) : triggerKind === "fixed_time" ? (
                  <Input
                    size="compact"
                    aria-label="Daily time UTC"
                    placeholder="UTC time HH:MM (e.g. 09:00)"
                    value={triggerTimeOfDay}
                    onChange={(event) => setTriggerTimeOfDay(event.target.value)}
                  />
                ) : (
                  <p className="text-2xs text-muted-foreground">
                    A secret POST endpoint will be generated and shown once after creation.
                  </p>
                )}
                <Textarea
                  rows={2}
                  aria-label="Trigger prompt"
                  placeholder="What should the bot check or do when triggered?"
                  value={triggerPrompt}
                  onChange={(event) => setTriggerPrompt(event.target.value)}
                />
                <div className="flex flex-col gap-0.5">
                  <Input
                    size="compact"
                    aria-label="Preflight command (optional)"
                    placeholder="Optional 0-token preflight shell command"
                    value={triggerPreflight}
                    onChange={(event) => setTriggerPreflight(event.target.value)}
                  />
                  <span className="text-2xs text-muted-foreground">
                    Exit 0 runs the routine; non-zero skips at 0 LLM tokens.
                  </span>
                </div>
                <div className="flex justify-end gap-1">
                  <Button size="xs" variant="ghost" type="button" onClick={resetTriggerForm}>
                    Cancel
                  </Button>
                  <Button
                    size="xs"
                    type="submit"
                    disabled={
                      creatingTrigger ||
                      triggerName.trim().length === 0 ||
                      triggerPrompt.trim().length === 0
                    }
                  >
                    {creatingTrigger ? "Creating…" : "Create"}
                  </Button>
                </div>
              </form>
            ) : null}
            {triggers.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                No scheduled or webhook triggers configured.
              </p>
            ) : (
              <ul className="flex flex-col gap-1.5" data-slot="bot-autonomy-triggers">
                {triggers.map((trigger) => {
                  const latestRun = latestRunByTriggerId.get(trigger.id);
                  const latestBadge =
                    latestRun !== undefined ? LOOP_RUN_STATUS_BADGES[latestRun.status] : null;
                  const scheduleLabel = trigger.preflightCommand
                    ? `${describeTrigger(trigger)} · 0-tok preflight`
                    : describeTrigger(trigger);
                  const isBusy = busyTriggerId === trigger.id;
                  const routineThreadId = latestRun?.workerThreadId ?? null;
                  const cleanSummary =
                    latestRun?.summary != null ? stripInlineMarkdown(latestRun.summary) : null;
                  return (
                    <li key={trigger.id} className="flex flex-col gap-1 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 flex-1 flex-col">
                          <span className="truncate text-foreground">{trigger.name}</span>
                          <span className="truncate text-2xs text-muted-foreground">
                            {scheduleLabel}
                          </span>
                          {trigger.preflightCommand ? (
                            <code className="truncate font-mono text-2xs text-muted-foreground/80">
                              {`$ ${trigger.preflightCommand}`}
                            </code>
                          ) : null}
                          {trigger.pausedReason !== null ? (
                            <span className="flex flex-col items-start gap-0.5">
                              <Badge variant="error" size="sm">
                                {`Auto-paused · ${trigger.consecutiveFailures} failures`}
                              </Badge>
                              <span className="text-2xs break-words text-destructive-foreground">
                                {trigger.pausedReason}
                              </span>
                            </span>
                          ) : trigger.enabled && trigger.consecutiveFailures > 0 ? (
                            <Badge variant="warning" size="sm">
                              {trigger.consecutiveFailures === 1
                                ? "1 consecutive failure"
                                : `${trigger.consecutiveFailures} consecutive failures`}
                            </Badge>
                          ) : null}
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                          {trigger.kind === "webhook" && onRotateWebhookKey !== undefined ? (
                            <Button
                              size="icon-tiny"
                              variant="ghost-muted"
                              disabled={disabled}
                              aria-label={`Rotate webhook URL for ${trigger.name}`}
                              onClick={() => {
                                void onRotateWebhookKey(trigger).then((key) => {
                                  if (key) {
                                    setRevealedWebhook({
                                      triggerName: trigger.name,
                                      url: buildWebhookUrl(key),
                                    });
                                    setCopiedWebhook(false);
                                  }
                                });
                              }}
                            >
                              <KeyRoundIcon className="size-3" />
                            </Button>
                          ) : null}
                          {onRunTrigger !== undefined ? (
                            <Button
                              size="micro"
                              variant="ghost-muted"
                              disabled={disabled || busyTriggerId !== null}
                              aria-label={`Run ${trigger.name} now`}
                              onClick={() => onRunTrigger(trigger.id)}
                            >
                              <PlayIcon className="size-2.5" />
                              {isBusy ? "Running…" : "Run"}
                            </Button>
                          ) : null}
                          {onToggleTrigger !== undefined ? (
                            <button
                              type="button"
                              disabled={disabled}
                              aria-label={
                                trigger.enabled ? `Pause ${trigger.name}` : `Enable ${trigger.name}`
                              }
                              onClick={() => onToggleTrigger(trigger)}
                              className="cursor-pointer rounded-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset disabled:cursor-not-allowed disabled:opacity-50"
                            >
                              <Badge variant={trigger.enabled ? "success" : "secondary"} size="sm">
                                {trigger.enabled ? "On" : "Paused"}
                              </Badge>
                            </button>
                          ) : (
                            <Badge variant={trigger.enabled ? "success" : "secondary"} size="sm">
                              {trigger.enabled ? "On" : "Paused"}
                            </Badge>
                          )}
                          {onDeleteTrigger !== undefined && !disabled ? (
                            <Button
                              size="icon-tiny"
                              variant="ghost-muted"
                              aria-label={`Delete ${trigger.name}`}
                              onClick={() => onDeleteTrigger(trigger)}
                            >
                              <Trash2Icon className="size-3" />
                            </Button>
                          ) : null}
                        </div>
                      </div>
                      {latestRun !== undefined && latestBadge !== null ? (
                        <div className="flex items-center justify-between gap-2 ps-1 text-2xs text-muted-foreground">
                          {routineThreadId !== null && onOpenWorkerThread !== undefined ? (
                            <button
                              type="button"
                              onClick={() => onOpenWorkerThread(routineThreadId)}
                              className="min-w-0 flex-1 cursor-pointer truncate text-left hover:text-foreground hover:underline"
                            >
                              {cleanSummary ?? "Open routine worker session"}
                            </button>
                          ) : (
                            <span className="min-w-0 flex-1 truncate">
                              {cleanSummary ?? "Last run"}
                            </span>
                          )}
                          <Badge variant={latestBadge.variant} size="sm">
                            {latestBadge.label}
                          </Badge>
                        </div>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          <div className="flex flex-col gap-1.5 border-t border-border pt-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-foreground">Workers</span>
              <span className="text-xs text-muted-foreground tabular-nums">
                {`${activeWorkers.length} active`}
              </span>
            </div>
            {visibleWorkers.length === 0 ? (
              <p className="text-xs text-muted-foreground">No active workers.</p>
            ) : (
              <ul className="flex flex-col gap-1" data-slot="bot-autonomy-workers">
                {visibleWorkers.map((worker) => {
                  const badge = WORKER_STATE_BADGES[worker.state];
                  const body = (
                    <>
                      <div className="flex min-w-0 flex-1 flex-col text-left">
                        <span className="truncate text-foreground">{worker.purpose}</span>
                        {worker.lastSummary ? (
                          <span className="truncate text-2xs text-muted-foreground">
                            {stripInlineMarkdown(worker.lastSummary)}
                          </span>
                        ) : null}
                      </div>
                      <Badge variant={badge.variant} size="sm">
                        {badge.label}
                      </Badge>
                    </>
                  );
                  return (
                    <li key={worker.workerThreadId} className="text-xs">
                      {onOpenWorkerThread !== undefined ? (
                        <button
                          type="button"
                          onClick={() => onOpenWorkerThread(worker.workerThreadId)}
                          className="flex w-full items-start justify-between gap-2 rounded-md px-1.5 py-1 transition-colors hover:bg-accent/50"
                        >
                          {body}
                        </button>
                      ) : (
                        <div className="flex items-start justify-between gap-2 py-0.5">{body}</div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
