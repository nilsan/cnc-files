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

const STYLE = `
  :root { color-scheme: dark; --bg: #0d1117; --card: #161b22; --ink: #e6edf3; --muted: #8b949e; --line: #30363d; --accent: #e07b2a; }
  * { box-sizing: border-box; }
  body { margin: 0; font: 16px/1.45 system-ui, sans-serif; color: var(--ink); background: var(--bg); }
  a { color: inherit; }
  .button { display: inline-block; padding: 10px 18px; border-radius: 8px; border: 0; background: var(--accent); color: #111; text-decoration: none; font: inherit; font-weight: 650; cursor: pointer; }
  .button.quiet { background: transparent; color: var(--muted); border: 1px solid var(--line); font-weight: 500; padding: 6px 12px; font-size: 14px; }
`;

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
  <div class="side">
    <a class="preview" href="p/${href}.svg"><img src="p/${href}.svg" alt="Preview of ${esc(entry.name)}" loading="lazy"></a>
    <a class="button download" href="f/${href}" download>Download</a>
  </div>
  <div class="body">
    <h2>${esc(entry.name)}</h2>
    <p class="facts">${facts.map(esc).join(" · ")}</p>
    ${tools.length ? `<p class="tools">${tools.join(" ")}</p>` : ""}
    ${notes ? `<ul class="notes">${notes}</ul>` : ""}
  </div>
</article>`;
}

export function page(rows: { entry: Entry; summary: Summary }[], version: string, loggedIn = false): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="#0d1117">
<title>CNC jobs</title>
<style>${STYLE}
  header { padding: 18px 20px 6px; display: flex; gap: 12px; align-items: flex-start; justify-content: space-between; }
  h1 { margin: 0; font-size: 22px; }
  header p { margin: 4px 0 0; color: var(--muted); font-size: 14px; }
  header form { margin: 0; }
  main { display: grid; gap: 16px; padding: 14px 20px 30px; grid-template-columns: repeat(auto-fill, minmax(min(100%, 540px), 1fr)); }
  article { background: var(--card); border: 1px solid var(--line); border-radius: 12px; overflow: hidden; display: grid; grid-template-columns: minmax(0, 230px) 1fr; }
  .side { display: flex; flex-direction: column; gap: 10px; padding: 10px; border-right: 1px solid var(--line); }
  .preview { display: block; border-radius: 8px; overflow: hidden; }
  .preview img { display: block; width: 100%; aspect-ratio: 1; object-fit: contain; }
  .download { text-align: center; }
  .body { padding: 12px 14px; min-width: 0; }
  h2 { margin: 0 0 4px; font-size: 17px; overflow-wrap: anywhere; }
  .facts { margin: 0 0 6px; color: var(--muted); font-size: 14px; }
  .tools { margin: 0 0 6px; }
  .tool { display: inline-block; font-size: 13px; padding: 1px 8px; border-radius: 99px; background: #21262d; border: 1px solid var(--line); margin: 0 4px 4px 0; }
  .tool small { color: var(--muted); }
  .notes { margin: 0; padding-left: 18px; font-size: 13px; color: #c9d1d9; }
  .empty { color: var(--muted); padding: 30px 20px; }
  footer { color: var(--muted); font-size: 12px; padding: 0 20px 20px; }
  @media (max-width: 600px) { article { grid-template-columns: 1fr; } .side { border-right: 0; border-bottom: 1px solid var(--line); } }
</style>
</head>
<body>
<header>
  <div>
    <h1>CNC jobs</h1>
    <p>Newest first. Tap a preview to enlarge it. Blue ring: the work origin (X0 Y0). Colour: deeper is brighter.</p>
  </div>
  ${loggedIn ? `<form method="post" action="logout"><button class="button quiet">Log out</button></form>` : ""}
</header>
${rows.length ? `<main>${rows.map(card).join("\n")}</main>` : `<p class="empty">No jobs yet. Copy .nc files into the folder.</p>`}
<footer>cnc-files ${esc(version)}</footer>
</body>
</html>`;
}

/**
 * A plain form with autocomplete hints, at a stable URL: what a password
 * manager needs to save the login once and fill it after.
 */
export function loginPage(error = ""): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="#0d1117">
<title>Log in · CNC jobs</title>
<style>${STYLE}
  main { max-width: 360px; margin: 12vh auto 0; padding: 0 20px; }
  h1 { font-size: 22px; margin: 0 0 18px; }
  label { display: block; font-size: 14px; color: var(--muted); margin: 0 0 4px; }
  input { width: 100%; font: inherit; color: var(--ink); background: var(--card); border: 1px solid var(--line); border-radius: 8px; padding: 10px 12px; margin: 0 0 14px; }
  input:focus { outline: 2px solid var(--accent); outline-offset: -1px; }
  .error { color: #ff7b72; margin: 0 0 14px; }
  .button { width: 100%; }
</style>
</head>
<body>
<main>
  <h1>CNC jobs</h1>
  ${error ? `<p class="error" role="alert">${esc(error)}</p>` : ""}
  <form method="post" action="login">
    <label for="username">User name</label>
    <input id="username" name="username" autocomplete="username" autocapitalize="none" spellcheck="false" required>
    <label for="password">Password</label>
    <input id="password" name="password" type="password" autocomplete="current-password" required>
    <button class="button" type="submit">Log in</button>
  </form>
</main>
</body>
</html>`;
}
