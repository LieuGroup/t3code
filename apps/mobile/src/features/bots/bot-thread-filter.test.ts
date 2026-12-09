import { describe, expect, it } from "vite-plus/test";

import {
  excludeBotProjects,
  excludeBotThreads,
  excludeTrackedBotWorkerThreads,
  isBotProjectId,
} from "./bot-thread-filter";

describe("bot thread filter", () => {
  it("recognizes only synthetic bot projects", () => {
    expect(isBotProjectId("project:bot:chief-of-staff")).toBe(true);
    expect(isBotProjectId("project-1")).toBe(false);
    expect(isBotProjectId("my-project:bot:x")).toBe(false);
    expect(isBotProjectId(null)).toBe(false);
    expect(isBotProjectId(undefined)).toBe(false);
  });

  it("drops bot sessions and keeps ordinary threads in order", () => {
    const threads = [
      { id: "a", projectId: "project-1" },
      { id: "b", projectId: "project:bot:1" },
      { id: "c", projectId: null },
    ];
    expect(excludeBotThreads(threads).map((thread) => thread.id)).toEqual(["a", "c"]);
  });

  it("drops bot projects", () => {
    const projects = [{ id: "project:bot:1" }, { id: "project-2" }];
    expect(excludeBotProjects(projects)).toEqual([{ id: "project-2" }]);
  });

  it("returns the same list when nothing is a bot's, so memoized consumers keep their input", () => {
    const threads = [{ projectId: "project-1" }];
    const projects = [{ id: "project-1" }];
    expect(excludeBotThreads(threads)).toBe(threads);
    expect(excludeBotProjects(projects)).toBe(projects);
  });

  it("drops tracked bot worker threads by scoped key and keeps the rest in order", () => {
    const threads = [
      { environmentId: "env-1", id: "a" },
      { environmentId: "env-1", id: "worker-1" },
      { environmentId: "env-2", id: "worker-1" },
      { environmentId: "env-2", id: "b" },
    ];
    const hiddenKeys = new Set(["env-1:worker-1", "env-2:worker-1"]);
    expect(excludeTrackedBotWorkerThreads(threads, hiddenKeys).map((thread) => thread.id)).toEqual([
      "a",
      "b",
    ]);
  });

  it("keeps a same-id thread on an environment with no tracked worker", () => {
    const threads = [{ environmentId: "env-2", id: "worker-1" }];
    const hiddenKeys = new Set(["env-1:worker-1"]);
    expect(excludeTrackedBotWorkerThreads(threads, hiddenKeys)).toBe(threads);
  });

  it("returns the same list when no worker keys are hidden", () => {
    const threads = [{ environmentId: "env-1", id: "a" }];
    expect(excludeTrackedBotWorkerThreads(threads, new Set())).toBe(threads);
  });
});
