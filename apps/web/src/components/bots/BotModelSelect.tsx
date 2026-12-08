import type { EnvironmentId, ModelSelection, ServerProvider } from "@t3tools/contracts";
import { CheckIcon, ChevronsUpDownIcon } from "lucide-react";
import { useState } from "react";

import { useEnvironmentProviders } from "~/state/environments";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";

// Bots run on Pi, Claude Code, Antigravity, or enabled ACP harnesses (such as Devin); Codex stays opt-in elsewhere.
const BOT_ENGINE_DRIVERS: ReadonlySet<string> = new Set([
  "pi",
  "claudeAgent",
  "antigravity",
  "acpRegistry",
]);
const DRIVER_ORDER: ReadonlyArray<string> = ["pi", "claudeAgent", "antigravity", "acpRegistry"];
const DEFAULT_KEY = "default";

const isEligibleBotProvider = (provider: ServerProvider): boolean =>
  provider.enabled &&
  BOT_ENGINE_DRIVERS.has(provider.driver) &&
  provider.instanceId !== "devReplay";

const driverRank = (driver: string): number => {
  const index = DRIVER_ORDER.indexOf(driver);
  return index === -1 ? DRIVER_ORDER.length : index;
};

const pickPreferredModel = (provider: ServerProvider) => {
  const activeModels = provider.models.filter((model) => model.isLegacy !== true);
  if (provider.driver === "pi") {
    return (
      activeModels.find((model) => /deepseek/i.test(model.slug) || /deepseek/i.test(model.name)) ??
      activeModels[0]
    );
  }
  return activeModels[0];
};

export function resolveDefaultBotEngineLabel(
  providers: ReadonlyArray<ServerProvider>,
  fallback = "Default (Auto)",
): string {
  const ready = providers.filter(
    (provider) =>
      isEligibleBotProvider(provider) && provider.installed && provider.status !== "error",
  );
  for (const driver of DRIVER_ORDER) {
    const match = ready.find((provider) => provider.driver === driver);
    if (match === undefined) continue;
    const preferred = pickPreferredModel(match);
    const providerName = match.displayName ?? match.driver;
    return preferred !== undefined
      ? `Auto (${providerName} · ${preferred.name})`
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
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const providers = useEnvironmentProviders().get(environmentId) ?? [];
  const effectiveDefaultLabel = defaultLabel ?? resolveDefaultBotEngineLabel(providers);
  const sortedProviders = [...providers]
    .filter(isEligibleBotProvider)
    .toSorted(
      (a, b) =>
        driverRank(a.driver) - driverRank(b.driver) ||
        (a.displayName ?? a.driver).localeCompare(b.displayName ?? b.driver),
    );
  const groups = sortedProviders
    .map((provider) => {
      const providerName = provider.displayName ?? provider.driver;
      const items = provider.models
        .filter((model) => model.isLegacy !== true)
        .map((model) => ({
          selection: { instanceId: provider.instanceId, model: model.slug } as ModelSelection,
          label: `${providerName} · ${model.name}`,
          shortLabel: model.name,
          searchText: `${providerName} ${model.name} ${model.slug}`.toLowerCase(),
        }));
      return { instanceId: provider.instanceId, providerName, items };
    })
    .filter((group) => group.items.length > 0);
  const allOptions = groups.flatMap((group) => group.items);
  const labels = new Map(
    allOptions.map((option) => [selectionKey(option.selection), option.label]),
  );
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

  const trimmedQuery = query.trim().toLowerCase();
  const filteredGroups =
    trimmedQuery.length === 0
      ? groups
      : groups
          .map((group) => ({
            ...group,
            items: group.items.filter((item) => item.searchText.includes(trimmedQuery)),
          }))
          .filter((group) => group.items.length > 0);
  const showDefaultOption =
    trimmedQuery.length === 0 || effectiveDefaultLabel.toLowerCase().includes(trimmedQuery);

  const choose = (selection: ModelSelection | null) => {
    onChange(selection);
    setOpen(false);
    setQuery("");
  };

  return (
    <div className="flex flex-col gap-1">
      <Popover
        open={open}
        onOpenChange={(nextOpen) => {
          setOpen(nextOpen);
          if (!nextOpen) setQuery("");
        }}
      >
        <PopoverTrigger
          render={
            <Button
              type="button"
              variant="outline"
              size="sm"
              aria-label={ariaLabel}
              className="w-full justify-between"
            >
              <span className="truncate">{currentLabel}</span>
              <ChevronsUpDownIcon className="size-3.5 shrink-0 opacity-60" />
            </Button>
          }
        />
        <PopoverPopup align="start" side="bottom" width="lg" padding="compact">
          <div className="flex flex-col gap-1.5">
            {allOptions.length > 8 ? (
              <Input
                size="sm"
                placeholder={"Filter models (e.g. deepseek, neon, claude)..."}
                aria-label={"Filter models"}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            ) : null}
            <div className="flex max-h-64 flex-col gap-0.5 overflow-y-auto" role="listbox">
              {showDefaultOption ? (
                <button
                  type="button"
                  role="option"
                  aria-selected={currentKey === DEFAULT_KEY}
                  onClick={() => choose(null)}
                  className="flex w-full items-center justify-between gap-2 rounded-sm px-2 py-1 text-left text-xs transition-colors hover:bg-accent"
                >
                  <span className="truncate">{effectiveDefaultLabel}</span>
                  {currentKey === DEFAULT_KEY ? <CheckIcon className="size-3.5 shrink-0" /> : null}
                </button>
              ) : null}
              {filteredGroups.map((group) => (
                <div key={group.instanceId} className="mt-1 flex flex-col gap-0.5">
                  <span className="px-2 py-0.5 text-2xs font-medium text-muted-foreground">
                    {group.providerName}
                  </span>
                  {group.items.map((option) => {
                    const key = selectionKey(option.selection);
                    const selected = currentKey === key;
                    return (
                      <button
                        key={key}
                        type="button"
                        role="option"
                        aria-selected={selected}
                        onClick={() => choose(option.selection)}
                        className="flex w-full items-center justify-between gap-2 rounded-sm px-2 py-1 text-left text-xs transition-colors hover:bg-accent"
                      >
                        <span className="truncate">{option.shortLabel}</span>
                        {selected ? <CheckIcon className="size-3.5 shrink-0" /> : null}
                      </button>
                    );
                  })}
                </div>
              ))}
              {allOptions.length === 0 ? (
                <p className="px-2 py-1.5 text-xs text-muted-foreground">
                  {"No Pi, Claude, Antigravity, or ACP models enabled on this environment."}
                </p>
              ) : filteredGroups.length === 0 && !showDefaultOption ? (
                <p className="px-2 py-1.5 text-xs text-muted-foreground">{"No matching models."}</p>
              ) : null}
            </div>
          </div>
        </PopoverPopup>
      </Popover>
      {disabledProvider !== undefined ? (
        <p className="text-xs text-destructive">
          {`${disabledProvider.displayName ?? disabledProvider.driver} is disabled in Settings. Enable it or pick another engine.`}
        </p>
      ) : null}
    </div>
  );
}
