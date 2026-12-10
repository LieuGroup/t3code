import { describe, expect, it } from "vite-plus/test";

import { parseBotSystemEventMessage } from "./botSystemMessage";

describe("parseBotSystemEventMessage", () => {
  it("folds a worker update into one line", () => {
    expect(
      parseBotSystemEventMessage(
        "[Worker update]\n- [completed] Fix the flaky test (threadId: thread-1): all green",
      ),
    ).toEqual({ label: "Worker update", summary: "completed · Fix the flaky test" });
  });

  it("folds a resolved decision with its resolution", () => {
    expect(
      parseBotSystemEventMessage(
        "[Decision resolved: Spend $50 on Meta Ads]\nResolution: approve (state: pending)\nAction: mcp_tool · spend",
      ),
    ).toEqual({
      label: "Decision resolved",
      summary: "Spend $50 on Meta Ads · approve",
    });
  });

  it("names the routine that reported back", () => {
    expect(
      parseBotSystemEventMessage(
        "[Routine update: Daily digest] (threadId: thread-2)\nNo new items today.",
      ),
    ).toEqual({ label: "Routine · Daily digest", summary: "No new items today." });
  });

  it("recognizes a ticket execution prompt", () => {
    expect(
      parseBotSystemEventMessage(
        "[Internal Ticket #1: Parallel migration]\nMove the schema in parallel.\n\nYou are LilBot...",
      ),
    ).toEqual({ label: "Ticket #1", summary: "Parallel migration" });
  });

  it("recognizes a ticket escalation notification", () => {
    expect(
      parseBotSystemEventMessage(
        "[Ticket #2 needs input] Choose a database: Postgres or SQLite?\n\nThe ticket thread owns the details.",
      ),
    ).toEqual({
      label: "Ticket #2",
      summary: "Choose a database: Postgres or SQLite?",
    });
  });

  it("recognizes a failed ticket notification", () => {
    expect(
      parseBotSystemEventMessage("[Ticket #3 failed] Deploy failed: missing credentials"),
    ).toEqual({ label: "Ticket #3", summary: "Deploy failed: missing credentials" });
  });

  it("recognizes a paused schedule from the loop circuit breaker", () => {
    expect(
      parseBotSystemEventMessage(
        "[Loop circuit breaker: broken-preflight]\nThis trigger was auto-paused after 3 consecutive failures.",
      ),
    ).toEqual({ label: "Schedule paused", summary: "broken-preflight" });
  });

  it("leaves ordinary user text alone", () => {
    expect(parseBotSystemEventMessage("Please fix the login page.")).toBeNull();
  });
});
