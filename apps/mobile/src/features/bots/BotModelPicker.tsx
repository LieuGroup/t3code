import type { BotProfile, EnvironmentId, ModelSelection } from "@t3tools/contracts";
import { useState } from "react";
import { Pressable, ScrollView } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { Sheet } from "../../components/ui/Sheet";
import { botPlatformEnvironment } from "../../state/botPlatform";
import { useEnvironmentServerConfig } from "../../state/entities";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "../settings/components/SettingsSection";
import { BOT_ENGINE_OPTIONS } from "./bot-engines";
import {
  BOT_DEFAULT_MODEL_LABEL,
  botModelKey,
  botModelLabel,
  botModelOptions,
  type BotModelOption,
} from "./bot-engines.logic";
import { botCommandError } from "./use-bot-platform";

const DEFAULT_MODEL_LABEL = `Default (${BOT_DEFAULT_MODEL_LABEL})`;

/** Every engine's models, one card per engine, with the server default on top. */
function BotModelSheet(props: {
  readonly environmentId: EnvironmentId;
  readonly bot: BotProfile;
  readonly options: ReadonlyArray<BotModelOption>;
  readonly onClose: () => void;
}) {
  const insets = useSafeAreaInsets();
  const update = useAtomCommand(botPlatformEnvironment.botsUpdate, { reportFailure: false });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const currentKey =
    props.bot.modelSelection === null ? null : botModelKey(props.bot.modelSelection);
  const choose = (selection: ModelSelection | null) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    void update({
      environmentId: props.environmentId,
      input: { botId: props.bot.id, modelSelection: selection },
    }).then((result) => {
      setBusy(false);
      if (result._tag === "Success") props.onClose();
      else setError(botCommandError(result));
    });
  };
  const groups = BOT_ENGINE_OPTIONS.filter((engine) => engine.value !== "default")
    .map((engine) => ({
      engine: engine.value,
      label: engine.label,
      options: props.options.filter((option) => option.engine === engine.value),
    }))
    .filter((group) => group.options.length > 0);
  return (
    <Sheet title={"Model"} onClose={props.onClose} dismissDisabled={busy}>
      <ScrollView
        className="flex-1 bg-sheet-solid"
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-5 p-5"
        contentContainerStyle={{ paddingBottom: insets.bottom + 20 }}
      >
        <SettingsSection>
          <ListChoiceRow
            label={DEFAULT_MODEL_LABEL}
            description={`The server picks the bot's model (${BOT_DEFAULT_MODEL_LABEL}).`}
            selected={currentKey === null}
            disabled={busy}
            onPress={() => choose(null)}
          />
        </SettingsSection>
        {groups.map((group) => (
          <SettingsSection key={group.engine} title={group.label}>
            {group.options.map((option, index) => (
              <ListChoiceRow
                key={option.key}
                label={option.label}
                selected={currentKey === option.key}
                separated={index > 0}
                disabled={busy}
                onPress={() => choose(option.selection)}
              />
            ))}
          </SettingsSection>
        ))}
        {error === null ? null : (
          <Text accessibilityRole="alert" className="px-1 text-sm text-danger-foreground">
            {error}
          </Text>
        )}
      </ScrollView>
    </Sheet>
  );
}

/** The bot's engine and model, tappable to switch it; the label is what the identity header shows. */
export function BotModelPicker(props: {
  readonly environmentId: EnvironmentId;
  readonly bot: BotProfile;
}) {
  const [open, setOpen] = useState(false);
  const options = botModelOptions(useEnvironmentServerConfig(props.environmentId)?.providers);
  const label = botModelLabel(props.bot.modelSelection, options) ?? DEFAULT_MODEL_LABEL;
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Model: ${label}`}
        accessibilityHint={"Choose the engine and model this bot runs on."}
        onPress={() => setOpen(true)}
        className="min-w-0 flex-row items-center gap-1 self-start active:opacity-70"
      >
        <Text className="shrink text-xs text-foreground-muted" numberOfLines={1}>
          {label}
        </Text>
        <SymbolView
          name="chevron.down"
          size={10}
          tintColorClassName="accent-foreground-muted"
          type="monochrome"
        />
      </Pressable>
      {open ? (
        <BotModelSheet
          environmentId={props.environmentId}
          bot={props.bot}
          options={options}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}
