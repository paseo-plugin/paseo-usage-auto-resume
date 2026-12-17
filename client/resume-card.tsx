import { Icon } from "@getpaseo/plugin/client/ui";
import { Pressable, View, type ViewStyle } from "react-native";
import type { ScheduledJob } from "../shared/rpc";
import { activityModel } from "./activity";
import { editorLocks, openEditor, type EditEvent, type EditSession } from "./edit-session";
import { delayChoices, formatClock, notePreview, placeLabel, providerLabel, relativeLabel, relativeSpoken, upstreamLabel, waitingLabel, type TimeFormat } from "./format";
import { NoteEditor } from "./note-editor";
import { SpokenText } from "./spoken-text";
import { TimeEditor } from "./time-editor";
import { Toggle } from "./toggle";
import { accentSoft, alpha, mix, numeric, radius, space, typeScale } from "./tokens";
import { Badge, Button, Card, IconButton, press, Spinner, Txt, useKit } from "./ui-kit";

export interface ResumeCardProps {
  job: ScheduledJob;
  now: number;
  format: TimeFormat;
  /** The one editor open in the list, on this card or another. */
  session: EditSession | null;
  dispatch(event: EditEvent): void;
  /** A phone-width list: the actions drop below the details. */
  narrow: boolean;
  hostId: string;
  onReschedule(job: ScheduledJob, dueAt: string): void;
  onToggle(job: ScheduledJob, enabled: boolean): void;
  onOpen?: (agentId: string) => void;
}

