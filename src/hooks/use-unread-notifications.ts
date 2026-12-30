"use client";

import { useEffect, useState } from "react";
import { collection, onSnapshot, query, where } from "firebase/firestore";
import { getFirebaseDb } from "@/lib/firebase/client";
import { createBrowserFirebaseClient as createClient } from "@/lib/firebase/browser-client";
import { useAuth } from "@/hooks/use-auth";

export function useUnreadNotifications(): number {
  const { accountId } = useAuth();
  const [count, setCount] = useState(0);

  useEffect(() => {
    if (!accountId) return;
    const client = createClient();
    const db = getFirebaseDb();
    let cancelled = false;

    const loadInitial = async () => {
      const { count: unreadCount, error } = await client
        .from("notifications")
        .select("*", { count: "exact", head: true })
        .is("read_at", null);
      if (cancelled || error) return;
      setCount(unreadCount ?? 0);
    };

    void loadInitial();

    let initialized = false;
    let unsubSnapshot: (() => void) | null = null;
    try {
      const q = query(
        collection(db, "notifications"),
        where("account_id", "==", accountId),
      );
      unsubSnapshot = onSnapshot(
        q,
        (snapshot) => {
          if (!initialized) {
            initialized = true;
          }
          let unread = 0;
          for (const d of snapshot.docs) {
            if (!d.data().read_at) unread++;
          }
          setCount(unread);
        },
        () => {
          // Graceful fallback when Firestore client rules aren't deployed yet
        },
      );
    } catch {
      // Ignore snapshot init errors
    }

    const poll = setInterval(() => void loadInitial(), 30_000);

    return () => {
      cancelled = true;
      clearInterval(poll);
      unsubSnapshot?.();
    };
  }, [accountId]);

  return count;
}
