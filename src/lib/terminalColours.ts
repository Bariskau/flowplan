/**
 * Brings an agent's colours into FlowPlan's palette. Only colour codes
 * (SGR, `ESC[…m`) are rewritten: yellows and ambers, which the agents use
 * for modes, warnings and highlights, become FlowPlan's violet. Greens and
 * reds keep their meaning in diffs; text, cursor moves and everything else
 * pass through untouched. An escape split between two chunks waits for the
 * next one.
 */

const VIOLET: [number, number, number] = [182, 156, 255];
const PANEL: [number, number, number] = [31, 32, 37];

/** xterm's 256-colour table, for codes given as an index. */
function xterm256(index: number): [number, number, number] | null {
  if (index < 16) return null; // the theme decides these
  if (index < 232) {
    const value = index - 16;
    const level = (step: number) => (step === 0 ? 0 : 55 + step * 40);
    return [level(Math.floor(value / 36)), level(Math.floor(value / 6) % 6), level(value % 6)];
  }
  const grey = 8 + (index - 232) * 10;
  return [grey, grey, grey];
}

/** Hue in degrees, saturation and lightness in 0–1. */
function hsl([r, g, b]: [number, number, number]) {
  const [red, green, blue] = [r / 255, g / 255, b / 255];
  const max = Math.max(red, green, blue);
  const min = Math.min(red, green, blue);
  const lightness = (max + min) / 2;
  const delta = max - min;
  if (delta === 0) return { hue: 0, saturation: 0, lightness };
  const saturation = delta / (1 - Math.abs(2 * lightness - 1));
  let hue = max === red ? ((green - blue) / delta) % 6 : max === green ? (blue - red) / delta + 2 : (red - green) / delta + 4;
  hue *= 60;
  if (hue < 0) hue += 360;
  return { hue, saturation, lightness };
}

function isYellow(rgb: [number, number, number]) {
  const { hue, saturation, lightness } = hsl(rgb);
  return saturation > 0.35 && lightness > 0.25 && lightness < 0.9 && hue >= 30 && hue <= 72;
}

function mix(a: [number, number, number], b: [number, number, number], amount: number) {
  return a.map((channel, index) => Math.round(channel * amount + b[index] * (1 - amount))) as [number, number, number];
}

/** Rewrites one SGR parameter list. */
function convertParams(params: string) {
  const parts = params.split(";");
  const out: string[] = [];
  for (let index = 0; index < parts.length; index += 1) {
    const code = parts[index];
    if ((code === "38" || code === "48") && (parts[index + 1] === "2" || parts[index + 1] === "5")) {
      const background = code === "48";
      let rgb: [number, number, number] | null = null;
      let consumed = 0;
      if (parts[index + 1] === "2") {
        rgb = [Number(parts[index + 2]), Number(parts[index + 3]), Number(parts[index + 4])];
        consumed = 4;
      } else {
        rgb = xterm256(Number(parts[index + 2]));
        consumed = 2;
      }
      if (rgb && rgb.every(Number.isFinite) && isYellow(rgb)) {
        const next = background ? mix(VIOLET, PANEL, 0.22) : VIOLET;
        out.push(code, "2", ...next.map(String));
      } else {
        out.push(...parts.slice(index, index + consumed + 1));
      }
      index += consumed;
      continue;
    }
    out.push(code);
  }
  return out.join(";");
}

// eslint-disable-next-line no-control-regex
const SGR = /\x1b\[([0-9;]*)m/g;

export class ColourStream {
  private decoder = new TextDecoder();
  private pending = "";

  convert(bytes: Uint8Array): string {
    let text = this.pending + this.decoder.decode(bytes, { stream: true });
    this.pending = "";
    // Hold back an escape sequence cut off at the end of this chunk.
    const lastEscape = text.lastIndexOf("\x1b");
    // eslint-disable-next-line no-control-regex
    if (lastEscape !== -1 && lastEscape > text.length - 32 && /^\x1b(\[[0-9;]*)?$/.test(text.slice(lastEscape))) {
      this.pending = text.slice(lastEscape);
      text = text.slice(0, lastEscape);
    }
    return text.replace(SGR, (whole, params: string) => (params.includes("38;") || params.includes("48;") ? `\x1b[${convertParams(params)}m` : whole));
  }
}
