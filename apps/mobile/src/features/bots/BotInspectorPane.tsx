import { StackActions, useNavigation } from "@react-navigation/native";
import { selectPendingBotDecisions } from "@t3tools/client-runtime/state/bot-platform-cockpit";
import type { BotSession, ThreadId } from "@t3tools/contracts";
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
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { InspectorSheetContext } from "../layout/workspace-inspector-sheet";
import { openSettings } from "../settings/settings-navigation";
import { BotAppAccessSection } from "./BotAppAccessSection";
import { BotAutonomySection } from "./BotAutonomySection";
import { BotCrewPane } from "./BotCrewPane";
import { BotDeleteButton } from "./BotDeleteButton";
import { BotIdentitySection } from "./BotIdentitySection";
import { BotMemoryPanel } from "./BotMemoryPanel";
import { BotPlaybooksSection } from "./BotPlaybooksSection";
import { BotServicesPanel } from "./BotServicesPanel";
import { BotSessionsSection } from "./BotSessionsSection";
import { BotTriggersSection } from "./BotTriggersSection";
import { ticketThreadIds } from "./bot-crew.logic";
import {
  useBotAutonomy,
  useBotDecisionQueue,
  useBotTickets,
  type BotThreadContext,
} from "./use-bot-platform";

type BotInspectorView = "crew" | "bot";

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
 * The bot beside its chat: a column on wide windows, a sheet elsewhere. Crew is the home for
 * approvals and tickets; Bot holds the bot's own settings, compact enough for a phone.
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
  const [view, setView] = useState<BotInspectorView>("crew");
  // The clock ticks outside render, so an expiring decision re-renders without reading it here.
  const nowMs = useNowMinuteMs();
  const decisions = useBotDecisionQueue(context.environmentId, context.bot.id);
  const autonomy = useBotAutonomy(context.environmentId, context.bot.id);
  const tickets = useBotTickets(context.environmentId, context.bot.id, true);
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
  // A ticket replaces the thread on screen, the way switching sessions does.
  const openTicketThread = (threadId: ThreadId) =>
    afterSheet(() =>
      navigation.dispatch(
        StackActions.replace("Thread", {
          environmentId: context.environmentId,
          threadId,
        }),
      ),
    );
  // A worker is a side trip: Back returns to the ticket or Main that dispatched it.
  const openWorkerThread = (threadId: ThreadId) =>
    afterSheet(() =>
      navigation.dispatch(
        StackActions.push("Thread", {
          environmentId: context.environmentId,
          threadId,
        }),
      ),
    );
  return (
    <SheetPane surface="screen">
      <AppBar title={context.bot.name} subtitle={view === "crew" ? "Crew" : "Bot"} />
      <ScreenContent insetHorizontal>
        <View className="flex-1">
          {/* iOS lays content under the glass bar, so the toggle pads itself clear of it. */}
          <View className="px-4 pb-2" style={{ paddingTop: barOverlap + 8 }}>
            <SegmentedControl
              role="tab"
              size="compact"
              options={[
                { value: "crew", label: "Crew" },
                { value: "bot", label: "Bot" },
              ]}
              selected={view}
              onSelect={setView}
            />
          </View>
          {view === "crew" ? (
            <BotCrewPane
              context={context}
              decisions={decisions}
              pendingDecisions={pending}
              workers={autonomy.workers}
              onOpenTicketThread={openTicketThread}
              onOpenWorkerThread={openWorkerThread}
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
              <Button
                label={"New session"}
                icon="plus.bubble"
                tone="secondary"
                size="compact"
                loading={props.startingSession}
                disabled={props.startingSession}
                onPress={() => afterSheet(props.onNewSession)}
              />
              <PaneSection title={"Access & Safety"}>
                <BotAppAccessSection environmentId={context.environmentId} bot={context.bot} />
                {policy === null ? null : (
                  <BotAutonomySection
                    compact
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
              <PaneSection title={"Schedules"}>
                {policy === null ? (
                  autonomy.error === null ? (
                    <Text className="px-1 text-sm text-foreground-muted">
                      {"Loading schedules…"}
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
              <BotPlaybooksSection environmentId={context.environmentId} bot={context.bot} />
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
              <PaneSection title={"History"}>
                <BotSessionsSection
                  context={context}
                  startingSession={props.startingSession}
                  ticketThreadIds={ticketThreadIds(tickets.tickets)}
                  onOpenSession={openSession}
                  onNewSession={() => afterSheet(props.onNewSession)}
                />
              </PaneSection>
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
