/**
 * File: auth.ts
 * Description: Clerk authentication guard and canonical public.users UUID resolution for boards, assets, credentials, and encryption.
 * Connects to: db/index.ts, db/schema.ts, controllers/board.controller.ts, controllers/credential.controller.ts, controllers/ai.controller.ts, app/api/user/route.ts
 */

import { currentUser } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import { eq, isNull, and } from "drizzle-orm";
import { db, users, type User } from "@/db";

export class ForbiddenError extends Error {
  constructor(message = "Forbidden: you do not own this resource") {
    super(message);
    this.name = "ForbiddenError";
  }
}

export class NotFoundError extends Error {
  constructor(message = "Resource not found") {
    super(message);
    this.name = "NotFoundError";
  }
}

export interface AuthenticatedUser {
  id: string;
  clerkUserId: string;
  email: string;
  name: string;
}

export type AuthResult =
  | { user: AuthenticatedUser; errorResponse?: never }
  | { user?: never; errorResponse: NextResponse };

/**
 * Function: resolveApplicationUser
 * Description: Maps stable Clerk user ID to application users row, backfilling legacy unlinked email rows if needed.
 * Connects to: requireAuthUser, app/api/user/route.ts
 */
export async function resolveApplicationUser(
  clerkUserId: string,
  email: string,
  name: string,
): Promise<User> {
  const byClerk = await db
    .select()
    .from(users)
    .where(eq(users.clerkUserId, clerkUserId))
    .limit(1);

  if (byClerk[0]) {
    if (byClerk[0].email !== email || (name && byClerk[0].name !== name)) {
      const updated = await db
        .update(users)
        .set({ email, name: name || byClerk[0].name })
        .where(eq(users.id, byClerk[0].id))
        .returning();
      return updated[0] ?? byClerk[0];
    }
    return byClerk[0];
  }

  // Link legacy unlinked user record once by email before inserting new user
  const legacyLinked = await db
    .update(users)
    .set({ clerkUserId, name: name || undefined })
    .where(and(eq(users.email, email), isNull(users.clerkUserId)))
    .returning();

  if (legacyLinked[0]) return legacyLinked[0];

  const inserted = await db
    .insert(users)
    .values({ clerkUserId, email, name })
    .onConflictDoNothing({ target: users.clerkUserId })
    .returning();

  if (inserted[0]) return inserted[0];

  const fallback = await db
    .select()
    .from(users)
    .where(eq(users.clerkUserId, clerkUserId))
    .limit(1);
  if (!fallback[0]) {
    throw new Error("Failed to resolve authenticated user identity");
  }
  return fallback[0];
}

/**
 * Function: requireAuthUser
 * Description: Authenticates Clerk session and attaches trusted DB user ID for downstream controller/service calls.
 * Connects to: board.controller.ts, credential.controller.ts, app/api/user/route.ts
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

  const displayName = clerkUser.fullName || clerkUser.firstName || "User";
  const dbUser = await resolveApplicationUser(
    clerkUser.id,
    userEmail,
    displayName,
  );

  return {
    user: {
      id: dbUser.id,
      clerkUserId: clerkUser.id,
      email: userEmail,
      name: displayName,
    },
  };
}
