/**
 * cnc-files: a folder of CNC jobs on the web. Copy a job into the folder
 * (scp), open the page on the tablet at the machine, see each file's name,
 * notes and a preview, download it.
 *
 * Read-only by design: the page never writes, uploads go in over ssh. Every
 * link is relative, so the app works at / or under a prefix the proxy strips
 * (bf.nottseter.no/cnc/).
 *
 *   GET /                    the list
 *   GET /f/<name>            the file, as a download
 *   GET /p/<name>.svg        its preview
 *   GET/POST /login          the login form (auth.ts)
 *   POST /logout
 *   GET /healthz             ok, without a login
 */

import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import pkg from "../package.json" with { type: "json" };
import {
  AuthConfigError, authFromEnv, clientOf, COOKIE, cookie, Limiter, SESSION_DAYS, sessionCookie, sign, validSession,
  type AuthConfig,
} from "./auth.ts";
import { parseGcode, type Parsed } from "./gcode.ts";
import { loginPage, page } from "./page.ts";

export const VERSION: string = pkg.version;
const FILES_DIR = process.env.FILES_DIR ?? "./files";
const PORT = Number(process.env.PORT ?? 3119);
const HOST = process.env.HOST ?? "0.0.0.0";

/** What counts as a job. Anything else in the folder is not listed or served. */
export const JOB = /\.(nc|gcode|ngc|gc|tap|cnc)$/i;

export interface Entry { name: string; size: number; mtime: Date }

export async function listJobs(dir: string): Promise<Entry[]> {
  let names: import("node:fs").Dirent[];
  try {
    names = await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: Entry[] = [];
  for (const d of names) {
    if (!d.isFile() || d.name.startsWith(".") || !JOB.test(d.name)) continue;
    const s = await stat(join(dir, d.name));
    out.push({ name: d.name, size: s.size, mtime: s.mtime });
  }
  return out.sort((a, b) => b.mtime.getTime() - a.mtime.getTime() || a.name.localeCompare(b.name));
}

// Parsed files, keyed by name, valid while size and mtime match.
const cache = new Map<string, { size: number; mtime: number; parsed: Parsed }>();

export async function parsed(dir: string, e: Entry): Promise<Parsed> {
  const hit = cache.get(e.name);
  if (hit && hit.size === e.size && hit.mtime === e.mtime.getTime()) return hit.parsed;
  const p = parseGcode(await Bun.file(join(dir, e.name)).text());
  cache.set(e.name, { size: e.size, mtime: e.mtime.getTime(), parsed: p });
  return p;
}

/**
 * The listed entry a request names, or null. Names are only ever looked up in
 * the folder's own listing, so `..`, slashes and anything not a job cannot
 * reach the filesystem.
 */
async function find(dir: string, encoded: string): Promise<Entry | null> {
  let name: string;
  try {
    name = decodeURIComponent(encoded);
  } catch {
    return null;
  }
  return (await listJobs(dir)).find((e) => e.name === name) ?? null;
}

const HTML = { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" };

export function makeHandler(dir: string, auth: AuthConfig | null = null, now: () => number = Date.now) {
  const limiter = new Limiter();

  return async (req: Request): Promise<Response> => {
    const url = new URL(req.url);
    const path = url.pathname;
    if (path === "/healthz") return new Response("ok");

    if (auth && path === "/login") {
      if (req.method === "POST") {
        const client = clientOf(req);
        if (limiter.blocked(client, now())) {
          return new Response(loginPage("Too many attempts. Try again in a quarter of an hour."), { status: 429, headers: HTML });
        }
        let user = "", password = "";
        try {
          const form = await req.formData();
          user = String(form.get("username") ?? "");
          password = String(form.get("password") ?? "");
        } catch { /* empty or malformed body: a failed login */ }
        let ok = false;
        if (user === auth.user && password !== "") {
          try {
            ok = await Bun.password.verify(password, auth.hash);
          } catch (e) {
            // a hash Bun cannot read: nobody gets in, and the log says why
            console.error(`cnc-files: password check failed: ${(e as Error).message}`);
          }
        }
        if (!ok) {
          limiter.fail(client, now());
          return new Response(loginPage("Wrong user name or password."), { status: 401, headers: HTML });
        }
        limiter.clear(client);
        const maxAge = SESSION_DAYS * 86400;
        return new Response(null, {
          status: 303,
          headers: { location: "./", "set-cookie": sessionCookie(req, sign(auth.secret, now() + maxAge * 1000), maxAge) },
        });
      }
      if (req.method === "GET" || req.method === "HEAD") return new Response(loginPage(), { headers: HTML });
      return new Response("Method not allowed", { status: 405 });
    }
    if (auth && path === "/logout" && req.method === "POST") {
      return new Response(null, { status: 303, headers: { location: "login", "set-cookie": sessionCookie(req, "", 0) } });
    }

    if (auth && !validSession(auth.secret, cookie(req, COOKIE), now())) {
      // the page itself sends you to the form; files and previews just refuse
      if (path === "/" || path === "") return new Response(null, { status: 303, headers: { location: "login" } });
      return new Response("Log in first", { status: 401 });
    }

    if (req.method !== "GET" && req.method !== "HEAD") return new Response("Method not allowed", { status: 405 });

    if (path === "/" || path === "") {
      const entries = await listJobs(dir);
      const rows = await Promise.all(entries.map(async (e) => ({ entry: e, summary: (await parsed(dir, e)).summary })));
      return new Response(page(rows, VERSION, auth !== null), { headers: HTML });
    }

    if (path.startsWith("/f/")) {
      const e = await find(dir, path.slice(3));
      if (!e) return new Response("Not found", { status: 404 });
      return new Response(Bun.file(join(dir, e.name)), {
        headers: {
          "content-type": "application/octet-stream",
          "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(e.name)}`,
          "cache-control": "no-store",
        },
      });
    }
    if (path.startsWith("/p/") && path.endsWith(".svg")) {
      const e = await find(dir, path.slice(3, -4));
      if (!e) return new Response("Not found", { status: 404 });
      return new Response((await parsed(dir, e)).svg, {
        headers: { "content-type": "image/svg+xml", "cache-control": "no-cache" },
      });
    }
    return new Response("Not found", { status: 404 });
  };
}

if (import.meta.main) {
  let auth: AuthConfig | null;
  try {
    auth = authFromEnv(process.env);
  } catch (e) {
    if (!(e instanceof AuthConfigError)) throw e;
    console.error(`cnc-files: ${e.message}`);
    process.exit(2);
  }
  if (!auth) console.log("cnc-files: no CNC_FILES_USER set, so no login: anyone who can reach this port sees the folder");
  const server = Bun.serve({ port: PORT, hostname: HOST, fetch: makeHandler(FILES_DIR, auth) });

  // Docker stops a container with SIGTERM. Bun as PID 1 gets no default signal
  // actions, so without this it would be SIGKILLed after 10 s. Installed before
  // the "listening" line, which is the readiness signal the tests wait for
  // (cnc-facing 0.11.0 learned this on CI).
  function shutdown(signal: string): void {
    console.log(`received ${signal}, shutting down`);
    server.stop(true);
    process.exit(0);
  }
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));

  console.log(`cnc-files ${VERSION} listening on ${HOST}:${server.port}, serving ${FILES_DIR}`);
}
