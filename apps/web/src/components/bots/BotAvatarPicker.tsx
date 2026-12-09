import {
  BotAvatarShape,
  type BotAvatar as BotAvatarValue,
  type BotAvatarColor,
} from "@t3tools/contracts";

import { cn } from "~/lib/utils";
import { BOT_AVATAR_PALETTE, BotAvatar } from "./BotAvatar";

const SHAPE_LABELS: Readonly<Record<BotAvatarShape, string>> = {
  circle: "Happy Pup",
  squircle: "Visor Boss",
  square: "Studio Builder",
  hexagon: "Astro Scout",
  diamond: "Beanie Maker",
  bell: "Zen Hoodie",
};

const CURATED_COLORS: ReadonlyArray<readonly [BotAvatarColor, string]> = [
  ["blue", "Blue"],
  ["indigo", "Indigo"],
  ["violet", "Violet"],
  ["purple", "Purple"],
  ["fuchsia", "Fuchsia"],
  ["pink", "Pink"],
  ["rose", "Rose"],
  ["red", "Red"],
  ["orange", "Orange"],
  ["amber", "Amber"],
  ["yellow", "Yellow"],
  ["lime", "Lime"],
  ["green", "Green"],
  ["emerald", "Emerald"],
  ["teal", "Teal"],
  ["cyan", "Cyan"],
  ["sky", "Sky"],
  ["gray", "Gray"],
  ["white", "White"],
  ["black", "Black"],
];

const SWATCH_BUTTON =
  "flex items-center justify-center rounded-lg border border-transparent outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-checked:border-ring aria-checked:bg-accent";

export function BotAvatarPicker({
  value,
  onChange,
}: {
  readonly value: BotAvatarValue;
  readonly onChange: (avatar: BotAvatarValue) => void;
}) {
  return (
    <div className="grid gap-3">
      <div role="radiogroup" aria-label={"Face"} className="grid grid-cols-6 gap-1.5">
        {BotAvatarShape.literals.map((shape) => (
          <button
            key={shape}
            type="button"
            role="radio"
            aria-checked={value.shape === shape}
            aria-label={SHAPE_LABELS[shape]}
            className={cn(SWATCH_BUTTON, "aspect-square p-1.5")}
            onClick={() => onChange({ ...value, shape })}
          >
            <BotAvatar avatar={{ ...value, shape }} size="md" />
          </button>
        ))}
      </div>
      <div role="radiogroup" aria-label={"Color"} className="flex flex-wrap gap-1.5">
        {CURATED_COLORS.map(([color, label]) => {
          const palette = BOT_AVATAR_PALETTE[color];
          return (
            <button
              key={color}
              type="button"
              role="radio"
              aria-checked={value.coverColor === color}
              aria-label={label}
              className={cn(SWATCH_BUTTON, "size-7 rounded-full")}
              onClick={() => onChange({ ...value, coverColor: color })}
            >
              <span
                aria-hidden="true"
                className="size-5 rounded-full ring-1 ring-black/15"
                style={{
                  background: `linear-gradient(135deg, ${palette.hi}, ${palette.lo})`,
                }}
              />
            </button>
          );
        })}
      </div>
    </div>
  );
}
