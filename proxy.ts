import { NextRequest, NextResponse } from "next/server";

import { SESSION_COOKIE, verifySessionToken } from "@/lib/server/auth";

/**
 * Auth gate for every route (docs D7). Pure HMAC cookie verification, zero DB.
 * Next.js 16: proxy.ts (Node.js runtime) replaces middleware.ts.
 */

export default function proxy(req: NextRequest) {
  const token = req.cookies.get(SESSION_COOKIE)?.value;
  const authenticated = verifySessionToken(token);

  if (authenticated) return NextResponse.next();

  const { pathname } = req.nextUrl;
  if (pathname.startsWith("/api/")) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const loginUrl = new URL("/login", req.url);
  if (pathname !== "/" && req.method === "GET") {
    loginUrl.searchParams.set("next", pathname);
  }
  return NextResponse.redirect(loginUrl);
}

export const config = {
  matcher: [
    // everything except login, auth API, Next internals and public static assets
    "/((?!offline$|sw[.]js$|readers-(?:192|512)[.]png$|manifest[.]webmanifest$|icon[.]svg$|login|api/auth|_next/static|_next/image|pdfjs/|favicon.ico|robots.txt).*)",
  ],
};
