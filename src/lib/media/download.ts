import type { Message } from "@/types";
import { loadMediaBlob, MediaResponseError } from "./blob-cache";
import { mediaFilename } from "./filename";
import { getT } from "@/lib/i18n/translate";

const t = getT("LibErrors");

interface FileSystemWritable {
  write: (data: Blob) => Promise<void>;
  close: () => Promise<void>;
}

interface SaveFileHandle {
  createWritable: () => Promise<FileSystemWritable>;
}

interface SaveFilePickerOptions {
  suggestedName?: string;
  types?: Array<{
    description?: string;
    accept: Record<string, string[]>;
  }>;
}

type ShowSaveFilePicker = (
  options?: SaveFilePickerOptions,
) => Promise<SaveFileHandle>;

async function resolveMediaBlob(message: Message): Promise<{
  blob: Blob;
  filename: string;
} | null> {
  const url = message.media_url;
  if (!url) throw new Error(t("media.noAttachment"));

  let blob: Blob;
  try {
    blob = await loadMediaBlob(url);
  } catch (error) {
    if (error instanceof MediaResponseError) throw error;
    if (openInNewTab(url)) return null;
    throw error;
  }

  return {
    blob,
    filename: mediaFilename(message, blob.type),
  };
}

function triggerBlobDownload(blob: Blob, filename: string): void {
  const objectUrl = URL.createObjectURL(blob);
  try {
    clickAnchor({
      href: objectUrl,
      download: filename,
    });
  } finally {
    // Revoking in the same tick can cancel the download in Safari.
    setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
  }
}

/**
 * Save a chat attachment directly to the user's Downloads folder.
 */
export async function downloadMediaMessage(message: Message): Promise<void> {
  const resolved = await resolveMediaBlob(message);
  if (!resolved) return;
  triggerBlobDownload(resolved.blob, resolved.filename);
}

/**
 * WhatsApp-style "Save as..." prompt. Uses the browser File System Access
 * API (`showSaveFilePicker`) when available so the user can choose folder
 * and filename; falls back to standard browser download elsewhere.
 *
 * Returns `false` if the user dismissed the Save As dialog, `true` otherwise.
 */
export async function saveMediaMessageAs(message: Message): Promise<boolean> {
  const resolved = await resolveMediaBlob(message);
  if (!resolved) return true;

  const picker =
    typeof window !== "undefined"
      ? (window as unknown as { showSaveFilePicker?: ShowSaveFilePicker })
          .showSaveFilePicker
      : undefined;

  if (typeof picker === "function") {
    const extMatch = /\.([A-Za-z0-9]{1,8})$/.exec(resolved.filename);
    const mime = resolved.blob.type?.split(";")[0].trim();
    const types =
      mime && extMatch
        ? [{ accept: { [mime]: [`.${extMatch[1].toLowerCase()}`] } }]
        : undefined;

    try {
      const handle = await picker({
        suggestedName: resolved.filename,
        ...(types ? { types } : {}),
      });
      const writable = await handle.createWritable();
      await writable.write(resolved.blob);
      await writable.close();
      return true;
    } catch (error) {
      // User clicked Cancel in the OS Save As dialog — not an error.
      if (
        error &&
        typeof error === "object" &&
        "name" in error &&
        (error as { name?: string }).name === "AbortError"
      ) {
        return false;
      }
      // SecurityError (e.g. non-secure context or blocked picker) → fall back
      // to regular browser download instead of failing.
    }
  }

  triggerBlobDownload(resolved.blob, resolved.filename);
  return true;
}

function openInNewTab(url: string): boolean {
  if (typeof document === "undefined") return false;
  clickAnchor({ href: url, target: "_blank" });
  return true;
}

/**
 * Programmatic anchor click. An anchor is used rather than `window.open`
 * because it isn't subject to the popup blocker, and because `download`
 * only exists on anchors.
 */
function clickAnchor(attrs: {
  href: string;
  download?: string;
  target?: string;
}): void {
  const a = document.createElement("a");
  a.href = attrs.href;
  if (attrs.download) a.download = attrs.download;
  if (attrs.target) {
    a.target = attrs.target;
    a.rel = "noopener noreferrer";
  }
  a.style.display = "none";
  document.body.appendChild(a);
  a.click();
  a.remove();
}
