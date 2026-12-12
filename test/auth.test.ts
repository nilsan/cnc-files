import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { authFromEnv, COOKIE, MAX_FAILURES, sign, validSession, WINDOW_MS, type AuthConfig } from "../src/auth.ts";
import { makeHandler } from "../src/server.ts";

const SECRET = "s".repeat(40);
let dir: string;
let auth: AuthConfig;
let clock = 1_800_000_000_000;
let handler: (req: Request) => Promise<Response>;

const req = (path: string, init: RequestInit & { cookie?: string; ip?: string } = {}) => {
  const headers = new Headers(init.headers);
  if (init.cookie) headers.set("cookie", init.cookie);
  headers.set("x-forwarded-for", init.ip ?? "203.0.113.5");
  headers.set("x-forwarded-proto", "https");
  return handler(new Request(`http://x${path}`, { ...init, headers }));
};
const login = (username: string, password: string, ip?: string) =>
  req("/login", { method: "POST", body: new URLSearchParams({ username, password }), ip });

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "cnc-files-auth-"));
  await writeFile(join(dir, "job.nc"), "G0 X0 Y0 Z0\nG1 X5 Z-1 F100\n");
  auth = { user: "cnc", hash: await Bun.password.hash("right-pw", { algorithm: "bcrypt", cost: 4 }), secret: SECRET };
  handler = makeHandler(dir, auth, () => clock);
});
afterAll(() => rm(dir, { recursive: true, force: true }));

describe("without a session", () => {
  test("the page sends you to the login form", async () => {
    const r = await req("/");
    expect(r.status).toBe(303);
    expect(r.headers.get("location")).toBe("login");
  });

  test("files and previews refuse", async () => {
    expect((await req("/f/job.nc")).status).toBe(401);
    expect((await req("/p/job.nc.svg")).status).toBe(401);
  });

  test("the health check stays open", async () => {
    expect((await req("/healthz")).status).toBe(200);
  });

  test("the form is one a password manager understands", async () => {
    const html = await (await req("/login")).text();
    expect(html).toContain('method="post" action="login"');
    expect(html).toContain('autocomplete="username"');
    expect(html).toContain('type="password" autocomplete="current-password"');
  });
});

describe("logging in", () => {
  test("wrong password or user is a 401 and no cookie", async () => {
    for (const [u, p] of [["cnc", "wrong"], ["other", "right-pw"], ["cnc", ""]] as const) {
      const r = await login(u, p, "198.51.100.1");
      expect(r.status).toBe(401);
      expect(r.headers.get("set-cookie")).toBeNull();
    }
  });

  test("the right password sets a long, HttpOnly, Secure session and goes to the list", async () => {
    const r = await login("cnc", "right-pw");
    expect(r.status).toBe(303);
    expect(r.headers.get("location")).toBe("./");
    const c = r.headers.get("set-cookie")!;
    expect(c).toStartWith(`${COOKIE}=`);
    expect(c).toContain("HttpOnly");
    expect(c).toContain("Secure");
    expect(c).toContain("SameSite=Lax");
    expect(c).toContain(`Max-Age=${90 * 86400}`);
    expect(c).not.toContain("Path=");
    const session = c.split(";")[0]!;
    const page = await req("/", { cookie: session });
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("job.nc");
    expect((await req("/f/job.nc", { cookie: session })).status).toBe(200);
  });

  test("logout clears the cookie", async () => {
    const r = await req("/logout", { method: "POST" });
    expect(r.status).toBe(303);
    expect(r.headers.get("set-cookie")).toContain("Max-Age=0");
  });

  test("too many failures from one client get 429, others are not affected", async () => {
    for (let i = 0; i < MAX_FAILURES; i++) await login("cnc", "nope", "192.0.2.9");
    expect((await login("cnc", "right-pw", "192.0.2.9")).status).toBe(429);
    expect((await login("cnc", "right-pw", "192.0.2.10")).status).toBe(303);
    clock += WINDOW_MS + 1;
    expect((await login("cnc", "right-pw", "192.0.2.9")).status).toBe(303);
  });
});

describe("sessions", () => {
  test("a forged, altered or expired token is refused", () => {
    const good = sign(SECRET, clock + 60_000);
    expect(validSession(SECRET, good, clock)).toBe(true);
    expect(validSession("x".repeat(40), good, clock)).toBe(false);
    expect(validSession(SECRET, good.replace(/^\d/, "9"), clock)).toBe(false);
    expect(validSession(SECRET, good, clock + 60_001)).toBe(false);
    expect(validSession(SECRET, "junk", clock)).toBe(false);
    expect(validSession(SECRET, null, clock)).toBe(false);
  });
});

describe("configuration", () => {
  const b64 = (s: string) => Buffer.from(s).toString("base64");
  test("no user: no login, unless it is required", () => {
    expect(authFromEnv({})).toBeNull();
    expect(() => authFromEnv({ CNC_FILES_AUTH: "required" })).toThrow();
  });
  test("required wants a real secret", () => {
    const env = { CNC_FILES_AUTH: "required", CNC_FILES_USER: "cnc", CNC_FILES_PASSWORD_HASH_B64: b64("$2a$04$abc") };
    expect(() => authFromEnv(env)).toThrow(/SESSION_SECRET/);
    expect(authFromEnv({ ...env, CNC_FILES_SESSION_SECRET: SECRET })!.hash).toBe("$2a$04$abc");
  });
  test("a hash saved with a trailing newline still works", async () => {
    const hash = await Bun.password.hash("pw", { algorithm: "bcrypt", cost: 4 });
    const a = authFromEnv({ CNC_FILES_USER: "cnc", CNC_FILES_PASSWORD_HASH_B64: b64(`${hash}\n`) })!;
    expect(a.hash).toBe(hash);
    expect(await Bun.password.verify("pw", a.hash)).toBe(true);
  });
  test("an unreadable hash is a failed login, not a crash", async () => {
    const h = makeHandler(dir, { user: "cnc", hash: "$2a$04$broken", secret: SECRET });
    const r = await h(new Request("http://x/login", { method: "POST", body: new URLSearchParams({ username: "cnc", password: "x" }) }));
    expect(r.status).toBe(401);
  });
  test("the hash must decode to a hash", () => {
    expect(() => authFromEnv({ CNC_FILES_USER: "cnc", CNC_FILES_PASSWORD_HASH_B64: b64("plain") })).toThrow();
  });
  test("the server refuses to start when a login is required but not configured", async () => {
    const proc = Bun.spawn(["bun", "run", "src/server.ts"], {
      env: { ...process.env, PORT: "0", FILES_DIR: dir, CNC_FILES_AUTH: "required", CNC_FILES_USER: "" },
      stdout: "pipe", stderr: "pipe",
    });
    expect(await proc.exited).toBe(2);
  });
});
