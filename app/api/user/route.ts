/**
 * File: route.ts
 * Description: Resolves authenticated user record via stable Clerk identity without querying ownership by mutable email.
 * Connects to: lib/auth.ts, db/schema.ts
 */

import { currentUser } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import { resolveApplicationUser } from "@/lib/auth";

export async function POST() {
  const user = await currentUser();
  const email = user?.primaryEmailAddress?.emailAddress;

  if (!user || !email) {
    return NextResponse.json({ message: "USER not found" }, { status: 401 });
  }

  const dbUser = await resolveApplicationUser(
    user.id,
    email,
    user.fullName ?? "",
  );
  return NextResponse.json(dbUser);
}
