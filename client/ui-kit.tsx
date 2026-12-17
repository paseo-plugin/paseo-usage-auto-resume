import { Icon, TextInput as HostTextInput } from "@getpaseo/plugin/client/ui";
import { createContext, useContext, useState, type ComponentProps, type ReactNode } from "react";
import { ActivityIndicator, Platform, Pressable, Text, View, type PressableStateCallbackType, type StyleProp, type TextProps, type TextStyle, type ViewStyle } from "react-native";
import {
  accentSoft,
  alpha,
  cardLift,
  controlHeight,
  hairline,
  isDark,
  mix,
  numeric,
  radius,
  readableOn,
  space,
  textColor,
  toneColors,
  typeScale,
  usageTone,
  type Colors,
  type TextTone,
  type TextVariant,
  type Theme,
  type Tone,
} from "./tokens";
import { Toggle } from "./toggle";

const ThemeContext = createContext<Theme | null>(null);

/** Gives every kit component below it the host theme, so none of them takes colors as a prop. */
export function KitTheme({ theme, children }: { theme: Theme; children: ReactNode }) {
  return <ThemeContext.Provider value={theme}>{children}</ThemeContext.Provider>;
}

export function useKit(): { theme: Theme; colors: Colors } {
  const theme = useContext(ThemeContext);
  if (!theme) throw new Error("Kit components render inside <KitTheme>.");
  return { theme, colors: theme.colors };
}

/** Pressable state on the web adds hover and focus; native reports only `pressed`. */
export type PressState = { pressed: boolean; hovered?: boolean; focused?: boolean };
/** react-native-web passes `hovered` and `focused`; React Native's own type does not list them. */
export const press = (state: PressableStateCallbackType): PressState => state;
const web = Platform.OS === "web";
const webStyle = (style: Record<string, unknown>): ViewStyle => (web ? (style as ViewStyle) : {});
const focusRing = (colors: Colors, focused: boolean | undefined) =>
  focused ? webStyle({ outlineStyle: "solid", outlineWidth: 2, outlineOffset: 2, outlineColor: colors.accent }) : null;
const noSelect = webStyle({ userSelect: "none", cursor: "pointer" });

// ---------------------------------------------------------------------------------------------
// Text

export interface TxtProps extends TextProps {
  variant?: TextVariant;
  tone?: TextTone;
  weight?: "400" | "500" | "600" | "700";
  /** Tabular digits, for anything that counts or tells time. */
  digits?: boolean;
}

export function Txt({ variant = "body", tone = "default", weight, digits, style, ...rest }: TxtProps) {
  const { colors } = useKit();
  const scale = typeScale[variant];
  const base: TextStyle = { ...scale, color: textColor(colors, tone), ...(weight ? { fontWeight: weight } : null), ...(digits ? numeric : null) };
  return <Text {...rest} style={[base, style]} />;
}

// ---------------------------------------------------------------------------------------------
// Buttons

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";
export type ButtonSize = "sm" | "md" | "lg";

const iconSize = { sm: 14, md: 15, lg: 17 } as const;
const padH = { sm: space.md, md: space.lg, lg: space.xl } as const;

function palette(colors: Colors, variant: ButtonVariant, state: PressState, disabled: boolean) {
  const hot = state.pressed ? 0.22 : state.hovered && !disabled ? 0.12 : 0;
  switch (variant) {
    case "primary": {
      const fill = mix(colors.accent, colors.foreground, hot / 2);
      return { bg: fill, border: "transparent", fg: readableOn(colors.accent, colors), shadow: isDark(colors) ? 0 : 0.18 };
    }
    case "danger": {
      const base = colors.statusDanger;
      return { bg: mix(base, colors.foreground, hot / 2), border: "transparent", fg: readableOn(base, colors), shadow: 0 };
    }
    case "secondary":
      return {
        bg: state.pressed ? mix(colors.surface2, colors.foreground, 0.08) : state.hovered && !disabled ? colors.surface2 : accentSoft(colors, 0.02),
        border: alpha(colors.foreground, state.hovered && !disabled ? 0.2 : 0.14),
        fg: colors.foreground,
        shadow: 0,
      };
    case "ghost":
      return { bg: state.pressed ? mix(colors.surface2, colors.foreground, 0.08) : state.hovered && !disabled ? colors.surface2 : "transparent", border: "transparent", fg: state.hovered && !disabled ? colors.foreground : colors.foregroundMuted, shadow: 0 };
  }
}

