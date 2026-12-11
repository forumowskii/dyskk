import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Download,
  Loader2,
  Maximize2,
  Minus,
  Plus,
  Printer,
  Search,
  Sparkles,
  Star,
  X,
} from 'lucide-react';
import type { DriveFile } from '../types/drive';
import { isBrowserOnlyDriveMode, normalizeShareCode } from '../firebase';
import {
  downloadAuthorizedFile,
  getCachedThumbnailUrlForFile,
  hasThumbnailFailed,
  preloadAuthorizedMediaUrl,
  useAuthorizedMediaUrl,
} from '../utils/authorizedMedia';
import {
  formatBytes,
  formatDate,
  getEffectiveMimeType,
  getFileIconMeta,
  getSafeGoogleThumbnailUrl,
  isArchiveFile,
  isAudioFile,
  isBrowserNativeImage,
  isCsvFile,
  isHeicFile,
  isPreviewableImage,
  isPreviewablePdf,
  isTextPreviewFile,
  isVideoFile,
} from '../utils/formatters';
import { fetchRawFileBlobForItem } from '../utils/contentPreview';
import { convertHeicBlobToJpeg, isRawHeicBlob, prewarmHeicDecoder } from '../utils/heicDecoder';
import { saveBlobOnDevice } from '../utils/mobileDownload';
import { fetchPublicSharedFileBlob, loadPublicMediaBlob } from '../utils/publicShareMedia';
import { GoogleDriveAudioPlayer } from './GoogleDriveAudioPlayer';
import {
  ArchiveExplorerView,
  CsvPreviewView,
  TextPreviewView,
} from './RichFileContentViews';

const AUTO_LOAD_ORIGINAL_MAX_BYTES = 15 * 1024 * 1024; // 15 MB

interface PreviewModalProps {
  file: DriveFile;
  isStarred?: boolean;
  onToggleStar?: () => void;
  hasPrev: boolean;
  hasNext: boolean;
  prevFileId?: string | null;
  nextFileId?: string | null;
  prevFile?: DriveFile | null;
  nextFile?: DriveFile | null;
  currentIndex: number;
  totalCount: number;
  onPrev: () => void;
  onNext: () => void;
  onClose: () => void;
}

