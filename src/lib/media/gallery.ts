import type { Message } from "@/types";
import { mediaFilename } from "./filename";

/**
 * The set of media in a thread that the modal viewer can display and
 * page through, built from the messages the thread already holds.
 *
 * Includes images, videos, audio clips, and documents. Rows with no
 * `media_url` are skipped — that's either media Meta refused to verify
 * or media whose bytes Meta has since expired, which render as
 * "unavailable" inline.
 */

export type MediaGalleryKind = "image" | "video" | "audio" | "document";

export interface MediaGalleryItem {
  /** `messages.id` — the modal viewer's identity for "which one is open". */
  messageId: string;
  url: string;
  kind: MediaGalleryKind;
  /** Resolved filename for document/audio/video display and downloads. */
  filename: string;
  /** Stored MIME type if known on the message row. */
  mimeType?: string;
  /** Caption, when the sender attached one. */
  caption?: string;
  createdAt: string;
  /** Drives the "You" vs contact-name label in the viewer header. */
  fromCustomer: boolean;
  /** The row itself, so a download can derive its filename. */
  message: Message;
}

function galleryKind(message: Message): MediaGalleryKind | null {
  if (message.content_type === "image") return "image";
  if (message.content_type === "video") return "video";
  if (message.content_type === "audio") return "audio";
  if (message.content_type === "document") return "document";
  return null;
}

/**
 * Viewable media in thread order. Order matters — it's what ← / → walk,
 * and the thread hands messages over already sorted by `created_at`.
 */
export function collectMediaGallery(messages: Message[]): MediaGalleryItem[] {
  const items: MediaGalleryItem[] = [];
  for (const message of messages) {
    const kind = galleryKind(message);
    if (!kind || !message.media_url) continue;
    items.push({
      messageId: message.id,
      url: message.media_url,
      kind,
      filename: mediaFilename(message, message.media_type),
      mimeType: message.media_type || undefined,
      caption: message.content_text || undefined,
      createdAt: message.created_at,
      fromCustomer: message.sender_type === "customer",
      message,
    });
  }
  return items;
}

/** Index of a message in the gallery, or -1 when it isn't in it. */
export function galleryIndexOf(
  items: MediaGalleryItem[],
  messageId: string | null,
): number {
  if (!messageId) return -1;
  return items.findIndex((item) => item.messageId === messageId);
}
