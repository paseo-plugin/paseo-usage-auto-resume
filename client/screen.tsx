import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { useRpc } from "@getpaseo/plugin/client";
import { Icon, ScrollView, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { RefreshControl, View } from "react-native";
import {
  listHistoryRpc,
  listScheduledRpc,
  rescheduleRpc,
  setAllEnabledRpc,
  setEnabledRpc,
  type ScheduledJob,
} from "../shared/rpc";
import { activityModel, dimensions, filteredRows, type Filters } from "./activity";
import { bulkAction, byDueAt, groupByDay, placeLabel, refusalLabel, resumeSummary, SCHEDULE_CHANGED, upstreamLabel, type TimeFormat } from "./format";
import { HistorySection } from "./history";
import { FilterBar, QuotaPanel } from "./insights";
import { historyQueryKey, jobsQueryKey, quotaQueryKey } from "./query-keys";
import { ResumeCard } from "./resume-card";
import { notifyScheduleChanged } from "./schedule-changes";
import { hairline, radius, space } from "./tokens";
import { useScheduleChanges } from "./use-changes";
import { useEditSession } from "./use-edit-session";
import { useTimeFormat } from "./use-time-format";
import { Banner, Button, Card, EmptyState, IconButton, KitTheme, Skeleton, Txt, useKit } from "./ui-kit";

/** Re-renders on a cadence so countdowns stay current without refetching. */
function useNow(intervalMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}

/** Widths the screen is laid out for, measured on its own box: the pane may be narrower than the window. */
const NARROW_BELOW = 680;
const WIDE_FROM = 980;

function StatCell({ value, label, tone }: { value: string; label: string; tone?: "default" | "muted" | "danger" | "warning" | "success" }) {
  return (
    <View style={{ flex: 1, minWidth: 68, gap: 1, paddingVertical: 4, paddingHorizontal: space.md, alignItems: "flex-start" }}>
      <Txt variant="heading" weight="700" digits tone={tone ?? "default"} style={{ fontSize: 21 }}>{value}</Txt>
      <Txt variant="eyebrow" tone="muted" style={{ fontSize: 10 }}>{label}</Txt>
    </View>
  );
}

/** The hero at the top: when the next resume fires, which agent it is, and the counts at a glance. */
function NextResumeHero(props: {
  jobs: readonly ScheduledJob[];
  allJobs: readonly ScheduledJob[];
  now: number;
  format: TimeFormat;
  narrow: boolean;
}) {
  const { colors } = useKit();
  const { jobs, allJobs, now, format, narrow } = props;
  const summary = resumeSummary(jobs, now, format);
  const nextJob = byDueAt(jobs.filter((job) => job.enabled))[0];
  const nextTitle = nextJob ? (nextJob.title ?? "Untitled agent") : null;
  const upstream = nextJob ? upstreamLabel(nextJob) : null;
  const model = nextJob ? activityModel(nextJob) : null;
  const place = nextJob ? placeLabel(nextJob) : null;
  const hasJobs = allJobs.length > 0;

  if (!jobs.length) return null;

  const nextLabel = nextJob?.waiting ? "Next verification" : nextJob?.kind === "overload" ? "Next retry" : "Next resume";
  return (
    <Card pad="none" tone={nextJob ? "accent" : "neutral"} testID="status-strip" style={{ overflow: "hidden" }}>
      <View style={{ flexDirection: narrow ? "column" : "row", alignItems: narrow ? "stretch" : "center", gap: narrow ? space.lg : space.xl, padding: narrow ? space.lg : space.xl }}>
        <View style={{ flex: 1, minWidth: 0, gap: space.sm }}>
          {nextJob && summary.next ? (
            <>
              <Txt variant="eyebrow" tone="accent">{nextLabel}</Txt>
              <View style={{ flexDirection: "row", alignItems: "baseline", flexWrap: "wrap", gap: space.sm }}>
                <Txt
                  variant="hero"
                  digits
                  tone="default"
                  accessibilityLabel={`${nextLabel}: ${summary.next.time}, ${summary.next.spoken}`}
                  style={{ fontSize: narrow ? 34 : 38, lineHeight: narrow ? 38 : 42 }}
                >{summary.next.time}</Txt>
                <Txt variant="label" weight="600" tone="accent" style={{ fontSize: 14 }}>{summary.next.relative}</Txt>
              </View>
              <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: space.sm, marginTop: 2 }}>
                <Txt variant="title" weight="600" numberOfLines={1} style={{ flexShrink: 1 }}>{nextTitle}</Txt>
                {upstream ? (
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: 8, paddingVertical: 2, borderRadius: radius.pill, borderWidth: 1, borderColor: hairline(colors) }}>
                    <Icon name="Sparkles" size={11} color={colors.accent} />
                    <Txt variant="caption" weight="600" tone="accent">{upstream}</Txt>
                  </View>
                ) : null}
              </View>
              {model || place ? (
                <Txt variant="caption" tone="muted" numberOfLines={1} style={{ opacity: 0.95 }}>
                  {[model, place].filter(Boolean).join("  ·  ")}
                </Txt>
              ) : null}
            </>
          ) : (
            <>
              <Txt variant="eyebrow" tone="muted">Schedules</Txt>
              <Txt variant={narrow ? "display" : "hero"} weight="700" style={{ fontSize: narrow ? 26 : 32, lineHeight: narrow ? 32 : 38 }}>{summary.title}</Txt>
              <Txt variant="body" tone="muted" style={{ fontSize: 13 }}>Turn a schedule back on to resume it at its reset time.</Txt>
            </>
          )}
        </View>
        <View
          style={{
            flexDirection: "row",
            alignSelf: narrow ? "stretch" : "center",
            borderRadius: radius.lg,
            backgroundColor: colors.surface1,
            borderWidth: 1,
            borderColor: hairline(colors),
            overflow: "hidden",
          }}
        >
          <StatCell value={String(allJobs.length - summary.counts.skipped)} label="Active" />
          <View style={{ width: 1, backgroundColor: hairline(colors) }} />
          <StatCell value={String(summary.counts.checks)} label="Verifying" tone={summary.counts.checks ? "warning" : "muted"} />
          <View style={{ width: 1, backgroundColor: hairline(colors) }} />
          <StatCell value={String(summary.counts.skipped)} label="Skipped" tone={summary.counts.skipped ? "default" : "muted"} />
        </View>
      </View>
    </Card>
  );
}

