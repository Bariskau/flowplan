import { useState } from "react";
import { ChatCircleText, FolderOpen, Plus } from "@phosphor-icons/react";
import type { CliTool, Project } from "../types";
import Select from "./ui/Select";
import ProviderLogo from "./ui/ProviderLogo";

const AGENT_LABEL: Record<CliTool, string> = { claude: "Claude Code", codex: "Codex", agy: "Antigravity" };

/**
 * What the canvas shows with no plan open: start planning with an agent in
 * a project, or make a plan by hand.
 */
export default function EmptyStart({
  connected,
  desktop,
  projects,
  defaultAgent,
  onPlanWithAgent,
  onChooseFolder,
  onNewPlan,
}: {
  connected: boolean;
  desktop: boolean;
  projects: Project[];
  defaultAgent: CliTool;
  onPlanWithAgent: (projectId: string) => void;
  onChooseFolder: () => void;
  onNewPlan: (projectId: string | null) => void;
}) {
  const recent = [...projects].sort((a, b) => b.lastOpenedAt - a.lastOpenedAt);
  const [projectId, setProjectId] = useState(recent[0]?.id ?? "");
  const chosen = recent.find((project) => project.id === projectId) ?? recent[0];

  if (!connected) {
    return <div className="flex h-full items-center justify-center text-[13px] text-white/40">Waiting for the MCP server…</div>;
  }

  return (
    <div className="flex h-full items-center justify-center px-6">
      <div className="w-full max-w-[420px] text-center">
        <div className="mx-auto mb-4 grid h-12 w-12 place-items-center rounded-[14px] bg-[#b69cff]/12 text-[#cdb8ff] shadow-[inset_0_0_0_1px_rgba(182,156,255,0.22)]">
          <ChatCircleText size={22} weight="fill" />
        </div>
        <h2 className="m-0 text-[17px] font-semibold tracking-[-0.015em] text-white/95">Plan your next change</h2>
        <p className="mx-auto mb-5 mt-1.5 max-w-[340px] text-[13px] leading-relaxed text-white/50">
          Tell an agent what you want to build. It reads the code and lays the work out as cards here, for you to review before
          anything runs.
        </p>

        {desktop && chosen ? (
          <div className="flex flex-col gap-2 rounded-[16px] bg-white/[0.035] p-3 text-left shadow-[inset_0_0_0_1px_rgba(255,255,255,0.06)]">
            <label className="px-0.5 text-[11px] font-medium text-white/45">Project</label>
            <Select
              aria-label="Project"
              value={chosen.id}
              onChange={setProjectId}
              options={recent.map((project) => ({ value: project.id, label: project.name, description: project.path }))}
            />
            <button
              type="button"
              onClick={() => onPlanWithAgent(chosen.id)}
              className="mt-1 flex h-9 items-center justify-center gap-2 rounded-[10px] border-none bg-[#8b6cff] text-[13px] font-semibold text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.18)] transition-colors hover:bg-[#9a7dff]"
            >
              <ProviderLogo tool={defaultAgent} size={14} />
              Plan with {AGENT_LABEL[defaultAgent]}
            </button>
          </div>
        ) : desktop ? (
          <button
            type="button"
            onClick={onChooseFolder}
            className="mx-auto flex h-9 items-center justify-center gap-2 rounded-[10px] border-none bg-[#8b6cff] px-4 text-[13px] font-semibold text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.18)] transition-colors hover:bg-[#9a7dff]"
          >
            <FolderOpen size={15} weight="fill" />
            Choose a project folder
          </button>
        ) : null}

        <div className="mt-3 flex items-center justify-center gap-3 text-[12px]">
          {desktop && chosen && (
            <button type="button" onClick={onChooseFolder} className="border-none bg-transparent p-0 text-white/45 hover:text-white/80">
              Another folder…
            </button>
          )}
          <button
            type="button"
            onClick={() => onNewPlan(chosen?.id ?? null)}
            className="inline-flex items-center gap-1 border-none bg-transparent p-0 text-white/45 hover:text-white/80"
          >
            <Plus size={11} weight="bold" /> Make a plan by hand
          </button>
        </div>
      </div>
    </div>
  );
}
