import type { BotProfile, EnvironmentId } from "@t3tools/contracts";
import { useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { botPlatformEnvironment } from "../../state/botPlatform";
import { useEnvironmentQuery } from "../../state/query";
import { BotPlaybooksPanel } from "./BotPlaybooksPanel";

/**
 * A bot's playbooks as one inspector section: the header owns the "New playbook" button and the
 * panel below lists, reads, edits, and deletes them inside its own card.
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
    <View className="gap-3">
      <View className="flex-row items-center justify-between gap-3">
        <Text className="px-1 font-t3-bold text-sm text-foreground">{"Playbooks"}</Text>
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
      </View>
      <BotPlaybooksPanel
        environmentId={props.environmentId}
        bot={props.bot}
        creating={creating}
        onCreatingChange={setCreating}
      />
    </View>
  );
}
