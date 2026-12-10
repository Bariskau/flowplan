import { useState } from "react";
import { GlassSurface } from "./ui/GlassPanel";
import { X, Plus, FolderOpen } from "@phosphor-icons/react";
import * as api from "../lib/api";
import type { Plan, Project } from "../types";
import useEscapeClose from "../hooks/useEscapeClose";
import Button from "./ui/Button";
import IconButton from "./ui/IconButton";
import Select from "./ui/Select";

interface NewPlanModalProps {
  projects: Project[];
  defaultProjectId?: string | null;
  /** Opens the folder picker; resolves to the new project's id or null. */
  onChooseFolder: () => Promise<string | null>;
  actorId?: string;
  actorAvatarSeed?: string;
  onClose: () => void;
  onCreated: (plan: Plan) => void;
}

export default function NewPlanModal({
  projects,
  defaultProjectId = null,
  onChooseFolder,
  actorId,
  actorAvatarSeed,
  onClose,
  onCreated,
}: NewPlanModalProps) {
  const [title, setTitle] = useState("");
  const [projectId, setProjectId] = useState<string>(defaultProjectId ?? "");
  const [choosing, setChoosing] = useState(false);
  const selectedProject = projects.find((project) => project.id === projectId) ?? null;

  const chooseFolder = async () => {
    setChoosing(true);
    try {
      const next = await onChooseFolder();
      if (next) setProjectId(next);
    } finally {
      setChoosing(false);
    }
  };
  const [desc, setDesc] = useState("");
  const [saving, setSaving] = useState(false);

  useEscapeClose(onClose);

  const submit = async () => {
    if (!title.trim() || saving) return;
    setSaving(true);
    try {
      const result = await api.createPlan(
        title.trim(),
        "",
        desc.trim(),
        undefined,
        actorId,
        actorAvatarSeed,
        projectId || null,
      );
      onCreated({
        id: result.id,
        title: title.trim(),
        icon: "",
        description: desc.trim(),
        steps: [],
        createdAt: Date.now(),
        pinned: false,
        projectId: projectId || null,
      });
    } catch {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 fp-scrim z-[1000] flex items-center justify-center animate-modal-overlay"
      onClick={onClose}
    >
      <GlassSurface
        className="relative w-[400px] max-h-[80vh] flex flex-col animate-modal-in rounded-[22px] overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Close button — absolute top-right */}
        <IconButton
          variant="ghost"
          size="sm"
          icon={<X size={14} />}
          label="Close"
          onClick={onClose}
          className="absolute right-3 top-3 z-10"
        />

        {/* Header — sticky */}
        <div className="px-6 pt-6 pb-4 shrink-0">
          <h1 className="text-[16px] font-semibold text-fp-text tracking-[-0.02em] pr-8">New Plan</h1>
        </div>

        {/* Scrollable body */}
        <div className="flex-1 overflow-y-auto px-6 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          <div className="flex flex-col gap-4">
            {/* Title */}
            <div>
              <label className="fp-label">Title</label>
              <input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Plan title"
                autoFocus
                onKeyDown={(e) => {
                  if (e.key === "Enter") submit();
                }}
                className="fp-input"
              />
            </div>

            {/* Project */}
            <div>
              <label className="fp-label">Project</label>
              <div className="flex items-center gap-2">
                <Select
                  aria-label="Project"
                  className="flex-1"
                  value={projectId}
                  onChange={setProjectId}
                  options={[
                    { value: "", label: "No project yet" },
                    ...projects.map((project) => ({ value: project.id, label: project.name, description: project.path })),
                  ]}
                />
                <Button
                  variant="ghost"
                  size="md"
                  icon={<FolderOpen size={13} />}
                  onClick={chooseFolder}
                  loading={choosing}
                >
                  Choose…
                </Button>
              </div>
              <div className="mt-1.5 text-[11px] text-fp-dim font-mono overflow-hidden text-ellipsis whitespace-nowrap">
                {selectedProject
                  ? selectedProject.path
                  : "Agents run in the project folder. You can choose it later."}
              </div>
            </div>

            {/* Description */}
            <div>
              <label className="fp-label">Description</label>
              <textarea
                value={desc}
                onChange={(e) => setDesc(e.target.value)}
                placeholder="Brief description (optional)"
                rows={3}
                className="fp-input resize-none leading-[1.6] text-[12px]"
              />
            </div>
          </div>
        </div>

        {/* Footer — sticky */}
        <div className="px-6 pt-4 pb-6 shrink-0 flex flex-col gap-2">
          <Button
            variant="glassy"
            size="md"
            icon={<Plus size={13} weight="bold" />}
            onClick={submit}
            disabled={!title.trim() || saving}
            loading={saving}
            className="w-full"
          >
            {saving ? "Creating..." : "Create"}
          </Button>
          <Button variant="ghost" size="md" onClick={onClose} className="w-full">
            Cancel
          </Button>
        </div>
      </GlassSurface>
    </div>
  );
}
