import { describe, expect, it } from "vite-plus/test";

import { findWebServerUpdate } from "./WebServerUpdateCheckControl";

const RELEASE_INDEX_URL =
  "https://api.github.com/repos/LieuGroup/t3code/releases?per_page=100&page=1";

function releaseFeed(tags: ReadonlyArray<{ tag_name: string; draft?: boolean }>): typeof fetch {
  return (async () => Response.json(tags)) as unknown as typeof fetch;
}

describe("findWebServerUpdate", () => {
  it("finds a newer nightly for a nightly server", async () => {
    const fetchImpl = releaseFeed([
      { tag_name: "v1.2.4-nightly.20260912.9" },
      { tag_name: "v1.2.4-nightly.20260911.8" },
      { tag_name: "v1.2.3" },
    ]);
    expect(await findWebServerUpdate("1.2.4-nightly.20260911.8", { fetchImpl })).toBe(
      "1.2.4-nightly.20260912.9",
    );
  });

  it("returns null when the nightly server already runs the newest nightly", async () => {
    const fetchImpl = releaseFeed([
      { tag_name: "v1.2.4-nightly.20260912.9" },
      { tag_name: "v1.2.4-nightly.20260911.8" },
    ]);
    expect(await findWebServerUpdate("1.2.4-nightly.20260912.9", { fetchImpl })).toBeNull();
  });

  it("finds a newer stable release for a stable server", async () => {
    const fetchImpl = releaseFeed([
      { tag_name: "v1.2.4-nightly.20260912.9" },
      { tag_name: "v1.2.4" },
      { tag_name: "v1.2.3" },
    ]);
    expect(await findWebServerUpdate("1.2.3", { fetchImpl })).toBe("1.2.4");
  });

  it("ignores draft releases", async () => {
    const fetchImpl = releaseFeed([{ tag_name: "v1.2.4", draft: true }, { tag_name: "v1.2.3" }]);
    expect(await findWebServerUpdate("1.2.3", { fetchImpl })).toBeNull();
  });

  it("throws a clear message when the release index answers with an error", async () => {
    const fetchImpl = (async () => new Response(null, { status: 403 })) as unknown as typeof fetch;
    await expect(findWebServerUpdate("1.2.3", { fetchImpl })).rejects.toThrow(
      `Release check failed: ${RELEASE_INDEX_URL} answered 403.`,
    );
  });
});
