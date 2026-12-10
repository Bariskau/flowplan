/**
 * Card references in an agent chat. Clicking a card while a chat is open
 * pastes `[card: <title> · <card_id>]` into the agent's input, as if the
 * user had pasted it: it joins the draft and is not sent. The agent reads
 * the card with the flowplan `get_card` tool.
 *
 * The text stays plain in the terminal, so it works the same in every CLI.
 * A layer over the terminal draws a chip on each reference this session
 * pasted, and Backspace right after one erases it whole.
 */
import type { Terminal } from "@xterm/xterm";

const REF = /\[card: [^\]\n]{1,80} · (card-[A-Za-z0-9_-]{1,64})\]/g;

/** The reference text for a card. Brackets and line breaks in the title would break it. */
export function cardReference(card: { id: string; title: string }) {
  const title = card.title.replace(/[[\]\r\n\t]/g, " ").replace(/\s+/g, " ").trim().slice(0, 60) || "Untitled";
  return `[card: ${title} · ${card.id}]`;
}

/** What to write to paste text into a program: control characters removed, bracketed when the program asked for it. */
export function pasteData(term: Terminal, text: string) {
  // eslint-disable-next-line no-control-regex
  const clean = text.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "");
  return term.modes.bracketedPasteMode ? `\x1b[200~${clean}\x1b[201~` : clean;
}

/** How many characters Backspace should erase: a whole known reference (and the space after it) right before the cursor, else 1. */
export function eraseLength(term: Terminal, known: Set<string>) {
  const buffer = term.buffer.active;
  const line = buffer.getLine(buffer.baseY + buffer.cursorY);
  if (!line) return 1;
  const before = line.translateToString(false, 0, buffer.cursorX);
  const match = /(\[card: [^\]\n]{1,80} · card-[A-Za-z0-9_-]{1,64}\]) ?$/.exec(before);
  if (!match || !known.has(match[1])) return 1;
  return match[0].length;
}

/** Draws a chip over every known reference on screen. Returns a function that removes the layer. */
export function attachChips(term: Terminal, host: HTMLElement, known: Set<string>) {
  const layer = document.createElement("div");
  layer.className = "fp-ref-layer";
  let key = "";

  const draw = () => {
    const screen = host.querySelector<HTMLElement>(".xterm-screen");
    if (!screen || !known.size) {
      if (key) {
        layer.replaceChildren();
        key = "";
      }
      return;
    }
    if (layer.parentElement !== screen) screen.appendChild(layer);
    const cellWidth = screen.clientWidth / term.cols;
    const cellHeight = screen.clientHeight / term.rows;
    const buffer = term.buffer.active;
    const boxes: string[] = [];
    for (let row = 0; row < term.rows; row += 1) {
      const text = buffer.getLine(buffer.viewportY + row)?.translateToString(false) ?? "";
      if (!text.includes("[card: ")) continue;
      for (const match of text.matchAll(REF)) {
        if (!known.has(match[0])) continue;
        boxes.push(`${row}:${match.index}:${match[0].length}`);
      }
    }
    const next = `${cellWidth.toFixed(2)}|${cellHeight.toFixed(2)}|${boxes.join(",")}`;
    if (next === key) return;
    key = next;
    layer.replaceChildren(
      ...boxes.map((box) => {
        const [row, column, length] = box.split(":").map(Number);
        const chip = document.createElement("span");
        chip.className = "fp-ref-chip";
        chip.style.left = `${column * cellWidth - 2}px`;
        chip.style.top = `${row * cellHeight}px`;
        chip.style.width = `${length * cellWidth + 4}px`;
        chip.style.height = `${cellHeight}px`;
        return chip;
      }),
    );
  };

  let frame = 0;
  const schedule = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(draw);
  };
  const subscriptions = [term.onRender(schedule), term.onScroll(schedule), term.onResize(schedule)];
  return {
    redraw: schedule,
    dispose: () => {
      cancelAnimationFrame(frame);
      subscriptions.forEach((subscription) => subscription.dispose());
      layer.remove();
    },
  };
}
