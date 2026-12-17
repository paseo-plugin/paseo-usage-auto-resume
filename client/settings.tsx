import { useRpc, useSettings, type PluginSurfaceProps, type SettingsState } from "@getpaseo/plugin/client";
import { Icon, ScrollView, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState, type ReactNode } from "react";
import { Pressable, View, type ViewStyle } from "react-native";
import { diagnoseRpc } from "../shared/insights";
import { OMP_UPSTREAMS } from "../shared/policy";
import { DEFAULT_CONTINUE_PROMPT } from "../shared/prompt";
import { listProvidersRpc, listScheduledRpc, type DiscoveredProvider } from "../shared/rpc";
import { isProviderOn, PROMPT_MAX_CHARS, providerSettings, ProviderSettingsSchema, resumeSettings, ResumeSettingsSchema, switchProvider } from "../shared/settings";
import { charactersLeft, formatClock, promptToSave, providerHint, sortProviders, upstreamName, usageWindowLabel, type TimeFormat } from "./format";
import { QuotaPanel } from "./insights";
import { policyFields, policyToSave, type PolicyFields } from "./policy";
import { jobsQueryKey } from "./query-keys";
import type { SaveFailure } from "./save-failure";
import { accentSoft, alpha, hairline, radius, space } from "./tokens";
import { useSaveFeedback, type SaveFeedback } from "./use-save-feedback";
import { useTimeFormat } from "./use-time-format";
import { Banner, Button, Card, Divider, EmptyState, Field, IconTile, Input, KitTheme, RowList, Section, SegmentedControl, Skeleton, SwitchRow, Txt, press, useKit } from "./ui-kit";

type ReadySettings = Extract<SettingsState<typeof ProviderSettingsSchema>, { status: "ready" }>;
type ReadyResumeSettings = Extract<SettingsState<typeof ResumeSettingsSchema>, { status: "ready" }>;

const OVERLOAD_RETRY_LABEL = "Retry after a provider overload";
const OVERLOAD_RETRY_INFO = "When a turn fails because the provider is busy, retry it up to 3 times, about 3, 10 and 25 minutes later. Usage limits are checked first.";

const TIME_FORMATS = [
  { value: "auto", label: "Auto" },
  { value: "12h", label: "12-hour" },
  { value: "24h", label: "24-hour" },
] as const satisfies readonly { value: TimeFormat; label: string }[];

const upstreamMarks: Record<string, string> = { "openai-codex": "G", anthropic: "C", "opencode-go": "O" };
const markOf = (id: string) => upstreamMarks[id] ?? upstreamName(id).slice(0, 2).toUpperCase();

type TabId = "general" | "schedule" | "display" | "prompt" | "diagnostics" | "labs";

const TABS: readonly { id: TabId; label: string; icon: string }[] = [
  { id: "general", label: "General", icon: "Plug" },
  { id: "schedule", label: "Schedule", icon: "AlarmClock" },
  { id: "display", label: "Time display", icon: "Clock" },
  { id: "prompt", label: "Continue prompt", icon: "NotebookPen" },
  { id: "diagnostics", label: "Diagnostics", icon: "Activity" },
  { id: "labs", label: "Labs", icon: "Sparkles" },
];

/** The failed save's message beside its control. Not a live region: the toast already announces it. */
function SaveFailureNote({ failure, feedback, saving }: { failure: SaveFailure | null; feedback: SaveFeedback; saving: boolean }) {
  if (!failure) return null;
  return (
    <Banner
      tone="danger"
      message={failure.message}
      action={failure.reload ? <Button size="sm" variant="secondary" label="Reload" disabled={saving} onPress={() => void feedback.reload()} /> : undefined}
    />
  );
}

function SettingsSkeleton() {
  return (
    <Card pad="md" style={{ gap: space.md }}>
      <Skeleton width="40%" height={16} />
      <Skeleton height={14} />
      <Skeleton width="72%" height={14} />
    </Card>
  );
}

