import { NextRequest, NextResponse } from "next/server";

import {
  assertNotThrottled,
  clearLoginFailures,
  createSessionToken,
  recordLoginFailure,
  SESSION_COOKIE,
  sessionCookieOptions,
  verifyPassword,
} from "@/lib/server/auth";
import { jsonError, sameOrigin } from "@/lib/server/http";

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return jsonError(403, "cross-origin request rejected");
  let password: string;
  try {
    const body = (await req.json()) as { password?: unknown };
    password = typeof body.password === "string" ? body.password : "";
  } catch {
    return jsonError(400, "invalid request body");
  }
  if (!password) return jsonError(400, "password is required");

  try {
    await assertNotThrottled();
    if (!verifyPassword(password)) {
      await recordLoginFailure();
      return jsonError(401, "密码错误");
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : "登录失败";
    const status = message.startsWith("尝试次数过多") ? 429 : 500;
    return jsonError(status, message);
  }

  await clearLoginFailures();
  const res = NextResponse.json({ ok: true });
  res.cookies.set(SESSION_COOKIE, createSessionToken(), sessionCookieOptions());
  return res;
}

export async function DELETE(req: NextRequest) {
  if (!sameOrigin(req)) return jsonError(403, "cross-origin request rejected");
  const res = NextResponse.json({ ok: true });
  res.cookies.set(SESSION_COOKIE, "", { ...sessionCookieOptions(0) });
  return res;
}
