import { StackActions, useNavigation } from "@react-navigation/native";
import type { AppBarMenu, AppBarMenuItem } from "../../components/ui/AppBar.types";
import type { EnvironmentId } from "@t3tools/contracts";
import { useState } from "react";

import { alert } from "../../components/ui/Dialog";
import { useEnvironmentServerConfig } from "../../state/entities";
import { useAdaptiveWorkspaceLayout } from "../layout/AdaptiveWorkspaceLayout";
import { useWorkspaceTabs } from "../layout/workspace/WorkspaceTabsContext";
import { workspaceUsesColumns } from "../layout/workspace/workspace-tabs-state";
import { ticketStatusLabel } from "./bot-crew.logic";
import { botModelLabel, botModelOptions } from "./bot-engines.logic";
import { BotInspectorPane } from "./BotInspectorPane";
import {
  useActiveBotTicket,
  useBotThread,
  useMarkBotRead,
  useOpenBotConversation,
} from "./use-bot-platform";

/**
 * What a thread screen adds when the thread is a bot session: the bot's own title and subtitle,
 * one header menu (it fits the folded Duo's narrow bar), Back to the Bots list where split view
 * hides Back, and the bot inspector pane. Null otherwise.
 */
export function useBotThreadChrome(input: {
  readonly environmentId: EnvironmentId | null;
  readonly threadId: string | null;
  readonly onOpenInspector: () => void;
}) {
  const context = useBotThread(input.environmentId, input.threadId);
  const activeTicket = useActiveBotTicket(input.environmentId, input.threadId);
  const conversation = useOpenBotConversation();
  const navigation = useNavigation();
  const { layout } = useAdaptiveWorkspaceLayout();
  const workspace = useWorkspaceTabs();
  const providers = useEnvironmentServerConfig(input.environmentId)?.providers;
  const [startingSession, setStartingSession] = useState(false);
  useMarkBotRead(context);
  if (context === null) return null;
  // A bot chat opened from the Bots tab has no list beside it, so split view must still offer Back.
  const backToBots =
    layout.usesSplitView &&
    workspace != null &&
    !workspaceUsesColumns(workspace.state.selectedTab, workspace.settingsOpen) &&
    navigation.canGoBack()
      ? () => navigation.goBack()
      : undefined;
  const startNewSession = async () => {
    setStartingSession(true);
    const failure = await conversation.startSession(context.environmentId, context.bot, {
      replace: true,
      currentThreadId: context.session.threadId,
    });
    setStartingSession(false);
    if (failure !== null) alert("Couldn't start a new session", failure);
  };
  // The bot's live Main thread, which a ticket's "Back to Main" returns to.
  const activeMainSession =
    [...context.mainSessions].reverse().find((session) => session.endedAt === null) ??
    context.mainSessions[context.mainSessions.length - 1] ??
    null;
  const backToMain = async () => {
    if (activeMainSession !== null) {
      navigation.dispatch(
        StackActions.replace("Thread", {
          environmentId: context.environmentId,
          threadId: activeMainSession.threadId,
        }),
      );
      return;
    }
    const failure = await conversation.open(context.environmentId, context.bot);
    if (failure !== null) alert("Couldn't open the main thread", failure);
  };
  // Inside a ticket, chat chrome stays pure chat: no new session, just the way back and Crew.
  const menuItems: ReadonlyArray<AppBarMenuItem> =
    activeTicket === null
      ? [
          {
            id: "bot-new-session",
            title: "New session",
            icon: "plus.bubble",
            disabled: startingSession,
            onPress: () => void startNewSession(),
          },
          {
            id: "bot-crew",
            title: "Crew & Bot",
            icon: "sidebar.right",
            onPress: input.onOpenInspector,
          },
        ]
      : [
          {
            id: "bot-back-to-main",
            title: "Back to Main",
            icon: "arrow.uturn.backward",
            onPress: () => void backToMain(),
          },
          {
            id: "bot-crew",
            title: "Crew & Bot",
            icon: "sidebar.right",
            onPress: input.onOpenInspector,
          },
        ];
  const headerMenu: AppBarMenu = {
    title: context.bot.name,
    icon: "face.smiling",
    separateBackground: false,
    items: menuItems,
  };
  const title =
    activeTicket === null ? context.bot.name : `#${activeTicket.number} ${activeTicket.title}`;
  const subtitle =
    activeTicket === null
      ? context.bot.description.trim() ||
        botModelLabel(context.bot.modelSelection, botModelOptions(providers)) ||
        "Default (Claude Haiku)"
      : `${context.bot.name} · ${ticketStatusLabel(activeTicket.status)}`;
  return {
    context,
    title,
    subtitle,
    backToBots,
    headerMenu,
    renderInspector: () => (
      <BotInspectorPane
        context={context}
        startingSession={startingSession}
        onNewSession={() => void startNewSession()}
      />
    ),
  };
}
