import {
  formatBotStateValue,
  parseBotStateEntries,
  selectPendingBotDecisions,
} from "@t3tools/client-runtime/state/bot-platform-cockpit";
import type {
  BotCockpitAppSnapshot,
  BotDecision,
  BotDecisionResolution,
  BotProfile,
} from "@t3tools/contracts";
import { useEffect, useRef, useState } from "react";
import { ScrollView, View } from "react-native";
import { WebView, type WebViewMessageEvent } from "react-native-webview";

import { RelativeTime } from "../../components/RelativeTime";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { IconButton } from "../../components/ui/IconButton";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { useStableCallback } from "../../lib/useStableCallback";
import { webViewDecelerationRate } from "../../lib/webViewDecelerationRate";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { BotDecisionCard } from "./BotDecisionCard";
import {
  buildCockpitStateMessage,
  COCKPIT_BRIDGE_MIN_ACTION_INTERVAL_MS,
  injectCockpitCsp,
  parseCockpitBridgeMessage,
} from "./bot-cockpit-bridge";

type CockpitViewMode = "cockpit" | "state";

/** How long a cockpit document gets to post `t3bot:ready` before the pane offers a reload. */
const COCKPIT_BRIDGE_READY_TIMEOUT_MS = 8_000;

const BUILD_COCKPIT_PROMPT =
  'Build a clean, minimal Living Cockpit in app/index.html inside your workspace. Listen for window "message" events with type "t3bot:state" (which provides botId, versionHash, theme ("light"|"dark"), state, and decisions), adapt to light/dark theme, post { type: "t3bot:ready" } on load, and use { type: "t3bot:sendPrompt", prompt } or { type: "t3bot:triggerRun", triggerId } for interactive actions. Decisions are always approved from the host UI.';

/**
 * Runs before any bot-authored script: a WebView has no `window.parent` frame, so the shim maps
 * the iframe postMessage protocol bot apps are written against onto the native bridge. Only the
 * three host-bound messages travel to native; a pushed `t3bot:state` still reaches page listeners.
 */
const COCKPIT_BRIDGE_SHIM = `(function () {
  var nativePostMessage = typeof window.postMessage === "function" ? window.postMessage.bind(window) : null;
  var forward = function (message) {
    try {
      var bridge = window.ReactNativeWebView;
      if (bridge && typeof bridge.postMessage === "function") bridge.postMessage(JSON.stringify(message));
    } catch (error) {}
  };
  var isHostBound = function (message) {
    if (!message || typeof message !== "object") return false;
    var type = message.type;
    return type === "t3bot:ready" || type === "t3bot:sendPrompt" || type === "t3bot:triggerRun";
  };
  var relay = function (message, targetOrigin) {
    if (isHostBound(message)) {
      forward(message);
      return;
    }
    if (nativePostMessage) nativePostMessage(message, targetOrigin || "*");
  };
  window.postMessage = relay;
  try {
    window.parent.postMessage = relay;
  } catch (error) {}
})();
true;`;

/** JSON is a JS literal except for the two line separators older engines reject unescaped. */
function scriptLiteral(json: string): string {
  return json.replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
}

function PendingDecisions(props: {
  readonly botName: string;
  readonly decisions: ReadonlyArray<BotDecision>;
  readonly onResolveDecision: (
    decision: BotDecision,
    resolution: BotDecisionResolution,
    note?: string,
  ) => void;
}) {
  if (props.decisions.length === 0) return null;
  return (
    <View className="gap-3">
      <View className="flex-row items-center justify-between px-1">
        <Text className="font-t3-bold text-sm text-foreground">{"Waiting on you"}</Text>
        <Text className="text-xs text-foreground-muted">{props.decisions.length}</Text>
      </View>
      {props.decisions.map((decision) => (
        <BotDecisionCard
          key={decision.id}
          decision={decision}
          botName={props.botName}
          onResolve={(resolution, note) => props.onResolveDecision(decision, resolution, note)}
        />
      ))}
    </View>
  );
}

