/**
 * Just enough G-code to draw a job from above and say what it is.
 *
 * The preview is a plan view of the cutting moves (G1/G2/G3), coloured by
 * depth, deepest drawn last. Rapids are left out. A 5-hour aluminium job is
 * ~150k lines, with the same spiral repeated for every layer; drawn as-is that
 * is megabytes of SVG for a tablet. So every segment is snapped to a grid
 * (GRID cells across the job) and duplicates are dropped, keeping the deepest
 * Z for each: the layers collapse into one drawing and the colour still shows
 * how deep each part goes. Drawn for a dark page: deeper is brighter.
 *
 * Also read: the Makera `;@MKR|` header (stock box, tools, time, material) and
 * the `( ... )` comment lines near the top, which is where knob_pocket and
 * cnc-facing put the setup notes a person needs at the machine.
 */

export interface Box { x0: number; y0: number; x1: number; y1: number }

export interface Summary {
  lines: number;
  /** Extent of the cutting moves, mm. */
  bounds: Box | null;
  zMin: number | null;
  /** T numbers in tool-change order. */
  tools: number[];
  /** Tool names from the header, by T number. */
  toolNames: Record<number, string>;
  seconds: number | null;
  material: string | null;
  /** The stock box from the header, in work coordinates. */
  stock: Box | null;
  /** Setup notes: comment lines near the top. */
  notes: string[];
}

export interface Parsed { summary: Summary; svg: string }

export const GRID = 700;
const NOTE_LINES = 80;
const MAX_NOTES = 10;

interface Seg { ax: number; ay: number; bx: number; by: number; z: number }

const WORD = /([A-Z])\s*([-+]?(?:\d+\.?\d*|\.\d+))/gi;

