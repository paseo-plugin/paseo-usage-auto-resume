import { useRpc, type PluginButtonContentProps } from "@getpaseo/plugin/client";
import { Icon, ScrollView, useToast } from "@getpaseo/plugin/client/ui";
import * as sdkUi from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, type ReactNode } from "react";
import { Pressable, View } from "react-native";
import { listScheduledRpc, rescheduleRpc, resumeNowRpc, setEnabledRpc, type ScheduledJob } from "../shared/rpc";
import { byDueAt, dayLabel, delayChoices, formatClock, modelShortLabel, notePreview, providerLabel, RESUME_NOW_UNFINISHED, refusalLabel, relativeLabel, relativeSpoken, resumeNowToast, SCHEDULE_CHANGED, upstreamLabel, waitingLabel } from "./format";
import { editorLocks, openEditor } from "./edit-session";
import { NoteEditor } from "./note-editor";
import { SpokenText } from "./spoken-text";
import { historyQueryKey, jobsQueryKey } from "./query-keys";
import { useScheduleChanges } from "./use-changes";
import { space, typeScale } from "./tokens";
import { Badge, Banner, Button, Card, EmptyState, IconButton, KitTheme, Spinner, Txt } from "./ui-kit";
import { useTimeFormat } from "./use-time-format";
import { notifyScheduleChanged } from "./schedule-changes";
import { TimeEditor } from "./time-editor";
import { useEditSession } from "./use-edit-session";
import { CreditAction } from "./quota-pill";
import { FallbackControls } from "./fallback";
import { Toggle } from "./toggle";

export function ConversationControls(props: PluginButtonContentProps) {
  // Composer contributions are always agent-scoped.
  return props.context === "agent" ? <AgentControls {...props} agentId={props.agentId} /> : null;
}

