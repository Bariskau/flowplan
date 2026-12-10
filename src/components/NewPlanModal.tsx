import { useState } from "react";
import Modal, { Field } from "./ui/Modal";
import { Plus, FolderOpen } from "@phosphor-icons/react";
import * as api from "../lib/api";
import type { Plan, Project } from "../types";
import useEscapeClose from "../hooks/useEscapeClose";
import Button from "./ui/Button";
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
    <Modal
      title="New plan"
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" size="md" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="accent" size="md" icon={<Plus size={13} weight="bold" />} onClick={submit} disabled={!title.trim() || saving} loading={saving}>
            {saving ? "Creating…" : "Create plan"}
          </Button>
        </>
      }
    >
      <form
        className="flex flex-col gap-5"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <Field label="Title">
          <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="What is this plan for?" autoFocus className="fp-input" />
        </Field>

        <Field
          label="Project folder"
          hint={selectedProject ? <span className="font-mono">{selectedProject.path}</span> : "Agents work in this folder. You can choose it later."}
        >
          <div className="flex items-center gap-2">
            <div className="min-w-0 flex-1">
              <Select
                aria-label="Project folder"
                value={projectId}
                onChange={setProjectId}
                options={[
                  { value: "", label: "No folder yet" },
                  ...projects.map((project) => ({ value: project.id, label: project.name, description: project.path })),
                ]}
              />
            </div>
            <Button type="button" variant="secondary" size="lg" icon={<FolderOpen size={14} />} onClick={chooseFolder} loading={choosing}>
              Choose…
            </Button>
          </div>
        </Field>

        <Field label="Description">
          <textarea
            value={desc}
            onChange={(e) => setDesc(e.target.value)}
            placeholder="Optional"
            rows={3}
            className="fp-input resize-none leading-[1.6]"
          />
        </Field>
      </form>
    </Modal>
  );
}
