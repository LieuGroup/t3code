import { StackActions, useNavigation } from "@react-navigation/native";
import { selectPendingBotDecisions } from "@t3tools/client-runtime/state/bot-platform-cockpit";
import { CommandId, MessageId, type BotSession } from "@t3tools/contracts";
import { use, useState, type ReactNode } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { SheetPane } from "../../components/ui/SheetPane";
import { useBarOverlap } from "../../components/ui/useBarInset";
import { useNowMinuteMs } from "../../lib/clock";
import { uuidv4 } from "../../lib/uuid";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { enqueueThreadOutboxMessage } from "../../state/thread-outbox";
import { InspectorSheetContext } from "../layout/workspace-inspector-sheet";
import { openSettings } from "../settings/settings-navigation";
import { BotAppAccessSection } from "./BotAppAccessSection";
import { BotAutonomySection } from "./BotAutonomySection";
import { BotCockpitPane } from "./BotCockpitPane";
import { BotDecisionCard } from "./BotDecisionCard";
import { BotDeleteButton } from "./BotDeleteButton";
import { BotIdentitySection } from "./BotIdentitySection";
import { BotMemoryPanel } from "./BotMemoryPanel";
import { BotPlaybooksSection } from "./BotPlaybooksSection";
import { BotServicesPanel } from "./BotServicesPanel";
import { BotSessionsSection } from "./BotSessionsSection";
import { BotTriggersSection } from "./BotTriggersSection";
import { BotWorkersSection } from "./BotWorkersSection";
import {
  useBotAutonomy,
  useBotCockpitSnapshot,
  useBotDecisionQueue,
  type BotThreadContext,
} from "./use-bot-platform";

type BotInspectorView = "details" | "cockpit";

function PaneSection(props: {
  readonly title: string;
  readonly children: ReactNode;
  readonly footer?: ReactNode;
}) {
  return (
    <View className="gap-3">
      <Text className="px-1 font-t3-bold text-sm text-foreground">{props.title}</Text>
      {props.children}
      {props.footer}
    </View>
  );
}

/**
 * The bot beside its chat: a column on wide windows, a sheet elsewhere. The workspace shell
 * decides which; this pane switches between the bot's details and its living cockpit.
 */
