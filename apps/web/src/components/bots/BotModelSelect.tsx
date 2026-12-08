import type { EnvironmentId, ModelSelection, ServerProvider } from "@t3tools/contracts";

import { useEnvironmentProviders } from "~/state/environments";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";

// Bots run on Claude Code, Antigravity, Pi, or enabled ACP harnesses (such as Devin); Codex stays opt-in elsewhere.
const BOT_ENGINE_DRIVERS: ReadonlySet<string> = new Set([
  "claudeAgent",
  "antigravity",
  "pi",
  "acpRegistry",
]);
const DEFAULT_KEY = "default";

const isEligibleBotProvider = (provider: ServerProvider): boolean =>
  provider.enabled &&
  BOT_ENGINE_DRIVERS.has(provider.driver) &&
  provider.instanceId !== "devReplay";

export function resolveDefaultBotEngineLabel(
  providers: ReadonlyArray<ServerProvider>,
  fallback = "Default (Auto)",
): string {
  const ready = providers.filter(
    (provider) =>
      isEligibleBotProvider(provider) && provider.installed && provider.status !== "error",
  );
  const preferredDriverOrder = ["pi", "claudeAgent", "antigravity", "acpRegistry"];
  for (const driver of preferredDriverOrder) {
    const match = ready.find((provider) => provider.driver === driver);
    if (match === undefined) continue;
    const firstModel = match.models.find((model) => model.isLegacy !== true);
    const providerName = match.displayName ?? match.driver;
    return firstModel !== undefined
      ? `Auto (${providerName} · ${firstModel.name})`
      : `Auto (${providerName})`;
  }
  return fallback;
}

const selectionKey = (selection: ModelSelection | null) =>
  selection === null ? DEFAULT_KEY : `${selection.instanceId}\u0000${selection.model}`;

export function BotModelSelect({
  environmentId,
  value,
  onChange,
  defaultLabel,
  ariaLabel,
}: {
  readonly environmentId: EnvironmentId;
  readonly value: ModelSelection | null;
  readonly onChange: (selection: ModelSelection | null) => void;
  /** Label shown when no explicit model is selected; defaults to an auto-detected ready provider. */
  readonly defaultLabel?: string;
  readonly ariaLabel: string;
}) {
  const providers = useEnvironmentProviders().get(environmentId) ?? [];
  const effectiveDefaultLabel = defaultLabel ?? resolveDefaultBotEngineLabel(providers);
  const options = providers.filter(isEligibleBotProvider).flatMap((provider) =>
    provider.models
      .filter((model) => model.isLegacy !== true)
      .map((model) => ({
        selection: { instanceId: provider.instanceId, model: model.slug } as ModelSelection,
        label: `${provider.displayName ?? provider.driver} · ${model.name}`,
      })),
  );
  const labels = new Map(options.map((option) => [selectionKey(option.selection), option.label]));
  const currentKey = selectionKey(value);
  const disabledProvider =
    value === null
      ? undefined
      : providers.find(
          (provider) => provider.instanceId === value.instanceId && provider.enabled !== true,
        );
  const currentLabel =
    currentKey === DEFAULT_KEY
      ? effectiveDefaultLabel
      : (labels.get(currentKey) ??
        (value === null
          ? effectiveDefaultLabel
          : disabledProvider !== undefined
            ? `${value.model} (engine disabled)`
            : value.model));

  return (
    <div className="flex flex-col gap-1">
      <Select
        value={currentKey}
        onValueChange={(key) => {
          if (key === DEFAULT_KEY) return onChange(null);
          const match = options.find((option) => selectionKey(option.selection) === key);
          if (match) onChange(match.selection);
        }}
      >
        <SelectTrigger size="sm" aria-label={ariaLabel}>
          <SelectValue>{() => currentLabel}</SelectValue>
        </SelectTrigger>
        <SelectPopup alignItemWithTrigger={false}>
          <SelectItem value={DEFAULT_KEY}>{effectiveDefaultLabel}</SelectItem>
          {options.map((option) => (
            <SelectItem key={selectionKey(option.selection)} value={selectionKey(option.selection)}>
              {option.label}
            </SelectItem>
          ))}
          {options.length === 0 ? (
            <SelectItem value="none" disabled>
              {"No Claude, Antigravity, Pi, or ACP models enabled on this environment"}
            </SelectItem>
          ) : null}
        </SelectPopup>
      </Select>
      {disabledProvider !== undefined ? (
        <p className="text-xs text-destructive">
          {`${disabledProvider.displayName ?? disabledProvider.driver} is disabled in Settings. Enable it or pick another engine.`}
        </p>
      ) : null}
    </div>
  );
}