export function PreviewModal({
  file,
  isStarred = false,
  onToggleStar,
  hasPrev,
  hasNext,
  prevFileId,
  nextFileId,
  prevFile,
  nextFile,
  currentIndex,
  totalCount,
  onPrev,
  onNext,
  onClose,
}: PreviewModalProps) {
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState(false);
  const [openMenu, setOpenMenu] = useState<'file' | 'view' | null>(null);
  const [forceLoadOriginal, setForceLoadOriginal] = useState(false);
  const menuContainerRef = useRef<HTMLDivElement | null>(null);
  const dragStartRef = useRef<{
    mouseX: number;
    mouseY: number;
    panX: number;
    panY: number;
  } | null>(null);
  const touchGestureRef = useRef<{
    startX: number;
    startY: number;
    panX: number;
    panY: number;
    mode: 'pan' | 'swipe';
    lastTapAt: number;
  } | null>(null);

  const [fullImgFailed, setFullImgFailed] = useState(false);
  const [fastImgFailed, setFastImgFailed] = useState(false);
  const [stage0ImgFailed, setStage0ImgFailed] = useState(false);
  const [directThumbFailed, setDirectThumbFailed] = useState(false);
  const [audioPlaybackFailed, setAudioPlaybackFailed] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [richBlob, setRichBlob] = useState<Blob | null>(null);
  const [richLoading, setRichLoading] = useState(false);
  const [richError, setRichError] = useState<string | null>(null);

  const effectiveMime = getEffectiveMimeType(file.mimeType, file.shortcutDetails);
  const isImg = isPreviewableImage(effectiveMime, file.name);
  const isAudio = !isImg && isAudioFile(effectiveMime, file.name);
  const isVideo = !isImg && !isAudio && isVideoFile(effectiveMime, file.name);
  const isDocPdf = !isImg && !isAudio && !isVideo && isPreviewablePdf(effectiveMime);
  const isCsv = !isImg && !isAudio && !isVideo && !isDocPdf && isCsvFile(effectiveMime, file.name);
  const isArchive =
    !isImg && !isAudio && !isVideo && !isDocPdf && !isCsv && isArchiveFile(effectiveMime, file.name);
  const isText =
    !isImg &&
    !isAudio &&
    !isVideo &&
    !isDocPdf &&
    !isCsv &&
    !isArchive &&
    isTextPreviewFile(effectiveMime, file.name);
  const isRichBlobMode = isCsv || isArchive || isText;
  const isUnsupportedPreview = !isImg && !isAudio && !isVideo && !isDocPdf && !isRichBlobMode;
  const isHeic = isHeicFile(effectiveMime, file.name);
  const isNativeImg = isBrowserNativeImage(effectiveMime, file.name);
  const numericSize = Number(file.size) || 0;
  const isLargeOriginal =
    isImg && (isNativeImg || isHeic) && numericSize > AUTO_LOAD_ORIGINAL_MAX_BYTES;
  const shouldLoadOriginal =
    isAudio ||
    isVideo ||
    isDocPdf ||
    (isImg && isNativeImg && (!isLargeOriginal || forceLoadOriginal || zoom > 1.1));

  const isExternalShared = Boolean(
    file.sharedCollectionCode && (file.storageOrigin === 'external' || file.id.startsWith('ext-'))
  );
  const extCodeNorm = file.sharedCollectionCode ? normalizeShareCode(file.sharedCollectionCode) : '';

  const {
    Icon: FileTypeIcon,
    colorClass,
    label: fileTypeLabel,
  } = getFileIconMeta(file.mimeType, file.name, file.shortcutDetails);
  const encodedId = encodeURIComponent(file.id);
  const browserOnly = isBrowserOnlyDriveMode();
  const directGoogleThumbUrl =
    !isExternalShared && isImg && browserOnly && !directThumbFailed
      ? getSafeGoogleThumbnailUrl(file.thumbnailLink, 2048)
      : null;

  const cachedStage0 = !isExternalShared && isImg ? getCachedThumbnailUrlForFile(file.id) : null;
  const skipKnownFailedThumb =
    isHeic && hasThumbnailFailed(file.id) && !cachedStage0;

  const [extThumbUrl, setExtThumbUrl] = useState<string | null>(null);
  const [extMediaUrl, setExtMediaUrl] = useState<string | null>(null);
  const [extMediaLoading, setExtMediaLoading] = useState(false);
  const [extMediaError, setExtMediaError] = useState(false);

  const serverExtStreamUrl =
    isExternalShared && !browserOnly && extCodeNorm
      ? `/api/public/shared/${encodeURIComponent(extCodeNorm)}/file/${encodedId}`
      : null;

  useEffect(() => {
    if (!isRichBlobMode) {
      setRichBlob(null);
      setRichLoading(false);
      setRichError(null);
      return;
    }
    let cancelled = false;
    setRichBlob(null);
    setRichLoading(true);
    setRichError(null);
    void fetchRawFileBlobForItem({
      id: file.id,
      name: file.name,
      mimeType: file.mimeType,
      size: file.size,
      shortcutDetails: file.shortcutDetails,
      sharedCollectionCode: file.sharedCollectionCode,
      storageOrigin: file.storageOrigin,
    })
      .then((blob) => {
        if (cancelled) return;
        setRichBlob(blob);
        setRichLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setRichError(err instanceof Error ? err.message : 'Nie udało się wczytać pliku.');
        setRichLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [
    isRichBlobMode,
    file.id,
    file.name,
    file.mimeType,
    file.size,
    file.shortcutDetails,
    file.sharedCollectionCode,
    file.storageOrigin,
  ]);

  useEffect(() => {
    if (!isExternalShared || !extCodeNorm || isUnsupportedPreview || isRichBlobMode) {
      setExtThumbUrl(null);
      setExtMediaUrl(null);
      setExtMediaLoading(false);
      setExtMediaError(false);
      return;
    }
    let cancelled = false;
    let createdThumbUrl: string | null = null;
    let createdMediaUrl: string | null = null;
    setExtThumbUrl(null);
    setExtMediaUrl(null);
    setExtMediaError(false);

    // For video in server mode, native <video> streams directly with Range support
    if (isVideo && serverExtStreamUrl) {
      setExtMediaUrl(serverExtStreamUrl);
      setExtMediaLoading(false);
      return;
    }

    setExtMediaLoading(true);
    void (async () => {
      try {
        if (isImg) {
          const thumbBlob = await loadPublicMediaBlob(extCodeNorm, file.id, {
            preferThumb: true,
            mimeType: effectiveMime,
          });
          if (thumbBlob && !cancelled) {
            createdThumbUrl = URL.createObjectURL(thumbBlob);
            setExtThumbUrl(createdThumbUrl);
          }
        }
        let fullBlob = await loadPublicMediaBlob(extCodeNorm, file.id, {
          preferThumb: false,
          mimeType: effectiveMime,
        });
        if (!fullBlob) {
          throw new Error('Brak pliku w pamięci folderu z kodem.');
        }
        if (await isRawHeicBlob(fullBlob, file.name, effectiveMime)) {
          fullBlob = await convertHeicBlobToJpeg(fullBlob, {
            quality: 0.9,
            maxDimension: 2400,
          });
        }
        if (cancelled) return;
        createdMediaUrl = URL.createObjectURL(fullBlob);
        setExtMediaUrl(createdMediaUrl);
        setExtMediaLoading(false);
      } catch {
        if (cancelled) return;
        setExtMediaLoading(false);
        setExtMediaError(true);
      }
    })();

    return () => {
      cancelled = true;
      if (createdThumbUrl) URL.revokeObjectURL(createdThumbUrl);
      if (createdMediaUrl) URL.revokeObjectURL(createdMediaUrl);
    };
  }, [
    isExternalShared,
    extCodeNorm,
    file.id,
    file.name,
    effectiveMime,
    isUnsupportedPreview,
    isImg,
    isVideo,
    serverExtStreamUrl,
  ]);

  const fastThumbUrl =
    !isExternalShared && isImg && !directGoogleThumbUrl && !skipKnownFailedThumb
      ? `/api/drive/thumbnail/${encodedId}?size=2048`
      : null;

  const fastMedia = useAuthorizedMediaUrl(fastThumbUrl, {
    fileName: file.name,
    mimeType: effectiveMime,
    heicQuality: 0.9,
    maxDimension: 2200,
  });

  const fastThumbUnavailable =
    isExternalShared ||
    Boolean(directGoogleThumbUrl ? directThumbFailed : false) ||
    skipKnownFailedThumb ||
    (!directGoogleThumbUrl && (fastMedia.error || fastImgFailed));

  const shouldLoadHeicOriginal =
    isHeic && (fastThumbUnavailable || forceLoadOriginal || (zoom > 1.1 && !isLargeOriginal));

  const fullPreviewUrl =
    isExternalShared || isUnsupportedPreview || isRichBlobMode
      ? null
      : !isImg
        ? `/api/drive/preview/${encodedId}`
        : isHeic
          ? shouldLoadHeicOriginal
            ? `/api/drive/preview/${encodedId}`
            : null
          : isNativeImg && shouldLoadOriginal
            ? `/api/drive/preview/${encodedId}`
            : null;

  const downloadUrl = `/api/drive/preview/${encodedId}?download=1`;

  const fullMedia = useAuthorizedMediaUrl(fullPreviewUrl, {
    delayMs: isImg && !forceLoadOriginal && !fastThumbUnavailable && zoom <= 1 ? 180 : 0,
    fileName: file.name,
    mimeType: effectiveMime,
    heicQuality: 0.9,
    maxDimension: forceLoadOriginal ? undefined : 2200,
  });

  const fastLoaded = isExternalShared
    ? Boolean(extThumbUrl && !fastImgFailed)
    : Boolean(directGoogleThumbUrl && !directThumbFailed) ||
      Boolean(fastMedia.objectUrl && !fastImgFailed) ||
      Boolean(cachedStage0 && !stage0ImgFailed);
  const fastError = isExternalShared ? Boolean(extMediaError && !extThumbUrl) : fastThumbUnavailable;
  const fullLoaded = isExternalShared
    ? Boolean(extMediaUrl && !fullImgFailed)
    : Boolean(fullMedia.objectUrl && !fullImgFailed);
  const fullError = isExternalShared
    ? extMediaError || fullImgFailed || (isAudio && audioPlaybackFailed)
    : fullMedia.error || fullImgFailed || (isAudio && audioPlaybackFailed);

  useEffect(() => {
    if (isHeic) {
      prewarmHeicDecoder();
    }
  }, [isHeic]);

  // Prefetch adjacent photos (including pre-decoding adjacent HEIC when thumbnail isn't available)
  useEffect(() => {
    if (isExternalShared || !isImg || (!fastLoaded && !fullLoaded)) return;
    const targets: Array<{ id?: string | null; item?: DriveFile | null }> = [
      { id: nextFile?.id || nextFileId, item: nextFile },
      { id: prevFile?.id || prevFileId, item: prevFile },
    ];
    for (const target of targets) {
      if (!target.id) continue;
      if (target.item?.storageOrigin === 'external' || target.id.startsWith('ext-')) continue;
      const targetEnc = encodeURIComponent(target.id);
      const targetItem = target.item;
      const targetEffMime = targetItem
        ? getEffectiveMimeType(targetItem.mimeType, targetItem.shortcutDetails)
        : undefined;
      const targetHeic = targetItem ? isHeicFile(targetEffMime, targetItem.name) : false;
      const directAdjUrl =
        browserOnly && targetItem
          ? getSafeGoogleThumbnailUrl(targetItem.thumbnailLink, 2048)
          : null;

      if (directAdjUrl) {
        const img = new Image();
        img.referrerPolicy = 'no-referrer';
        img.src = directAdjUrl;
        continue;
      }

      if (targetHeic && (hasThumbnailFailed(target.id) || (targetItem && !targetItem.thumbnailLink))) {
        preloadAuthorizedMediaUrl(`/api/drive/preview/${targetEnc}`, {
          fileName: targetItem?.name,
          mimeType: targetEffMime,
          heicQuality: 0.9,
          maxDimension: 2200,
        });
      } else {
        preloadAuthorizedMediaUrl(`/api/drive/thumbnail/${targetEnc}?size=2048`, {
          fileName: targetItem?.name,
          mimeType: targetEffMime,
        });
      }
    }
  }, [isExternalShared, isImg, fastLoaded, fullLoaded, nextFileId, prevFileId, nextFile, prevFile, browserOnly]);

  // Lock background page scroll while lightbox is open
  useEffect(() => {
    const prevBodyOverflow = document.body.style.overflow;
    const prevHtmlOverflow = document.documentElement.style.overflow;
    document.body.style.overflow = 'hidden';
    document.documentElement.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevBodyOverflow;
      document.documentElement.style.overflow = prevHtmlOverflow;
    };
  }, []);

  useEffect(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setIsDragging(false);
    setFullImgFailed(false);
    setFastImgFailed(false);
    setStage0ImgFailed(false);
    setDirectThumbFailed(false);
    setAudioPlaybackFailed(false);
    setDownloadError(null);
    setForceLoadOriginal(false);
    setOpenMenu(null);
  }, [file.id]);

  const handleTriggerDownload = useCallback(() => {
    if (downloading) return;
    setDownloadError(null);
    setDownloading(true);
    void (async () => {
      try {
        if (file.sharedCollectionCode && extCodeNorm) {
          const blob = await fetchPublicSharedFileBlob(extCodeNorm, file);
          if (blob) {
            saveBlobOnDevice(blob, file.name);
            return;
          }
          throw new Error('Nie udało się pobrać pliku.');
        }
        await downloadAuthorizedFile(downloadUrl, file.name);
      } catch (err) {
        setDownloadError(
          err instanceof Error && err.message ? err.message : 'Nie udało się pobrać pliku.'
        );
      } finally {
        setDownloading(false);
      }
    })();
  }, [downloading, file, extCodeNorm, downloadUrl]);

  // Global mouse move / up listeners for smooth dragging
  useEffect(() => {
    if (!isDragging) return;
    const onMouseMove = (e: MouseEvent) => {
      if (!dragStartRef.current) return;
      const dx = e.clientX - dragStartRef.current.mouseX;
      const dy = e.clientY - dragStartRef.current.mouseY;
      setPan({
        x: dragStartRef.current.panX + dx,
        y: dragStartRef.current.panY + dy,
      });
    };
    const onMouseUp = () => {
      setIsDragging(false);
      dragStartRef.current = null;
    };
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
    return () => {
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
    };
  }, [isDragging]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (openMenu) {
          setOpenMenu(null);
        } else {
          onClose();
        }
      } else if (
        (e.key === 'ArrowLeft' || e.key === 'ArrowRight') &&
        ((e.target as HTMLElement | null)?.closest?.('[data-audio-scrubber="true"]') ||
          ['INPUT', 'TEXTAREA', 'SELECT'].includes(
            (e.target as HTMLElement | null)?.tagName || ''
          ))
      ) {
        return;
      } else if (e.key === 'ArrowLeft' && hasPrev) {
        onPrev();
      } else if (e.key === 'ArrowRight' && hasNext) {
        onNext();
      } else if ((e.key === '+' || e.key === '=') && isImg) {
        setZoom((z) => Math.min(4, Number((z + 0.25).toFixed(2))));
      } else if (e.key === '-' && isImg) {
        setZoom((z) => {
          const next = Math.max(0.5, Number((z - 0.25).toFixed(2)));
          if (next <= 1) setPan({ x: 0, y: 0 });
          return next;
        });
      } else if (e.key === '0' && isImg) {
        setZoom(1);
        setPan({ x: 0, y: 0 });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, onPrev, onNext, hasPrev, hasNext, isImg, openMenu]);

  useEffect(() => {
    const handleOutsideClick = (e: MouseEvent) => {
      if (
        menuContainerRef.current &&
        !menuContainerRef.current.contains(e.target as Node)
      ) {
        setOpenMenu(null);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, []);

  const handlePrint = useCallback(() => {
    setOpenMenu(null);
    const srcToPrint = isImg
      ? (!fullImgFailed && fullMedia.objectUrl) ||
        (!fastImgFailed && fastMedia.objectUrl) ||
        (!stage0ImgFailed && cachedStage0) ||
        null
      : fullMedia.objectUrl;
    if (!srcToPrint) return;

    const iframe = document.createElement('iframe');
    iframe.style.position = 'fixed';
    iframe.style.right = '0';
    iframe.style.bottom = '0';
    iframe.style.width = '0';
    iframe.style.height = '0';
    iframe.style.border = '0';

    if (isImg) {
      iframe.srcdoc = `<!doctype html><html><body style="margin:0;display:flex;align-items:center;justify-content:center;min-height:100vh;"><img src="${srcToPrint}" style="max-width:100%;max-height:100vh;object-fit:contain;" onload="window.focus();window.print();" /></body></html>`;
      document.body.appendChild(iframe);
      setTimeout(() => {
        if (document.body.contains(iframe)) document.body.removeChild(iframe);
      }, 60000);
    } else {
      iframe.src = srcToPrint;
      iframe.onload = () => {
        try {
          iframe.contentWindow?.focus();
          iframe.contentWindow?.print();
        } catch {
          window.print();
        }
      };
      document.body.appendChild(iframe);
      setTimeout(() => {
        if (document.body.contains(iframe)) document.body.removeChild(iframe);
      }, 60000);
    }
  }, [
    isImg,
    fullImgFailed,
    fastImgFailed,
    stage0ImgFailed,
    fullMedia.objectUrl,
    fastMedia.objectUrl,
    cachedStage0,
  ]);

  const resolvedObjectUrl = isExternalShared ? extMediaUrl : fullMedia.objectUrl;
  const activeImageSrc = isExternalShared
    ? (!fullImgFailed && extMediaUrl) || (!fastImgFailed && extThumbUrl) || null
    : (!fullImgFailed && fullMedia.objectUrl) ||
      (!fastImgFailed && fastMedia.objectUrl) ||
      (!directThumbFailed && directGoogleThumbUrl) ||
      (!stage0ImgFailed && cachedStage0) ||
      null;

  const hasPreviewError = isUnsupportedPreview
    ? false
    : isRichBlobMode
      ? Boolean(richError)
      : isExternalShared
        ? isImg
          ? !activeImageSrc && extMediaError && !extMediaLoading
          : extMediaError
        : isImg
          ? !fullPreviewUrl
            ? fastError && (!cachedStage0 || stage0ImgFailed) && (!directGoogleThumbUrl || directThumbFailed)
            : fastError && fullError && (!cachedStage0 || stage0ImgFailed) && (!directGoogleThumbUrl || directThumbFailed)
          : fullError;

  const showInitialSpinner =
    isUnsupportedPreview || isAudio
      ? false
      : isRichBlobMode
        ? richLoading && !hasPreviewError
        : isExternalShared
          ? isImg
            ? !activeImageSrc && !hasPreviewError
            : !resolvedObjectUrl && !hasPreviewError
          : isImg
            ? !fastLoaded && !fullLoaded && !hasPreviewError
            : !fullLoaded && !fullError;

  return (
    <div
      className="fixed inset-0 z-50 flex h-[100dvh] flex-col overflow-hidden overscroll-contain bg-black/92 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
    >
      {/* Top Google Drive-style Header + Floating Toolbar (respects iPhone notch/Dynamic Island) */}
      <div
        className="relative z-20 px-3 pt-[max(0.75rem,env(safe-area-inset-top))] pb-2 pl-[max(0.75rem,env(safe-area-inset-left))] pr-[max(0.75rem,env(safe-area-inset-right))] sm:px-4"
        ref={menuContainerRef}
      >
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2.5 sm:gap-3">
            <button
              type="button"
              onClick={onClose}
              className="flex h-11 w-11 sm:h-9 sm:w-9 shrink-0 items-center justify-center rounded-full bg-white/10 text-slate-200 transition-colors hover:bg-white/20 hover:text-white"
              aria-label="Zamknij podgląd"
              title="Zamknij (Esc)"
            >
              <X className="h-4 w-4" />
            </button>

            <FileTypeIcon className={`h-5 w-5 shrink-0 ${colorClass}`} />

            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h3 className="truncate text-sm font-medium text-slate-100">{file.name}</h3>
                {isImg && (isNativeImg || isHeic) && fastLoaded && !fullLoaded && !fullError && (
                  (isNativeImg ? shouldLoadOriginal : shouldLoadHeicOriginal) ? (
                    <span className="inline-flex items-center gap-1 text-[11px] font-medium text-blue-300 whitespace-nowrap shrink-0">
                      <Loader2 className="h-3 w-3 animate-spin" />
                      {fullMedia.decodingHeic
                        ? 'Dekodowanie HEIC...'
                        : fullMedia.progress !== null
                          ? `Oryginał ${fullMedia.progress}%`
                          : 'Oryginał...'}
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setForceLoadOriginal(true)}
                      className="inline-flex items-center gap-1 rounded-full bg-white/15 px-2 py-0.5 text-[11px] font-medium text-blue-200 hover:bg-white/25 whitespace-nowrap shrink-0"
                    >
                      <Sparkles className="h-3 w-3" />
                      Oryginał ({formatBytes(file.size)})
                    </button>
                  )
                )}
              </div>

              <div className="relative mt-0.5 flex items-center gap-2 sm:gap-3 text-xs text-slate-300">
                <div className="relative">
                  <button
                    type="button"
                    onClick={() => setOpenMenu((m) => (m === 'file' ? null : 'file'))}
                    className={`rounded px-1.5 py-0.5 transition-colors hover:bg-white/10 ${
                      openMenu === 'file' ? 'bg-white/15 text-white' : ''
                    }`}
                  >
                    Plik
                  </button>
                  {openMenu === 'file' && (
                    <div className="absolute left-0 top-full z-40 mt-1 w-48 rounded-lg border border-slate-700 bg-[#1E1F22] py-1.5 text-xs text-slate-200 shadow-2xl">
                      <button
                        type="button"
                        disabled={downloading}
                        onClick={() => {
                          setOpenMenu(null);
                          handleTriggerDownload();
                        }}
                        className="flex w-full items-center gap-2.5 px-3.5 py-2 text-left transition-colors hover:bg-white/10 disabled:opacity-50"
                      >
                        <Download className="h-3.5 w-3.5 text-slate-400" />
                        {downloading ? 'Pobieranie...' : 'Pobierz'}
                      </button>
                      {(isImg || isDocPdf) && (
                        <button
                          type="button"
                          onClick={handlePrint}
                          className="flex w-full items-center gap-2.5 px-3.5 py-2 text-left transition-colors hover:bg-white/10"
                        >
                          <Printer className="h-3.5 w-3.5 text-slate-400" />
                          Drukuj
                        </button>
                      )}
                      <div className="my-1 border-t border-slate-700/70" />
                      <button
                        type="button"
                        onClick={onClose}
                        className="flex w-full items-center gap-2.5 px-3.5 py-2 text-left transition-colors hover:bg-white/10"
                      >
                        <X className="h-3.5 w-3.5 text-slate-400" />
                        Zamknij podgląd
                      </button>
                    </div>
                  )}
                </div>

                <div className="relative">
                  <button
                    type="button"
                    onClick={() => setOpenMenu((m) => (m === 'view' ? null : 'view'))}
                    className={`rounded px-1.5 py-0.5 transition-colors hover:bg-white/10 ${
                      openMenu === 'view' ? 'bg-white/15 text-white' : ''
                    }`}
                  >
                    Wyświetlanie
                  </button>
                  {openMenu === 'view' && (
                    <div className="absolute left-0 top-full z-40 mt-1 w-52 rounded-lg border border-slate-700 bg-[#1E1F22] py-1.5 text-xs text-slate-200 shadow-2xl">
                      <button
                        type="button"
                        disabled={!isImg}
                        onClick={() => {
                          setZoom(1);
                          setPan({ x: 0, y: 0 });
                          setOpenMenu(null);
                        }}
                        className="flex w-full items-center gap-2.5 px-3.5 py-2 text-left transition-colors hover:bg-white/10 disabled:opacity-40"
                      >
                        <Maximize2 className="h-3.5 w-3.5 text-slate-400" />
                        Dopasuj (100%)
                      </button>
                      <button
                        type="button"
                        disabled={!isImg}
                        onClick={() => {
                          setZoom((z) => Math.min(4, Number((z + 0.25).toFixed(2))));
                          setOpenMenu(null);
                        }}
                        className="flex w-full items-center gap-2.5 px-3.5 py-2 text-left transition-colors hover:bg-white/10 disabled:opacity-40"
                      >
                        <Plus className="h-3.5 w-3.5 text-slate-400" />
                        Powiększ
                      </button>
                      <button
                        type="button"
                        disabled={!isImg}
                        onClick={() => {
                          setZoom((z) => {
                            const next = Math.max(0.5, Number((z - 0.25).toFixed(2)));
                            if (next <= 1) setPan({ x: 0, y: 0 });
                            return next;
                          });
                          setOpenMenu(null);
                        }}
                        className="flex w-full items-center gap-2.5 px-3.5 py-2 text-left transition-colors hover:bg-white/10 disabled:opacity-40"
                      >
                        <Minus className="h-3.5 w-3.5 text-slate-400" />
                        Pomniejsz
                      </button>
                    </div>
                  )}
                </div>

                <span className="hidden sm:inline text-slate-500" aria-hidden="true">
                  ·
                </span>
                <span className="font-mono text-[11px] tabular-nums text-slate-400">
                  {formatBytes(file.size)}
                </span>
                <span className="hidden md:inline text-slate-500" aria-hidden="true">
                  ·
                </span>
                <span className="hidden md:inline font-mono text-[11px] tabular-nums text-slate-400">
                  {formatDate(file.modifiedTime)}
                </span>
              </div>
            </div>
          </div>

          {totalCount > 1 && currentIndex >= 0 && (
            <span className="font-mono text-xs tabular-nums text-slate-400 whitespace-nowrap shrink-0">
              {currentIndex + 1} / {totalCount}
            </span>
          )}
        </div>

        {/* Floating Action Capsule */}
        <div className="mt-2 flex items-center gap-2 overflow-x-auto no-scrollbar">
          <div className="inline-flex items-center gap-1 rounded-full border border-white/10 bg-[#1E1F22]/95 px-2.5 py-1 shadow-lg">
            {onToggleStar && (
              <button
                type="button"
                onClick={onToggleStar}
                title={isStarred ? 'Usuń z oznaczonych gwiazdką' : 'Dodaj do oznaczonych gwiazdką'}
                aria-label={isStarred ? 'Usuń gwiazdkę' : 'Dodaj gwiazdkę'}
                className={`flex h-8 w-8 items-center justify-center rounded-full transition-colors hover:bg-white/10 ${
                  isStarred ? 'text-[#F29900]' : 'text-slate-200 hover:text-white'
                }`}
              >
                <Star className={`h-4 w-4 ${isStarred ? 'fill-[#F29900]' : ''}`} />
              </button>
            )}

            <button
              type="button"
              disabled={downloading}
              onClick={handleTriggerDownload}
              title="Pobierz"
              aria-label="Pobierz"
              className="flex h-8 w-8 items-center justify-center rounded-full text-slate-200 transition-colors hover:bg-white/10 hover:text-white disabled:opacity-50"
            >
              {downloading ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Download className="h-4 w-4" />
              )}
            </button>

            {(isImg || isDocPdf) && (
              <button
                type="button"
                onClick={handlePrint}
                title="Drukuj"
                aria-label="Drukuj"
                className="hidden sm:flex h-8 w-8 items-center justify-center rounded-full text-slate-200 transition-colors hover:bg-white/10 hover:text-white"
              >
                <Printer className="h-4 w-4" />
              </button>
            )}

            {isImg && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setZoom(1);
                    setPan({ x: 0, y: 0 });
                  }}
                  title="Dopasuj do ekranu (100%)"
                  aria-label="Dopasuj do ekranu"
                  className="flex h-8 w-8 items-center justify-center rounded-full text-slate-200 transition-colors hover:bg-white/10 hover:text-white"
                >
                  <Maximize2 className="h-4 w-4" />
                </button>

                <div className="mx-1 h-4 w-px bg-white/10" aria-hidden="true" />

                <button
                  type="button"
                  onClick={() =>
                    setZoom((z) => {
                      const next = Math.max(0.5, Number((z - 0.25).toFixed(2)));
                      if (next <= 1) setPan({ x: 0, y: 0 });
                      return next;
                    })
                  }
                  title="Pomniejsz (-)"
                  aria-label="Pomniejsz"
                  className="flex h-8 w-8 items-center justify-center rounded-full text-slate-200 transition-colors hover:bg-white/10 hover:text-white"
                >
                  <Minus className="h-4 w-4" />
                </button>

                <span
                  className="inline-flex items-center gap-1 px-1.5 font-mono text-xs tabular-nums text-slate-200"
                  title="Aktualne powiększenie (użyj kółka myszy lub przeciągnij)"
                >
                  <Search className="h-3.5 w-3.5 text-slate-400" />
                  {Math.round(zoom * 100)}%
                </span>

                <button
                  type="button"
                  onClick={() => setZoom((z) => Math.min(4, Number((z + 0.25).toFixed(2))))}
                  title="Powiększ (+)"
                  aria-label="Powiększ"
                  className="flex h-8 w-8 items-center justify-center rounded-full text-slate-200 transition-colors hover:bg-white/10 hover:text-white"
                >
                  <Plus className="h-4 w-4" />
                </button>
              </>
            )}
          </div>
        </div>
      </div>

      {/* Center Viewport with Wheel Zoom + Mouse/Touch Pan + Mobile Swipe */}
      <div
        className="relative flex flex-1 items-center justify-center overflow-hidden px-2 pb-[max(1rem,env(safe-area-inset-bottom))] pt-2 sm:px-14"
        onWheel={(e) => {
          if (!isImg) return;
          e.preventDefault();
          e.stopPropagation();
          const delta = e.deltaY < 0 ? 0.2 : -0.2;
          setZoom((z) => {
            const next = Math.max(0.5, Math.min(4, Number((z + delta).toFixed(2))));
            if (next <= 1) setPan({ x: 0, y: 0 });
            return next;
          });
        }}
      >
        <button
          type="button"
          disabled={!hasPrev}
          onClick={onPrev}
          title="Poprzedni plik (←)"
          aria-label="Poprzedni plik"
          className="fixed left-2 sm:left-4 top-1/2 z-30 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full border border-white/15 bg-[#1E1F22]/75 sm:bg-[#1E1F22]/90 text-slate-100 shadow-xl transition-colors hover:bg-[#2E3036] hover:text-white disabled:pointer-events-none disabled:opacity-20"
        >
          <ChevronLeft className="h-5 w-5" />
        </button>

        <button
          type="button"
          disabled={!hasNext}
          onClick={onNext}
          title="Następny plik (→)"
          aria-label="Następny plik"
          className="fixed right-2 sm:right-4 top-1/2 z-30 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full border border-white/15 bg-[#1E1F22]/75 sm:bg-[#1E1F22]/90 text-slate-100 shadow-xl transition-colors hover:bg-[#2E3036] hover:text-white disabled:pointer-events-none disabled:opacity-20"
        >
          <ChevronRight className="h-5 w-5" />
        </button>

        {showInitialSpinner && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <div className="flex items-center gap-2 rounded-md border border-slate-700 bg-[#1E1F22] px-4 py-2 text-xs text-slate-300">
              <Loader2 className="h-4 w-4 animate-spin text-blue-400" />
              {fullMedia.decodingHeic || fastMedia.decodingHeic
                ? 'Dekodowanie zdjęcia HEIC...'
                : isHeic && fastThumbUnavailable && fullMedia.progress !== null
                  ? `Pobieranie HEIC (${fullMedia.progress}%)...`
                  : isAudio && fullMedia.progress !== null
                    ? `Ładowanie audio (${fullMedia.progress}%)...`
                    : 'Ładowanie podglądu...'}
            </div>
          </div>
        )}

        {isUnsupportedPreview || hasPreviewError ? (
          <div className="mx-4 w-full max-w-md rounded-2xl border border-white/10 bg-[#1E1F22] p-7 text-center shadow-2xl">
            <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl border border-white/10 bg-white/5">
              <FileTypeIcon className={`h-8 w-8 ${colorClass}`} />
            </div>
            <h4 className="mt-4 text-base font-semibold text-slate-100">
              {isUnsupportedPreview
                ? 'Nie można wyświetlić podglądu pliku'
                : 'Nie udało się wyświetlić podglądu w oknie'}
            </h4>
            <p className="mt-1.5 truncate text-xs font-medium text-slate-300" title={file.name}>
              {file.name}
            </p>
            <p className="mt-1 text-xs text-slate-400">
              {fileTypeLabel} · {formatBytes(file.size)}
              {isUnsupportedPreview
                ? ' — Ten format pliku wymaga pobrania na urządzenie.'
                : ' — Ten plik może wymagać bezpośredniego pobrania.'}
            </p>
            {downloadError && (
              <p className="mt-2.5 text-xs text-[#F28B82]">{downloadError}</p>
            )}
            <button
              type="button"
              disabled={downloading}
              onClick={() => void handleTriggerDownload()}
              className="mt-5 inline-flex items-center gap-2 rounded-full bg-[#0B57D0] px-5 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-[#1B6EF3] disabled:opacity-60"
            >
              {downloading ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Download className="h-4 w-4" />
              )}
              {downloading ? 'Pobieranie...' : 'Pobierz'}
            </button>
          </div>
        ) : isAudio ? (
          <GoogleDriveAudioPlayer
            src={resolvedObjectUrl}
            fileName={file.name}
            loading={!resolvedObjectUrl && !fullError}
            loadProgress={isExternalShared ? null : fullMedia.progress}
            onError={() => setAudioPlaybackFailed(true)}
          />
        ) : isVideo && resolvedObjectUrl ? (
          <video
            key={resolvedObjectUrl}
            src={resolvedObjectUrl}
            controls
            playsInline
            preload="metadata"
            onError={() => setAudioPlaybackFailed(true)}
            className="max-h-[78dvh] max-w-[95vw] sm:max-h-[82dvh] sm:max-w-[86vw] rounded-xl bg-black shadow-2xl"
          />
        ) : isImg && activeImageSrc ? (
          <div
            onMouseDown={(e) => {
              if (e.button !== 0) return;
              e.preventDefault();
              setIsDragging(true);
              dragStartRef.current = {
                mouseX: e.clientX,
                mouseY: e.clientY,
                panX: pan.x,
                panY: pan.y,
              };
            }}
            onTouchStart={(e) => {
              if (e.touches.length !== 1) return;
              const touch = e.touches[0];
              const now = Date.now();
              const prevTap = touchGestureRef.current?.lastTapAt || 0;
              if (now - prevTap < 280) {
                if (zoom > 1) {
                  setZoom(1);
                  setPan({ x: 0, y: 0 });
                } else {
                  setZoom(2);
                }
                touchGestureRef.current = null;
                return;
              }
              touchGestureRef.current = {
                startX: touch.clientX,
                startY: touch.clientY,
                panX: pan.x,
                panY: pan.y,
                mode: zoom > 1.05 ? 'pan' : 'swipe',
                lastTapAt: now,
              };
            }}
            onTouchMove={(e) => {
              if (!touchGestureRef.current || e.touches.length !== 1) return;
              if (touchGestureRef.current.mode === 'pan') {
                const touch = e.touches[0];
                const dx = touch.clientX - touchGestureRef.current.startX;
                const dy = touch.clientY - touchGestureRef.current.startY;
                setPan({
                  x: touchGestureRef.current.panX + dx,
                  y: touchGestureRef.current.panY + dy,
                });
              }
            }}
            onTouchEnd={(e) => {
              const gesture = touchGestureRef.current;
              if (!gesture) return;
              if (gesture.mode === 'swipe' && e.changedTouches.length === 1) {
                const endTouch = e.changedTouches[0];
                const dx = endTouch.clientX - gesture.startX;
                const dy = endTouch.clientY - gesture.startY;
                if (Math.abs(dx) > 55 && Math.abs(dx) > Math.abs(dy) * 1.4) {
                  if (dx < 0 && hasNext) {
                    onNext();
                  } else if (dx > 0 && hasPrev) {
                    onPrev();
                  }
                }
              }
            }}
            onDoubleClick={() => {
              if (zoom > 1) {
                setZoom(1);
                setPan({ x: 0, y: 0 });
              } else {
                setZoom(2);
              }
            }}
            className={`relative flex max-h-full max-w-full touch-none select-none items-center justify-center ${
              isDragging ? 'cursor-grabbing' : 'cursor-grab'
            }`}
            style={{
              transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})`,
              transformOrigin: 'center center',
              transition: isDragging ? 'none' : 'transform 120ms ease-out',
            }}
          >
            <img
              src={activeImageSrc}
              alt={file.name}
              draggable={false}
              referrerPolicy={activeImageSrc === directGoogleThumbUrl ? 'no-referrer' : undefined}
              onError={() => {
                if (isExternalShared) {
                  if (extMediaUrl && activeImageSrc === extMediaUrl && !fullImgFailed) {
                    setFullImgFailed(true);
                  } else if (extThumbUrl && activeImageSrc === extThumbUrl && !fastImgFailed) {
                    setFastImgFailed(true);
                  }
                  return;
                }
                if (fullMedia.objectUrl && activeImageSrc === fullMedia.objectUrl && !fullImgFailed) {
                  setFullImgFailed(true);
                } else if (
                  fastMedia.objectUrl &&
                  activeImageSrc === fastMedia.objectUrl &&
                  !fastImgFailed
                ) {
                  setFastImgFailed(true);
                } else if (
                  directGoogleThumbUrl &&
                  activeImageSrc === directGoogleThumbUrl &&
                  !directThumbFailed
                ) {
                  setDirectThumbFailed(true);
                } else if (cachedStage0 && activeImageSrc === cachedStage0 && !stage0ImgFailed) {
                  setStage0ImgFailed(true);
                }
              }}
              className="pointer-events-none max-h-[76dvh] max-w-[95vw] sm:max-h-[80dvh] sm:max-w-[84vw] select-none rounded object-contain shadow-2xl"
            />
            <div className="pointer-events-auto absolute inset-0" aria-hidden="true" />
          </div>
        ) : isRichBlobMode && richBlob ? (
          isArchive ? (
            <ArchiveExplorerView
              blob={richBlob}
              fileName={file.name}
              onDownloadArchive={handleTriggerDownload}
            />
          ) : isCsv ? (
            <CsvPreviewView
              blob={richBlob}
              fileName={file.name}
              onDownload={handleTriggerDownload}
            />
          ) : (
            <TextPreviewView
              blob={richBlob}
              fileName={file.name}
              onDownload={handleTriggerDownload}
            />
          )
        ) : resolvedObjectUrl ? (
          <iframe
            src={resolvedObjectUrl}
            title={file.name}
            className="h-full w-full max-w-5xl rounded border border-slate-800 bg-white shadow-2xl"
          />
        ) : null}
      </div>
    </div>
  );
}