export function BotInspectorPane(props: {
  readonly context: BotThreadContext;
  readonly startingSession: boolean;
  readonly onNewSession: () => void;
}) {
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const barOverlap = useBarOverlap();
  const closeSheet = use(InspectorSheetContext);
  const { context } = props;
  const [view, setView] = useState<BotInspectorView>("details");
  // The clock ticks outside render, so an expiring decision re-renders without reading it here.
  const nowMs = useNowMinuteMs();
  const decisions = useBotDecisionQueue(context.environmentId, context.bot.id);
  const autonomy = useBotAutonomy(context.environmentId, context.bot.id);
  const cockpit = useBotCockpitSnapshot(context.environmentId, context.bot.id, view === "cockpit");
  const pending = selectPendingBotDecisions(decisions.decisions, nowMs);
  const policy = autonomy.policy;
  // A route presented over the inspector sheet would race its dismissal, so close it first.
  const afterSheet = (then: () => void) => (closeSheet ? closeSheet(then) : then());
  const openSession = (session: BotSession) =>
    afterSheet(() =>
      navigation.dispatch(
        StackActions.replace("Thread", {
          environmentId: context.environmentId,
          threadId: session.threadId,
        }),
      ),
    );
  const activeThreadId =
    context.mainSessions.find((session) => session.endedAt === null)?.threadId ??
    context.session.threadId;
  const handleCockpitSendPrompt = (prompt?: string) => {
    const text = prompt?.trim() ?? "";
    if (text.length > 0) {
      void enqueueThreadOutboxMessage({
        environmentId: context.environmentId,
        threadId: activeThreadId,
        messageId: MessageId.make(uuidv4()),
        commandId: CommandId.make(uuidv4()),
        text,
        attachments: [],
        dispatchMode: "queue",
        createdAt: new Date().toISOString(),
      });
    }
    closeSheet?.();
  };
  return (
    <SheetPane surface="screen">
      <AppBar title={context.bot.name} subtitle={view === "cockpit" ? "Cockpit" : "Setup"} />
      <ScreenContent insetHorizontal>
        <View className="flex-1">
          {/* iOS lays content under the glass bar, so the toggle pads itself clear of it. */}
          <View className="px-4 pb-2" style={{ paddingTop: barOverlap + 8 }}>
            <SegmentedControl
              role="tab"
              size="compact"
              options={[
                { value: "details", label: "Setup" },
                { value: "cockpit", label: "Cockpit" },
              ]}
              selected={view}
              onSelect={setView}
            />
          </View>
          {view === "cockpit" ? (
            <BotCockpitPane
              bot={context.bot}
              snapshot={cockpit.snapshot}
              decisions={decisions.decisions}
              refreshing={cockpit.loading}
              onRefresh={cockpit.refresh}
              onSendPrompt={handleCockpitSendPrompt}
              {...(autonomy.canRunTrigger
                ? { onTriggerRun: (triggerId) => autonomy.runTriggerNow(triggerId) }
                : {})}
            />
          ) : (
            <NativeScrollView
              contentInsetAdjustmentBehavior="automatic"
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={false}
              contentContainerClassName="gap-7 px-4 py-4"
              contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
            >
              <BotIdentitySection environmentId={context.environmentId} bot={context.bot} />
              {pending.length === 0 ? null : (
                <PaneSection title={"Approvals"}>
                  <View className="gap-3">
                    {pending.map((decision) => (
                      <BotDecisionCard
                        key={decision.id}
                        decision={decision}
                        botName={context.bot.name}
                        protectedDomains={decisions.protectedDomains}
                        busy={decisions.busyDecisionId === decision.id}
                        onResolve={(resolution, note) =>
                          decisions.resolveDecision(decision, resolution, note)
                        }
                      />
                    ))}
                  </View>
                </PaneSection>
              )}
              <PaneSection title={"Routines & Webhooks"}>
                {policy === null ? (
                  autonomy.error === null ? (
                    <Text className="px-1 text-sm text-foreground-muted">
                      {"Loading routines…"}
                    </Text>
                  ) : null
                ) : (
                  <BotTriggersSection
                    policy={policy}
                    triggers={autonomy.triggers}
                    busyTriggerId={autonomy.busyTriggerId}
                    togglingTriggerId={autonomy.togglingTriggerId}
                    canRun={autonomy.canRunTrigger}
                    canToggle={autonomy.canUpdateTrigger}
                    onRunNow={autonomy.runTriggerNow}
                    onToggle={autonomy.setTriggerEnabled}
                    onSetMaxRunsPerDay={(maxRunsPerDay) => autonomy.setPolicy({ maxRunsPerDay })}
                  />
                )}
                {autonomy.error === null ? null : (
                  <Text accessibilityRole="alert" className="px-1 text-sm text-danger-foreground">
                    {autonomy.error}
                  </Text>
                )}
              </PaneSection>
              <PaneSection title={"Setup & Guardrails"}>
                <BotAppAccessSection environmentId={context.environmentId} bot={context.bot} />
                {policy === null ? null : (
                  <BotAutonomySection
                    policy={policy}
                    onSetLevel={(level) => autonomy.setPolicy({ level })}
                    onRemoveAutoAllowedClass={(actionClass) =>
                      autonomy.setPolicy({
                        autoAllowedClasses: policy.autoAllowedClasses.filter(
                          (entry) => entry !== actionClass,
                        ),
                      })
                    }
                    onRemoveProtectedDomain={(domain) =>
                      autonomy.setPolicy({
                        protectedDomains: policy.protectedDomains.filter(
                          (entry) => entry !== domain,
                        ),
                      })
                    }
                    onAddProtectedDomain={(domain) =>
                      autonomy.setPolicy({
                        protectedDomains: [...policy.protectedDomains, domain],
                      })
                    }
                  />
                )}
              </PaneSection>
              <PaneSection
                title={"Memory"}
                footer={
                  <Button
                    label={"Manage all memory"}
                    tone="text"
                    size="compact"
                    onPress={() => afterSheet(() => openSettings(navigation, "SettingsMemory"))}
                  />
                }
              >
                <BotMemoryPanel environmentId={context.environmentId} botId={context.bot.id} />
              </PaneSection>
              <PaneSection
                title={"Services"}
                footer={
                  <Button
                    label={"Manage bot services"}
                    tone="text"
                    size="compact"
                    onPress={() =>
                      afterSheet(() => openSettings(navigation, "SettingsBotServices"))
                    }
                  />
                }
              >
                <BotServicesPanel
                  environmentId={context.environmentId}
                  bots={[context.bot]}
                  bot={context.bot}
                  threadId={context.session.threadId}
                />
              </PaneSection>
              <PaneSection title={"Playbooks"}>
                <BotPlaybooksSection environmentId={context.environmentId} bot={context.bot} />
              </PaneSection>
              <PaneSection title={"Sessions"}>
                <BotSessionsSection
                  context={context}
                  startingSession={props.startingSession}
                  onOpenSession={openSession}
                  onNewSession={() => afterSheet(props.onNewSession)}
                />
              </PaneSection>
              {autonomy.workers.length === 0 ? null : (
                <BotWorkersSection
                  workers={autonomy.workers}
                  onOpenWorkerThread={(threadId) =>
                    afterSheet(() =>
                      navigation.dispatch(
                        StackActions.push("Thread", {
                          environmentId: context.environmentId,
                          threadId,
                        }),
                      ),
                    )
                  }
                />
              )}
              <BotDeleteButton
                environmentId={context.environmentId}
                bot={context.bot}
                onDeleted={() => afterSheet(() => navigation.goBack())}
              />
            </NativeScrollView>
          )}
        </View>
      </ScreenContent>
    </SheetPane>
  );
}