function StateCards(props: { readonly snapshot: BotCockpitAppSnapshot | null }) {
  const stateViews = parseBotStateEntries(props.snapshot?.state ?? []);
  if (stateViews.length === 0) return null;
  return (
    <View className="gap-3">
      <Text className="px-1 font-t3-bold text-sm text-foreground">{"State"}</Text>
      <View className="flex-row flex-wrap gap-2">
        {stateViews.map((view) => (
          <View
            key={view.key}
            className="min-w-[45%] flex-1 gap-1 rounded-2xl border border-border-subtle bg-grouped-card p-3"
          >
            <Text className="text-2xs text-foreground-muted" numberOfLines={1}>
              {view.key}
            </Text>
            <Text className="font-t3-medium text-base text-foreground" numberOfLines={3}>
              {formatBotStateValue(view.value) || "None"}
            </Text>
            {view.parsed ? null : (
              <Text className="text-2xs text-warning-foreground">{"Unreadable value"}</Text>
            )}
          </View>
        ))}
      </View>
    </View>
  );
}

function formatAssetSize(sizeBytes: number): string {
  if (sizeBytes < 1024) return `${sizeBytes} B`;
  if (sizeBytes < 1024 * 1024) return `${(sizeBytes / 1024).toFixed(1)} KB`;
  return `${(sizeBytes / (1024 * 1024)).toFixed(1)} MB`;
}

function WorkspaceApp(props: {
  readonly snapshot: BotCockpitAppSnapshot | null;
  readonly refreshing: boolean;
  readonly onRefresh: () => void;
}) {
  const assets = props.snapshot?.assets ?? [];
  const hasApp = props.snapshot?.hasApp === true;
  const updatedAt = props.snapshot?.updatedAt ?? null;
  return (
    <View className="gap-3">
      <Text className="px-1 font-t3-bold text-sm text-foreground">{"Workspace app"}</Text>
      <View className="gap-2 rounded-2xl border border-border-subtle bg-grouped-card p-4">
        <View className="flex-row items-center gap-2">
          <SymbolView
            name={hasApp ? "checkmark.circle.fill" : "circle.dashed"}
            size={16}
            tintColorClassName={hasApp ? "accent-primary" : "accent-foreground-muted"}
            type="monochrome"
          />
          <Text className="min-w-0 flex-1 text-sm text-foreground">
            {hasApp ? "App built" : "No app yet"}
          </Text>
        </View>
        <Text className="text-xs text-foreground-muted">
          {assets.length === 1 ? `${assets.length} file` : `${assets.length} files`}
        </Text>
        {assets.length === 0 ? null : (
          <View className="gap-1.5">
            {assets.map((asset) => (
              <View key={asset.path} className="flex-row items-center gap-2">
                <Text
                  className="min-w-0 flex-1 font-mono text-xs text-foreground"
                  numberOfLines={1}
                >
                  {asset.path}
                </Text>
                <Text className="shrink-0 text-xs text-foreground-muted">
                  {formatAssetSize(asset.sizeBytes)}
                </Text>
              </View>
            ))}
          </View>
        )}
        {updatedAt === null ? null : (
          <View className="flex-row items-center gap-1">
            <Text className="text-xs text-foreground-muted">{"Updated"}</Text>
            <RelativeTime timestamp={updatedAt} />
          </View>
        )}
        <Button
          label={"Refresh"}
          icon="arrow.clockwise"
          tone="secondary"
          size="compact"
          loading={props.refreshing}
          disabled={props.refreshing}
          onPress={props.onRefresh}
        />
      </View>
    </View>
  );
}

/**
 * A bot's living cockpit on a phone: the WebView running the bot's own `app/index.html` over the
 * air-gapped bridge, or the same state as cards. Chat stays the steering lane beside this pane.
 */
