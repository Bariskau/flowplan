import { createPortal } from "react-dom";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Sheet } from "./ui/Sheet";
import { ArrowsClockwise, Check, CheckCircle, X, UserCircle, Robot, UsersThree, ArrowSquareOut, CircleNotch, Plugs, PlugsConnected, WarningCircle } from "@phosphor-icons/react";
import { checkIceServers, checkSignalServer, type CheckResult } from "../lib/collabCheck";
import type { CliInfo, CliTool, CollabProfile, McpConnectionInfo, McpSettings, ModelOption, Project, ProviderSettings } from "../types";
import Select from "./ui/Select";
import * as api from "../lib/api";
import { setDefaultAgent, useDefaultAgent } from "../lib/defaultAgent";
import { toolIcon } from "./TerminalPanel";
import { CommandRow, runInShell } from "./RunFlow";
import {
  COLLAB_SERVER_URL_PLACEHOLDER,
  createAvatarOptionSeeds,
  DEFAULT_COLLAB_SERVER_URL,
  DEFAULT_ICE_SERVERS,
  loadConnectionDefaults,
  normalizeCollabServerUrl,
  normalizeIceServersInput,
  sanitizeUsername,
  saveConnectionDefaults,
  validateCollabServerUrl,
  validateIceServersInput,
} from "../lib/collab";
import useEscapeClose from "../hooks/useEscapeClose";
import Button from "./ui/Button";
import Avatar from "./ui/Avatar";

type Section = "profile" | "agents" | "mcp" | "collab";

interface SettingsModalProps {
  profile: CollabProfile;
  onClose: () => void;
  onSave: (profile: CollabProfile) => void;
  /** Shows the terminal panel, for install commands run from here. */
  onOpenTerminal?: () => void;
  initialSection?: Section;
  /** Projects, for the default project agents' plans go into. */
  projects?: Project[];
}

const TOOLS: CliTool[] = ["claude", "codex", "agy"];

const EFFORTS: Record<CliTool, string[]> = {
  claude: ["low", "medium", "high", "xhigh", "max"],
  codex: ["minimal", "low", "medium", "high", "xhigh"],
  agy: ["none", "low", "medium", "high", "xhigh", "max"],
};

const PERMISSIONS: Record<CliTool, { value: string; label: string; hint: string }[]> = {
  claude: [
    { value: "manual", label: "Ask", hint: "Ask before edits and commands" },
    { value: "acceptEdits", label: "Accept edits", hint: "Edit files freely, ask before commands" },
    { value: "auto", label: "Auto", hint: "A classifier approves safe actions" },
    { value: "plan", label: "Plan only", hint: "Read and plan, never change files" },
    { value: "bypassPermissions", label: "Bypass", hint: "Never ask. Only in a sandbox" },
  ],
  codex: [
    { value: "untrusted", label: "Untrusted", hint: "Ask before anything but safe reads" },
    { value: "on-request", label: "On request", hint: "The model asks when it needs to" },
    { value: "never", label: "Never ask", hint: "Never ask; failures go back to the model" },
    { value: "auto", label: "Auto", hint: "A reviewer approves inside the workspace sandbox" },
    { value: "bypass", label: "Bypass", hint: "No prompts and no sandbox. Only in a sandbox" },
  ],
  agy: [
    { value: "accept-edits", label: "Accept edits", hint: "Edit files freely, ask before commands" },
    { value: "auto", label: "Auto", hint: "Approves safe actions on its own" },
    { value: "plan", label: "Plan only", hint: "Read and plan, never change files" },
    { value: "skip", label: "Skip prompts", hint: "Auto-approve every tool request" },
  ],
};

/** One choice for every agent, each mapped to that CLI's own closest mode. */
const PERMISSION_PRESETS: { value: string; label: string; hint: string; modes: Record<CliTool, string> }[] = [
  { value: "default", label: "Default", hint: "Each CLI uses its own setting.", modes: { claude: "", codex: "", agy: "" } },
  { value: "ask", label: "Ask", hint: "Each agent asks before it edits or runs commands.", modes: { claude: "manual", codex: "untrusted", agy: "" } },
  { value: "auto", label: "Auto", hint: "Safe actions are approved for you; risky ones still ask.", modes: { claude: "auto", codex: "auto", agy: "auto" } },
  { value: "skip", label: "Skip permissions", hint: "Nothing asks. Only on a machine or sandbox you trust.", modes: { claude: "bypassPermissions", codex: "bypass", agy: "skip" } },
];

