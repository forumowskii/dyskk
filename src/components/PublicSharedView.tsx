import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  Check,
  ChevronLeft,
  ChevronRight,
  Download,
  Folder,
  FolderOpen,
  KeyRound,
  Loader2,
  LogOut,
  Minus,
  Plus,
  X,
} from 'lucide-react';
import { AppLogo } from './AppLogo';
import {
  fetchPublicSharedCollectionFromRtdb,
  formatShareCode,
  isBrowserOnlyDriveMode,
  normalizeShareCode,
} from '../firebase';
import {
  downloadPublicSharedFile,
  downloadPublicSharedZip,
  fetchPublicSharedFileBlob,
  loadPublicMediaBlob,
} from '../utils/publicShareMedia';
import {
  dismissDownloadTask,
  useDownloadProgressItems,
} from '../utils/downloadTracker';
import type { PublicSharedCollection, SharedCollectionItem } from '../types/drive';
import {
  formatBytes,
  formatDualDriveZipName,
  getEffectiveMimeType,
  getFileIconMeta,
  getSafeGoogleThumbnailUrl,
  isArchiveFile,
  isAudioFile,
  isCsvFile,
  isFolder,
  isHeicFile,
  isPreviewableImage,
  isPreviewablePdf,
  isTextPreviewFile,
  isVideoFile,
} from '../utils/formatters';
import {
  fetchCoverSnapshotForItem,
  fetchRawFileBlobForItem,
  getCachedCoverSnapshot,
  getCoverKindForItem,
  type CoverSnapshotData,
} from '../utils/contentPreview';
import { convertHeicBlobToJpeg, isRawHeicBlob } from '../utils/heicDecoder';
import { saveBlobOnDevice } from '../utils/mobileDownload';
import { GoogleDriveAudioPlayer } from './GoogleDriveAudioPlayer';
import {
  MultiFileDownloadModal,
  ReadyDownloadBanner,
  type NonZipDownloadTarget,
} from './MultiFileDownloadModal';
import { TransferToastBar } from './TransferToastBar';
import {
  ArchiveExplorerView,
  CoverSnapshotCard,
  CsvPreviewView,
  TextPreviewView,
} from './RichFileContentViews';

