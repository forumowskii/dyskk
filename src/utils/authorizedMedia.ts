import { useEffect, useState } from 'react';
import { authorizedFetch } from '../firebase';
import { convertHeicBlobToJpeg, isRawHeicBlob } from './heicDecoder';

const MAX_MEDIA_CACHE = 400;
const MAX_CONCURRENT_THUMB_FETCHES = 6;

const mediaBlobCache = new Map<string, string>();
const decodedImageUrls = new Set<string>();
const inflightRequests = new Map<string, Promise<string>>();

let activeThumbFetches = 0;
const thumbQueue: Array<() => void> = [];

function acquireThumbSlot(): Promise<void> {
  if (activeThumbFetches < MAX_CONCURRENT_THUMB_FETCHES) {
    activeThumbFetches += 1;
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    thumbQueue.push(() => {
      activeThumbFetches += 1;
      resolve();
    });
  });
}

function releaseThumbSlot() {
  activeThumbFetches = Math.max(0, activeThumbFetches - 1);
  const next = thumbQueue.shift();
  if (next) {
    next();
  }
}

function rememberBlobUrl(url: string, blobUrl: string, isImageBlob: boolean) {
  if (mediaBlobCache.size >= MAX_MEDIA_CACHE) {
    const oldestKey = mediaBlobCache.keys().next().value;
    if (oldestKey) {
      const oldUrl = mediaBlobCache.get(oldestKey);
      mediaBlobCache.delete(oldestKey);
      decodedImageUrls.delete(oldestKey);
      if (oldUrl) {
        URL.revokeObjectURL(oldUrl);
      }
    }
  }
  mediaBlobCache.set(url, blobUrl);
  if (isImageBlob) {
    decodedImageUrls.add(url);
  }
}

export function getCachedThumbnailUrlForFile(fileId: string): string | null {
  const encoded = encodeURIComponent(fileId);
  const candidates = [
    `/api/drive/thumbnail/${encoded}?size=2048`,
    `/api/drive/thumbnail/${encoded}?size=1600`,
    `/api/drive/thumbnail/${encoded}?size=1400`,
    `/api/drive/thumbnail/${encoded}?size=480`,
  ];
  for (const url of candidates) {
    const hit = mediaBlobCache.get(url);
    if (hit) return hit;
  }
  const previewUrl = `/api/drive/preview/${encoded}`;
  if (decodedImageUrls.has(previewUrl)) {
    return mediaBlobCache.get(previewUrl) || null;
  }
  return null;
}

async function readResponseBlobWithProgress(
  res: Response,
  onProgress?: (pct: number) => void
): Promise<Blob> {
  const totalHeader = res.headers.get('content-length');
  const totalBytes = totalHeader ? Number(totalHeader) : 0;

  if (!onProgress || !res.body || !Number.isFinite(totalBytes) || totalBytes <= 0) {
    return res.blob();
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let loaded = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(new Uint8Array(value));
      loaded += value.byteLength;
      onProgress(Math.min(99, Math.round((loaded / totalBytes) * 100)));
    }
  }

  const contentType = res.headers.get('content-type') || 'application/octet-stream';
  return new Blob(chunks, { type: contentType });
}

interface FetchBlobOptions {
  signal?: AbortSignal;
  onProgress?: (pct: number) => void;
  onDecodingHeic?: () => void;
  fileName?: string;
  mimeType?: string;
  heicQuality?: number;
}

