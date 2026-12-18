import { createHmac, scryptSync, timingSafeEqual } from "node:crypto";
import { eq } from "drizzle-orm";

import { getDb } from "@/lib/server/db";
import { settings } from "@/drizzle/schema";
import { getAuthConfig } from "@/lib/server/env";

export const SESSION_COOKIE = "readers_session";
const SESSION_TTL_MS = 30 * 24 * 3600 * 1000; // 30 days

const THROTTLE_KEY = "auth:throttle";
const THROTTLE_MAX_FAILS = 5;
const THROTTLE_LOCK_MS = 15 * 60 * 1000;

interface ThrottleState {
  fails: number;
  lockUntil?: number;
}

/* ---------- password ---------- */

export function verifyPassword(password: string): boolean {
  const { passwordHash } = getAuthConfig();
  // Format: scrypt:N:r:p:saltB64:hashB64 (produced by `pnpm hash-password`).
  // The older `$`-separated form is still accepted, but a `$` in an .env file
  // value is expanded by dotenv (`$1`, `$8`, … become empty), so it only
  // survives when the variable is injected by the host.
  const parts = passwordHash.split(/[$:]/);
  if (parts.length !== 6 || parts[0] !== "scrypt") {
    throw new Error("AUTH_PASSWORD_HASH has invalid format");
  }
  const [, n, r, p, saltB64, hashB64] = parts;
  const expected = Buffer.from(hashB64, "base64");
  const actual = scryptSync(password, Buffer.from(saltB64, "base64"), expected.length, {
    N: Number(n),
    r: Number(r),
    p: Number(p),
  });
  return timingSafeEqual(expected, actual);
}

/** Fingerprint of the current password; baked into tokens so that changing
 * the password invalidates all existing sessions. */
function passwordFingerprint(): string {
  const { secret, passwordHash } = getAuthConfig();
  return createHmac("sha256", secret).update(passwordHash).digest("hex").slice(0, 16);
}

/* ---------- session token ---------- */

interface TokenPayload {
  v: 1;
  fp: string;
  exp: number; // epoch ms
}

export function createSessionToken(): string {
  const { secret } = getAuthConfig();
  const payload: TokenPayload = {
    v: 1,
    fp: passwordFingerprint(),
    exp: Date.now() + SESSION_TTL_MS,
  };
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = createHmac("sha256", secret).update(body).digest("base64url");
  return `${body}.${sig}`;
}

export function verifySessionToken(token: string | undefined): boolean {
  if (!token) return false;
  const dot = token.lastIndexOf(".");
  if (dot <= 0) return false;
  const body = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const { secret } = getAuthConfig();
  const expected = createHmac("sha256", secret).update(body).digest();
  let actual: Buffer;
  try {
    actual = Buffer.from(sig, "base64url");
  } catch {
    return false;
  }
  if (actual.length !== expected.length || !timingSafeEqual(expected, actual)) {
    return false;
  }
  try {
    const payload = JSON.parse(Buffer.from(body, "base64url").toString()) as TokenPayload;
    if (payload.v !== 1 || typeof payload.exp !== "number") return false;
    if (payload.exp < Date.now()) return false;
    if (payload.fp !== passwordFingerprint()) return false;
    return true;
  } catch {
    return false;
  }
}

export function sessionCookieOptions(maxAgeS = SESSION_TTL_MS / 1000) {
  return {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: maxAgeS,
  } as const;
}

/* ---------- login throttle (settings-backed, serverless-safe) ---------- */

async function readThrottle(): Promise<ThrottleState> {
  const rows = await getDb().select().from(settings).where(eq(settings.key, THROTTLE_KEY)).limit(1);
  return (rows[0]?.value as ThrottleState | undefined) ?? { fails: 0 };
}

async function writeThrottle(state: ThrottleState): Promise<void> {
  await getDb()
    .insert(settings)
    .values({ key: THROTTLE_KEY, value: state })
    .onConflictDoUpdate({ target: settings.key, set: { value: state } });
}

/** Throws with a message when login is locked. */
export async function assertNotThrottled(): Promise<void> {
  const state = await readThrottle();
  if (state.lockUntil && state.lockUntil > Date.now()) {
    const mins = Math.ceil((state.lockUntil - Date.now()) / 60000);
    throw new Error(`尝试次数过多，请 ${mins} 分钟后再试`);
  }
}

export async function recordLoginFailure(): Promise<void> {
  const state = await readThrottle();
  state.fails += 1;
  if (state.fails >= THROTTLE_MAX_FAILS) {
    state.lockUntil = Date.now() + THROTTLE_LOCK_MS;
    state.fails = 0;
  }
  await writeThrottle(state);
}

export async function clearLoginFailures(): Promise<void> {
  await writeThrottle({ fails: 0 });
}
