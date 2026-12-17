import { useComposers, useRpc, type PluginComposerPillItemProps } from "@getpaseo/plugin/client";
import { ComposerPill, Icon, ScrollView, useToast, type PluginIconProps } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState, type ComponentType } from "react";
import { Platform, Pressable, View, type ViewStyle } from "react-native";
import { fallbackModel, fallbackRpc, type FallbackOutput, type FallbackRoute } from "../shared/fallback";
import type { ScheduledJob } from "../shared/rpc";
import { modelShortLabel, RESUME_NOW_UNFINISHED, resumeNowToast, routeLabel } from "./format";
import { notifyScheduleChanged } from "./schedule-changes";
import { accentSoft, alpha, hairline, radius, space } from "./tokens";
import { Banner, Button, Card, IconTile, Txt, press, useKit } from "./ui-kit";
import { useTimeFormat } from "./use-time-format";

const refusals = {
  changed: "The agent, model, account or schedule changed. Check the conversation before retrying.",
  busy: "Wait for the current turn or model switch to finish.",
  source: "The original account and its limit couldn’t be confirmed. Try Resume now instead.",
  target: "No verified quota is available on that model. Choose another model.",
};
function problem(result: FallbackOutput) {
  return result.kind === "refused" ? refusals[result.reason] : refusals.changed;
}

// A server probe can take several seconds. Never switch using a snapshot from before that probe.
function useCurrentComposer(agentId: string) {
  const [composer] = useComposers({ agentId });
  const latest = useRef(composer);
  latest.current = composer;
  return latest;
}

const webPointer: ViewStyle | null = Platform.OS === "web" ? ({ cursor: "pointer" } as ViewStyle) : null;

type Props = { job: ScheduledJob };
export function FallbackControls({ job }: Props) {
  if (!job.enabled || job.sending || job.kind || !job.model || !fallbackModel(job.model) || typeof useComposers !== "function") return null;
  // Replacing or moving the reservation always clears the user's selection.
  return <ChooseFallback key={`${job.id}:${job.dueAt}:${job.model}`} job={job} model={job.model} />;
}

function ChooseFallback({ job, model }: Props & { model: string }) {
  const { colors } = useKit();
  const { agentId, id, dueAt, provider } = job;
  const rpc = useRpc(fallbackRpc);
  const composer = useCurrentComposer(agentId);
  const queryClient = useQueryClient();
  const toast = useToast();
  const format = useTimeFormat();
  const [target, select] = useState<string>();
  const [error, setError] = useState<string>();
  const catalog = useMutation({
    mutationFn: () => rpc({ action: "models", agentId, id, dueAt, model }),
    onSuccess(result) {
      if (result.kind !== "models") setError(problem(result));
      else if (!result.models.length) setError("No other supported OMP upstream is available.");
    },
    onError: () => setError("Couldn’t load OMP models. Try again."),
  });
  const resume = useMutation({
    mutationFn: async (target: string) => {
      const grant = await rpc({ action: "prepare", agentId, id, dueAt, model, target });
      if (grant.kind !== "prepared") return grant;
      const { token } = grant;
      const current = composer.current;
      if (current?.agent.provider !== provider || current.agent.model !== model) {
        await rpc({ action: "abort", agentId, token });
        return { kind: "refused", reason: "changed" } as const;
      }
      try {
        await current.setModel(target);
      } catch {
        await rpc({ action: "abort", agentId, token });
        return { kind: "switchFailed" } as const;
      }
      return rpc({ action: "resume", agentId, token });
    },
    onSuccess(result) {
      if (result.kind === "switchFailed") {
        setError("Paseo couldn’t switch models. No continue was requested.");
        return;
      }
      if (result.kind !== "delivery") {
        setError(problem(result));
        toast.error(problem(result));
        return;
      }
      const { message, tone } = resumeNowToast(result.delivery, Date.now(), format);
      toast.show(message, { variant: tone });
    },
    onError: () => toast.error(RESUME_NOW_UNFINISHED),
    onSettled() {
      notifyScheduleChanged();
      return queryClient.invalidateQueries({ queryKey: ["usage-auto-resume", "fallback", agentId] });
    },
  });
  const pending = resume.isPending || catalog.isPending;
  const models = catalog.data?.kind === "models" ? catalog.data.models : [];
  if (composer.current?.agent.provider !== provider || composer.current.agent.model !== model) return null;
  return (
    <View style={{ gap: space.sm }}>
      {!models.length ? (
        <Button
          variant="secondary"
          icon="Shuffle"
          fullWidth
          label={catalog.isPending ? "Loading models…" : "Try another OMP model"}
          loading={catalog.isPending}
          disabled={pending}
          onPress={() => {
            setError(undefined);
            catalog.mutate();
          }}
        />
      ) : target ? (
        <Card pad="md" style={{ gap: space.md }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: space.md }}>
            <IconTile icon="Shuffle" tone="accent" size={32} />
            <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
              <Txt variant="eyebrow" tone="muted" style={{ fontSize: 10 }}>Switch to</Txt>
              <Txt variant="title" weight="600" numberOfLines={1} style={{ fontSize: 14.5 }}>{routeLabel(target)}</Txt>
            </View>
          </View>
          <Txt variant="caption" tone="muted" style={{ fontSize: 12.5, lineHeight: 18 }}>
            The conversation moves to another upstream and uses its quota. The model stays selected until you switch back.
          </Txt>
          <Button
            variant="primary"
            icon="Play"
            fullWidth
            label="Switch and resume once"
            accessibilityLabel={pending ? "Checking and switching" : "Switch and resume once"}
            loading={resume.isPending}
            disabled={pending}
            onPress={() => {
              setError(undefined);
              resume.mutate(target);
            }}
          />
          <Button variant="ghost" fullWidth label="Choose another model" disabled={pending} onPress={() => { select(undefined); setError(undefined); }} />
        </Card>
      ) : (
        <Card pad="md" style={{ gap: space.sm }}>
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space.sm }}>
            <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
              <Txt variant="label" weight="600">Try another model</Txt>
              <Txt variant="caption" tone="muted">Continue this stop on another upstream’s quota.</Txt>
            </View>
            <Button size="sm" variant="ghost" label="Cancel" onPress={() => { catalog.reset(); setError(undefined); }} />
          </View>
          <ScrollView style={{ maxHeight: 208 }} contentContainerStyle={{ gap: 6 }} nestedScrollEnabled>
            {models.map((entry) => (
              <Pressable
                key={entry}
                accessibilityRole="button"
                accessibilityLabel={entry}
                disabled={pending}
                onPress={() => select(entry)}
                style={(state) => [
                  {
                    flexDirection: "row",
                    alignItems: "center",
                    gap: space.sm + 2,
                    paddingVertical: 9,
                    paddingHorizontal: 10,
                    borderRadius: radius.md,
                    borderWidth: 1,
                    borderColor: press(state).hovered ? alpha(colors.accent, 0.35) : hairline(colors),
                    backgroundColor: press(state).hovered ? accentSoft(colors, 0.07) : "transparent",
                    opacity: pending ? 0.5 : 1,
                    width: "100%",
                  } as ViewStyle,
                  webPointer,
                ]}
              >
                <IconTile icon="Sparkles" tone="accent" size={28} />
                <Txt variant="label" weight="500" numberOfLines={1} style={{ flex: 1 }}>{routeLabel(entry)}</Txt>
                <Icon name="ChevronRight" size={14} color={colors.foregroundMuted} />
              </Pressable>
            ))}
          </ScrollView>
        </Card>
      )}
      {error ? <Banner tone="danger" message={error} /> : null}
    </View>
  );
}

