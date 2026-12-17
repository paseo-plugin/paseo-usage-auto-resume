import { useRpc } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { View } from "react-native";
import { listQuotaRpc, type QuotaRow } from "../shared/insights";
import type { HistoryRow, ScheduledJob } from "../shared/rpc";
import { dimensions, filterChoices, windowUsage, type Filters } from "./activity";
import { accountName, resetLabel, upstreamName, usageWindowLabel, type TimeFormat } from "./format";
import { quotaQueryKey } from "./query-keys";
import { accentSoft, alpha, radius, space, type Tone } from "./tokens";
import { Badge, Banner, Button, Card, Chip, EmptyState, IconButton, IconTile, QuotaMeter, Section, Skeleton, Txt, useKit } from "./ui-kit";

const status: Record<QuotaRow["status"], { label: string; tone: Tone }> = {
  ready: { label: "Available", tone: "success" },
  limited: { label: "Limit reached", tone: "danger" },
  unknown: { label: "Usage unknown", tone: "neutral" },
};

/** A compact monogram for each upstream, so a card reads at a glance without a logo asset. */
function upstreamMark(provider: string): string {
  const marks: Record<string, string> = { "openai-codex": "G", anthropic: "C", "opencode-go": "O" };
  return marks[provider] ?? upstreamName(provider).slice(0, 2).toUpperCase();
}

function UpstreamCard({ row, now, format, diagnostics }: { row: QuotaRow; now: number; format: TimeFormat; diagnostics: boolean }) {
  const { colors } = useKit();
  const name = upstreamName(row.provider);
  const state = status[row.status];
  const who = accountName(row);
  return (
    <Card pad="md" testID={`usage-${row.provider}`} style={{ gap: space.md + 2 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: space.md }}>
        <IconTile label={upstreamMark(row.provider)} tone={row.status === "limited" ? "danger" : "accent"} size={38} />
        <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
          <Txt variant="title" accessibilityRole="header" weight="600" numberOfLines={1} style={{ fontSize: 15.5 }}>{name}</Txt>
          <View accessible accessibilityLabel={who.label} style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
            <Txt variant="caption" tone="muted" digits numberOfLines={1} style={{ flexShrink: 1 }}>{who.text}</Txt>
          </View>
        </View>
        <Badge label={state.label} tone={state.tone} dot />
      </View>
      {row.saved || row.resetUnavailable ? (
        row.saved ? (
          <View
            accessible
            accessibilityLabel={`${row.saved} saved ${row.saved === 1 ? "reset" : "resets"}, ${row.usable ?? "unknown"} usable now`}
            style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: space.md - 2, paddingVertical: 7, borderRadius: radius.md, backgroundColor: accentSoft(colors, 0.08) }}
          >
            <Icon name="RotateCcw" size={13} color={colors.accent} />
            <Txt variant="caption" weight="600" tone="accent">
              {row.saved} {row.saved === 1 ? "reset" : "resets"} saved
            </Txt>
            <Txt variant="caption" tone="muted" digits>· {row.usable ?? "unknown"} usable now</Txt>
          </View>
        ) : (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
            <Icon name="Info" size={12} color={colors.foregroundMuted} />
            <Txt variant="caption" tone="muted">Reset balance unavailable</Txt>
          </View>
        )
      ) : null}
      {row.windows.length ? (
        <View style={{ gap: space.md + 4 }}>
          {row.windows.map((window, index) => {
            const { percent } = windowUsage(window.usedPct);
            const reset = resetLabel(window.resetAt, now, format);
            return (
              <QuotaMeter
                key={`${window.id}:${index}`}
                label={usageWindowLabel(window.id)}
                percent={percent}
                reset={reset?.text ?? null}
                resetSpoken={reset?.spoken}
              />
            );
          })}
        </View>
      ) : (
        <Txt variant="caption" tone="muted">No usage windows reported.</Txt>
      )}
      {diagnostics ? (
        <Txt variant="caption" tone="muted">{row.windows.length ? "Usage report available" : "Usage unavailable"}</Txt>
      ) : null}
    </Card>
  );
}

type QuotaPanelProps = { hostId: string; format: TimeFormat } & (
  | { diagnostics: true; now?: never }
  | { diagnostics?: false; now: number }
);

