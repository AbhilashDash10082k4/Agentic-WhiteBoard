/**
 * File: proxy.ts
 * Purpose: Next.js proxy middleware enforcing Clerk session context only when both Clerk keys are configured.
 * Connections:
 *   - Complements `app/layout.tsx` (`isClerkConfigured` fallback) so missing Clerk env vars never crash routes pre-layout.
 * Functions:
 *   - hasClerkServerKeys: Verifies both publishable and secret Clerk keys are non-empty at request time.
 *   - proxy / default: Dynamically checks Clerk env keys per request before invoking `clerkMiddleware()`.
 */
import { clerkMiddleware } from "@clerk/nextjs/server";
import { NextResponse, type NextFetchEvent, type NextMiddleware, type NextRequest } from "next/server";

let cachedClerkHandler: NextMiddleware | null = null;

export function hasClerkServerKeys(): boolean {
  const publishableKey = process.env["NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY"];
  const secretKey = process.env["CLERK_SECRET_KEY"];
  return Boolean(publishableKey?.trim() && secretKey?.trim());
}

function getClerkHandler(): NextMiddleware {
  if (!cachedClerkHandler) {
    cachedClerkHandler = clerkMiddleware();
  }
  return cachedClerkHandler;
}

export async function proxy(request: NextRequest, event: NextFetchEvent) {
  if (!hasClerkServerKeys()) {
    return NextResponse.next();
  }
  return getClerkHandler()(request, event);
}

export default proxy;

export const config = {
  matcher: [
    "/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)",
    "/(api|trpc)(.*)",
  ],
};
