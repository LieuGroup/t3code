import type {
  BotDecision,
  BotTicket,
  BotTicketStatus,
  BotTrackedWorker,
  BotTrackedWorkerState,
  ThreadId,
} from "@t3tools/contracts";
import { useState } from "react";
import { Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { BotDecisionCard } from "./BotDecisionCard";
import { BotWorkersSection } from "./BotWorkersSection";
import {
  directBotWorkers,
  groupWorkersByOwnerThread,
  splitBotTickets,
  ticketStatusLabel,
  ticketStatusTone,
  type BotTicketTone,
} from "./bot-crew.logic";
import {
  useBotTicketActions,
  useBotTickets,
  type BotDecisionQueue,
  type BotThreadContext,
} from "./use-bot-platform";

const TICKET_TONE_CLASSES: Readonly<Record<BotTicketTone, string>> = {
  primary: "bg-primary/15 text-primary-text",
  warning: "bg-warning/20 text-warning-foreground",
  neutral: "bg-subtle-strong text-foreground-muted",
  danger: "bg-danger/15 text-danger-foreground",
};

const WORKER_STATE_LABELS: Readonly<Record<BotTrackedWorkerState, string>> = {
  running: "Running",
  waiting_approval: "Waiting approval",
  completed: "Completed",
  failed: "Failed",
  cancelled: "Cancelled",
};

function TicketStatusPill(props: { readonly status: BotTicketStatus }) {
  return (
    <Text
      className={`shrink-0 overflow-hidden rounded-full px-2 py-0.5 font-t3-medium text-2xs ${
        TICKET_TONE_CLASSES[ticketStatusTone(props.status)]
      }`}
    >
      {ticketStatusLabel(props.status)}
    </Text>
  );
}

function UnreadDot() {
  return <View className="size-2 rounded-full bg-primary" />;
}

/** A worker a ticket dispatched, indented under that ticket so its thread is one tap away. */
function NestedWorkerRow(props: {
  readonly worker: BotTrackedWorker;
  readonly onOpen: (threadId: ThreadId) => void;
}) {
  const state = WORKER_STATE_LABELS[props.worker.state];
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${props.worker.purpose}, ${state}`}
      onPress={() => props.onOpen(props.worker.workerThreadId)}
      className="flex-row items-center gap-2 rounded-xl px-2 py-1.5 active:opacity-70"
    >
      <SymbolView
        name="arrow.turn.left.up"
        size={11}
        tintColorClassName="accent-foreground-muted"
        type="monochrome"
      />
      <Text className="min-w-0 flex-1 text-xs text-foreground" numberOfLines={1}>
        {props.worker.purpose}
      </Text>
      <Text className="shrink-0 text-2xs text-foreground-muted">{state}</Text>
    </Pressable>
  );
}

/** One ticket on the board, with the workers it dispatched nested right beneath it. */
function TicketCard(props: {
  readonly ticket: BotTicket;
  readonly workers: ReadonlyArray<BotTrackedWorker>;
  readonly onOpen: (ticket: BotTicket) => void;
  readonly onOpenWorker: (threadId: ThreadId) => void;
}) {
  const summary = props.ticket.summary?.trim() ?? "";
  return (
    <View className="gap-1">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Ticket ${props.ticket.number}, ${props.ticket.title}, ${ticketStatusLabel(props.ticket.status)}`}
        onPress={() => props.onOpen(props.ticket)}
        className="gap-1 rounded-2xl border border-border-subtle bg-grouped-card px-4 py-3 active:opacity-70"
      >
        <View className="flex-row items-center gap-2">
          <Text className="shrink-0 font-mono text-xs text-foreground-muted">
            {`#${props.ticket.number}`}
          </Text>
          <Text className="min-w-0 flex-1 font-t3-medium text-sm text-foreground" numberOfLines={1}>
            {props.ticket.title}
          </Text>
          {props.ticket.unread ? <UnreadDot /> : null}
          <TicketStatusPill status={props.ticket.status} />
        </View>
        {summary.length === 0 ? null : (
          <Text className="text-xs text-foreground-muted" numberOfLines={1}>
            {summary}
          </Text>
        )}
      </Pressable>
      {props.workers.length === 0 ? null : (
        <View className="ml-3 gap-0.5 border-l border-border-subtle pl-2">
          {props.workers.map((worker) => (
            <NestedWorkerRow
              key={worker.workerThreadId}
              worker={worker}
              onOpen={props.onOpenWorker}
            />
          ))}
        </View>
      )}
    </View>
  );
}

/** The inline create card: a title, an optional brief, and one button that starts the ticket. */
function NewTicketCard(props: {
  readonly creating: boolean;
  readonly onCreate: (title: string, brief: string) => void;
  readonly onCancel: () => void;
}) {
  const [title, setTitle] = useState("");
  const [brief, setBrief] = useState("");
  const canCreate = title.trim().length > 0 && !props.creating;
  return (
    <View className="gap-2 rounded-2xl border border-border-subtle bg-grouped-card p-3">
      <TextInput
        accessibilityLabel={"Ticket title"}
        placeholder={"What should the bot do?"}
        value={title}
        onChangeText={setTitle}
        editable={!props.creating}
        autoFocus
        returnKeyType="next"
      />
      <TextInput
        accessibilityLabel={"Ticket brief"}
        placeholder={"Optional brief"}
        value={brief}
        onChangeText={setBrief}
        editable={!props.creating}
        multiline
        className="min-h-16"
        textAlignVertical="top"
      />
      <View className="flex-row items-center justify-end gap-2">
        <Button
          label={"Cancel"}
          tone="text"
          size="compact"
          disabled={props.creating}
          onPress={props.onCancel}
        />
        <Button
          label={"Create"}
          tone="primary"
          size="compact"
          loading={props.creating}
          disabled={!canCreate}
          onPress={() => props.onCreate(title.trim(), brief.trim())}
        />
      </View>
    </View>
  );
}

