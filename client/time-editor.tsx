import { Icon } from "@getpaseo/plugin/client/ui";
import { View } from "react-native";
import type { ScheduledJob } from "../shared/rpc";
import { dayChoices, relativeLabel, relativeSpoken, timeEdit, timePlaceholder, type TimeEditorStart, type TimeEntry } from "./format";
import { SpokenText } from "./spoken-text";
import { numeric, space } from "./tokens";
import { Button, Input, SegmentedControl, Txt, useKit } from "./ui-kit";

/**
 * Replaces the time line while a time is typed. The draft lives with the surface, so a row drawn again
 * keeps it. It opens on the reservation's own time, which saves as is; the server has the final say on
 * any other. Days are counted from the moment it opened; the window check reads the current time on each
 * render, not this surface's clock. The field reads 24-hour and AM/PM spellings whatever the display style.
 */
export function TimeEditor(props: {
  job: ScheduledJob;
  now: number;
  /** The opening entry and the entry as typed. */
  time: { start: TimeEditorStart; entry: TimeEntry };
  onChange(entry: TimeEntry): void;
  /** Saving is off, as while the reservation could not be refreshed; the typed time stays. */
  locked?: boolean;
  onSave(dueAt: string): void;
  onCancel(): void;
}) {
  const { job, now } = props;
  const { colors } = useKit();
  const { start, entry } = props.time;
  const { text, day } = entry;
  // The days the user picked from stay the same calendar days while the editor is open.
  const choices = dayChoices(job.dueAt, start.openedAt);
  const { dueAt, unchanged, problem } = timeEdit(job, start, entry);
  const blocked = !!problem || !!props.locked;
  const save = () => {
    if (blocked) return;
    // The reservation's own time: nothing moves and nothing is recorded, so saving only closes the editor.
    if (unchanged) props.onCancel();
    else if (dueAt) props.onSave(dueAt);
  };
  const title = job.title ?? "Untitled agent";
  return (
    <View style={{ gap: space.md }}>
      <View style={{ gap: 1 }}>
        <Txt variant="title" weight="700" accessibilityRole="header" style={{ fontSize: 15 }}>Change time</Txt>
        <Txt variant="caption" tone="muted" numberOfLines={1}>{title}</Txt>
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space.md }}>
        <Input
          value={text}
          onChangeText={(value) => props.onChange({ ...entry, text: value })}
          autoFocus
          selectTextOnFocus
          maxLength={9}
          invalid={!!problem}
          placeholder={timePlaceholder(start.format)}
          keyboardType="numbers-and-punctuation"
          returnKeyType="done"
          accessibilityLabel={`New time for ${title}`}
          onSubmitEditing={save}
          onKeyPress={(event) => {
            if (event.nativeEvent.key === "Escape") props.onCancel();
          }}
          style={{ width: 128, fontSize: 22, lineHeight: 28, fontWeight: "700", textAlign: "center", paddingHorizontal: space.sm, ...numeric }}
        />
        <SegmentedControl
          size="sm"
          accessibilityLabel="Day"
          value={String(day)}
          options={choices.map((choice) => ({ value: String(choice.offset), label: choice.label }))}
          onChange={(value) => props.onChange({ ...entry, day: Number(value) })}
        />
      </View>
      {problem ? (
        <View style={{ flexDirection: "row", alignItems: "flex-start", gap: space.sm }} accessibilityLiveRegion="polite">
          <View style={{ paddingTop: 2 }}><Icon name="CircleAlert" size={14} color={colors.statusDanger} /></View>
          <Txt variant="caption" tone="danger" style={{ flex: 1 }}>{problem}</Txt>
        </View>
      ) : (
        <SpokenText style={{ fontSize: 12, lineHeight: 17, color: colors.foregroundMuted, ...numeric }} spoken={`${job.waiting ? "Checks again" : "Continues"} ${relativeSpoken(dueAt!, now)}.`}>
          {job.waiting ? "Checks again" : "Continues"} {relativeLabel(dueAt!, now)}.
        </SpokenText>
      )}
      <View style={{ flexDirection: "row", gap: space.sm, justifyContent: "flex-end" }}>
        <Button size="sm" variant="ghost" label="Cancel" onPress={props.onCancel} />
        <Button size="sm" variant="primary" icon="Check" label="Save time" disabled={blocked} onPress={save} />
      </View>
    </View>
  );
}
