/**
 * Login with a form and a session cookie, so a password manager can store and
 * fill it. (The first version used Caddy's basic auth; 1Password cannot fill
 * the browser's basic-auth dialog.)
 *
 * One user. The password is checked against a bcrypt hash, so the server never
 * holds the password itself. The hash comes base64-encoded in the environment,
 * because a bcrypt hash is full of `$`, which Docker Compose would try to
 * interpolate. A session is `<expiry ms>.<HMAC-SHA256 of it>`; nothing is
 * stored server-side, and changing the secret logs everyone out.
 */

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const COOKIE = "cncfiles_session";
export const SESSION_DAYS = 90;
/** Failed logins allowed per client in WINDOW_MS before it gets 429s. */
export const MAX_FAILURES = 10;
export const WINDOW_MS = 15 * 60 * 1000;

export interface AuthConfig {
  user: string;
  /** bcrypt (or any Bun.password) hash. */
  hash: string;
  secret: string;
}

export class AuthConfigError extends Error {}

/**
 * Null when no user is configured, unless CNC_FILES_AUTH=required (the image
 * sets it), in which case a missing setting is an error: the container then
 * fails to start instead of serving the folder to anyone.
 */
export function authFromEnv(env: Record<string, string | undefined>): AuthConfig | null {
  const user = env.CNC_FILES_USER;
  const hashB64 = env.CNC_FILES_PASSWORD_HASH_B64;
  if (!user || !hashB64) {
    if (env.CNC_FILES_AUTH === "required") {
      throw new AuthConfigError("CNC_FILES_AUTH=required but CNC_FILES_USER or CNC_FILES_PASSWORD_HASH_B64 is not set");
    }
    return null;
  }
  // trim: a hash saved with `echo` ends in a newline, and Bun then rejects the
  // whole hash as InvalidEncoding (0.2.0's first deploy: every login a 500)
  const hash = Buffer.from(hashB64, "base64").toString("utf8").trim();
  if (!hash.startsWith("$")) throw new AuthConfigError("CNC_FILES_PASSWORD_HASH_B64 does not decode to a password hash");
  let secret = env.CNC_FILES_SESSION_SECRET ?? "";
  if (secret.length < 32) {
    if (env.CNC_FILES_AUTH === "required") {
      throw new AuthConfigError("CNC_FILES_SESSION_SECRET must be at least 32 characters");
    }
    secret = randomBytes(32).toString("hex"); // dev: sessions end at restart
  }
  return { user, hash, secret };
}

function mac(secret: string, expiry: string): string {
  return createHmac("sha256", secret).update(expiry).digest("base64url");
}

export function sign(secret: string, expiry: number): string {
  return `${expiry}.${mac(secret, String(expiry))}`;
}

export function validSession(secret: string, token: string | null, now: number): boolean {
  if (!token) return false;
  const dot = token.indexOf(".");
  if (dot < 1) return false;
  const expiry = token.slice(0, dot);
  if (!/^\d+$/.test(expiry) || Number(expiry) <= now) return false;
  const want = Buffer.from(mac(secret, expiry));
  const got = Buffer.from(token.slice(dot + 1));
  return want.length === got.length && timingSafeEqual(want, got);
}

export function cookie(req: Request, name: string): string | null {
  for (const part of (req.headers.get("cookie") ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

/**
 * No Path attribute: the browser then scopes the cookie to the login URL's
 * directory, /cnc behind the proxy and / locally, without the app having to
 * know its prefix. Secure when the proxy says the request came in over https.
 */
export function sessionCookie(req: Request, value: string, maxAgeS: number): string {
  const secure = req.headers.get("x-forwarded-proto") === "https" ? "; Secure" : "";
  return `${COOKIE}=${value}; Max-Age=${maxAgeS}; HttpOnly; SameSite=Lax${secure}`;
}

/** Per-client failure counter for the login form. */
export class Limiter {
  private seen = new Map<string, { count: number; since: number }>();

  blocked(client: string, now: number): boolean {
    const e = this.seen.get(client);
    if (!e) return false;
    if (now - e.since > WINDOW_MS) {
      this.seen.delete(client);
      return false;
    }
    return e.count >= MAX_FAILURES;
  }

  fail(client: string, now: number): void {
    const e = this.seen.get(client);
    if (!e || now - e.since > WINDOW_MS) this.seen.set(client, { count: 1, since: now });
    else e.count++;
  }

  clear(client: string): void {
    this.seen.delete(client);
  }
}

/** The client: X-Forwarded-For's first hop behind Caddy, else "direct". */
export function clientOf(req: Request): string {
  return req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "direct";
}