// A stable component per color so the host never remounts the pill icon between renders.
const undoIcons = new Map<string, ComponentType<PluginIconProps>>();
function undoIcon(color: string): ComponentType<PluginIconProps> {
  let icon = undoIcons.get(color);
  if (!icon) {
    icon = ({ size }) => <Icon name="Undo2" size={size} color={color} />;
    undoIcons.set(color, icon);
  }
  return icon;
}

/** The schedule pill goes away when sending finishes; this affordance belongs to the agent. */
export function FallbackReturnPill({ host, agentId, theme }: PluginComposerPillItemProps) {
  const rpc = useRpc(fallbackRpc);
  const toast = useToast();
  const composer = useCurrentComposer(agentId);
  const status = useQuery({
    queryKey: ["usage-auto-resume", "fallback", agentId, host.id],
    enabled: fallbackModel(composer.current?.agent.model ?? undefined),
    queryFn: async () => {
      const result = await rpc({ action: "status", agentId });
      return result.kind === "status" ? result.route : null;
    },
  });
  const restore = useMutation({
    mutationFn: async (route: FallbackRoute) => {
      const result = await rpc({ action: "back", agentId, route });
      const current = composer.current;
      if (result.kind !== "ok" || current?.agent.provider !== route.provider || current.agent.model !== route.target) {
        toast.error(problem(result));
        return;
      }
      await current.setModel(route.original);
      toast.show(`Switched back to ${routeLabel(route.original)}`);
      await rpc({ action: "restored", agentId, route });
    },
    onError: () => toast.error("Couldn’t confirm the switch back. Check the model selector."),
    onSettled: () => status.refetch(),
  });
  const route = status.data;
  if (!route || composer.current?.agent.provider !== route.provider || composer.current.agent.model !== route.target) return null;
  return (
    <ComposerPill
      icon={undoIcon(theme.colors.accent)}
      label="Switch back"
      title={`Switch back to ${routeLabel(route.original)} (was ${modelShortLabel(route.original) ?? route.original})`}
      disabled={restore.isPending}
      onPress={() => restore.mutate(route)}
    />
  );
}
