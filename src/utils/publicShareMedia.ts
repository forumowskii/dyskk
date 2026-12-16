import { zipSync } from 'fflate';
import {
  completeDownloadTask,
  failDownloadTask,
  formatDownloadByteProgress,
  readResponseBlobWithStreamProgress,
  startDownloadTask,
  updateDownloadTask,
} from './downloadTracker';
import { saveBlobOnDevice } from './mobileDownload';
import {
  authorizedFetch,
  fetchPublicSharedMediaChunksFromRtdb,
  fetchPublicSharedMediaItemFromRtdb,
  getDriveOAuthTokenForAccount,
  getPublicSharedMediaKeys,
  isBrowserOnlyDriveMode,
  normalizeShareCode,
  savePublicSharedMediaChunkToRtdb,
  savePublicSharedMediaToRtdb,
  type PublicSharedMediaEntry,
} from '../firebase';
import type { SharedCollection, SharedCollectionItem } from '../types/drive';
import {
  getEffectiveDriveId,
  getEffectiveMimeType,
  isFolder,
  isPreviewableImage,
  isVideoFile,
} from './formatters';
import { convertHeicBlobToJpeg, isRawHeicBlob } from './heicDecoder';

const MAX_RTDB_BINARY_BYTES = 5 * 1024 * 1024;
export const MAX_EXTERNAL_SHARED_FILE_BYTES = 40 * 1024 * 1024;
const CHUNK_CHAR_SIZE = 750_000;
const DIRECT_IMAGE_MIMES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/gif',
]);

const activeSyncKeys = new Set<string>();
const publicMediaMemoryCache = new Map<string, PublicSharedMediaEntry | null>();
const inflightPublicMediaReads = new Map<string, Promise<PublicSharedMediaEntry | null>>();

function flattenLeafItems(items: SharedCollectionItem[]): SharedCollectionItem[] {
  const out: SharedCollectionItem[] = [];
  for (const item of items) {
    if (isFolder(item.mimeType, item.shortcutDetails)) {
      if (Array.isArray(item.children) && item.children.length > 0) {
        out.push(...flattenLeafItems(item.children));
      }
    } else if (item.id) {
      out.push(item);
    }
  }
  return out;
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('Nie udało się odczytać danych binarnych pliku.'));
      }
    };
    reader.onerror = () => reject(reader.error || new Error('Błąd konwersji pliku.'));
    reader.readAsDataURL(blob);
  });
}

async function renderResizedJpegDataUrl(
  blob: Blob,
  maxDimension: number,
  quality: number
): Promise<string> {
  if (typeof document === 'undefined') {
    return blobToDataUrl(blob);
  }

  let width = 0;
  let height = 0;
  let drawSource: CanvasImageSource;
  let cleanup: (() => void) | null = null;

  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(blob);
    width = bitmap.width;
    height = bitmap.height;
    drawSource = bitmap;
    cleanup = () => bitmap.close();
  } else {
    const objUrl = URL.createObjectURL(blob);
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Nie można wczytać obrazu.'));
      el.src = objUrl;
    });
    width = img.naturalWidth || img.width;
    height = img.naturalHeight || img.height;
    drawSource = img;
    cleanup = () => URL.revokeObjectURL(objUrl);
  }

  try {
    if (width <= 0 || height <= 0) {
      return blobToDataUrl(blob);
    }
    const scale = Math.min(1, maxDimension / Math.max(width, height));
    const targetW = Math.max(1, Math.round(width * scale));
    const targetH = Math.max(1, Math.round(height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return blobToDataUrl(blob);
    }
    ctx.drawImage(drawSource, 0, 0, targetW, targetH);
    return canvas.toDataURL('image/jpeg', quality);
  } finally {
    cleanup?.();
  }
}

