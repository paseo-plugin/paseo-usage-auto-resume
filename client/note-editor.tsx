import { useRpc } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { View } from "react-native";
import { NOTE_MAX_CHARS } from "../shared/prompt";
import { setNoteRpc, type ScheduledJob } from "../shared/rpc";
import type { EditEvent, EditSession } from "./edit-session";
import { charactersLeft, noteRefusal } from "./format";
import { jobsQueryKey } from "./query-keys";
import { notifyScheduleChanged } from "./schedule-changes";
import { space } from "./tokens";
import { Banner, Button, Input, Txt } from "./ui-kit";

/**
 * Writes the note sent after one reservation's continue. What is typed, the reservation it is for
 * and the save in flight live in the surface's `session`, so a row drawn again keeps them. Saving
 * never moves or switches the reservation, and the typed text stays through every failure.
 */
export function NoteEditor(props: {
  job: ScheduledJob;
  session: EditSession;
  dispatch(event: EditEvent): void;
  hostId: string;
  /** Saving is off, as while the reservation could not be refreshed; the typed text stays. */
  locked?: boolean;
}) {
  const { job, session, dispatch } = props;
  const setNote = useRpc(setNoteRpc);
  const queryClient = useQueryClient();
  const toast = useToast();
  const queryKey = jobsQueryKey(props.hostId);
  const { agentId } = job;

  // The results are handled here, not per call, so they still arrive if the row is drawn again.
  const save = useMutation({
    mutationFn: async ({ note, reservation }: { note: string; reservation: string; opened: object }) => {
      await queryClient.cancelQueries({ queryKey });
      return setNote({ agentId, id: reservation, note });
    },
    onSuccess: (result, { note, reservation, opened }) => {
      // Refused only once the reservation is gone, replaced or being sent: the list then closes the editor.
      if (!result.changed) return dispatch({ type: "refused", opened, problem: noteRefusal(result.reason) });
      const saved = note.trim() || undefined;
      queryClient.setQueryData<ScheduledJob[]>(queryKey, (jobs) => jobs?.map((entry) =>
        entry.id === reservation ? { ...entry, note: saved } : entry));
      toast.show(saved ? "Extra instructions saved" : "Extra instructions removed", { variant: "success" });
      dispatch({ type: "saved", opened });
    },
    onError: (_error, { opened }) => dispatch({ type: "failed", opened, problem: "Couldn’t save the extra instructions. Try again." }),
    onSettled: () => {
      notifyScheduleChanged();
      return queryClient.invalidateQueries({ queryKey });
    },
  });
  const submit = (note: string) => {
    dispatch({ type: "save" });
    save.mutate({ note, reservation: session.reservation, opened: session.opened });
  };

  const { draft: text, problem } = session;
  const busy = session.saving;
  const blocked = busy || !!props.locked;
  // Save compares with the saved note, which another surface may have changed meanwhile.
  const unchanged = text.trim() === (job.note ?? "");
  const left = charactersLeft(text.length, NOTE_MAX_CHARS);
  return (
    <View style={{ gap: space.md }}>
      <Input
        accessibilityLabel={`Extra instructions for ${job.title ?? "Untitled agent"}`}
        multiline
        numberOfLines={5}
        maxLength={NOTE_MAX_CHARS}
        autoFocus
        value={text}
        onChangeText={(value) => dispatch({ type: "type", text: value })}
        editable={!busy}
        placeholder="Extra instructions sent after the continue prompt"
        textAlignVertical="top"
        invalid={!!problem}
        onKeyPress={(event) => {
          if (event.nativeEvent.key === "Escape") dispatch({ type: "escape" });
        }}
        style={{ minHeight: 112, maxHeight: 220 }}
      />
      {problem ? (
        <Banner tone="danger" message={problem} />
      ) : left ? (
        <Txt variant="caption" tone="muted" accessibilityLiveRegion="polite">{left}</Txt>
      ) : null}
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space.sm }}>
        {job.note ? <Button size="sm" variant="secondary" icon="Trash2" label="Remove" disabled={blocked} onPress={() => submit("")} /> : null}
        <View style={{ flex: 1 }} />
        <Button size="sm" variant="ghost" label="Cancel" disabled={busy} onPress={() => dispatch({ type: "cancel" })} />
        <Button size="sm" variant="primary" label="Save" accessibilityLabel="Save extra instructions" loading={busy} disabled={blocked || unchanged} onPress={() => submit(text)} />
      </View>
    </View>
  );
}