/** One upcoming resume: when, which agent, on which upstream, with the actions to change it. */
export function ResumeCard(props: ResumeCardProps) {
  const { job, now, format, session, dispatch, narrow, onOpen } = props;
  const { theme, colors } = useKit();
  const editing = session?.reservation === job.id ? session.kind : null;
  const on = job.enabled;
  const busy = job.sending;
  const locks = editorLocks(session);
  const timeLocked = busy || locks.time;
  const noteLocked = busy || locks.note;
  const title = job.title ?? "Untitled agent";
  const upstream = upstreamLabel(job);
  const place = placeLabel(job);
  const model = activityModel(job);
  const clock = formatClock(job.dueAt, format);
  // The row offers only the first delay; the composer offers all of them.
  const bump = delayChoices(job, now, format)[0]!;
  const bumpUnavailable = busy || !!bump.problem;
  // `left` is the time until the due time: compact on screen, in words for screen readers.
  const statusLine = (left: string) =>
    busy ? "Continuing…" : on ? waitingLabel(job) ?? (job.kind === "overload" ? `Retry ${left}` : job.resetAt ? left : `${left} · reset unknown`) : "Skipped";
  const resetSpoken = job.kind === "overload" ? "overload retry" : job.resetAt ? `limit resets at ${formatClock(job.resetAt, format)}` : "reset time unknown, checks again";
  const badge = busy
    ? { label: "Continuing", tone: "accent" as const }
    : !on ? { label: "Skipped", tone: "neutral" as const }
      : job.waiting ? { label: job.waiting === "auth" ? "Verifying account" : "Verifying usage", tone: "warning" as const }
        : job.kind === "overload" ? { label: "Overload retry", tone: "warning" as const } : null;
  const limitLine = on && !busy && !job.waiting && job.kind !== "overload"
    ? (job.resetAt ? `Reset ${formatClock(job.resetAt, format)}` : "Reset time unknown")
    : null;
  const metaLine = [model, place, limitLine].filter(Boolean).join("  ·  ");

  const actions = editing ? null : (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 2, flexShrink: 0 }}>
      <Button
        size="sm"
        variant="secondary"
        icon="Timer"
        label={bump.label}
        accessibilityLabel={`Delay ${title}: ${bump.spoken}`}
        accessibilityHint={bump.problem ?? undefined}
        disabled={bumpUnavailable}
        onPress={() => props.onReschedule(job, bump.dueAt)}
      />
      <IconButton
        size="sm"
        icon="NotebookPen"
        active={!!job.note}
        label={job.note ? `Edit extra instructions for ${title}` : `Add extra instructions for ${title}`}
        disabled={noteLocked}
        onPress={() => dispatch(openEditor("note", job, format))}
      />
      {onOpen ? <IconButton size="sm" icon="SquareArrowOutUpRight" label={`Open ${title}`} disabled={busy} onPress={() => onOpen(job.agentId)} /> : null}
      {narrow ? <View style={{ flex: 1 }} /> : <View style={{ width: space.xs }} />}
      <Toggle
        value={on}
        disabled={busy}
        onValueChange={(value) => props.onToggle(job, value)}
        theme={theme}
        accessibilityLabel={`Continue ${title} automatically at ${clock}, ${resetSpoken}`}
      />
    </View>
  );

  const timeTile = (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Change time for ${title}, now ${clock}`}
      accessibilityState={{ disabled: timeLocked }}
      disabled={timeLocked}
      hitSlop={6}
      onPress={() => dispatch(openEditor("time", job, format))}
      style={(state) => [
        {
          minWidth: narrow ? undefined : 94,
          alignSelf: narrow ? "flex-start" : undefined,
          flexDirection: narrow ? "row" : "column",
          alignItems: narrow ? "center" : "flex-start",
          justifyContent: "center",
          gap: narrow ? space.sm : 2,
          paddingVertical: narrow ? space.xs : 9,
          paddingHorizontal: narrow ? space.sm : space.md,
          borderRadius: radius.lg,
          backgroundColor: on
            ? accentSoft(colors, press(state).hovered || press(state).pressed ? 0.17 : 0.11)
            : alpha(colors.foreground, press(state).hovered ? 0.09 : 0.055),
          opacity: timeLocked ? 0.8 : 1,
        } as ViewStyle,
      ]}
    >
      <Txt variant="heading" digits weight="700" style={{ fontSize: 19, color: on ? colors.foreground : colors.foregroundMuted }}>{clock}</Txt>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
        <SpokenText style={{ ...typeScale.caption, color: on ? colors.accent : colors.foregroundMuted, fontWeight: "600", ...numeric }} spoken={statusLine(relativeSpoken(job.dueAt, now))}>
          {relativeLabel(job.dueAt, now)}
        </SpokenText>
        {timeLocked ? null : <Icon name="Pencil" size={11} color={colors.foregroundMuted} />}
      </View>
    </Pressable>
  );

  return (
    <Card pad="none" testID={`resume-${job.agentId}`} style={busy ? { backgroundColor: mix(colors.surface1, colors.accent, 0.1) } : undefined}>
      {editing === "time" && session?.time ? (
        <View style={{ padding: space.md }}>
          <TimeEditor
            job={job}
            now={now}
            time={session.time}
            onChange={(entry) => dispatch({ type: "set-time", entry })}
            onSave={(dueAt) => props.onReschedule(job, dueAt)}
            onCancel={() => dispatch({ type: "cancel" })}
          />
        </View>
      ) : (
        <View style={{ flexDirection: narrow ? "column" : "row", alignItems: narrow ? "stretch" : "center", gap: narrow ? space.sm : space.md, padding: narrow ? space.md : space.md }}>
          {narrow ? timeTile : null}
          {narrow ? null : <View style={{ paddingLeft: 2 }}>{timeTile}</View>}
          <View style={{ flex: 1, minWidth: 0, gap: 7 }}>
            <View style={{ flexDirection: "row", alignItems: "flex-start", gap: space.sm }}>
              <View style={{ flex: 1, minWidth: 0, gap: 5 }}>
                <Txt variant="title" weight="600" numberOfLines={2} tone={on ? "default" : "muted"} style={{ fontSize: 15.5, letterSpacing: -0.15 }}>{title}</Txt>
                <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
                  {upstream ? <Badge label={upstream} tone="accent" /> : <Badge label={providerLabel(job)} />}
                  {badge ? <Badge label={badge.label} tone={badge.tone} dot accessibilityLabel={statusLine(relativeSpoken(job.dueAt, now))} /> : null}
                  {busy ? <Spinner /> : null}
                  {job.background ? <Badge label="Background" icon="Layers" /> : null}
                </View>
              </View>
              {narrow ? null : actions}
            </View>
            {metaLine ? (
              <Txt variant="caption" tone="muted" numberOfLines={2} digits style={{ lineHeight: 17 }}>{metaLine}</Txt>
            ) : null}
            {job.note && editing !== "note" ? (
              <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
                <Icon name="NotebookPen" size={12} color={colors.foregroundMuted} />
                <Txt variant="caption" tone="muted" numberOfLines={1} style={{ flex: 1 }}>{notePreview(job.note, 120)}</Txt>
              </View>
            ) : null}
            {narrow ? actions : null}
          </View>
        </View>
      )}
      {/* Below the time and title, which stay in view so a refused save can be checked against them. */}
      {session && editing === "note" ? (
        <View style={{ paddingHorizontal: narrow ? space.md : space.md, paddingBottom: space.md, paddingTop: 0 }}>
          <NoteEditor job={job} session={session} dispatch={dispatch} hostId={props.hostId} locked={busy} />
        </View>
      ) : null}
    </Card>
  );
}
