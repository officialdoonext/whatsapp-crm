"use client";

import { useEffect, useRef, useCallback, useState } from "react";
import { collection, onSnapshot, query, where } from "firebase/firestore";
import { getFirebaseDb } from "@/lib/firebase/client";
import { useAuth } from "@/hooks/use-auth";
import type { Message, Conversation } from "@/types";

interface RealtimeEvent<T> {
  eventType: "INSERT" | "UPDATE" | "DELETE";
  new: T;
  old: Partial<T>;
}

interface UseRealtimeOptions {
  channelName: string;
  onMessageEvent?: (event: RealtimeEvent<Message>) => void;
  onConversationEvent?: (event: RealtimeEvent<Conversation>) => void;
  enabled?: boolean;
}

export function useRealtime({
  channelName,
  onMessageEvent,
  onConversationEvent,
  enabled = true,
}: UseRealtimeOptions) {
  const { accountId } = useAuth();
  const [isConnected, setIsConnected] = useState(false);
  const unsubRef = useRef<(() => void) | null>(null);

  const onMessageRef = useRef(onMessageEvent);
  const onConversationRef = useRef(onConversationEvent);
  useEffect(() => {
    onMessageRef.current = onMessageEvent;
    onConversationRef.current = onConversationEvent;
  });

  useEffect(() => {
    if (!enabled || !accountId) {
      return;
    }

    const db = getFirebaseDb();
    let msgsInitialized = false;
    let convsInitialized = false;

    const msgQuery = query(
      collection(db, "messages"),
      where("account_id", "==", accountId),
    );
    const convQuery = query(
      collection(db, "conversations"),
      where("account_id", "==", accountId),
    );

    const unsubMsgs = onSnapshot(
      msgQuery,
      (snapshot) => {
        setIsConnected(true);
        if (!msgsInitialized) {
          msgsInitialized = true;
          return;
        }
        for (const change of snapshot.docChanges()) {
          const data = { id: change.doc.id, ...change.doc.data() } as Message;
          if (change.type === "added") {
            onMessageRef.current?.({ eventType: "INSERT", new: data, old: {} });
          } else if (change.type === "modified") {
            onMessageRef.current?.({ eventType: "UPDATE", new: data, old: {} });
          } else if (change.type === "removed") {
            onMessageRef.current?.({
              eventType: "DELETE",
              new: data,
              old: { id: change.doc.id },
            });
          }
        }
      },
      () => {
        setIsConnected(false);
      },
    );

    const unsubConvs = onSnapshot(
      convQuery,
      (snapshot) => {
        setIsConnected(true);
        if (!convsInitialized) {
          convsInitialized = true;
          return;
        }
        for (const change of snapshot.docChanges()) {
          const data = {
            id: change.doc.id,
            ...change.doc.data(),
          } as Conversation;
          if (change.type === "added") {
            onConversationRef.current?.({
              eventType: "INSERT",
              new: data,
              old: {},
            });
          } else if (change.type === "modified") {
            onConversationRef.current?.({
              eventType: "UPDATE",
              new: data,
              old: {},
            });
          } else if (change.type === "removed") {
            onConversationRef.current?.({
              eventType: "DELETE",
              new: data,
              old: { id: change.doc.id },
            });
          }
        }
      },
      () => {
        setIsConnected(false);
      },
    );

    const teardown = () => {
      unsubMsgs();
      unsubConvs();
    };
    unsubRef.current = teardown;

    return () => {
      teardown();
      unsubRef.current = null;
      setIsConnected(false);
    };
  }, [channelName, enabled, accountId]);

  const unsubscribe = useCallback(() => {
    if (unsubRef.current) {
      unsubRef.current();
      unsubRef.current = null;
      setIsConnected(false);
    }
  }, []);

  return { isConnected: enabled && !!accountId && isConnected, unsubscribe };
}