async function renderVideoPosterDataUrl(file: File, maxDimension = 480): Promise<string | undefined> {
  if (typeof document === 'undefined') return undefined;
  const objUrl = URL.createObjectURL(file);
  try {
    return await new Promise<string | undefined>((resolve) => {
      const video = document.createElement('video');
      video.preload = 'metadata';
      video.muted = true;
      video.playsInline = true;
      let settled = false;
      const done = (val?: string) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        video.src = '';
        resolve(val);
      };
      const timer = window.setTimeout(() => done(undefined), 3500);
      video.onloadeddata = () => {
        const w = video.videoWidth || 0;
        const h = video.videoHeight || 0;
        if (w <= 0 || h <= 0) {
          done(undefined);
          return;
        }
        try {
          const scale = Math.min(1, maxDimension / Math.max(w, h));
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(w * scale));
          canvas.height = Math.max(1, Math.round(h * scale));
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            done(undefined);
            return;
          }
          ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
          done(canvas.toDataURL('image/jpeg', 0.78));
        } catch {
          done(undefined);
        }
      };
      video.onerror = () => done(undefined);
      video.src = objUrl;
    });
  } finally {
    URL.revokeObjectURL(objUrl);
  }
}

export function evictPublicMediaCache(rawCode: string, itemId?: string): void {
  const norm = normalizeShareCode(rawCode);
  if (!norm) return;
  if (itemId) {
    publicMediaMemoryCache.delete(`${norm}:${itemId}`);
    return;
  }
  const prefix = `${norm}:`;
  for (const key of Array.from(publicMediaMemoryCache.keys())) {
    if (key.startsWith(prefix)) {
      publicMediaMemoryCache.delete(key);
    }
  }
}

export async function saveExternalFileToPublicRtdb(
  rawCode: string,
  file: File,
  itemId: string,
  options?: {
    onProgress?: (pct: number) => void;
  }
): Promise<{ chunkCount?: number; mimeType: string }> {
  const norm = normalizeShareCode(rawCode);
  if (!norm) {
    throw new Error('Brak prawidłowego kodu udostępnienia.');
  }
  if (file.size > MAX_EXTERNAL_SHARED_FILE_BYTES) {
    throw new Error(
      `Plik „${file.name}” przekracza limit 40 MB dla plików spoza Dysku Google.`
    );
  }

  const effMime = file.type || 'application/octet-stream';
  options?.onProgress?.(10);

  let thumbDataUrl: string | undefined;
  if (isPreviewableImage(effMime, file.name)) {
    try {
      let thumbBlob: Blob = file;
      if (await isRawHeicBlob(file, file.name, effMime)) {
        thumbBlob = await convertHeicBlobToJpeg(file, {
          quality: 0.85,
          maxDimension: 1200,
        });
      }
      thumbDataUrl = await renderResizedJpegDataUrl(thumbBlob, 480, 0.78);
    } catch {
      // Optional thumbnail failure shouldn't block file upload
    }
  } else if (isVideoFile(effMime, file.name)) {
    thumbDataUrl = await renderVideoPosterDataUrl(file, 480).catch(() => undefined);
  }

  options?.onProgress?.(30);
  const fullDataUrl = await blobToDataUrl(file);
  options?.onProgress?.(45);

  let entry: PublicSharedMediaEntry;
  if (fullDataUrl.length <= CHUNK_CHAR_SIZE) {
    entry = {
      id: itemId,
      name: file.name || 'Plik',
      mimeType: effMime,
      ...(thumbDataUrl ? { thumbDataUrl } : {}),
      mediaDataUrl: fullDataUrl,
      updatedAt: Date.now(),
    };
    await savePublicSharedMediaToRtdb(norm, entry);
    options?.onProgress?.(100);
  } else {
    const chunks: string[] = [];
    for (let offset = 0; offset < fullDataUrl.length; offset += CHUNK_CHAR_SIZE) {
      chunks.push(fullDataUrl.slice(offset, offset + CHUNK_CHAR_SIZE));
    }
    for (let i = 0; i < chunks.length; i += 1) {
      await savePublicSharedMediaChunkToRtdb(norm, itemId, i, chunks[i]);
      const pct = 45 + Math.round(((i + 1) / chunks.length) * 48);
      options?.onProgress?.(Math.min(93, pct));
    }
    entry = {
      id: itemId,
      name: file.name || 'Plik',
      mimeType: effMime,
      ...(thumbDataUrl ? { thumbDataUrl } : {}),
      chunkCount: chunks.length,
      updatedAt: Date.now(),
    };
    await savePublicSharedMediaToRtdb(norm, entry);
    options?.onProgress?.(100);
  }

  publicMediaMemoryCache.set(`${norm}:${itemId}`, entry);
  return {
    chunkCount: entry.chunkCount,
    mimeType: effMime,
  };
}

