/**
 * File: proxy.ts
 * Description: Unconditional Next.js 16 proxy entrypoint wiring Clerk middleware across app and API routes.
 * Connects to: app/dashboard/layout.tsx, app/workspace/page.tsx, lib/auth.ts
 */

import { clerkMiddleware } from "@clerk/nextjs/server";

const handler = clerkMiddleware();

export const proxy = handler;
export default handler;

export const config = {
  matcher: [
    // Skip Next.js internals and all static files, unless found in search params
    "/((?!_next|[^?]*\\.(?:html|css|js|gif|svg|jpg|jpeg|png|woff|woff2|ico|csv|docx|xlsx|zip|webmanifest)).*)",
    // Always run for API routes
    "/(api|trpc)(.*)",
  ],
};
