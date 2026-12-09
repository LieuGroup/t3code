import type { BotProfile, EnvironmentId } from "@t3tools/contracts";
import { useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { botPlatformEnvironment } from "../../state/botPlatform";
import { useEnvironmentQuery } from "../../state/query";
import { SettingsSection } from "../settings/components/SettingsSection";
import { BotPlaybooksPanel } from "./BotPlaybooksPanel";

/**
 * A bot's playbooks as a settings section: how many it keeps, a button to write another, and the
 * panel that lists, reads, edits, and deletes them.
 */
export function BotPlaybooksSection(props: {
  readonly environmentId: EnvironmentId;
  readonly bot: BotProfile;
}) {
  const [creating, setCreating] = useState(false);
  const list = useEnvironmentQuery(
    botPlatformEnvironment.playbooksList({
      environmentId: props.environmentId,
      input: { botId: props.bot.id },
    }),
  );
  const count = list.data?.playbooks.length ?? null;
  return (
    <SettingsSection
      title={"Playbooks"}
      trailing={
        <View className="flex-row items-center gap-2">
          {count === null ? null : <Text className="text-xs text-foreground-muted">{count}</Text>}
          <Button
            label={"New playbook"}
            icon="plus"
            tone="text"
            size="compact"
            onPress={() => setCreating(true)}
          />
        </View>
      }
    >
      <View className="p-4">
        <BotPlaybooksPanel
          environmentId={props.environmentId}
          bot={props.bot}
          creating={creating}
          onCreatingChange={setCreating}
        />
      </View>
    </SettingsSection>
  );
}
