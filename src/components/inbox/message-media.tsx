"use client";

import { useCallback, useState } from "react";
import {
  Download,
  ExternalLink,
  FileText,
  FolderDown,
  ImageOff,
  Loader2,
  Maximize2,
  Play,
  Volume2,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import { cn } from "@/lib/utils";
import type { Message } from "@/types";
import {
  downloadMediaMessage,
  saveMediaMessageAs,
} from "@/lib/media/download";
import { mediaFilename } from "@/lib/media/filename";
import { useMediaBlobUrl } from "@/hooks/use-media-blob-url";

/**
 * The media renderers behind `<MessageBubble>`'s image / video / audio /
 * document cases. Every attachment supports clicking to open in the
 * modal viewer (`MediaLightbox`) as well as one-click downloading.
 */

type Translator = ReturnType<typeof useTranslations>;

/** Inline media size cap, shared so image and video bubbles align cleanly. */
const MEDIA_BOX = "max-h-64 max-w-60";

export function MediaUnavailable({
  label,
  t,
}: {
  label: string;
  t: Translator;
}) {
  return (
    <div className="flex items-center gap-2 rounded-lg bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
      <ImageOff className="h-4 w-4 shrink-0 text-muted-foreground" />
      <span>{t("unavailable", { label })}</span>
    </div>
  );
}

function useMediaDownload(message: Message, t: Translator) {
  const [downloading, setDownloading] = useState(false);
  const [savingAs, setSavingAs] = useState(false);

  const download = useCallback(async () => {
    if (downloading) return;
    setDownloading(true);
    try {
      await downloadMediaMessage(message);
    } catch {
      toast.error(t("downloadFailed"));
    } finally {
      setDownloading(false);
    }
  }, [downloading, message, t]);

  const saveAs = useCallback(async () => {
    if (savingAs) return;
    setSavingAs(true);
    try {
      await saveMediaMessageAs(message);
    } catch {
      toast.error(t("downloadFailed"));
    } finally {
      setSavingAs(false);
    }
  }, [savingAs, message, t]);

  return { downloading, download, savingAs, saveAs };
}

function MediaActionButton({
  icon: Icon,
  label,
  onClick,
  busy = false,
}: {
  icon: LucideIcon;
  label: string;
  onClick: () => void;
  busy?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      disabled={busy}
      aria-label={label}
      title={label}
      className="flex h-7 w-7 items-center justify-center rounded-full border border-border/70 bg-card/90 text-foreground shadow-sm transition-colors hover:bg-card disabled:opacity-60"
    >
      {busy ? (
        <Loader2 className="h-3.5 w-3.5 animate-spin" />
      ) : (
        <Icon className="h-3.5 w-3.5" />
      )}
    </button>
  );
}

function MediaPlaceholder({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex h-40 w-60 items-center justify-center rounded-lg bg-muted">
      {children}
    </div>
  );
}

export function MediaImageBubble({
  message,
  onOpen,
  t,
}: {
  message: Message;
  onOpen?: () => void;
  t: Translator;
}) {
  const { src, status } = useMediaBlobUrl(message.media_url);
  const [broken, setBroken] = useState(false);
  const { downloading, download } = useMediaDownload(message, t);

  if (status === "error" || broken) {
    return (
      <MediaPlaceholder>
        <ImageOff className="h-8 w-8 text-muted-foreground" />
      </MediaPlaceholder>
    );
  }

  if (status !== "ready" || !src) {
    return (
      <MediaPlaceholder>
        <div className="h-5 w-5 animate-spin rounded-full border-2 border-primary border-t-transparent" />
      </MediaPlaceholder>
    );
  }

  const image = (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src}
      alt={t("imageAlt")}
      className={cn(MEDIA_BOX, "rounded-lg object-contain")}
      onError={() => setBroken(true)}
    />
  );

  return (
    <div className="group/media relative w-fit">
      {onOpen ? (
        <button
          data-allow-tall="true"
          type="button"
          onClick={onOpen}
          aria-label={t("viewImage")}
          className="block h-auto cursor-zoom-in rounded-lg outline-none ring-offset-2 ring-offset-transparent focus-visible:ring-2 focus-visible:ring-ring"
        >
          {image}
        </button>
      ) : (
        image
      )}
      <div className="absolute bottom-2 right-2 opacity-0 transition-opacity group-hover/media:opacity-100 group-focus-within/media:opacity-100">
        <MediaActionButton
          icon={Download}
          label={t("download")}
          onClick={download}
          busy={downloading}
        />
      </div>
    </div>
  );
}

export function MediaVideoBubble({
  message,
  onOpen,
  t,
}: {
  message: Message;
  onOpen?: () => void;
  t: Translator;
}) {
  const { downloading, download } = useMediaDownload(message, t);

  return (
    <div className="group/media relative w-fit overflow-hidden rounded-lg bg-black/85">
      {onOpen ? (
        <button
          data-allow-tall="true"
          type="button"
          onClick={onOpen}
          aria-label={t("expandVideo")}
          className="relative block h-auto cursor-pointer rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <video
            src={message.media_url}
            preload="metadata"
            muted
            playsInline
            className={cn(MEDIA_BOX, "block rounded-lg object-cover opacity-90 transition-opacity group-hover/media:opacity-100")}
          />
          <span
            aria-hidden
            className="absolute inset-0 flex items-center justify-center"
          >
            <span className="flex size-11 items-center justify-center rounded-full border border-white/25 bg-black/65 text-white shadow-md transition-transform group-hover/media:scale-105">
              <Play className="ml-0.5 size-5 fill-current" />
            </span>
          </span>
        </button>
      ) : (
        <video
          src={message.media_url}
          controls
          preload="metadata"
          className={cn(MEDIA_BOX, "rounded-lg")}
        />
      )}
      <div className="absolute right-2 top-2 flex gap-1">
        {onOpen && (
          <MediaActionButton
            icon={Maximize2}
            label={t("expandVideo")}
            onClick={onOpen}
          />
        )}
        <MediaActionButton
          icon={Download}
          label={t("download")}
          onClick={download}
          busy={downloading}
        />
      </div>
    </div>
  );
}

