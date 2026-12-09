import { useAtomValue } from "@effect/atom-react";
import type { BotProfile, EnvironmentId } from "@t3tools/contracts";
import {
  ChevronDownIcon,
  MoreHorizontalIcon,
  PencilIcon,
  PinIcon,
  PinOffIcon,
  StarIcon,
  Trash2Icon,
} from "lucide-react";
import { useState } from "react";

import { requestConfirmDialog } from "~/confirmDialog";
import { cn } from "~/lib/utils";
import { botPlatformEnvironment } from "~/state/botPlatform";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { Textarea } from "../ui/textarea";
import { BotAvatar } from "./BotAvatar";
import { BotAvatarPicker } from "./BotAvatarPicker";
import { BotModelSelect } from "./BotModelSelect";

function BotQuickEdit({
  environmentId,
  bot,
  onDone,
}: {
  readonly environmentId: EnvironmentId;
  readonly bot: BotProfile;
  readonly onDone: () => void;
}) {
  const [name, setName] = useState(bot.name);
  const [description, setDescription] = useState(bot.description);
  const [instructions, setInstructions] = useState(bot.instructions);
  const [avatar, setAvatar] = useState(bot.avatar);
  const [modelSelection, setModelSelection] = useState(bot.modelSelection);
  const [coderModelSelection, setCoderModelSelection] = useState(bot.coderModelSelection ?? null);
  const [loopModelSelection, setLoopModelSelection] = useState(bot.loopModelSelection ?? null);
  const [showRoleOverrides, setShowRoleOverrides] = useState(
    bot.coderModelSelection !== null || bot.loopModelSelection !== null,
  );
  const [busy, setBusy] = useState(false);
  const update = useAtomCommand(botPlatformEnvironment.botsUpdate);
  const trimmedName = name.trim();

  const save = async () => {
    if (trimmedName.length === 0 || busy) return;
    setBusy(true);
    const result = await update({
      environmentId,
      input: {
        botId: bot.id,
        name: trimmedName,
        description,
        instructions,
        avatar,
        modelSelection,
        coderModelSelection,
        loopModelSelection,
      },
    });
    setBusy(false);
    if (result._tag === "Success") onDone();
  };

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <div className="flex items-center gap-3">
        <BotAvatar avatar={avatar} size="lg" />
        <Input aria-label={"Name"} value={name} onChange={(event) => setName(event.target.value)} />
      </div>
      <BotAvatarPicker value={avatar} onChange={setAvatar} />
      <Input
        aria-label={"Role"}
        placeholder={"Role"}
        value={description}
        onChange={(event) => setDescription(event.target.value)}
      />
      <Textarea
        aria-label={"Instructions"}
        placeholder={"How this bot should work and talk."}
        rows={4}
        value={instructions}
        onChange={(event) => setInstructions(event.target.value)}
      />
      <div className="flex flex-col gap-1">
        <Label>Engine</Label>
        <BotModelSelect
          environmentId={environmentId}
          value={modelSelection}
          onChange={setModelSelection}
          ariaLabel={"Engine"}
        />
      </div>
      <div className="flex flex-col gap-2">
        <button
          type="button"
          aria-expanded={showRoleOverrides}
          onClick={() => setShowRoleOverrides((current) => !current)}
          className="inline-flex w-fit cursor-pointer items-center gap-1 rounded-sm text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <ChevronDownIcon
            aria-hidden
            className={cn(
              "size-3.5 shrink-0 transition-transform",
              !showRoleOverrides && "-rotate-90",
            )}
          />
          <span>Role overrides</span>
        </button>
        {showRoleOverrides ? (
          <div className="flex flex-col gap-2.5 border-s border-border ps-3">
            <div className="flex flex-col gap-1">
              <Label>Worker engine</Label>
              <BotModelSelect
                environmentId={environmentId}
                value={coderModelSelection}
                onChange={setCoderModelSelection}
                defaultLabel={"Same as main engine"}
                ariaLabel={"Worker engine"}
              />
            </div>
            <div className="flex flex-col gap-1">
              <Label>Routine engine</Label>
              <BotModelSelect
                environmentId={environmentId}
                value={loopModelSelection}
                onChange={setLoopModelSelection}
                defaultLabel={"Same as main engine"}
                ariaLabel={"Routine engine"}
              />
            </div>
          </div>
        ) : null}
      </div>
      <div className="flex justify-end gap-1">
        <Button size="xs" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
        <Button size="xs" type="submit" disabled={busy || trimmedName.length === 0}>
          Save
        </Button>
      </div>
    </form>
  );
}