function NavItem({ icon, label, active, onPress }: { icon: string; label: string; active: boolean; onPress(): void }) {
  const { colors } = useKit();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: active }}
      onPress={onPress}
      style={(state) => [
        {
          flexDirection: "row",
          alignItems: "center",
          gap: 9,
          paddingVertical: 9,
          paddingHorizontal: space.md,
          borderRadius: radius.md,
          backgroundColor: active ? accentSoft(colors, 0.13) : press(state).hovered ? alpha(colors.foreground, 0.05) : "transparent",
          borderWidth: 1,
          borderColor: active ? alpha(colors.accent, 0.28) : "transparent",
        } as ViewStyle,
        { ...(press(state).focused ? { outlineStyle: "solid", outlineWidth: 2, outlineOffset: 1, outlineColor: colors.accent } : null) } as ViewStyle,
      ]}
    >
      <Icon name={icon} size={16} color={active ? colors.accent : colors.foregroundMuted} />
      <Txt variant="label" weight={active ? "600" : "500"} tone={active ? "accent" : "default"} style={{ fontSize: 13.5 }}>{label}</Txt>
    </Pressable>
  );
}

function Providers({ settings, host, feedback }: { settings: ReadySettings; feedback: SaveFeedback } & Pick<PluginSurfaceProps, "host">) {
  const listProviders = useRpc(listProvidersRpc);
  const listScheduled = useRpc(listScheduledRpc);
  const toast = useToast();
  const providers = useQuery({
    queryKey: ["usage-auto-resume", "providers", host.id],
    queryFn: async () => (await listProviders({})).providers,
  });
  // Shares the Auto Resume screen's cache, so counts match the list there.
  const jobs = useQuery({
    queryKey: jobsQueryKey(host.id),
    queryFn: async () => (await listScheduled({})).jobs,
  });
  const pending = new Map<string, number>();
  for (const job of jobs.data ?? []) if (!job.sending) pending.set(job.provider, (pending.get(job.provider) ?? 0) + 1);

  const turn = (provider: DiscoveredProvider, on: boolean) => {
    // The switch shows the saved value, so a failed save leaves it as it was and cancels nothing.
    void feedback.run(provider.id, { kind: "switch", label: provider.label, on }, () => settings.save(switchProvider(settings.values, provider.id, on), settings.revision)).then((saved) => {
      if (saved) toast.show(`${provider.label} turned ${on ? "on" : "off"}`, { variant: "success" });
    });
  };

  let profiles: ReactNode;
  if (!providers.data) {
    profiles = providers.error ? (
      <Banner tone="danger" title="Providers could not be listed" message={String(providers.error)} action={<Button size="sm" variant="secondary" label="Retry" onPress={() => void providers.refetch()} />} />
    ) : <SettingsSkeleton />;
  } else {
    const rows = sortProviders(providers.data);
    profiles = rows.length === 0 ? (
      <Card pad="none"><EmptyState dense icon="Plug" title="No Oh My Pi provider" body="Paseo has no Oh My Pi provider to resume." /></Card>
    ) : (
      <Card pad="none">
        <RowList>
          {rows.map((provider) => (
            <SwitchRow
              key={provider.id}
              leading={<IconTile icon="Plug" tone="accent" size={34} />}
              label={provider.label}
              description={providerHint(provider, isProviderOn(provider.id, settings.values) ? (pending.get(provider.id) ?? 0) : 0)}
              value={isProviderOn(provider.id, settings.values)}
              onValueChange={(value) => turn(provider, value)}
              disabled={settings.saving}
            />
          ))}
          <SwitchRow
            leading={<IconTile icon="Layers" size={34} />}
            label="Resume background agents"
            description="Agents Paseo hides from lists, and agents in background workspaces."
            value={settings.values.resumeBackground}
            disabled={settings.saving}
            onValueChange={(resumeBackground) => {
              // Its own key, so a provider's failure never shows under this card, and the switch
              // shows the saved value: a failed save leaves it as it was and cancels nothing.
              void feedback.run("background", { kind: "switch", label: "Resume background agents", on: resumeBackground }, () =>
                settings.save({ ...settings.values, resumeBackground }, settings.revision)).then((saved) => {
                if (saved) toast.show(`Background agents turned ${resumeBackground ? "on" : "off"}`, { variant: "success" });
              });
            }}
          />
        </RowList>
      </Card>
    );
  }

  const disabledUpstreams = settings.values.policy?.disabledOmpUpstreams ?? [];
  return (
    <View style={{ gap: space.xl }}>
      <Section
        title="Providers"
        description="Choose which Oh My Pi profiles and upstream accounts can continue after a limit."
      >
        {profiles}
        <SaveFailureNote failure={[...(providers.data ? sortProviders(providers.data).map((provider) => feedback.failureFor(provider.id)) : []), feedback.failureFor("background")].find(Boolean) ?? null} feedback={feedback} saving={settings.saving} />
      </Section>

      <Section
        title="Upstream accounts"
        description="Each account keeps its own quota. Turning one off stops its pending resumes across every profile."
      >
        <Card pad="none">
          <RowList>
            {OMP_UPSTREAMS.map((id) => {
              const label = upstreamName(id);
              return (
                <SwitchRow
                  key={id}
                  leading={<IconTile label={markOf(id)} tone="accent" size={34} />}
                  label={label}
                  description="Applies to every Oh My Pi profile."
                  value={!disabledUpstreams.includes(id)}
                  disabled={settings.saving}
                  onValueChange={(on) => {
                    const others = disabledUpstreams.filter((other) => other !== id);
                    const policy = { ...settings.values.policy, disabledOmpUpstreams: on ? others : [...others, id] };
                    void feedback.run("upstreams", { kind: "switch", label, on }, () =>
                      settings.save({ ...settings.values, policy }, settings.revision)).then((ok) => {
                      if (ok) toast.show(`${label} turned ${on ? "on" : "off"} for Oh My Pi`, { variant: "success" });
                    });
                  }}
                />
              );
            })}
          </RowList>
        </Card>
        <SaveFailureNote failure={feedback.failureFor("upstreams")} feedback={feedback} saving={settings.saving} />
      </Section>

      <Section
        title="Saved resets"
        description="When a conversation hits a limit and a saved reset is banked, choose whether the plugin should spend it."
      >
        <Card pad="none">
          <SwitchRow
            leading={<IconTile icon="RotateCcw" tone="accent" size={34} />}
            label="Use saved resets automatically"
            description="Spend one saved reset and continue right away. Spending a reset cannot be undone."
            value={settings.values.autoUseReset}
            disabled={settings.saving}
            onValueChange={(autoUseReset) => {
              void feedback.run("autoUseReset", { kind: "switch", label: "automatic saved resets", on: autoUseReset }, () =>
                settings.save({ ...settings.values, autoUseReset }, settings.revision)).then((saved) => {
                if (saved) toast.show(`Automatic saved resets turned ${autoUseReset ? "on" : "off"}`, { variant: "success" });
              });
            }}
          />
        </Card>
        <SaveFailureNote failure={feedback.failureFor("autoUseReset")} feedback={feedback} saving={settings.saving} />
      </Section>
    </View>
  );
}

