import { NextResponse, type NextRequest } from "next/server";
import { env } from "@/server/env";

export function proxy(request: NextRequest) {
  const response = NextResponse.next();
  response.headers.set("X-Content-Type-Options", "nosniff");
  response.headers.set("Cross-Origin-Opener-Policy", "same-origin");
  response.headers.set("Referrer-Policy", "same-origin");
  response.headers.set(
    "Permissions-Policy",
    "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
  );
  response.headers.set(
    "Content-Security-Policy",
    [
      "default-src 'self'",
      "script-src 'self' 'unsafe-inline' 'unsafe-eval'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob: https://avatars.githubusercontent.com",
      "font-src 'self' data:",
      `media-src 'self' blob: ${env().PROMO_PREVIEW_URL}`,
      "connect-src 'self'",
      `frame-src ${env().PROMO_PREVIEW_URL}`,
      "frame-ancestors 'none'",
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
    ].join("; "),
  );
  if (request.nextUrl.protocol === "https:") {
    response.headers.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  }
  return response;
}

// Upload routes stream large bodies. Next clones any body a proxy sees and cuts it at 10 MB,
// so they are left out of the matcher.
export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|api/projects/[^/]+/cuts/[^/]+/parts|api/render-jobs/[^/]+/video).*)",
  ],
};