export function parseGcode(text: string): Parsed {
  const rawLines = text.split(/\r?\n/);
  const segs: Seg[] = [];
  const tools: number[] = [];
  const toolNames: Record<number, string> = {};
  const notes: string[] = [];
  let seconds: number | null = null;
  let material: string | null = null;
  let stockSize: { l: number; w: number } | null = null;
  let origin: { x: number; y: number } | null = null;

  let mode = 0;
  let abs = true;
  let scale = 1;
  let x = NaN, y = NaN, z = NaN;

  for (let n = 0; n < rawLines.length; n++) {
    const raw = rawLines[n]!.trim();
    if (!raw) continue;

    if (raw.startsWith(";@MKR|")) {
      const [tag, ...rest] = raw.slice(6).split("|");
      const f: Record<string, string> = {};
      for (const kv of rest) {
        const i = kv.indexOf("=");
        if (i > 0) f[kv.slice(0, i)] = kv.slice(i + 1);
      }
      if (tag === "TIME" && f.seconds) seconds = Number(f.seconds);
      if (tag === "MATERIAL") material = f.name2 || f.name1 || null;
      if (tag === "TOOL" && f.number) toolNames[Number(f.number)] = f.name ?? "";
      if (tag === "STOCK" && f.length && f.width) stockSize = { l: Number(f.length), w: Number(f.width) };
      if (tag === "ORIGIN" && f.x !== undefined && f.y !== undefined) origin = { x: Number(f.x), y: Number(f.y) };
      continue;
    }
    if (n < NOTE_LINES && notes.length < MAX_NOTES) {
      const m = /^\((.*)\)$/.exec(raw);
      if (m && m[1]!.trim()) notes.push(m[1]!.trim());
    }

    // strip comments
    const code = raw.replace(/\([^)]*\)/g, "").replace(/;.*$/, "").toUpperCase();
    if (!code.trim()) continue;

    let nx: number | undefined, ny: number | undefined, nz: number | undefined;
    let i: number | undefined, j: number | undefined;
    let t: number | undefined;
    let motion: number | null = null;
    let m6 = false;
    for (const w of code.matchAll(WORD)) {
      const letter = w[1]!;
      const v = Number(w[2]);
      switch (letter) {
        case "G":
          if (v === 0 || v === 1 || v === 2 || v === 3) motion = v;
          else if (v === 90) abs = true;
          else if (v === 91) abs = false;
          else if (v === 20) scale = 25.4;
          else if (v === 21) scale = 1;
          break;
        case "X": nx = v * scale; break;
        case "Y": ny = v * scale; break;
        case "Z": nz = v * scale; break;
        case "I": i = v * scale; break;
        case "J": j = v * scale; break;
        case "T": t = v; break;
        case "M": if (v === 6) m6 = true; break;
      }
    }
    if (m6 && t !== undefined) tools.push(t);
    if (motion !== null) mode = motion;
    if (nx === undefined && ny === undefined && nz === undefined) continue;

    const tx = nx === undefined ? x : abs ? nx : x + nx;
    const ty = ny === undefined ? y : abs ? ny : y + ny;
    const tz = nz === undefined ? z : abs ? nz : z + nz;
    const known = Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(tx) && Number.isFinite(ty);
    if (known && mode !== 0) {
      const zz = Number.isFinite(tz) ? tz : 0;
      if ((mode === 2 || mode === 3) && (i !== undefined || j !== undefined)) {
        arc(segs, x, y, Number.isFinite(z) ? z : zz, tx, ty, zz, i ?? 0, j ?? 0, mode === 2);
      } else {
        segs.push({ ax: x, ay: y, bx: tx, by: ty, z: Math.min(Number.isFinite(z) ? z : zz, zz) });
      }
    }
    x = tx; y = ty; z = tz;
  }

  let bounds: Box | null = null;
  let zMin: number | null = null;
  for (const s of segs) {
    bounds = grow(grow(bounds, s.ax, s.ay), s.bx, s.by);
    zMin = zMin === null ? s.z : Math.min(zMin, s.z);
  }
  let stock: Box | null = null;
  if (stockSize) {
    // ORIGIN x/y is where the work origin sits relative to the stock's centre
    // (Makera's convention); without it, assume the stock's centre is the origin.
    const cx = origin ? -origin.x : 0;
    const cy = origin ? -origin.y : 0;
    stock = { x0: cx - stockSize.l / 2, x1: cx + stockSize.l / 2, y0: cy - stockSize.w / 2, y1: cy + stockSize.w / 2 };
  }

  const summary: Summary = { lines: rawLines.length, bounds, zMin, tools, toolNames, seconds, material, stock, notes };
  return { summary, svg: render(segs, bounds, zMin, stock) };
}

function grow(b: Box | null, x: number, y: number): Box {
  if (!b) return { x0: x, y0: y, x1: x, y1: y };
  return { x0: Math.min(b.x0, x), y0: Math.min(b.y0, y), x1: Math.max(b.x1, x), y1: Math.max(b.y1, y) };
}

/** An arc (or helix) as straight pieces about 0.5 mm long. */
function arc(segs: Seg[], x0: number, y0: number, z0: number, x1: number, y1: number, z1: number,
             i: number, j: number, cw: boolean): void {
  const cx = x0 + i, cy = y0 + j;
  const r = Math.hypot(x0 - cx, y0 - cy);
  const a0 = Math.atan2(y0 - cy, x0 - cx);
  let a1 = Math.atan2(y1 - cy, x1 - cx);
  let sweep = a1 - a0;
  if (cw && sweep >= -1e-9) sweep -= 2 * Math.PI;
  if (!cw && sweep <= 1e-9) sweep += 2 * Math.PI;
  a1 = a0 + sweep;
  const n = Math.min(720, Math.max(4, Math.ceil((Math.abs(sweep) * r) / 0.5)));
  let px = x0, py = y0, pz = z0;
  for (let k = 1; k <= n; k++) {
    const a = a0 + (sweep * k) / n;
    const nx = k === n ? x1 : cx + r * Math.cos(a);
    const ny = k === n ? y1 : cy + r * Math.sin(a);
    const nz = z0 + ((z1 - z0) * k) / n;
    segs.push({ ax: px, ay: py, bx: nx, by: ny, z: Math.min(pz, nz) });
    px = nx; py = ny; pz = nz;
  }
}

