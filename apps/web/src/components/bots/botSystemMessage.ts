export interface BotSystemEventPresentation {
  readonly label: string;
  readonly summary: string;
}

const WORKER_LINE_PATTERN = /^-\s*\[([^\]]+)\]\s*(.+?)(?:\s*\(threadId:\s*[^)]+\))?(?::\s*.*)?$/;
const DECISION_HEADER_PATTERN = /^\[Decision resolved:\s*(.+?)\]$/;
const ROUTINE_HEADER_PATTERN = /^\[Routine update(?::\s*(.+?))?\](?:\s*\(threadId:\s*[^)]+\))?$/;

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

  return null;
}
