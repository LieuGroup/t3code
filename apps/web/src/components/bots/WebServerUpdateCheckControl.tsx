import type {
  EnvironmentId,
  ServerConfig,
  ServerInstallation,
  ServerSelfUpdateCapability,
} from "@t3tools/contracts";
import {
  cliReleaseChannelOf,
  cliReleaseIndexPageUrl,
  newestCliReleaseVersion,
} from "@t3tools/shared/cliRelease";
import { compareSemverVersions } from "@t3tools/shared/semver";
import { type ReactNode, useEffect, useRef, useState } from "react";

import { resolveServerSelfUpdateCapability, supportsDesktopAppUpdate } from "~/versionSkew";
import { ServerUpdateAction } from "../ServerUpdateAction";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";

/** A release index entry, as GitHub's REST API returns it. */
interface ReleaseIndexEntry {
  readonly tag_name: string;
  readonly draft?: boolean | undefined;
}

function isReleaseIndexEntry(value: unknown): value is ReleaseIndexEntry {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { tag_name?: unknown }).tag_name === "string"
  );
}

/**
 * The newest release on `currentVersion`'s own channel, or null when the server already runs it.
 * GitHub's REST API sends CORS headers, so a browser can read it; the releases atom feed cannot.
 */
export async function findWebServerUpdate(
  currentVersion: string,
  options?: { readonly fetchImpl?: typeof fetch; readonly signal?: AbortSignal },
): Promise<string | null> {
  const fetchImpl = options?.fetchImpl ?? fetch;
  const url = cliReleaseIndexPageUrl(1);
  const response = await fetchImpl(url, {
    headers: { accept: "application/vnd.github+json" },
    ...(options?.signal === undefined ? {} : { signal: options.signal }),
  });
  if (!response.ok) {
    throw new Error(`Release check failed: ${url} answered ${response.status}.`);
  }
  const payload: unknown = await response.json();
  if (!Array.isArray(payload)) {
    throw new Error(`Release check failed: ${url} did not return a release list.`);
  }
  const version = newestCliReleaseVersion(
    payload.filter(isReleaseIndexEntry),
    cliReleaseChannelOf(currentVersion),
  );
  if (version === undefined) return null;
  return compareSemverVersions(version, currentVersion) > 0 ? version : null;
}

type CheckState =
  | { readonly status: "idle" }
  | { readonly status: "checking" }
  | { readonly status: "up-to-date" }
  | { readonly status: "available"; readonly version: string };

/**
 * Checks the fork's releases for a newer server build and offers the existing update action in
 * place. Web served by its own server never sees a client/server version mismatch, so this row is
 * the only way to reach the native self-update flow from a browser.
 */
export function WebServerUpdateCheckControl({
  environmentId,
  serverLabel,
  serverVersion,
  selfUpdate,
  installation,
  desktopAppUpdate,
}: {
  readonly environmentId: EnvironmentId;
  readonly serverLabel: string;
  readonly serverVersion: string;
  readonly selfUpdate: ServerSelfUpdateCapability | null;
  readonly installation?: ServerInstallation | undefined;
  readonly desktopAppUpdate?: boolean | undefined;
}) {
  const [state, setState] = useState<CheckState>({ status: "idle" });
  const inFlight = useRef<AbortController | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the in-flight release fetch in step with this component's mount
  useEffect(
    () => () => {
      inFlight.current?.abort();
      inFlight.current = null;
    },
    [],
  );

  const check = async () => {
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    setState({ status: "checking" });
    try {
      const version = await findWebServerUpdate(serverVersion, { signal: controller.signal });
      if (controller.signal.aborted) return;
      setState(version === null ? { status: "up-to-date" } : { status: "available", version });
    } catch (error) {
      if (controller.signal.aborted) return;
      setState({ status: "idle" });
      toastManager.add({
        type: "error",
        title: "Could not check for updates",
        description: error instanceof Error ? error.message : String(error),
      });
    } finally {
      if (inFlight.current === controller) inFlight.current = null;
    }
  };

  if (state.status === "available") {
    return (
      <ServerUpdateAction
        size="sm"
        environmentId={environmentId}
        serverLabel={serverLabel}
        selfUpdate={selfUpdate}
        installation={installation}
        desktopAppUpdate={desktopAppUpdate ?? false}
        targetVersion={state.version}
        label={`Update to ${state.version}`}
      />
    );
  }

  if (state.status === "checking") {
    return (
      <Button type="button" size="sm" variant="outline" disabled>
        Checking…
      </Button>
    );
  }

  if (state.status === "up-to-date") {
    return (
      <span className="flex items-center gap-2">
        <span className="text-xs text-muted-foreground">Up to date</span>
        <Button type="button" size="sm" variant="ghost-muted" onClick={() => void check()}>
          Check again
        </Button>
      </span>
    );
  }

  return (
    <Button type="button" size="sm" variant="outline" onClick={() => void check()}>
      Check for updates
    </Button>
  );
}

/**
 * The Version row's control: the update check when a browser talks to a server that can update
 * itself, and the caller's own label otherwise. Keeps the upstream row to one thin hook.
 */
export function WebServerVersionControl({
  environmentId,
  environmentLabel,
  serverConfig,
  nativeDesktop,
  fallback,
}: {
  readonly environmentId: EnvironmentId | null;
  readonly environmentLabel: string | null;
  readonly serverConfig: Pick<ServerConfig, "environment"> | null;
  readonly nativeDesktop: boolean;
  readonly fallback: ReactNode;
}) {
  const selfUpdate = resolveServerSelfUpdateCapability(serverConfig);
  const serverVersion = serverConfig?.environment.serverVersion;
  if (nativeDesktop || environmentId === null || selfUpdate === null || !serverVersion) {
    return <>{fallback}</>;
  }
  return (
    <WebServerUpdateCheckControl
      environmentId={environmentId}
      serverLabel={environmentLabel === null ? "server" : `${environmentLabel} server`}
      serverVersion={serverVersion}
      selfUpdate={selfUpdate}
      installation={serverConfig?.environment.capabilities.serverInstallation}
      desktopAppUpdate={supportsDesktopAppUpdate(serverConfig)}
    />
  );
}