export function MediaAudioBubble({
  message,
  onOpen,
  t,
}: {
  message: Message;
  onOpen?: () => void;
  t: Translator;
}) {
  const { downloading, download } = useMediaDownload(message, t);
  const label = mediaFilename(message, message.media_type);

  return (
    <div className="space-y-1.5">
      {onOpen && (
        <button
          type="button"
          onClick={onOpen}
          className="flex w-full items-center justify-between gap-2 rounded-md bg-black/5 dark:bg-white/5 px-2.5 py-1.5 text-left text-xs font-medium transition-colors hover:bg-black/10 dark:hover:bg-white/10"
          title={t("openAudio")}
        >
          <span className="flex min-w-0 items-center gap-1.5">
            <Volume2 className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">{label}</span>
          </span>
          <Maximize2 className="h-3 w-3 shrink-0 opacity-75" />
        </button>
      )}
      <div className="flex items-center gap-2">
        <audio src={message.media_url} controls className="max-w-56 sm:max-w-60" />
        <MediaActionButton
          icon={Download}
          label={t("download")}
          onClick={download}
          busy={downloading}
        />
      </div>
    </div>
  );
}

export function MediaDocumentBubble({
  message,
  onOpen,
  t,
}: {
  message: Message;
  onOpen?: () => void;
  t: Translator;
}) {
  const { savingAs, saveAs } = useMediaDownload(message, t);
  const resolvedName =
    message.content_text ||
    mediaFilename(message, message.media_type) ||
    t("document");
  const ext = resolvedName.includes(".")
    ? resolvedName.split(".").pop()?.slice(0, 6).toUpperCase()
    : null;
  const subLabel = ext ? `${ext} · ${t("document")}` : t("document");

  return (
    <div className="w-60 sm:w-68 overflow-hidden rounded-lg border border-black/10 dark:border-white/15 bg-black/5 dark:bg-white/5">
      {/* Top document info area — clicking opens in modal */}
      {onOpen ? (
        <button
          data-allow-tall="true"
          type="button"
          onClick={onOpen}
          title={t("openDocument")}
          className="flex h-auto w-full items-center gap-3 px-3 py-2.5 text-left transition-colors hover:bg-black/5 dark:hover:bg-white/5"
        >
          <div className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-black/10 dark:border-white/15 bg-card text-primary">
            <FileText className="h-4.5 w-4.5" />
          </div>
          <div className="min-w-0 flex-1">
            <p className="truncate text-xs sm:text-sm font-medium">
              {resolvedName}
            </p>
            <p className="mt-0.5 truncate text-[11px] opacity-70">{subLabel}</p>
          </div>
        </button>
      ) : (
        <div className="flex items-center gap-3 px-3 py-2.5">
          <div className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-black/10 dark:border-white/15 bg-card text-primary">
            <FileText className="h-4.5 w-4.5" />
          </div>
          <div className="min-w-0 flex-1">
            <p className="truncate text-xs sm:text-sm font-medium">
              {resolvedName}
            </p>
            <p className="mt-0.5 truncate text-[11px] opacity-70">{subLabel}</p>
          </div>
        </div>
      )}

      {/* WhatsApp-style bottom action bar: Open | Save as... */}
      <div className="grid grid-cols-2 divide-x divide-black/10 dark:divide-white/15 border-t border-black/10 dark:border-white/15 bg-black/[0.03] dark:bg-white/[0.03]">
        {onOpen ? (
          <button
            type="button"
            onClick={onOpen}
            className="flex h-8 items-center justify-center gap-1.5 text-xs font-medium transition-colors hover:bg-black/5 dark:hover:bg-white/10"
          >
            <ExternalLink className="h-3.5 w-3.5" />
            <span>{t("open")}</span>
          </button>
        ) : (
          <a
            href={message.media_url}
            target="_blank"
            rel="noopener noreferrer"
            className="flex h-8 items-center justify-center gap-1.5 text-xs font-medium transition-colors hover:bg-black/5 dark:hover:bg-white/10"
          >
            <ExternalLink className="h-3.5 w-3.5" />
            <span>{t("open")}</span>
          </a>
        )}
        <button
          type="button"
          onClick={saveAs}
          disabled={savingAs}
          className="flex h-8 items-center justify-center gap-1.5 text-xs font-medium transition-colors hover:bg-black/5 dark:hover:bg-white/10 disabled:opacity-60"
        >
          {savingAs ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <FolderDown className="h-3.5 w-3.5" />
          )}
          <span>{t("saveAs")}</span>
        </button>
      </div>
    </div>
  );
}
