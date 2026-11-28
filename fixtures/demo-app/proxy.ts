import { NextResponse, type NextRequest } from "next/server";

// Only checks that a session cookie exists; roles are checked by requireRole in each page.
export function proxy(request: NextRequest) {
  if (!request.cookies.get("sid")) {
    const url = new URL("/login", request.url);
    url.searchParams.set("next", request.nextUrl.pathname);
    return NextResponse.redirect(url);
  }
  return NextResponse.next();
}

export const config = {
  matcher: ["/dashboard", "/orders/:path*", "/requests/:path*", "/billing", "/admin/:path*", "/dev/:path*"],
};
