import { useAtomValue } from "@effect/atom-react";
import {
  normalizeBotAppAccess,
  type BotAppAccess,
  type BotAppAccessLevel,
  type BotProfile,
  type EnvironmentId,
} from "@t3tools/contracts";

import { botPlatformEnvironment } from "~/state/botPlatform";
import { useAtomCommand } from "~/state/use-atom-command";
import { Switch } from "../ui/switch";
import { Toggle, ToggleGroup } from "../ui/toggle-group";

const LEVEL_OPTIONS: ReadonlyArray<{
  readonly value: BotAppAccessLevel;
  readonly label: string;
}> = [
  { value: "off", label: "Off" },
  { value: "read", label: "Read" },
  { value: "work", label: "Full access" },
];

export function describeAppAccessSummary(bot: BotProfile): string {
  const access = normalizeBotAppAccess(bot.appAccess);
  const base =
    access.level === "off" ? "Isolated" : access.level === "read" ? "Read-only" : "Full access";
  if (access.level === "off") return base;
  const extras = [access.browser ? "Browser" : null, access.device ? "Device" : null].filter(
    (item): item is string => item !== null,
  );
  return extras.length === 0 ? base : `${base} · ${extras.join(", ")}`;
}

export function BotAppAccessControls({
  environmentId,
  bot,
}: {
  readonly environmentId: EnvironmentId;
  readonly bot: BotProfile;
}) {
  const access = normalizeBotAppAccess(bot.appAccess);
  const canUpdateBot = useAtomValue(
    botPlatformEnvironment.botsUpdate.permissionAtom(environmentId),
  );
  const updateBot = useAtomCommand(botPlatformEnvironment.botsUpdate);

  const saveAccess = (next: BotAppAccess) => {
    if (!canUpdateBot) return;
    void updateBot({
      environmentId,
      input: { botId: bot.id, appAccess: normalizeBotAppAccess(next) },
    });
  };

  return (
    <div className="flex flex-col gap-2" data-slot="bot-app-access-controls">
      <div className="flex flex-col gap-1.5">
        <span className="text-xs font-medium text-foreground">App access</span>
        <ToggleGroup
          aria-label={"App access"}
          value={[access.level]}
          disabled={!canUpdateBot}
          onValueChange={(next) => {
            const selected = next[0];
            if (selected === "off" || selected === "read" || selected === "work") {
              if (selected !== access.level) saveAccess({ ...access, level: selected });
            }
          }}
        >
          {LEVEL_OPTIONS.map((option) => (
            <Toggle key={option.value} value={option.value}>
              {option.label}
            </Toggle>
          ))}
        </ToggleGroup>
        <p className="text-xs text-muted-foreground">
          {access.level === "off"
            ? "Isolated to this bot's own workspace."
            : access.level === "read"
              ? "Can inspect your projects and active threads."
              : "Can inspect and drive projects, threads, worktrees, and schedules."}
        </p>
      </div>

      {access.level !== "off" ? (
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-foreground">Browser (preview)</span>
            <Switch
              size="sm"
              aria-label={"Allow browser preview access"}
              checked={access.browser}
              disabled={!canUpdateBot}
              onCheckedChange={(browser) => saveAccess({ ...access, browser })}
            />
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-foreground">Device</span>
            <Switch
              size="sm"
              aria-label={"Allow device access"}
              checked={access.device}
              disabled={!canUpdateBot}
              onCheckedChange={(device) => saveAccess({ ...access, device })}
            />
          </div>
        </div>
      ) : null}
    </div>
  );
}
