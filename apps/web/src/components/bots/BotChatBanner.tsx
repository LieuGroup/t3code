import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { LayoutDashboardIcon, PlusIcon, SettingsIcon } from "lucide-react";
import { useState } from "react";

import { useNowMinute } from "~/hooks/useNowMinute";
import { selectActiveRightPanel, useRightPanelStore } from "~/rightPanelStore";
import { botPlatformEnvironment } from "~/state/botPlatform";
import { formatRelativeTimeLabel } from "~/timestampFormat";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { BotAvatar } from "./BotAvatar";
import {
  useBotSessionForThread,
  useMarkBotReadWhenUnread,
  useOpenBotConversation,
  useTrackBotUsage,
} from "./useBotPlatform";

/**
 * The bot a thread talks to, in the chat header. Each bot session is its own thread, so this is
 * also where a session boundary shows: an ended session says so and links to the current one.
 */
export function BotChatBanner({
  environmentId,
  threadId,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const nowMs = Date.parse(`${useNowMinute()}:00.000Z`);
  const [busy, setBusy] = useState(false);
  const threadRef = scopeThreadRef(environmentId, threadId);
  const match = useBotSessionForThread(environmentId, threadId);
  const activeRightPanel = useRightPanelStore((state) =>
    selectActiveRightPanel(state.byThreadKey, threadRef),
  );
  const rightPanelOpen = activeRightPanel !== null;
  const setupOpen = activeRightPanel === "bot";
  const canStart = useAtomValue(
    botPlatformEnvironment.sessionsStartNewSession.permissionAtom(environmentId),
  );
  const { openConversation, startSession } = useOpenBotConversation();
  const trackUsage = useTrackBotUsage();
  useMarkBotReadWhenUnread(environmentId, match?.bot ?? null);
  if (match === null) return null;
  const { bot, session } = match;
  const ended = session.endedAt !== null;

  const run = async (action: () => Promise<boolean>) => {
    setBusy(true);
    await action();
    setBusy(false);
  };

  return (
    <div
      className="flex min-w-0 flex-1 items-center justify-between gap-2 overflow-hidden"
      data-slot="bot-chat-banner"
    >
      <div className="flex min-w-0 items-center gap-1.5 overflow-hidden">
        <SharedTooltipTrigger
          render={
            <button
              type="button"
              aria-label={`Open ${bot.name} setup`}
              onClick={() => useRightPanelStore.getState().open(threadRef, "bot")}
              className="inline-flex min-w-0 shrink cursor-pointer items-center gap-1.5 rounded-full py-0.5 ps-0.5 pe-2 text-xs font-medium text-foreground outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            />
          }
          label={
            ended ? (
              <>Earlier session, started {formatRelativeTimeLabel(session.startedAt, nowMs)}</>
            ) : (
              <>Session started {formatRelativeTimeLabel(session.startedAt, nowMs)}</>
            )
          }
        >
          <BotAvatar avatar={bot.avatar} size="sm" primary={bot.isPrimary} />
          <span className="min-w-0 truncate">{bot.name}</span>
        </SharedTooltipTrigger>
        {ended ? (
          <Badge variant="secondary" size="sm">
            Earlier session
          </Badge>
        ) : null}
      </div>

      <div className="flex shrink-0 items-center gap-1">
        {ended ? (
          <Button
            size="xs"
            variant="ghost"
            disabled={busy}
            onClick={() => void run(() => openConversation(environmentId, bot.id))}
          >
            Go to current session
          </Button>
        ) : canStart ? (
          <Button
            size="xs"
            variant="ghost"
            disabled={busy}
            onClick={() =>
              void run(() =>
                startSession(environmentId, bot.id, {
                  botName: bot.name,
                  currentThreadId: threadId,
                }),
              )
            }
          >
            <PlusIcon />
            New session
          </Button>
        ) : null}
        {!rightPanelOpen ? (
          <Button
            size="xs"
            variant="ghost"
            aria-label={"Open cockpit"}
            onClick={() => {
              useRightPanelStore.getState().open(threadRef, "bot-cockpit");
              trackUsage(environmentId, {
                category: "ui",
                eventType: "ui.cockpit_toggled",
                botId: bot.id,
                threadId,
                payload: { open: true },
              });
            }}
          >
            <LayoutDashboardIcon />
            Cockpit
          </Button>
        ) : null}
        <SharedTooltipTrigger
          render={
            <Button
              size="icon-xs"
              variant={setupOpen ? "secondary" : "ghost"}
              aria-pressed={setupOpen}
              aria-label={setupOpen ? "Close bot setup" : "Open bot setup"}
              onClick={() => useRightPanelStore.getState().toggle(threadRef, "bot")}
            />
          }
          label={"Setup"}
        >
          <SettingsIcon />
        </SharedTooltipTrigger>
      </div>
    </div>
  );
}
