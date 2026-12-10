import { useLayoutEffect, useRef, useState } from "react";
import { CaretDown } from "@phosphor-icons/react";
import { Md } from "../../lib/markdown";

/**
 * Markdown cut to a few lines with a fade, and a "Show more" that opens the
 * rest in place. The toggle appears only when the text is really cut.
 */
export default function ClampedMarkdown({
  text,
  lines = 4,
  fontSize = 12.5,
  color = "rgba(255,255,255,0.68)",
  lineHeight = 1.6,
}: {
  text: string;
  lines?: number;
  fontSize?: number;
  color?: string;
  lineHeight?: number;
}) {
  const [open, setOpen] = useState(false);
  const [overflows, setOverflows] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);
  const limit = Math.round(lines * fontSize * lineHeight + 6);

  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    const measure = () => setOverflows(body.scrollHeight > limit + 2);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(body);
    return () => observer.disconnect();
  }, [text, limit]);

  const clamped = overflows && !open;
  return (
    <div>
      <div
        ref={bodyRef}
        className="relative overflow-hidden break-words [&_p:first-child]:!mt-0"
        style={{
          maxHeight: clamped ? limit : undefined,
          maskImage: clamped ? "linear-gradient(to bottom, #000 55%, transparent)" : undefined,
          WebkitMaskImage: clamped ? "linear-gradient(to bottom, #000 55%, transparent)" : undefined,
        }}
      >
        <Md text={text} fontSize={fontSize} color={color} lineHeight={lineHeight} />
      </div>
      {overflows && (
        <button
          type="button"
          onClick={() => setOpen((value) => !value)}
          aria-expanded={open}
          className="mt-1 inline-flex items-center gap-1 border-none bg-transparent p-0 text-[11.5px] font-medium text-[#9cc7ff] hover:text-[#c3dcff]"
        >
          {open ? "Show less" : "Show more"}
          <CaretDown size={10} weight="bold" className={`transition-transform ${open ? "rotate-180" : ""}`} />
        </button>
      )}
    </div>
  );
}
