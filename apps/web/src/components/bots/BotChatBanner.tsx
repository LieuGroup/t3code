import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { ArrowLeftIcon } from "lucide-react";
import { useState } from "react";

import { useNowMinute } from "~/hooks/useNowMinute";
import { useRightPanelStore } from "~/rightPanelStore";
import { formatRelativeTimeLabel } from "~/timestampFormat";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { BotAvatar } from "./BotAvatar";
import { describeTicketStatus, findTicketByThreadId } from "./botCrewLogic";
import {
  useBotSessionForThread,
  useBotTickets,
  useMarkBotReadWhenUnread,
  useMarkBotTicketReadWhenUnread,
  useOpenBotConversation,
} from "./useBotPlatform";

/**
 * The bot a thread talks to, in the chat header. Each bot session is its own thread, so this is
 * also where a session boundary shows: an ended session says so and links to the current one.
 *
 * The chat column stays pure chat: every control lives in the right panel, so this header only
 * names the bot (Main) or the ticket being read.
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
  const ticketsQuery = useBotTickets(environmentId, match?.bot.id ?? null, {
    includeClosed: true,
  });
  const ticket = findTicketByThreadId(ticketsQuery.data?.tickets ?? [], threadId);
  const { openConversation } = useOpenBotConversation();
  useMarkBotReadWhenUnread(environmentId, match?.bot ?? null);
  useMarkBotTicketReadWhenUnread(environmentId, ticket);
  if (match === null) return null;
  const { bot, session } = match;
  const ended = session.endedAt !== null;

  const run = async (action: () => Promise<boolean>) => {
    setBusy(true);
    await action();
    setBusy(false);
  };

  const openCrew = () => useRightPanelStore.getState().open(threadRef, "bot-crew");

  if (ticket !== null) {
    const status = describeTicketStatus(ticket.status, { needsInputLabel: "Needs input" });
    return (
      <div
        className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden"
        data-slot="bot-chat-banner"
        data-ticket={ticket.number}
      >
        <Button
          size="xs"
          variant="ghost"
          disabled={busy}
          aria-label={`Back to ${bot.name} main chat`}
          onClick={() => void run(() => openConversation(environmentId, bot.id))}
        >
          <ArrowLeftIcon />
          Main
        </Button>
        <div className="flex min-w-0 items-center gap-1.5 overflow-hidden">
          <BotAvatar avatar={bot.avatar} size="sm" primary={bot.isPrimary} />
          <span className="min-w-0 truncate text-xs font-medium text-foreground">{bot.name}</span>
          <span className="shrink-0 text-xs text-muted-foreground" aria-hidden>
            ›
          </span>
          <span className="shrink-0 font-mono text-xs text-muted-foreground">#{ticket.number}</span>
          <span className="min-w-0 truncate text-xs text-foreground">{ticket.title}</span>
          <Badge variant={status.variant} size="sm">
            {status.label}
          </Badge>
        </div>
      </div>
    );
  }

  return (
    <div
      className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden"
      data-slot="bot-chat-banner"
    >
      <div className="flex min-w-0 items-center gap-1.5 overflow-hidden">
        <SharedTooltipTrigger
          render={
            <button
              type="button"
              aria-label={`Open ${bot.name} crew`}
              onClick={openCrew}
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
          <>
            <Badge variant="secondary" size="sm">
              Earlier session
            </Badge>
            <Button
              size="xs"
              variant="ghost"
              disabled={busy}
              onClick={() => void run(() => openConversation(environmentId, bot.id))}
            >
              Go to current session
            </Button>
          </>
        ) : null}
      </div>
    </div>
  );
}
