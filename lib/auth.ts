/**
 * File: auth.ts
 * Description: Clerk authentication guard and deterministic RFC 4122 UUID v5 derivation for database foreign keys.
 * Connects to: controllers/board.controller.ts, controllers/credential.controller.ts
 */

import { currentUser } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import crypto from "node:crypto";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface AuthenticatedUser {
  clerkUserId: string;
  userUuid: string;
  email: string;
  name: string;
}

export type AuthResult =
  | { user: AuthenticatedUser; errorResponse?: never }
  | { user?: never; errorResponse: NextResponse };

/**
 * Function: getClerkUserUuid
 * Description: Deterministically converts a Clerk user ID into a validated UUID v5 string without altering legacy IDs.
 * Connects to: requireAuthUser
 */
export function getClerkUserUuid(clerkId: string): string {
  if (!clerkId?.trim()) {
    throw new Error("Clerk user ID is required to derive UUID");
  }
  // ponytail: keep sha1("clerk:"+id) nibble layout so existing DB auth.users / user_credentials FKs stay valid; swap to uuid package only with migration.
  const hash = crypto
    .createHash("sha1")
    .update(`clerk:${clerkId}`)
    .digest("hex");
  const uuid = `${hash.slice(0, 8)}-${hash.slice(8, 12)}-5${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
  if (!UUID_REGEX.test(uuid)) {
    throw new Error("Derived invalid UUID format");
  }
  return uuid;
}

/**
 * Function: requireAuthUser
 * Description: Extracts authenticated Clerk session and derives user identity for Next.js API Route Handlers.
 * Connects to: board.controller.ts, credential.controller.ts
 */
export async function requireAuthUser(): Promise<AuthResult> {
  const clerkUser = await currentUser();
  const userEmail = clerkUser?.primaryEmailAddress?.emailAddress;

  if (!clerkUser || !userEmail) {
    return {
      errorResponse: NextResponse.json(
        {
          success: false,
          message: "Unauthorized: Active Clerk session required",
        },
        {
          status: 401,
          headers: {
            "Cache-Control": "no-store, no-cache, must-revalidate, private",
          },
        },
      ),
    };
  }

  return {
    user: {
      clerkUserId: clerkUser.id,
      userUuid: getClerkUserUuid(clerkUser.id),
      email: userEmail,
      name: clerkUser.fullName || clerkUser.firstName || "User",
    },
  };
}
