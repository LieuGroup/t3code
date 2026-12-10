import {
  DEFAULT_BOT_PROTECTED_DOMAINS,
  type BotAutonomyLevel,
  type BotAutonomyPolicy,
} from "@t3tools/contracts";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";

const MAX_PROTECTED_DOMAIN_CHARS = 64;
const BASELINE_PROTECTED_DOMAINS = new Set(
  DEFAULT_BOT_PROTECTED_DOMAINS.map((domain) => domain.trim().toLowerCase()),
);

const APPROVAL_OPTIONS: ReadonlyArray<{
  readonly value: "autonomous" | "ask-first";
  readonly label: string;
  readonly detail: string;
}> = [
  {
    value: "autonomous",
    label: "Autonomous",
    detail: "Acts within guardrails; asks before protected or external side effects.",
  },
  {
    value: "ask-first",
    label: "Ask first",
    detail: "Asks for confirmation before structural or external changes.",
  },
];

/**
 * A bot's operating posture: how much it does alone, which classes it may repeat without asking,
 * and the domains that always ask first.
 */
export function BotAutonomySection(props: {
  readonly policy: BotAutonomyPolicy;
  /** Trims the helper copy, so the Bot tab stays short on a phone. */
  readonly compact?: boolean;
  readonly onSetLevel: (level: BotAutonomyLevel) => void;
  readonly onRemoveAutoAllowedClass: (actionClass: string) => void;
  readonly onRemoveProtectedDomain: (domain: string) => void;
  readonly onAddProtectedDomain: (domain: string) => void;
}) {
  const [addingDomain, setAddingDomain] = useState(false);
  const [domainDraft, setDomainDraft] = useState("");
  const approvalMode = props.policy.level === "autopilot" ? "autonomous" : "ask-first";
  const selected = APPROVAL_OPTIONS.find((option) => option.value === approvalMode)!;
  const addDomain = () => {
    const normalized = domainDraft.trim().toLowerCase();
    if (normalized.length === 0) return;
    setDomainDraft("");
    setAddingDomain(false);
    if (props.policy.protectedDomains.some((entry) => entry.trim().toLowerCase() === normalized)) {
      return;
    }
    props.onAddProtectedDomain(normalized);
  };
  return (
    <View className="gap-4">
      <View className="gap-2">
        <Text className="px-1 font-t3-medium text-xs text-foreground-muted">{"Approvals"}</Text>
        <View className="flex-row gap-2">
          {APPROVAL_OPTIONS.map((option) => (
            <View key={option.value} className="flex-1">
              <Button
                label={option.label}
                tone={approvalMode === option.value ? "primary" : "secondary"}
                size="compact"
                onPress={() => {
                  if (option.value === "autonomous" && props.policy.level !== "autopilot") {
                    props.onSetLevel("autopilot");
                  } else if (option.value === "ask-first" && props.policy.level === "autopilot") {
                    props.onSetLevel("co-build");
                  }
                }}
                fullWidth
              />
            </View>
          ))}
        </View>
        {props.compact === true ? null : (
          <Text className="px-1 text-xs text-foreground-muted">{selected.detail}</Text>
        )}
      </View>
      <View className="gap-2">
        <View className="flex-row items-center justify-between gap-2 px-1">
          <Text className="font-t3-medium text-xs text-foreground-muted">
            {"Protected domains"}
          </Text>
          {addingDomain ? null : (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={"Add protected domain"}
              onPress={() => setAddingDomain(true)}
              className="flex-row items-center gap-1 rounded-full px-2 py-1 active:opacity-70"
            >
              <SymbolView
                name="plus"
                size={10}
                tintColorClassName="accent-foreground-muted"
                type="monochrome"
              />
              <Text className="font-t3-medium text-xs text-foreground-muted">{"Add"}</Text>
            </Pressable>
          )}
        </View>
        <View className="flex-row flex-wrap gap-2">
          {props.policy.protectedDomains.map((domain) => {
            const baseline = BASELINE_PROTECTED_DOMAINS.has(domain.trim().toLowerCase());
            return (
              <View
                key={domain}
                className="flex-row items-center gap-1.5 rounded-full border border-warning-border bg-warning px-3 py-1.5"
              >
                {baseline ? (
                  <SymbolView
                    name={{ ios: "lock.fill", android: "lock" }}
                    size={10}
                    tintColorClassName="accent-warning-foreground"
                    type="monochrome"
                  />
                ) : null}
                <Text className="text-xs text-warning-foreground">{domain}</Text>
                {baseline ? null : (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`Remove ${domain} from protected domains`}
                    onPress={() => props.onRemoveProtectedDomain(domain)}
                    className="active:opacity-70"
                  >
                    <SymbolView
                      name="xmark.circle.fill"
                      size={12}
                      tintColorClassName="accent-warning-foreground"
                      type="monochrome"
                    />
                  </Pressable>
                )}
              </View>
            );
          })}
        </View>
        {addingDomain ? (
          <View className="flex-row items-center gap-2">
            <View className="min-w-0 flex-1">
              <TextInput
                accessibilityLabel={"Protected domain"}
                placeholder={"e.g. production, payments"}
                maxLength={MAX_PROTECTED_DOMAIN_CHARS}
                value={domainDraft}
                onChangeText={setDomainDraft}
                autoFocus
                onSubmitEditing={addDomain}
                returnKeyType="done"
              />
            </View>
            <Button
              label={"Add"}
              tone="primary"
              size="compact"
              disabled={domainDraft.trim().length === 0}
              onPress={addDomain}
            />
            <Button
              label={"Cancel"}
              tone="text"
              size="compact"
              onPress={() => {
                setDomainDraft("");
                setAddingDomain(false);
              }}
            />
          </View>
        ) : null}
        {props.compact === true ? null : (
          <Text className="px-1 text-2xs text-foreground-muted">
            {"Protected domains always ask first, even when set to Autonomous."}
          </Text>
        )}
      </View>
      {props.policy.autoAllowedClasses.length > 0 ? (
        <View className="gap-2">
          <Text className="px-1 font-t3-medium text-xs text-foreground-muted">
            {"Auto-allowed actions"}
          </Text>
          <View className="flex-row flex-wrap gap-2">
            {props.policy.autoAllowedClasses.map((actionClass) => (
              <Pressable
                key={actionClass}
                accessibilityRole="button"
                accessibilityLabel={`Remove ${actionClass} from auto-allowed actions`}
                onPress={() => props.onRemoveAutoAllowedClass(actionClass)}
                className="flex-row items-center gap-1.5 rounded-full bg-subtle-strong px-3 py-1.5 active:opacity-70"
              >
                <Text className="font-t3-medium text-xs text-foreground">{actionClass}</Text>
                <SymbolView
                  name="xmark.circle.fill"
                  size={10}
                  tintColorClassName="accent-foreground-muted"
                  type="monochrome"
                />
              </Pressable>
            ))}
          </View>
        </View>
      ) : null}
    </View>
  );
}