export interface ButtonProps {
  label: string;
  onPress(): void | Promise<void>;
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** A Lucide icon name, before the label. */
  icon?: string;
  trailingIcon?: string;
  disabled?: boolean;
  /** Shows a spinner and ignores presses; the label stays so the button keeps its width. */
  loading?: boolean;
  fullWidth?: boolean;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  testID?: string;
  style?: StyleProp<ViewStyle>;
}

export function Button({ label, onPress, variant = "secondary", size = "md", icon, trailingIcon, disabled, loading, fullWidth, accessibilityLabel, accessibilityHint, testID, style }: ButtonProps) {
  const { colors } = useKit();
  const off = !!disabled || !!loading;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: off, busy: !!loading }}
      disabled={off}
      hitSlop={size === "sm" ? { top: 6, bottom: 6, left: 4, right: 4 } : undefined}
      onPress={() => void onPress()}
      testID={testID}
      style={(state) => {
        const look = palette(colors, variant, press(state), off);
        return [
          {
            minHeight: controlHeight[size],
            paddingHorizontal: padH[size],
            borderRadius: radius.md,
            borderWidth: 1,
            borderColor: look.border,
            backgroundColor: look.bg,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "center",
            gap: 6,
            opacity: disabled && !loading ? 0.42 : loading ? 0.8 : 1,
            alignSelf: fullWidth ? "stretch" : "flex-start",
          } as ViewStyle,
          noSelect,
          focusRing(colors, press(state).focused),
          style,
        ];
      }}
    >
      {(state) => {
        const look = palette(colors, variant, press(state), off);
        const fg = look.fg;
        return (
          <>
            {loading ? <ActivityIndicator size="small" color={fg} /> : icon ? <Icon name={icon} size={iconSize[size]} color={fg} /> : null}
            <Text style={{ color: fg, fontSize: size === "lg" ? 15 : size === "sm" ? 12.5 : 13.5, lineHeight: 20, fontWeight: "600", flexShrink: 1, textAlign: "center", letterSpacing: -0.05 }}>
              {label}
            </Text>
            {trailingIcon ? <Icon name={trailingIcon} size={iconSize[size]} color={fg} /> : null}
          </>
        );
      }}
    </Pressable>
  );
}

export interface IconButtonProps {
  icon: string;
  /** What the button does; spoken, and shown as the tooltip on the web. */
  label: string;
  onPress(): void | Promise<void>;
  variant?: "ghost" | "secondary";
  size?: ButtonSize;
  disabled?: boolean;
  /** Draws the icon in the accent, for a state that is on, such as a note that exists. */
  active?: boolean;
  tone?: "default" | "danger";
  testID?: string;
}

export function IconButton({ icon, label, onPress, variant = "ghost", size = "md", disabled, active, tone = "default", testID }: IconButtonProps) {
  const { colors } = useKit();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!disabled, selected: !!active }}
      disabled={disabled}
      hitSlop={size === "sm" ? 8 : 4}
      onPress={() => void onPress()}
      testID={testID}
      {...(web ? { title: label } : null)}
      style={(state) => {
        const s = press(state);
        const bg = s.pressed ? mix(colors.surface2, colors.foreground, 0.1) : s.hovered ? colors.surface2 : variant === "secondary" ? accentSoft(colors, 0.03) : "transparent";
        return [
          {
            width: controlHeight[size],
            height: controlHeight[size],
            borderRadius: radius.md,
            borderWidth: variant === "secondary" ? 1 : 0,
            borderColor: alpha(colors.foreground, 0.12),
            backgroundColor: bg,
            alignItems: "center",
            justifyContent: "center",
            opacity: disabled ? 0.4 : 1,
          } as ViewStyle,
          noSelect,
          focusRing(colors, s.focused),
        ];
      }}
    >
      <Icon name={icon} size={iconSize[size] + 1} color={tone === "danger" ? colors.statusDanger : active ? colors.accent : colors.foregroundMuted} />
    </Pressable>
  );
}