export function BotInspectorIdentity({
  environmentId,
  bot,
}: {
  readonly environmentId: EnvironmentId;
  readonly bot: BotProfile;
}) {
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const canOperate = useAtomValue(botPlatformEnvironment.botsUpdate.permissionAtom(environmentId));
  const setRosterPrefs = useAtomCommand(botPlatformEnvironment.botsSetRosterPrefs);
  const setPrimary = useAtomCommand(botPlatformEnvironment.botsSetPrimary);
  const deleteBot = useAtomCommand(botPlatformEnvironment.botsDelete);
  const pinned = bot.pinnedAt !== null;

  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    await action();
    setBusy(false);
  };

  const confirmDelete = async () => {
    const confirmed = await (requestConfirmDialog(`Delete ${bot.name}? This cannot be undone.`, {
      variant: "destructive",
    }) ?? Promise.resolve(false));
    if (confirmed) await run(() => deleteBot({ environmentId, input: { botId: bot.id } }));
  };

  if (editing) {
    return (
      <BotQuickEdit environmentId={environmentId} bot={bot} onDone={() => setEditing(false)} />
    );
  }

  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex items-start gap-2.5">
        <BotAvatar avatar={bot.avatar} size="lg" primary={bot.isPrimary} />
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-sm font-semibold text-foreground">{bot.name}</span>
          {bot.description.length > 0 ? (
            <span className="truncate text-xs text-muted-foreground">{bot.description}</span>
          ) : null}
          {bot.modelSelection !== null ||
          bot.coderModelSelection !== null ||
          bot.loopModelSelection !== null ? (
            <span className="truncate font-mono text-2xs text-muted-foreground">
              {[
                bot.modelSelection?.model,
                bot.coderModelSelection ? `workers: ${bot.coderModelSelection.model}` : null,
                bot.loopModelSelection ? `routines: ${bot.loopModelSelection.model}` : null,
              ]
                .filter((part): part is string => part !== null && part !== undefined)
                .join(" · ")}
            </span>
          ) : null}
        </div>
        {canOperate ? (
          <div className="flex shrink-0 items-center gap-1">
            <Button size="xs" variant="outline" onClick={() => setEditing(true)}>
              <PencilIcon />
              Edit
            </Button>
            <Menu>
              <MenuTrigger
                render={
                  <Button
                    size="icon-xs"
                    variant="outline"
                    disabled={busy}
                    aria-label={"More bot actions"}
                  />
                }
              >
                <MoreHorizontalIcon />
              </MenuTrigger>
              <MenuPopup align="end">
                <MenuItem
                  disabled={busy}
                  onClick={() =>
                    void run(() =>
                      setRosterPrefs({
                        environmentId,
                        input: { prefs: [{ botId: bot.id, pinned: !pinned }] },
                      }),
                    )
                  }
                >
                  {pinned ? <PinOffIcon /> : <PinIcon />}
                  {pinned ? "Unpin" : "Pin"}
                </MenuItem>
                {bot.isPrimary ? null : (
                  <MenuItem
                    disabled={busy}
                    onClick={() =>
                      void run(() => setPrimary({ environmentId, input: { botId: bot.id } }))
                    }
                  >
                    <StarIcon />
                    Make primary
                  </MenuItem>
                )}
                <MenuSeparator />
                <MenuItem
                  variant="destructive"
                  disabled={busy}
                  onClick={() => void confirmDelete()}
                >
                  <Trash2Icon />
                  Delete
                </MenuItem>
              </MenuPopup>
            </Menu>
          </div>
        ) : null}
      </div>
      {bot.instructions.length > 0 ? (
        <p className="line-clamp-3 text-xs whitespace-pre-wrap text-muted-foreground">
          {bot.instructions}
        </p>
      ) : null}
    </div>
  );
}