export interface PublicThumbSeedPair {
  sourceFileId: string;
  targetItemId: string;
  name: string;
  mimeType: string;
  token?: string | null;
}

export async function generateThumbnailDataUrlFromSource(
  sourceFileId: string,
  meta: { name?: string; mimeType?: string; token?: string | null }
): Promise<string | null> {
  if (!sourceFileId) return null;
  const effMime = meta.mimeType || 'application/octet-stream';
  if (!isPreviewableImage(effMime, meta.name || '')) {
    return null;
  }

  let blob: Blob | null = null;
  // 1) Fast path: use the already-indexed source Drive file's 480px JPEG thumbnail
  try {
    const thumbRes = await authorizedFetch(
      `/api/drive/thumbnail/${encodeURIComponent(sourceFileId)}?size=480`,
      { driveOAuthToken: meta.token ?? null }
    );
    if (thumbRes.ok) {
      const candidate = await thumbRes.blob();
      const cType = (candidate.type || '').toLowerCase();
      if (
        candidate.size > 32 &&
        !cType.includes('text/html') &&
        !cType.includes('application/json')
      ) {
        blob = candidate;
      }
    }
  } catch {
    // Fall back to source preview below
  }

  // 2) Fallback: decode original source preview (e.g. if source HEIC also lacks Drive thumbnail)
  if (!blob) {
    try {
      const previewRes = await authorizedFetch(
        `/api/drive/preview/${encodeURIComponent(sourceFileId)}`,
        { driveOAuthToken: meta.token ?? null }
      );
      if (previewRes.ok) {
        const candidate = await previewRes.blob();
        const cType = (candidate.type || '').toLowerCase();
        if (
          candidate.size > 32 &&
          candidate.size <= 25 * 1024 * 1024 &&
          !cType.includes('text/html') &&
          !cType.includes('application/json')
        ) {
          blob = candidate;
        }
      }
    } catch {
      // Non-fatal
    }
  }

  if (!blob) return null;

  try {
    if (await isRawHeicBlob(blob, meta.name, effMime)) {
      blob = await convertHeicBlobToJpeg(blob, {
        quality: 0.82,
        maxDimension: 600,
      });
    }
    const dataUrl = await renderResizedJpegDataUrl(blob, 480, 0.78);
    return dataUrl.startsWith('data:image/') ? dataUrl : null;
  } catch {
    return null;
  }
}

