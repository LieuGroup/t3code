import { ChevronDownIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { cn } from "~/lib/utils";

export const BOT_INSPECTOR_SETTINGS_LINK_CLASS =
  "text-xs text-muted-foreground hover:text-foreground hover:underline";

export function BotInspectorSection({
  title,
  summary,
  defaultOpen = false,
  alwaysOpen = false,
  settingsLink,
  open,
  onOpenChange,
  children,
}: {
  readonly title: string;
  readonly summary?: ReactNode;
  readonly defaultOpen?: boolean;
  readonly alwaysOpen?: boolean;
  readonly settingsLink?: ReactNode;
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  readonly children: ReactNode;
}) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen);
  const expanded = alwaysOpen || (open ?? uncontrolledOpen);
  const toggle = () => {
    if (alwaysOpen) return;
    const next = !expanded;
    if (onOpenChange !== undefined) onOpenChange(next);
    else setUncontrolledOpen(next);
  };
  return (
    <section
      className="flex flex-col border-b border-border last:border-b-0"
      data-slot="bot-inspector-section"
    >
      <div className="flex items-center gap-2 px-3 py-2">
        {alwaysOpen ? (
          <h3 className="min-w-0 flex-1 text-xs font-semibold text-foreground">{title}</h3>
        ) : (
          <button
            type="button"
            aria-expanded={expanded}
            onClick={toggle}
            className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            <ChevronDownIcon
              aria-hidden
              className={cn(
                "size-3.5 shrink-0 text-muted-foreground transition-transform",
                !expanded && "-rotate-90",
              )}
            />
            <span className="shrink-0 text-xs font-semibold text-foreground">{title}</span>
            {summary !== undefined ? (
              <span className="min-w-0 truncate text-2xs text-muted-foreground">{summary}</span>
            ) : null}
          </button>
        )}
        {settingsLink}
      </div>
      {expanded ? <div className="flex flex-col gap-2 px-3 pb-3">{children}</div> : null}
    </section>
  );
}
