import { zipSync } from 'fflate';
import {
  authorizedFetch,
  fetchPublicSharedMediaItemFromRtdb,
  getDriveOAuthTokenForAccount,
  getPublicSharedMediaKeys,
  normalizeShareCode,
  savePublicSharedMediaToRtdb,
  type PublicSharedMediaEntry,
} from '../firebase';
import type { SharedCollection, SharedCollectionItem } from '../types/drive';
import {
  getEffectiveDriveId,
  getEffectiveMimeType,
  isFolder,
  isPreviewableImage,
} from './formatters';
import { convertHeicBlobToJpeg, isRawHeicBlob } from './heicDecoder';

const MAX_RTDB_BINARY_BYTES = 5 * 1024 * 1024;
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
    const leaves = flattenLeafItems(collection.items || []);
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
        try {
          const previewRes = await authorizedFetch(
            `/api/drive/preview/${encodeURIComponent(effId)}`,
            { driveOAuthToken: token }
          );
          if (previewRes.ok) {
            const candidate = await previewRes.blob();
            if (candidate.size > 0 && !candidate.type.includes('text/html')) {
              blob = candidate;
            }
          }
        } catch {
          // Fall back to thumbnail endpoint below
        }

        if (!blob) {
          try {
            const thumbRes = await authorizedFetch(
              `/api/drive/thumbnail/${encodeURIComponent(effId)}?size=2048`,
              { driveOAuthToken: token }
            );
            if (thumbRes.ok) {
              const candidate = await thumbRes.blob();
              if (candidate.size > 0 && !candidate.type.includes('text/html')) {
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
            quality: 0.88,
            maxDimension: 2048,
          });
        }

        const thumbDataUrl = await renderResizedJpegDataUrl(blob, 480, 0.78);
        const canKeepOriginal =
          blob.size <= 1_800_000 && DIRECT_IMAGE_MIMES.has(blob.type.toLowerCase());
        const mediaDataUrl = canKeepOriginal
          ? await blobToDataUrl(blob)
          : await renderResizedJpegDataUrl(blob, 2048, 0.85);

        await savePublicSharedMediaToRtdb(normCode, {
          id: item.id,
          name: item.name,
          mimeType: effMime,
          thumbDataUrl,
          mediaDataUrl,
          updatedAt: Date.now(),
        });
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
      await savePublicSharedMediaToRtdb(normCode, {
        id: item.id,
        name: item.name,
        mimeType: effMime,
        mediaDataUrl,
        updatedAt: Date.now(),
      });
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

export async function buildPublicSharedZipBlob(
  rawCode: string,
  rootItems: SharedCollectionItem[]
): Promise<Blob> {
  const norm = normalizeShareCode(rawCode);
  const archiveFiles: Record<string, Uint8Array> = {};
  const usedPaths = new Set<string>();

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

      let bytes: Uint8Array | null = null;
      const cached = await getCachedPublicMediaEntry(norm, item.id);
      const dataUrl = cached?.mediaDataUrl || cached?.thumbDataUrl;
      if (dataUrl) {
        const blob = dataUrlToBlob(dataUrl, item.mimeType);
        bytes = new Uint8Array(await blob.arrayBuffer());
      } else {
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
        const uniquePath = ensureUniqueZipPath(nextPath, usedPaths);
        archiveFiles[uniquePath] = bytes;
      }
    }
  };

  await collect(rootItems, '');
  if (Object.keys(archiveFiles).length === 0) {
    throw new Error('Brak dostępnych plików do spakowania w archiwum ZIP.');
  }

  const zipped = zipSync(archiveFiles, { level: 0 });
  return new Blob([zipped.buffer as ArrayBuffer], { type: 'application/zip' });
}
