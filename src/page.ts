import type { Summary } from "./gcode.ts";
import type { Entry } from "./server.ts";

export function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

function size(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} kB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

function duration(s: number): string {
  const m = Math.round(s / 60);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
}

const when = new Intl.DateTimeFormat("nb-NO", {
  timeZone: "Europe/Oslo", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit",
});

function card({ entry, summary }: { entry: Entry; summary: Summary }): string {
  const href = encodeURIComponent(entry.name);
  const facts = [
    size(entry.size),
    when.format(entry.mtime),
    summary.seconds ? `~${duration(summary.seconds)}` : "",
    summary.material ?? "",
    summary.zMin !== null ? `to Z${summary.zMin.toFixed(2)}` : "",
  ].filter(Boolean);
  const tools = summary.tools.map((t) => {
    const name = summary.toolNames[t];
    return `<span class="tool">T${t}${name ? ` <small>${esc(name)}</small>` : ""}</span>`;
  });
  const notes = summary.notes.map((n) => `<li>${esc(n)}</li>`).join("");
  return `<article>
  <a class="preview" href="p/${href}.svg"><img src="p/${href}.svg" alt="Preview of ${esc(entry.name)}" loading="lazy"></a>
  <div class="body">
    <h2>${esc(entry.name)}</h2>
    <p class="facts">${facts.map(esc).join(" · ")}</p>
    ${tools.length ? `<p class="tools">${tools.join(" ")}</p>` : ""}
    ${notes ? `<ul class="notes">${notes}</ul>` : ""}
    <a class="download" href="f/${href}" download>Download</a>
  </div>
</article>`;
}

export function page(rows: { entry: Entry; summary: Summary }[], version: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>CNC jobs</title>
<style>
  :root { color-scheme: light; --ink: #1f2328; --muted: #656d76; --line: #d8dee4; --accent: #c4561a; }
  * { box-sizing: border-box; }
  body { margin: 0; font: 16px/1.45 system-ui, sans-serif; color: var(--ink); background: #f6f7f9; }
  header { padding: 18px 20px 6px; }
  h1 { margin: 0; font-size: 22px; }
  header p { margin: 4px 0 0; color: var(--muted); font-size: 14px; }
  main { display: grid; gap: 16px; padding: 14px 20px 30px; grid-template-columns: repeat(auto-fill, minmax(min(100%, 520px), 1fr)); }
  article { background: #fff; border: 1px solid var(--line); border-radius: 12px; overflow: hidden; display: grid; grid-template-columns: minmax(0, 220px) 1fr; }
  .preview { display: block; background: #fff; border-right: 1px solid var(--line); }
  .preview img { display: block; width: 100%; aspect-ratio: 1; object-fit: contain; }
  .body { padding: 12px 14px; min-width: 0; }
  h2 { margin: 0 0 4px; font-size: 17px; overflow-wrap: anywhere; }
  .facts { margin: 0 0 6px; color: var(--muted); font-size: 14px; }
  .tools { margin: 0 0 6px; }
  .tool { display: inline-block; font-size: 13px; padding: 1px 7px; border-radius: 99px; background: #eef0f3; margin: 0 4px 4px 0; }
  .tool small { color: var(--muted); }
  .notes { margin: 0 0 10px; padding-left: 18px; font-size: 13px; color: #3d444d; }
  .download { display: inline-block; padding: 9px 18px; border-radius: 8px; background: var(--accent); color: #fff; text-decoration: none; font-weight: 600; }
  .empty { color: var(--muted); padding: 30px 20px; }
  footer { color: var(--muted); font-size: 12px; padding: 0 20px 20px; }
  @media (max-width: 560px) { article { grid-template-columns: 1fr; } .preview { border-right: 0; border-bottom: 1px solid var(--line); } }
</style>
</head>
<body>
<header>
  <h1>CNC jobs</h1>
  <p>Newest first. Tap a preview to enlarge it. Blue ring: the work origin (X0 Y0). Colour: deeper is darker.</p>
</header>
${rows.length ? `<main>${rows.map(card).join("\n")}</main>` : `<p class="empty">No jobs yet. Copy .nc files into the folder.</p>`}
<footer>cnc-files ${esc(version)}</footer>
</body>
</html>`;
}