// ---------------------------------------------------------------------------------------------
// Badges and chips

export interface BadgeProps {
  label: string;
  tone?: Tone;
  /** A status dot before the text, so state never rests on color alone. */
  dot?: boolean;
  icon?: string;
  /** Solid fill, for the one badge that must stand out. */
  solid?: boolean;
  accessibilityLabel?: string;
  testID?: string;
}

export function Badge({ label, tone = "neutral", dot, icon, solid, accessibilityLabel, testID }: BadgeProps) {
  const { colors } = useKit();
  const look = toneColors(colors, tone);
  const fg = solid ? look.onSolid : tone === "neutral" ? colors.foregroundMuted : look.fg;
  return (
    <View
      accessible
      accessibilityLabel={accessibilityLabel ?? label}
      testID={testID}
      style={{
        flexDirection: "row",
        alignItems: "center",
        alignSelf: "flex-start",
        gap: 5,
        maxWidth: "100%",
        minHeight: 21,
        paddingHorizontal: 8,
        borderRadius: radius.pill,
        borderWidth: solid ? 0 : 1,
        borderColor: solid ? "transparent" : alpha(tone === "neutral" ? colors.foreground : look.solid, isDark(colors) ? 0.26 : 0.32),
        backgroundColor: solid ? look.solid : tone === "neutral" ? alpha(colors.foreground, isDark(colors) ? 0.07 : 0.06) : look.soft,
      }}
    >
      {dot ? <View aria-hidden style={{ width: 5, height: 5, borderRadius: 3, backgroundColor: solid ? look.onSolid : tone === "neutral" ? colors.foregroundMuted : look.solid }} /> : null}
      {icon ? <Icon name={icon} size={11} color={fg} /> : null}
      <Text style={{ color: fg, fontSize: 11.5, lineHeight: 15, fontWeight: "600", letterSpacing: 0.05, flexShrink: 1 }}>{label}</Text>
    </View>
  );
}

export interface ChipProps {
  label: string;
  selected?: boolean;
  onPress?(): void;
  /** Shows an X and removes the chip, for an applied filter. */
  onRemove?(): void;
  icon?: string;
  accessibilityLabel?: string;
}

/** A pressable pill: a filter choice, or an applied filter that can be removed. */
export function Chip({ label, selected, onPress, onRemove, icon, accessibilityLabel }: ChipProps) {
  const { colors } = useKit();
  const handler = onRemove ?? onPress;
  const accent = toneColors(colors, "accent");
  return (
    <Pressable
      accessibilityRole={onRemove ? "button" : "radio"}
      accessibilityLabel={onRemove ? `Remove filter ${accessibilityLabel ?? label}` : accessibilityLabel ?? label}
      accessibilityState={{ selected: !!selected, checked: !!selected }}
      disabled={!handler}
      hitSlop={{ top: 6, bottom: 6 }}
      onPress={handler}
      style={(state) => {
        const s = press(state);
        return [
          {
            flexDirection: "row",
            alignItems: "center",
            gap: 5,
            minHeight: 28,
            maxWidth: "100%",
            paddingHorizontal: space.md,
            borderRadius: radius.pill,
            borderWidth: 1,
            borderColor: selected ? alpha(colors.accent, 0.4) : hairline(colors),
            backgroundColor: selected ? accent.soft : s.pressed ? mix(colors.surface2, colors.foreground, 0.08) : s.hovered ? colors.surface2 : accentSoft(colors, 0.02),
          } as ViewStyle,
          noSelect,
          focusRing(colors, s.focused),
        ];
      }}
    >
      {icon ? <Icon name={icon} size={12} color={selected ? colors.accent : colors.foregroundMuted} /> : null}
      <Text style={{ color: selected ? colors.accent : colors.foreground, fontSize: 12.5, lineHeight: 17, fontWeight: selected ? 600 : 500, flexShrink: 1 }}>{label}</Text>
      {onRemove ? <Icon name="X" size={12} color={colors.foregroundMuted} /> : null}
    </Pressable>
  );
}

