import { useCallback, useEffect, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import type { CliTool, Plan } from "../types";
import * as api from "../lib/api";
import { terminals } from "../lib/terminals";
import { getDefaultAgent } from "../lib/defaultAgent";
import { cardReference } from "../lib/cardRefs";
import { TOOL_LABEL } from "../components/TerminalPanel";

type FeedbackKind = "question" | "directive" | "issue";

/**
 * Agent chats and card sessions in the terminal panel: starting a plan's or a
 * project's chat, sending cards and feedback to it, binding a plan an agent
 * created to its chat, retiring settled card sessions, restoring sessions
 * after a reload, and asking before quitting with sessions still running.
 */
export function useAgentChats({
  plans,
  plansRef,
  activePlanIdRef,
  setActivePlanId,
  setSelectedCardId,
  openTerminal,
  chooseProjectFolder,
  showToast,
}: {
  plans: Plan[];
  plansRef: MutableRefObject<Plan[]>;
  activePlanIdRef: MutableRefObject<string | null>;
  setActivePlanId: Dispatch<SetStateAction<string | null>>;
  setSelectedCardId: Dispatch<SetStateAction<string | null>>;
  openTerminal: () => void;
  chooseProjectFolder: (title?: string, startDir?: string) => Promise<string | null>;
  showToast: (text: string, file: string, error?: boolean) => void;
}) {
  const [quitPrompt, setQuitPrompt] = useState<number | null>(null);

  // An empty chat with an agent about one plan; cards clicked while it is
  // open are pasted into it as references.
  const openPlanChat = useCallback(
    async (planId: string, tool: CliTool) => {
      openTerminal();
      // One chat per plan: bring back the one that is open.
      const existing = terminals.chatForPlan(planId);
      if (existing && existing.info.tool !== tool) {
        terminals.setActive(existing.info.id);
        showToast("This plan already has a chat", `Its ${TOOL_LABEL[existing.info.tool]} chat is open. Stop it to start another.`);
        return;
      }
      try {
        await terminals.openChat(planId, tool);
      } catch (error) {
        showToast(`Could not start ${TOOL_LABEL[tool]}`, error instanceof Error ? error.message : String(error), true);
      }
    },
    [openTerminal, showToast],
  );

  // A card goes to its own session while it runs, otherwise to the plan's
  // chat; with no chat open, one starts and gets the card once it is up.
  const handleSendToChat = useCallback(
    async (cardId: string) => {
      const planId = activePlanIdRef.current;
      const steps = plansRef.current.find((candidate) => candidate.id === planId)?.steps ?? [];
      const card = steps.find((step) => step.id === cardId);
      if (!planId || !card) return;
      openTerminal();
      let chat = terminals.chatTarget(planId, cardId);
      if (!chat) {
        try {
          chat = await terminals.openChat(planId, getDefaultAgent());
        } catch (error) {
          showToast("Could not start the chat", error instanceof Error ? error.message : String(error), true);
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 2500));
      }
      terminals.setActive(chat.info.id);
      terminals.addCardReference(chat.info.id, card, steps.map((step) => step.id));
    },
    [activePlanIdRef, openTerminal, plansRef, showToast],
  );

  // A chat in a project with no plan yet: the agent plans the work, and the
  // plan it creates opens here with the chat linked to it.
  const startProjectChat = useCallback(
    async (projectId: string, tool: CliTool, message?: string) => {
      openTerminal();
      try {
        await terminals.openProjectChat(projectId, tool, message);
      } catch (error) {
        showToast(`Could not start ${TOOL_LABEL[tool]}`, error instanceof Error ? error.message : String(error), true);
      }
    },
    [openTerminal, showToast],
  );

  const handlePlanWithAgent = useCallback(
    async (projectId?: string | null, tool: CliTool = getDefaultAgent(), message?: string) => {
      // undefined: the open plan's project; null: ask for a folder.
      const fromPlan =
        projectId === undefined ? plansRef.current.find((candidate) => candidate.id === activePlanIdRef.current)?.projectId : null;
      const target = projectId || fromPlan || (await chooseProjectFolder("Choose the project to plan in"));
      if (target) await startProjectChat(target, tool, message);
    },
    [activePlanIdRef, chooseProjectFolder, plansRef, startProjectChat],
  );

  const knownPlanIdsRef = useRef<Set<string> | null>(null);
  useEffect(() => {
    const known = knownPlanIdsRef.current;
    knownPlanIdsRef.current = new Set(plans.map((candidate) => candidate.id));
    if (!known) return;
    for (const created of plans.filter((candidate) => !known.has(candidate.id))) {
      const chat = terminals.projectChat(created.projectId);
      // Only the chat that made the plan takes it: a plan an outside agent
      // creates in the same folder stays its own. Antigravity carries no
      // session token, so its chat is matched by folder alone.
      if (!chat || (created.createdBy ? created.createdBy !== chat.info.id : chat.info.tool !== "agy")) continue;
      setActivePlanId(created.id);
      setSelectedCardId(null);
      terminals
        .bindPlan(chat.info.id, created.id, created.title)
        .then(() => showToast("Plan created", `${created.title}: the chat is now this plan's chat.`))
        .catch(() => {});
    }
  }, [plans, setActivePlanId, setSelectedCardId, showToast]);

  // Feedback typed on a card, sent to the plan's chat as a message.
  const handleAskChat = useCallback(
    (cardId: string, type: FeedbackKind, text: string, onFailed?: () => void) => {
      const planId = activePlanIdRef.current;
      const card = plansRef.current.find((candidate) => candidate.id === planId)?.steps.find((step) => step.id === cardId);
      if (!planId || !card) return;
      const lead = type === "question" ? "A question about" : type === "directive" ? "An instruction for" : "An issue with";
      openTerminal();
      terminals
        .ask(
          planId,
          getDefaultAgent(),
          `${lead} ${cardReference(card, plansRef.current.find((candidate) => candidate.id === planId)?.steps.map((step) => step.id))}: ${text}`,
          cardId,
        )
        .catch((error) => {
          onFailed?.();
          showToast(
            "Saved as a note instead",
            `The agent could not be reached: ${error instanceof Error ? error.message : String(error)}`,
            true,
          );
        });
    },
    [activePlanIdRef, openTerminal, plansRef, showToast],
  );

  // A card's session ends on its own once the card is settled and nobody is
  // looking at it, so finished runs don't pile up as live agents.
  const settledSinceRef = useRef(new Map<string, number>());
  useEffect(() => {
    const timer = window.setInterval(() => {
      const now = Date.now();
      for (const entry of terminals.list()) {
        const { cardId, planId, id, exitCode } = entry.info;
        if (!cardId) continue;
        const status = plansRef.current.find((candidate) => candidate.id === planId)?.steps.find((step) => step.id === cardId)?.run?.status;
        const settled = exitCode != null || (status !== undefined && status !== "running");
        if (!settled) {
          settledSinceRef.current.delete(id);
          continue;
        }
        const since = settledSinceRef.current.get(id) ?? now;
        settledSinceRef.current.set(id, since);
        if (terminals.active !== id && now - since > 20_000) {
          settledSinceRef.current.delete(id);
          void terminals.retire(id);
        }
      }
    }, 5000);
    return () => window.clearInterval(timer);
  }, [plansRef]);

  // Terminals that kept running while the window reloaded.
  useEffect(() => {
    if (!api.isDesktop()) return;
    void terminals.restore().then(() => {
      if (terminals.runningCount() > 0) openTerminal();
    });
  }, [openTerminal]);

  // Quitting with agents still running asks first.
  useEffect(() => {
    if (!api.isDesktop()) return;
    let stop: (() => void) | null = null;
    let cancelled = false;
    void import("@tauri-apps/api/event").then(({ listen }) =>
      listen<number>("confirm-quit", (event) => setQuitPrompt(event.payload)).then((unlisten) => {
        if (cancelled) unlisten();
        else stop = unlisten;
      }),
    );
    return () => {
      cancelled = true;
      stop?.();
    };
  }, []);

  const dismissQuitPrompt = useCallback(() => setQuitPrompt(null), []);

  return {
    openPlanChat,
    handleSendToChat,
    handlePlanWithAgent,
    handleAskChat,
    quitPrompt,
    dismissQuitPrompt,
  };
}