/**
 * The bot's crew on a phone: approvals first, then the ticket board with the workers each ticket
 * dispatched nested under it, then Main's own workers. Chat stays the steering lane beside this.
 */
export function BotCrewPane(props: {
  readonly context: BotThreadContext;
  readonly decisions: BotDecisionQueue;
  readonly pendingDecisions: ReadonlyArray<BotDecision>;
  readonly workers: ReadonlyArray<BotTrackedWorker>;
  readonly onOpenTicketThread: (threadId: ThreadId) => void;
  readonly onOpenWorkerThread: (threadId: ThreadId) => void;
}) {
  const insets = useSafeAreaInsets();
  const tickets = useBotTickets(props.context.environmentId, props.context.bot.id, true);
  const actions = useBotTicketActions(props.context.environmentId, props.context.bot.id);
  const [creating, setCreating] = useState(false);
  const [closedOpen, setClosedOpen] = useState(false);
  const board = splitBotTickets(tickets.tickets);
  const workerGroups = groupWorkersByOwnerThread(props.workers);
  const directWorkers = directBotWorkers(props.workers, tickets.tickets);
  const openTicket = (ticket: BotTicket) => {
    if (ticket.unread) actions.markRead(ticket.id);
    props.onOpenTicketThread(ticket.threadId);
  };
  const createTicket = (title: string, brief: string) => {
    void actions.createTicket({ title, brief }).then((ticket) => {
      if (ticket !== null) setCreating(false);
    });
  };
  const error = actions.error ?? tickets.error;
  return (
    <NativeScrollView
      contentInsetAdjustmentBehavior="automatic"
      keyboardShouldPersistTaps="handled"
      showsVerticalScrollIndicator={false}
      contentContainerClassName="gap-6 px-4 py-4"
      contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
    >
      {props.pendingDecisions.length === 0 ? null : (
        <View className="gap-3">
          <Text className="px-1 font-t3-bold text-sm text-foreground">{"Approvals"}</Text>
          <View className="gap-3">
            {props.pendingDecisions.map((decision) => (
              <BotDecisionCard
                key={decision.id}
                decision={decision}
                botName={props.context.bot.name}
                protectedDomains={props.decisions.protectedDomains}
                busy={props.decisions.busyDecisionId === decision.id}
                onResolve={(resolution, note) =>
                  props.decisions.resolveDecision(decision, resolution, note)
                }
              />
            ))}
          </View>
        </View>
      )}

      <View className="gap-3">
        <View className="flex-row items-center justify-between gap-2 px-1">
          <Text className="font-t3-bold text-sm text-foreground">{"Tickets"}</Text>
          {creating ? null : (
            <Button
              label={"New"}
              icon="plus"
              tone="secondary"
              size="compact"
              onPress={() => setCreating(true)}
            />
          )}
        </View>
        {creating ? (
          <NewTicketCard
            creating={actions.creating}
            onCreate={createTicket}
            onCancel={() => setCreating(false)}
          />
        ) : null}
        {board.active.length === 0 ? (
          <Text className="px-1 text-sm text-foreground-muted">
            {"No active tickets. Start one and the bot works it in its own thread."}
          </Text>
        ) : (
          <View className="gap-3">
            {board.active.map((ticket) => (
              <TicketCard
                key={ticket.id}
                ticket={ticket}
                workers={workerGroups.get(ticket.threadId as string) ?? []}
                onOpen={openTicket}
                onOpenWorker={props.onOpenWorkerThread}
              />
            ))}
          </View>
        )}
        {board.closed.length === 0 ? null : (
          <View className="gap-2">
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ expanded: closedOpen }}
              accessibilityLabel={`Done and closed, ${board.closed.length}`}
              onPress={() => setClosedOpen((current) => !current)}
              className="flex-row items-center justify-between gap-2 rounded-xl px-1 py-1.5 active:opacity-70"
            >
              <View className="flex-row items-center gap-1.5">
                <SymbolView
                  name={closedOpen ? "chevron.down" : "chevron.right"}
                  size={11}
                  tintColorClassName="accent-foreground-muted"
                  type="monochrome"
                />
                <Text className="font-t3-bold text-sm text-foreground">
                  {`Done & closed (${board.closed.length})`}
                </Text>
              </View>
            </Pressable>
            {closedOpen ? (
              <View className="gap-3">
                {board.closed.map((ticket) => (
                  <TicketCard
                    key={ticket.id}
                    ticket={ticket}
                    workers={workerGroups.get(ticket.threadId as string) ?? []}
                    onOpen={openTicket}
                    onOpenWorker={props.onOpenWorkerThread}
                  />
                ))}
              </View>
            ) : null}
          </View>
        )}
      </View>

      {directWorkers.length === 0 ? null : (
        <BotWorkersSection workers={directWorkers} onOpenWorkerThread={props.onOpenWorkerThread} />
      )}

      {error === null ? null : (
        <Text accessibilityRole="alert" className="px-1 text-sm text-danger-foreground">
          {error}
        </Text>
      )}
    </NativeScrollView>
  );
}
