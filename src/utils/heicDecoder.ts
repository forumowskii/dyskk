const MAX_CONCURRENT_HEIC_DECODES = 2;

let activeHeicDecodes = 0;
const decodeQueue: Array<() => void> = [];

function acquireDecodeSlot(): Promise<void> {
  if (activeHeicDecodes < MAX_CONCURRENT_HEIC_DECODES) {
    activeHeicDecodes += 1;
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    decodeQueue.push(() => {
      activeHeicDecodes += 1;
      resolve();
    });
  });
}

function releaseDecodeSlot() {
  activeHeicDecodes = Math.max(0, activeHeicDecodes - 1);
  const next = decodeQueue.shift();
  if (next) {
    next();
  }
}

const HEIC_BRANDS = new Set([
  'heic',
  'heix',
  'hevc',
  'hevx',
  'heim',
  'heis',
  'hevm',
  'hevs',
  'mif1',
  'msf1',
]);

function readAscii(bytes: Uint8Array, start: number, length: number): string {
  let out = '';
  for (let i = start; i < start + length && i < bytes.length; i += 1) {
    out += String.fromCharCode(bytes[i]);
  }
  return out;
}

/**
 * Inspects magic bytes first so already-converted JPEG/PNG/WebP/GIF thumbnails
 * bypass HEIC conversion instantaneously, while raw HEIC/HEIF ISO-BMFF payloads
 * are detected even if Google Drive serves them as application/octet-stream.
 */
export async function isRawHeicBlob(
  blob: Blob,
  fileName?: string,
  mimeHint?: string
): Promise<boolean> {
  if (blob.size < 12) return false;

  const head = new Uint8Array(await blob.slice(0, 64).arrayBuffer());

  // JPEG (FF D8 FF)
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) {
    return false;
  }
  // PNG (89 50 4E 47)
  if (head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47) {
    return false;
  }
  // GIF8
  if (readAscii(head, 0, 4) === 'GIF8') {
    return false;
  }
  // RIFF....WEBP
  if (readAscii(head, 0, 4) === 'RIFF' && readAscii(head, 8, 4) === 'WEBP') {
    return false;
  }
  // PDF (%PDF)
  if (readAscii(head, 0, 4) === '%PDF') {
    return false;
  }

  // ISO BMFF 'ftyp' box check
  if (readAscii(head, 4, 4) === 'ftyp') {
    const majorBrand = readAscii(head, 8, 4).toLowerCase();
    if (HEIC_BRANDS.has(majorBrand)) {
      return true;
    }
    // Check compatible brands (starting at byte 16, 4 bytes each)
    for (let offset = 16; offset + 4 <= head.length; offset += 4) {
      const brand = readAscii(head, offset, 4).toLowerCase();
      if (HEIC_BRANDS.has(brand)) {
        return true;
      }
    }
  }

  const lowerType = (blob.type || mimeHint || '').toLowerCase();
  if (lowerType.includes('heic') || lowerType.includes('heif')) {
    return true;
  }

  if (fileName) {
    const lowerName = fileName.toLowerCase().trim();
    if (
      (lowerName.endsWith('.heic') ||
        lowerName.endsWith('.heif') ||
        lowerName.endsWith('.hif')) &&
      (!blob.type || blob.type === 'application/octet-stream')
    ) {
      return true;
    }
  }

  return false;
}

async function tryNativeBitmapToJpeg(blob: Blob, quality: number): Promise<Blob | null> {
  if (typeof createImageBitmap !== 'function' || typeof document === 'undefined') {
    return null;
  }
  let bitmap: ImageBitmap | null = null;
  try {
    bitmap = await createImageBitmap(blob);
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(bitmap, 0, 0);
    return await new Promise<Blob | null>((resolve) => {
      canvas.toBlob((out) => resolve(out), 'image/jpeg', quality);
    });
  } catch {
    return null;
  } finally {
    bitmap?.close();
  }
}

export async function convertHeicBlobToJpeg(
  blob: Blob,
  options?: { quality?: number; signal?: AbortSignal }
): Promise<Blob> {
  if (options?.signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }

  const quality = options?.quality ?? 0.9;

  await acquireDecodeSlot();
  try {
    if (options?.signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    try {
      const { heicTo } = await import('heic-to');
      return await heicTo({
        blob,
        type: 'image/jpeg',
        quality,
      });
    } catch (primaryErr) {
      const nativeJpeg = await tryNativeBitmapToJpeg(blob, quality);
      if (nativeJpeg) {
        return nativeJpeg;
      }
      throw primaryErr;
    }
  } finally {
    releaseDecodeSlot();
  }
}
