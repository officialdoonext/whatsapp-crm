"use client";

import { useCallback, useEffect, useState } from "react";
import { format } from "date-fns";
import {
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  FileText,
  Film,
  FolderDown,
  Image as ImageIcon,
  ImageOff,
  Loader2,
  Volume2,
  ZoomIn,
  ZoomOut,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useMediaBlobUrl } from "@/hooks/use-media-blob-url";
import { loadMediaBlob } from "@/lib/media/blob-cache";
import {
  downloadMediaMessage,
  saveMediaMessageAs,
} from "@/lib/media/download";
import { mediaFilename } from "@/lib/media/filename";
import {
  galleryIndexOf,
  type MediaGalleryItem,
  type MediaGalleryKind,
} from "@/lib/media/gallery";

/**
 * Full-featured modal viewer for all inbox conversation attachments:
 * images (with zoom), videos, audio recordings, and documents (PDF,
 * text/code/CSV, images, and downloadable office/archive files).
 */

type Translator = ReturnType<typeof useTranslations>;

const MEDIA_MAX_HEIGHT = "max-h-[72vh]";

const KIND_ICON: Record<MediaGalleryKind, LucideIcon> = {
  image: ImageIcon,
  video: Film,
  audio: Volume2,
  document: FileText,
};

interface MediaLightboxProps {
  items: MediaGalleryItem[];
  activeId: string | null;
  onActiveIdChange: (id: string | null) => void;
  contactLabel: string;
}