function ScheduleEditor({ settings, feedback }: { settings: ReadySettings; feedback: SaveFeedback }) {
  const toast = useToast();
  const [draft, setDraft] = useState<Partial<PolicyFields>>({});
  const saved = policyFields(settings.values.policy);
  const fields = { ...saved, ...draft };
  const changed = (Object.keys(draft) as (keyof PolicyFields)[]).some((key) => fields[key] !== saved[key]);
  const next = policyToSave(fields, settings.values.policy);
  const canSave = changed && typeof next !== "string" && !settings.saving;
  const save = () => {
    if (!canSave || typeof next === "string") return;
    void feedback.run("schedule", { kind: "named", name: "schedule" }, () =>
      settings.save({ ...settings.values, policy: next }, settings.revision)).then((ok) => {
      if (!ok) return;
      setDraft({});
      toast.show("Schedule saved", { variant: "success" });
    });
  };
  const field = (key: keyof PolicyFields, label: string, placeholder: string, hint?: string, basis = 128) => (
    <Field label={label} hint={hint} basis={basis}>
      <Input
        accessibilityLabel={label}
        value={fields[key]}
        onChangeText={(text) => setDraft((old) => ({ ...old, [key]: text }))}
        editable={!settings.saving}
        keyboardType={key === "grace" || key === "attempts" ? "number-pad" : "default"}
        placeholder={placeholder}
      />
    </Field>
  );
  return (
    <View style={{ gap: space.xl }}>
      <Section title="Schedule" description="When a resume may be sent, and how it retries.">
        <Card pad="lg" style={{ gap: space.lg }}>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space.lg }}>
            {field("grace", "Minutes after reset", "2", "Wait this long once a limit resets.", 180)}
            {field("attempts", "Max attempts", "24", "Per stop, 1 to 24.", 180)}
          </View>
          <Divider />
          <View style={{ flexDirection: "row", flexWrap: "wrap" }}>
            {field("delays", "Retry delays in minutes", "15, 30, 60", "If a limit still stops the turn, wait each delay in order. The last is the final retry.", 300)}
          </View>
        </Card>
      </Section>

      <Section title="Pause automatic resumes" description="Times use UTC. Pauses apply to automatic resumes on all providers; Resume now still checks usage.">
        <Card pad="lg" style={{ gap: space.lg }}>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space.lg }}>
            {field("snooze", "Snooze until (UTC)", "YYYY-MM-DD HH:mm", "Leave empty to resume on schedule.", 280)}
          </View>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space.lg }}>
            {field("start", "Quiet hours start (UTC)", "22:00", undefined, 180)}
            {field("end", "Quiet hours end (UTC)", "07:00", undefined, 180)}
          </View>
          <Txt variant="caption" tone="muted">Quiet hours repeat daily and can cross midnight. Clear the times to switch them off.</Txt>
        </Card>

        {typeof next === "string" ? <Banner tone="danger" message={next} /> : null}
        <SaveFailureNote failure={feedback.failureFor("schedule")} feedback={feedback} saving={settings.saving} />
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space.sm }}>
          {fields.snooze || fields.start || fields.end ? (
            <Button variant="ghost" label="Clear pauses" disabled={settings.saving} onPress={() => setDraft({ ...draft, snooze: "", start: "", end: "" })} />
          ) : null}
          <View style={{ flex: 1 }} />
          {changed && typeof next !== "string" ? <Txt variant="caption" tone="muted">Unsaved changes</Txt> : null}
          <Button variant="primary" icon="Check" label="Save schedule" loading={settings.saving} disabled={!canSave} onPress={save} />
        </View>
      </Section>
    </View>
  );
}