export function BotCockpitPane(props: {
  readonly bot: BotProfile;
  readonly snapshot: BotCockpitAppSnapshot | null;
  readonly decisions: ReadonlyArray<BotDecision>;
  readonly nowMs: number;
  readonly refreshing?: boolean;
  readonly onResolveDecision: (
    decision: BotDecision,
    resolution: BotDecisionResolution,
    note?: string,
  ) => void;
  readonly onRefresh: () => void;
  /** Omitted where the chat is already beside the pane, so no button offers to reach it. */
  readonly onSendPrompt?: (prompt?: string) => void;
  readonly onTriggerRun?: (triggerId?: string) => void;
}) {
  const { themeAppearance } = useAppearancePreferences();
  const webViewRef = useRef<WebView<object> | null>(null);
  const lastActionAtRef = useRef(0);
  const [view, setView] = useState<CockpitViewMode>("cockpit");
  const [generation, setGeneration] = useState(0);
  // Ready and timed out are recorded against the document they belong to, so a reload or a new
  // snapshot starts the watchdog over without an effect resetting state.
  const [readyKey, setReadyKey] = useState<string | null>(null);
  const [timedOutKey, setTimedOutKey] = useState<string | null>(null);

  const snapshot = props.snapshot;
  const pending = selectPendingBotDecisions(props.decisions, props.nowMs);
  const refreshing = props.refreshing === true;
  const hasApp = snapshot?.hasApp === true && (snapshot.entryHtml?.length ?? 0) > 0;
  const activeView: CockpitViewMode = hasApp ? view : "cockpit";
  const documentKey = `${snapshot?.botId ?? "none"}:${snapshot?.versionHash ?? "inline"}:${generation}`;
  const ready = readyKey === documentKey;
  const readyTimedOut = !ready && timedOutKey === documentKey;
  const stateMessage =
    hasApp && snapshot !== null
      ? buildCockpitStateMessage(snapshot, props.decisions, themeAppearance)
      : null;
  const stateJson = stateMessage === null ? null : JSON.stringify(stateMessage);
  const hardenedHtml =
    hasApp && snapshot?.entryHtml != null ? injectCockpitCsp(snapshot.entryHtml) : null;

  const pushState = useStableCallback(() => {
    if (stateJson === null) return;
    webViewRef.current?.injectJavaScript(
      `window.postMessage(${scriptLiteral(stateJson)}, "*"); true;`,
    );
  });

  const canAcceptBridgeAction = (): boolean => {
    const now = Date.now();
    if (now - lastActionAtRef.current < COCKPIT_BRIDGE_MIN_ACTION_INTERVAL_MS) return false;
    lastActionAtRef.current = now;
    return true;
  };

  const reload = () => setGeneration((value) => value + 1);

  const handleMessage = useStableCallback((event: WebViewMessageEvent) => {
    let raw: unknown;
    try {
      raw = JSON.parse(event.nativeEvent.data);
    } catch {
      return;
    }
    const message = parseCockpitBridgeMessage(raw);
    if (message === null) return;

    switch (message.type) {
      case "t3bot:ready":
        setReadyKey(documentKey);
        pushState();
        return;
      case "t3bot:sendPrompt":
        if (!canAcceptBridgeAction()) return;
        props.onSendPrompt?.(message.prompt);
        return;
      case "t3bot:triggerRun":
        if (!canAcceptBridgeAction()) return;
        props.onTriggerRun?.(message.triggerId);
        return;
    }
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- arms the bridge-ready watchdog for the mounted cockpit document
  useEffect(() => {
    if (!hasApp || activeView !== "cockpit" || ready) return;
    const timer = setTimeout(() => setTimedOutKey(documentKey), COCKPIT_BRIDGE_READY_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [hasApp, activeView, ready, documentKey]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pushes the latest bot state and decisions into the cockpit document
  useEffect(() => {
    if (!ready || activeView !== "cockpit" || stateJson === null) return;
    pushState();
  }, [ready, activeView, stateJson, pushState]);

  return (
    <View className="flex-1">
      <View className="flex-row items-center justify-between gap-2 px-4 pb-2">
        <View className="min-w-0 flex-1 flex-row items-center gap-1">
          <Text className="text-xs text-foreground-muted" numberOfLines={1}>
            {hasApp ? "Live" : "No cockpit yet"}
          </Text>
          {hasApp && snapshot?.updatedAt != null ? (
            <>
              <Text className="text-xs text-foreground-muted">{"·"}</Text>
              <RelativeTime timestamp={snapshot.updatedAt} />
            </>
          ) : null}
        </View>
        <View className="shrink-0 flex-row items-center gap-2">
          {hasApp ? (
            <SegmentedControl
              role="tab"
              size="compact"
              options={[
                { value: "cockpit", label: "Cockpit" },
                { value: "state", label: "State" },
              ]}
              selected={activeView}
              onSelect={setView}
            />
          ) : null}
          <IconButton
            icon="arrow.clockwise"
            accessibilityLabel={"Refresh cockpit"}
            disabled={refreshing}
            onPress={props.onRefresh}
          />
        </View>
      </View>

      {refreshing && snapshot === null ? (
        <View className="flex-1 items-center justify-center gap-2 p-6">
          <AppActivityIndicator />
          <Text className="text-xs text-foreground-muted">{"Loading cockpit…"}</Text>
        </View>
      ) : hasApp && snapshot !== null && hardenedHtml !== null ? (
        activeView === "cockpit" ? (
          <View className="flex-1">
            <WebView<object>
              key={documentKey}
              ref={webViewRef}
              source={{ html: hardenedHtml }}
              accessibilityLabel={`${props.bot.name} cockpit`}
              style={{ flex: 1, backgroundColor: "transparent" }}
              originWhitelist={["*"]}
              javaScriptEnabled
              domStorageEnabled={false}
              allowsLinkPreview={false}
              setSupportMultipleWindows={false}
              decelerationRate={webViewDecelerationRate}
              injectedJavaScriptBeforeContentLoaded={COCKPIT_BRIDGE_SHIM}
              // The cockpit is air-gapped: only its own document may load.
              onShouldStartLoadWithRequest={(request) =>
                request.url === "about:blank" ||
                request.url.startsWith("data:") ||
                request.url.startsWith("file:")
              }
              onLoadStart={() => setReadyKey(null)}
              onLoadEnd={pushState}
              onMessage={handleMessage}
              onContentProcessDidTerminate={reload}
              onRenderProcessGone={reload}
            />
            {ready || readyTimedOut ? null : (
              <View pointerEvents="none" className="absolute inset-0 items-center justify-center">
                <AppActivityIndicator />
              </View>
            )}
            {readyTimedOut ? (
              <View className="absolute inset-x-4 bottom-4 flex-row items-center gap-3 rounded-2xl border border-border-subtle bg-grouped-card px-4 py-3">
                <SymbolView
                  name="exclamationmark.triangle"
                  size={18}
                  tintColorClassName="accent-warning-foreground"
                  type="monochrome"
                />
                <Text className="min-w-0 flex-1 text-sm text-foreground">
                  {"Cockpit didn't respond"}
                </Text>
                <Button label={"Retry"} tone="secondary" size="compact" onPress={reload} />
              </View>
            ) : null}
          </View>
        ) : (
          <ScrollView
            className="flex-1"
            contentContainerClassName="gap-5 px-4 py-4"
            showsVerticalScrollIndicator={false}
          >
            <PendingDecisions
              botName={props.bot.name}
              decisions={pending}
              onResolveDecision={props.onResolveDecision}
            />
            <StateCards snapshot={snapshot} />
            <WorkspaceApp snapshot={snapshot} refreshing={refreshing} onRefresh={props.onRefresh} />
          </ScrollView>
        )
      ) : (
        <ScrollView
          className="flex-1"
          contentContainerClassName="gap-5 px-4 py-4"
          showsVerticalScrollIndicator={false}
        >
          <View className="items-center gap-2 rounded-2xl border border-border-subtle bg-grouped-card px-6 py-8">
            <SymbolView
              name="square.grid.2x2"
              size={22}
              tintColorClassName="accent-foreground-muted"
              type="monochrome"
            />
            <Text className="text-center font-t3-medium text-base text-foreground">
              {`No Living Cockpit for ${props.bot.name} yet`}
            </Text>
            <Text className="text-center text-sm leading-5 text-foreground-muted">
              {
                "Bots can author an interactive dashboard at app/index.html inside their workspace to surface live state, drafts, and one-tap decisions."
              }
            </Text>
            <View className="flex-row items-center gap-3 pt-2">
              {props.onSendPrompt === undefined ? null : (
                <Button
                  label={"Ask bot to build a Cockpit"}
                  icon="plus"
                  tone="primary"
                  onPress={() => props.onSendPrompt?.(BUILD_COCKPIT_PROMPT)}
                />
              )}
              <Button
                label={"Refresh"}
                tone="text"
                loading={refreshing}
                disabled={refreshing}
                onPress={props.onRefresh}
              />
            </View>
          </View>
          <PendingDecisions
            botName={props.bot.name}
            decisions={pending}
            onResolveDecision={props.onResolveDecision}
          />
          <StateCards snapshot={snapshot} />
        </ScrollView>
      )}
    </View>
  );
}
