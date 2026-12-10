import { EnvironmentId, type ServerSelfUpdateCapability } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  isNewerWebServerRelease,
  resolveWebServerReleaseSupport,
} from "./useWebServerReleaseCheck";

function serverConfig(
  serverVersion: string,
  selfUpdate: ServerSelfUpdateCapability | undefined,
): Parameters<typeof resolveWebServerReleaseSupport>[0] {
  return {
    environment: {
      environmentId: EnvironmentId.make("primary"),
      label: "primary",
      platform: { os: "linux", arch: "x64" },
      serverVersion,
      capabilities: {
        repositoryIdentity: true,
        ...(selfUpdate ? { serverSelfUpdate: selfUpdate } : {}),
      },
    },
  };
}

describe("resolveWebServerReleaseSupport", () => {
  it("supports a browser talking to a server that updates itself", () => {
    expect(resolveWebServerReleaseSupport(serverConfig("1.2.3", "respawn"), false)).toEqual({
      supported: true,
      serverVersion: "1.2.3",
    });
  });

  it("never supports the desktop app, which has its own updater", () => {
    expect(resolveWebServerReleaseSupport(serverConfig("1.2.3", "respawn"), true).supported).toBe(
      false,
    );
  });

  it("does not support a server without a self-update capability", () => {
    expect(resolveWebServerReleaseSupport(serverConfig("1.2.3", undefined), false).supported).toBe(
      false,
    );
  });

  it("does not support a browser with no server config yet", () => {
    expect(resolveWebServerReleaseSupport(null, false)).toEqual({
      supported: false,
      serverVersion: null,
    });
  });
});

describe("isNewerWebServerRelease", () => {
  it("keeps a release newer than the running server", () => {
    expect(isNewerWebServerRelease("1.2.4", "1.2.3")).toBe(true);
  });

  it("drops the offer once the server runs that release", () => {
    expect(isNewerWebServerRelease("1.2.4", "1.2.4")).toBe(false);
  });

  it("drops an offer the server has moved past", () => {
    expect(isNewerWebServerRelease("1.2.4", "1.2.5")).toBe(false);
  });

  it("compares nightly builds by build number", () => {
    expect(isNewerWebServerRelease("1.2.4-nightly.20260912.9", "1.2.4-nightly.20260911.8")).toBe(
      true,
    );
    expect(isNewerWebServerRelease("1.2.4-nightly.20260911.8", "1.2.4-nightly.20260912.9")).toBe(
      false,
    );
  });

  it("has nothing to offer without a found release or a running server", () => {
    expect(isNewerWebServerRelease(null, "1.2.3")).toBe(false);
    expect(isNewerWebServerRelease("1.2.4", null)).toBe(false);
  });
});
