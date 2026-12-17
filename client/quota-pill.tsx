import { useRpc, type PluginComposerPillItemProps } from "@getpaseo/plugin/client";
import { ComposerPill, Icon, useToast, type PluginIconProps } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type ComponentType } from "react";
import { View } from "react-native";
import { listQuotaRpc, spendCreditRpc } from "../shared/insights";
import type { ScheduledJob } from "../shared/rpc";
import { accountName, modelShortLabel, resumeNowToast, upstreamName } from "./format";
import { jobsQueryKey, historyQueryKey, quotaQueryKey } from "./query-keys";
import { notifyScheduleChanged } from "./schedule-changes";
import { quotaPill, quotaTooltip } from "./quota-summary";
import { space, textColor } from "./tokens";
import { Button, Card, IconTile, Txt, useKit } from "./ui-kit";
import { useTimeFormat } from "./use-time-format";

export function useAgentQuota(hostId: string, agentId: string) {
  const list = useRpc(listQuotaRpc);
  return useQuery({
    queryKey: [...quotaQueryKey(hostId), agentId],
    queryFn: () => list({ agentId }), staleTime: 30_000, refetchInterval: 60_000, retry: false,
  });
}

// The host draws a pill's icon in its own color; a component icon can carry the usage status instead.
// One stable component per color, so the host never remounts the icon between renders.
const gaugeIcons = new Map<string, ComponentType<PluginIconProps>>();
function gaugeIcon(color: string): ComponentType<PluginIconProps> {
  let icon = gaugeIcons.get(color);
  if (!icon) {
    icon = ({ size }) => <Icon name="Gauge" size={size} color={color} />;
    gaugeIcons.set(color, icon);
  }
  return icon;
}

/** `ChatGPT · 5h 38%`, colored by how full the window is; the full report is the pill's tooltip and spoken label. */
export function QuotaPill({ host, agentId, openScreen, theme }: PluginComposerPillItemProps) {
  const query = useAgentQuota(host.id, agentId);
  const format = useTimeFormat();
  if (!query.data || query.isError) return null;
  const accounts = query.data.rows.filter((row) => row.bound);
  const pill = quotaPill(accounts);
  if (!pill) return null;
  return (
    <ComposerPill
      icon={gaugeIcon(textColor(theme.colors, pill.tone))}
      label={pill.label}
      title={quotaTooltip(accounts, Date.now(), format)}
      onPress={() => openScreen({ screenId: "scheduled" })}
    />
  );
}

/** Spending a saved reset is irreversible, so it takes an inline confirmation in the danger style. */
export function CreditAction({ job, hostId }: { job: ScheduledJob; hostId: string }) {
  const { colors } = useKit();
  const query = useAgentQuota(hostId, job.agentId);
  const spend = useRpc(spendCreditRpc);
  const toast = useToast();
  const cache = useQueryClient();
  const format = useTimeFormat();
  const [offer, confirm] = useState<string | null>(null);
  const action = useMutation({
    retry: false,
    mutationFn: (credit: string) => spend({ agentId: job.agentId, id: job.id, dueAt: job.dueAt, credit, confirmed: true }),
    onSuccess: ({ spent, delivery }) => {
      const { message, tone } = resumeNowToast(delivery, Date.now(), format);
      toast.show(`${spent ? "Reset spent." : "No reset spent."} ${message}`, { variant: tone });
    },
    onError: () => toast.error("Reset not confirmed. Check your saved resets and conversation before trying again."),
    onSettled: async () => {
      confirm(null);
      notifyScheduleChanged();
      await Promise.all([quotaQueryKey(hostId), jobsQueryKey(hostId), historyQueryKey(hostId)]
        .map((queryKey) => cache.invalidateQueries({ queryKey })));
    },
  });
  if (query.isError || query.data?.error) return null;
  const rows = query.data?.rows.filter((row) => row.bound && row.status === "limited" && row.credit && row.usable);
  if (!rows?.length) return null;
  return (
    <View style={{ gap: space.sm }}>
      {rows.map((row) => {
        const name = upstreamName(row.provider);
        const available = `${row.usable} available`;
        const who = accountName(row);
        if (offer === row.credit) {
          return (
            <Card key={row.account} pad="md" tone="danger" style={{ gap: space.md }}>
              <View style={{ flexDirection: "row", alignItems: "flex-start", gap: space.md }}>
                <IconTile icon="RotateCcw" tone="danger" size={34} />
                <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
                  <Txt variant="title" weight="700" style={{ fontSize: 14.5 }}>Spend one saved reset?</Txt>
                  <Txt variant="caption" tone="default" style={{ fontSize: 12.5, lineHeight: 18 }}>
                    This uses one saved {name} reset and tries to resume {modelShortLabel(job.model) ?? job.model}. It can’t be undone, even if delivery fails.
                  </Txt>
                </View>
              </View>
              <View style={{ gap: space.sm }}>
                <Button variant="danger" fullWidth icon="RotateCcw" label="Spend 1 reset and resume" loading={action.isPending} onPress={() => action.mutate(offer)} />
                <Button variant="ghost" fullWidth label="Cancel" disabled={action.isPending} onPress={() => confirm(null)} />
              </View>
            </Card>
          );
        }
        return (
          <Card key={row.account} pad="md" tone="accent" style={{ gap: space.sm }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: space.md }}>
              <IconTile icon="RotateCcw" tone="accent" size={32} />
              <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                <View style={{ flexDirection: "row", alignItems: "baseline", gap: 6, flexWrap: "wrap" }}>
                  <Txt variant="label" weight="600">Saved reset available</Txt>
                  <Txt variant="caption" tone="muted" digits>· {row.usable} usable</Txt>
                </View>
                <Txt variant="caption" tone="muted" digits numberOfLines={1} accessibilityLabel={`${available}. ${who.label}`}>
                  {name} · {who.text}
                </Txt>
              </View>
            </View>
            <Button
              variant="secondary"
              fullWidth
              label={`Use a saved reset · ${name}`}
              accessibilityLabel={`Use a saved reset for ${name}, ${available}`}
              onPress={() => confirm(row.credit!)}
            />
          </Card>
        );
      })}
    </View>
  );
}