// ---------------------------------------------------------------------------------------------
// Segmented control

export interface SegmentedControlProps<V extends string> {
  value: V;
  options: readonly { value: V; label: string; icon?: string }[];
  onChange(value: V): void;
  accessibilityLabel: string;
  size?: "sm" | "md";
  disabled?: boolean;
  /** Spread the options across the full width; otherwise the control is as wide as its labels. */
  fullWidth?: boolean;
}

export function SegmentedControl<V extends string>({ value, options, onChange, accessibilityLabel, size = "md", disabled, fullWidth }: SegmentedControlProps<V>) {
  const { colors } = useKit();
  const height = size === "sm" ? 28 : controlHeight.md;
  return (
    <View
      accessibilityRole="radiogroup"
      accessibilityLabel={accessibilityLabel}
      style={{
        flexDirection: "row",
        alignSelf: fullWidth ? "stretch" : "flex-start",
        maxWidth: "100%",
        padding: 3,
        gap: 2,
        borderRadius: radius.pill,
        backgroundColor: colors.surface2,
        borderWidth: 1,
        borderColor: hairline(colors),
        opacity: disabled ? 0.5 : 1,
      }}
    >
      {options.map((option) => {
        const active = option.value === value;
        return (
          <Pressable
            key={option.value}
            accessibilityRole="radio"
            accessibilityLabel={option.label}
            accessibilityState={{ checked: active, disabled: !!disabled }}
            disabled={disabled}
            hitSlop={{ top: 6, bottom: 6 }}
            onPress={() => onChange(option.value)}
            style={(state) => [
              {
                flexGrow: fullWidth ? 1 : 0,
                flexBasis: fullWidth ? 0 : "auto",
                flexShrink: 1,
                minHeight: height - 6,
                paddingHorizontal: space.md + 2,
                borderRadius: radius.pill,
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "center",
                gap: 5,
                backgroundColor: active ? colors.accent : press(state).hovered ? alpha(colors.foreground, 0.06) : "transparent",
              } as ViewStyle,
              noSelect,
              focusRing(colors, press(state).focused),
            ]}
          >
            {option.icon ? <Icon name={option.icon} size={13} color={active ? readableOn(colors.accent, colors) : colors.foregroundMuted} /> : null}
            <Text style={{ color: active ? readableOn(colors.accent, colors) : colors.foregroundMuted, fontSize: 12.5, lineHeight: 17, fontWeight: active ? "600" : "500", flexShrink: 1 }}>
              {option.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

// ---------------------------------------------------------------------------------------------
// Surfaces

export interface CardProps {
  children: ReactNode;
  /** Inner padding; `none` for lists whose rows pad themselves. */
  pad?: "none" | "sm" | "md" | "lg";
  tone?: Tone;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

const padFor = { none: 0, sm: space.md, md: space.lg, lg: space.lg + 4 } as const;

export function Card({ children, pad = "lg", tone = "neutral", style, testID }: CardProps) {
  const { colors } = useKit();
  const look = toneColors(colors, tone);
  return (
    <View
      testID={testID}
      style={[
        {
          backgroundColor: tone === "neutral" ? mix(colors.surface1, colors.surface2, 0.35) : look.soft,
          borderRadius: radius.xl,
          borderWidth: 1,
          borderColor: tone === "neutral" ? hairline(colors) : look.edge,
          padding: padFor[pad],
          overflow: "hidden",
        },
        tone === "neutral" ? cardLift(colors) : null,
        style,
      ]}
    >
      {children}
    </View>
  );
}

export function Divider({ inset = 0 }: { inset?: number }) {
  const { colors } = useKit();
  return <View aria-hidden style={{ height: 1, backgroundColor: hairline(colors), marginHorizontal: inset }} />;
}

export interface SectionProps {
  title: string;
  /** One quiet line under the title, only where the title alone leaves a question. */
  description?: string;
  count?: string;
  trailing?: ReactNode;
  children?: ReactNode;
  testID?: string;
}

export function Section({ title, description, count, trailing, children, testID }: SectionProps) {
  return (
    <View testID={testID} style={{ gap: space.md }}>
      <SectionHeader title={title} description={description} count={count} trailing={trailing} />
      {children}
    </View>
  );
}

export function SectionHeader({ title, description, count, trailing }: Pick<SectionProps, "title" | "description" | "count" | "trailing">) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: space.md, minHeight: 28 }}>
      <View style={{ flex: 1, flexBasis: description ? 220 : 0, minWidth: 0, gap: 2 }}>
        <View style={{ flexDirection: "row", alignItems: "baseline", gap: space.sm, flexWrap: "wrap" }}>
          <Txt variant="title" accessibilityRole="header" style={{ fontSize: 16, fontWeight: "700", letterSpacing: -0.2 }}>{title}</Txt>
          {count ? <Txt variant="caption" tone="muted" digits>{count}</Txt> : null}
        </View>
        {description ? <Txt variant="caption" tone="muted">{description}</Txt> : null}
      </View>
      {trailing}
    </View>
  );
}

// ---------------------------------------------------------------------------------------------
// Icons, monograms, meters, states

export interface IconTileProps {
  icon?: string;
  /** One or two letters standing in for an upstream, when there is no icon. */
  label?: string;
  tone?: Tone;
  size?: number;
  accessibilityLabel?: string;
}

/** A soft tinted tile carrying an icon or a letter; the recurring identity mark of the UI. */
export function IconTile({ icon, label, tone = "neutral", size = 36, accessibilityLabel }: IconTileProps) {
  const { colors } = useKit();
  const look = toneColors(colors, tone);
  const fg = tone === "neutral" ? colors.foregroundMuted : look.fg;
  return (
    <View
      accessible={!!accessibilityLabel}
      accessibilityLabel={accessibilityLabel}
      aria-hidden={!accessibilityLabel}
      style={{
        width: size,
        height: size,
        borderRadius: Math.round(size * 0.3),
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: tone === "neutral" ? alpha(colors.foreground, isDark(colors) ? 0.07 : 0.06) : look.soft,
      }}
    >
      {icon ? <Icon name={icon} size={Math.round(size * 0.5)} color={fg} /> : (
        <Text style={{ color: fg, fontSize: Math.round(size * 0.38), lineHeight: Math.round(size * 0.48), fontWeight: "700", letterSpacing: 0.2 }}>{label}</Text>
      )}
    </View>
  );
}

export interface QuotaMeterProps {
  /** The window's own name: "5-hour", "Weekly". */
  label: string;
  /** 0 to 100, how much of the window is used. */
  percent: number;
  /** "Resets in 2h 43m · 6:31 AM" or null when unknown. */
  reset: string | null;
  resetSpoken?: string;
}

export function QuotaMeter({ label, percent, reset, resetSpoken }: QuotaMeterProps) {
  const { colors } = useKit();
  const tone = usageTone(percent);
  const look = toneColors(colors, tone);
  const full = percent >= 100;
  const note = percent >= 90 && !full ? "Almost full" : null;
  const shown = `${Number.isInteger(percent) ? percent : percent.toFixed(1)}%`;
  const spoken = `${label}: ${shown} used${note ? `, ${note}` : ""}. ${resetSpoken ?? reset ?? "Reset time unknown"}`;
  return (
    <View
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={spoken}
      accessibilityValue={{ min: 0, max: 100, now: Math.round(percent) }}
      style={{ gap: 6 }}
    >
      <View aria-hidden style={{ flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: space.sm }}>
        <Txt variant="label" weight="600" style={{ flexShrink: 1 }}>{label}</Txt>
        <View style={{ flexDirection: "row", alignItems: "baseline", gap: 5 }}>
          {note ? <Txt variant="caption" style={{ color: look.fg }} weight="600">{note}</Txt> : null}
          <Txt variant="title" weight="700" digits style={{ color: percent >= 50 ? look.fg : colors.foreground }}>{shown}</Txt>
          <Txt variant="caption" tone="muted">used</Txt>
        </View>
      </View>
      <View aria-hidden style={{ height: 7, borderRadius: 4, backgroundColor: alpha(colors.foreground, isDark(colors) ? 0.1 : 0.08), overflow: "hidden" }}>
        <View style={{ height: 7, borderRadius: 4, width: `${percent > 0 ? Math.max(percent, 1.5) : 0}%`, backgroundColor: full ? colors.statusDanger : look.solid }} />
      </View>
      <View aria-hidden style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
        <Icon name="Clock" size={12} color={colors.foregroundMuted} />
        <Txt variant="caption" tone="muted" digits>{reset ?? "Reset time unknown"}</Txt>
      </View>
    </View>
  );
}

export interface EmptyStateProps {
  icon: string;
  title: string;
  body?: string;
  tone?: "neutral" | "danger";
  action?: ReactNode;
  /** Less padding, for an empty list inside a card. */
  dense?: boolean;
}

export function EmptyState({ icon, title, body, tone = "neutral", action, dense }: EmptyStateProps) {
  const { colors } = useKit();
  return (
    <View style={{ alignItems: "center", gap: space.md, paddingVertical: dense ? space.xl : space.xxl + space.lg, paddingHorizontal: space.xl }}>
      <IconTile icon={icon} tone={tone === "danger" ? "danger" : "accent"} size={dense ? 44 : 56} />
      <View style={{ alignItems: "center", gap: 4, maxWidth: 380 }}>
        <Txt variant="title" weight="700" style={{ fontSize: 16, textAlign: "center" }} accessibilityRole={tone === "danger" ? "alert" : undefined}>{title}</Txt>
        {body ? <Txt variant="caption" tone="muted" style={{ textAlign: "center", fontSize: 13, lineHeight: 19 }}>{body}</Txt> : null}
      </View>
      {action}
    </View>
  );
}

export interface BannerProps {
  tone?: Exclude<Tone, "neutral" | "accent"> | "info";
  title?: string;
  message: string;
  action?: ReactNode;
  testID?: string;
}

const bannerIcon = { info: "Info", success: "CircleCheck", warning: "TriangleAlert", danger: "CircleAlert" } as const;

/** An inline notice: a failed refresh, a refused save, an out-of-date list. */
export function Banner({ tone = "info", title, message, action, testID }: BannerProps) {
  const { colors } = useKit();
  const resolved = tone === "info" ? "accent" : tone;
  const look = toneColors(colors, resolved);
  return (
    <View
      testID={testID}
      accessibilityRole={tone === "danger" || tone === "warning" ? "alert" : undefined}
      style={{ flexDirection: "row", alignItems: "flex-start", flexWrap: "wrap", gap: space.md, padding: space.md, borderRadius: radius.lg, borderWidth: 1, borderColor: look.edge, backgroundColor: look.soft }}
    >
      <View style={{ paddingTop: 2 }}>
        <Icon name={bannerIcon[tone]} size={15} color={look.fg} />
      </View>
      <View style={{ flex: 1, flexBasis: 200, minWidth: 0, gap: 2 }}>
        {title ? <Txt variant="label" weight="600">{title}</Txt> : null}
        <Txt variant="caption" tone="default" style={{ fontSize: 13, lineHeight: 18, color: tone === "info" ? colors.foreground : colors.foreground }}>{message}</Txt>
      </View>
      {action}
    </View>
  );
}

export function Spinner({ size = "small" }: { size?: "small" | "large" }) {
  const { colors } = useKit();
  return <ActivityIndicator size={size} color={colors.foregroundMuted} />;
}

/** A quiet block standing where content will be, for a first load. */
export function Skeleton({ height = 16, width = "100%", radius: corner = radius.sm }: { height?: number; width?: number | `${number}%`; radius?: number }) {
  const { colors } = useKit();
  return <View aria-hidden style={{ height, width, borderRadius: corner, backgroundColor: alpha(colors.foreground, isDark(colors) ? 0.08 : 0.07) }} />;
}

// ---------------------------------------------------------------------------------------------
// Form controls

export interface FieldProps {
  label: string;
  hint?: string;
  error?: string | null;
  children: ReactNode;
  /** Lets fields sit side by side and wrap: the width a field asks for before it wraps. */
  basis?: number;
}

export function Field({ label, hint, error, children, basis }: FieldProps) {
  return (
    <View style={{ gap: 6, ...(basis ? { flexGrow: 1, flexShrink: 1, flexBasis: basis, minWidth: Math.min(basis, 200) } : null) }}>
      <Txt variant="label" weight="600">{label}</Txt>
      {children}
      {error ? <Txt variant="caption" tone="danger" accessibilityRole="alert">{error}</Txt> : hint ? <Txt variant="caption" tone="muted">{hint}</Txt> : null}
    </View>
  );
}

export interface InputProps extends ComponentProps<typeof HostTextInput> {
  invalid?: boolean;
}

/** The host's text input with the kit's box: inset surface, accent focus ring, danger border when invalid. */
export function Input({ invalid, multiline, style, onFocus, onBlur, editable, ...rest }: InputProps) {
  const { colors } = useKit();
  const [focused, setFocused] = useState(false);
  return (
    <HostTextInput
      {...rest}
      multiline={multiline}
      editable={editable}
      placeholderTextColor={colors.foregroundMuted}
      onFocus={(event) => { setFocused(true); onFocus?.(event); }}
      onBlur={(event) => { setFocused(false); onBlur?.(event); }}
      style={[
        {
          ...typeScale.body,
          color: colors.foreground,
          backgroundColor: colors.surface0,
          borderWidth: 1,
          borderColor: invalid ? colors.statusDanger : focused ? colors.accent : alpha(colors.foreground, 0.14),
          borderRadius: radius.md,
          minHeight: multiline ? undefined : controlHeight.md + 4,
          paddingHorizontal: space.md,
          paddingVertical: multiline ? space.md - 2 : space.sm,
          opacity: editable === false ? 0.55 : 1,
        },
        webStyle({ outlineStyle: "none", boxSizing: "border-box" }),
        focused ? webStyle({ boxShadow: `0 0 0 3px ${alpha(invalid ? colors.statusDanger : colors.accent, 0.22)}` }) : null,
        style,
      ]}
    />
  );
}

export interface SwitchRowProps {
  label: string;
  description?: string;
  value: boolean;
  onValueChange(value: boolean): void;
  disabled?: boolean;
  /** A small state line under the description, such as pending resumes. */
  meta?: ReactNode;
  /** A leading icon tile or monogram. */
  leading?: ReactNode;
  testID?: string;
}

/** A settings row: what it does on the left, the switch on the right. */
export function SwitchRow({ label, description, value, onValueChange, disabled, meta, leading, testID }: SwitchRowProps) {
  const { theme } = useKit();
  return (
    <View testID={testID} style={{ flexDirection: "row", alignItems: "center", gap: space.md + 2, paddingVertical: 14, paddingHorizontal: space.lg }}>
      {leading ? <View style={{ flexShrink: 0 }}>{leading}</View> : null}
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Txt variant="body" weight="500" style={{ fontSize: 14 }}>{label}</Txt>
        {description ? <Txt variant="caption" tone="muted" style={{ lineHeight: 18 }}>{description}</Txt> : null}
        {meta}
      </View>
      <Toggle theme={theme} value={value} disabled={disabled} accessibilityLabel={label} onValueChange={onValueChange} />
    </View>
  );
}

/** Rows of one card, with a divider between them. */
export function RowList({ children }: { children: ReactNode[] | ReactNode }) {
  const rows = (Array.isArray(children) ? children : [children]).filter(Boolean);
  return (
    <>
      {rows.map((row, index) => (
        <View key={index}>
          {index > 0 ? <Divider inset={space.lg} /> : null}
          {row}
        </View>
      ))}
    </>
  );
}
