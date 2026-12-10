import type { BotProfile, BotSession, EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useState } from "react";

import { useNowMinute } from "~/hooks/useNowMinute";
import { botPlatformEnvironment } from "~/state/botPlatform";
import { useEnvironmentQuery } from "~/state/query";
import { formatRelativeTimeLabel } from "~/timestampFormat";
import { Badge } from "../ui/badge";
import { Input } from "../ui/input";
import { BotInspectorSection } from "./BotInspectorSection";
import { useOpenBotConversation } from "./useBotPlatform";

const RECENT_SESSION_LIMIT = 20;

const SESSION_DATE_FORMATTER = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

function formatSessionLabel(session: BotSession): string {
  if (session.title && session.title.trim().length > 0) return session.title;
  if (session.kind === "side") return "Routine run";
  if (session.endedAt === null) return "Current session";
  const startedMs = Date.parse(session.startedAt);
  if (Number.isFinite(startedMs)) {
    return `Session · ${SESSION_DATE_FORMATTER.format(startedMs)}`;
  }
  return "Earlier session";
}

function sortSessionsForInspector(sessions: ReadonlyArray<BotSession>): ReadonlyArray<BotSession> {
  const rank = (session: BotSession): number => {
    if (session.kind === "main" && session.endedAt === null) return 0;
    if (session.kind === "main") return 1;
    if (session.endedAt === null) return 2;
    return 3;
  };
  return sessions.toSorted((left, right) => {
    const rankDiff = rank(left) - rank(right);
    if (rankDiff !== 0) return rankDiff;
    return Date.parse(right.startedAt) - Date.parse(left.startedAt);
  });
}

function SessionButton({
  session,
  current,
  nowMs,
  excerpt,
  onOpen,
}: {
  readonly session: BotSession;
  readonly current: boolean;
  readonly nowMs: number;
  readonly excerpt?: string;
  readonly onOpen: () => void;
}) {
  const isSide = session.kind === "side";
  const label = formatSessionLabel(session);
  const showRoutineBadge = isSide && label.trim().toLowerCase() !== "routine";
  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        data-current={current}
        className="flex w-full cursor-pointer flex-col items-start gap-0.5 rounded-md px-2 py-1.5 text-left outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-[current=true]:bg-accent"
      >
        <span className="flex w-full items-center gap-1.5 text-xs text-foreground">
          <span className="min-w-0 flex-1 truncate">{label}</span>
          {showRoutineBadge ? (
            <Badge variant="secondary" size="sm">
              Routine
            </Badge>
          ) : null}
          <span className="shrink-0 text-muted-foreground">
            {formatRelativeTimeLabel(session.startedAt, nowMs)}
          </span>
        </span>
        {excerpt ? (
          <span className="line-clamp-2 text-xs text-muted-foreground">{excerpt}</span>
        ) : null}
      </button>
    </li>
  );
}

export function BotInspectorSessions({
  environmentId,
  bot,
  threadId,
}: {
  readonly environmentId: EnvironmentId;
  readonly bot: BotProfile;
  readonly threadId: ThreadId;
}) {
  const nowMs = Date.parse(`${useNowMinute()}:00.000Z`);
  const [draft, setDraft] = useState("");
  const [query, setQuery] = useState("");
  const { openThread } = useOpenBotConversation();
  const sessions = useEnvironmentQuery(
    botPlatformEnvironment.sessionsList({
      environmentId,
      input: { botId: bot.id, includeEnded: true, limit: RECENT_SESSION_LIMIT },
    }),
  );
  // Tickets live in Crew; History keeps Main sessions and routine runs only.
  const tickets = useEnvironmentQuery(
    botPlatformEnvironment.ticketsList({
      environmentId,
      input: { botId: bot.id, includeClosed: true },
    }),
  );
  const ticketThreadIds = new Set<string>(
    (tickets.data?.tickets ?? []).map((ticket) => ticket.threadId),
  );
  const hits = useEnvironmentQuery(
    query.length === 0
      ? null
      : botPlatformEnvironment.sessionsSearchHistory({
          environmentId,
          input: { botId: bot.id, query, limit: RECENT_SESSION_LIMIT },
        }),
  );

  const orderedSessions = sortSessionsForInspector(sessions.data?.sessions ?? []).filter(
    (session) => !ticketThreadIds.has(session.threadId),
  );
  const count = orderedSessions.length;

  return (
    <BotInspectorSection
      title={"History"}
      summary={count === 0 ? "No sessions" : count === 1 ? "1 session" : `${count} sessions`}
    >
      <div className="flex flex-col gap-2">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            setQuery(draft.trim());
          }}
        >
          <Input
            size="sm"
            type="search"
            aria-label={"Search past sessions"}
            placeholder={"Search past sessions"}
            value={draft}
            onChange={(event) => {
              setDraft(event.target.value);
              if (event.target.value.trim().length === 0) setQuery("");
            }}
          />
        </form>
        {query.length > 0 ? (
          hits.data === null || hits.data.hits.length === 0 ? (
            <p className="px-2 text-xs text-muted-foreground">
              {hits.isPending ? "Searching…" : "Nothing found in past sessions."}
            </p>
          ) : (
            <ul className="flex flex-col">
              {hits.data.hits
                .filter((hit) => !ticketThreadIds.has(hit.session.threadId))
                .map((hit) => (
                  <SessionButton
                    key={`${hit.session.id}:${hit.occurredAt ?? ""}:${hit.excerpt}`}
                    session={hit.session}
                    current={hit.session.threadId === threadId}
                    nowMs={nowMs}
                    excerpt={hit.excerpt}
                    onOpen={() => void openThread(environmentId, hit.session.threadId)}
                  />
                ))}
            </ul>
          )
        ) : (
          <ul className="flex flex-col">
            {orderedSessions.map((session) => (
              <SessionButton
                key={session.id}
                session={session}
                current={session.threadId === threadId}
                nowMs={nowMs}
                onOpen={() => void openThread(environmentId, session.threadId)}
              />
            ))}
          </ul>
        )}
      </div>
    </BotInspectorSection>
  );
}
