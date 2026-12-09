import type { BotAvatar, BotAvatarColor, BotAvatarShape } from "@t3tools/contracts";

type Point = readonly [number, number];

export interface BotFaceEyes {
  readonly left: Point;
  readonly right: Point;
  readonly width: number;
  readonly height: number;
  /** Degrees; both eyes lean the same way, which reads as a curious glance. */
  readonly tilt: number;
}

export interface BotFaceGeometry {
  /** Paths filled with the cover color, in a 100×100 view box. */
  readonly body: ReadonlyArray<string>;
  readonly eyes: BotFaceEyes;
  readonly badge: Point;
}

const round = (value: number) => Math.round(value * 100) / 100;
const point = ([x, y]: Point) => `${round(x)} ${round(y)}`;

function toward(from: Point, to: Point, distance: number): Point {
  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  const length = Math.hypot(dx, dy);
  const step = Math.min(distance, length / 2);
  return [from[0] + (dx / length) * step, from[1] + (dy / length) * step];
}

/** A closed polygon whose corners are softened by quadratic curves of `radius`. */
export function roundedPolygonPath(points: ReadonlyArray<Point>, radius: number): string {
  const count = points.length;
  const corners = points.map((corner, index) => ({
    start: toward(corner, points[(index + count - 1) % count]!, radius),
    corner,
    end: toward(corner, points[(index + 1) % count]!, radius),
  }));
  return `${corners
    .map(
      (entry, index) =>
        `${index === 0 ? "M" : "L"}${point(entry.start)} Q${point(entry.corner)} ${point(entry.end)}`,
    )
    .join(" ")} Z`;
}

function roundedRectPath(x: number, y: number, width: number, height: number, radius: number) {
  return roundedPolygonPath(
    [
      [x, y],
      [x + width, y],
      [x + width, y + height],
      [x, y + height],
    ],
    radius,
  );
}

function circlePath(cx: number, cy: number, r: number) {
  return `M${round(cx - r)} ${round(cy)} a${r} ${r} 0 1 0 ${r * 2} 0 a${r} ${r} 0 1 0 ${-r * 2} 0 Z`;
}

const EYE = { width: 11, height: 22, tilt: -7 } as const;
const eyes = (left: Point, right: Point): BotFaceEyes => ({ left, right, ...EYE });

export const BOT_FACE_GEOMETRY: Readonly<Record<BotAvatarShape, BotFaceGeometry>> = {
  // A plump pebble, fuller on the lower right.
  circle: {
    body: ["M50 7 C76 7 94 25 93 52 C92 78 74 94 49 93 C23 92 7 76 7 50 C7 24 25 7 50 7 Z"],
    eyes: eyes([37, 50], [61, 50]),
    badge: [84, 15],
  },
  // A cushion with two soft ears on top.
  squircle: {
    body: [circlePath(28, 27, 13), circlePath(72, 27, 13), roundedRectPath(11, 26, 78, 67, 28)],
    eyes: eyes([38, 60], [62, 60]),
    badge: [86, 20],
  },
  square: {
    body: [roundedRectPath(9, 9, 82, 82, 24)],
    eyes: eyes([38, 50], [62, 50]),
    badge: [86, 14],
  },
  hexagon: {
    body: [
      roundedPolygonPath(
        [
          [30, 8],
          [70, 8],
          [94, 50],
          [70, 92],
          [30, 92],
          [6, 50],
        ],
        14,
      ),
    ],
    eyes: eyes([38, 50], [62, 50]),
    badge: [80, 14],
  },
  diamond: {
    body: [
      roundedPolygonPath(
        [
          [50, 3],
          [97, 50],
          [50, 97],
          [3, 50],
        ],
        18,
      ),
    ],
    eyes: eyes([39, 51], [61, 51]),
    badge: [80, 18],
  },
  // A dome with a flared, rounded rim.
  bell: {
    body: [
      "M50 9 C70 9 82 26 82 47 L83 74 C84 80 89 82 92 85 Q96 93 87 93 L13 93 Q4 93 8 85 C11 82 16 80 17 74 L18 47 C18 26 30 9 50 9 Z",
    ],
    eyes: eyes([38, 55], [62, 55]),
    badge: [82, 14],
  },
};

/** A five-pointed star centred on `center`, for the primary bot's badge. */
export function starPath(center: Point, outer: number, inner = outer * 0.45): string {
  const vertices = Array.from({ length: 10 }, (_, index): Point => {
    const angle = -Math.PI / 2 + (index * Math.PI) / 5;
    const r = index % 2 === 0 ? outer : inner;
    return [center[0] + Math.cos(angle) * r, center[1] + Math.sin(angle) * r];
  });
  return `${vertices.map((vertex, index) => `${index === 0 ? "M" : "L"}${point(vertex)}`).join(" ")} Z`;
}

export interface BotColorPalette {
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

const FACE_HEX: Readonly<Partial<Record<BotAvatarColor, string>>> = {
  black: "#141418",
  white: "#F4F1E8",
};

export function botFaceHex(color: BotAvatarColor): string {
  return FACE_HEX[color] ?? BOT_AVATAR_COLOR_HEX[color];
}

function relativeLuminance(hex: string): number {
  const channels = [1, 3, 5].map((offset) => {
    const value = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!;
}

/** Obsidian eyes on light covers, ivory eyes on dark ones. */
export function defaultBotFaceColor(cover: BotAvatarColor): BotAvatarColor {
  return relativeLuminance(BOT_AVATAR_COLOR_HEX[cover]) < 0.12 ? "white" : "black";
}

export const BOT_AVATAR_SHAPES: ReadonlyArray<{
  readonly shape: BotAvatarShape;
  readonly label: string;
}> = [
  { shape: "circle", label: "Happy Pup" },
  { shape: "squircle", label: "Visor Boss" },
  { shape: "square", label: "Studio Builder" },
  { shape: "hexagon", label: "Astro Scout" },
  { shape: "diamond", label: "Beanie Maker" },
  { shape: "bell", label: "Zen Hoodie" },
];

export const BOT_AVATAR_SWATCHES: ReadonlyArray<{
  readonly color: BotAvatarColor;
  readonly label: string;
}> = [
  { color: "blue", label: "Blue" },
  { color: "indigo", label: "Indigo" },
  { color: "violet", label: "Violet" },
  { color: "purple", label: "Purple" },
  { color: "fuchsia", label: "Fuchsia" },
  { color: "pink", label: "Pink" },
  { color: "rose", label: "Rose" },
  { color: "red", label: "Red" },
  { color: "orange", label: "Orange" },
  { color: "amber", label: "Amber" },
  { color: "yellow", label: "Yellow" },
  { color: "lime", label: "Lime" },
  { color: "green", label: "Green" },
  { color: "emerald", label: "Emerald" },
  { color: "teal", label: "Teal" },
  { color: "cyan", label: "Cyan" },
  { color: "sky", label: "Sky" },
  { color: "gray", label: "Gray" },
  { color: "white", label: "White" },
  { color: "black", label: "Black" },
];

export function botAvatarWithCover(avatar: BotAvatar, coverColor: BotAvatarColor): BotAvatar {
  return { ...avatar, coverColor, faceColor: defaultBotFaceColor(coverColor) };
}

export const DEFAULT_BOT_AVATAR: BotAvatar = {
  shape: "squircle",
  coverColor: "sky",
  faceColor: defaultBotFaceColor("sky"),
};