/** OMP usage as one card per upstream account. Diagnostics force a fresh probe; the dashboard shares the host's cache. */
export function QuotaPanel({ hostId, format, diagnostics, now }: QuotaPanelProps) {
  const { colors } = useKit();
  const listQuota = useRpc(listQuotaRpc);
  const query = useQuery({
    queryKey: diagnostics ? ["usage-auto-resume", "quota-diagnostics", hostId] : quotaQueryKey(hostId),
    queryFn: () => listQuota(diagnostics ? { refresh: true } : {}),
    enabled: !diagnostics,
    refetchInterval: diagnostics ? false : 120_000,
    retry: false,
  });
  const rows = query.data?.rows;
  const error = query.error?.message || query.data?.error;
  const clock = now ?? Date.now();
  const refreshLabel = diagnostics ? "Run diagnostics" : "Refresh usage";
  const refresh = diagnostics ? (
    <Button size="sm" variant="secondary" icon="RefreshCw" label={query.isFetching ? "Checking…" : refreshLabel} loading={query.isFetching} onPress={() => void query.refetch()} accessibilityLabel={refreshLabel} />
  ) : (
    <IconButton size="sm" variant="secondary" icon="RefreshCw" label={refreshLabel} disabled={query.isFetching} onPress={() => void query.refetch()} />
  );
  return (
    <Section
      title={diagnostics ? "Usage diagnostics" : "Quota"}
      description={diagnostics ? "What OMP reports for each signed-in account." : undefined}
      trailing={refresh}
      testID={diagnostics ? "usage-diagnostics" : "usage-overview"}
    >
      {error ? (
        <Banner tone="danger" message={`${error}${query.isError && rows?.length ? " Showing the last report." : ""}`} />
      ) : null}
      {diagnostics && !query.data && !query.isFetching && !error ? (
        <Card pad="md" style={{ gap: 4 }}>
          <Txt variant="label" weight="600">Not checked yet</Txt>
          <Txt variant="caption" tone="muted" style={{ fontSize: 13, lineHeight: 19 }}>Run diagnostics to check each signed-in account with OMP. Nothing is sent.</Txt>
        </Card>
      ) : null}
      {query.isPending && !diagnostics ? (
        <Card pad="md" style={{ gap: space.md }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: space.md }}>
            <Skeleton width={38} height={38} radius={11} />
            <View style={{ flex: 1, gap: 5 }}>
              <Skeleton width="45%" height={14} />
              <Skeleton width="60%" height={11} />
            </View>
          </View>
          <Skeleton height={7} radius={4} />
          <Skeleton width="55%" height={11} />
        </Card>
      ) : null}
      {rows?.length === 0 && !error ? (
        <Card pad="none">
          <EmptyState dense icon="Gauge" title="No accounts reported" body="Check your OMP sign-in, then refresh." />
        </Card>
      ) : null}
      {rows?.length ? (
        <View style={{ gap: space.md }}>
          {rows.map((row, index) => (
            <UpstreamCard key={`${row.provider}:${row.account}:${index}`} row={row} now={clock} format={format} diagnostics={!!diagnostics} />
          ))}
        </View>
      ) : null}
      {rows?.length ? (
        <Txt variant="caption" tone="muted" style={{ paddingHorizontal: 4, color: alpha(colors.foregroundMuted, 0.9) }}>
          Each upstream has its own quota. Resets shown in your time format.
        </Txt>
      ) : null}
    </Section>
  );
}

const dimensionLabels = { upstream: "Upstream", workspace: "Workspace", model: "Model" };

/** A compact bar: one Filter button, the applied filters as removable chips, and the choices in a panel. */
export function FilterBar({ jobs, history, filters, onChange }: {
  jobs?: ScheduledJob[]; history?: HistoryRow[]; filters: Filters; onChange(value: Filters): void;
}) {
  const [open, setOpen] = useState(false);
  const choices = useMemo(() => filterChoices(jobs ?? [], history ?? []), [jobs, history]);
  const active = dimensions.filter((key) => filters[key]);
  if (!active.length && !choices.upstream.size) return null;
  return (
    <View style={{ gap: space.sm }}>
      <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: space.sm }}>
        <Button
          size="sm"
          variant="secondary"
          icon="ListFilter"
          label={active.length ? `Filters · ${active.length}` : "Filters"}
          accessibilityLabel={`Filter schedules and recent activity${active.length ? `, ${active.length} applied` : ""}`}
          trailingIcon={open ? "ChevronUp" : "ChevronDown"}
          onPress={() => setOpen(!open)}
        />
        {active.map((key) => (
          <Chip
            key={key}
            selected
            label={choices[key].get(filters[key]!) ?? filters[key]!}
            accessibilityLabel={`${dimensionLabels[key]}: ${choices[key].get(filters[key]!) ?? filters[key]}`}
            onRemove={() => onChange({ ...filters, [key]: undefined })}
          />
        ))}
        {active.length > 1 ? <Button size="sm" variant="ghost" label="Clear all" onPress={() => onChange({})} /> : null}
      </View>
      {open ? (
        <Card pad="md" style={{ gap: space.lg }}>
          {dimensions.map((key) => !choices[key].size ? null : (
            <View key={key} style={{ gap: space.sm }}>
              <Txt variant="eyebrow" tone="muted" style={{ fontSize: 10 }}>{dimensionLabels[key]}</Txt>
              <View accessibilityRole="radiogroup" accessibilityLabel={dimensionLabels[key]} style={{ flexDirection: "row", flexWrap: "wrap", gap: space.sm }}>
                {Array.from(choices[key], ([value, label]) => {
                  const selected = filters[key] === value;
                  return (
                    <Chip
                      key={value}
                      label={label}
                      selected={selected}
                      accessibilityLabel={`${dimensionLabels[key]}: ${label}`}
                      onPress={() => onChange({ ...filters, [key]: selected ? undefined : value })}
                    />
                  );
                })}
              </View>
            </View>
          ))}
        </Card>
      ) : null}
    </View>
  );
}
