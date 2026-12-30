"use client";

import { useEffect, useRef, useState } from "react";
import { collection, onSnapshot, query, where } from "firebase/firestore";
import { getFirebaseDb } from "@/lib/firebase/client";
import { createBrowserFirebaseClient as createClient } from "@/lib/firebase/browser-client";
import { useAuth } from "@/hooks/use-auth";
import type { Conversation } from "@/types";

export function useTotalUnread(): number {
  const { accountId } = useAuth();
  const [total, setTotal] = useState(0);
  const countsRef = useRef<Map<string, number>>(new Map());

  useEffect(() => {
    if (!accountId) return;
    const client = createClient();
    const db = getFirebaseDb();
    let cancelled = false;

    const recount = () => {
      let sum = 0;
      for (const n of countsRef.current.values()) if (n > 0) sum += 1;
      setTotal(sum);
    };

    const loadInitial = async () => {
      const { data, error } = await client
        .from("conversations")
        .select("id, unread_count");
      if (cancelled || error || !Array.isArray(data)) return;

      const map = new Map<string, number>();
      for (const row of data as Array<{ id: string; unread_count: number }>) {
        map.set(row.id, row.unread_count ?? 0);
      }
      countsRef.current = map;
      recount();
    };

    void loadInitial();

    let initialized = false;
    let unsubSnapshot: (() => void) | null = null;
    try {
      const q = query(
        collection(db, "conversations"),
        where("account_id", "==", accountId),
      );
      unsubSnapshot = onSnapshot(
        q,
        (snapshot) => {
          if (!initialized) {
            initialized = true;
            const map = new Map<string, number>();
            for (const d of snapshot.docs) {
              map.set(d.id, Number(d.data().unread_count ?? 0));
            }
            countsRef.current = map;
            recount();
            return;
          }
          for (const change of snapshot.docChanges()) {
            const row = { id: change.doc.id, ...change.doc.data() } as Conversation;
            if (change.type === "removed") {
              countsRef.current.delete(change.doc.id);
            } else {
              countsRef.current.set(row.id, row.unread_count ?? 0);
            }
          }
          recount();
        },
        () => {
          // Graceful fallback via periodic poll when Firestore rules aren't deployed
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

  return total;
}