function TimeDisplay({ settings, feedback }: { settings: ReadySettings; feedback: SaveFeedback }) {
  const toast = useToast();
  const { colors } = useKit();
  const format = settings.values.timeFormat;
  const [now, setNow] = useState(() => new Date().toISOString());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date().toISOString()), 15_000);
    return () => clearInterval(timer);
  }, []);
  return (
    <Section title="Time display" description="How clock times appear on screens, pills, editors and toasts.">
      <Card pad="lg" style={{ gap: space.lg }}>
        <SegmentedControl
          fullWidth
          accessibilityLabel="Time format"
          value={format}
          disabled={settings.saving}
          options={TIME_FORMATS}
          onChange={(timeFormat) => {
            if (timeFormat === format) return;
            void feedback.run("timeFormat", { kind: "named", name: "time format" }, () =>
              settings.save({ ...settings.values, timeFormat }, settings.revision)).then((ok) => {
              if (ok) toast.show("Time format saved", { variant: "success" });
            });
          }}
        />
        <View style={{ alignItems: "center", gap: space.xs, paddingVertical: space.lg, borderRadius: radius.lg, backgroundColor: alpha(colors.foreground, 0.045), borderWidth: 1, borderColor: hairline(colors) }}>
          <Txt variant="eyebrow" tone="muted">Preview</Txt>
          <Txt variant="display" digits>{formatClock(now, format)}</Txt>
          <Txt variant="caption" tone="muted" digits accessibilityLiveRegion="polite">
            {format === "auto" ? "Follows this device. " : ""}It is now {formatClock(now, format)}.
          </Txt>
        </View>
        <SaveFailureNote failure={feedback.failureFor("timeFormat")} feedback={feedback} saving={settings.saving} />
      </Card>
    </Section>
  );
}

