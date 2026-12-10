import { ChatCircleDots, CheckCircle, Folders, Lightning, PencilSimple } from "@phosphor-icons/react";
import { TC } from "../../lib/theme";

const ICONS: Record<string, typeof ChatCircleDots> = {
  research: ChatCircleDots,
  planning: Folders,
  create: Lightning,
  edit: PencilSimple,
  test: CheckCircle,
};

/**
 * The card type, as five equal tiles. Unpicked tiles stay neutral and
 * readable (only the icon carries its colour); the picked one takes its
 * type's tint. Used both when creating and when editing a card.
 */
export default function TypePicker({ value, onChange }: { value: string; onChange: (type: string) => void }) {
  return (
    <div className="grid grid-cols-5 gap-1.5" role="radiogroup" aria-label="Card type">
      {Object.entries(TC).map(([key, type]) => {
        const selected = value === key;
        const Icon = ICONS[key] ?? Lightning;
        return (
          <button
            key={key}
            type="button"
            role="radio"
            aria-checked={selected}
            onClick={() => onChange(key)}
            className={`flex h-[54px] min-w-0 flex-col items-center justify-center gap-1.5 rounded-[12px] border px-1 text-[11.5px] font-medium outline-none transition-[background,border-color,color] duration-150 focus-visible:ring-2 focus-visible:ring-[#3291ff]/70 ${
              selected ? "text-white" : "border-white/[0.07] bg-white/[0.03] text-white/60 hover:border-white/[0.12] hover:bg-white/[0.06] hover:text-white/90"
            }`}
            style={selected ? { background: `${type.c}26`, borderColor: `${type.c}8c` } : undefined}
          >
            <Icon size={16} weight={selected ? "fill" : "regular"} style={{ color: type.c, opacity: selected ? 1 : 0.8 }} />
            <span className="max-w-full truncate">{type.l}</span>
          </button>
        );
      })}
    </div>
  );
}