function extractCodeFromLocation(): string {
  if (typeof window === 'undefined') return '';
  const params = new URLSearchParams(window.location.search);
  const queryCode = params.get('code');
  if (queryCode) return normalizeShareCode(queryCode);

  const pathMatch = window.location.pathname.match(/\/shared\/([A-Za-z0-9-]+)\/?$/);
  if (pathMatch?.[1]) return normalizeShareCode(pathMatch[1]);

  const hash = window.location.hash || '';
  if (hash.startsWith('#/shared')) {
    const qIdx = hash.indexOf('?');
    if (qIdx !== -1) {
      const hashParams = new URLSearchParams(hash.slice(qIdx + 1));
      const hc = hashParams.get('code');
      if (hc) return normalizeShareCode(hc);
    }
    const hMatch = hash.match(/#\/shared\/([A-Za-z0-9-]+)\/?$/);
    if (hMatch?.[1]) return normalizeShareCode(hMatch[1]);
  }
  return '';
}

function syncCodeIntoAddressBar(code: string | null) {
  if (typeof window === 'undefined') return;
  try {
    const url = new URL(window.location.href);
    if (code) {
      url.searchParams.set('code', formatShareCode(code));
    } else {
      url.searchParams.delete('code');
      if (/\/shared\/[^/]+\/?$/.test(url.pathname)) {
        url.pathname = '/shared';
      }
    }
    window.history.replaceState({}, '', url.toString());
  } catch {
    // Ignore history errors
  }
}

function countAllItems(items: SharedCollectionItem[]): { count: number; totalBytes: number } {
  let count = 0;
  let totalBytes = 0;
  for (const item of items) {
    if (isFolder(item.mimeType, item.shortcutDetails) && Array.isArray(item.children)) {
      const sub = countAllItems(item.children);
      count += sub.count;
      totalBytes += sub.totalBytes;
    } else if (!isFolder(item.mimeType, item.shortcutDetails)) {
      count += 1;
      totalBytes += Number(item.size) || 0;
    }
  }
  return { count, totalBytes };
}

function flattenCollectionFiles(items: SharedCollectionItem[]): SharedCollectionItem[] {
  const result: SharedCollectionItem[] = [];
  const walk = (nodes: SharedCollectionItem[]) => {
    for (const node of nodes) {
      if (isFolder(node.mimeType, node.shortcutDetails)) {
        if (Array.isArray(node.children)) walk(node.children);
      } else {
        result.push(node);
      }
    }
  };
  walk(items);
  return result;
}

function usePublicMediaBlob(
  url: string | null,
  options?: {
    code?: string;
    itemId?: string;
    preferThumb?: boolean;
    enabled?: boolean;
    fileName?: string;
    mimeType?: string;
    maxDimension?: number;
    fallbackUrl?: string | null;
  }
): { objectUrl: string | null; loading: boolean; error: boolean } {
  const enabled = options?.enabled !== false;
  const code = options?.code;
  const itemId = options?.itemId;
  const preferThumb = Boolean(options?.preferThumb);
  const fileName = options?.fileName;
  const mimeType = options?.mimeType;
  const maxDimension = options?.maxDimension;
  const fallbackUrl = options?.fallbackUrl || null;

  const hasSource = enabled && Boolean(url || fallbackUrl || (code && itemId));
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(hasSource);
  const [error, setError] = useState<boolean>(false);

  useEffect(() => {
    if (!enabled) {
      setObjectUrl(null);
      setLoading(false);
      setError(false);
      return;
    }

    const targetUrl = url || fallbackUrl;
    if (!targetUrl && !(code && itemId)) {
      setObjectUrl(null);
      setLoading(false);
      setError(false);
      return;
    }

    let cancelled = false;
    let createdUrl: string | null = null;
    const abortController = new AbortController();
    setLoading(true);
    setError(false);
    setObjectUrl(null);

    const normalizeLoadedBlob = async (rawBlob: Blob): Promise<Blob> => {
      if (rawBlob.size < 16) {
        throw new Error('Pusty plik podglądu.');
      }
      const lowerType = (rawBlob.type || '').toLowerCase();
      if (
        lowerType.includes('text/html') ||
        lowerType.includes('application/json') ||
        lowerType.includes('image/svg+xml')
      ) {
        throw new Error('Nieprawidłowy format odpowiedzi.');
      }
      const headText = await rawBlob
        .slice(0, 32)
        .text()
        .catch(() => '');
      const trimmedHead = headText.trimStart().toLowerCase();
      if (
        trimmedHead.startsWith('<!doctype') ||
        trimmedHead.startsWith('<html') ||
        trimmedHead.startsWith('{"error"')
      ) {
        throw new Error('Otrzymano dokument zamiast pliku multimedialnego.');
      }

      if (await isRawHeicBlob(rawBlob, fileName, mimeType)) {
        const converted = await convertHeicBlobToJpeg(rawBlob, {
          quality: 0.88,
          maxDimension,
          signal: abortController.signal,
        });
        if (converted.size < 16) {
          throw new Error('Nie udało się zdekodować obrazu HEIC.');
        }
        return converted;
      }
      return rawBlob;
    };

    const loadUrl = async (fetchUrl: string) => {
      const res = await fetch(fetchUrl, { signal: abortController.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const rawBlob = await res.blob();
      return normalizeLoadedBlob(rawBlob);
    };

    void (async () => {
      try {
        let blob: Blob | null = null;

        if (code && itemId) {
          const rtdbRaw = await loadPublicMediaBlob(code, itemId, {
            preferThumb,
            mimeType,
          }).catch(() => null);
          if (rtdbRaw) {
            blob = await normalizeLoadedBlob(rtdbRaw).catch(() => null);
          }
        }

        if (!blob && targetUrl) {
          try {
            blob = await loadUrl(targetUrl);
          } catch (firstErr) {
            if (fallbackUrl && fallbackUrl !== targetUrl && !abortController.signal.aborted) {
              blob = await loadUrl(fallbackUrl);
            } else {
              throw firstErr;
            }
          }
        } else if (!blob && fallbackUrl) {
          blob = await loadUrl(fallbackUrl);
        }

        if (!blob) {
          throw new Error('Brak podglądu w pamięci.');
        }
        if (cancelled) return;
        createdUrl = URL.createObjectURL(blob);
        setObjectUrl(createdUrl);
        setLoading(false);
      } catch {
        if (cancelled || abortController.signal.aborted) return;
        setObjectUrl(null);
        setLoading(false);
        setError(true);
      }
    })();

    return () => {
      cancelled = true;
      abortController.abort();
      if (createdUrl) {
        URL.revokeObjectURL(createdUrl);
      }
    };
  }, [enabled, code, itemId, preferThumb, url, fallbackUrl, fileName, mimeType, maxDimension]);

  return { objectUrl, loading, error };
}

function PublicItemCard({
  code,
  item,
  selected,
  downloading,
  onToggleSelect,
  onOpen,
  onDownloadZipFolder,
  onDownloadFolderFiles,
  onDownloadFile,
}: {
  code: string;
  item: SharedCollectionItem;
  selected: boolean;
  downloading?: boolean;
  onToggleSelect: () => void;
  onOpen: () => void;
  onDownloadZipFolder: () => void;
  onDownloadFolderFiles: () => void;
  onDownloadFile: () => void;
}) {
  const folder = isFolder(item.mimeType, item.shortcutDetails);
  const effMime = getEffectiveMimeType(item.mimeType, item.shortcutDetails);
  const isImg = !folder && isPreviewableImage(effMime, item.name);
  const { Icon: FileIcon, colorClass } = getFileIconMeta(
    item.mimeType,
    item.name,
    item.shortcutDetails
  );

  const browserOnly = isBrowserOnlyDriveMode();
  const isExternal = item.storageOrigin === 'external' || item.id.startsWith('ext-');
  const normCode = normalizeShareCode(code);
  const coverDescriptor = useMemo(
    () => ({
      id: item.id,
      name: item.name,
      mimeType: item.mimeType,
      size: item.size,
      shortcutDetails: item.shortcutDetails,
      sharedCollectionCode: normCode,
      storageOrigin: item.storageOrigin,
    }),
    [item.id, item.name, item.mimeType, item.size, item.shortcutDetails, normCode, item.storageOrigin]
  );
  const coverKind = !folder ? getCoverKindForItem(coverDescriptor) : null;
  const needsLazyPreview = !folder && (Boolean(coverKind) || isImg);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const [cardInView, setCardInView] = useState<boolean>(() =>
    Boolean(coverKind && getCachedCoverSnapshot(coverDescriptor) !== undefined)
  );
  const [coverSnapshot, setCoverSnapshot] = useState<CoverSnapshotData | null | undefined>(() =>
    coverKind ? getCachedCoverSnapshot(coverDescriptor) : null
  );
  const [imgFailed, setImgFailed] = useState<boolean>(false);

  useEffect(() => {
    if (!needsLazyPreview || cardInView) return;
    const el = cardRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') {
      setCardInView(true);
      return;
    }
    const obs = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setCardInView(true);
          obs.disconnect();
        }
      },
      { rootMargin: '250px' }
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, [needsLazyPreview, cardInView, item.id]);

  useEffect(() => {
    if (!coverKind) {
      setCoverSnapshot(null);
      return;
    }
    const cached = getCachedCoverSnapshot(coverDescriptor);
    if (cached !== undefined) {
      setCoverSnapshot(cached);
      return;
    }
    if (!cardInView) {
      setCoverSnapshot(undefined);
      return;
    }
    let cancelled = false;
    setCoverSnapshot(undefined);
    void fetchCoverSnapshotForItem(coverDescriptor).then((snap) => {
      if (!cancelled) setCoverSnapshot(snap);
    });
    return () => {
      cancelled = true;
    };
  }, [coverKind, cardInView, coverDescriptor]);

  const thumbApiUrl =
    isImg && !browserOnly
      ? `/api/public/shared/${encodeURIComponent(normCode)}/thumb/${encodeURIComponent(item.id)}?size=480`
      : null;
  const fallbackThumbUrl =
    isImg && !isExternal
      ? browserOnly
        ? getSafeGoogleThumbnailUrl(item.thumbnailLink, 480)
        : isHeicFile(effMime, item.name)
        ? `/api/public/shared/${encodeURIComponent(normCode)}/file/${encodeURIComponent(item.id)}`
        : null
      : null;

  const { objectUrl, loading, error } = usePublicMediaBlob(thumbApiUrl, {
    enabled: isImg && cardInView,
    code: normCode,
    itemId: item.id,
    preferThumb: true,
    fileName: item.name,
    mimeType: effMime,
    maxDimension: 600,
    fallbackUrl: fallbackThumbUrl,
  });

  useEffect(() => {
    setImgFailed(false);
  }, [objectUrl]);

  if (folder) {
    const childCount = Array.isArray(item.children) ? item.children.length : 0;
    return (
      <div
        className={`group relative flex flex-col justify-between rounded-2xl border p-3.5 transition-colors ${
          selected
            ? 'border-[#0B57D0] bg-[#EDF2FA]'
            : 'border-[#E1E3E1] bg-white hover:border-[#C2E7FF] hover:bg-[#F8FAFD]'
        }`}
      >
        <div className="flex items-start justify-between gap-2">
          <button
            type="button"
            onClick={onOpen}
            className="flex min-w-0 flex-1 items-center gap-3 text-left"
          >
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#EDF2FA] text-[#0B57D0]">
              <Folder className="h-6 w-6 fill-[#0B57D0]/15" />
            </div>
            <div className="min-w-0">
              <p className="truncate text-[13px] font-semibold text-[#1F1F1F]">{item.name}</p>
              <p className="mt-0.5 text-[11px] text-[#5F6368] tabular-nums">
                Folder{childCount > 0 ? ` · ${childCount} elem.` : ''}
              </p>
            </div>
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onToggleSelect();
            }}
            aria-label={selected ? 'Odznacz folder' : 'Zaznacz folder'}
            className="flex h-11 w-11 -mr-2 -mt-2 shrink-0 items-center justify-center rounded-full"
          >
            <span
              className={`flex h-5 w-5 items-center justify-center rounded-md border transition-colors ${
                selected
                  ? 'border-[#0B57D0] bg-[#0B57D0] text-white'
                  : 'border-[#747775] bg-white group-hover:border-[#0B57D0]'
              }`}
            >
              {selected && <Check className="h-3.5 w-3.5 stroke-[2.5]" />}
            </span>
          </button>
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-1.5 border-t border-[#E1E3E1] pt-2.5">
          <button
            type="button"
            onClick={onOpen}
            className="inline-flex h-11 items-center gap-1.5 rounded-full bg-[#EDF2FA] px-3 text-xs font-medium text-[#0B57D0] hover:bg-[#D3E3FD] sm:h-9"
          >
            <FolderOpen className="h-3.5 w-3.5" />
            <span>Otwórz</span>
          </button>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onDownloadFolderFiles();
              }}
              title="Pobierz pliki z folderu bez ZIP"
              className="inline-flex h-11 items-center gap-1 rounded-full border border-[#C4C7C5] bg-white px-3 text-xs font-medium text-[#1F1F1F] hover:bg-[#F0F4F9] sm:h-9"
            >
              <Download className="h-3.5 w-3.5 text-[#0B57D0]" />
              <span>Pliki</span>
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onDownloadZipFolder();
              }}
              title="Pobierz folder jako archiwum ZIP"
              className="inline-flex h-11 items-center gap-1 rounded-full border border-[#C4C7C5] bg-white px-3 text-xs font-medium text-[#1F1F1F] hover:bg-[#F0F4F9] sm:h-9"
            >
              <Archive className="h-3.5 w-3.5 text-[#444746]" />
              <span>ZIP</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      ref={cardRef}
      className={`group relative flex flex-col overflow-hidden rounded-2xl border transition-colors ${
        selected
          ? 'border-[#0B57D0] bg-[#EDF2FA]'
          : 'border-[#E1E3E1] bg-white hover:border-[#C2E7FF] hover:bg-[#F8FAFD]'
      }`}
    >
      <div className="relative aspect-[4/3] w-full overflow-hidden bg-[#F0F4F9]">
        <button
          type="button"
          onClick={onOpen}
          className="flex h-full w-full items-center justify-center focus:outline-none"
          aria-label={`Podgląd ${item.name}`}
        >
          {coverSnapshot ? (
            <CoverSnapshotCard snapshot={coverSnapshot} variant="compact" />
          ) : isImg && objectUrl && !error && !imgFailed ? (
            <img
              src={objectUrl}
              alt={item.name}
              onError={() => setImgFailed(true)}
              className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.02]"
              loading="lazy"
            />
          ) : (isImg && (!cardInView || loading)) ||
            (coverKind && (!cardInView || coverSnapshot === undefined)) ? (
            <Loader2 className="h-6 w-6 animate-spin text-[#5F6368]" />
          ) : (
            <div className="flex flex-col items-center justify-center gap-1.5 px-3 text-center">
              <FileIcon className={`h-9 w-9 ${colorClass}`} />
            </div>
          )}
        </button>

        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onToggleSelect();
          }}
          aria-label={selected ? 'Odznacz plik' : 'Zaznacz plik'}
          className="absolute left-1 top-1 flex h-11 w-11 items-center justify-center rounded-full"
        >
          <span
            className={`flex h-5 w-5 items-center justify-center rounded-md border shadow-xs transition-colors ${
              selected
                ? 'border-[#0B57D0] bg-[#0B57D0] text-white'
                : 'border-white/90 bg-black/35 text-transparent hover:bg-black/55'
            }`}
          >
            {selected && <Check className="h-3.5 w-3.5 stroke-[2.5]" />}
          </span>
        </button>
      </div>

      <div className="flex items-center justify-between gap-1.5 px-3 py-2">
        <button type="button" onClick={onOpen} className="min-w-0 flex-1 text-left">
          <p className="truncate text-[13px] font-medium text-[#1F1F1F]">{item.name}</p>
          <p className="mt-0.5 text-[11px] text-[#5F6368] tabular-nums">
            {item.size ? formatBytes(item.size) : 'Plik'}
          </p>
        </button>
        <button
          type="button"
          disabled={downloading}
          onClick={(e) => {
            e.stopPropagation();
            onDownloadFile();
          }}
          title="Pobierz plik"
          aria-label={`Pobierz ${item.name}`}
          className="flex h-11 w-11 -mr-1.5 shrink-0 items-center justify-center rounded-full text-[#444746] hover:bg-[#E9EEF6] hover:text-[#0B57D0] disabled:opacity-60 sm:mr-0 sm:h-9 sm:w-9"
        >
          {downloading ? (
            <Loader2 className="h-4 w-4 animate-spin text-[#0B57D0]" />
          ) : (
            <Download className="h-4 w-4" />
          )}
        </button>
      </div>
    </div>
  );
}

