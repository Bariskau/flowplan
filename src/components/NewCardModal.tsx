import React, { useState } from "react";
import Modal, { Field } from "./ui/Modal";
import { Plus, ChatCircleDots, Folders, Lightning, PencilSimple, CheckCircle } from "@phosphor-icons/react";
import { TC } from "../lib/theme";
import * as api from "../lib/api";
import type { Card, Project } from "../types";
import useEscapeClose from "../hooks/useEscapeClose";
import Button from "./ui/Button";
import SegmentedControl from "./ui/SegmentedControl";
import { Md } from "../lib/markdown";
import Select from "./ui/Select";

const TYPE_ICON: Record<string, React.ReactNode> = {
  research: <ChatCircleDots size={17} weight="regular" />,
  planning: <Folders size={17} weight="regular" />,
  create: <Lightning size={17} weight="regular" />,
  edit: <PencilSimple size={17} weight="regular" />,
  test: <CheckCircle size={17} weight="regular" />,
};

interface NewCardModalProps {
  planId: string;
  planProjectId?: string | null;
  projects?: Project[];
  existingCards: Card[];
  apiBase?: string;
  sessionId?: string;
  actorId?: string;
  actorAvatarSeed?: string;
  onClose: () => void;
  onCreated: (card: Card) => void;
}

export default function NewCardModal({
  planId,
  planProjectId = null,
  projects = [],
  existingCards,
  apiBase,
  sessionId,
  actorId,
  actorAvatarSeed,
  onClose,
  onCreated,
}: NewCardModalProps) {
  const [title, setTitle] = useState("");
  const [desc, setDesc] = useState("");
  const [cardType, setCardType] = useState("edit");
  const [projectId, setProjectId] = useState("");
  const otherProjects = projects.filter((project) => project.id !== planProjectId);
  const planProject = projects.find((project) => project.id === planProjectId) ?? null;
  const filesStr = "";
  const deps: string[] = [];
  const [saving, setSaving] = useState(false);
  const [descPreview, setDescPreview] = useState(false);

  useEscapeClose(onClose);

  const submit = async () => {
    if (!title.trim() || saving) return;
    setSaving(true);
    try {
      const files = filesStr
        .split("\n")
        .map((f) => f.trim())
        .filter(Boolean);
      const result = await api.addCard(planId, {
        title: title.trim(),
        description: desc.trim(),
        type: cardType,
        projectId: projectId || null,
        files,
        dependencies: deps,
      }, "rest", apiBase, sessionId, actorId, actorAvatarSeed);
      onCreated({
        id: result.id,
        title: title.trim(),
        description: desc.trim(),
        type: cardType as Card["type"],
        projectId: projectId || null,
        files,
        dependencies: deps,
        fileChanges: {},
        order: existingCards.length,
      });
    } catch {
      setSaving(false);
    }
  };

  return (
    <Modal
      title="New card"
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" size="md" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="accent"
            size="md"
            icon={<Plus size={13} weight="bold" />}
            onClick={submit}
            disabled={!title.trim() || saving}
            loading={saving}
          >
            {saving ? "Adding…" : "Add card"}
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
          <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="What should be done?" autoFocus className="fp-input" />
        </Field>

        <Field label="Type">
          <div className="grid grid-cols-5 gap-1.5" role="radiogroup" aria-label="Card type">
            {Object.entries(TC).map(([key, type]) => {
              const selected = cardType === key;
              return (
                <button
                  key={key}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => setCardType(key)}
                  className={`flex h-[58px] flex-col items-center justify-center gap-1.5 rounded-[12px] border text-[11.5px] font-medium transition-colors ${
                    selected ? "text-white" : "border-white/[0.07] bg-white/[0.03] text-white/55 hover:bg-white/[0.06] hover:text-white/85"
                  }`}
                  style={selected ? { background: `${type.c}24`, borderColor: `${type.c}80` } : undefined}
                >
                  <span style={{ color: type.c }}>{TYPE_ICON[key]}</span>
                  {type.l}
                </button>
              );
            })}
          </div>
        </Field>

        <Field
          label="Description"
          action={
            <SegmentedControl
              value={descPreview ? "preview" : "edit"}
              onChange={(value) => setDescPreview(value === "preview")}
              options={[
                { id: "edit", label: "Write" },
                { id: "preview", label: "Preview" },
              ]}
            />
          }
        >
          {descPreview ? (
            <div className="fp-input min-h-[112px] overflow-y-auto">
              {desc.trim() ? (
                <Md text={desc} fontSize={13} color="rgba(255,255,255,0.7)" lineHeight={1.7} />
              ) : (
                <span className="text-[12.5px] text-white/35">Nothing to preview</span>
              )}
            </div>
          ) : (
            <textarea
              value={desc}
              onChange={(e) => setDesc(e.target.value)}
              placeholder="Details for the agent. Markdown works."
              rows={5}
              className="fp-input resize-none leading-[1.6]"
            />
          )}
        </Field>

        {otherProjects.length > 0 && (
          <Field label="Runs in" hint="Pick another folder only for plans that span several repositories.">
            <Select
              aria-label="Runs in"
              value={projectId}
              onChange={setProjectId}
              options={[
                { value: "", label: planProject ? `${planProject.name} (plan's project)` : "Plan's project", description: planProject?.path },
                ...otherProjects.map((project) => ({ value: project.id, label: project.name, description: project.path })),
              ]}
            />
          </Field>
        )}
      </form>
    </Modal>
  );
}
