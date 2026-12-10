import { useState, useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import type { Card, Plan, Feedback, FileChange, CollabProfile, CliTool } from "./types";
import * as api from "./lib/api";
import { X } from "@phosphor-icons/react";
import { loadStoredProfile, saveStoredProfile, sanitizeUsername } from "./lib/collab";
import useEscapeClose from "./hooks/useEscapeClose";
import { useStatePolling, useHistoryPolling, usePendingPlanMutations } from "./hooks/useStatePolling";
import { useCollabRooms } from "./hooks/useCollabRooms";
import { useCursorBroadcast, type CanvasFrame, type CanvasViewport } from "./hooks/useCursorBroadcast";
import { useUndoRedo } from "./hooks/useUndoRedo";
import { usePlanEdits } from "./hooks/usePlanEdits";
import { useProjects } from "./hooks/useProjects";
import { useAgentChats } from "./hooks/useAgentChats";
import { useFeedbackActions } from "./hooks/useFeedbackActions";
import { useSidebarLayout } from "./hooks/useSidebarLayout";
import { EMPTY_PLAN_POSITIONS, feedbacksForPlan, type PositionsByPlan } from "./lib/planSignature";

import Sidebar from "./components/Sidebar";
import Toolbar from "./components/Toolbar";
import FlowCanvas from "./components/FlowCanvas";
import DetailDrawer from "./components/DetailDrawer";
import CardCompare from "./components/CardCompare";
import EmptyStart from "./components/EmptyStart";
import { useDefaultAgent } from "./lib/defaultAgent";
import HistoryPanel from "./components/HistoryPanel";
import CodeViewer from "./components/CodeViewer";
import NewPlanModal from "./components/NewPlanModal";
import NewCardModal from "./components/NewCardModal";
import SettingsModal from "./components/SettingsModal";
import ConnectPlanModal from "./components/ConnectPlanModal";
import AvatarGroup from "./components/AvatarGroup";
import CollabCursorLayer from "./components/CollabCursorLayer";
import Button from "./components/ui/Button";
import ConfirmDialog from "./components/ui/ConfirmDialog";
import UpdateNotice from "./components/UpdateNotice";
import TerminalPanel, { TOOL_LABEL } from "./components/TerminalPanel";
import { CUSTOM_CHROME, OVERLAY_TITLEBAR } from "./lib/platform";
import WindowControls from "./components/ui/WindowControls";
import { Sheet } from "./components/ui/Sheet";
import { SidebarSimple } from "@phosphor-icons/react";
import { RunSection, usePlanRun, useRunFlow } from "./components/RunFlow";
import { terminals } from "./lib/terminals";

const EMPTY_STEPS: Card[] = [];
const EMPTY_FEEDBACK_COUNTS: Record<string, number> = {};
const EMPTY_FEEDBACK_TYPES: Record<string, string[]> = {};
const HISTORY_PAGE_LIMIT = 100;

// Every plan is served by this machine's API; a remote base or session would go here.
const apiBaseForPlan = (_planId: string | null | undefined) => api.LOCAL_API_BASE;
const sessionIdForPlan = (_planId: string | null | undefined): string | undefined => undefined;

function downloadFileName(title: string, extension: string) {
  return `${
    title
      .replace(/[^a-zA-Z0-9-_ ]/g, "")
      .replace(/\s+/g, "-")
      .toLowerCase() || "flowplan"
  }.${extension}`;
}

function downloadBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export default function App() {
  const [plans, setPlans] = useState<Plan[]>([]);
  const [newPlanProjectId, setNewPlanProjectId] = useState<string | null>(null);
  const [feedbacks, setFeedbacks] = useState<Feedback[]>([]);
  const [positions, setPositions] = useState<PositionsByPlan>({});
  const [profile, setProfile] = useState<CollabProfile>(() => loadStoredProfile());
  const [activePlanId, setActivePlanId] = useState<string | null>(null);
  const [selectedCardId, setSelectedCardId] = useState<string | null>(null);
  const [connected, setConnected] = useState(false);
  const [codeViewer, setCodeViewer] = useState<{ path: string; change: FileChange; cardId: string } | null>(null);
  const [histOpen, setHistOpen] = useState(false);
  const [terminalOpen, setTerminalOpen] = useState(false);
  const [startProjectId, setStartProjectId] = useState<string | null>(null);
  // Re-render when terminal sessions start or end (the chat a card can go to).
  useSyncExternalStore(terminals.subscribe, terminals.getVersion);
  const {
    sidebarCollapsed,
    sidebarWidth,
    sidebarResizing,
    agentWidth,
    agentMaxWidth,
    agentMaximized,
    toggleAgentMaximized,
    setAgentWidth,
    toggleSidebar,
    startSidebarResize,
    resetSidebarWidth,
  } = useSidebarLayout();
  const [oldCard, setOldCard] = useState<Card | null>(null);
  const [histCard, setHistCard] = useState<Card | null>(null);
  const [newPlanModal, setNewPlanModal] = useState(false);
  const [newCardModal, setNewCardModal] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsSection, setSettingsSection] = useState<"profile" | "agents" | "mcp" | "collab">("profile");
  const [connectModalOpen, setConnectModalOpen] = useState(false);
  const [toast, setToast] = useState<{ text: string; file: string; error?: boolean } | null>(null);
  const [canvasFrame, setCanvasFrame] = useState<CanvasFrame | null>(null);
  const [canvasViewport, setCanvasViewport] = useState<CanvasViewport | null>(null);
  const toastTimeoutRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const exportSvgRef = useRef<(() => Promise<Blob | null>) | null>(null);
  const [dialog, setDialog] = useState<{ title: string; message: string } | null>(null);

  useEscapeClose(() => setDialog(null), !!dialog);

  const showToast = useCallback((text: string, file: string, error = false) => {
    if (toastTimeoutRef.current) clearTimeout(toastTimeoutRef.current);
    setToast({ text, file, error });
    toastTimeoutRef.current = setTimeout(() => setToast(null), 4000);
  }, []);

  const showDialog = useCallback((title: string, message: string) => setDialog({ title, message }), []);

  const showCollabDialog = useCallback((title: string, message: string) => {
    if (toastTimeoutRef.current) clearTimeout(toastTimeoutRef.current);
    setToast(null);
    setDialog({ title, message });
  }, []);

  // Listen for Tauri dialog events via CustomEvent
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      if (detail?.title || detail?.message) setDialog(detail);
    };
    window.addEventListener("fp-dialog", handler);
    return () => window.removeEventListener("fp-dialog", handler);
  }, []);

  useEffect(() => {
    void api.takeStartupWarning().then((message) => {
      if (message) setDialog({ title: "FlowPlan started with a problem", message });
    });
  }, []);

  useEffect(() => {
    saveStoredProfile(profile);
  }, [profile]);

  useEffect(() => {
    return () => {
      if (toastTimeoutRef.current) {
        clearTimeout(toastTimeoutRef.current);
      }
    };
  }, []);

  // Disable right-click
  useEffect(() => {
    const prevent = (e: MouseEvent) => e.preventDefault();
    document.addEventListener("contextmenu", prevent);
    return () => document.removeEventListener("contextmenu", prevent);
  }, []);

  const activePlanIdRef = useRef(activePlanId);
  activePlanIdRef.current = activePlanId;
  const selectedCardIdRef = useRef(selectedCardId);
  selectedCardIdRef.current = selectedCardId;
  const plansRef = useRef(plans);
  plansRef.current = plans;
  const feedbacksRef = useRef(feedbacks);
  feedbacksRef.current = feedbacks;
  const positionsRef = useRef(positions);
  positionsRef.current = positions;

  const plan = useMemo(() => plans.find((p) => p.id === activePlanId) ?? null, [plans, activePlanId]);
  const steps = plan?.steps ?? EMPTY_STEPS;
  const selectedCard = useMemo(
    () => steps.find((s) => s.id === selectedCardId) ?? null,
    [steps, selectedCardId],
  );
  const savedPositions = useMemo(
    () => (activePlanId && positions[activePlanId] ? positions[activePlanId] : EMPTY_PLAN_POSITIONS),
    [activePlanId, positions],
  );
  const currentPlanFeedbacks = useMemo(() => feedbacksForPlan(plan, feedbacks), [feedbacks, plan]);
  const currentActorId = useMemo(
    () => sanitizeUsername(profile.username) || profile.userId,
    [profile.userId, profile.username],
  );
  const currentActorAvatarSeed = profile.avatarSeed;

  const handleNewPlan = useCallback((projectId?: string | null) => {
    setNewPlanProjectId(
      projectId !== undefined
        ? projectId
        : plansRef.current.find((candidate) => candidate.id === activePlanIdRef.current)?.projectId ?? null,
    );
    setNewPlanModal(true);
  }, []);

  const {
    projects,
    setProjects,
    projectHealth,
    projectNames,
    runProjectAction,
    chooseProjectFolder,
    handleOpenProject,
    handleMovePlanToProject,
    handleMovePlanToNewFolder,
    handleRelinkProject,
    handleRenameProject,
    handleRemoveProject,
    handleRevealProject,
  } = useProjects({
    activeProjectId: plan?.projectId ?? null,
    plansRef,
    setPlans,
    setActivePlanId,
    onNewPlan: handleNewPlan,
    showToast,
  });

  const { history, selectedHistoryEntryId, setSelectedHistoryEntryId, clearHistory } = useHistoryPolling({
    open: histOpen,
    planId: activePlanId,
    pageLimit: HISTORY_PAGE_LIMIT,
    apiBase: apiBaseForPlan(activePlanId),
  });
  const activeHistoryEntry = useMemo(
    () => (histOpen && selectedHistoryEntryId ? history.find((entry) => entry.id === selectedHistoryEntryId) ?? null : null),
    [histOpen, history, selectedHistoryEntryId],
  );
  const historySnapshot = activeHistoryEntry?.snapshot ?? null;
  const canvasReadOnly = !!historySnapshot;

  const pending = usePendingPlanMutations();
  const collab = useCollabRooms({
    profile,
    plan,
    planPositions: savedPositions,
    planFeedbacks: currentPlanFeedbacks,
    plansRef,
    positionsRef,
    feedbacksRef,
    activePlanIdRef,
    setPlans,
    setPositions,
    setFeedbacks,
    setActivePlanId,
    // Undo is set up below (it needs the rooms); this only runs once a peer's snapshot arrives.
    onPeerPlanChange: (planId, nextPlan, nextPositions) => undo.invalidateUndoRedoIfExternalPlanChange(planId, nextPlan, nextPositions),
    showToast,
    showDialog,
    showCollabDialog,
    closeConnectModal: () => setConnectModalOpen(false),
    apiBaseForPlan,
    currentActorId,
    currentActorAvatarSeed,
  });
  const { collabSessionForPlan, syncLocalSnapshotToCollab, closeRoomsForPlan, updateSelfProfile } = collab;
  useEscapeClose(collab.dismissRejoinPrompt, !!collab.rejoinPrompt);

  const undo = useUndoRedo({
    activePlanId,
    plan,
    planPositions: savedPositions,
    readOnly: canvasReadOnly,
    pending,
    plansRef,
    positionsRef,
    collabSessionsRef: collab.collabSessionsRef,
    collabRevisionsRef: collab.collabRevisionsRef,
    setPlans,
    setPositions,
    setSelectedCardId,
    syncLocalSnapshotToCollab,
    apiBaseForPlan,
    sessionIdForPlan,
    currentActorId,
    currentActorAvatarSeed,
    showToast,
  });

  const { pollNow } = useStatePolling({
    pending,
    plansRef,
    positionsRef,
    activePlanIdRef,
    collabSessionsRef: collab.collabSessionsRef,
    getCollabSessionForPlanId: collab.getCollabSessionForPlanId,
    onPolledActivePlan: undo.invalidateUndoRedoIfExternalPlanChange,
    setPlans,
    setProjects,
    setFeedbacks,
    setPositions,
    setConnected,
    setActivePlanId,
  });

  useCursorBroadcast({
    roomId: collabSessionForPlan?.roomId,
    selfSessionId: collabSessionForPlan?.selfSessionId,
    canvasFrame,
    canvasViewport,
    broadcastCursor: collab.broadcastCursor,
  });

  const edits = usePlanEdits({
    pending,
    undo,
    activePlanIdRef,
    selectedCardIdRef,
    plansRef,
    positionsRef,
    feedbacksRef,
    setPositions,
    setFeedbacks,
    setSelectedCardId,
    syncLocalSnapshotToCollab,
    apiBaseForPlan,
    sessionIdForPlan,
    currentActorId,
    currentActorAvatarSeed,
    showToast,
  });

  const openTerminal = useCallback(() => setTerminalOpen(true), []);
  const chats = useAgentChats({
    plans,
    plansRef,
    activePlanIdRef,
    setActivePlanId,
    setSelectedCardId,
    openTerminal,
    chooseProjectFolder,
    showToast,
  });
  const { handlePlanWithAgent } = chats;

  const feedbackActions = useFeedbackActions({
    plan,
    profile,
    feedbacksRef,
    positionsRef,
    setFeedbacks,
    syncLocalSnapshotToCollab,
    askChat: chats.handleAskChat,
    showToast,
  });

  // Reset on plan change (the undo stacks reset themselves)
  useEffect(() => {
    setSelectedCardId(null);
    setHistOpen(false);
    setSelectedHistoryEntryId(null);
    setOldCard(null);
    setHistCard(null);
  }, [activePlanId, setSelectedHistoryEntryId]);

  const activeUsers = useMemo(() => {
    if (!plan) return [];
    if (collabSessionForPlan) return collabSessionForPlan.participants;
    return [
      {
        sessionId: `local-${profile.userId}`,
        userId: profile.userId,
        username: profile.username,
        avatarSeed: profile.avatarSeed,
        isSelf: true,
        status: "active" as const,
      },
    ];
  }, [collabSessionForPlan, plan, profile]);

  const [feedbackCountMap, feedbackTypeMap] = useMemo(() => {
    const counts: Record<string, number> = {};
    const types: Record<string, string[]> = {};
    feedbacks.forEach((f) => {
      counts[f.cardId] = (counts[f.cardId] || 0) + 1;
      if (!types[f.cardId]) types[f.cardId] = [];
      if (!types[f.cardId].includes(f.type)) types[f.cardId].push(f.type);
    });
    return [counts, types] as const;
  }, [feedbacks]);

  useEffect(() => {
    if (selectedHistoryEntryId && activeHistoryEntry) return;
    setOldCard(null);
    setHistCard(null);
  }, [activeHistoryEntry, selectedHistoryEntryId]);

  const highlightMap = useMemo<Record<string, "added" | "modified">>(() => {
    if (!activeHistoryEntry) return {};
    const m: Record<string, "added" | "modified"> = {};
    activeHistoryEntry.changes.forEach((change) => {
      const cardId = change.after?.id || change.cardId || null;
      if (!cardId) return;
      if (change.kind === "card_added") {
        m[cardId] = "added";
      } else if (change.kind === "card_updated") {
        m[cardId] = "modified";
      }
    });
    return m;
  }, [activeHistoryEntry]);

  const onFileClick = useCallback(
    (path: string, change: FileChange, cardId?: string) =>
      setCodeViewer({ path, change, cardId: cardId || selectedCardIdRef.current || "" }),
    [],
  );

  const selectCard = useCallback((id: string | null) => {
    setSelectedCardId(id);
    setHistOpen(false);
    setSelectedHistoryEntryId(null);
    if (!id) setOldCard(null);
  }, [setSelectedHistoryEntryId]);

  const selectHistoryCard = useCallback(
    (id: string | null) => {
      if (!historySnapshot) {
        setHistCard(null);
        return;
      }
      setSelectedCardId(null);
      setOldCard(null);
      setHistCard(id ? historySnapshot.cards.find((card) => card.id === id) ?? null : null);
    },
    [historySnapshot],
  );

  const importPlan = useCallback(() => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".json";
    input.onchange = async (e: Event) => {
      const file = (e.target as HTMLInputElement | null)?.files?.[0];
      if (!file) return;
      try {
        const text = await file.text();
        const data = JSON.parse(text);
        if (!data.title || !Array.isArray(data.steps)) throw new Error("invalid");
        const currentProjectId =
          plansRef.current.find((candidate) => candidate.id === activePlanIdRef.current)?.projectId ?? null;
        const result = await api.importPlan(data, undefined, currentActorId, currentActorAvatarSeed, currentProjectId);
        if (!activePlanIdRef.current) setActivePlanId(result.id);
        showToast("Imported", data.title);
      } catch {
        showToast("Could not import plan", file.name, true);
      }
    };
    input.click();
  }, [currentActorAvatarSeed, currentActorId, showToast]);

  const exportJson = useCallback(() => {
    if (!plan) return;
    const fileName = downloadFileName(plan.title, "json");
    downloadBlob(new Blob([JSON.stringify(plan, null, 2)], { type: "application/json" }), fileName);
    showToast("Exported", `~/Downloads/${fileName}`);
  }, [plan, showToast]);

  const exportSvg = useCallback(async () => {
    if (!plan || !exportSvgRef.current) {
      showToast("SVG export failed", "", true);
      return;
    }
    try {
      const svgBlob = await exportSvgRef.current();
      if (!svgBlob) throw new Error("svg export failed");
      const fileName = downloadFileName(plan.title, "svg");
      downloadBlob(svgBlob, fileName);
      showToast("Exported SVG", `~/Downloads/${fileName}`);
    } catch {
      showToast("SVG export failed", "", true);
    }
  }, [plan, showToast]);

  const handleExportSvgReady = useCallback((exporter: (() => Promise<Blob | null>) | null) => {
    exportSvgRef.current = exporter;
  }, []);

  const handleDeletePlan = useCallback(async (id: string) => {
    pending.tick();
    setPlans((prev) => prev.filter((p) => p.id !== id));
    // The next plan in the list takes the deleted one's place.
    setActivePlanId((prev) => (prev === id ? (plansRef.current.find((candidate) => candidate.id !== id)?.id ?? null) : prev));
    closeRoomsForPlan(id);
    api.deletePlan(id, apiBaseForPlan(id), sessionIdForPlan(id)).catch(() => {});
  }, [closeRoomsForPlan, pending]);

  const handleTogglePin = useCallback(async (id: string) => {
    pending.tick();
    setPlans((prev) => prev.map((p) => (p.id === id ? { ...p, pinned: !p.pinned } : p)));
    api.togglePin(id, apiBaseForPlan(id), sessionIdForPlan(id)).catch(() => {});
  }, [pending]);

  const runFlow = useRunFlow({
    plans,
    projects,
    chooseProjectForPlan: async (planId) => {
      const projectId = await chooseProjectFolder("Choose the folder the agent should work in");
      if (!projectId) return false;
      const ok = await runProjectAction("Could not move plan", () => api.setPlanProject(planId, projectId));
      pollNow();
      return ok;
    },
    relinkProject: handleRelinkProject,
    openTerminal,
    showCard: (planId, cardId) => {
      setActivePlanId(planId);
      setSelectedCardId(cardId);
    },
    notify: (title, detail, error) => showToast(title, detail, error),
    refresh: pollNow,
  });
  const planRun = usePlanRun({
    plans,
    notify: (title, detail, error) => showToast(title, detail, error),
    openTerminal,
    refresh: pollNow,
  });
  const planRunStateRef = useRef(planRun.state);
  planRunStateRef.current = planRun.state;
  const defaultAgent = useDefaultAgent();

  const handleRunCard = useCallback(
    (cardId: string) => {
      const planId = activePlanIdRef.current;
      if (!planId) return;
      // While the whole plan runs, cards start in its order; a card started by
      // hand alongside would race it. Its own live session can still be opened.
      if (planRunStateRef.current?.planId === planId && !terminals.findByCard(cardId)) {
        showToast("The plan is running", "Cards run one after another until it finishes. Stop the plan run to run a card on its own.", true);
        return;
      }
      void runFlow.requestRun(planId, cardId);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [runFlow.requestRun, showToast],
  );

  // ⌘J shows and hides the terminal, ⌘B the sidebar.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey) return;
      const key = event.key.toLowerCase();
      if (key === "j" && api.isDesktop()) {
        event.preventDefault();
        setTerminalOpen((open) => !open);
      } else if (key === "b") {
        const target = event.target as HTMLElement | null;
        if (target?.closest("input, textarea, [contenteditable='true'], .xterm")) return;
        event.preventDefault();
        toggleSidebar();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggleSidebar]);

  const handleNewCard = useCallback(() => setNewCardModal(true), []);
  const handleOpenSettings = useCallback(() => {
    setSettingsSection("profile");
    setSettingsOpen(true);
  }, []);
  const openSettingsAt = (section: "agents" | "mcp") => {
    setSettingsSection(section);
    setSettingsOpen(true);
  };
  const showChat = (sessionId: string) => {
    terminals.setActive(sessionId);
    setTerminalOpen(true);
  };
  const handleOpenConnectModal = useCallback(() => {
    setConnectModalOpen(true);
  }, []);
  const handleSaveProfile = useCallback((nextProfile: CollabProfile) => {
    setProfile(nextProfile);
    updateSelfProfile(nextProfile);
    setSettingsOpen(false);
    showToast("Saved settings", nextProfile.username);
  }, [showToast, updateSelfProfile]);

  const handleToggleHistory = useCallback(() => {
    setHistOpen((h) => !h);
    setSelectedCardId(null);
    setSelectedHistoryEntryId(null);
    setOldCard(null);
    setHistCard(null);
  }, [setSelectedHistoryEntryId]);

  const handleHistorySelect = useCallback(
    (entryId: string | null) => {
      setSelectedHistoryEntryId(entryId);
      setOldCard(null);
      setHistCard(null);
      setSelectedCardId(null);
    },
    [setSelectedHistoryEntryId],
  );
  const handleEditCard = useCallback((cardId: string) => setSelectedCardId(cardId), []);

  const canvasCards = historySnapshot?.cards ?? steps;
  const canvasFeedbackCounts = historySnapshot ? EMPTY_FEEDBACK_COUNTS : feedbackCountMap;
  const canvasFeedbackTypes = historySnapshot ? EMPTY_FEEDBACK_TYPES : feedbackTypeMap;
  const canvasPositions = historySnapshot?.positions ?? savedPositions;
  const canvasPlanTitle = historySnapshot?.title ?? plan?.title ?? "";
  const canvasPlanId = historySnapshot?.id ?? plan?.id ?? "";

  // Cards run on the machine that owns the plan: not in the browser, and not
  // for someone who joined another person's room.
  const canRunCards = api.isDesktop() && (!collabSessionForPlan || collabSessionForPlan.status === "hosting");
  const canvasReadOnlyLabel =
    historySnapshot && activeHistoryEntry ? `History snapshot · r${activeHistoryEntry.revision}` : undefined;
  const presenceStatusLabel = collabSessionForPlan
    ? collabSessionForPlan.status === "hosting"
      ? "Hosting"
      : "Joined"
    : "Local";
  const needsProjectFolder = (target: Plan) => !target.projectId || projectHealth[target.projectId]?.exists === false;

  return (
    <div
      className={`fp-shell font-sans text-fp-text ${sidebarResizing ? "cursor-col-resize select-none" : ""}`}
      style={{ "--fp-sidebar-w": `${sidebarCollapsed ? 0 : sidebarWidth}px` } as React.CSSProperties}
    >
      {CUSTOM_CHROME && <WindowControls />}
      <aside
        className="fp-sidebar"
        style={{ width: sidebarCollapsed ? 0 : sidebarWidth, transition: sidebarResizing ? "none" : undefined }}
        aria-hidden={sidebarCollapsed}
        inert={sidebarCollapsed}
      >
        <div className="fp-sidebar-inner" style={{ width: sidebarWidth }}>
        <Sidebar
          plans={plans}
          projects={projects}
          projectHealth={projectHealth}
          activeId={activePlanId}
          onSelect={setActivePlanId}
          onOpenProject={handleOpenProject}
          onRenameProject={handleRenameProject}
          onRelinkProject={handleRelinkProject}
          onRemoveProject={handleRemoveProject}
          onRevealProject={handleRevealProject}
          onDelete={handleDeletePlan}
          onTogglePin={handleTogglePin}
          onImport={importPlan}
          onNewPlan={handleNewPlan}
          onPlanWithAgent={
            api.isDesktop()
              ? () => {
                  // The start screen: describe the change there, in the open plan's project.
                  setStartProjectId(plan?.projectId ?? null);
                  setActivePlanId(null);
                  setSelectedCardId(null);
                }
              : undefined
          }
          onOpenSettings={handleOpenSettings}
          connected={connected}
          onConnectPlan={handleOpenConnectModal}
          onDisconnectPlan={collabSessionForPlan ? () => void collab.handleDisconnectSession(collabSessionForPlan.roomId) : undefined}
          collabSession={collabSessionForPlan}
          collabTransportState={collab.collabTransportForPlan}
          collabSessionCount={collab.collabSessionList.length}
          collabStatusByPlan={collab.collabStatusByPlan}
          onToggleSidebar={toggleSidebar}
        />
        </div>
        {!sidebarCollapsed && (
          <div
            className="fp-sidebar-resizer"
            data-active={sidebarResizing}
            onPointerDown={startSidebarResize}
            onDoubleClick={resetSidebarWidth}
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize sidebar"
          />
        )}
      </aside>

      <main
        className="fp-main"
        style={
          {
            "--fp-agent-w": `${api.isDesktop() && terminalOpen ? agentWidth : 0}px`,
            // Everything lying over the canvas's right edge: agent, history, card.
            "--fp-agent-over": `${
              (api.isDesktop() && terminalOpen ? agentWidth : 0) +
              (histOpen ? 320 + (histCard || oldCard ? 450 : 0) : selectedCard ? 450 : 0)
            }px`,
          } as React.CSSProperties
        }
      >
        <div className="fp-stage">
      <div className="absolute inset-0">
        {!plan ? (
          <div className="absolute inset-y-0 right-0" style={{ left: "var(--fp-sidebar-w, 0px)", right: "var(--fp-agent-over, 0px)" }}>
          <EmptyStart
            connected={connected}
            desktop={api.isDesktop()}
            projects={projects}
            defaultProjectId={startProjectId}
            defaultAgent={defaultAgent}
            onStart={(projectId, tool, message) => void handlePlanWithAgent(projectId, tool, message)}
            onChooseFolder={() => chooseProjectFolder("Choose the project to plan in")}
            onNewPlan={(projectId) => handleNewPlan(projectId)}
            onConnectAgent={() => openSettingsAt("mcp")}
            onInstallAgent={() => openSettingsAt("agents")}
            onShowChat={showChat}
          />
          </div>
        ) : (
          <div className="absolute inset-0">
            <div className="absolute inset-0">
            <FlowCanvas
              cards={canvasCards}
              onSelectCard={canvasReadOnly ? selectHistoryCard : selectCard}
              feedbackCounts={canvasFeedbackCounts}
              feedbackTypes={canvasFeedbackTypes}
              planTitle={canvasPlanTitle}
              planId={canvasPlanId}
              onFileClick={onFileClick}
              highlightMap={highlightMap}
              savedPositions={canvasPositions}
              onPositionsChange={canvasReadOnly ? () => {} : edits.onPositionsChange}
              onAddCard={handleNewCard}
              onEditCard={canvasReadOnly ? undefined : handleEditCard}
              onDeleteCard={canvasReadOnly ? undefined : edits.handleDeleteCard}
              onConnectCards={canvasReadOnly ? undefined : edits.handleConnectCards}
              onDisconnectCards={canvasReadOnly ? undefined : edits.handleDisconnectCards}
              onExportSvgReady={handleExportSvgReady}
              readOnly={canvasReadOnly}
              readOnlyLabel={canvasReadOnlyLabel}
              onRunCard={canRunCards ? handleRunCard : undefined}
              onSendToChat={canRunCards && !canvasReadOnly ? chats.handleSendToChat : undefined}
              onFrameChange={setCanvasFrame}
              onViewportChange={setCanvasViewport}
              projectNames={projectNames}
            />
            </div>
            {plan.steps.length === 0 && !canvasReadOnly && (
              <div className="pointer-events-none absolute inset-y-0 right-0" style={{ left: "var(--fp-sidebar-w, 0px)", right: "var(--fp-agent-over, 0px)" }}>
                <EmptyStart
                  connected={connected}
                  desktop={api.isDesktop()}
                  projects={projects}
                  defaultAgent={defaultAgent}
                  plan={{ id: plan.id, title: plan.title, projectName: projects.find((candidate) => candidate.id === plan.projectId)?.name ?? null }}
                  onStart={(_projectId, tool, message) => {
                    setTerminalOpen(true);
                    terminals
                      .ask(plan.id, tool, message)
                      .catch((error) => showToast("Could not reach the chat", error instanceof Error ? error.message : String(error), true));
                  }}
                  onChooseFolder={() => Promise.resolve(null)}
                  onNewPlan={() => {}}
                  onAddCard={handleNewCard}
                  onConnectAgent={() => openSettingsAt("mcp")}
                  onInstallAgent={() => openSettingsAt("agents")}
                  onShowChat={showChat}
                />
              </div>
            )}
          </div>
        )}
      </div>
          {/* The toolbar shares the title bar row and floats over the canvas: no bar of its own. */}
          <header
            className="fp-titlebar"
            data-tauri-drag-region="deep"
            data-titlebar
            style={{
              paddingLeft: sidebarCollapsed ? (OVERLAY_TITLEBAR ? 84 : 12) : sidebarWidth + 12,
              // Panels lie under the toolbar on macOS; on Linux and Windows they
              // start below it (see .fp-custom-chrome), so it keeps its width.
              paddingRight: "calc(var(--fp-toolbar-over, var(--fp-agent-over, 0px)) + var(--fp-toolbar-wc, 0px) + 12px)",
            }}
          >
        {sidebarCollapsed && (
          <div className="fp-tool-group"><button type="button" className="fp-tool-btn" aria-label="Show sidebar" title="Show sidebar (⌘B)" onClick={toggleSidebar}>
            <SidebarSimple size={16} />
          </button></div>
        )}
          {plan ? (
          <Toolbar
            presence={
              <div
                className="inline-flex shrink-0 items-center gap-2"
                title={`${presenceStatusLabel} · ${activeUsers.length} active${collabSessionForPlan ? ` · ${collabSessionForPlan.roomId}` : ""}`}
              >
                {collabSessionForPlan && (
                  <span
                    className={`h-2 w-2 rounded-full ${collabSessionForPlan.status === "hosting" ? "bg-fp-accent" : "bg-fp-info"}`}
                    aria-label={presenceStatusLabel}
                  />
                )}
                <AvatarGroup users={activeUsers} />
              </div>
            }
            plan={plan}
            onToggleHistory={handleToggleHistory}
            historyOpen={histOpen}
            terminalOpen={terminalOpen}
            onToggleTerminal={api.isDesktop() ? () => setTerminalOpen((open) => !open) : undefined}
            planRun={
              api.isDesktop() && !canvasReadOnly
                ? {
                    running: planRun.state?.planId === plan.id,
                    settled: planRun.progress.settled,
                    total: planRun.progress.total,
                    blocked:
                      plan.steps.length === 0
                        ? "Add cards to run the plan"
                        : plan.steps.some((step) => step.run?.status === "running")
                          ? "A card is running. Run the plan once it finishes."
                          : null,
                    onStart: (tool) => {
                      if (planRun.state) {
                        showToast("A plan is already running", "Stop it before running another one.", true);
                        return;
                      }
                      if (needsProjectFolder(plan)) {
                        showToast("Choose a project folder first", "The agent needs the folder this plan works in. Pick it from the folder button.", true);
                        return;
                      }
                      planRun.start(plan.id, tool);
                    },
                    onStop: planRun.stop,
                    onOpenChat: (tool) => {
                      if (needsProjectFolder(plan)) {
                        showToast("Choose a project folder first", "The agent needs the folder this plan works in. Pick it from the folder button.", true);
                        return;
                      }
                      void chats.openPlanChat(plan.id, tool);
                    },
                  }
                : undefined
            }
            onExportSvg={exportSvg}
            onExportJson={exportJson}
            onAddCard={handleNewCard}
            canUndo={undo.canUndo}
            canRedo={undo.canRedo}
            onUndo={undo.handleUndo}
            onRedo={undo.handleRedo}
            undoDisabledReason={undo.undoDisabledReason}
            redoDisabledReason={undo.redoDisabledReason}
            planTitle={plan.title}
            planId={plan.id}
            projects={projects}
            projectHealth={projectHealth}
            onMoveToProject={(projectId) => void handleMovePlanToProject(plan.id, projectId)}
            onMoveToNewFolder={() => void handleMovePlanToNewFolder(plan.id)}
            onRelinkProject={handleRelinkProject}
            onRevealProject={handleRevealProject}
          />
          ) : (
            <span className="text-[13px] font-semibold text-white/70">FlowPlan</span>
          )}
          </header>
        </div>

      {histOpen && (histCard || oldCard) && (
        <div
          className="fp-dock-right fp-dock-glass fp-dock-compare w-[var(--spacing-fp-drawer)]"
          style={{ right: "calc(var(--fp-agent-w, 0px) + var(--spacing-fp-history))" }}
        >
          <CardCompare
            before={oldCard}
            after={histCard}
            label={activeHistoryEntry ? `Revision ${activeHistoryEntry.revision}` : "History"}
            allCards={historySnapshot?.cards ?? steps}
            onFileClick={onFileClick}
            onClose={() => {
              setHistCard(null);
              setOldCard(null);
            }}
          />
        </div>
      )}

      {histOpen && (
        <div
          className="fp-dock-right fp-dock-glass fp-dock-history w-[var(--spacing-fp-history)]"
        >
          <HistoryPanel
            entries={history}
            pageLimit={HISTORY_PAGE_LIMIT}
            selectedEntryId={selectedHistoryEntryId}
            profile={profile}
            onSelect={handleHistorySelect}
            onCardClick={(change) => {
              setSelectedCardId(null);
              setHistCard(change.after || null);
              setOldCard(change.before || null);
            }}
            onClose={() => {
              setHistOpen(false);
              setSelectedHistoryEntryId(null);
              setOldCard(null);
              setHistCard(null);
            }}
            onClear={async () => {
              if (!activePlanId) return;
              if (!(await clearHistory(activePlanId, sessionIdForPlan(activePlanId)))) {
                showToast("Clear history failed", "", true);
                return;
              }
              setOldCard(null);
              setHistCard(null);
            }}
          />
        </div>
      )}

      {!histOpen && selectedCard && (
        <div
          className="fp-dock-right fp-dock-glass fp-dock-card w-[var(--spacing-fp-drawer)]"
        >
          <DetailDrawer
            // By card only: an outside edit of the card must not remount the
            // drawer and lose an edit in progress (the form copies the card
            // when editing starts; see handleEditCardFields for dependencies).
            key={selectedCard.id}
            card={selectedCard}
            projects={projects}
            planProjectId={plan?.projectId ?? null}
            onSendToAgent={canRunCards && plan && !canvasReadOnly ? (c, t, x) => void feedbackActions.handleSendToAgent(c, t, x) : undefined}
            onResendToAgent={canRunCards && plan && !canvasReadOnly ? (fb) => void feedbackActions.handleResendToAgent(fb) : undefined}
            onReplyFeedback={canvasReadOnly ? undefined : feedbackActions.handleReplyFeedback}
            onResolveFeedback={(id, resolved) => void feedbackActions.patchFeedback(id, { resolved })}
            chatLive={!!terminals.chatTarget(plan?.id, selectedCard.id)}
            chatAgentLabel={TOOL_LABEL[(terminals.chatTarget(plan?.id, selectedCard.id)?.info.tool as CliTool | undefined) ?? defaultAgent]}
            runSection={
              plan && (canRunCards || (selectedCard.run && selectedCard.run.status !== "pending")) ? (
                <RunSection
                  card={selectedCard}
                  planId={plan.id}
                  canRun={canRunCards && !canvasReadOnly}
                  planRunning={planRun.state?.planId === plan.id}
                  onRun={() => handleRunCard(selectedCard.id)}
                  onSetStatus={(planId, cardId, status) => void runFlow.setStatus(planId, cardId, status)}
                />
              ) : undefined
            }
            feedbacks={feedbacks.filter((f) => f.cardId === selectedCard.id)}
            onClose={() => setSelectedCardId(null)}
            onAddFeedback={(c, t, x) => void feedbackActions.handleAddFeedback(c, t, x)}
            onDeleteFeedback={feedbackActions.handleDeleteFeedback}
            planTitle={plan?.title || ""}
            planId={plan?.id || ""}
            onFileClick={onFileClick}
            allCards={steps}
            onSelectCard={(id) => {
              setSelectedCardId(id);
            }}
            onEditCard={edits.handleEditCardFields}
          />
        </div>
      )}

            {api.isDesktop() && (
              <TerminalPanel
                width={agentWidth}
                maxWidth={agentMaxWidth}
                maximized={agentMaximized}
                onToggleMaximized={toggleAgentMaximized}
                onResize={setAgentWidth}
                findCard={(planId, cardId) => plans.find((candidate) => candidate.id === planId)?.steps.find((step) => step.id === cardId)}
                open={terminalOpen}
                onClose={() => setTerminalOpen(false)}
                project={projects.find((candidate) => candidate.id === plan?.projectId) ?? null}
                planId={plan?.id ?? null}
                onShowCard={(planId, cardId) => {
                  setActivePlanId(planId);
                  setSelectedCardId(cardId);
                }}
                onError={(title, detail) => showToast(title, detail, true)}
              />
            )}
      </main>

      <CollabCursorLayer cursors={collab.activeCollabCursors} frame={canvasFrame} viewport={canvasViewport} />

      {codeViewer && (
        <CodeViewer
          key={`${codeViewer.cardId}:${codeViewer.path}`}
          path={codeViewer.path}
          change={codeViewer.change}
          planId={activePlanId ?? undefined}
          cardId={codeViewer.cardId || undefined}
          onAskForCode={
            canvasReadOnly
              ? undefined
              : (filePath, change) => {
                  void feedbackActions.handleAddFeedback(
                    codeViewer.cardId,
                    "directive",
                    `Write the code for \`${filePath}\`${change.summary ? ` (${change.summary})` : ""}. Use set_file_change with before/after hunks copied from the current file, or the full content for a new file.`,
                  ).then(() => showToast("Asked the agent", filePath));
                  setCodeViewer(null);
                }
          }
          onClose={() => setCodeViewer(null)}
          onSave={async (filePath, newContent) => {
            if (!activePlanId || !codeViewer.cardId) throw new Error("Missing active plan");
            await edits.saveFileChange(activePlanId, codeViewer.cardId, steps, filePath, codeViewer.change, newContent);
          }}
        />
      )}

      {newPlanModal && (
        <NewPlanModal
          projects={projects}
          defaultProjectId={newPlanProjectId}
          onChooseFolder={() => chooseProjectFolder("Choose the plan's project folder")}
          actorId={currentActorId}
          actorAvatarSeed={currentActorAvatarSeed}
          onClose={() => setNewPlanModal(false)}
          onCreated={(newPlan) => {
            setPlans((prev) => [newPlan, ...prev]);
            setPositions((prev) => ({ ...prev, [newPlan.id]: EMPTY_PLAN_POSITIONS }));
            setActivePlanId(newPlan.id);
            setNewPlanModal(false);
            showToast("Plan created", newPlan.title);
          }}
        />
      )}

      {newCardModal && plan && (
        <NewCardModal
          planId={plan.id}
          planProjectId={plan.projectId ?? null}
          projects={projects}
          existingCards={steps}
          apiBase={apiBaseForPlan(plan.id)}
          sessionId={sessionIdForPlan(plan.id)}
          actorId={currentActorId}
          actorAvatarSeed={currentActorAvatarSeed}
          onClose={() => setNewCardModal(false)}
          onCreated={(card) => {
            edits.recordCardAdded(plan.id, card);
            setNewCardModal(false);
            showToast("Card added", "");
          }}
        />
      )}

      {settingsOpen && (
        <SettingsModal
          profile={profile}
          onClose={() => setSettingsOpen(false)}
          onSave={handleSaveProfile}
          onOpenTerminal={openTerminal}
          projects={projects}
          initialSection={settingsSection}
        />
      )}

      {connectModalOpen && (
        <ConnectPlanModal
          plan={plan}
          session={collab.connectModalSession}
          onClose={() => setConnectModalOpen(false)}
          onConnect={collab.handleStartCollabSession}
          busy={collab.collabBusy}
        />
      )}

      {collab.rejoinPrompt && (
        <div
          className="fixed inset-0 fp-scrim z-[1200] flex items-center justify-center animate-modal-overlay"
          onClick={collab.dismissRejoinPrompt}
        >
          <Sheet
            className="relative w-[420px] flex flex-col animate-modal-in rounded-[22px] overflow-hidden p-6"
            onClick={(event) => event.stopPropagation()}
          >
            <h1 className="text-[16px] font-semibold text-fp-text mb-3">Host Has The Latest Shared Version</h1>
            <p className="text-[13px] text-white/50 leading-relaxed whitespace-pre-line mb-5">
              You edited this plan after the host session ended. Rejoining will use the host&apos;s current shared state.
              {"\n\n"}
              Choose what to do with your local changes first.
            </p>
            <div className="rounded-[18px] border border-white/[0.06] bg-white/[0.025] px-4 py-3.5 mb-5">
              <div className="text-[11px] uppercase tracking-[0.12em] text-white/28 font-mono">Room</div>
              <div className="mt-1 text-[13px] font-medium text-white/78">{collab.rejoinPrompt.fork.roomId}</div>
              <div className="mt-2 text-[11px] text-white/34">Shared plan: {collab.rejoinPrompt.fork.planTitle}</div>
            </div>
            <div className="flex flex-col gap-2">
              <Button
                variant="accent"
                size="md"
                onClick={() => void collab.handleResolveForkAndJoin("discard")}
                disabled={collab.collabBusy}
                className="w-full"
              >
                Sync To Host
              </Button>
              <Button
                variant="secondary"
                size="md"
                onClick={() => void collab.handleResolveForkAndJoin("duplicate")}
                disabled={collab.collabBusy}
                className="w-full"
              >
                Duplicate Local Copy, Then Sync
              </Button>
              <Button variant="ghost" size="md" onClick={collab.dismissRejoinPrompt} disabled={collab.collabBusy} className="w-full">
                Cancel
              </Button>
            </div>
          </Sheet>
        </div>
      )}

      {dialog && (
        <div
          className="fixed inset-0 fp-scrim z-[1200] flex items-center justify-center animate-modal-overlay"
          onClick={() => setDialog(null)}
        >
          <Sheet
            className="relative w-[380px] flex flex-col animate-modal-in rounded-[22px] overflow-hidden p-6 text-center"
            onClick={(e) => e.stopPropagation()}
          >
            <h1 className="text-[16px] font-semibold text-fp-text mb-3">{dialog.title}</h1>
            <p className="text-[13px] text-white/50 leading-relaxed whitespace-pre-line mb-5">{dialog.message}</p>
            <Button variant="secondary" size="md" onClick={() => setDialog(null)} className="w-full">
              OK
            </Button>
          </Sheet>
        </div>
      )}

      {runFlow.element}


      {chats.quitPrompt !== null && (
        <ConfirmDialog
          title={chats.quitPrompt === 1 ? "A terminal is still running" : `${chats.quitPrompt} terminals are still running`}
          onCancel={chats.dismissQuitPrompt}
          actions={[
            {
              label: "Quit and stop them",
              variant: "danger",
              onClick: () => {
                chats.dismissQuitPrompt();
                void api.quitApp();
              },
            },
            {
              label: "Show terminals",
              onClick: () => {
                chats.dismissQuitPrompt();
                setTerminalOpen(true);
              },
            },
          ]}
        >
          Quitting stops them. Cards that were running go back to not started; files the agents already changed stay
          as they are.
        </ConfirmDialog>
      )}

      {/* Bottom-right stack: the update offer, with any toast above it. */}
      <div className="pointer-events-none fixed bottom-4 right-4 z-[1100] flex flex-col items-end gap-2">
      {toast && (
        <Sheet
          role={toast.error ? "alert" : "status"}
          className="animate-toast pointer-events-auto flex w-[320px] items-start gap-2.5 rounded-[14px] py-3 pl-3.5 pr-3"
        >
          <span className={`mt-[5px] h-2 w-2 shrink-0 rounded-full ${toast.error ? "bg-[#ff6b61]" : "bg-[#30d158]"}`} aria-hidden />
          <div className="min-w-0 flex-1">
            <div className={`text-[12.5px] font-semibold leading-snug ${toast.error ? "text-[#ff8a80]" : "text-white/92"}`}>{toast.text}</div>
            {toast.file && (
              <div
                className={`mt-0.5 line-clamp-3 break-words text-[11.5px] leading-snug text-white/50 ${/\s/.test(toast.file) ? "" : "font-mono text-[11px]"}`}
                title={toast.file}
              >
                {toast.file}
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={() => setToast(null)}
            aria-label="Dismiss"
            className="-mr-0.5 -mt-0.5 grid h-5 w-5 shrink-0 cursor-pointer place-items-center rounded-full border-none bg-transparent p-0 text-white/35 transition-colors hover:bg-white/[0.08] hover:text-white/80"
          >
            <X size={11} weight="bold" />
          </button>
        </Sheet>
      )}
      <UpdateNotice />
      </div>
    </div>
  );
}