function AgentControls({ agentId, theme, host, layout, close }: PluginButtonContentProps & { agentId: string }) {
  const format = useTimeFormat();
  const list = useRpc(listScheduledRpc);
  const setEnabled = useRpc(setEnabledRpc);
  const reschedule = useRpc(rescheduleRpc);
  const resumeNow = useRpc(resumeNowRpc);
  const queryClient = useQueryClient();
  const toast = useToast();
  const queryKey = jobsQueryKey(host.id);
  // The full refresh is a safety net; pushed changes and local actions update it at once.
  const query = useQuery({ queryKey, queryFn: async () => (await list({})).jobs, refetchInterval: 120_000 });
  useScheduleChanges(queryClient, [queryKey]);
  const job = query.data?.find((entry) => entry.agentId === agentId);
  const [now, setNow] = useState(Date.now);
  const [session, dispatch] = useEditSession(query.data);
  const editing = session?.kind ?? null;
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 10_000);
    return () => clearInterval(timer);
  }, []);

  const action = useMutation({
    mutationFn: async (input: { job: ScheduledJob } & ({ kind: "toggle"; enabled: boolean } | { kind: "move"; dueAt: string })) => {
      await queryClient.cancelQueries({ queryKey });
      const pin = { agentId, id: input.job.id, dueAt: input.job.dueAt };
      if (input.kind === "toggle") {
        const result = await setEnabled({ ...pin, enabled: input.enabled });
        if (!result.changed) throw new Error(SCHEDULE_CHANGED);
      } else {
        const result = await reschedule({ ...pin, newDueAt: input.dueAt });
        if (!result.changed) throw new Error(refusalLabel(input.job, result, format));
      }
    },
    onSuccess: (_result, input) => {
      if (input.kind === "move") dispatch({ type: "moved", reservation: input.job.id });
      // Reflect only an acknowledged mutation, in the sidebar's shared cache too.
      queryClient.setQueryData<ScheduledJob[]>(queryKey, (jobs) => {
        if (!jobs) return jobs;
        const updated = jobs.map((entry) =>
          entry.id !== input.job.id || entry.dueAt !== input.job.dueAt ? entry : input.kind === "toggle"
            ? { ...entry, enabled: input.enabled }
            : { ...entry, dueAt: input.dueAt, enabled: true });
        // A move changes the order; the list header and rows read it earliest first.
        return input.kind === "move" ? byDueAt(updated) : updated;
      });
      toast.show(input.kind === "toggle" ? `Auto Resume turned ${input.enabled ? "on" : "off"}` : "Resume time updated");
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : "Could not update the schedule."),
    onSettled: () => {
      notifyScheduleChanged();
      return queryClient.invalidateQueries({ queryKey });
    },
  });
  // The server checks the agent and its usage first, which can take several seconds.
  const resume = useMutation({
    mutationFn: async (shown: ScheduledJob) => {
      await queryClient.cancelQueries({ queryKey });
      return resumeNow({ agentId, id: shown.id, dueAt: shown.dueAt });
    },
    onSuccess: (result, shown) => {
      const { message, tone } = resumeNowToast(result, Date.now(), format);
      toast.show(message, { variant: tone });
      if (result.result !== "sent") return;
      queryClient.setQueryData<ScheduledJob[]>(queryKey, (jobs) =>
        jobs?.filter((entry) => entry.id !== shown.id));
      close();
    },
    // A timeout, a lost connection or a server error: the daemon may still have finished, and sent.
    onError: () => toast.error(RESUME_NOW_UNFINISHED),
    onSettled: () => {
      notifyScheduleChanged();
      return Promise.all([queryClient.invalidateQueries({ queryKey }), queryClient.invalidateQueries({ queryKey: historyQueryKey(host.id) })]);
    },
  });
  const busy = action.isPending || resume.isPending || !!job?.sending;
  const disabled = busy || query.isError || query.isPending;
  // While a note is written nothing moves or sends the reservation here: the note is for this
  // continue, which would leave it behind, and a move would close the time the user is reading.
  const locks = editorLocks(session);
  const noteLocked = disabled || locks.note;
  const changeLocked = disabled || locks.time;
  const preview = job?.note ? notePreview(job.note, 200) : undefined;
  const upstream = job ? upstreamLabel(job) : null;
  const model = job?.model ? modelShortLabel(job.model) : null;
  const refreshAction = <Button size="sm" variant="secondary" icon="RefreshCw" label="Refresh status" loading={query.isFetching} onPress={() => void query.refetch()} />;
  return (
    <KitTheme theme={theme}>
      <PopoverBody>
        <View testID={`resume-conversation-${agentId}`} style={{ padding: layout.compact ? space.lg : space.lg + 2, gap: space.md + 2, width: "100%", maxWidth: 404 }}>
          <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: space.sm }}>
            <Txt variant="title" weight="700" accessibilityRole="header" style={{ flexShrink: 1, fontSize: 15.5 }}>Auto Resume</Txt>
            <View style={{ flex: 1 }} />
            {job?.background ? <Badge label="Background" icon="Layers" /> : null}
            {job ? <Badge label={job.sending ? "Continuing" : job.enabled ? "On" : "Off"} tone={job.sending ? "accent" : job.enabled ? "success" : "neutral"} dot /> : null}
          </View>
          {/* A failed refresh keeps what was shown, with every change off until it loads. */}
          {query.isError && query.data ? <Banner tone="warning" message="Couldn’t refresh this reservation." action={refreshAction} /> : null}
          {query.isPending ? <View style={{ paddingVertical: space.xl, alignItems: "center" }}><Spinner /></View> : !query.data ? (
            <Banner tone="danger" message="Couldn’t load this reservation." action={refreshAction} />
          ) : !job ? (
            <Card pad="none">
              <EmptyState dense icon="AlarmClockCheck" title="Nothing scheduled" body="No resume is waiting for this conversation." action={<Button size="sm" variant="secondary" label="Close" onPress={close} />} />
            </Card>
          ) : <>
            {/* The time and the controls that move it stay together; the editor replaces all of them. */}
            {editing === "time" && !busy && session?.time ? (
              <View style={{ paddingTop: space.xs }}>
                <TimeEditor key={job.dueAt} job={job} now={now} locked={disabled}
                  time={session.time} onChange={(entry) => dispatch({ type: "set-time", entry })}
                  onSave={(dueAt) => action.mutate({ kind: "move", job, dueAt })} onCancel={() => dispatch({ type: "cancel" })} />
              </View>
            ) : (
              <Card pad="md" tone={job.enabled ? "accent" : "neutral"} style={{ gap: space.sm }}>
                <View style={{ flexDirection: "row", alignItems: "flex-start", gap: space.sm }}>
                  <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                    <Txt variant="eyebrow" tone={job.enabled ? "accent" : "muted"}>{job.waiting ? "Next verification" : job.kind === "overload" ? "Overload retry" : "Next resume"}</Txt>
                    <View style={{ flexDirection: "row", alignItems: "baseline", flexWrap: "wrap", gap: space.sm }}>
                      <Txt variant="display" digits accessibilityLabel={`${job.waiting ? "Next check" : "Next resume"} ${formatClock(job.dueAt, format)}, ${relativeSpoken(job.dueAt, now)}`} style={{ fontSize: 34, lineHeight: 38 }}>{formatClock(job.dueAt, format)}</Txt>
                      <Txt variant="label" weight="600" tone={job.enabled ? "accent" : "muted"}>{relativeLabel(job.dueAt, now)}</Txt>
                    </View>
                    <Txt variant="caption" tone="muted">{dayLabel(job.dueAt, now)}</Txt>
                  </View>
                  <IconButton icon="Pencil" label="Change time" size="sm" variant="secondary" disabled={changeLocked} onPress={() => dispatch(openEditor("time", job, format))} />
                </View>
                {busy || !job.enabled || job.waiting || job.kind === "overload" ? (
                  <View style={{ gap: 2 }}>
                    <SpokenText style={{ ...typeScale.body, color: theme.colors.foreground, fontWeight: "500" }} spoken={stateLine(job, relativeSpoken(job.dueAt, now))}>
                      {stateLine(job, relativeLabel(job.dueAt, now))}
                    </SpokenText>
                    {job.waiting && job.enabled ? (
                      <SpokenText style={{ ...typeScale.caption, color: theme.colors.foregroundMuted }} spoken={`Next check ${relativeSpoken(job.dueAt, now)}`}>
                        Next check {relativeLabel(job.dueAt, now)}
                      </SpokenText>
                    ) : null}
                  </View>
                ) : null}
                {upstream || model ? (
                  <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space.sm, marginTop: 2 }}>
                    {upstream ? <Badge label={upstream} tone="accent" /> : <Badge label={providerLabel(job)} />}
                    {model ? <Txt variant="caption" tone="muted" numberOfLines={1} style={{ flexShrink: 1 }}>{model}</Txt> : null}
                  </View>
                ) : null}
              </Card>
            )}
            <ResumeNow key={`resume-now-${job.dueAt}`} disabled={changeLocked} pending={resume.isPending} onSend={() => resume.mutate(job)} />
            {editing === "time" ? null : (
              <View style={{ gap: 6 }}>
                <Txt variant="eyebrow" tone="muted" style={{ fontSize: 10 }}>Delay</Txt>
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space.sm }}>
                  {delayChoices(job, now, format).map((choice) => (
                    <Button
                      key={choice.label}
                      size="sm"
                      variant="secondary"
                      label={choice.label}
                      accessibilityLabel={choice.spoken}
                      accessibilityHint={choice.problem ?? undefined}
                      disabled={changeLocked || !!choice.problem}
                      onPress={() => action.mutate({ kind: "move", job, dueAt: choice.dueAt })}
                      style={{ flexGrow: 1, flexBasis: 0, minWidth: 74 }}
                    />
                  ))}
                </View>
              </View>
            )}
            <View style={{ flexDirection: "row", alignItems: "center", gap: space.md, paddingVertical: 2 }}>
              <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                <Txt variant="label" weight="600">Resume automatically</Txt>
                <Txt variant="caption" tone="muted">Continue once the limit resets.</Txt>
              </View>
              <Toggle theme={theme} value={job.enabled} disabled={disabled} accessibilityLabel="Resume automatically" onValueChange={(enabled) => action.mutate({ kind: "toggle", job, enabled })} />
            </View>
            {session?.kind === "note" ? (
              <Card pad="md"><NoteEditor job={job} session={session} dispatch={dispatch} hostId={host.id} locked={disabled} /></Card>
            ) : preview ? (
              <Pressable
                accessibilityRole="button" accessibilityLabel="Edit extra instructions" accessibilityHint={preview}
                accessibilityState={{ disabled: noteLocked }} disabled={noteLocked} onPress={() => dispatch(openEditor("note", job, format))}
              >
                <Card pad="md" style={{ flexDirection: "row", alignItems: "flex-start", gap: space.md, opacity: noteLocked ? 0.5 : 1 }}>
                  <Icon name="NotebookPen" size={15} color={theme.colors.foregroundMuted} />
                  <View style={{ flex: 1, gap: 2 }}>
                    <Txt variant="eyebrow" tone="muted" style={{ fontSize: 10 }}>Extra instructions</Txt>
                    <Txt variant="body" numberOfLines={3} style={{ fontSize: 13, lineHeight: 19 }}>{preview}</Txt>
                  </View>
                  <Icon name="Pencil" size={13} color={theme.colors.foregroundMuted} />
                </Card>
              </Pressable>
            ) : (
              <Button variant="secondary" icon="NotebookPen" fullWidth label="Add extra instructions" disabled={noteLocked} onPress={() => dispatch(openEditor("note", job, format))} />
            )}
            {job.enabled && !job.kind && !changeLocked ? <>
              <CreditAction key={`${job.id}:${job.dueAt}`} job={job} hostId={host.id} />
              <FallbackControls job={job} />
            </> : null}
            {action.isPending ? <Spinner /> : null}
          </>}
        </View>
      </PopoverBody>
    </KitTheme>
  );
}

