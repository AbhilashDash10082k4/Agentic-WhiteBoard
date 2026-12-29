/**
 * File: provider.tsx
 * Description: Client user context provider isolating Clerk's useUser hook behind isClerkEnabled so static prerenders without ClerkProvider never throw.
 * Connects to: app/layout.tsx, context/UserContext.ts, components/dashboard/greeting-header.tsx, components/dashboard/recents-section.tsx
 */

"use client";

import React, { useEffect, useState } from "react";
import { httpPost } from "@/lib/http/fetch-json";
import { useUser } from "@clerk/nextjs";
import { UserContext } from "@/context/UserContext";

interface ClerkUserSyncProps {
  onProfileChange: (profile: {
    firstName: string | null;
    fullName: string | null;
    isLoaded: boolean;
  }) => void;
  onUserSynced: (userDetail: any) => void;
}

function ClerkUserSync({ onProfileChange, onUserSynced }: ClerkUserSyncProps) {
  const { user, isLoaded } = useUser();

  useEffect(() => {
    onProfileChange({
      firstName: user?.firstName ?? null,
      fullName: user?.fullName ?? null,
      isLoaded,
    });

    if (isLoaded && user) {
      httpPost("/api/user")
        .then((data) => onUserSynced(data))
        .catch((err) => console.error("Failed to sync user:", err));
    }
  }, [user, isLoaded, onProfileChange, onUserSynced]);

  return null;
}

function Provider({
  children,
  isClerkEnabled = false,
}: {
  children: React.ReactNode;
  isClerkEnabled?: boolean;
}) {
  const [userDetail, setuserDetail] = useState<any>(null);
  const [clerkProfile, setClerkProfile] = useState<{
    firstName: string | null;
    fullName: string | null;
    isLoaded: boolean;
  }>({ firstName: null, fullName: null, isLoaded: false });

  return (
    <UserContext.Provider value={{ userDetail, setuserDetail, clerkProfile }}>
      {isClerkEnabled && (
        <ClerkUserSync
          onProfileChange={setClerkProfile}
          onUserSynced={setuserDetail}
        />
      )}
      <div>{children}</div>
    </UserContext.Provider>
  );
}

export default Provider;
