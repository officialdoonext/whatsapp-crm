"use client";

import { useCallback, useEffect, useState } from "react";
import { collection, onSnapshot, query, where } from "firebase/firestore";
import { getFirebaseDb } from "@/lib/firebase/client";
import { createBrowserFirebaseClient as createClient } from "@/lib/firebase/browser-client";
import { useAuth } from "@/hooks/use-auth";
import {
  derivePresence,
  type PresenceRow,
  type PresenceStatus,
  type StoredPresence,
} from "@/lib/presence";

const RE_DERIVE_MS = 15_000;

type PresenceMap = Map<string, PresenceRow>;

interface UsePresenceResult {
  getPresence: (userId: string) => PresenceStatus;
  getRow: (userId: string) => PresenceRow | undefined;
  now: number;
}

export function usePresence(enabled = true): UsePresenceResult {
  const { accountId } = useAuth();
  const [rows, setRows] = useState<PresenceMap>(() => new Map());
  const [now, setNow] = useState(() => Date.now());
  const active = enabled && !!accountId;

  useEffect(() => {
    if (!active || !accountId) return;

    const client = createClient();
    const db = getFirebaseDb();
    let cancelled = false;

    const applyRow = (row: {
      user_id: string;
      status: StoredPresence;
      last_seen_at: string;
    }) => {
      setRows((prev) => {
        const next = new Map(prev);
        next.set(row.user_id, {
          status: row.status,
          last_seen_at: row.last_seen_at,
        });
        return next;
      });
    };

    let unsubSnapshot: (() => void) | null = null;
    try {
      const q = query(
        collection(db, "member_presence"),
        where("account_id", "==", accountId),
      );
      unsubSnapshot = onSnapshot(
        q,
        (snapshot) => {
          for (const change of snapshot.docChanges()) {
            const d = change.doc.data() as {
              user_id?: string;
              status?: StoredPresence;
              last_seen_at?: string;
            };
            const uid = d.user_id || change.doc.id;
            if (change.type === "removed") {
              setRows((prev) => {
                if (!prev.has(uid)) return prev;
                const next = new Map(prev);
                next.delete(uid);
                return next;
              });
            } else if (d.status && d.last_seen_at) {
              applyRow({
                user_id: uid,
                status: d.status,
                last_seen_at: d.last_seen_at,
              });
            }
          }
        },
        () => {
          // Non-fatal if Firestore security rules aren't deployed yet
        },
      );
    } catch {
      // Ignore snapshot init errors
    }

    client
      .from("member_presence")
      .select("user_id, status, last_seen_at")
      .eq("account_id", accountId)
      .then(({ data, error }) => {
        if (cancelled || error || !Array.isArray(data)) return;
        setRows((prev) => {
          const next = new Map(prev);
          for (const r of data as Array<Record<string, unknown>>) {
            const userId = String(r.user_id ?? "");
            if (!userId) continue;
            const incoming: PresenceRow = {
              status: r.status as StoredPresence,
              last_seen_at: String(r.last_seen_at ?? ""),
            };
            const existing = next.get(userId);
            if (
              !existing ||
              new Date(incoming.last_seen_at) >= new Date(existing.last_seen_at)
            ) {
              next.set(userId, incoming);
            }
          }
          return next;
        });
      });

    const tick = setInterval(() => setNow(Date.now()), RE_DERIVE_MS);

    return () => {
      cancelled = true;
      clearInterval(tick);
      unsubSnapshot?.();
    };
  }, [active, accountId]);

  const getRow = useCallback(
    (userId: string): PresenceRow | undefined => rows.get(userId),
    [rows],
  );

  const getPresence = useCallback(
    (userId: string): PresenceStatus => {
      const row = rows.get(userId);
      return derivePresence(row?.status, row?.last_seen_at, now);
    },
    [rows, now],
  );

  return { getPresence, getRow, now };
}
