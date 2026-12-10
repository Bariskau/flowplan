import { useCallback, useEffect, useMemo, useState, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import type { Plan, Project, ProjectHealth } from "../types";
import * as api from "../lib/api";
import { withLocalProjects } from "../lib/planSignature";

/**
 * Project folders: the list, whether each folder still exists, and the
 * actions on them (open, move a plan, relink, rename, remove, reveal).
 */
export function useProjects({
  activeProjectId,
  plansRef,
  setPlans,
  setActivePlanId,
  onNewPlan,
  showToast,
}: {
  /** The project of the plan on screen: listed first in the sidebar. */
  activeProjectId: string | null;
  plansRef: MutableRefObject<Plan[]>;
  setPlans: Dispatch<SetStateAction<Plan[]>>;
  setActivePlanId: Dispatch<SetStateAction<string | null>>;
  onNewPlan: (projectId?: string | null) => void;
  showToast: (text: string, file: string, error?: boolean) => void;
}) {
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectHealth, setProjectHealth] = useState<Record<string, ProjectHealth>>({});

  const refreshProjectHealth = useCallback(async () => {
    try {
      const next = await api.checkProjects();
      setProjectHealth((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
    } catch {}
  }, []);

  // Folders can be moved or deleted while the app runs: re-check whenever
  // the project list changes and when the window regains focus.
  useEffect(() => {
    void refreshProjectHealth();
  }, [projects, refreshProjectHealth]);
  useEffect(() => {
    const onFocus = () => void refreshProjectHealth();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [refreshProjectHealth]);

  // Remember which project is in use, so the sidebar lists it first.
  useEffect(() => {
    if (activeProjectId) void api.touchProject(activeProjectId).catch(() => {});
  }, [activeProjectId]);

  const runProjectAction = useCallback(
    async (label: string, action: () => Promise<unknown>) => {
      try {
        await action();
        const s = await api.fetchState();
        setProjects(s.projects ?? []);
        setPlans((prev) =>
          prev.map((candidate) => {
            const fresh = s.plans.find((p) => p.id === candidate.id);
            return fresh ? withLocalProjects(candidate, fresh) : candidate;
          }),
        );
        void refreshProjectHealth();
        return true;
      } catch (error) {
        showToast(label, error instanceof Error ? error.message : String(error), true);
        return false;
      }
    },
    [refreshProjectHealth, setPlans, showToast],
  );

  /** Asks for a folder and returns its project id, or null if cancelled. */
  const chooseProjectFolder = useCallback(
    async (title?: string, startDir?: string): Promise<string | null> => {
      try {
        const path = await api.pickProjectFolder(title, startDir);
        if (!path) return null;
        const project = await api.addProject(path);
        setProjects((prev) => (prev.some((p) => p.id === project.id) ? prev : [...prev, project]));
        return project.id;
      } catch (error) {
        showToast("Could not open folder", error instanceof Error ? error.message : String(error), true);
        return null;
      }
    },
    [showToast],
  );

  const handleOpenProject = useCallback(async () => {
    const projectId = await chooseProjectFolder("Open project folder");
    if (!projectId) return;
    void refreshProjectHealth();
    const existing = plansRef.current.find((candidate) => candidate.projectId === projectId);
    if (existing) {
      setActivePlanId(existing.id);
    } else {
      onNewPlan(projectId);
    }
  }, [chooseProjectFolder, onNewPlan, plansRef, refreshProjectHealth, setActivePlanId]);

  const handleMovePlanToProject = useCallback(
    async (planId: string, projectId: string | null) => {
      const ok = await runProjectAction("Could not move plan", () => api.setPlanProject(planId, projectId));
      if (ok) {
        const name = projectId ? projects.find((p) => p.id === projectId)?.name ?? "project" : "Unassigned";
        showToast("Plan moved", name);
      }
    },
    [projects, runProjectAction, showToast],
  );

  const handleMovePlanToNewFolder = useCallback(
    async (planId: string) => {
      const projectId = await chooseProjectFolder("Choose the plan's project folder");
      if (projectId) await handleMovePlanToProject(planId, projectId);
    },
    [chooseProjectFolder, handleMovePlanToProject],
  );

  const handleRelinkProject = useCallback(
    async (projectId: string) => {
      const project = projects.find((candidate) => candidate.id === projectId);
      const parent = project?.path.split("/").slice(0, -1).join("/") || undefined;
      const path = await api.pickProjectFolder(`Find the folder for “${project?.name ?? "project"}”`, parent).catch(() => null);
      if (!path) return;
      const ok = await runProjectAction("Could not relink folder", () => api.relinkProject(projectId, path));
      if (ok) showToast("Folder relinked", path);
    },
    [projects, runProjectAction, showToast],
  );

  const handleRenameProject = useCallback(
    (projectId: string, name: string) => runProjectAction("Could not rename project", () => api.renameProject(projectId, name)),
    [runProjectAction],
  );

  const handleRemoveProject = useCallback(
    async (projectId: string) => {
      const project = projects.find((candidate) => candidate.id === projectId);
      const ok = await runProjectAction("Could not remove project", () => api.removeProject(projectId));
      if (ok) showToast("Project removed", `${project?.name ?? "Its"} plans are now unassigned. No files were touched.`);
    },
    [projects, runProjectAction, showToast],
  );

  const handleRevealProject = useCallback(
    (projectId: string) => {
      api.revealProject(projectId).catch((error) => showToast("Could not open folder", String(error), true));
    },
    [showToast],
  );

  const projectNames = useMemo(
    () => Object.fromEntries(projects.map((project) => [project.id, project.name])),
    [projects],
  );

  return {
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
  };
}