export async function seedPublicCollectionThumbsFromSources(
  rawCode: string,
  pairs: PublicThumbSeedPair[]
): Promise<void> {
  const normCode = normalizeShareCode(rawCode);
  if (!normCode || pairs.length === 0) return;

  const previewPairs = pairs.filter((p) =>
    isPreviewableImage(p.mimeType || 'application/octet-stream', p.name || '')
  );
  if (previewPairs.length === 0) return;

  let cursor = 0;
  const workerCount = Math.min(4, previewPairs.length);

  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (cursor < previewPairs.length) {
        const idx = cursor;
        cursor += 1;
        const pair = previewPairs[idx];
        if (!pair || !pair.sourceFileId || !pair.targetItemId) continue;

        try {
          const thumbDataUrl = await generateThumbnailDataUrlFromSource(pair.sourceFileId, {
            name: pair.name,
            mimeType: pair.mimeType,
            token: pair.token,
          });
          if (!thumbDataUrl) continue;

          const entry: PublicSharedMediaEntry = {
            id: pair.targetItemId,
            name: pair.name || 'Plik',
            mimeType: pair.mimeType || 'application/octet-stream',
            thumbDataUrl,
            updatedAt: Date.now(),
          };
          await savePublicSharedMediaToRtdb(normCode, entry);
          publicMediaMemoryCache.set(`${normCode}:${pair.targetItemId}`, entry);
        } catch {
          // Non-fatal: server/client fallback still handles item rendering
        }
      }
    })
  );
}

export async function syncSharedCollectionPublicMedia(
  collection: SharedCollection,
  options?: {
    resolveToken?: (accountId?: string, accountEmail?: string) => string | null;
  }
): Promise<void> {
  const normCode = normalizeShareCode(collection.code);
  if (!normCode) return;

  const syncKey = `${normCode}:${collection.updatedAt || 0}`;
  if (activeSyncKeys.has(syncKey)) return;
  activeSyncKeys.add(syncKey);

  try {
    const leaves = flattenLeafItems(collection.items || []).filter(
      (item) => item.storageOrigin !== 'external' && !item.id.startsWith('ext-')
    );
    if (leaves.length === 0) return;

    const existingKeys = await getPublicSharedMediaKeys(normCode);
    const missing = leaves.filter((item) => !existingKeys.has(item.id));
    if (missing.length === 0) return;

    let cursor = 0;
    const workerCount = Math.min(2, missing.length);

    const processItem = async (item: SharedCollectionItem) => {
      const effId = getEffectiveDriveId(item);
      const effMime = getEffectiveMimeType(item.mimeType, item.shortcutDetails);
      const token =
        options?.resolveToken?.(item.sourceAccountId, item.sourceAccountEmail) ??
        getDriveOAuthTokenForAccount(item.sourceAccountId, item.sourceAccountEmail)?.accessToken ??
        null;

      const isImage = isPreviewableImage(effMime, item.name);
      if (isImage) {
        let blob: Blob | null = null;
        // 1) Try fast Drive thumbnail first (avoids downloading multi-MB originals for 30+ images)
        try {
          const thumbRes = await authorizedFetch(
            `/api/drive/thumbnail/${encodeURIComponent(effId)}?size=1200`,
            { driveOAuthToken: token }
          );
          if (thumbRes.ok) {
            const candidate = await thumbRes.blob();
            const cType = (candidate.type || '').toLowerCase();
            if (
              candidate.size > 32 &&
              !cType.includes('text/html') &&
              !cType.includes('application/json')
            ) {
              blob = candidate;
            }
          }
        } catch {
          // Fall back to full preview below
        }

        if (!blob) {
          try {
            const previewRes = await authorizedFetch(
              `/api/drive/preview/${encodeURIComponent(effId)}`,
              { driveOAuthToken: token }
            );
            if (previewRes.ok) {
              const candidate = await previewRes.blob();
              const cType = (candidate.type || '').toLowerCase();
              if (
                candidate.size > 32 &&
                candidate.size <= 25 * 1024 * 1024 &&
                !cType.includes('text/html') &&
                !cType.includes('application/json')
              ) {
                blob = candidate;
              }
            }
          } catch {
            // Ignore
          }
        }

        if (!blob) return;

        if (await isRawHeicBlob(blob, item.name, effMime)) {
          blob = await convertHeicBlobToJpeg(blob, {
            quality: 0.85,
            maxDimension: 1600,
          });
        }

        const thumbDataUrl = await renderResizedJpegDataUrl(blob, 480, 0.78);
        const canKeepOriginal =
          blob.size <= 1_800_000 && DIRECT_IMAGE_MIMES.has(blob.type.toLowerCase());
        const mediaDataUrl = canKeepOriginal
          ? await blobToDataUrl(blob)
          : await renderResizedJpegDataUrl(blob, 1600, 0.84);

        const entry: PublicSharedMediaEntry = {
          id: item.id,
          name: item.name,
          mimeType: effMime,
          thumbDataUrl,
          mediaDataUrl,
          updatedAt: Date.now(),
        };
        await savePublicSharedMediaToRtdb(normCode, entry);
        publicMediaMemoryCache.set(`${normCode}:${item.id}`, entry);
        return;
      }

      const declaredSize = Number(item.size) || 0;
      if (declaredSize > MAX_RTDB_BINARY_BYTES) return;

      let fileBlob: Blob | null = null;
      for (const endpoint of [
        `/api/drive/download/${encodeURIComponent(effId)}`,
        `/api/drive/preview/${encodeURIComponent(effId)}`,
      ]) {
        try {
          const res = await authorizedFetch(endpoint, { driveOAuthToken: token });
          if (res.ok) {
            const candidate = await res.blob();
            if (
              candidate.size > 0 &&
              candidate.size <= MAX_RTDB_BINARY_BYTES + 256 * 1024 &&
              !candidate.type.includes('text/html')
            ) {
              fileBlob = candidate;
              break;
            }
          }
        } catch {
          // Try next endpoint
        }
      }

      if (!fileBlob) return;
      const mediaDataUrl = await blobToDataUrl(fileBlob);
      const entry: PublicSharedMediaEntry = {
        id: item.id,
        name: item.name,
        mimeType: effMime,
        mediaDataUrl,
        updatedAt: Date.now(),
      };
      await savePublicSharedMediaToRtdb(normCode, entry);
      publicMediaMemoryCache.set(`${normCode}:${item.id}`, entry);
    };

    await Promise.all(
      Array.from({ length: workerCount }, async () => {
        while (cursor < missing.length) {
          const nextIdx = cursor;
          cursor += 1;
          const item = missing[nextIdx];
          if (!item) continue;
          try {
            await processItem(item);
          } catch {
            // Non-fatal: item remains accessible if server still holds credentials
          }
          await new Promise<void>((resolve) => setTimeout(resolve, 30));
        }
      })
    );
  } finally {
    activeSyncKeys.delete(syncKey);
  }
}

