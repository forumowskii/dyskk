import { useEffect, useState } from 'react';
import {
  authorizedFetch,
  getDefaultDriveOAuthToken,
  isBrowserOnlyDriveMode,
} from '../firebase';
import { isHeicFile } from './formatters';
import {
  convertHeicBlobToJpeg,
  isRawHeicBlob,
  prewarmHeicDecoder,
} from './heicDecoder';
import {
  saveBlobOnDevice,
  triggerServerUrlDownloadAfterAsync,
} from './mobileDownload';

const MAX_MEDIA_CACHE = 2500;
const MAX_CONCURRENT_THUMB_FETCHES = 6;
const FAILED_THUMB_TTL_MS = 3 * 60 * 1000;

const mediaBlobCache = new Map<string, string>();
const decodedImageUrls = new Set<string>();
const inflightRequests = new Map<string, Promise<string>>();
const failedThumbnailIds = new Map<string, number>();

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

function extractFileIdFromThumbnailUrl(url: string): string | null {
  const prefix = '/api/drive/thumbnail/';
  const idx = url.indexOf(prefix);
  if (idx === -1) return null;
  const rest = url.slice(idx + prefix.length);
  const qIdx = rest.indexOf('?');
  const raw = qIdx === -1 ? rest : rest.slice(0, qIdx);
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export function hasThumbnailFailed(fileId: string): boolean {
  const ts = failedThumbnailIds.get(fileId);
  if (!ts) return false;
  if (Date.now() - ts > FAILED_THUMB_TTL_MS) {
    failedThumbnailIds.delete(fileId);
    return false;
  }
  return true;
}

function markThumbnailFailed(fileId: string): void {
  if (failedThumbnailIds.size > 1000) {
    failedThumbnailIds.clear();
  }
  failedThumbnailIds.set(fileId, Date.now());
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
  maxDimension?: number;
}

function fetchAuthorizedBlobUrl(url: string, options?: FetchBlobOptions): Promise<string> {
  const existing = mediaBlobCache.get(url);
  if (existing) {
    mediaBlobCache.delete(url);
    mediaBlobCache.set(url, existing);
    return Promise.resolve(existing);
  }

  const isThumbnail = url.includes('/api/drive/thumbnail/');

  if (isHeicFile(options?.mimeType, options?.fileName)) {
    prewarmHeicDecoder();
  }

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
        if (isThumbnail) {
          const thumbId = extractFileIdFromThumbnailUrl(url);
          if (thumbId) markThumbnailFailed(thumbId);
        }
        throw new Error(`HTTP ${res.status}`);
      }
      if (isThumbnail) {
        const thumbId = extractFileIdFromThumbnailUrl(url);
        if (thumbId) failedThumbnailIds.delete(thumbId);
      }

      let blob = await readResponseBlobWithProgress(res, options?.onProgress);
      let isImageBlob = blob.type.startsWith('image/') && blob.type !== 'image/svg+xml';

      if (await isRawHeicBlob(blob, options?.fileName, options?.mimeType)) {
        options?.onDecodingHeic?.();
        blob = await convertHeicBlobToJpeg(blob, {
          quality: options?.heicQuality ?? 0.88,
          maxDimension: options?.maxDimension,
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
  options?: {
    fileName?: string;
    mimeType?: string;
    heicQuality?: number;
    maxDimension?: number;
  }
) {
  if (!url) return;
  if (mediaBlobCache.has(url) || inflightRequests.has(url)) return;
  void fetchAuthorizedBlobUrl(url, {
    fileName: options?.fileName,
    mimeType: options?.mimeType,
    heicQuality: options?.heicQuality,
    maxDimension: options?.maxDimension,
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
    maxDimension?: number;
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
  const maxDimension = options?.maxDimension;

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
        maxDimension,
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
  }, [url, delayMs, fileName, mimeType, heicQuality, maxDimension]);

  return { objectUrl, loading, decodingHeic, error, progress };
}

export async function downloadAuthorizedFile(url: string, filename: string): Promise<void> {
  if (!isBrowserOnlyDriveMode()) {
    const previewMatch = url.match(/\/api\/drive\/preview\/([^/?]+)/);
    const fileId = previewMatch?.[1] ? decodeURIComponent(previewMatch[1]) : '';
    if (fileId) {
      const ticketRes = await authorizedFetch('/api/drive/download-ticket', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          kind: 'file',
          fileId,
          oauthToken: getDefaultDriveOAuthToken()?.accessToken,
        }),
      });
      if (ticketRes.ok) {
        const data = (await ticketRes.json()) as { ticketUrl?: string };
        if (data.ticketUrl) {
          triggerServerUrlDownloadAfterAsync(data.ticketUrl, filename);
          return;
        }
      }
    }
  }

  const res = await authorizedFetch(url);
  if (!res.ok) {
    throw new Error(`Nie udało się pobrać pliku (${res.status}).`);
  }
  const blob = await res.blob();
  saveBlobOnDevice(blob, filename);
}

export async function downloadItemsAsZip(params: {
  items: Array<{
    id: string;
    name: string;
    mimeType: string;
    sourceAccountId?: string;
    oauthToken?: string;
    shortcutDetails?: { targetId?: string; targetMimeType?: string };
  }>;
  zipName: string;
  tokensByAccountId?: Record<string, string>;
}): Promise<void> {
  const safeZipName = params.zipName.toLowerCase().endsWith('.zip')
    ? params.zipName
    : `${params.zipName}.zip`;

  if (!isBrowserOnlyDriveMode()) {
    const ticketRes = await authorizedFetch('/api/drive/download-ticket', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        kind: 'zip',
        items: params.items,
        zipName: safeZipName,
        tokensByAccountId: params.tokensByAccountId || {},
      }),
    });
    if (ticketRes.ok) {
      const data = (await ticketRes.json()) as { ticketUrl?: string };
      if (data.ticketUrl) {
        triggerServerUrlDownloadAfterAsync(data.ticketUrl, safeZipName);
        return;
      }
    } else {
      let errMessage = `Nie udało się utworzyć archiwum ZIP (${ticketRes.status}).`;
      try {
        const errData = (await ticketRes.json()) as { error?: string };
        if (errData?.error) errMessage = errData.error;
      } catch {
        // Ignore parse error
      }
      throw new Error(errMessage);
    }
  }

  const res = await authorizedFetch('/api/drive/download-zip', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      items: params.items,
      zipName: safeZipName,
      tokensByAccountId: params.tokensByAccountId || {},
    }),
  });
  if (!res.ok) {
    let errMessage = `Nie udało się utworzyć archiwum ZIP (${res.status}).`;
    try {
      const data = (await res.json()) as { error?: string };
      if (data?.error) errMessage = data.error;
    } catch {
      // Ignore parse error
    }
    throw new Error(errMessage);
  }
  const blob = await res.blob();
  saveBlobOnDevice(blob, safeZipName);
}