/** Shallow to deep, dim to bright on the dark page. Moves at or above Z0 are grey. */
export const COLOURS = ["#6b2f12", "#8f3f14", "#b8531a", "#e07b2a", "#f4a259", "#ffd8a8"];
const AIR = "#4b525c";
const BG = "#0d1117";
const STOCK_FILL = "#1c2330";
const STOCK_LINE = "#4b5563";
const ORIGIN = "#58a6ff";

function bucket(z: number, zMin: number): number {
  if (z >= -1e-6 || zMin >= 0) return -1;
  const f = Math.min(1, z / zMin);
  return Math.min(COLOURS.length - 1, Math.floor(f * COLOURS.length - 1e-9));
}

function render(segs: Seg[], bounds: Box | null, zMin: number | null, stock: Box | null): string {
  const view = bounds && stock
    ? { x0: Math.min(bounds.x0, stock.x0), y0: Math.min(bounds.y0, stock.y0), x1: Math.max(bounds.x1, stock.x1), y1: Math.max(bounds.y1, stock.y1) }
    : bounds ?? stock;
  if (!view) {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 40"><rect width="100" height="40" fill="${BG}"/><text x="50" y="24" text-anchor="middle" font-family="sans-serif" font-size="10" fill="#8b949e">no cutting moves</text></svg>`;
  }
  const span = Math.max(view.x1 - view.x0, view.y1 - view.y0, 1e-6);
  const k = GRID / span;
  const qx = (v: number) => Math.round((v - view.x0) * k);
  const qy = (v: number) => Math.round((view.y1 - v) * k); // Y up
  const W = qx(view.x1), H = Math.round((view.y1 - view.y0) * k);

  const deepest = new Map<string, number>();
  for (const s of segs) {
    let a = `${qx(s.ax)} ${qy(s.ay)}`, b = `${qx(s.bx)} ${qy(s.by)}`;
    if (a === b) continue;
    if (a > b) [a, b] = [b, a];
    const key = `${a}L${b}`;
    const prev = deepest.get(key);
    if (prev === undefined || s.z < prev) deepest.set(key, s.z);
  }
  const paths: string[][] = Array.from({ length: COLOURS.length + 1 }, () => []);
  for (const [key, z] of deepest) paths[bucket(z, zMin ?? 0) + 1]!.push(`M${key}`);

  const pad = 8;
  const out = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${-pad} ${-pad} ${W + 2 * pad} ${H + 2 * pad}">`,
    `<rect x="${-pad}" y="${-pad}" width="${W + 2 * pad}" height="${H + 2 * pad}" fill="${BG}"/>`,
  ];
  if (stock) {
    out.push(`<rect x="${qx(stock.x0)}" y="${qy(stock.y1)}" width="${qx(stock.x1) - qx(stock.x0)}" height="${qy(stock.y0) - qy(stock.y1)}" fill="${STOCK_FILL}" stroke="${STOCK_LINE}" stroke-width="1.5"/>`);
  }
  // the work origin
  if (0 >= view.x0 && 0 <= view.x1 && 0 >= view.y0 && 0 <= view.y1) {
    out.push(`<circle cx="${qx(0)}" cy="${qy(0)}" r="6" fill="none" stroke="${ORIGIN}" stroke-width="2.5"/>`);
  }
  paths.forEach((p, idx) => {
    if (!p.length) return;
    const colour = idx === 0 ? AIR : COLOURS[idx - 1];
    out.push(`<path d="${p.join("")}" fill="none" stroke="${colour}" stroke-width="1.4" stroke-linecap="round"/>`);
  });
  out.push("</svg>");
  return out.join("\n");
}
