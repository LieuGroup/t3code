import type {
  BotAvatar as BotAvatarValue,
  BotAvatarColor,
  BotAvatarShape,
} from "@t3tools/contracts";

import { cn } from "~/lib/utils";
import pupAstroUrl from "./assets/pup-astro.webp";
import pupBeanieUrl from "./assets/pup-beanie.webp";
import pupClassicUrl from "./assets/pup-classic.webp";
import pupHeadphonesUrl from "./assets/pup-headphones.webp";
import pupHoodieUrl from "./assets/pup-hoodie.webp";
import pupVisorUrl from "./assets/pup-visor.webp";
import "./bot-avatar.css";

interface BotColorPalette {
  readonly hi: string;
  readonly mid: string;
  readonly lo: string;
}

export const BOT_AVATAR_PALETTE: Readonly<Record<BotAvatarColor, BotColorPalette>> = {
  gray: { hi: "#A1A1AA", mid: "#71717A", lo: "#3F3F46" },
  red: { hi: "#F87171", mid: "#EF4444", lo: "#991B1B" },
  orange: { hi: "#FB923C", mid: "#F97316", lo: "#9A3412" },
  amber: { hi: "#FBBF24", mid: "#F59E0B", lo: "#92400E" },
  yellow: { hi: "#FDE047", mid: "#EAB308", lo: "#854D0E" },
  lime: { hi: "#A3E635", mid: "#84CC16", lo: "#3F6212" },
  green: { hi: "#4ADE80", mid: "#22C55E", lo: "#166534" },
  emerald: { hi: "#34D399", mid: "#10B981", lo: "#065F46" },
  teal: { hi: "#2DD4BF", mid: "#14B8A6", lo: "#115E59" },
  cyan: { hi: "#22D3EE", mid: "#06B6D4", lo: "#155E75" },
  sky: { hi: "#38BDF8", mid: "#0EA5E9", lo: "#075985" },
  blue: { hi: "#60A5FA", mid: "#3B82F6", lo: "#1D4ED8" },
  indigo: { hi: "#818CF8", mid: "#6366F1", lo: "#3730A3" },
  violet: { hi: "#A78BFA", mid: "#8B5CF6", lo: "#5B21B6" },
  purple: { hi: "#C084FC", mid: "#A855F7", lo: "#6B21A8" },
  fuchsia: { hi: "#E879F9", mid: "#D946EF", lo: "#86198F" },
  pink: { hi: "#F472B6", mid: "#EC4899", lo: "#9D174D" },
  rose: { hi: "#FB7185", mid: "#F43F5E", lo: "#9F1239" },
  white: { hi: "#FFFFFF", mid: "#E4E4E7", lo: "#A1A1AA" },
  black: { hi: "#52525B", mid: "#27272A", lo: "#09090B" },
};

export const BOT_AVATAR_COLOR_HEX: Readonly<Record<BotAvatarColor, string>> = {
  gray: BOT_AVATAR_PALETTE.gray.mid,
  red: BOT_AVATAR_PALETTE.red.mid,
  orange: BOT_AVATAR_PALETTE.orange.mid,
  amber: BOT_AVATAR_PALETTE.amber.mid,
  yellow: BOT_AVATAR_PALETTE.yellow.mid,
  lime: BOT_AVATAR_PALETTE.lime.mid,
  green: BOT_AVATAR_PALETTE.green.mid,
  emerald: BOT_AVATAR_PALETTE.emerald.mid,
  teal: BOT_AVATAR_PALETTE.teal.mid,
  cyan: BOT_AVATAR_PALETTE.cyan.mid,
  sky: BOT_AVATAR_PALETTE.sky.mid,
  blue: BOT_AVATAR_PALETTE.blue.mid,
  indigo: BOT_AVATAR_PALETTE.indigo.mid,
  violet: BOT_AVATAR_PALETTE.violet.mid,
  purple: BOT_AVATAR_PALETTE.purple.mid,
  fuchsia: BOT_AVATAR_PALETTE.fuchsia.mid,
  pink: BOT_AVATAR_PALETTE.pink.mid,
  rose: BOT_AVATAR_PALETTE.rose.mid,
  white: BOT_AVATAR_PALETTE.white.mid,
  black: BOT_AVATAR_PALETTE.black.mid,
};