/** The text a continue sends. Typing keeps a draft through failed saves and other clients' changes. */
function PromptEditor({ settings, feedback }: { settings: ReadyResumeSettings; feedback: SaveFeedback }) {
  const toast = useToast();
  const saved = settings.values.continuePrompt;
  // Null shows the saved prompt, so a change saved elsewhere appears until the user types.
  const [draft, setDraft] = useState<string | null>(null);
  const text = draft ?? saved ?? DEFAULT_CONTINUE_PROMPT;
  const next = promptToSave(text);
  const changed = next !== saved;
  const savePrompt = (continuePrompt: string | null, message: string) =>
    void feedback.run("prompt", { kind: "named", name: "continue prompt" }, () => settings.save({ ...settings.values, continuePrompt }, settings.revision)).then((ok) => {
      if (!ok) return;
      setDraft(null);
      toast.show(message, { variant: "success" });
    });
  const reset = () => (saved === null ? setDraft(null) : savePrompt(null, "Continue prompt reset to default"));
  const canSave = changed && !settings.saving;
  const canReset = (saved !== null || text !== DEFAULT_CONTINUE_PROMPT) && !settings.saving;
  const left = charactersLeft(text.length, PROMPT_MAX_CHARS);
  const status = [saved === null ? "Default prompt" : "Custom prompt", changed ? "unsaved changes" : null, left].filter(Boolean).join(" · ");
  return (
    <Section title="Continue prompt" description="Sent to the agent when its resume continues.">
      <Card pad="md" style={{ gap: space.md }}>
        <Input
          accessibilityLabel="Continue prompt"
          multiline
          numberOfLines={8}
          maxLength={PROMPT_MAX_CHARS}
          value={text}
          onChangeText={setDraft}
          editable={!settings.saving}
          placeholder="Empty sends the default prompt"
          textAlignVertical="top"
          style={{ minHeight: 200, maxHeight: 380, fontSize: 13.5, lineHeight: 21 }}
        />
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space.sm }}>
          <Txt variant="caption" tone="muted" accessibilityLiveRegion="polite" style={{ flexGrow: 1, flexBasis: 140 }}>{status}</Txt>
          <Button variant="ghost" label="Reset to default" disabled={!canReset} onPress={reset} />
          <Button
            variant="primary"
            label="Save"
            accessibilityLabel="Save"
            loading={settings.saving}
            disabled={!canSave}
            onPress={() => savePrompt(next, next === null ? "Continue prompt reset to default" : "Continue prompt saved")}
          />
        </View>
        <SaveFailureNote failure={feedback.failureFor("prompt")} feedback={feedback} saving={settings.saving} />
      </Card>
    </Section>
  );
}

function PromptTab() {
  const settings = useSettings(resumeSettings);
  const feedback = useSaveFeedback(settings);
  if (settings.status === "ready") return <PromptEditor settings={settings} feedback={feedback} />;
  if (settings.status === "loading") return <SettingsSkeleton />;
  return (
    <Section title="Continue prompt" description="Sent to the agent when its resume continues.">
      <Banner
        tone="danger"
        title="The continue prompt could not be read"
        message={`${settings.error} Continues send the default prompt until this is fixed.`}
        action={<Button size="sm" variant="secondary" label="Retry" onPress={() => void settings.reload()} />}
      />
      {settings.status === "invalid" ? (
        <Card pad="lg" style={{ gap: space.sm }}>
          <Txt variant="body">Go back to the default prompt.</Txt>
          <Button variant="danger" label="Reset the continue prompt" disabled={settings.saving} onPress={() => void feedback.run("reset", { kind: "named", name: "resume settings" }, () => settings.reset())} />
        </Card>
      ) : null}
      <SaveFailureNote failure={feedback.failureFor("reset")} feedback={feedback} saving={settings.saving} />
    </Section>
  );
}