function PublicPreviewLightbox({
  code,
  item,
  hasPrev,
  hasNext,
  currentIndex,
  totalCount,
  onPrev,
  onNext,
  onDownload,
  onClose,
}: {
  code: string;
  item: SharedCollectionItem;
  hasPrev: boolean;
  hasNext: boolean;
  currentIndex: number;
  totalCount: number;
  onPrev: () => void;
  onNext: () => void;
  onDownload: () => void;
  onClose: () => void;
}) {
  const [zoom, setZoom] = useState(1);
  const [audioStreamError, setAudioStreamError] = useState(false);
  const [videoStreamError, setVideoStreamError] = useState(false);
  const [richBlob, setRichBlob] = useState<Blob | null>(null);
  const [richLoading, setRichLoading] = useState(false);
  const [richError, setRichError] = useState<string | null>(null);
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  const effMime = getEffectiveMimeType(item.mimeType, item.shortcutDetails);
  const isImg = isPreviewableImage(effMime, item.name);
  const isAudio = !isImg && isAudioFile(effMime, item.name);
  const isVideo = !isImg && !isAudio && isVideoFile(effMime, item.name);
  const isPdf = !isImg && !isAudio && !isVideo && isPreviewablePdf(effMime);
  const isCsv = !isImg && !isAudio && !isVideo && !isPdf && isCsvFile(effMime, item.name);
  const isArchive =
    !isImg && !isAudio && !isVideo && !isPdf && !isCsv && isArchiveFile(effMime, item.name);
  const isText =
    !isImg &&
    !isAudio &&
    !isVideo &&
    !isPdf &&
    !isCsv &&
    !isArchive &&
    isTextPreviewFile(effMime, item.name);
  const isRichBlobMode = isCsv || isArchive || isText;
  const isUnsupported = !isImg && !isAudio && !isVideo && !isPdf && !isRichBlobMode;
  const { Icon: FileIcon, label: fileTypeLabel } = getFileIconMeta(
    item.mimeType,
    item.name,
    item.shortcutDetails
  );

  const normCode = normalizeShareCode(code);
  const browserOnly = isBrowserOnlyDriveMode();
  const isExternal = item.storageOrigin === 'external' || item.id.startsWith('ext-');
  const fileUrl = !browserOnly
    ? `/api/public/shared/${encodeURIComponent(normCode)}/file/${encodeURIComponent(item.id)}`
    : null;
  const thumbFallbackUrl = isImg
    ? !browserOnly
      ? `/api/public/shared/${encodeURIComponent(normCode)}/thumb/${encodeURIComponent(item.id)}?size=2048`
      : !isExternal
      ? getSafeGoogleThumbnailUrl(item.thumbnailLink, 2048)
      : null
    : null;

  const shouldFetchBlob = !isRichBlobMode && (isImg || isAudio || isPdf || (isVideo && browserOnly));
  const { objectUrl, loading, error } = usePublicMediaBlob(
    shouldFetchBlob ? fileUrl || thumbFallbackUrl : null,
    {
      enabled: shouldFetchBlob,
      code: normCode,
      itemId: item.id,
      preferThumb: false,
      fileName: item.name,
      mimeType: effMime,
      maxDimension: 2600,
      fallbackUrl: isImg ? thumbFallbackUrl : null,
    }
  );

  useEffect(() => {
    setZoom(1);
    setAudioStreamError(false);
    setVideoStreamError(false);
  }, [item.id]);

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
      id: item.id,
      name: item.name,
      mimeType: item.mimeType,
      size: item.size,
      shortcutDetails: item.shortcutDetails,
      sharedCollectionCode: normCode,
      storageOrigin: item.storageOrigin,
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
    item.id,
    item.name,
    item.mimeType,
    item.size,
    item.shortcutDetails,
    normCode,
    item.storageOrigin,
  ]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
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
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [hasPrev, hasNext, onPrev, onNext, onClose]);

  const videoSrc = isVideo ? (browserOnly ? objectUrl : fileUrl || objectUrl) : null;

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col bg-black/92 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] text-white"
      role="dialog"
      aria-modal="true"
    >
      <header className="flex min-h-[56px] shrink-0 items-center justify-between gap-2 border-b border-white/10 px-3 sm:px-4">
        <div className="flex min-w-0 items-center gap-2 sm:gap-3">
          <button
            type="button"
            onClick={onClose}
            aria-label="Zamknij podgląd"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-white/85 hover:bg-white/10 sm:h-9 sm:w-9"
          >
            <X className="h-5 w-5" />
          </button>
          <div className="min-w-0">
            <p className="truncate text-sm font-medium">{item.name}</p>
            <p className="text-[11px] text-white/60 tabular-nums">
              {currentIndex >= 0 ? `${currentIndex + 1} / ${totalCount}` : ''}
              {item.size ? ` · ${formatBytes(item.size)}` : ''}
            </p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
          {isImg && (
            <div className="flex items-center gap-0.5 rounded-full bg-white/10 px-1.5 py-0.5 sm:gap-1 sm:px-2 sm:py-1">
              <button
                type="button"
                onClick={() => setZoom((z) => Math.max(0.5, Number((z - 0.25).toFixed(2))))}
                aria-label="Pomniejsz"
                className="flex h-9 w-9 items-center justify-center rounded-full hover:bg-white/10 sm:h-7 sm:w-7"
              >
                <Minus className="h-3.5 w-3.5" />
              </button>
              <span className="min-w-[38px] text-center text-[11px] tabular-nums sm:min-w-[44px] sm:text-xs">
                {Math.round(zoom * 100)}%
              </span>
              <button
                type="button"
                onClick={() => setZoom((z) => Math.min(3, Number((z + 0.25).toFixed(2))))}
                aria-label="Powiększ"
                className="flex h-9 w-9 items-center justify-center rounded-full hover:bg-white/10 sm:h-7 sm:w-7"
              >
                <Plus className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
          <button
            type="button"
            onClick={onDownload}
            className="inline-flex h-11 items-center gap-2 rounded-full bg-[#0B57D0] px-3.5 text-xs font-medium text-white hover:bg-[#1B6EF3] sm:h-9 sm:px-4"
          >
            <Download className="h-4 w-4" />
            <span className="hidden xs:inline sm:inline">Pobierz</span>
          </button>
        </div>
      </header>

      <div
        className="relative flex min-h-0 flex-1 items-center justify-center overflow-auto p-3 sm:p-4"
        onTouchStart={(e) => {
          if (zoom <= 1.05 && e.touches.length === 1) {
            touchStartRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
          } else {
            touchStartRef.current = null;
          }
        }}
        onTouchEnd={(e) => {
          if (!touchStartRef.current || e.changedTouches.length !== 1) return;
          const dx = e.changedTouches[0].clientX - touchStartRef.current.x;
          const dy = e.changedTouches[0].clientY - touchStartRef.current.y;
          touchStartRef.current = null;
          if (Math.abs(dx) > 56 && Math.abs(dx) > Math.abs(dy) * 1.4) {
            if (dx > 0 && hasPrev) onPrev();
            else if (dx < 0 && hasNext) onNext();
          }
        }}
      >
        {hasPrev && (
          <button
            type="button"
            onClick={onPrev}
            aria-label="Poprzedni plik"
            className="fixed left-2 top-1/2 z-10 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full bg-black/55 text-white hover:bg-black/80 sm:left-3"
          >
            <ChevronLeft className="h-6 w-6" />
          </button>
        )}

        {hasNext && (
          <button
            type="button"
            onClick={onNext}
            aria-label="Następny plik"
            className="fixed right-2 top-1/2 z-10 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full bg-black/55 text-white hover:bg-black/80 sm:right-3"
          >
            <ChevronRight className="h-6 w-6" />
          </button>
        )}

        {isImg ? (
          loading ? (
            <div className="flex flex-col items-center gap-3 text-white/80">
              <Loader2 className="h-8 w-8 animate-spin" />
              <span className="text-xs">Wczytywanie zdjęcia...</span>
            </div>
          ) : error || !objectUrl ? (
            <div className="flex max-w-sm flex-col items-center gap-3 rounded-2xl border border-white/15 bg-white/5 p-6 text-center">
              <FileIcon className="h-12 w-12 text-white/75" />
              <p className="text-sm font-medium">Nie można wyświetlić podglądu obrazu</p>
              <button
                type="button"
                onClick={onDownload}
                className="inline-flex h-11 items-center gap-2 rounded-full bg-[#0B57D0] px-5 text-xs font-medium text-white hover:bg-[#1B6EF3]"
              >
                <Download className="h-4 w-4" />
                <span>Pobierz plik</span>
              </button>
            </div>
          ) : (
            <img
              src={objectUrl}
              alt={item.name}
              style={{ transform: `scale(${zoom})` }}
              className="max-h-full max-w-full rounded-lg object-contain transition-transform duration-150"
            />
          )
        ) : isAudio ? (
          loading ? (
            <div className="flex flex-col items-center gap-3 text-white/80">
              <Loader2 className="h-8 w-8 animate-spin" />
              <span className="text-xs">Wczytywanie pliku audio...</span>
            </div>
          ) : audioStreamError || (!objectUrl && !fileUrl) ? (
            <div className="flex max-w-sm flex-col items-center gap-3 rounded-2xl border border-white/15 bg-white/5 p-6 text-center">
              <FileIcon className="h-12 w-12 text-white/75" />
              <p className="text-sm font-medium">Nie można odtworzyć pliku audio</p>
              <button
                type="button"
                onClick={onDownload}
                className="inline-flex h-11 items-center gap-2 rounded-full bg-[#0B57D0] px-5 text-xs font-medium text-white hover:bg-[#1B6EF3]"
              >
                <Download className="h-4 w-4" />
                <span>Pobierz plik</span>
              </button>
            </div>
          ) : (
            <GoogleDriveAudioPlayer
              src={objectUrl || fileUrl || ''}
              fileName={item.name}
              loading={false}
              onError={() => setAudioStreamError(true)}
            />
          )
        ) : isVideo ? (
          browserOnly && loading ? (
            <div className="flex flex-col items-center gap-3 text-white/80">
              <Loader2 className="h-8 w-8 animate-spin" />
              <span className="text-xs">Wczytywanie filmu...</span>
            </div>
          ) : videoStreamError || !videoSrc ? (
            <div className="flex max-w-sm flex-col items-center gap-3 rounded-2xl border border-white/15 bg-white/5 p-6 text-center">
              <FileIcon className="h-12 w-12 text-white/75" />
              <p className="text-sm font-medium">Nie można odtworzyć wideo</p>
              <button
                type="button"
                onClick={onDownload}
                className="inline-flex h-11 items-center gap-2 rounded-full bg-[#0B57D0] px-5 text-xs font-medium text-white hover:bg-[#1B6EF3]"
              >
                <Download className="h-4 w-4" />
                <span>Pobierz plik</span>
              </button>
            </div>
          ) : (
            <video
              key={item.id}
              src={videoSrc}
              controls
              playsInline
              preload="metadata"
              onError={() => setVideoStreamError(true)}
              className="max-h-[78dvh] max-w-[95vw] rounded-xl bg-black shadow-2xl"
            />
          )
        ) : isPdf && (objectUrl || fileUrl) ? (
          <iframe
            src={objectUrl || fileUrl || ''}
            title={item.name}
            className="h-full w-full max-w-5xl rounded-xl bg-white"
          />
        ) : isRichBlobMode ? (
          richLoading ? (
            <div className="flex flex-col items-center gap-3 text-white/80">
              <Loader2 className="h-8 w-8 animate-spin" />
              <span className="text-xs">Wczytywanie zawartości pliku...</span>
            </div>
          ) : richError || !richBlob ? (
            <div className="flex max-w-sm flex-col items-center gap-3 rounded-2xl border border-white/15 bg-white/5 p-6 text-center">
              <FileIcon className="h-12 w-12 text-white/75" />
              <p className="text-sm font-medium">{richError || 'Nie udało się otworzyć pliku'}</p>
              <button
                type="button"
                onClick={onDownload}
                className="inline-flex h-11 items-center gap-2 rounded-full bg-[#0B57D0] px-5 text-xs font-medium text-white hover:bg-[#1B6EF3]"
              >
                <Download className="h-4 w-4" />
                <span>Pobierz plik</span>
              </button>
            </div>
          ) : isArchive ? (
            <ArchiveExplorerView
              blob={richBlob}
              fileName={item.name}
              onDownloadArchive={onDownload}
            />
          ) : isCsv ? (
            <CsvPreviewView blob={richBlob} fileName={item.name} onDownload={onDownload} />
          ) : (
            <TextPreviewView blob={richBlob} fileName={item.name} onDownload={onDownload} />
          )
        ) : isUnsupported || (!objectUrl && !fileUrl) ? (
          <div className="flex max-w-sm flex-col items-center gap-3 rounded-2xl border border-white/15 bg-white/5 p-7 text-center">
            <FileIcon className="h-12 w-12 text-white/80" />
            <p className="text-base font-medium">Podgląd niedostępny</p>
            <p className="text-xs text-white/70">
              {fileTypeLabel}
              {item.size ? ` · ${formatBytes(item.size)}` : ''}
            </p>
            <button
              type="button"
              onClick={onDownload}
              className="mt-1 inline-flex h-11 items-center gap-2 rounded-full bg-[#0B57D0] px-5 text-xs font-medium text-white hover:bg-[#1B6EF3]"
            >
              <Download className="h-4 w-4" />
              <span>Pobierz plik</span>
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );
}

export function PublicSharedView() {
  const [codeInput, setCodeInput] = useState<string>(() => {
    const initial = extractCodeFromLocation();
    return initial ? formatShareCode(initial) : '';
  });
  const [unlockedCode, setUnlockedCode] = useState<string>('');
  const [collection, setCollection] = useState<PublicSharedCollection | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const [subfolderStack, setSubfolderStack] = useState<SharedCollectionItem[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [previewItem, setPreviewItem] = useState<SharedCollectionItem | null>(null);
  const [zipBusy, setZipBusy] = useState<boolean>(false);
  const [downloadingFileId, setDownloadingFileId] = useState<string | null>(null);
  const [zipError, setZipError] = useState<string | null>(null);
  const [nonZipBatch, setNonZipBatch] = useState<{
    title: string;
    items: NonZipDownloadTarget[];
  } | null>(null);
  const downloadTransfers = useDownloadProgressItems();

  const autoAttemptedRef = useRef(false);

  const unlockByCode = useCallback(async (rawCode: string, updateUrl = true) => {
    const norm = normalizeShareCode(rawCode);
    if (norm.length < 4) {
      setError('Wpisz poprawny kod dostępu (minimum 4 znaki).');
      return;
    }

    setLoading(true);
    setError(null);
    try {
      let found: PublicSharedCollection | null = await fetchPublicSharedCollectionFromRtdb(norm);
      let serverMsg = '';

      if (!found && !isBrowserOnlyDriveMode()) {
        try {
          const res = await fetch(`/api/public/shared/${encodeURIComponent(norm)}`, {
            headers: { Accept: 'application/json' },
            cache: 'no-store',
          });
          const text = await res.text();
          if (text && text.trim().startsWith('{')) {
            const parsed = JSON.parse(text) as {
              collection?: PublicSharedCollection;
              error?: string;
            };
            if (res.ok && parsed.collection) {
              found = parsed.collection;
            } else if (parsed.error) {
              serverMsg = parsed.error;
            }
          }
        } catch {
          // Non-fatal server fallback error
        }
      }

      if (!found) {
        setError(serverMsg || 'Nie znaleziono folderu dla podanego kodu dostępu.');
        setCollection(null);
        setUnlockedCode('');
        return;
      }

      setCollection(found);
      setUnlockedCode(norm);
      setSubfolderStack([]);
      setSelectedIds(new Set());
      setPreviewItem(null);
      setZipError(null);
      if (updateUrl) {
        syncCodeIntoAddressBar(norm);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (autoAttemptedRef.current) return;
    autoAttemptedRef.current = true;
    const fromUrl = extractCodeFromLocation();
    if (fromUrl) {
      setCodeInput(formatShareCode(fromUrl));
      void unlockByCode(fromUrl, false);
    }
  }, [unlockByCode]);

  const currentItems = useMemo(() => {
    if (!collection) return [];
    if (subfolderStack.length === 0) return collection.items;
    const top = subfolderStack[subfolderStack.length - 1];
    return Array.isArray(top.children) ? top.children : [];
  }, [collection, subfolderStack]);

  const sortedItems = useMemo(() => {
    return [...currentItems].sort((a, b) => {
      const aFolder = isFolder(a.mimeType, a.shortcutDetails);
      const bFolder = isFolder(b.mimeType, b.shortcutDetails);
      if (aFolder !== bFolder) return aFolder ? -1 : 1;
      return a.name.localeCompare(b.name, 'pl', { numeric: true, sensitivity: 'base' });
    });
  }, [currentItems]);

  const previewablePool = useMemo(
    () => sortedItems.filter((item) => !isFolder(item.mimeType, item.shortcutDetails)),
    [sortedItems]
  );

  const summaryStats = useMemo(() => countAllItems(currentItems), [currentItems]);

  const findItemRecursive = (
    items: SharedCollectionItem[],
    targetId: string
  ): SharedCollectionItem | null => {
    for (const item of items) {
      if (item.id === targetId || item.shortcutDetails?.targetId === targetId) return item;
      if (Array.isArray(item.children) && item.children.length > 0) {
        const hit = findItemRecursive(item.children, targetId);
        if (hit) return hit;
      }
    }
    return null;
  };

  const triggerZipDownload = (opts?: { folderId?: string; ids?: string[]; label?: string }) => {
    if (!collection || !unlockedCode || zipBusy) return;

    const normCode = normalizeShareCode(unlockedCode);
    const zipBaseName = formatDualDriveZipName();
    const zipFileName = `${zipBaseName}.zip`;
    setZipError(null);
    setZipBusy(true);

    void (async () => {
      try {
        let rootItems: SharedCollectionItem[] = collection.items;
        if (opts?.folderId) {
          const folder = findItemRecursive(collection.items, opts.folderId);
          rootItems = Array.isArray(folder?.children) ? folder.children : [];
        } else if (opts?.ids && opts.ids.length > 0) {
          const picked: SharedCollectionItem[] = [];
          for (const id of opts.ids) {
            const hit = findItemRecursive(collection.items, id);
            if (hit) picked.push(hit);
          }
          rootItems = picked;
        }
        await downloadPublicSharedZip(normCode, rootItems, {
          folderId: opts?.folderId,
          ids: opts?.ids,
          zipName: zipBaseName,
          itemCount: rootItems.length,
        });
      } catch (err) {
        setZipError(err instanceof Error ? err.message : 'Błąd pobierania archiwum ZIP.');
      } finally {
        setZipBusy(false);
      }
    })();
  };

  const triggerSingleFileDownload = (item: SharedCollectionItem) => {
    if (!unlockedCode) return;
    const normCode = normalizeShareCode(unlockedCode);
    setZipError(null);
    setDownloadingFileId(item.id);

    void (async () => {
      try {
        const ok = await downloadPublicSharedFile(normCode, item);
        if (!ok) {
          setZipError(`Nie udało się pobrać pliku „${item.name}”.`);
        }
      } catch (err) {
        setZipError(
          err instanceof Error ? err.message : `Nie udało się pobrać pliku „${item.name}”.`
        );
      } finally {
        setDownloadingFileId((prev) => (prev === item.id ? null : prev));
      }
    })();
  };

  const triggerNonZipDownload = (opts?: { folderId?: string; ids?: string[]; title?: string }) => {
    if (!collection || !unlockedCode) return;
    const normCode = normalizeShareCode(unlockedCode);
    let rootNodes: SharedCollectionItem[] = currentItems;
    if (opts?.folderId) {
      const folder = findItemRecursive(collection.items, opts.folderId);
      rootNodes = folder ? [folder] : [];
    } else if (opts?.ids && opts.ids.length > 0) {
      const picked: SharedCollectionItem[] = [];
      for (const id of opts.ids) {
        const hit = findItemRecursive(collection.items, id);
        if (hit) picked.push(hit);
      }
      rootNodes = picked;
    }
    const leafFiles = flattenCollectionFiles(rootNodes);
    if (leafFiles.length === 0) {
      setZipError('W wybranym zakresie nie ma żadnych plików do pobrania.');
      return;
    }
    if (leafFiles.length === 1) {
      triggerSingleFileDownload(leafFiles[0]);
      return;
    }
    const targets: NonZipDownloadTarget[] = leafFiles.map((file) => {
      const mimeType = getEffectiveMimeType(file.mimeType, file.shortcutDetails);
      return {
        id: file.id,
        name: file.name,
        size: file.size,
        mimeType,
        loadBlob: () => fetchPublicSharedFileBlob(normCode, file),
      };
    });
    const activeCrumb =
      subfolderStack.length > 0 ? subfolderStack[subfolderStack.length - 1] : null;
    setNonZipBatch({
      title: opts?.title || (activeCrumb ? activeCrumb.name : collection.name),
      items: targets,
    });
  };

  if (!collection) {
    return (
      <div className="relative flex min-h-[100dvh] flex-col items-center justify-center bg-[#F8FAFD] px-4 pt-[max(1.5rem,env(safe-area-inset-top))] pb-[max(1.5rem,env(safe-area-inset-bottom))] text-[#1F1F1F]">
        <div className="w-full max-w-md rounded-2xl border border-[#E1E3E1] bg-white p-6 shadow-[0_8px_30px_rgba(60,64,67,0.12)] sm:p-8">
          <div className="flex flex-col items-center text-center">
            <AppLogo className="h-12 w-12" />
            <h1 className="mt-4 text-xl font-semibold tracking-tight text-[#1F1F1F]">
              Udostępniony folder
            </h1>
            <p className="mt-1.5 text-sm text-[#5F6368]">
              Wpisz kod dostępu otrzymany od właściciela, aby przeglądać i pobierać pliki lub archiwa ZIP.
            </p>
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void unlockByCode(codeInput, true);
            }}
            className="mt-6 space-y-4"
          >
            <div>
              <label
                htmlFor="public-share-code-input"
                className="block text-xs font-medium text-[#444746]"
              >
                Kod dostępu
              </label>
              <div className="relative mt-1.5">
                <KeyRound className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#5F6368]" />
                <input
                  id="public-share-code-input"
                  type="text"
                  autoFocus
                  autoComplete="off"
                  value={codeInput}
                  onChange={(e) => {
                    setCodeInput(e.target.value.toUpperCase());
                    if (error) setError(null);
                  }}
                  placeholder="np. ABCD-1234"
                  className="w-full rounded-xl border border-[#C4C7C5] bg-[#F8FAFD] py-3 pl-10 pr-4 font-mono text-[16px] font-semibold tracking-widest text-[#1F1F1F] uppercase tabular-nums placeholder:font-sans placeholder:text-sm placeholder:font-normal placeholder:tracking-normal placeholder:normal-case placeholder:text-[#747775] focus:border-[#0B57D0] focus:bg-white focus:outline-none"
                />
              </div>
            </div>

            {error && (
              <div className="rounded-xl border border-[#F4C7C3] bg-[#FCE8E6] px-3.5 py-2.5 text-xs font-medium text-[#D93025]">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="flex h-11 w-full items-center justify-center gap-2 rounded-full bg-[#0B57D0] px-5 text-sm font-medium text-white transition-colors hover:bg-[#0842A0] disabled:opacity-60"
            >
              {loading ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>Sprawdzanie kodu...</span>
                </>
              ) : (
                <span>Otwórz folder</span>
              )}
            </button>
          </form>
        </div>
      </div>
    );
  }

  const activeFolderCrumb =
    subfolderStack.length > 0 ? subfolderStack[subfolderStack.length - 1] : null;

  const previewIndex = previewItem
    ? previewablePool.findIndex((item) => item.id === previewItem.id)
    : -1;

  return (
    <div className="flex min-h-[100dvh] flex-col bg-[#F8FAFD] pb-[env(safe-area-inset-bottom)] text-[#1F1F1F]">
      <header className="sticky top-0 z-30 border-b border-[#E1E3E1] bg-white/95 px-4 pb-3 pt-[max(0.75rem,env(safe-area-inset-top))] backdrop-blur-md sm:px-6">
        <div className="mx-auto flex max-w-7xl flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
          <div className="flex min-w-0 items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-3">
              <AppLogo className="h-9 w-9 shrink-0" />
              <div className="min-w-0">
                <h1 className="truncate text-base font-semibold text-[#1F1F1F] sm:text-lg">
                  {collection.name}
                </h1>
                <p className="truncate text-xs text-[#5F6368] tabular-nums">
                  {summaryStats.count} {summaryStats.count === 1 ? 'plik' : 'plików'}
                  {summaryStats.totalBytes > 0 ? ` · ${formatBytes(summaryStats.totalBytes)}` : ''}
                  {collection.description ? ` · ${collection.description}` : ''}
                </p>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 overflow-x-auto pb-0.5 sm:overflow-visible sm:pb-0">
            <button
              type="button"
              disabled={currentItems.length === 0}
              onClick={() =>
                triggerNonZipDownload(
                  activeFolderCrumb
                    ? { folderId: activeFolderCrumb.id, title: activeFolderCrumb.name }
                    : { title: collection.name }
                )
              }
              className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-full border border-[#C4C7C5] bg-white px-3.5 text-xs font-medium text-[#1F1F1F] hover:bg-[#F0F4F9] disabled:opacity-60"
            >
              <Download className="h-3.5 w-3.5 text-[#0B57D0]" />
              <span>Pobierz pliki</span>
            </button>

            <button
              type="button"
              disabled={zipBusy || collection.items.length === 0}
              onClick={() =>
                triggerZipDownload(
                  activeFolderCrumb
                    ? { folderId: activeFolderCrumb.id, label: activeFolderCrumb.name }
                    : { label: collection.name }
                )
              }
              className="inline-flex h-10 shrink-0 items-center gap-2 rounded-full bg-[#0B57D0] px-4 text-xs font-medium text-white hover:bg-[#0842A0] disabled:opacity-60"
            >
              {zipBusy ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Archive className="h-4 w-4" />
              )}
              <span>
                {activeFolderCrumb ? 'Pobierz folder (.zip)' : 'Pobierz wszystko (.zip)'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                setCollection(null);
                setUnlockedCode('');
                setSubfolderStack([]);
                setSelectedIds(new Set());
                setPreviewItem(null);
                setZipError(null);
                syncCodeIntoAddressBar(null);
              }}
              className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-full border border-[#C4C7C5] bg-white px-3.5 text-xs font-medium text-[#444746] hover:bg-[#F0F4F9]"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>Wyjdź</span>
            </button>
          </div>
        </div>
      </header>

      <main
        className={`mx-auto w-full max-w-7xl flex-1 px-4 py-5 sm:px-6 ${
          selectedIds.size > 0 ? 'pb-24 sm:pb-6' : ''
        }`}
      >
        {subfolderStack.length > 0 && (
          <nav
            aria-label="Ścieżka folderu"
            className="mb-4 flex flex-wrap items-center gap-1 text-sm text-[#444746]"
          >
            <button
              type="button"
              onClick={() => {
                setSubfolderStack([]);
                setSelectedIds(new Set());
              }}
              className="min-h-[36px] rounded-lg px-2.5 py-1 font-medium hover:bg-[#E9EEF6]"
            >
              {collection.name}
            </button>
            {subfolderStack.map((crumb, idx) => (
              <span key={crumb.id} className="inline-flex items-center gap-1">
                <ChevronRight className="h-4 w-4 text-[#747775]" />
                <button
                  type="button"
                  onClick={() => {
                    setSubfolderStack((prev) => prev.slice(0, idx + 1));
                    setSelectedIds(new Set());
                  }}
                  className={`min-h-[36px] rounded-lg px-2.5 py-1 hover:bg-[#E9EEF6] ${
                    idx === subfolderStack.length - 1 ? 'font-semibold text-[#1F1F1F]' : ''
                  }`}
                >
                  {crumb.name}
                </button>
              </span>
            ))}
          </nav>
        )}

        {zipError && (
          <div className="mb-4 flex items-center justify-between gap-3 rounded-xl border border-[#F4C7C3] bg-[#FCE8E6] px-4 py-3 text-xs font-medium text-[#D93025]">
            <span>{zipError}</span>
            <button
              type="button"
              onClick={() => setZipError(null)}
              aria-label="Zamknij komunikat"
              className="rounded-full p-1 hover:bg-black/5"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {selectedIds.size > 0 && (
          <div className="sticky top-[72px] z-20 mb-4 hidden flex-wrap items-center justify-between gap-2 rounded-2xl border border-[#C2E7FF] bg-[#EDF2FA]/95 px-3.5 py-2.5 shadow-md backdrop-blur-md sm:flex">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setSelectedIds(new Set())}
                aria-label="Odznacz wszystko"
                className="flex h-8 w-8 items-center justify-center rounded-full text-[#444746] hover:bg-black/10"
              >
                <X className="h-4 w-4" />
              </button>
              <span className="text-xs font-semibold text-[#001D35] tabular-nums">
                Wybrano {selectedIds.size}
              </span>
              {selectedIds.size < sortedItems.length && (
                <button
                  type="button"
                  onClick={() => setSelectedIds(new Set(sortedItems.map((i) => i.id)))}
                  className="rounded-full px-2.5 py-1 text-xs font-medium text-[#0B57D0] hover:bg-white/70"
                >
                  Zaznacz wszystkie ({sortedItems.length})
                </button>
              )}
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() =>
                  triggerNonZipDownload({
                    ids: Array.from(selectedIds),
                    title:
                      selectedIds.size === 1
                        ? sortedItems.find((i) => selectedIds.has(i.id))?.name || collection.name
                        : `${collection.name} · wybrane`,
                  })
                }
                className="inline-flex h-9 items-center gap-2 rounded-full border border-[#C4C7C5] bg-white px-4 text-xs font-medium text-[#1F1F1F] hover:bg-[#F0F4F9]"
              >
                <Download className="h-3.5 w-3.5 text-[#0B57D0]" />
                <span>Pobierz pliki</span>
              </button>

              <button
                type="button"
                disabled={zipBusy}
                onClick={() =>
                  triggerZipDownload({
                    ids: Array.from(selectedIds),
                    label:
                      selectedIds.size === 1
                        ? sortedItems.find((i) => selectedIds.has(i.id))?.name || collection.name
                        : `${collection.name}-wybrane`,
                  })
                }
                className="inline-flex h-9 items-center gap-2 rounded-full bg-[#0B57D0] px-4 text-xs font-medium text-white hover:bg-[#0842A0] disabled:opacity-60"
              >
                {zipBusy ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Archive className="h-3.5 w-3.5" />
                )}
                <span>Pobierz zaznaczone (.zip)</span>
              </button>
            </div>
          </div>
        )}

        {sortedItems.length === 0 ? (
          <div className="flex min-h-[280px] flex-col items-center justify-center rounded-2xl border border-dashed border-[#C4C7C5] bg-white p-8 text-center">
            <FolderOpen className="h-10 w-10 text-[#5F6368]" />
            <p className="mt-3 text-sm font-medium text-[#1F1F1F]">Ten folder jest pusty</p>
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
            {sortedItems.map((item) => {
              const folder = isFolder(item.mimeType, item.shortcutDetails);
              return (
                <PublicItemCard
                  key={item.id}
                  code={unlockedCode}
                  item={item}
                  selected={selectedIds.has(item.id)}
                  downloading={downloadingFileId === item.id}
                  onToggleSelect={() => {
                    setSelectedIds((prev) => {
                      const next = new Set(prev);
                      if (next.has(item.id)) next.delete(item.id);
                      else next.add(item.id);
                      return next;
                    });
                  }}
                  onOpen={() => {
                    if (folder) {
                      setSubfolderStack((prev) => [...prev, item]);
                      setSelectedIds(new Set());
                    } else {
                      setPreviewItem(item);
                    }
                  }}
                  onDownloadZipFolder={() =>
                    triggerZipDownload({ folderId: item.id, label: item.name })
                  }
                  onDownloadFolderFiles={() =>
                    triggerNonZipDownload({ folderId: item.id, title: item.name })
                  }
                  onDownloadFile={() => triggerSingleFileDownload(item)}
                />
              );
            })}
          </div>
        )}
      </main>

      {selectedIds.size > 0 && (
        <div className="fixed inset-x-0 bottom-0 z-30 flex items-center justify-between gap-2 border-t border-[#C2E7FF] bg-[#EDF2FA]/95 px-4 pt-2.5 pb-[max(0.65rem,env(safe-area-inset-bottom))] shadow-[0_-4px_20px_rgba(0,29,53,0.12)] backdrop-blur-md sm:hidden">
          <div className="flex min-w-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => setSelectedIds(new Set())}
              aria-label="Odznacz wszystko"
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-[#444746] hover:bg-black/10"
            >
              <X className="h-4 w-4" />
            </button>
            <div className="min-w-0">
              <p className="text-xs font-semibold text-[#001D35] tabular-nums">
                Wybrano {selectedIds.size}
              </p>
              {selectedIds.size < sortedItems.length && (
                <button
                  type="button"
                  onClick={() => setSelectedIds(new Set(sortedItems.map((i) => i.id)))}
                  className="text-[11px] font-medium text-[#0B57D0] underline"
                >
                  Zaznacz wszystkie ({sortedItems.length})
                </button>
              )}
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() =>
                triggerNonZipDownload({
                  ids: Array.from(selectedIds),
                  title:
                    selectedIds.size === 1
                      ? sortedItems.find((i) => selectedIds.has(i.id))?.name || collection.name
                      : `${collection.name} · wybrane`,
                })
              }
              className="inline-flex h-11 shrink-0 items-center gap-1.5 rounded-full border border-[#C4C7C5] bg-white px-3.5 text-xs font-medium text-[#1F1F1F] hover:bg-[#F0F4F9]"
            >
              <Download className="h-4 w-4 text-[#0B57D0]" />
              <span>Pliki</span>
            </button>

            <button
              type="button"
              disabled={zipBusy}
              onClick={() =>
                triggerZipDownload({
                  ids: Array.from(selectedIds),
                  label:
                    selectedIds.size === 1
                      ? sortedItems.find((i) => selectedIds.has(i.id))?.name || collection.name
                      : `${collection.name}-wybrane`,
                })
              }
              className="inline-flex h-11 shrink-0 items-center gap-1.5 rounded-full bg-[#0B57D0] px-3.5 text-xs font-medium text-white hover:bg-[#0842A0] disabled:opacity-60"
            >
              {zipBusy ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Archive className="h-4 w-4" />
              )}
              <span>ZIP</span>
            </button>
          </div>
        </div>
      )}

      {previewItem && (
        <PublicPreviewLightbox
          code={unlockedCode}
          item={previewItem}
          hasPrev={previewIndex > 0}
          hasNext={previewIndex >= 0 && previewIndex < previewablePool.length - 1}
          currentIndex={previewIndex}
          totalCount={previewablePool.length}
          onPrev={() => {
            if (previewIndex > 0) setPreviewItem(previewablePool[previewIndex - 1]);
          }}
          onNext={() => {
            if (previewIndex >= 0 && previewIndex < previewablePool.length - 1) {
              setPreviewItem(previewablePool[previewIndex + 1]);
            }
          }}
          onDownload={() => triggerSingleFileDownload(previewItem)}
          onClose={() => setPreviewItem(null)}
        />
      )}

      {nonZipBatch && (
        <MultiFileDownloadModal
          title={nonZipBatch.title}
          items={nonZipBatch.items}
          onClose={() => setNonZipBatch(null)}
        />
      )}

      <TransferToastBar
        transfers={downloadTransfers}
        toasts={[]}
        onDismissToast={() => {}}
        onDismissTransfer={dismissDownloadTask}
      />
      <ReadyDownloadBanner />
    </div>
  );
}