export async function getCachedPublicMediaEntry(
  rawCode: string,
  itemId: string
): Promise<PublicSharedMediaEntry | null> {
  const norm = normalizeShareCode(rawCode);
  if (!norm || !itemId) return null;
  const cacheKey = `${norm}:${itemId}`;
  if (publicMediaMemoryCache.has(cacheKey)) {
    return publicMediaMemoryCache.get(cacheKey) ?? null;
  }
  const existingReq = inflightPublicMediaReads.get(cacheKey);
  if (existingReq) return existingReq;

  const req = fetchPublicSharedMediaItemFromRtdb(norm, itemId)
    .then((entry) => {
      publicMediaMemoryCache.set(cacheKey, entry);
      return entry;
    })
    .finally(() => {
      inflightPublicMediaReads.delete(cacheKey);
    });

  inflightPublicMediaReads.set(cacheKey, req);
  return req;
}

export async function loadPublicMediaBlob(
  rawCode: string,
  itemId: string,
  options?: {
    preferThumb?: boolean;
    mimeType?: string;
  }
): Promise<Blob | null> {
  const norm = normalizeShareCode(rawCode);
  if (!norm || !itemId) return null;
  const entry = await getCachedPublicMediaEntry(norm, itemId);
  if (!entry) return null;

  if (options?.preferThumb && entry.thumbDataUrl) {
    return dataUrlToBlob(entry.thumbDataUrl, options?.mimeType || entry.mimeType);
  }
  if (entry.mediaDataUrl) {
    return dataUrlToBlob(entry.mediaDataUrl, options?.mimeType || entry.mimeType);
  }
  if (entry.chunkCount && entry.chunkCount > 0) {
    const chunks = await fetchPublicSharedMediaChunksFromRtdb(norm, itemId);
    if (chunks && chunks.length > 0) {
      const assembled = chunks.join('');
      return dataUrlToBlob(assembled, options?.mimeType || entry.mimeType);
    }
  }
  if (entry.thumbDataUrl) {
    return dataUrlToBlob(entry.thumbDataUrl, options?.mimeType || entry.mimeType);
  }
  return null;
}

