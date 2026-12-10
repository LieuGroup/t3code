export interface BotSystemEventPresentation {
  readonly label: string;
  readonly summary: string;
}

const WORKER_LINE_PATTERN = /^-\s*\[([^\]]+)\]\s*(.+?)(?:\s*\(threadId:\s*[^)]+\))?(?::\s*.*)?$/;
const DECISION_HEADER_PATTERN = /^\[Decision resolved:\s*(.+?)\]$/;
const ROUTINE_HEADER_PATTERN = /^\[Routine update(?::\s*(.+?))?\](?:\s*\(threadId:\s*[^)]+\))?$/;
const INTERNAL_TICKET_PATTERN = /^\[Internal Ticket #(\d+):\s*(.+?)\]$/;
const TICKET_NOTIFICATION_PATTERN = /^\[Ticket #(\d+)\s+([^\]]+)\]\s*(.*)$/;
const CIRCUIT_BREAKER_PATTERN = /^\[Loop circuit breaker:\s*(.+?)\]$/;

/**
 * Recognizes server-injected bot platform wakeups (`[Worker update]`, `[Decision resolved: ...]`,
 * `[Routine update...]`) so the chat timeline renders them as compact folded system events
 * instead of pretending the human user typed them.
 */
export function parseBotSystemEventMessage(text: string): BotSystemEventPresentation | null {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const first = lines[0];
  if (first === undefined) return null;

  if (first === "[Worker update]") {
    const bullet = lines.find((line) => line.startsWith("- ["));
    const match = bullet === undefined ? null : WORKER_LINE_PATTERN.exec(bullet);
    const state = match?.[1]?.trim();
    const purpose = match?.[2]?.trim();
    const summary =
      state && purpose
        ? `${state} · ${purpose}`
        : (bullet?.replace(/^-\s*/, "") ?? "Worker finished");
    return { label: "Worker update", summary };
  }

  const decisionMatch = DECISION_HEADER_PATTERN.exec(first);
  if (decisionMatch !== null) {
    const title = decisionMatch[1]?.trim() ?? "Decision";
    const resolutionLine = lines.find((line) => line.startsWith("Resolution:"));
    const resolution = resolutionLine
      ?.replace(/^Resolution:\s*/, "")
      .replace(/\s*\(state:[^)]*\)/, "")
      .trim();
    return {
      label: "Decision resolved",
      summary: resolution ? `${title} · ${resolution}` : title,
    };
  }

  const routineMatch = ROUTINE_HEADER_PATTERN.exec(first);
  if (routineMatch !== null) {
    const triggerName = routineMatch[1]?.trim();
    const body = lines[1] ?? "Routine completed";
    return {
      label: triggerName ? `Routine · ${triggerName}` : "Routine update",
      summary: body,
    };
  }

  const internalTicketMatch = INTERNAL_TICKET_PATTERN.exec(first);
  if (internalTicketMatch !== null) {
    const number = internalTicketMatch[1];
    const title = internalTicketMatch[2]?.trim() ?? "Ticket";
    return { label: `Ticket #${number}`, summary: title };
  }

  const ticketNotificationMatch = TICKET_NOTIFICATION_PATTERN.exec(first);
  if (ticketNotificationMatch !== null) {
    const number = ticketNotificationMatch[1];
    const status = ticketNotificationMatch[2]?.trim() ?? "update";
    const detail = ticketNotificationMatch[3]?.trim() ?? "";
    return {
      label: `Ticket #${number}`,
      summary: detail.length > 0 ? detail : status,
    };
  }

  const circuitBreakerMatch = CIRCUIT_BREAKER_PATTERN.exec(first);
  if (circuitBreakerMatch !== null) {
    return {
      label: "Schedule paused",
      summary: circuitBreakerMatch[1]?.trim() ?? "Trigger auto-paused",
    };
  }

  return null;
}
