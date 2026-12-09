import {
  normalizeBotAppAccess,
  type BotAppAccess,
  type BotAppAccessLevel,
  type BotProfile,
  type EnvironmentId,
} from "@t3tools/contracts";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { ListToggleRow } from "../../components/ui/ListToggleRow";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { botPlatformEnvironment } from "../../state/botPlatform";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "../settings/components/SettingsSection";

const COMMAND_OPTIONS = { reportFailure: false } as const;

const LEVEL_OPTIONS: ReadonlyArray<{
  readonly value: BotAppAccessLevel;
  readonly label: string;
}> = [
  { value: "off", label: "Off" },
  { value: "read", label: "Read" },
  { value: "work", label: "Full access" },
];

export function BotAppAccessSection(props: {
  readonly environmentId: EnvironmentId;
  readonly bot: BotProfile;
}) {
  const { environmentId, bot } = props;
  const access = normalizeBotAppAccess(bot.appAccess);
  const updateBot = useAtomCommand(botPlatformEnvironment.botsUpdate, COMMAND_OPTIONS);

  const saveAccess = (next: BotAppAccess) => {
    void updateBot({
      environmentId,
      input: { botId: bot.id, appAccess: normalizeBotAppAccess(next) },
    });
  };

  return (
    <View className="gap-3">
      <View className="gap-2">
        <Text className="px-1 font-t3-medium text-xs text-foreground-muted">{"App access"}</Text>
        <SegmentedControl
          size="compact"
          options={LEVEL_OPTIONS}
          selected={access.level}
          onSelect={(level) => {
            if (level !== access.level) saveAccess({ ...access, level });
          }}
        />
        <Text className="px-1 text-xs text-foreground-muted">
          {access.level === "off"
            ? "Isolated to this bot's own workspace."
            : access.level === "read"
              ? "Can inspect your T3 Code projects and active threads."
              : "Can inspect and drive T3 Code threads, tasks, worktrees, and schedules."}
        </Text>
      </View>
      {access.level !== "off" ? (
        <SettingsSection>
          <ListToggleRow
            label={"Browser (preview)"}
            value={access.browser}
            onValueChange={(browser) => saveAccess({ ...access, browser })}
          />
          <View className="border-t border-border-subtle">
            <ListToggleRow
              label={"Device"}
              value={access.device}
              onValueChange={(device) => saveAccess({ ...access, device })}
            />
          </View>
        </SettingsSection>
      ) : null}
    </View>
  );
}