function LabsTab() {
  const settings = useSettings(resumeSettings);
  const feedback = useSaveFeedback(settings);
  if (settings.status === "loading") return <SettingsSkeleton />;
  if (settings.status !== "ready") {
    return (
      <Section title="Labs" description="Experimental resumes still being tested.">
        <Banner tone="danger" title="Labs settings could not be read" message={settings.error} action={<Button size="sm" variant="secondary" label="Retry" onPress={() => void settings.reload()} />} />
      </Section>
    );
  }
  return (
    <Section title="Labs" description="Experimental resumes still being tested.">
      <Card pad="none">
        <SwitchRow
          leading={<IconTile icon="Sparkles" tone="accent" size={34} />}
          label={OVERLOAD_RETRY_LABEL}
          description={OVERLOAD_RETRY_INFO}
          value={settings.values.overloadRetry}
          disabled={settings.saving}
          onValueChange={(overloadRetry) => void feedback.run("labs", { kind: "switch", label: OVERLOAD_RETRY_LABEL, on: overloadRetry }, () => settings.save({ ...settings.values, overloadRetry }, settings.revision))}
        />
      </Card>
      <SaveFailureNote failure={feedback.failureFor("labs")} feedback={feedback} saving={settings.saving} />
    </Section>
  );
}

function RouteDiagnostics({ host }: Pick<PluginSurfaceProps, "host">) {
  const diagnose = useRpc(diagnoseRpc);
  const { colors } = useKit();
  const query = useQuery({ queryKey: ["usage-auto-resume", "diagnostics", host.id], enabled: false, retry: false, queryFn: () => diagnose({}) });
  const rows = query.data?.rows ?? [];
  return (
    <Section title="Session routes" description="Checks the latest session on each route among 200 recent agents. No prompt is sent.">
      <Card pad="md" style={{ gap: space.md }}>
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space.md }}>
          <Button variant="secondary" icon="Activity" label={query.isFetching ? "Checking sessions…" : "Test session routes"} accessibilityLabel="Test session routes" loading={query.isFetching} onPress={() => void query.refetch()} />
          <Txt variant="caption" tone="muted" style={{ flexGrow: 1, flexBasis: 140 }}>
            {query.data ? (rows.length ? `${rows.length} ${rows.length === 1 ? "route" : "routes"} checked` : "No supported sessions found.") : "Reads only. Nothing is sent."}
          </Txt>
        </View>
        {query.isError ? <Banner tone="danger" message="Session checks failed. Try again." /> : null}
        {rows.length ? (
          <View style={{ borderRadius: radius.md, borderWidth: 1, borderColor: hairline(colors), overflow: "hidden" }}>
            {rows.map((row, index) => (
              <View key={`${row.provider}:${row.model}`} style={{ gap: 4, paddingVertical: 10, paddingHorizontal: space.md, borderTopWidth: index ? 1 : 0, borderTopColor: hairline(colors) }}>
                <Txt variant="label" weight="600">{upstreamName(row.provider)} · {row.model ?? "Default model"}</Txt>
                <Txt variant="caption" tone="muted">
                  {!row.bound && row.status === "ready" ? "Notice only" : `${row.auth} · ${row.status}`} · {row.bound ? "Identity verified" : "No verified identity"}
                </Txt>
                {row.windows.length ? (
                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 2 }}>
                    {row.windows.map((win, i) => (
                      <Txt key={i} variant="caption" tone="muted" digits>{usageWindowLabel(win.id)} · {Math.round(win.usedPct)}%</Txt>
                    ))}
                  </View>
                ) : null}
              </View>
            ))}
          </View>
        ) : null}
      </Card>
    </Section>
  );
}

function DiagnosticsTab({ host, format }: Pick<PluginSurfaceProps, "host"> & { format: TimeFormat }) {
  return (
    <View style={{ gap: space.xl }}>
      <QuotaPanel hostId={host.id} format={format} diagnostics />
      <RouteDiagnostics host={host} />
    </View>
  );
}