export function dataUrlToBlob(dataUrl: string, fallbackMime = 'application/octet-stream'): Blob {
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx === -1) {
    throw new Error('Nieprawidłowy format danych pliku.');
  }
  const header = dataUrl.slice(0, commaIdx);
  const body = dataUrl.slice(commaIdx + 1);
  const mimeMatch = header.match(/^data:([^;]+)/i);
  const rawMime = (mimeMatch?.[1] || fallbackMime).trim().toLowerCase();
  const safeMime =
    rawMime === 'image/svg+xml' || rawMime === 'text/html'
      ? 'application/octet-stream'
      : rawMime;

  const isBase64 = /;base64$/i.test(header);
  if (!isBase64) {
    const decoded = decodeURIComponent(body);
    return new Blob([decoded], { type: safeMime });
  }

  const binary = atob(body);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: safeMime });
}

function sanitizeZipPathPart(name: string): string {
  const clean = name.replace(/[\x00-\x1f\x7f<>:"/\\|?*]+/g, '_').replace(/^\.+/, '').trim();
  return clean || 'plik';
}

function ensureUniqueZipPath(pathStr: string, used: Set<string>): string {
  if (!used.has(pathStr)) {
    used.add(pathStr);
    return pathStr;
  }
  const slashIdx = pathStr.lastIndexOf('/');
  const dir = slashIdx >= 0 ? pathStr.slice(0, slashIdx + 1) : '';
  const base = slashIdx >= 0 ? pathStr.slice(slashIdx + 1) : pathStr;
  const dotIdx = base.lastIndexOf('.');
  const stem = dotIdx > 0 ? base.slice(0, dotIdx) : base;
  const ext = dotIdx > 0 ? base.slice(dotIdx) : '';
  let n = 2;
  while (true) {
    const candidate = `${dir}${stem} (${n})${ext}`;
    if (!used.has(candidate)) {
      used.add(candidate);
      return candidate;
    }
    n += 1;
  }
}

function countLeafFilesRecursive(items: SharedCollectionItem[]): number {
  let total = 0;
  for (const item of items) {
    if (isFolder(item.mimeType, item.shortcutDetails)) {
      if (Array.isArray(item.children)) {
        total += countLeafFilesRecursive(item.children);
      }
    } else {
      total += 1;
    }
  }
  return total;
}

export async function buildPublicSharedZipBlob(
  rawCode: string,
  rootItems: SharedCollectionItem[],
  onProgress?: (info: { loaded: number; total: number; pct: number; message?: string }) => void
): Promise<Blob> {
  const norm = normalizeShareCode(rawCode);
  const archiveFiles: Record<string, Uint8Array> = {};
  const usedPaths = new Set<string>();
  const totalCount = Math.max(1, countLeafFilesRecursive(rootItems));
  let processedCount = 0;
  let totalBytesCollected = 0;

  const collect = async (items: SharedCollectionItem[], prefix: string) => {
    for (const item of items) {
      const part = sanitizeZipPathPart(item.name || 'plik');
      const nextPath = prefix ? `${prefix}/${part}` : part;

      if (isFolder(item.mimeType, item.shortcutDetails)) {
        if (Array.isArray(item.children) && item.children.length > 0) {
          await collect(item.children, nextPath);
        }
        continue;
      }

      processedCount += 1;
      onProgress?.({
        loaded: totalBytesCollected,
        total: 0,
        pct: Math.min(92, Math.round((processedCount / totalCount) * 85)),
        message: `Pakowanie ${processedCount}/${totalCount}: ${item.name || 'plik'}`,
      });

      let bytes: Uint8Array | null = null;
      const rtdbBlob = await loadPublicMediaBlob(norm, item.id, {
        preferThumb: false,
        mimeType: item.mimeType,
      }).catch(() => null);
      if (rtdbBlob) {
        bytes = new Uint8Array(await rtdbBlob.arrayBuffer());
      } else if (item.storageOrigin !== 'external' && !item.id.startsWith('ext-')) {
        try {
          const res = await fetch(
            `/api/public/shared/${encodeURIComponent(norm)}/file/${encodeURIComponent(item.id)}?download=1`
          );
          if (res.ok) {
            bytes = new Uint8Array(await res.arrayBuffer());
          }
        } catch {
          // Ignore unreachable file
        }
      }

      if (bytes && bytes.length > 0) {
        totalBytesCollected += bytes.length;
        const uniquePath = ensureUniqueZipPath(nextPath, usedPaths);
        archiveFiles[uniquePath] = bytes;
      }
    }
  };

  await collect(rootItems, '');
  if (Object.keys(archiveFiles).length === 0) {
    throw new Error('Brak dostępnych plików do spakowania w archiwum ZIP.');
  }

  onProgress?.({
    loaded: totalBytesCollected,
    total: totalBytesCollected,
    pct: 95,
    message: 'Tworzenie archiwum ZIP...',
  });
  const zipped = zipSync(archiveFiles, { level: 0 });
  onProgress?.({
    loaded: zipped.byteLength,
    total: zipped.byteLength,
    pct: 100,
    message: 'Gotowe',
  });
  return new Blob([zipped.buffer as ArrayBuffer], { type: 'application/zip' });
}

export async function fetchPublicSharedFileBlob(
  rawCode: string,
  item: {
    id: string;
    mimeType?: string;
    shortcutDetails?: { targetId?: string; targetMimeType?: string };
    storageOrigin?: string;
  },
  onProgress?: (info: { loaded: number; total: number; pct: number }) => void
): Promise<Blob | null> {
  const norm = normalizeShareCode(rawCode);
  const effMime =
    item.mimeType === 'application/vnd.google-apps.shortcut' &&
    item.shortcutDetails?.targetMimeType
      ? item.shortcutDetails.targetMimeType
      : item.mimeType;

  const rtdbBlob = await loadPublicMediaBlob(norm, item.id, {
    preferThumb: false,
    mimeType: effMime,
  }).catch(() => null);
  if (rtdbBlob) {
    onProgress?.({ loaded: rtdbBlob.size, total: rtdbBlob.size, pct: 100 });
    return rtdbBlob;
  }

  if (!isBrowserOnlyDriveMode()) {
    try {
      const res = await fetch(
        `/api/public/shared/${encodeURIComponent(norm)}/file/${encodeURIComponent(
          item.id
        )}?download=1`,
        {
          credentials: 'same-origin',
          headers: { 'X-Requested-With': 'DualDrive' },
        }
      );
      const cType = (res.headers.get('content-type') || '').toLowerCase();
      if (res.ok && !cType.includes('text/html')) {
        return await readResponseBlobWithStreamProgress(res, onProgress);
      }
    } catch {
      // Ignore network/CORS errors without navigating
    }
  }

  return null;
}

export async function downloadPublicSharedFile(
  rawCode: string,
  item: {
    id: string;
    name: string;
    mimeType?: string;
    shortcutDetails?: { targetId?: string; targetMimeType?: string };
    storageOrigin?: string;
  }
): Promise<boolean> {
  const taskId = startDownloadTask({
    fileName: item.name || 'plik',
    targetLabel: 'Pobieranie pliku',
    message: 'Przygotowywanie pobierania...',
    progress: -1,
  });

  try {
    const blob = await fetchPublicSharedFileBlob(rawCode, item, ({ loaded, total, pct }) => {
      updateDownloadTask(taskId, {
        progress: pct,
        message: formatDownloadByteProgress(loaded, total, 'Pobieranie'),
      });
    });
    if (!blob) {
      failDownloadTask(taskId, `Nie udało się pobrać pliku „${item.name}”.`);
      return false;
    }
    saveBlobOnDevice(blob, item.name);
    completeDownloadTask(taskId, 'Pobrano plik');
    return true;
  } catch (err) {
    const message = err instanceof Error ? err.message : `Nie udało się pobrać pliku „${item.name}”.`;
    failDownloadTask(taskId, message);
    return false;
  }
}

export async function fetchPublicSharedZipBlob(
  rawCode: string,
  rootItems: SharedCollectionItem[],
  opts?: {
    folderId?: string;
    ids?: string[];
    zipName?: string;
    onProgress?: (info: { loaded: number; total: number; pct: number; message?: string }) => void;
  }
): Promise<Blob> {
  const norm = normalizeShareCode(rawCode);

  if (!isBrowserOnlyDriveMode()) {
    try {
      const params = new URLSearchParams();
      if (opts?.folderId) params.set('folderId', opts.folderId);
      if (opts?.ids && opts.ids.length > 0) params.set('ids', opts.ids.join(','));
      if (opts?.zipName) params.set('zipName', opts.zipName);
      const qs = params.toString();
      const res = await fetch(
        `/api/public/shared/${encodeURIComponent(norm)}/zip${qs ? `?${qs}` : ''}`,
        {
          credentials: 'same-origin',
          headers: { 'X-Requested-With': 'DualDrive' },
        }
      );
      const cType = (res.headers.get('content-type') || '').toLowerCase();
      if (res.ok && !cType.includes('text/html')) {
        return await readResponseBlobWithStreamProgress(res, (info) => {
          opts?.onProgress?.({
            ...info,
            message: formatDownloadByteProgress(info.loaded, info.total, 'Pakowanie i pobieranie ZIP'),
          });
        });
      }
    } catch {
      // Fall back to client-side ZIP assembly from RTDB/public cache
    }
  }

  return buildPublicSharedZipBlob(norm, rootItems, opts?.onProgress);
}

export async function downloadPublicSharedZip(
  rawCode: string,
  rootItems: SharedCollectionItem[],
  opts: {
    folderId?: string;
    ids?: string[];
    zipName: string;
    itemCount?: number;
  }
): Promise<Blob> {
  const safeZipName = opts.zipName.toLowerCase().endsWith('.zip')
    ? opts.zipName
    : `${opts.zipName}.zip`;
  const taskId = startDownloadTask({
    fileName: safeZipName,
    targetLabel: opts.itemCount ? `Pakowanie ZIP (${opts.itemCount} elem.)` : 'Pakowanie ZIP',
    message: 'Pakowanie plików do archiwum ZIP...',
    progress: -1,
  });

  try {
    const blob = await fetchPublicSharedZipBlob(rawCode, rootItems, {
      folderId: opts.folderId,
      ids: opts.ids,
      zipName: opts.zipName.replace(/\.zip$/i, ''),
      onProgress: ({ loaded, total, pct, message }) => {
        updateDownloadTask(taskId, {
          progress: pct,
          message: message || formatDownloadByteProgress(loaded, total, 'Pakowanie i pobieranie ZIP'),
        });
      },
    });
    saveBlobOnDevice(blob, safeZipName);
    completeDownloadTask(taskId, 'Spakowano i pobrano ZIP');
    return blob;
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Błąd tworzenia archiwum ZIP.';
    failDownloadTask(taskId, msg);
    throw err;
  }
}