export function MediaLightbox({
  items,
  activeId,
  onActiveIdChange,
  contactLabel,
}: MediaLightboxProps) {
  const t = useTranslations("Inbox.mediaViewer");

  const index = galleryIndexOf(items, activeId);
  const item = index >= 0 ? items[index] : null;

  const [zoomedId, setZoomedId] = useState<string | null>(null);
  const zoomed = activeId !== null && zoomedId === activeId;
  const [downloading, setDownloading] = useState(false);
  const [savingAs, setSavingAs] = useState(false);

  const toggleZoom = useCallback(() => {
    setZoomedId((current) => (current === activeId ? null : activeId));
  }, [activeId]);

  const goTo = useCallback(
    (next: number) => {
      const target = items[next];
      if (target) onActiveIdChange(target.messageId);
    },
    [items, onActiveIdChange],
  );

  useEffect(() => {
    if (index < 0) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        goTo(index - 1);
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        goTo(index + 1);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [index, goTo]);

  const handleDownload = useCallback(async () => {
    if (!item || downloading) return;
    setDownloading(true);
    try {
      await downloadMediaMessage(item.message);
    } catch {
      toast.error(t("downloadFailed"));
    } finally {
      setDownloading(false);
    }
  }, [downloading, item, t]);

  const handleSaveAs = useCallback(async () => {
    if (!item || savingAs) return;
    setSavingAs(true);
    try {
      await saveMediaMessageAs(item.message);
    } catch {
      toast.error(t("downloadFailed"));
    } finally {
      setSavingAs(false);
    }
  }, [savingAs, item, t]);

  if (!item) return null;

  const authorLabel = item.fromCustomer ? contactLabel : t("you");
  const timestamp = format(new Date(item.createdAt), "MMM d, yyyy HH:mm");
  const KindIcon = KIND_ICON[item.kind];
  const kindLabel =
    item.kind === "image"
      ? t("kindImage")
      : item.kind === "video"
        ? t("kindVideo")
        : item.kind === "audio"
          ? t("kindAudio")
          : t("kindDocument");

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onActiveIdChange(null);
      }}
    >
      <DialogContent className="flex w-full max-w-[95vw] flex-col gap-4 p-4 sm:p-5 sm:max-w-[min(95vw,64rem)]">
        {/* pr-9 keeps toolbar clear of DialogContent's top-right close button */}
        <DialogHeader className="flex-row flex-wrap items-center justify-between gap-3 border-b border-border pb-3 pr-9">
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="flex flex-wrap items-center gap-2">
              <DialogTitle className="truncate">{authorLabel}</DialogTitle>
              <Badge variant="outline" className="gap-1 text-[11px] font-medium">
                <KindIcon className="size-3 text-primary" />
                {kindLabel}
              </Badge>
              {items.length > 1 && (
                <span className="text-xs tabular-nums text-muted-foreground">
                  {t("counter", { index: index + 1, total: items.length })}
                </span>
              )}
            </div>
            <DialogDescription className="truncate text-xs">
              {item.filename} &middot; {timestamp}
            </DialogDescription>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {item.kind === "image" && (
              <ToolbarButton
                icon={zoomed ? ZoomOut : ZoomIn}
                label={zoomed ? t("zoomOut") : t("zoomIn")}
                onClick={toggleZoom}
              />
            )}
            <a
              href={item.url}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={t("openOriginal")}
              title={t("openOriginal")}
              className="flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-card-2 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <ExternalLink className="h-4 w-4" />
            </a>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleSaveAs}
              disabled={savingAs}
              className="h-8 gap-1.5"
            >
              {savingAs ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <FolderDown className="h-3.5 w-3.5" />
              )}
              <span className="hidden sm:inline">{t("saveAs")}</span>
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={handleDownload}
              disabled={downloading}
              className="h-8 gap-1.5"
            >
              {downloading ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Download className="h-3.5 w-3.5" />
              )}
              <span>{t("download")}</span>
            </Button>
          </div>
        </DialogHeader>

        <div className="relative flex min-h-[220px] items-center justify-center">
          {item.kind === "image" ? (
            <LightboxImage
              item={item}
              zoomed={zoomed}
              onToggleZoom={toggleZoom}
              t={t}
            />
          ) : item.kind === "video" ? (
            <div className="flex w-full items-center justify-center overflow-hidden rounded-xl border border-border bg-black">
              <video
                key={item.url}
                src={item.url}
                controls
                preload="metadata"
                className={cn(MEDIA_MAX_HEIGHT, "w-full rounded-lg")}
              />
            </div>
          ) : item.kind === "audio" ? (
            <LightboxAudio
              item={item}
              onDownload={handleDownload}
              downloading={downloading}
              t={t}
            />
          ) : (
            <LightboxDocument
              item={item}
              onDownload={handleDownload}
              onSaveAs={handleSaveAs}
              downloading={downloading}
              savingAs={savingAs}
              t={t}
            />
          )}

          {items.length > 1 && (
            <>
              <NavButton
                side="left"
                icon={ChevronLeft}
                label={t("previous")}
                disabled={index <= 0}
                onClick={() => goTo(index - 1)}
              />
              <NavButton
                side="right"
                icon={ChevronRight}
                label={t("next")}
                disabled={index >= items.length - 1}
                onClick={() => goTo(index + 1)}
              />
            </>
          )}
        </div>

        {item.caption && item.kind !== "document" && (
          <p className="max-h-24 overflow-y-auto rounded-lg border border-border bg-card-2 px-3 py-2 whitespace-pre-wrap break-words text-sm text-foreground">
            {item.caption}
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
}

function LightboxImage({
  item,
  zoomed,
  onToggleZoom,
  t,
}: {
  item: MediaGalleryItem;
  zoomed: boolean;
  onToggleZoom: () => void;
  t: Translator;
}) {
  const { src, status } = useMediaBlobUrl(item.url);
  const [broken, setBroken] = useState(false);

  if (status === "error" || broken) {
    return (
      <div className="flex h-64 w-full min-w-64 flex-col items-center justify-center gap-2 rounded-xl border border-border bg-card-2 text-sm text-muted-foreground">
        <ImageOff className="h-8 w-8" />
        <span>{t("failed")}</span>
      </div>
    );
  }

  if (status !== "ready" || !src) {
    return (
      <div className="flex h-64 w-full min-w-64 items-center justify-center rounded-xl border border-border bg-card-2">
        <div className="h-6 w-6 animate-spin rounded-full border-2 border-primary border-t-transparent" />
      </div>
    );
  }

  return (
    <div className={cn("w-full rounded-xl border border-border bg-card-2/60 p-2", MEDIA_MAX_HEIGHT, zoomed && "overflow-auto")}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={src}
        alt={item.caption || t("imageAlt")}
        onClick={onToggleZoom}
        onError={() => setBroken(true)}
        className={cn(
          "mx-auto block rounded-lg",
          zoomed
            ? "max-w-none cursor-zoom-out"
            : "max-h-[68vh] max-w-full cursor-zoom-in object-contain",
        )}
      />
    </div>
  );
}

function LightboxAudio({
  item,
  onDownload,
  downloading,
  t,
}: {
  item: MediaGalleryItem;
  onDownload: () => void;
  downloading: boolean;
  t: Translator;
}) {
  const filename = mediaFilename(item.message, item.mimeType);

  return (
    <div className="w-full max-w-xl rounded-xl border border-border bg-card-2 p-6 space-y-5">
      <div className="flex items-center gap-3.5">
        <div className="flex size-12 shrink-0 items-center justify-center rounded-xl border border-primary/20 bg-primary-soft text-primary">
          <Volume2 className="size-6" />
        </div>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold text-foreground">{filename}</p>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {item.mimeType || t("kindAudio")}
          </p>
        </div>
      </div>

      <audio
        key={item.url}
        src={item.url}
        controls
        preload="metadata"
        className="w-full"
      />

      <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-4">
        <a
          href={item.url}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-border bg-card px-3 text-xs font-medium text-foreground hover:bg-muted transition-colors"
        >
          <ExternalLink className="h-3.5 w-3.5" />
          {t("openInNewTab")}
        </a>
        <Button type="button" size="sm" onClick={onDownload} disabled={downloading}>
          {downloading ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Download className="h-3.5 w-3.5" />
          )}
          {t("download")}
        </Button>
      </div>
    </div>
  );
}

