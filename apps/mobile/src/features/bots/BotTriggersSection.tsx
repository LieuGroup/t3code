import type { BotAutonomyPolicy, BotTrigger, BotTriggerId } from "@t3tools/contracts";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { NumberField } from "../../components/ui/NumberField";
import { ThemedSwitch } from "../../components/ui/ThemedSwitch";
import { SettingsSection } from "../settings/components/SettingsSection";

const MAX_RUNS_PER_DAY_CAP = 500;

function describeTrigger(trigger: BotTrigger): string {
  switch (trigger.kind) {
    case "interval":
      return trigger.everyMinutes === null ? "Interval" : `Every ${trigger.everyMinutes}m`;
    case "fixed_time":
      return trigger.timeOfDay === null ? "Schedule" : `Daily ${trigger.timeOfDay}`;
    case "webhook":
      return "Webhook";
    case "worker_milestone":
      return "Worker callback";
  }
}

function TriggerBadge(props: { readonly label: string; readonly tone: "danger" | "warning" }) {
  return (
    <View
      className={`self-start rounded-full px-2 py-0.5 ${
        props.tone === "danger" ? "bg-danger/15" : "bg-warning/20"
      }`}
    >
      <Text
        className={`font-t3-medium text-2xs ${
          props.tone === "danger" ? "text-danger-foreground" : "text-warning-foreground"
        }`}
      >
        {props.label}
      </Text>
    </View>
  );
}

/** The loops a bot runs on its own, each with a pause switch and a way to run it now. */
export function BotTriggersSection(props: {
  readonly policy: BotAutonomyPolicy;
  readonly triggers: ReadonlyArray<BotTrigger>;
  readonly busyTriggerId: BotTriggerId | null;
  readonly togglingTriggerId: BotTriggerId | null;
  readonly canRun: boolean;
  readonly canToggle: boolean;
  readonly onRunNow: (triggerId: BotTriggerId) => void;
  readonly onToggle: (triggerId: BotTriggerId, enabled: boolean) => void;
  readonly onSetMaxRunsPerDay: (value: number) => void;
}) {
  return (
    <View className="gap-3">
      {props.triggers.length === 0 ? (
        <Text className="px-1 text-sm text-foreground-muted">{"No schedules yet."}</Text>
      ) : (
        <SettingsSection>
          {props.triggers.map((trigger, index) => (
            <View
              key={trigger.id}
              className={`gap-2 px-4 py-3 ${index > 0 ? "border-t border-border-subtle" : ""}`}
            >
              <View className="flex-row items-start gap-3">
                <View className="min-w-0 flex-1 gap-0.5">
                  <Text className="font-t3-medium text-sm text-foreground" numberOfLines={1}>
                    {trigger.name}
                  </Text>
                  <Text className="text-xs text-foreground-muted" numberOfLines={1}>
                    {describeTrigger(trigger)}
                  </Text>
                  {trigger.preflightCommand ? (
                    <Text className="font-mono text-2xs text-foreground-muted" numberOfLines={1}>
                      {`$ ${trigger.preflightCommand}`}
                    </Text>
                  ) : null}
                  {trigger.pausedReason !== null ? (
                    <View className="gap-1 pt-0.5">
                      <TriggerBadge
                        tone="danger"
                        label={`Auto-paused · ${trigger.consecutiveFailures} ${
                          trigger.consecutiveFailures === 1 ? "failure" : "failures"
                        }`}
                      />
                      <Text className="text-2xs text-danger-foreground">
                        {trigger.pausedReason}
                      </Text>
                    </View>
                  ) : trigger.enabled && trigger.consecutiveFailures > 0 ? (
                    <View className="pt-0.5">
                      <TriggerBadge
                        tone="warning"
                        label={
                          trigger.consecutiveFailures === 1
                            ? "1 consecutive failure"
                            : `${trigger.consecutiveFailures} consecutive failures`
                        }
                      />
                    </View>
                  ) : null}
                </View>
                <ThemedSwitch
                  accessibilityLabel={
                    trigger.enabled ? `Pause ${trigger.name}` : `Enable ${trigger.name}`
                  }
                  value={trigger.enabled}
                  disabled={!props.canToggle || props.togglingTriggerId !== null}
                  onValueChange={(enabled) => props.onToggle(trigger.id, enabled)}
                />
              </View>
              {props.canRun ? (
                <Button
                  label={"Run now"}
                  tone="secondary"
                  size="compact"
                  loading={props.busyTriggerId === trigger.id}
                  disabled={props.busyTriggerId !== null}
                  onPress={() => props.onRunNow(trigger.id)}
                />
              ) : null}
            </View>
          ))}
        </SettingsSection>
      )}
      {props.triggers.length === 0 ? null : (
        <SettingsSection>
          <View className="flex-row items-center justify-between gap-3 px-4 py-3">
            <Text className="text-sm text-foreground">{"Daily run cap"}</Text>
            <NumberField
              label={"Daily run cap"}
              min={1}
              max={MAX_RUNS_PER_DAY_CAP}
              value={props.policy.maxRunsPerDay}
              onValueChange={props.onSetMaxRunsPerDay}
            />
          </View>
        </SettingsSection>
      )}
    </View>
  );
}
