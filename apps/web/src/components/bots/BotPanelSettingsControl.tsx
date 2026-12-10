import { SettingsIcon } from "lucide-react";

import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

/**
 * The compact `⚙` toggle that lives in the right panel header on bot threads, so the chat column
 * stays pure chat and Bot settings are one click away from the panel bar.
 */
export function BotPanelSettingsControl({
  active,
  onToggle,
}: {
  readonly active: boolean;
  readonly onToggle: () => void;
}) {
  return (
    <SharedTooltipTrigger
      render={
        <Button
          size="icon-xs"
          variant={active ? "secondary" : "ghost-muted"}
          aria-pressed={active}
          aria-label={"Bot settings"}
          onClick={onToggle}
        />
      }
      label={"Bot settings"}
    >
      <SettingsIcon />
    </SharedTooltipTrigger>
  );
}
