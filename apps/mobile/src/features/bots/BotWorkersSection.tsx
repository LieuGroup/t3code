import type { BotTrackedWorker, BotTrackedWorkerState, ThreadId } from "@t3tools/contracts";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { SettingsSection } from "../settings/components/SettingsSection";

/** Enough rows to see what a bot is doing without turning Setup into a log viewer. */
const MAX_VISIBLE_WORKERS = 8;

const WORKER_STATE_STYLES: Readonly<
  Record<BotTrackedWorkerState, { readonly label: string; readonly className: string }>
> = {
  running: { label: "Running", className: "bg-primary/15 text-primary-text" },
  waiting_approval: {
    label: "Waiting approval",
    className: "bg-warning/20 text-warning-foreground",
  },
  completed: { label: "Completed", className: "bg-subtle-strong text-foreground-muted" },
  failed: { label: "Failed", className: "bg-danger/15 text-danger-foreground" },
  cancelled: { label: "Cancelled", className: "bg-subtle text-foreground-muted" },
};

const isActiveWorker = (worker: BotTrackedWorker): boolean =>
  worker.state === "running" || worker.state === "waiting_approval";

/** Flattens inline markdown so a worker summary stays one calm line, matching the web list. */
function stripInlineMarkdown(text: string): string {
  return text
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/<https?:\/\/[^>\s]+>/g, "")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/^#+\s*/gm, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * The worker threads a bot launched, newest and active first. Tapping one opens its thread, so a
 * phone user can watch the work instead of only reading the bot's summary of it.
 */
export function BotWorkersSection(props: {
  readonly workers: ReadonlyArray<BotTrackedWorker>;
  readonly onOpenWorkerThread: (threadId: ThreadId) => void;
}) {
  if (props.workers.length === 0) return null;
  const sorted = [...props.workers].sort((left, right) => {
    const activeDiff = Number(isActiveWorker(right)) - Number(isActiveWorker(left));
    if (activeDiff !== 0) return activeDiff;
    return (
      right.updatedAt.localeCompare(left.updatedAt) || right.createdAt.localeCompare(left.createdAt)
    );
  });
  const visible = sorted.slice(0, MAX_VISIBLE_WORKERS);
  const activeCount = props.workers.filter(isActiveWorker).length;
  return (
    <View className="gap-2">
      <View className="flex-row items-center justify-between gap-2 px-1">
        <Text className="font-t3-medium text-xs text-foreground-muted">{"Workers"}</Text>
        <Text className="text-2xs text-foreground-muted">
          {activeCount === 0 ? `${props.workers.length} total` : `${activeCount} active`}
        </Text>
      </View>
      <SettingsSection>
        {visible.map((worker, index) => {
          const state = WORKER_STATE_STYLES[worker.state];
          const summary =
            worker.lastSummary === null ? "" : stripInlineMarkdown(worker.lastSummary);
          return (
            <Pressable
              key={worker.workerThreadId}
              accessibilityRole="button"
              accessibilityLabel={`${worker.purpose}, ${state.label}`}
              onPress={() => props.onOpenWorkerThread(worker.workerThreadId)}
              className={`flex-row items-start gap-3 px-4 py-3 active:opacity-70 ${
                index > 0 ? "border-t border-border-subtle" : ""
              }`}
            >
              <View className="min-w-0 flex-1 gap-0.5">
                <Text className="font-t3-medium text-sm text-foreground" numberOfLines={1}>
                  {worker.purpose}
                </Text>
                {summary.length === 0 ? null : (
                  <Text className="text-xs text-foreground-muted" numberOfLines={2}>
                    {summary}
                  </Text>
                )}
              </View>
              <Text
                className={`self-start overflow-hidden rounded-full px-2 py-0.5 font-t3-medium text-2xs ${state.className}`}
              >
                {state.label}
              </Text>
            </Pressable>
          );
        })}
      </SettingsSection>
      {sorted.length > visible.length ? (
        <Text className="px-1 text-2xs text-foreground-muted">
          {`${sorted.length - visible.length} older workers hidden`}
        </Text>
      ) : null}
    </View>
  );
}
