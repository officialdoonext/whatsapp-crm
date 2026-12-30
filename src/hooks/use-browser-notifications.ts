"use client";

import { useEffect, useRef, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { collection, onSnapshot, query, where } from "firebase/firestore";
import { getFirebaseDb } from "@/lib/firebase/client";
import { createBrowserFirebaseClient as createClient } from "@/lib/firebase/browser-client";
import { useAuth } from "@/hooks/use-auth";
import type { Message } from "@/types";
import {
  DEFAULT_NOTIFICATION_LABELS,
  buildNotificationContent,
  conversationHref,
  getNotificationPermission,
  pickContactDisplayName,
  readBrowserNotifyPref,
  shouldNotifyForMessage,
  subscribeBrowserNotifyPref,
  viewedConversationFromLocation,
  type NotificationLabels,
} from "@/lib/notifications/browser-notify";

const serverSnapshot = () => false;

export function useBrowserNotifyPref(): boolean {
  return useSyncExternalStore(
    subscribeBrowserNotifyPref,
    readBrowserNotifyPref,
    serverSnapshot,
  );
}

export function useBrowserNotifications(): void {
  const { accountId } = useAuth();
  const enabled = useBrowserNotifyPref();
  const router = useRouter();
  const t = useTranslations("Settings.browserNotifications.labels");

  const labelsRef = useRef<NotificationLabels>(DEFAULT_NOTIFICATION_LABELS);
  useEffect(() => {
    labelsRef.current = {
      fallbackTitle: t("fallbackTitle"),
      image: t("image"),
      audio: t("audio"),
      video: t("video"),
      document: t("document"),
      location: t("location"),
      template: t("template"),
    };
  });

  const seenRef = useRef<Map<string, number>>(new Map());

  useEffect(() => {
    if (!enabled || !accountId) return;
    if (getNotificationPermission() === "unsupported") return;

    const client = createClient();
    const db = getFirebaseDb();
    let cancelled = false;
    let initialized = false;

    const notify = async (msg: Message) => {
      const { data } = await client
        .from("conversations")
        .select("contact:contacts(name, wa_username, phone)")
        .eq("id", msg.conversation_id)
        .maybeSingle();
      if (cancelled) return;

      const contact = (data as {
        contact?: { name?: string | null; wa_username?: string | null; phone?: string | null } | null;
      } | null)?.contact;
      const { title, body } = buildNotificationContent(
        msg,
        pickContactDisplayName(contact),
        labelsRef.current,
      );

      try {
        const notification = new Notification(title, {
          body,
          tag: msg.conversation_id,
          icon: "/icon",
        });
        notification.onclick = () => {
          window.focus();
          router.push(conversationHref(msg.conversation_id));
          notification.close();
        };
      } catch (err) {
        console.error("[useBrowserNotifications] failed to show:", err);
      }
    };

    const q = query(
      collection(db, "messages"),
      where("account_id", "==", accountId),
    );
    const unsub = onSnapshot(
      q,
      (snapshot) => {
        if (!initialized) {
          initialized = true;
          return;
        }
        if (getNotificationPermission() !== "granted") return;
        for (const change of snapshot.docChanges()) {
          if (change.type !== "added") continue;
          const msg = { id: change.doc.id, ...change.doc.data() } as Message;
          const shouldNotify = shouldNotifyForMessage(msg, {
            documentVisible: document.visibilityState === "visible",
            viewingConversationId: viewedConversationFromLocation(
              window.location.pathname,
              window.location.search,
            ),
            seen: seenRef.current,
          });
          if (shouldNotify) {
            void notify(msg);
          }
        }
      },
      () => {
        // Ignore permission errors cleanly when client rules are pending
      },
    );

    return () => {
      cancelled = true;
      unsub();
    };
  }, [enabled, accountId, router]);
}
