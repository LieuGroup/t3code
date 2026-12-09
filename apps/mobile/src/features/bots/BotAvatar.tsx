import type { BotAvatar as BotAvatarValue, BotAvatarShape } from "@t3tools/contracts";
import { useEffect, useId } from "react";
import { StyleSheet, View, type ImageSourcePropType } from "react-native";
import Animated, {
  Easing,
  cancelAnimation,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming,
} from "react-native-reanimated";
import { Circle, Defs, Path, RadialGradient, Rect, Stop, Svg } from "react-native-svg";

import { BOT_AVATAR_PALETTE, starPath } from "./bot-avatar.logic";

const BADGE_SURFACE = "#141418";
const BADGE_STAR = "#F2C94C";
const WAITING_RING = "#FBBF24";

const PUP_SPRITES: Readonly<Record<BotAvatarShape, ImageSourcePropType>> = {
  circle: require("../../../assets/bots/pup-classic.png"),
  squircle: require("../../../assets/bots/pup-visor.png"),
  square: require("../../../assets/bots/pup-headphones.png"),
  hexagon: require("../../../assets/bots/pup-astro.png"),
  diamond: require("../../../assets/bots/pup-beanie.png"),
  bell: require("../../../assets/bots/pup-hoodie.png"),
};

export type BotAvatarMood = "idle" | "working" | "waiting";

/** Sculpted 3D Frenchie bot avatar on a per-bot studio gradient, animated only when active. */
export function BotAvatar(props: {
  readonly avatar: BotAvatarValue;
  readonly size: number;
  readonly primary?: boolean;
  readonly mood?: BotAvatarMood;
  readonly accessibilityLabel?: string;
}) {
  const mood = props.mood ?? "idle";
  const palette = BOT_AVATAR_PALETTE[props.avatar.coverColor];
  const gradientId = useId();
  const reducedMotion = useReducedMotion();
  const tilt = useSharedValue(0);
  const bob = useSharedValue(0);
  const ringPulse = useSharedValue(0.38);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drives Reanimated UI-thread shared values for active bot avatar mood
  useEffect(() => {
    if (reducedMotion || mood === "idle") {
      cancelAnimation(tilt);
      cancelAnimation(bob);
      cancelAnimation(ringPulse);
      tilt.set(0);
      bob.set(0);
      ringPulse.set(0.38);
      return;
    }
    if (mood === "working") {
      tilt.set(
        withRepeat(
          withSequence(
            withTiming(-2.5, { duration: 450, easing: Easing.inOut(Easing.ease) }),
            withTiming(2.5, { duration: 900, easing: Easing.inOut(Easing.ease) }),
            withTiming(0, { duration: 450, easing: Easing.inOut(Easing.ease) }),
          ),
          -1,
          false,
        ),
      );
      bob.set(
        withRepeat(
          withSequence(
            withTiming(-2, { duration: 450, easing: Easing.inOut(Easing.ease) }),
            withTiming(0, { duration: 450, easing: Easing.inOut(Easing.ease) }),
          ),
          -1,
          false,
        ),
      );
      ringPulse.set(
        withRepeat(
          withSequence(
            withTiming(0.95, { duration: 850, easing: Easing.inOut(Easing.ease) }),
            withTiming(0.45, { duration: 850, easing: Easing.inOut(Easing.ease) }),
          ),
          -1,
          false,
        ),
      );
      return () => {
        cancelAnimation(tilt);
        cancelAnimation(bob);
        cancelAnimation(ringPulse);
      };
    }
    tilt.set(
      withRepeat(
        withSequence(
          withTiming(-4, { duration: 1050, easing: Easing.inOut(Easing.ease) }),
          withTiming(4, { duration: 1050, easing: Easing.inOut(Easing.ease) }),
        ),
        -1,
        true,
      ),
    );
    bob.set(0);
    ringPulse.set(
      withRepeat(
        withSequence(
          withTiming(0.95, { duration: 750, easing: Easing.inOut(Easing.ease) }),
          withTiming(0.45, { duration: 750, easing: Easing.inOut(Easing.ease) }),
        ),
        -1,
        false,
      ),
    );
    return () => {
      cancelAnimation(tilt);
      cancelAnimation(bob);
      cancelAnimation(ringPulse);
    };
  }, [bob, mood, reducedMotion, ringPulse, tilt]);

  const spriteStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: bob.value }, { rotate: `${tilt.value}deg` }],
  }));
  const ringStyle = useAnimatedStyle(() => ({
    opacity: ringPulse.value,
  }));

  const radius = Math.round(props.size * 0.28);
  const ringWidth = props.size >= 48 ? 2.5 : 1.75;
  const innerSize = props.size - ringWidth * 2;
  const innerRadius = Math.max(4, radius - ringWidth);
  const badgeSize = Math.max(14, Math.round(props.size * 0.32));
  const ringColor = mood === "waiting" ? WAITING_RING : palette.hi;

  return (
    <View
      accessible={props.accessibilityLabel !== undefined}
      accessibilityLabel={props.accessibilityLabel}
      style={{ width: props.size, height: props.size }}
    >
      <Animated.View
        pointerEvents="none"
        style={[
          StyleSheet.absoluteFill,
          {
            borderRadius: radius,
            borderCurve: "continuous",
            borderWidth: ringWidth,
            borderColor: ringColor,
          },
          ringStyle,
        ]}
      />
      <View
        style={{
          position: "absolute",
          top: ringWidth,
          left: ringWidth,
          width: innerSize,
          height: innerSize,
          borderRadius: innerRadius,
          borderCurve: "continuous",
          overflow: "hidden",
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <Svg width={innerSize} height={innerSize} style={StyleSheet.absoluteFill}>
          <Defs>
            <RadialGradient id={gradientId} cx="38%" cy="28%" r="76%">
              <Stop offset="0%" stopColor={palette.hi} />
              <Stop offset="48%" stopColor={palette.mid} />
              <Stop offset="100%" stopColor={palette.lo} />
            </RadialGradient>
          </Defs>
          <Rect x={0} y={0} width={innerSize} height={innerSize} fill={`url(#${gradientId})`} />
        </Svg>
        <Animated.Image
          source={PUP_SPRITES[props.avatar.shape]}
          resizeMode="contain"
          style={[
            {
              width: Math.round(innerSize * 0.94),
              height: Math.round(innerSize * 0.94),
            },
            spriteStyle,
          ]}
        />
      </View>
      {props.primary ? (
        <View
          pointerEvents="none"
          style={{
            position: "absolute",
            top: -Math.round(badgeSize * 0.16),
            right: -Math.round(badgeSize * 0.16),
            width: badgeSize,
            height: badgeSize,
          }}
        >
          <Svg width={badgeSize} height={badgeSize} viewBox="0 0 28 28">
            <Circle cx={14} cy={14} r={13} fill={BADGE_SURFACE} />
            <Path d={starPath([14, 14], 8.5)} fill={BADGE_STAR} />
          </Svg>
        </View>
      ) : null}
    </View>
  );
}