const PUP_SPRITES: Readonly<Record<BotAvatarShape, string>> = {
  circle: pupClassicUrl,
  squircle: pupVisorUrl,
  square: pupHeadphonesUrl,
  hexagon: pupAstroUrl,
  diamond: pupBeanieUrl,
  bell: pupHoodieUrl,
};

const SIZE_CLASSES = {
  xs: "size-5 p-[1.5px] rounded-[6px]",
  sm: "size-6 p-[1.5px] rounded-[7px]",
  md: "size-8 p-[2px] rounded-[10px]",
  lg: "size-12 p-[2.5px] rounded-[14px]",
  xl: "size-24 p-[3.5px] rounded-[26px]",
} as const;

const INNER_RADIUS = {
  xs: "rounded-[4.5px]",
  sm: "rounded-[5.5px]",
  md: "rounded-[8px]",
  lg: "rounded-[11.5px]",
  xl: "rounded-[22.5px]",
} as const;

const BADGE_SIZES = {
  xs: "size-2.5 -top-0.5 -right-0.5",
  sm: "size-3 -top-0.5 -right-0.5",
  md: "size-3.5 -top-1 -right-1",
  lg: "size-4 -top-1 -right-1",
  xl: "size-6 -top-1 -right-1",
} as const;

type BotAvatarSize = keyof typeof SIZE_CLASSES;
export type BotAvatarMood = "idle" | "working" | "waiting";

export function BotAvatar({
  avatar,
  name,
  size = "md",
  primary = false,
  mood = "idle",
  className,
}: {
  readonly avatar: BotAvatarValue;
  /** Labels the avatar for assistive tech; omit when a visible name sits beside it. */
  readonly name?: string;
  readonly size?: BotAvatarSize;
  readonly primary?: boolean;
  readonly mood?: BotAvatarMood;
  readonly className?: string;
}) {
  const palette = BOT_AVATAR_PALETTE[avatar.coverColor];
  const sprite = PUP_SPRITES[avatar.shape];
  const label = name === undefined ? undefined : primary ? `${name}, primary bot` : name;
  const haloBackground =
    mood === "waiting"
      ? "conic-gradient(from 0deg, #FBBF24, #F59E0B, #FEF3C7, #F59E0B, #FBBF24)"
      : `conic-gradient(from 0deg, ${palette.hi}, ${palette.mid}, rgba(255,255,255,0.88), ${palette.mid}, ${palette.hi})`;

  return (
    <span
      data-slot="bot-avatar"
      data-shape={avatar.shape}
      data-color={avatar.coverColor}
      data-mood={mood}
      role={label === undefined ? undefined : "img"}
      aria-label={label}
      aria-hidden={label === undefined ? true : undefined}
      className={cn("relative inline-flex shrink-0 select-none", SIZE_CLASSES[size], className)}
    >
      <span
        aria-hidden="true"
        className={cn("absolute inset-0 overflow-hidden", SIZE_CLASSES[size], "p-0")}
      >
        <span
          data-slot="bot-avatar-halo"
          className="absolute -inset-[45%] opacity-35"
          style={{ background: haloBackground }}
        />
      </span>
      <span
        className={cn(
          "relative z-1 flex size-full items-center justify-center overflow-hidden shadow-xs",
          INNER_RADIUS[size],
        )}
        style={{
          background: `radial-gradient(circle at 38% 28%, ${palette.hi} 0%, ${palette.mid} 48%, ${palette.lo} 100%)`,
        }}
      >
        <img
          data-slot="bot-avatar-sprite"
          src={sprite}
          alt=""
          aria-hidden="true"
          draggable={false}
          className="size-[94%] object-contain drop-shadow-xs"
        />
      </span>
      {primary ? (
        <span
          data-slot="bot-avatar-primary"
          aria-hidden="true"
          className={cn(
            "absolute z-10 flex items-center justify-center rounded-full text-warning ring-1 ring-black/25",
            BADGE_SIZES[size],
          )}
          style={{ backgroundColor: "#141418" }}
        >
          <svg viewBox="0 0 16 16" className="size-[72%] fill-current">
            <path d="M8 1.5L9.9 5.5L14.3 6L11.1 9L11.9 13.4L8 11.2L4.1 13.4L4.9 9L1.7 6L6.1 5.5Z" />
          </svg>
        </span>
      ) : null}
    </span>
  );
}