interface LoadedDocumentState {
  url: string;
  objectUrl: string | null;
  mime: string;
  size: number;
  textContent: string | null;
  failed: boolean;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function isTextDocument(mime: string, filename: string): boolean {
  const lowerMime = mime.toLowerCase();
  const lowerName = filename.toLowerCase();
  return (
    lowerMime.startsWith("text/") ||
    lowerMime === "application/json" ||
    /\.(txt|csv|json|md|log|xml)$/i.test(lowerName)
  );
}

function LightboxDocument({
  item,
  onDownload,
  onSaveAs,
  downloading,
  savingAs,
  t,
}: {
  item: MediaGalleryItem;
  onDownload: () => void;
  onSaveAs: () => void;
  downloading: boolean;
  savingAs: boolean;
  t: Translator;
}) {
  const [loaded, setLoaded] = useState<LoadedDocumentState | null>(null);

  useEffect(() => {
    let cancelled = false;
    let mintedUrl: string | null = null;

    loadMediaBlob(item.url)
      .then(async (blob) => {
        if (cancelled) return;
        const mime = (blob.type || item.mimeType || "application/octet-stream")
          .split(";")[0]
          .trim()
          .toLowerCase();
        const resolvedName = mediaFilename(item.message, mime);
        mintedUrl = URL.createObjectURL(blob);

        let textContent: string | null = null;
        if (isTextDocument(mime, resolvedName) && blob.size <= 512 * 1024) {
          textContent = await blob.text();
        }

        if (cancelled) {
          if (mintedUrl) URL.revokeObjectURL(mintedUrl);
          return;
        }

        setLoaded({
          url: item.url,
          objectUrl: mintedUrl,
          mime,
          size: blob.size,
          textContent,
          failed: false,
        });
      })
      .catch(() => {
        if (cancelled) return;
        setLoaded({
          url: item.url,
          objectUrl: null,
          mime: item.mimeType || "",
          size: 0,
          textContent: null,
          failed: true,
        });
      });

    return () => {
      cancelled = true;
      if (mintedUrl) URL.revokeObjectURL(mintedUrl);
    };
  }, [item.url, item.message, item.mimeType]);

  const current = loaded?.url === item.url ? loaded : null;
  const resolvedName = mediaFilename(item.message, current?.mime || item.mimeType);
  const resolvedMime = current?.mime || item.mimeType || "";
  const isPdf =
    resolvedMime.includes("pdf") || resolvedName.toLowerCase().endsWith(".pdf");
  const isImageDoc =
    resolvedMime.startsWith("image/") ||
    /\.(png|jpe?g|webp|gif|svg)$/i.test(resolvedName);

  if (!current) {
    return (
      <div className="flex h-72 w-full flex-col items-center justify-center gap-3 rounded-xl border border-border bg-card-2">
        <Loader2 className="h-6 w-6 animate-spin text-primary" />
        <p className="text-xs text-muted-foreground">{t("loadingPreview")}</p>
      </div>
    );
  }

  if (!current.failed && isPdf && current.objectUrl) {
    return (
      <iframe
        src={`${current.objectUrl}#view=FitH`}
        title={resolvedName}
        className="h-[70vh] w-full rounded-xl border border-border bg-white"
      />
    );
  }

  if (!current.failed && isImageDoc && current.objectUrl) {
    return (
      <div className="flex w-full items-center justify-center rounded-xl border border-border bg-card-2 p-3">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={current.objectUrl}
          alt={resolvedName}
          className="max-h-[68vh] max-w-full rounded-lg object-contain"
        />
      </div>
    );
  }

  if (!current.failed && current.textContent !== null) {
    return (
      <div className="w-full rounded-xl border border-border bg-card-2">
        <div className="flex items-center justify-between border-b border-border px-4 py-2 text-xs text-muted-foreground">
          <span className="truncate font-mono">{resolvedName}</span>
          {current.size > 0 && (
            <span className="shrink-0 tabular-nums">{formatBytes(current.size)}</span>
          )}
        </div>
        <pre className="max-h-[62vh] overflow-auto p-4 font-mono text-xs leading-relaxed text-foreground whitespace-pre-wrap break-words">
          {current.textContent}
        </pre>
      </div>
    );
  }

  const ext = resolvedName.includes(".")
    ? resolvedName.split(".").pop()?.toUpperCase()
    : "FILE";

  return (
    <div className="flex w-full max-w-lg flex-col items-center rounded-xl border border-border bg-card-2 px-6 py-10 text-center">
      <div className="flex size-14 items-center justify-center rounded-xl border border-primary/20 bg-primary-soft text-primary">
        <FileText className="size-7" />
      </div>

      <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
        <span className="max-w-xs truncate text-sm font-semibold text-foreground">
          {resolvedName}
        </span>
        {ext && <Badge variant="outline">{ext}</Badge>}
      </div>

      <div className="mt-1 flex items-center gap-2 text-xs text-muted-foreground">
        {current.size > 0 && <span className="tabular-nums">{formatBytes(current.size)}</span>}
        {current.size > 0 && resolvedMime && <span>&middot;</span>}
        {resolvedMime && <span>{resolvedMime}</span>}
      </div>

      <p className="mt-3 max-w-sm text-xs leading-relaxed text-muted-foreground">
        {current.failed ? t("failed") : t("previewUnavailable")}
      </p>

      <div className="mt-6 flex flex-wrap items-center justify-center gap-2.5">
        <a
          href={item.url}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-border bg-card px-3.5 text-xs font-medium text-foreground hover:bg-muted transition-colors"
        >
          <ExternalLink className="h-3.5 w-3.5" />
          {t("openInNewTab")}
        </a>
        <Button type="button" variant="outline" size="sm" onClick={onSaveAs} disabled={savingAs}>
          {savingAs ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <FolderDown className="h-3.5 w-3.5" />
          )}
          {t("saveAs")}
        </Button>
        <Button type="button" size="sm" onClick={onDownload} disabled={downloading}>
          {downloading ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Download className="h-3.5 w-3.5" />
          )}
          {t("download")}
        </Button>
      </div>
    </div>
  );
}

function ToolbarButton({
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
      onClick={onClick}
      disabled={busy}
      aria-label={label}
      title={label}
      className="flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-card-2 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-60"
    >
      {busy ? (
        <Loader2 className="h-4 w-4 animate-spin" />
      ) : (
        <Icon className="h-4 w-4" />
      )}
    </button>
  );
}

function NavButton({
  side,
  icon: Icon,
  label,
  disabled,
  onClick,
}: {
  side: "left" | "right";
  icon: LucideIcon;
  label: string;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={label}
      className={cn(
        "absolute top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full border border-border bg-card text-foreground shadow-md transition-colors hover:bg-muted disabled:pointer-events-none disabled:opacity-0",
        side === "left" ? "left-2" : "right-2",
      )}
    >
      <Icon className="h-5 w-5" />
    </button>
  );
}