// Paseo 0.20 apps cap the popover's height and leave scrolling to the plugin. Older apps scroll it
// themselves, and in their phone sheet a second sheet scroller would also set the sheet's height,
// so they get the body as it was. The SDK gives no app version: the app supplies this module, and
// ComposerPill arrived in it with the 0.20 popover change, so its presence marks a 0.20 app.
const appScrollsPopover = !("ComposerPill" in sdkUi);

function PopoverBody({ children }: { children: ReactNode }) {
  if (appScrollsPopover) return <>{children}</>;
  return (
    <View style={{ flex: 1, minHeight: 0 }}>
      <ScrollView style={{ flex: 1 }} keyboardShouldPersistTaps="handled">{children}</ScrollView>
    </View>
  );
}

/** The panel's state line; `left` is the time until the due time, compact on screen or in words for screen readers. */
function stateLine(job: ScheduledJob, left: string): string {
  return job.sending ? "Continuing…" : !job.enabled ? "Off" : waitingLabel(job) ?? `${job.kind === "overload" ? "Retries" : "Continues"} ${left}`;
}

/** Resume now asks once more in place: a sent continue cannot be taken back, and the delays sit right above. */
function ResumeNow({ disabled, pending, onSend }: { disabled: boolean; pending: boolean; onSend(): void }) {
  const [confirming, setConfirming] = useState(false);
  if (!confirming || pending) {
    return <Button variant="primary" size="lg" fullWidth icon="Play" label={pending ? "Sending…" : "Resume now"} accessibilityLabel="Resume now" loading={pending} disabled={disabled} onPress={() => setConfirming(true)} />;
  }
  return (
    <Card pad="md" style={{ gap: space.md }}>
      <View style={{ gap: 4 }}>
        <Txt variant="title" weight="700" accessibilityLiveRegion="polite" style={{ fontSize: 15 }}>Send the continue now?</Txt>
        <Txt variant="caption" tone="muted" style={{ fontSize: 13, lineHeight: 19 }}>The agent gets its continue prompt right away. This can’t be taken back.</Txt>
      </View>
      <View style={{ flexDirection: "row", gap: space.sm }}>
        <Button variant="ghost" label="Cancel" disabled={disabled} style={{ flex: 1 }} onPress={() => setConfirming(false)} />
        <Button variant="primary" icon="Send" label="Send now" disabled={disabled} style={{ flex: 1 }} onPress={() => { setConfirming(false); onSend(); }} />
      </View>
    </Card>
  );
}
