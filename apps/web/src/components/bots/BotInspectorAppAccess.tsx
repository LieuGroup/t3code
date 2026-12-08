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
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { BotInspectorSection } from "./BotInspectorSection";

const LEVEL_OPTIONS: ReadonlyArray<{
  readonly value: BotAppAccessLevel;
  readonly label: string;
}> = [
  { value: "work", label: "Work" },
  { value: "read", label: "Read" },
  { value: "off", label: "Off" },
];

export function BotInspectorAppAccess({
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

  const summary =
    access.level === "off"
      ? "Isolated to bot workspace"
      : access.level === "read"
        ? "Read-only across all projects"
        : "Full access across all projects";
  const extras =
    access.level === "off"
      ? []
      : [access.browser ? "Browser" : null, access.device ? "Device" : null].filter(
          (item): item is string => item !== null,
        );

  return (
    <BotInspectorSection
      title={"Permissions"}
      summary={extras.length === 0 ? summary : `${summary} · ${extras.join(", ")}`}
    >
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center gap-1">
          {LEVEL_OPTIONS.map((option) => (
            <Button
              key={option.value}
              size="xs"
              variant={access.level === option.value ? "secondary" : "outline"}
              disabled={!canUpdateBot}
              onClick={() => saveAccess({ ...access, level: option.value })}
            >
              {option.label}
            </Button>
          ))}
        </div>
        <p className="text-xs text-muted-foreground">
          {access.level === "off"
            ? "Isolated to this bot's own workspace."
            : access.level === "read"
              ? "Can inspect your T3 Code projects and active threads."
              : "Can inspect and drive T3 Code threads, tasks, worktrees, and schedules."}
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
    </BotInspectorSection>
  );
}