/** Sets the permission mode of every agent at once. */
function PermissionPresetRow({ providers, onApply }: { providers: Partial<Record<CliTool, ProviderSettings>>; onApply: (modes: Record<CliTool, string>) => void }) {
  const current = PERMISSION_PRESETS.find((preset) => TOOLS.every((tool) => (providers[tool]?.permissionMode ?? "") === preset.modes[tool]));
  return (
    <Row label="Permissions" hint={current ? current.hint : "Each agent has its own mode below."}>
      <Segmented
        value={current?.value ?? "custom"}
        options={[
          ...PERMISSION_PRESETS.map((preset) => ({ value: preset.value, label: preset.label, title: preset.hint })),
          ...(current ? [] : [{ value: "custom", label: "Custom", disabled: true }]),
        ]}
        onChange={(value) => {
          const preset = PERMISSION_PRESETS.find((candidate) => candidate.value === value);
          if (preset) onApply(preset.modes);
        }}
      />
    </Row>
  );
}

const EMPTY: ProviderSettings = { model: "", effort: "", permissionMode: "" };

type CheckRow = { label: string; result: CheckResult | null };

/** Tries the server and the ICE servers as typed, before they are saved. */
function ConnectionCheck({ serverUrl, iceServers, disabled }: { serverUrl: string; iceServers: string; disabled: boolean }) {
  const [rows, setRows] = useState<CheckRow[] | null>(null);
  const [running, setRunning] = useState(false);
  const run = async () => {
    setRunning(true);
    const signalRow: CheckRow = { label: "Signaling server", result: null };
    setRows([signalRow, { label: "STUN", result: null }]);
    const [signal, ice] = await Promise.all([
      serverUrl.trim() ? checkSignalServer(serverUrl) : Promise.resolve({ ok: false, detail: "No server endpoint set." }),
      checkIceServers(iceServers),
    ]);
    setRows([
      { label: "Signaling server", result: signal },
      { label: "STUN", result: ice.stun },
      ...(ice.turn ? [{ label: "TURN", result: ice.turn }] : []),
    ]);
    setRunning(false);
  };
  return (
    <div className="rounded-[16px] bg-white/[0.035] p-4 shadow-[inset_0_0_0_1px_rgba(255,255,255,0.06)]">
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <div className="text-[12.5px] font-medium text-white/80">Test connection</div>
          <div className="mt-0.5 text-[11px] text-white/38">Opens a throwaway room and gathers network candidates. Nothing is shared.</div>
        </div>
        <Button variant="ghost" size="sm" onClick={() => void run()} disabled={disabled || running}>
          {running ? <CircleNotch size={13} className="animate-spin" /> : <PlugsConnected size={13} />} {running ? "Testing…" : "Test"}
        </Button>
      </div>
      {rows && (
        <div className="mt-3 flex flex-col gap-2 border-t border-white/[0.05] pt-3">
          {rows.map((row) => (
            <div key={row.label} className="flex items-start gap-2.5 text-[12px]">
              <span className="mt-[3px] grid h-3.5 w-3.5 shrink-0 place-items-center">
                {row.result === null ? (
                  <CircleNotch size={12} className="animate-spin text-white/40" />
                ) : row.result.ok ? (
                  <CheckCircle size={14} weight="fill" className="text-fp-success" />
                ) : (
                  <WarningCircle size={14} weight="fill" className="text-fp-warning" />
                )}
              </span>
              <span className="w-[112px] shrink-0 font-medium text-white/75">{row.label}</span>
              <span className="min-w-0 flex-1 leading-snug text-white/50">{row.result?.detail ?? "Checking…"}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function NavItem({ active, icon, label, onClick }: { active: boolean; icon: React.ReactNode; label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={active ? "page" : undefined}
      className={`flex h-8 w-full items-center gap-2.5 rounded-[8px] border-none px-2.5 text-left text-[13px] font-medium transition-colors ${
        active ? "bg-white/[0.1] text-white shadow-[inset_0_0_0_1px_rgba(255,255,255,0.06)]" : "bg-transparent text-white/60 hover:bg-white/[0.05] hover:text-white/90"
      }`}
    >
      <span className={active ? "text-white" : "text-white/45"}>{icon}</span>
      {label}
    </button>
  );
}

function Segmented({
  value,
  options,
  onChange,
  disabled,
}: {
  value: string;
  options: { value: string; label: string; title?: string; disabled?: boolean }[];
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  return (
    <div className={`inline-flex flex-wrap gap-0.5 rounded-[9px] bg-black/25 p-0.5 shadow-[inset_0_0_0_1px_rgba(255,255,255,0.05)] ${disabled ? "opacity-40" : ""}`} role="radiogroup">
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <button
            key={option.value || "default"}
            type="button"
            role="radio"
            aria-checked={selected}
            disabled={disabled || option.disabled}
            title={option.title}
            onClick={() => onChange(option.value)}
            className={`h-[26px] rounded-[7px] disabled:opacity-35 border-none px-2.5 text-[11.5px] font-medium transition-all ${
              selected
                ? "bg-white/[0.14] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.12),0_1px_3px_rgba(0,0,0,0.3)]"
                : "bg-transparent text-white/55 enabled:hover:text-white/90"
            }`}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

function Row({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[132px_minmax(0,1fr)] items-start gap-4 py-2.5">
      <div className="pt-1.5">
        <div className="text-[12.5px] font-medium text-white/80">{label}</div>
        {hint && <div className="mt-0.5 text-[11px] leading-snug text-white/35">{hint}</div>}
      </div>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

/** Which agent Run plan and the chat button use without asking. */
function DefaultAgentRow({ clis, children }: { clis: CliInfo[]; children?: React.ReactNode }) {
  const current = useDefaultAgent();
  return (
    <section className="divide-y divide-white/[0.05] rounded-[16px] bg-white/[0.035] px-4 py-1.5 shadow-[inset_0_0_0_1px_rgba(255,255,255,0.06)]">
      <Row label="Default agent" hint="Used by Run plan and the chat button.">
        <Segmented
          value={current}
          options={TOOLS.map((tool) => {
            const info = clis.find((candidate) => candidate.tool === tool);
            return { value: tool, label: info?.label ?? tool, disabled: !info?.installed, title: info?.installed ? undefined : "Not installed" };
          })}
          onChange={(tool) => setDefaultAgent(tool as CliTool)}
        />
      </Row>
      {children}
    </section>
  );
}

function AgentCard({
  info,
  settings,
  onChange,
  onRunCommand,
}: {
  info: CliInfo;
  settings: ProviderSettings;
  onChange: (next: ProviderSettings) => void;
  onRunCommand: (command: string) => void;
}) {
  const tool = info.tool;
  const disabled = !info.installed;
  const [models, setModels] = useState<ModelOption[]>([]);
  const [loadingModels, setLoadingModels] = useState(false);

  useEffect(() => {
    if (disabled) return;
    let cancelled = false;
    setLoadingModels(true);
    api
      .listCliModels(tool)
      .then((list) => !cancelled && setModels(list))
      .catch(() => {})
      .finally(() => !cancelled && setLoadingModels(false));
    return () => {
      cancelled = true;
    };
  }, [tool, disabled]);

  return (
    <section
      className={`rounded-[16px] bg-white/[0.035] p-4 shadow-[inset_0_0_0_1px_rgba(255,255,255,0.06),inset_0_1px_0_rgba(255,255,255,0.06)] ${disabled ? "" : ""}`}
      aria-disabled={disabled}
    >
      <header className="flex items-center gap-3">
        <span className={`grid h-9 w-9 place-items-center rounded-[10px] bg-white/[0.06] shadow-[inset_0_0_0_1px_rgba(255,255,255,0.08)] ${disabled ? "grayscale opacity-50" : ""}`}>
          {toolIcon(tool, 18)}
        </span>
        <div className="min-w-0 flex-1">
          <div className={`text-[14px] font-semibold tracking-[-0.01em] ${disabled ? "text-white/45" : "text-white/92"}`}>{info.label}</div>
          <div className="mt-0.5 truncate text-[11px] text-white/38">
            {disabled ? "Not installed" : info.version ? `${info.version}` : "Installed"}
            {!disabled && info.path ? ` · ${info.path}` : ""}
          </div>
        </div>
        {disabled ? (
          <span className="rounded-full bg-white/[0.06] px-2 py-0.5 text-[10.5px] font-semibold text-white/45">Unavailable</span>
        ) : info.mcpReady ? (
          <span className="rounded-full bg-fp-success/14 px-2 py-0.5 text-[10.5px] font-semibold text-fp-success">Ready</span>
        ) : (
          <span className="rounded-full bg-fp-warning/14 px-2 py-0.5 text-[10.5px] font-semibold text-fp-warning" title="Card status updates need FlowPlan in this CLI's MCP list">
            Not connected
          </span>
        )}
      </header>

      {disabled ? (
        <div className="mt-3.5 flex flex-col gap-2">
          <p className="text-[11.5px] leading-relaxed text-white/45">Install it to run cards with {info.label}. Its settings appear here once it is found on your PATH.</p>
          <CommandRow command={info.installCommand} onRun={() => onRunCommand(info.installCommand)} />
          <button
            type="button"
            onClick={() => void api.openExternalUrl(info.docsUrl)}
            className="inline-flex w-fit items-center gap-1 border-none bg-transparent p-0 text-[11px] text-fp-info hover:underline"
          >
            Installation guide <ArrowSquareOut size={11} />
          </button>
        </div>
      ) : (
        <div className="mt-2 divide-y divide-white/[0.05]">
          <Row label="Model" hint="The CLI's own list, with versions.">
            <div className="flex items-center gap-2">
              <div className="min-w-0 flex-1">
                <Select
                  aria-label={`${info.label} model`}
                  value={settings.model}
                  onChange={(model) => onChange({ ...settings, model })}
                  options={[
                    { value: "", label: "Default", description: "The CLI's own choice" },
                    ...models.map((model) => ({ value: model.id, label: model.label, description: model.id })),
                    ...(settings.model && !models.some((model) => model.id === settings.model) ? [{ value: settings.model, label: settings.model }] : []),
                  ]}
                />
              </div>
              {loadingModels && <CircleNotch size={14} className="shrink-0 animate-spin text-white/35" />}
            </div>
          </Row>
          <Row label="Effort" hint="How long it thinks before acting.">
            <Segmented
              value={settings.effort}
              options={[{ value: "", label: "Default" }, ...EFFORTS[tool].map((value) => ({ value, label: value }))]}
              onChange={(effort) => onChange({ ...settings, effort })}
            />
          </Row>
          <Row label="Permissions" hint="Who approves edits and commands.">
            <Select
              aria-label={`${info.label} permissions`}
              value={settings.permissionMode}
              options={[
                { value: "", label: "Default", description: "The CLI's own setting" },
                ...PERMISSIONS[tool].map((option) => ({ value: option.value, label: option.label, description: option.hint })),
              ]}
              onChange={(permissionMode) => onChange({ ...settings, permissionMode })}
            />
          </Row>
          {!info.mcpReady && (
            <Row label="Connect" hint="Lets the agent report card status.">
              <CommandRow command={info.connectCommand} onRun={() => onRunCommand(info.connectCommand)} />
            </Row>
          )}
        </div>
      )}
    </section>
  );
}

export default function SettingsModal({ profile, onClose, onSave, onOpenTerminal, initialSection = "profile", projects = [] }: SettingsModalProps) {
  const [section, setSection] = useState<Section>(initialSection);
  const [username, setUsername] = useState(profile.username);
  const [avatarSeed, setAvatarSeed] = useState(profile.avatarSeed);
  const [avatarOptions, setAvatarOptions] = useState(() => createAvatarOptionSeeds(profile.avatarSeed));
  const [serverUrl, setServerUrl] = useState(() => loadConnectionDefaults().serverUrl || DEFAULT_COLLAB_SERVER_URL);
  const [iceServers, setIceServers] = useState(() => loadConnectionDefaults().iceServers || DEFAULT_ICE_SERVERS);
  const serverError = useMemo(() => (serverUrl.trim() ? validateCollabServerUrl(serverUrl) : null), [serverUrl]);
  const iceError = useMemo(() => validateIceServersInput(iceServers), [iceServers]);

  const desktop = api.isDesktop();
  const [clis, setClis] = useState<CliInfo[] | null>(null);
  const [providers, setProviders] = useState<Record<string, ProviderSettings>>({});
  const [providersDirty, setProvidersDirty] = useState<Set<CliTool>>(new Set());
  const [detecting, setDetecting] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [mcp, setMcp] = useState<McpSettings | null>(null);
  const [mcpDirty, setMcpDirty] = useState(false);
  const [mcpInfo, setMcpInfo] = useState<McpConnectionInfo | null>(null);

  const detect = useCallback(() => {
    if (!desktop) return;
    setDetecting(true);
    api
      .detectCliTools()
      .then(setClis)
      .catch(() => setClis([]))
      .finally(() => setDetecting(false));
  }, [desktop]);

  useEffect(() => {
    detect();
    if (desktop) {
      api.getProviderSettings().then(setProviders).catch(() => {});
      api.getMcpSettings().then(setMcp).catch(() => {});
      api.mcpConnectionInfo().then(setMcpInfo).catch(() => {});
    }
  }, [detect, desktop]);

  const canSave = !!sanitizeUsername(username) && !serverError && !iceError;

  useEscapeClose(onClose);

  const submit = async () => {
    const nextUsername = sanitizeUsername(username);
    if (!nextUsername || serverError || iceError) return;
    try {
      for (const tool of providersDirty) {
        await api.setProviderSettings(tool, providers[tool] ?? EMPTY);
      }
      if (mcp && mcpDirty) await api.setMcpSettings(mcp);
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : String(error));
      setSection("agents");
      return;
    }
    saveConnectionDefaults({
      serverUrl: normalizeCollabServerUrl(serverUrl),
      iceServers: normalizeIceServersInput(iceServers),
    });
    onSave({ ...profile, username: nextUsername, avatarSeed });
  };

  const runCommand = (command: string) => {
    void runInShell(command, null, () => onOpenTerminal?.());
  };

  const previewName = sanitizeUsername(username) || "FlowPlan";

  // Portalled: an ancestor with backdrop-filter would trap a fixed overlay
  // inside it and keep its own blur from working.
  return createPortal(
    <div className="fixed inset-0 fp-scrim z-[1000] flex items-center justify-center animate-modal-overlay" onClick={onClose}>
      <Sheet
        role="dialog"
        aria-modal="true"
        aria-label="Settings"
        className=" relative flex h-[min(620px,calc(100vh-64px))] w-[min(820px,calc(100vw-48px))] overflow-hidden rounded-[26px] animate-modal-in"
        onClick={(e) => e.stopPropagation()}
      >
        {/* ---- Navigation ---- */}
        <nav className="flex w-[200px] shrink-0 flex-col gap-0.5 bg-black/[0.18] p-3 pt-5 shadow-[inset_-1px_0_0_rgba(255,255,255,0.05)]">
          <div className="px-2.5 pb-3 text-[17px] font-semibold tracking-[-0.02em] text-white/95">Settings</div>
          <NavItem active={section === "profile"} icon={<UserCircle size={17} />} label="Profile" onClick={() => setSection("profile")} />
          <NavItem active={section === "agents"} icon={<Robot size={17} />} label="Agents" onClick={() => setSection("agents")} />
          <NavItem active={section === "mcp"} icon={<Plugs size={17} />} label="MCP" onClick={() => setSection("mcp")} />
          <NavItem active={section === "collab"} icon={<UsersThree size={17} />} label="Collaboration" onClick={() => setSection("collab")} />
          <div className="mt-auto flex items-center gap-2.5 rounded-[12px] bg-white/[0.04] p-2.5">
            <Avatar user={{ username: previewName, avatarSeed }} size="sm" />
            <div className="min-w-0 truncate text-[12px] font-medium text-white/70">{previewName}</div>
          </div>
        </nav>

        {/* ---- Content ---- */}
        <div className="flex min-w-0 flex-1 flex-col">
          <header className="flex h-[60px] shrink-0 items-center justify-between px-6">
            <div>
              <h2 className="text-[15px] font-semibold tracking-[-0.01em] text-white/95">
                {section === "profile" ? "Profile" : section === "agents" ? "Agents" : section === "mcp" ? "MCP" : "Collaboration"}
              </h2>
              <p className="text-[11.5px] text-white/40">
                {section === "profile"
                  ? "How you appear in history and to collaborators."
                  : section === "agents"
                    ? "Defaults for sessions started from FlowPlan. Saved on this Mac only."
                    : section === "mcp"
                      ? "How agents connect to FlowPlan, and where their plans go."
                    : "The signaling server and network used to host or join a plan."}
              </p>
            </div>
            <div className="flex items-center gap-1">
              {section === "agents" && desktop && (
                <button type="button" className="fp-panel-btn !h-7 !px-2" onClick={detect} disabled={detecting} title="Look for installed CLIs again">
                  <ArrowsClockwise size={13} className={detecting ? "animate-spin" : ""} /> Re-detect
                </button>
              )}
              <button type="button" className="fp-panel-btn !h-7 !w-7" onClick={onClose} aria-label="Close">
                <X size={14} />
              </button>
            </div>
          </header>

          <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-4 [scrollbar-width:thin]">
            {section === "profile" && (
              <div className="flex flex-col gap-5">
                <div className="flex items-center gap-4 rounded-[16px] bg-white/[0.035] p-4 shadow-[inset_0_0_0_1px_rgba(255,255,255,0.06)]">
                  <Avatar user={{ username: previewName, avatarSeed }} size="lg" />
                  <div className="min-w-0 flex-1">
                    <label className="fp-label" htmlFor="settings-username">Name</label>
                    <input
                      id="settings-username"
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                      placeholder="Your display name"
                      autoFocus
                      maxLength={32}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") void submit();
                      }}
                      className="fp-input"
                    />
                  </div>
                </div>
                <div>
                  <div className="mb-2 flex items-center justify-between">
                    <span className="fp-label !mb-0">Avatar</span>
                    <button
                      type="button"
                      onClick={() => setAvatarOptions(createAvatarOptionSeeds(avatarSeed))}
                      className="inline-flex items-center gap-1.5 border-none bg-transparent text-[11px] text-white/45 hover:text-white/80"
                    >
                      <ArrowsClockwise size={12} /> Shuffle
                    </button>
                  </div>
                  <div className="grid grid-cols-6 gap-2">
                    {avatarOptions.map((seed) => {
                      const selected = seed === avatarSeed;
                      return (
                        <button
                          key={seed}
                          type="button"
                          onClick={() => setAvatarSeed(seed)}
                          aria-pressed={selected}
                          className={`grid aspect-square place-items-center rounded-[14px] border-none transition-all ${
                            selected
                              ? "bg-white/[0.1] shadow-[inset_0_0_0_1.5px_rgba(77,144,254,0.7)]"
                              : "bg-white/[0.03] hover:bg-white/[0.07]"
                          }`}
                        >
                          <Avatar user={{ username: previewName, avatarSeed: seed }} size="lg" />
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}

            {section === "agents" && (
              <div className="flex flex-col gap-3">
                {!desktop && <p className="text-[12px] text-white/45">Agent settings are available in the desktop app.</p>}
                {saveError && <p className="text-[12px] text-fp-danger">{saveError}</p>}
                {desktop && clis === null && (
                  <div className="flex items-center gap-2 py-6 text-[12px] text-white/45">
                    <CircleNotch size={14} className="animate-spin" /> Looking for installed CLIs…
                  </div>
                )}
                {clis && (
                  <DefaultAgentRow clis={clis}>
                    {desktop && (
                      <PermissionPresetRow
                        providers={providers}
                        onApply={(modes) => {
                          setProviders((current) => {
                            const next = { ...current };
                            for (const tool of TOOLS) next[tool] = { ...(current[tool] ?? EMPTY), permissionMode: modes[tool] };
                            return next;
                          });
                          setProvidersDirty((current) => new Set([...current, ...TOOLS]));
                        }}
                      />
                    )}
                  </DefaultAgentRow>
                )}
                {clis &&
                  TOOLS.map((tool) => clis.find((info) => info.tool === tool))
                    .filter((info): info is CliInfo => !!info)
                    .sort((a, b) => Number(b.installed) - Number(a.installed))
                    .map((info) => (
                      <AgentCard
                        key={info.tool}
                        info={info}
                        settings={providers[info.tool] ?? EMPTY}
                        onRunCommand={runCommand}
                        onChange={(next) => {
                          setProviders((current) => ({ ...current, [info.tool]: next }));
                          setProvidersDirty((current) => new Set(current).add(info.tool));
                        }}
                      />
                    ))}
              </div>
            )}

            {section === "mcp" && (
              <div className="flex flex-col gap-6">
                {!desktop && <p className="text-[12px] text-white/45">MCP settings are available in the desktop app.</p>}
                {mcpInfo && (
                  <section className="flex flex-col gap-3">
                    <h3 className="text-[12px] font-semibold uppercase tracking-[0.06em] text-white/45">Connect</h3>
                    <div className="rounded-[16px] bg-white/[0.05] p-4 shadow-[inset_0_0_0_1px_rgba(255,255,255,0.06)]">
                      <div className="flex items-center gap-2">
                        <span className="text-[13px] font-semibold text-white/90">HTTP</span>
                        <span className="rounded-full bg-white/[0.08] px-2 py-0.5 text-[10.5px] font-medium text-white/55">Claude Code · Codex · Antigravity</span>
                      </div>
                      <p className="mb-2.5 mt-1 text-[12px] leading-relaxed text-white/50">
                        Streamable HTTP on this machine. Agents that accept a local http URL connect here directly.
                      </p>
                      <div className="flex flex-col gap-1.5">
                        <CommandRow command={mcpInfo.httpUrl} />
                        <CommandRow command={`claude mcp add --transport http flowplan ${mcpInfo.httpUrl}`} onRun={() => runCommand(`claude mcp add --transport http flowplan ${mcpInfo.httpUrl}`)} />
                      </div>
                    </div>
                    {mcpInfo.stdioCommand && (
                      <div className="rounded-[16px] bg-white/[0.05] p-4 shadow-[inset_0_0_0_1px_rgba(255,255,255,0.06)]">
                        <div className="flex items-center gap-2">
                          <span className="text-[13px] font-semibold text-white/90">stdio</span>
                          <span className="rounded-full bg-white/[0.08] px-2 py-0.5 text-[10.5px] font-medium text-white/55">Claude Desktop · any stdio client</span>
                        </div>
                        <p className="mb-2.5 mt-1 text-[12px] leading-relaxed text-white/50">
                          For clients that only take https or stdio. The client starts FlowPlan as a small bridge to this app, so keep FlowPlan open. Add this under <code className="font-mono text-white/70">mcpServers</code>:
                        </p>
                        <CommandRow
                          command={JSON.stringify({ flowplan: { command: mcpInfo.stdioCommand, args: mcpInfo.stdioArgs } })}
                        />
                        {mcpInfo.claudeDesktopConfig && (
                          <button
                            type="button"
                            onClick={() => {
                              const file = mcpInfo.claudeDesktopConfig!;
                              api.revealPath(file).catch(() => api.revealPath(file.replace(/\/[^/]+$/, "")).catch(() => {}));
                            }}
                            className="mt-2 inline-flex items-center gap-1.5 border-none bg-transparent p-0 text-[12px] font-medium text-[#6ea8ff] hover:text-[#9cc2ff]"
                          >
                            <ArrowSquareOut size={13} /> Show Claude Desktop's config file
                          </button>
                        )}
                      </div>
                    )}
                  </section>
                )}

                {mcp && (
                  <section className="flex flex-col gap-4">
                    <h3 className="text-[12px] font-semibold uppercase tracking-[0.06em] text-white/45">Plans from agents</h3>
                    <Row label="New folders" hint="When an agent creates a plan in a folder FlowPlan doesn't know yet.">
                      <Segmented
                        value={mcp.newFolderPolicy}
                        options={[
                          { value: "create", label: "Add as project", title: "The folder must exist" },
                          { value: "existing_only", label: "Existing projects only", title: "Agents must pick a project FlowPlan knows" },
                        ]}
                        onChange={(value) => {
                          setMcp({ ...mcp, newFolderPolicy: value as McpSettings["newFolderPolicy"] });
                          setMcpDirty(true);
                        }}
                      />
                    </Row>
                    <Row label="Default project" hint="Where a plan goes when the agent names no folder or project.">
                      <div className="w-[280px]">
                        <Select
                          aria-label="Default project"
                          value={mcp.defaultProjectId ?? ""}
                          onChange={(value) => {
                            setMcp({ ...mcp, defaultProjectId: value || null });
                            setMcpDirty(true);
                          }}
                          options={[
                            { value: "", label: "None (No project)" },
                            ...projects.map((project) => ({ value: project.id, label: project.name, description: project.path })),
                          ]}
                        />
                      </div>
                    </Row>
                    <p className="text-[11.5px] leading-relaxed text-white/40">
                      Agents put a plan in a project by passing <code className="font-mono text-white/65">project_id</code> (from list_projects) or their working directory as{" "}
                      <code className="font-mono text-white/65">project_path</code>. A path must be absolute and exist on this machine.
                    </p>
                  </section>
                )}
              </div>
            )}

            {section === "collab" && (
              <div className="flex flex-col gap-5">
                <div>
                  <label className="fp-label">Server endpoint</label>
                  <input
                    value={serverUrl}
                    onChange={(e) => setServerUrl(e.target.value)}
                    placeholder={COLLAB_SERVER_URL_PLACEHOLDER}
                    spellCheck={false}
                    className={`fp-input font-mono ${serverError ? "!border-fp-danger/40 focus:!border-fp-danger/60" : ""}`}
                  />
                  <p className={`mt-2 text-[11px] leading-relaxed ${serverError ? "text-fp-danger" : "text-white/35"}`}>
                    {serverError ?? "Use ws://127.0.0.1:3320/signal for a local server, wss:// for a remote one."}
                  </p>
                </div>
                <div>
                  <label className="fp-label">ICE servers</label>
                  <textarea
                    value={iceServers}
                    onChange={(e) => setIceServers(e.target.value)}
                    placeholder={DEFAULT_ICE_SERVERS}
                    spellCheck={false}
                    className={`fp-input min-h-[110px] resize-none font-mono leading-relaxed ${iceError ? "!border-fp-danger/40 focus:!border-fp-danger/60" : ""}`}
                  />
                  <p className={`mt-2 text-[11px] leading-relaxed ${iceError ? "text-fp-danger" : "text-white/35"}`}>
                    {iceError ?? "One per line: stun:host:port, or turn:host:port|username|credential."}
                  </p>
                </div>
                <ConnectionCheck serverUrl={serverUrl} iceServers={iceServers} disabled={!!serverError || !!iceError} />
              </div>
            )}
          </div>

          <footer className="flex shrink-0 items-center justify-end gap-2 px-6 pb-5 pt-3 shadow-[inset_0_1px_0_rgba(255,255,255,0.05)]">
            <Button variant="ghost" size="md" onClick={onClose}>
              Cancel
            </Button>
            <Button variant="accent" size="md" icon={<Check size={13} weight="bold" />} onClick={() => void submit()} disabled={!canSave}>
              Save
            </Button>
          </footer>
        </div>
      </Sheet>
    </div>,
    document.body,
  );
}