function fetchAuthorizedBlobUrl(url: string, options?: FetchBlobOptions): Promise<string> {
  const existing = mediaBlobCache.get(url);
  if (existing) {
    mediaBlobCache.delete(url);
    mediaBlobCache.set(url, existing);
    return Promise.resolve(existing);
  }

  const isThumbnail = url.includes('/api/drive/thumbnail/');

  // For thumbnails (and non-abortable requests), deduplicate via inflightRequests
  if (isThumbnail || !options?.signal) {
    const inflight = inflightRequests.get(url);
    if (inflight) {
      return inflight;
    }
  }

  const promise = (async () => {
    if (isThumbnail) {
      await acquireThumbSlot();
    }
    try {
      const res = await authorizedFetch(url, {
        signal: isThumbnail ? undefined : options?.signal,
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      let blob = await readResponseBlobWithProgress(res, options?.onProgress);
      let isImageBlob = blob.type.startsWith('image/') && blob.type !== 'image/svg+xml';

      if (await isRawHeicBlob(blob, options?.fileName, options?.mimeType)) {
        options?.onDecodingHeic?.();
        blob = await convertHeicBlobToJpeg(blob, {
          quality: options?.heicQuality ?? 0.9,
          signal: isThumbnail ? undefined : options?.signal,
        });
        isImageBlob = true;
      }

      const blobUrl = URL.createObjectURL(blob);
      rememberBlobUrl(url, blobUrl, isImageBlob);
      return blobUrl;
    } finally {
      if (isThumbnail) {
        releaseThumbSlot();
      }
      inflightRequests.delete(url);
    }
  })();

  if (isThumbnail || !options?.signal) {
    inflightRequests.set(url, promise);
  }
  return promise;
}

export function preloadAuthorizedMediaUrl(
  url: string | null | undefined,
  options?: { fileName?: string; mimeType?: string }
) {
  if (!url) return;
  if (mediaBlobCache.has(url) || inflightRequests.has(url)) return;
  void fetchAuthorizedBlobUrl(url, {
    fileName: options?.fileName,
    mimeType: options?.mimeType,
  }).catch(() => {
    // Ignore background prefetch errors
  });
}

export function useAuthorizedMediaUrl(
  url: string | null,
  options?: {
    delayMs?: number;
    fileName?: string;
    mimeType?: string;
    heicQuality?: number;
  }
): {
  objectUrl: string | null;
  loading: boolean;
  decodingHeic: boolean;
  error: boolean;
  progress: number | null;
} {
  const cachedImmediate = url ? mediaBlobCache.get(url) || null : null;
  const [objectUrl, setObjectUrl] = useState<string | null>(cachedImmediate);
  const [loading, setLoading] = useState<boolean>(Boolean(url && !cachedImmediate));
  const [decodingHeic, setDecodingHeic] = useState<boolean>(false);
  const [error, setError] = useState<boolean>(false);
  const [progress, setProgress] = useState<number | null>(null);
  const delayMs = options?.delayMs ?? 0;
  const fileName = options?.fileName;
  const mimeType = options?.mimeType;
  const heicQuality = options?.heicQuality;

  useEffect(() => {
    if (!url) {
      setObjectUrl(null);
      setLoading(false);
      setDecodingHeic(false);
      setError(false);
      setProgress(null);
      return;
    }

    const cached = mediaBlobCache.get(url);
    if (cached) {
      setObjectUrl(cached);
      setLoading(false);
      setDecodingHeic(false);
      setError(false);
      setProgress(100);
      return;
    }

    let cancelled = false;
    const abortController = new AbortController();
    setLoading(true);
    setDecodingHeic(false);
    setError(false);
    setObjectUrl(null);
    setProgress(null);

    const startFetch = () => {
      if (cancelled) return;
      void fetchAuthorizedBlobUrl(url, {
        signal: abortController.signal,
        fileName,
        mimeType,
        heicQuality,
        onProgress: (pct) => {
          if (!cancelled) setProgress(pct);
        },
        onDecodingHeic: () => {
          if (!cancelled) setDecodingHeic(true);
        },
      })
        .then((blobUrl) => {
          if (cancelled) return;
          setObjectUrl(blobUrl);
          setLoading(false);
          setDecodingHeic(false);
          setError(false);
          setProgress(100);
        })
        .catch(() => {
          if (cancelled || abortController.signal.aborted) return;
          setObjectUrl(null);
          setLoading(false);
          setDecodingHeic(false);
          setError(true);
        });
    };

    const timerId =
      delayMs > 0 ? window.setTimeout(startFetch, delayMs) : (startFetch(), null);

    return () => {
      cancelled = true;
      if (timerId !== null) {
        window.clearTimeout(timerId);
      }
      abortController.abort();
    };
  }, [url, delayMs, fileName, mimeType, heicQuality]);

  return { objectUrl, loading, decodingHeic, error, progress };
}

export async function downloadAuthorizedFile(url: string, filename: string): Promise<void> {
  const res = await authorizedFetch(url);
  if (!res.ok) {
    throw new Error(`Nie udało się pobrać pliku (${res.status}).`);
  }
  const blob = await res.blob();
  const blobUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = blobUrl;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  setTimeout(() => URL.revokeObjectURL(blobUrl), 15000);
}