export function ProviderSettingsScreen({ theme, host, layout }: PluginSurfaceProps) {
  const settings = useSettings(providerSettings);
  const feedback = useSaveFeedback(settings);
  const format = useTimeFormat();
  const [tab, setTab] = useState<TabId>("general");
  const [width, setWidth] = useState(0);
  const wide = width >= 880;

  const tabPanel = (id: TabId, children: ReactNode) => (
    <View style={{ display: tab === id ? "flex" : "none", width: "100%" }}>{children}</View>
  );

  let providerContent: ReactNode;
  if (settings.status === "ready") {
    providerContent = (
      <>
        {tabPanel("general", <Providers settings={settings} host={host} feedback={feedback} />)}
        {tabPanel("schedule", <ScheduleEditor settings={settings} feedback={feedback} />)}
        {tabPanel("display", <TimeDisplay settings={settings} feedback={feedback} />)}
      </>
    );
  } else if (settings.status === "loading") {
    providerContent = (
      <View style={{ gap: space.md, width: "100%" }}>
        <SettingsSkeleton />
        <SettingsSkeleton />
      </View>
    );
  } else {
    providerContent = (
      <Section title="Provider settings">
        <Banner
          tone="danger"
          title="Provider settings could not be read"
          message={settings.error}
          action={<Button size="sm" variant="secondary" label="Retry" onPress={() => void settings.reload()} />}
        />
        {settings.status === "invalid" ? (
          <Card pad="lg" style={{ gap: space.sm }}>
            <Txt variant="body">Turn every Oh My Pi provider back on.</Txt>
            <Button variant="danger" label="Reset provider settings" disabled={settings.saving} onPress={() => void feedback.run("reset", { kind: "named", name: "provider settings" }, () => settings.reset())} />
          </Card>
        ) : null}
        <SaveFailureNote failure={feedback.failureFor("reset")} feedback={feedback} saving={settings.saving} />
      </Section>
    );
  }

  return (
    <KitTheme theme={theme}>
      <ScrollView
        style={{ flex: 1, backgroundColor: theme.colors.surface0 }}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ padding: layout.compact ? space.lg : space.xl + 4, paddingBottom: space.xxl * 2 }}
      >
        <View onLayout={(event) => setWidth(event.nativeEvent.layout.width)} style={{ width: "100%", maxWidth: 1060, alignSelf: "center", gap: space.xl }}>
          <View style={{ gap: 2 }}>
            <Txt variant="eyebrow" tone="muted">Oh My Pi · Auto Resume</Txt>
            <Txt variant="display" accessibilityRole="header">Settings</Txt>
            <Txt variant="caption" tone="muted" style={{ fontSize: 13 }}>Choose how Auto Resume continues conversations and shows usage.</Txt>
          </View>

          <View style={{ flexDirection: wide ? "row" : "column", alignItems: "flex-start", gap: wide ? space.xl + 8 : space.lg }}>
            <View style={{ width: wide ? 214 : "100%", flexShrink: 0, gap: wide ? 2 : 4, flexDirection: wide ? "column" : "row", flexWrap: wide ? "nowrap" : "wrap" }}>
              {wide ? <Txt variant="eyebrow" tone="muted" style={{ paddingHorizontal: space.md, marginBottom: 6, fontSize: 10 }}>Sections</Txt> : null}
              {TABS.map((entry) => (
                <NavItem key={entry.id} icon={entry.icon} label={entry.label} active={tab === entry.id} onPress={() => setTab(entry.id)} />
              ))}
            </View>

            <View style={{ flex: 1, width: wide ? undefined : "100%", minWidth: 0, maxWidth: 720, gap: space.xl }}>
              {providerContent}
              {tabPanel("prompt", <PromptTab />)}
              {tabPanel("diagnostics", <DiagnosticsTab host={host} format={format} />)}
              {tabPanel("labs", <LabsTab />)}
            </View>
          </View>
        </View>
      </ScrollView>
    </KitTheme>
  );
}
