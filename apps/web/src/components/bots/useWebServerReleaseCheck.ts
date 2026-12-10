import { useAtomValue } from "@effect/atom-react";
import type { ServerConfig } from "@t3tools/contracts";
import { compareSemverVersions } from "@t3tools/shared/semver";
import { useEffect, useRef, useState } from "react";

import { isElectron } from "~/env";
import { useStableCallback } from "~/hooks/useStableCallback";
import { primaryServerConfigAtom } from "~/state/server";
import { resolveServerSelfUpdateCapability } from "~/versionSkew";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { findWebServerUpdate } from "./WebServerUpdateCheckControl";

/** How often a mounted sidebar re-reads the fork's release index. */
const RELEASE_CHECK_INTERVAL_MS = 10 * 60_000;

export interface WebServerReleaseSupport {
  readonly supported: boolean;
  readonly serverVersion: string | null;
}

/**
 * A browser reaches the native self-update flow only when its server says it updates itself.
 * Desktop has its own updater, so it never uses this path.
 */
export function resolveWebServerReleaseSupport(
  serverConfig: Pick<ServerConfig, "environment"> | null,
  electron: boolean,
): WebServerReleaseSupport {
  const serverVersion = serverConfig?.environment.serverVersion ?? null;
  return {
    supported:
      !electron &&
      resolveServerSelfUpdateCapability(serverConfig) !== null &&
      Boolean(serverVersion),
    serverVersion,
  };
}

/** A found release only counts while it is newer than the server now running. */
export function isNewerWebServerRelease(
  foundVersion: string | null,
  serverVersion: string | null,
): boolean {
  if (foundVersion === null || serverVersion === null) return false;
  return compareSemverVersions(foundVersion, serverVersion) > 0;
}

export interface WebServerReleaseCheck {
  readonly supported: boolean;
  /** The newer release on the server's own channel, or null when it runs the newest one. */
  readonly availableVersion: string | null;
  readonly isChecking: boolean;
  /** Resolves to the newer release, or null when up to date, unsupported or the check failed. */
  readonly checkNow: (options?: { readonly quiet?: boolean }) => Promise<string | null>;
}

/**
 * The fork's releases for the server this browser talks to. Web served by its own server never
 * sees a client/server version mismatch, so this is the only way a browser learns of a newer
 * build; `SidebarUpdatePill` feeds it to `useUpdateEverything` and the server updates itself.
 */
export function useWebServerReleaseCheck(): WebServerReleaseCheck {
  const serverConfig = useAtomValue(primaryServerConfigAtom);
  const { supported, serverVersion } = resolveWebServerReleaseSupport(serverConfig, isElectron);
  const [foundVersion, setFoundVersion] = useState<string | null>(null);
  const [isChecking, setIsChecking] = useState(false);
  const inFlight = useRef<AbortController | null>(null);

  const checkNow = useStableCallback(async (options?: { readonly quiet?: boolean }) => {
    if (serverVersion === null) return null;
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    setIsChecking(true);
    try {
      const version = await findWebServerUpdate(serverVersion, { signal: controller.signal });
      if (controller.signal.aborted) return null;
      setFoundVersion(version);
      if (!options?.quiet && version === null) {
        toastManager.add({
          type: "info",
          title: "Up to date",
          description: `Running ${serverVersion}.`,
        });
      }
      return version;
    } catch (error) {
      if (controller.signal.aborted) return null;
      if (!options?.quiet) {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: "Could not check for updates",
            description: error instanceof Error ? error.message : String(error),
          }),
        );
      }
      return null;
    } finally {
      if (inFlight.current === controller) {
        inFlight.current = null;
        setIsChecking(false);
      }
    }
  });

  // Check once when the server becomes reachable, then every ten minutes while mounted.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the periodic release poll in step with the mounted sidebar
  useEffect(() => {
    if (!supported || serverVersion === null) return;
    void checkNow({ quiet: true });
    const timer = setInterval(() => void checkNow({ quiet: true }), RELEASE_CHECK_INTERVAL_MS);
    return () => {
      clearInterval(timer);
      inFlight.current?.abort();
      inFlight.current = null;
    };
  }, [supported, serverVersion, checkNow]);

  return {
    supported,
    // A completed server update moves `serverVersion` past the offer, so it disappears at once.
    availableVersion: isNewerWebServerRelease(foundVersion, serverVersion) ? foundVersion : null,
    isChecking,
    checkNow,
  };
}