/** A day heading with a quiet rule trailing to the right, carrying the count. */
function DayHeading({ label, count }: { label: string; count: number }) {
  const { colors } = useKit();
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm, paddingHorizontal: 4 }}>
      <Txt variant="title" weight="700" style={{ fontSize: 14 }}>{label}</Txt>
      <Txt variant="caption" tone="muted" digits>{count} {count === 1 ? "resume" : "resumes"}</Txt>
      <View style={{ flex: 1, height: 1, backgroundColor: hairline(colors), marginLeft: 2 }} />
    </View>
  );
}

export function AutoResumeScreen({ theme, host, layout, navigation }: PluginScreenProps) {
  const format = useTimeFormat();
  const [width, setWidth] = useState(0);
  const listScheduled = useRpc(listScheduledRpc);
  const listHistory = useRpc(listHistoryRpc);
  const setEnabled = useRpc(setEnabledRpc);
  const setAllEnabled = useRpc(setAllEnabledRpc);
  const reschedule = useRpc(rescheduleRpc);
  const queryClient = useQueryClient();
  const toast = useToast();
  const now = useNow(15_000);
  const queryKey = useMemo(() => jobsQueryKey(host.id), [host.id]);
  const historyKey = useMemo(() => historyQueryKey(host.id), [host.id]);

  // The full refresh is a safety net for renamed or moved agents, not the update path.
  const query = useQuery({
    queryKey,
    queryFn: async () => (await listScheduled({})).jobs,
    refetchInterval: 120_000,
  });
  const [session, dispatch] = useEditSession(query.data);
  const history = useQuery({
    queryKey: historyKey,
    queryFn: async () => (await listHistory({})).entries,
    refetchInterval: 120_000,
  });
  useScheduleChanges(queryClient, [queryKey, historyKey]);
  const refresh = () => {
    void query.refetch();
    void history.refetch();
    void queryClient.invalidateQueries({ queryKey: quotaQueryKey(host.id), exact: true });
  };

  /** A change never records a result itself, but one may have come due meanwhile. */
  function settled() {
    notifyScheduleChanged();
    void queryClient.invalidateQueries({ queryKey: historyKey });
    return queryClient.invalidateQueries({ queryKey });
  }

  /** Applies a change to the cached list at once and returns what to roll back to. */
  async function optimistic(change: (jobs: ScheduledJob[]) => ScheduledJob[]) {
    await queryClient.cancelQueries({ queryKey });
    const previous = queryClient.getQueryData<ScheduledJob[]>(queryKey);
    queryClient.setQueryData<ScheduledJob[]>(queryKey, (jobs) => (jobs ? change(jobs) : jobs));
    return { previous };
  }

  function rollback(error: unknown, context: { previous?: ScheduledJob[] } | undefined) {
    if (context?.previous) queryClient.setQueryData(queryKey, context.previous);
    toast.error(error instanceof Error ? error.message : "Could not update the schedule.");
  }

  const toggle = useMutation({
    mutationFn: async (input: { job: ScheduledJob; enabled: boolean }) => {
      const { changed } = await setEnabled({
        agentId: input.job.agentId,
        id: input.job.id,
        dueAt: input.job.dueAt,
        enabled: input.enabled,
      });
      if (!changed) throw new Error(SCHEDULE_CHANGED);
    },
    onMutate: ({ job, enabled }) =>
      optimistic((jobs) => jobs.map((entry) => (entry.id === job.id ? { ...entry, enabled } : entry))),
    onError: (error, _input, context) => rollback(error, context),
    onSettled: settled,
  });

  // Moving a job turns it on, like changing an alarm's time; it may also change its day group.
  const move = useMutation({
    mutationFn: async (input: { job: ScheduledJob; dueAt: string }) => {
      const result = await reschedule({ agentId: input.job.agentId, id: input.job.id, dueAt: input.job.dueAt, newDueAt: input.dueAt });
      if (!result.changed) throw new Error(refusalLabel(input.job, result, format));
    },
    onMutate: ({ job, dueAt }) => {
      // Only this row's time editor closes; one open on another row, or a note, stays.
      dispatch({ type: "moved", reservation: job.id });
      return optimistic((jobs) =>
        byDueAt(jobs.map((entry) => (entry.id === job.id ? { ...entry, dueAt, enabled: true } : entry))),
      );
    },
    onError: (error, _input, context) => rollback(error, context),
    onSettled: settled,
  });

  // Only the rows on screen change; one being sent cannot be turned off any more.
  const toggleAll = useMutation({
    mutationFn: async (input: { enabled: boolean; jobs: ScheduledJob[] }) =>
      (
        await setAllEnabled({
          enabled: input.enabled,
          jobs: input.jobs.map(({ agentId, id, dueAt }) => ({ agentId, id, dueAt })),
        })
      ).changed,
    onMutate: ({ enabled, jobs: shown }) => {
      const ids = new Set(shown.map((job) => job.id));
      return optimistic((jobs) => jobs.map((entry) => (ids.has(entry.id) ? { ...entry, enabled } : entry)));
    },
    onSuccess: (changed, { enabled }) =>
      toast.show(`${changed} ${changed === 1 ? "schedule" : "schedules"} turned ${enabled ? "on" : "off"}`),
    onError: (error, _input, context) => rollback(error, context),
    onSettled: settled,
  });

  const openAgent = navigation ? (agentId: string) => navigation.openAgent({ agentId }) : undefined;
  const [filters, setFilters] = useState<Filters>({});
  const filtering = dimensions.some((key) => filters[key]);
  const jobs = useMemo(() => filteredRows(query.data ?? [], filters), [query.data, filters]);
  const narrow = width > 0 ? width < NARROW_BELOW : layout.compact;
  const wide = width >= WIDE_FROM;
  const bulk = bulkAction(jobs);

  let upcoming = null;
  if (query.isPending) {
    upcoming = (
      <View style={{ gap: space.md }}>
        {[0, 1].map((key) => (
          <Card key={key} pad="md" style={{ gap: space.md }}>
            <Skeleton width="45%" height={18} />
            <Skeleton width="70%" height={13} />
            <Skeleton width="30%" height={13} />
          </Card>
        ))}
      </View>
    );
  } else if (query.data && jobs.length > 0) {
    upcoming = groupByDay(jobs, now).map((group) => (
      <View key={group.label} style={{ gap: space.sm + 2 }}>
        <DayHeading label={group.label} count={group.jobs.length} />
        <View style={{ gap: space.md }}>
          {group.jobs.map((job) => (
            <ResumeCard
              key={job.agentId}
              job={job}
              now={now}
              format={format}
              session={session}
              dispatch={dispatch}
              narrow={narrow}
              hostId={host.id}
              onOpen={openAgent}
              onReschedule={(target, dueAt) => move.mutate({ job: target, dueAt })}
              onToggle={(target, enabled) => toggle.mutate({ job: target, enabled })}
            />
          ))}
        </View>
      </View>
    ));
  }

  const top = query.isPending ? (
    <Card pad="lg" style={{ gap: space.md }}>
      <Skeleton width="30%" height={12} />
      <Skeleton width="45%" height={38} />
      <Skeleton width="60%" height={14} />
    </Card>
  ) : !query.data ? (
    <Card pad="none">
      <EmptyState
        tone="danger"
        icon="TriangleAlert"
        title="Couldn’t load schedules"
        body={query.error instanceof Error ? query.error.message : String(query.error)}
        action={<Button variant="secondary" icon="RefreshCw" label="Try again" onPress={() => void query.refetch()} />}
      />
    </Card>
  ) : jobs.length === 0 && filtering ? (
    <Card pad="none" testID="status-strip">
      <EmptyState
        icon="ListFilter"
        title="No matching schedules"
        body="Nothing scheduled matches these filters."
        action={<Button size="sm" variant="secondary" label="Clear filters" onPress={() => setFilters({})} />}
      />
    </Card>
  ) : jobs.length === 0 ? (
    <Card pad="none" testID="status-strip">
      <EmptyState
        icon="AlarmClockCheck"
        title="No resumes waiting"
        body="When an Oh My Pi conversation stops at a usage limit, its resume appears here."
      />
    </Card>
  ) : (
    <NextResumeHero jobs={jobs} allJobs={query.data ?? []} now={now} format={format} narrow={narrow} />
  );

  const insights = (
    <>
      <QuotaPanel key={host.id} hostId={host.id} now={now} format={format} />
      {!query.data ? null : <HistorySection query={history} filters={filters} format={format} onOpen={openAgent} />}
    </>
  );

  const list = (
    <View style={{ flex: 1, minWidth: 0, gap: space.xl }}>
      {upcoming}
    </View>
  );

  return (
    <KitTheme theme={theme}>
      <ScrollView
        style={{ flex: 1, backgroundColor: theme.colors.surface0 }}
        contentContainerStyle={{ padding: layout.compact ? space.lg : space.xl + 4, paddingBottom: space.xxl * 2 }}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          layout.compact ? (
            <RefreshControl refreshing={query.isRefetching} onRefresh={refresh} tintColor={theme.colors.foregroundMuted} />
          ) : undefined
        }
      >
        <View
          onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
          style={{ width: "100%", maxWidth: 1120, alignSelf: "center", gap: space.xl }}
        >
          <View style={{ flexDirection: "row", alignItems: "flex-end", flexWrap: "wrap", gap: space.md }}>
            <View style={{ flex: 1, flexBasis: 240, minWidth: 0, gap: 2 }}>
              <Txt variant="eyebrow" tone="muted">Oh My Pi</Txt>
              <Txt variant="display" accessibilityRole="header">Auto Resume</Txt>
              <Txt variant="caption" tone="muted" style={{ fontSize: 13 }}>Continues the same conversation after a usage limit resets.</Txt>
            </View>
            <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm }}>
              {jobs.length ? (
                <Button
                  size="sm"
                  variant="secondary"
                  icon={bulk.enabled ? "Power" : "PowerOff"}
                  label={filtering ? (bulk.enabled ? "Turn on" : "Turn off") : bulk.label}
                  accessibilityLabel={filtering ? `Turn ${bulk.enabled ? "on" : "off"} all shown schedules` : bulk.label}
                  onPress={() => toggleAll.mutate({ enabled: bulk.enabled, jobs: jobs.filter((job) => !job.sending) })}
                />
              ) : null}
              <IconButton size="sm" variant="secondary" icon="RefreshCw" label="Refresh" disabled={query.isFetching || history.isFetching} onPress={refresh} />
            </View>
          </View>

          {top}

          <FilterBar jobs={query.data} history={history.data} filters={filters} onChange={setFilters} />
          {filtering && session && !jobs.some((job) => job.id === session.reservation) ? (
            <Banner tone="info" message="Clear filters to return to the open editor." action={<Button size="sm" variant="secondary" label="Clear filters" onPress={() => setFilters({})} />} />
          ) : null}
          {/* A failed refresh keeps the list it has, which may be out of date. */}
          {query.isError && query.data ? (
            <Banner
              tone="warning"
              message="Couldn’t refresh schedules. This list may be out of date."
              action={<Button size="sm" variant="secondary" label="Try again" loading={query.isFetching} onPress={refresh} />}
            />
          ) : null}

          <View style={{ flexDirection: wide ? "row" : "column", alignItems: wide ? "flex-start" : "stretch", gap: wide ? space.xl : space.xl }}>
            {list}
            <View style={{ width: wide ? 392 : "100%", flexShrink: 0, gap: space.xl }}>{insights}</View>
          </View>
        </View>
      </ScrollView>
    </KitTheme>
  );
}

