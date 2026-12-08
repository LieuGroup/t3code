import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type {
  BotDecision,
  BotDecisionId,
  BotDecisionResolveInput,
  BotId,
  EnvironmentId,
  ThreadId,
} from "@t3tools/contracts";
import { useState } from "react";

import { botPlatformEnvironment } from "~/state/botPlatform";
import { useAtomCommand } from "~/state/use-atom-command";
import { toastManager } from "../ui/toast";
import { useTrackBotUsage } from "./useBotPlatform";

export interface ResolveBotDecisionTarget {
  readonly environmentId: EnvironmentId;
  readonly botId: BotId;
  readonly botName: string;
  readonly targetThreadId: ThreadId;
  readonly decisions: ReadonlyArray<BotDecision>;
}

export function useResolveBotDecision(target: ResolveBotDecisionTarget | null) {
  const [busyDecisionId, setBusyDecisionId] = useState<BotDecisionId | null>(null);
  const canResolve = useAtomValue(
    botPlatformEnvironment.decisionsResolve.permissionAtom(target?.environmentId ?? null),
  );
  const resolveDecision = useAtomCommand(botPlatformEnvironment.decisionsResolve, {
    reportFailure: false,
  });
  const trackUsage = useTrackBotUsage();

  const resolve = async (input: BotDecisionResolveInput) => {
    if (target === null || !canResolve || busyDecisionId !== null) return false;
    const { environmentId, botId, botName, targetThreadId, decisions } = target;
    setBusyDecisionId(input.decisionId);
    const result = await resolveDecision({ environmentId, input });
    setBusyDecisionId(null);

    const decision = decisions.find((entry) => entry.id === input.decisionId);
    trackUsage(environmentId, {
      category: "ui",
      eventType: "ui.decision_resolved",
      botId,
      threadId: targetThreadId,
      outcome: result._tag === "Success" ? "ok" : "error",
      payload: { resolution: input.resolution },
    });

    if (result._tag !== "Success") {
      if (!isAtomCommandInterrupted(result)) {
        const detail = errorDisplayMessage(squashAtomCommandFailure(result));
        toastManager.add({
          type: "error",
          title: "Couldn't update approval",
          ...(detail !== null ? { description: detail } : {}),
        });
      }
      return false;
    }

    const { executionOutcome, promotedActionClass } = result.value;
    if (input.resolution === "tweak") {
      toastManager.add({
        type: "info",
        title: `Tweak sent to ${botName}`,
        ...(decision !== undefined ? { description: decision.title } : {}),
      });
      return true;
    }

    if (input.resolution === "reject") {
      toastManager.add({
        type: "info",
        title: "Rejected",
        ...(decision !== undefined ? { description: decision.title } : {}),
      });
      return true;
    }

    if (executionOutcome !== undefined && executionOutcome !== null) {
      if (!executionOutcome.ok) {
        toastManager.add({
          type: "error",
          title: "Approved, but execution failed",
          description:
            executionOutcome.error ?? decision?.title ?? "The tool call returned an error.",
        });
        return true;
      }
      toastManager.add({
        type: "success",
        title:
          promotedActionClass !== null
            ? "Approved, executed & auto-allowed"
            : "Approved & executed",
        ...(decision !== undefined ? { description: decision.title } : {}),
      });
      return true;
    }

    toastManager.add({
      type: "success",
      title:
        promotedActionClass !== null ? "Approved & auto-allowed" : `Approved, notifying ${botName}`,
      ...(decision !== undefined ? { description: decision.title } : {}),
    });
    return true;
  };

  return { busyDecisionId, canResolve, resolve };
}
