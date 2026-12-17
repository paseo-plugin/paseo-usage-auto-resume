import { Icon } from "@getpaseo/plugin/client/ui";
import type { UseQueryResult } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { View } from "react-native";
import type { HistoryRow } from "../shared/rpc";
import { activityModel, activityStats, filteredRows, waitLabel, type Filters } from "./activity";
import { formatClock, historyDateLabel, historyOutcome, providerLabel, upstreamLabel, type OutcomeTone, type TimeFormat } from "./format";
import { space } from "./tokens";
import { Badge, Banner, Button, Card, Divider, EmptyState, IconButton, Section, Txt, useKit } from "./ui-kit";

/** Rows shown before "Show all"; the list spans a day and would push everything else down. */
const PREVIEW_ROWS = 5;

const outcomeIcon: Record<OutcomeTone, string> = { success: "CircleCheck", danger: "CircleX", warning: "TriangleAlert", neutral: "CircleSlash" };

function Stat({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 96, gap: 2, paddingVertical: 2, paddingHorizontal: 10 }}>
      <Txt variant="eyebrow" tone="muted" style={{ fontSize: 10 }}>{label}</Txt>
      <Txt variant="heading" digits weight="700" style={{ fontSize: 18, lineHeight: 23 }}>{value}</Txt>
      {note ? <Txt variant="caption" tone="muted" digits style={{ fontSize: 11.5 }}>{note}</Txt> : null}
    </View>
  );
}

export function ActivityStats({ entries }: { entries: HistoryRow[] }) {
  const stats = useMemo(() => activityStats(entries), [entries]);
  const { colors } = useKit();
  return (
    <Card pad="none" testID="activity-stats" style={{ flexDirection: "row", flexWrap: "wrap", rowGap: space.sm, paddingVertical: space.sm }}>
      <Stat
        label="Success"
        value={stats.successRate === null ? "—" : `${stats.successRate}%`}
        note={stats.successRate === null ? "No attempts" : `${stats.successes} of ${stats.attempts} resumed`}
      />
      <View aria-hidden style={{ width: 1, alignSelf: "stretch", backgroundColor: colors.border, opacity: 0.5 }} />
      <Stat label="Avg wait" value={stats.averageWaitMs === null ? "—" : waitLabel(stats.averageWaitMs)} note={stats.averageWaitMs === null ? "Unknown" : undefined} />
      <View aria-hidden style={{ width: 1, alignSelf: "stretch", backgroundColor: colors.border, opacity: 0.5 }} />
      <Stat
        label="Most exhausted"
        value={stats.count ? stats.mostExhausted.join(", ") : "None"}
        note={stats.count ? `${stats.count} ${stats.count === 1 ? "time" : "times"}` : "No usage limits"}
      />
    </Card>
  );
}

function HistoryItem({ entry, format, onOpen }: { entry: HistoryRow; format: TimeFormat; onOpen?: (agentId: string) => void }) {
  const { colors } = useKit();
  const title = entry.title ?? "Untitled agent";
  const outcome = historyOutcome(entry);
  const route = upstreamLabel(entry) ?? providerLabel(entry);
  const model = activityModel(entry);
  const when = `${formatClock(entry.at, format)} · ${historyDateLabel(entry.at)}`;
  const tone = outcome.tone === "neutral" ? colors.foregroundMuted : outcome.tone === "success" ? colors.statusSuccess : outcome.tone === "danger" ? colors.statusDanger : colors.statusWarning;
  return (
    <View
      accessible
      accessibilityLabel={`${title}: ${outcome.title}${outcome.detail ? `, ${outcome.detail}` : ""}, at ${when}`}
      style={{ flexDirection: "row", alignItems: "flex-start", gap: space.md, paddingVertical: 11, paddingHorizontal: space.md + 2 }}
    >
      <View style={{ paddingTop: 1 }}>
        <Icon name={outcomeIcon[outcome.tone]} size={16} color={tone} />
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
        <Txt variant="body" weight="500" numberOfLines={1} style={{ fontSize: 13.5 }}>{title}</Txt>
        <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
          <Badge label={outcome.title} tone={outcome.tone} dot />
          {outcome.detail ? <Txt variant="caption" tone="muted" style={{ flexShrink: 1 }}>{outcome.detail}</Txt> : null}
          {entry.background ? <Badge label="Background" /> : null}
        </View>
        <Txt variant="caption" tone="muted" numberOfLines={2} digits style={{ fontSize: 11.5 }}>
          {[when, route, model].filter(Boolean).join("  ·  ")}
        </Txt>
      </View>
      {onOpen && entry.workspaceId ? (
        <IconButton
          size="sm"
          icon="SquareArrowOutUpRight"
          label={entry.archived ? `Open ${title} (archived)` : `Open ${title}`}
          disabled={entry.archived}
          onPress={() => onOpen(entry.agentId)}
        />
      ) : null}
    </View>
  );
}

/** Final results from the last 24 hours: stats first, then the newest rows. */
export function HistorySection(props: {
  query: UseQueryResult<HistoryRow[]>;
  filters: Filters;
  format: TimeFormat;
  onOpen?: (agentId: string) => void;
}) {
  const { query, filters, format, onOpen } = props;
  const [all, setAll] = useState(false);
  const entries = useMemo(() => filteredRows(query.data ?? [], filters), [query.data, filters]);
  if (query.isPending) return null;
  if (query.isError) {
    return (
      <Section title="Recent activity">
        <Banner tone="danger" message="Couldn’t load recent activity." action={<Button size="sm" variant="secondary" label="Try again" onPress={() => void query.refetch()} />} />
      </Section>
    );
  }
  if (entries.length === 0) {
    return query.data.length ? (
      <Section title="Recent activity" description="Last 24 hours">
        <Card pad="md"><Txt variant="caption" tone="muted" style={{ fontSize: 13 }}>No matching activity.</Txt></Card>
      </Section>
    ) : (
      <Section title="Recent activity" description="Last 24 hours">
        <Card pad="none">
          <EmptyState dense icon="History" title="No activity yet" body="Resumes that run or are skipped show up here." />
        </Card>
      </Section>
    );
  }
  const shown = all ? entries : entries.slice(0, PREVIEW_ROWS);
  const hidden = entries.length - shown.length;
  return (
    <Section title="Recent activity" description="Last 24 hours" count={`${entries.length}`} testID="recent-activity">
      <ActivityStats entries={entries} />
      <Card pad="none">
        {shown.map((entry, index) => (
          <View key={entry.id}>
            {index > 0 ? <Divider inset={space.lg} /> : null}
            <HistoryItem entry={entry} format={format} onOpen={onOpen} />
          </View>
        ))}
        {entries.length > PREVIEW_ROWS ? (
          <>
            <Divider />
            <View style={{ padding: space.sm }}>
              <Button
                size="sm"
                variant="ghost"
                fullWidth
                icon={all ? "ChevronUp" : "ChevronDown"}
                label={all ? "Show fewer" : `Show ${hidden} more`}
                onPress={() => setAll(!all)}
              />
            </View>
          </>
        ) : null}
      </Card>
    </Section>
  );
}
