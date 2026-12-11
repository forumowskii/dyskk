import { gunzipSync, unzipSync } from 'fflate';
import unrarWasmUrl from 'node-unrar-js/esm/js/unrar.wasm?url';
import { authorizedFetch, normalizeShareCode } from '../firebase';
import {
  getEffectiveDriveId,
  getEffectiveMimeType,
  inferMimeFromFileName,
  isArchiveFile,
  isCsvFile,
  isFolder,
  isTextPreviewFile,
} from './formatters';
import { fetchPublicSharedFileBlob } from './publicShareMedia';

// ---------------------------------------------------------------------------
// Text decoding (UTF-8 / UTF-16 BOM / Windows-1250 fallback for Polish files)
// ---------------------------------------------------------------------------

export function decodeTextBytes(bytes: Uint8Array): { text: string; encoding: string } {
  if (bytes.length === 0) {
    return { text: '', encoding: 'UTF-8' };
  }

  // UTF-8 BOM
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return {
      text: new TextDecoder('utf-8').decode(bytes.subarray(3)),
      encoding: 'UTF-8 (BOM)',
    };
  }

  // UTF-16 LE BOM
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return {
      text: new TextDecoder('utf-16le').decode(bytes.subarray(2)),
      encoding: 'UTF-16 LE',
    };
  }

  // UTF-16 BE BOM
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return {
      text: new TextDecoder('utf-16be').decode(bytes.subarray(2)),
      encoding: 'UTF-16 BE',
    };
  }

  try {
    const strictUtf8 = new TextDecoder('utf-8', { fatal: true });
    return {
      text: strictUtf8.decode(bytes),
      encoding: 'UTF-8',
    };
  } catch {
    try {
      const win1250 = new TextDecoder('windows-1250');
      return {
        text: win1250.decode(bytes),
        encoding: 'Windows-1250',
      };
    } catch {
      return {
        text: new TextDecoder('utf-8', { fatal: false }).decode(bytes),
        encoding: 'UTF-8',
      };
    }
  }
}

export async function decodeTextBlob(blob: Blob): Promise<{ text: string; encoding: string }> {
  const buf = await blob.arrayBuffer();
  return decodeTextBytes(new Uint8Array(buf));
}

// ---------------------------------------------------------------------------
// CSV / TSV parsing with automatic delimiter detection
// ---------------------------------------------------------------------------

export type CsvDelimiter = ';' | ',' | '\t' | '|';

export interface ParsedCsvData {
  delimiter: CsvDelimiter;
  headers: string[];
  rows: string[][];
  totalRows: number;
  columnCount: number;
  truncated: boolean;
}

const CANDIDATE_DELIMITERS: CsvDelimiter[] = [';', ',', '\t', '|'];
const MAX_CSV_PREVIEW_ROWS = 5000;

export function detectCsvDelimiter(sampleText: string): CsvDelimiter {
  const lines = sampleText
    .replace(/^\uFEFF/, '')
    .split(/\r\n|\n|\r/)
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 20);

  if (lines.length === 0) return ';';

  const countDelimOutsideQuotes = (line: string, delim: string): number => {
    let inQuotes = false;
    let count = 0;
    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          i += 1;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (!inQuotes && ch === delim) {
        count += 1;
      }
    }
    return count;
  };

  let bestDelim: CsvDelimiter = ';';
  let bestScore = -1;

  for (const delim of CANDIDATE_DELIMITERS) {
    const counts = lines.map((l) => countDelimOutsideQuotes(l, delim));
    const nonZero = counts.filter((c) => c > 0);
    if (nonZero.length === 0) continue;

    const avg = counts.reduce((acc, c) => acc + c, 0) / counts.length;
    const consistency = nonZero.length / lines.length;
    const firstVal = counts[0];
    const variance =
      counts.reduce((acc, c) => acc + Math.abs(c - firstVal), 0) / Math.max(1, counts.length);
    const score = avg * consistency * 10 - variance * 4 + (delim === ';' ? 0.15 : 0);
    if (score > bestScore) {
      bestScore = score;
      bestDelim = delim;
    }
  }

  return bestDelim;
}

export function parseCsvContent(
  rawText: string,
  forcedDelimiter?: CsvDelimiter | 'auto',
  maxRows = MAX_CSV_PREVIEW_ROWS
): ParsedCsvData {
  const text = rawText.replace(/^\uFEFF/, '');
  const delimiter: CsvDelimiter =
    forcedDelimiter && forcedDelimiter !== 'auto'
      ? forcedDelimiter
      : detectCsvDelimiter(text.slice(0, 16384));

  const parsedRows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  let totalRows = 0;
  let hitLimit = false;

  const pushCell = () => {
    row.push(cell);
    cell = '';
  };

  const pushRow = () => {
    if (row.length === 1 && row[0] === '' && text.length === 0) {
      row = [];
      return;
    }
    totalRows += 1;
    if (parsedRows.length < maxRows + 1) {
      parsedRows.push(row);
    } else {
      hitLimit = true;
    }
    row = [];
  };

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      pushCell();
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') {
        i += 1;
      }
      pushCell();
      pushRow();
      if (hitLimit) break;
    } else if (ch === '\n') {
      pushCell();
      pushRow();
      if (hitLimit) break;
    } else {
      cell += ch;
    }
  }

  if (!hitLimit && (cell.length > 0 || row.length > 0)) {
    pushCell();
    pushRow();
  }

  // Drop trailing blank line if any
  if (
    parsedRows.length > 1 &&
    parsedRows[parsedRows.length - 1].length === 1 &&
    parsedRows[parsedRows.length - 1][0] === ''
  ) {
    parsedRows.pop();
    totalRows = Math.max(0, totalRows - 1);
  }

  const rawHeaders = parsedRows[0] || [];
  const dataRows = parsedRows.slice(1);
  let columnCount = rawHeaders.length;
  for (const r of dataRows) {
    if (r.length > columnCount) columnCount = r.length;
  }
  columnCount = Math.max(1, columnCount);

  const headers = Array.from({ length: columnCount }, (_, idx) => {
    const h = (rawHeaders[idx] ?? '').trim();
    return h || `Kolumna ${idx + 1}`;
  });

  const normalizedRows = dataRows.map((r) => {
    if (r.length === columnCount) return r;
    const padded = [...r];
    while (padded.length < columnCount) padded.push('');
    return padded;
  });

  return {
    delimiter,
    headers,
    rows: normalizedRows,
    totalRows: Math.max(0, totalRows - 1),
    columnCount,
    truncated: hitLimit,
  };
}

// ---------------------------------------------------------------------------
// Archive inspection & lazy entry extraction (.zip, .rar, .tar, .tar.gz, .tgz, .gz)
// ---------------------------------------------------------------------------

export interface ArchiveEntry {
  path: string;
  rawPath: string;
  name: string;
  dirPath: string;
  isDirectory: boolean;
  size: number;
  compressedSize?: number;
  modifiedTime?: string;
  encrypted?: boolean;
}

export interface InspectedArchive {
  format: 'zip' | 'rar' | 'tar' | 'tar.gz' | 'gz' | '7z' | 'unsupported';
  formatLabel: string;
  entries: ArchiveEntry[];
  fileCount: number;
  folderCount: number;
  totalUncompressedSize: number;
  encrypted: boolean;
  needsPassword?: boolean;
  warning?: string;
  extractFileBlob: (entryPath: string) => Promise<Blob>;
}

function normalizeArchivePath(raw: string): string {
  const parts = raw
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .split('/')
    .filter((p) => p.length > 0 && p !== '.' && p !== '..');
  return parts.join('/');
}

function makeArchiveEntry(params: {
  rawPath: string;
  isDirectory: boolean;
  size: number;
  compressedSize?: number;
  modifiedTime?: string;
  encrypted?: boolean;
}): ArchiveEntry | null {
  const norm = normalizeArchivePath(params.rawPath);
  if (!norm) return null;
  const slashIdx = norm.lastIndexOf('/');
  const name = slashIdx >= 0 ? norm.slice(slashIdx + 1) : norm;
  const dirPath = slashIdx >= 0 ? norm.slice(0, slashIdx) : '';
  return {
    path: norm,
    rawPath: params.rawPath,
    name,
    dirPath,
    isDirectory: params.isDirectory,
    size: Number.isFinite(params.size) && params.size >= 0 ? params.size : 0,
    compressedSize: params.compressedSize,
    modifiedTime: params.modifiedTime,
    encrypted: params.encrypted,
  };
}

function dosDateTimeToIso(dosDate: number, dosTime: number): string | undefined {
  if (!dosDate && !dosTime) return undefined;
  const year = ((dosDate >> 9) & 0x7f) + 1980;
  const month = (dosDate >> 5) & 0x0f;
  const day = dosDate & 0x1f;
  const hour = (dosTime >> 11) & 0x1f;
  const minute = (dosTime >> 5) & 0x3f;
  const second = (dosTime & 0x1f) * 2;
  if (month < 1 || month > 12 || day < 1 || day > 31) return undefined;
  const d = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
}

function decodeZipFilename(rawBytes: Uint8Array, isUtf8: boolean): string {
  if (isUtf8) {
    return new TextDecoder('utf-8', { fatal: false }).decode(rawBytes);
  }
  try {
    return new TextDecoder('ibm850', { fatal: false }).decode(rawBytes);
  } catch {
    return new TextDecoder('utf-8', { fatal: false }).decode(rawBytes);
  }
}

function parseZipCentralDirectory(bytes: Uint8Array): ArchiveEntry[] | null {
  if (bytes.length < 22) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const minOffset = Math.max(0, bytes.length - 65557);

  let eocdOffset = -1;
  for (let i = bytes.length - 22; i >= minOffset; i -= 1) {
    if (
      bytes[i] === 0x50 &&
      bytes[i + 1] === 0x4b &&
      bytes[i + 2] === 0x05 &&
      bytes[i + 3] === 0x06
    ) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) return null;

  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const cdSize = view.getUint32(eocdOffset + 12, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);
  if (
    totalEntries === 0xffff ||
    cdSize === 0xffffffff ||
    cdOffset === 0xffffffff ||
    cdOffset + cdSize > bytes.length
  ) {
    return null;
  }

  const entries: ArchiveEntry[] = [];
  let offset = cdOffset;
  const cdEnd = cdOffset + cdSize;

  while (offset + 46 <= cdEnd) {
    if (view.getUint32(offset, true) !== 0x02014b50) break;
    const flags = view.getUint16(offset + 8, true);
    const dosTime = view.getUint16(offset + 12, true);
    const dosDate = view.getUint16(offset + 14, true);
    const compressedSize = view.getUint32(offset + 20, true);
    const uncompressedSize = view.getUint32(offset + 24, true);
    const nameLen = view.getUint16(offset + 28, true);
    const extraLen = view.getUint16(offset + 30, true);
    const commentLen = view.getUint16(offset + 32, true);
    const extAttrs = view.getUint32(offset + 38, true);

    const nameStart = offset + 46;
    const nameEnd = nameStart + nameLen;
    if (nameEnd > bytes.length) break;

    const rawName = decodeZipFilename(bytes.subarray(nameStart, nameEnd), Boolean(flags & 0x800));
    const isDir = rawName.endsWith('/') || Boolean(extAttrs & 0x10);
    const entry = makeArchiveEntry({
      rawPath: rawName,
      isDirectory: isDir,
      size: uncompressedSize,
      compressedSize,
      modifiedTime: dosDateTimeToIso(dosDate, dosTime),
      encrypted: Boolean(flags & 0x1),
    });
    if (entry) {
      entries.push(entry);
    }

    offset = nameEnd + extraLen + commentLen;
  }

  return entries.length > 0 ? entries : null;
}

function readTarOctal(bytes: Uint8Array, start: number, len: number): number {
  let str = '';
  for (let i = start; i < start + len; i += 1) {
    const c = bytes[i];
    if (c === 0) break;
    str += String.fromCharCode(c);
  }
  const clean = str.trim();
  if (!clean) return 0;
  const val = parseInt(clean, 8);
  return Number.isFinite(val) ? val : 0;
}

function readTarString(bytes: Uint8Array, start: number, len: number): string {
  let end = start;
  const max = Math.min(bytes.length, start + len);
  while (end < max && bytes[end] !== 0) {
    end += 1;
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(start, end));
}

function isTarArchiveBuffer(bytes: Uint8Array): boolean {
  if (bytes.length < 512) return false;
  const magic = readTarString(bytes, 257, 5);
  return magic === 'ustar';
}

function parseTarBuffer(bytes: Uint8Array): {
  entries: ArchiveEntry[];
  slices: Map<string, Uint8Array>;
} {
  const entries: ArchiveEntry[] = [];
  const slices = new Map<string, Uint8Array>();
  let offset = 0;
  let nextLongName: string | null = null;

  while (offset + 512 <= bytes.length) {
    const header = bytes.subarray(offset, offset + 512);
    let allZero = true;
    for (let i = 0; i < 512; i += 1) {
      if (header[i] !== 0) {
        allZero = false;
        break;
      }
    }
    if (allZero) break;

    const namePart = readTarString(header, 0, 100);
    const size = readTarOctal(header, 124, 12);
    const mtime = readTarOctal(header, 136, 12);
    const typeFlag = header[156] ? String.fromCharCode(header[156]) : '0';
    const prefixPart = readTarString(header, 345, 155);

    const dataStart = offset + 512;
    const dataEnd = Math.min(bytes.length, dataStart + size);
    const paddedBlocks = Math.ceil(size / 512) * 512;
    offset = dataStart + paddedBlocks;

    // GNU tar long filename extension
    if (typeFlag === 'L') {
      nextLongName = new TextDecoder('utf-8', { fatal: false })
        .decode(bytes.subarray(dataStart, dataEnd))
        .replace(/\0+$/, '');
      continue;
    }

    // PAX extended headers - skip metadata block cleanly
    if (typeFlag === 'x' || typeFlag === 'g') {
      nextLongName = null;
      continue;
    }

    const fullRawName =
      nextLongName || (prefixPart ? `${prefixPart}/${namePart}` : namePart);
    nextLongName = null;

    if (!fullRawName) continue;
    const isDir = typeFlag === '5' || fullRawName.endsWith('/');
    const modifiedTime =
      mtime > 0 ? new Date(mtime * 1000).toISOString() : undefined;

    const entry = makeArchiveEntry({
      rawPath: fullRawName,
      isDirectory: isDir,
      size: isDir ? 0 : size,
      modifiedTime,
    });
    if (!entry) continue;
    entries.push(entry);
    if (!isDir) {
      slices.set(entry.path, bytes.subarray(dataStart, dataEnd));
    }
  }

  return { entries, slices };
}

let cachedUnrarWasmPromise: Promise<ArrayBuffer> | null = null;

async function getUnrarWasmBinary(): Promise<ArrayBuffer> {
  if (!cachedUnrarWasmPromise) {
    cachedUnrarWasmPromise = fetch(unrarWasmUrl).then((res) => {
      if (!res.ok) {
        throw new Error(`Nie udało się wczytać dekodera RAR (HTTP ${res.status}).`);
      }
      return res.arrayBuffer();
    });
  }
  return cachedUnrarWasmPromise;
}

function summarizeEntries(entries: ArchiveEntry[]) {
  const dedupedMap = new Map<string, ArchiveEntry>();
  for (const e of entries) {
    const existing = dedupedMap.get(e.path);
    if (!existing || (!e.isDirectory && existing.isDirectory)) {
      dedupedMap.set(e.path, e);
    }
  }
  const cleanEntries = Array.from(dedupedMap.values());
  let fileCount = 0;
  let folderCount = 0;
  let totalUncompressedSize = 0;
  let encrypted = false;
  for (const e of cleanEntries) {
    if (e.isDirectory) {
      folderCount += 1;
    } else {
      fileCount += 1;
      totalUncompressedSize += e.size;
    }
    if (e.encrypted) encrypted = true;
  }
  return { entries: cleanEntries, fileCount, folderCount, totalUncompressedSize, encrypted };
}

function isZipMagic(b: Uint8Array): boolean {
  return (
    b.length >= 4 &&
    b[0] === 0x50 &&
    b[1] === 0x4b &&
    ((b[2] === 0x03 && b[3] === 0x04) ||
      (b[2] === 0x05 && b[3] === 0x06) ||
      (b[2] === 0x07 && b[3] === 0x08))
  );
}

function isRarMagic(b: Uint8Array): boolean {
  return (
    b.length >= 6 &&
    b[0] === 0x52 &&
    b[1] === 0x61 &&
    b[2] === 0x72 &&
    b[3] === 0x21 &&
    b[4] === 0x1a &&
    b[5] === 0x07
  );
}

function isGzipMagic(b: Uint8Array): boolean {
  return b.length >= 2 && b[0] === 0x1f && b[1] === 0x8b;
}

function is7zMagic(b: Uint8Array): boolean {
  return (
    b.length >= 6 &&
    b[0] === 0x37 &&
    b[1] === 0x7a &&
    b[2] === 0xbc &&
    b[3] === 0xaf &&
    b[4] === 0x27 &&
    b[5] === 0x1c
  );
}

export async function inspectArchiveBlob(
  blob: Blob,
  fileName: string,
  password?: string
): Promise<InspectedArchive> {
  const arrayBuffer = await blob.arrayBuffer();
  const bytes = new Uint8Array(arrayBuffer);
  const lowerName = (fileName || '').toLowerCase().trim();

  // 1. RAR (.rar / .cbr)
  if (isRarMagic(bytes) || lowerName.endsWith('.rar') || lowerName.endsWith('.cbr')) {
    try {
      const [wasmBinary, unrarModule] = await Promise.all([
        getUnrarWasmBinary(),
        import('node-unrar-js'),
      ]);
      const createExtractor = unrarModule.createExtractorFromData;
      const extractor = await createExtractor({
        wasmBinary,
        data: arrayBuffer,
        ...(password ? { password } : {}),
      });
      const list = extractor.getFileList();
      const rawEntries: ArchiveEntry[] = [];
      const rawNameByNormPath = new Map<string, string>();
      for (const hdr of list.fileHeaders) {
        const entry = makeArchiveEntry({
          rawPath: hdr.name,
          isDirectory: Boolean(hdr.flags?.directory),
          size: Number(hdr.unpSize) || 0,
          compressedSize: Number(hdr.packSize) || undefined,
          modifiedTime: hdr.time || undefined,
          encrypted: Boolean(hdr.flags?.encrypted),
        });
        if (entry) {
          rawEntries.push(entry);
          if (!entry.isDirectory) {
            rawNameByNormPath.set(entry.path, hdr.name);
          }
        }
      }
      const summary = summarizeEntries(rawEntries);
      return {
        format: 'rar',
        formatLabel: 'RAR',
        ...summary,
        needsPassword: Boolean(list.arcHeader?.flags?.headerEncrypted && summary.fileCount === 0),
        extractFileBlob: async (entryPath: string) => {
          const rawTarget = rawNameByNormPath.get(entryPath) || entryPath;
          const freshExtractor = await createExtractor({
            wasmBinary,
            data: arrayBuffer,
            ...(password ? { password } : {}),
          });
          const extracted = freshExtractor.extract({ files: [rawTarget] });
          for (const f of extracted.files) {
            const normItem = normalizeArchivePath(f.fileHeader.name);
            if ((f.fileHeader.name === rawTarget || normItem === entryPath) && f.extraction) {
              const outBytes = new Uint8Array(f.extraction);
              return new Blob([outBytes], {
                type: inferMimeFromFileName(entryPath),
              });
            }
          }
          throw new Error('Nie udało się rozpakować wskazanego pliku z archiwum RAR.');
        },
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const lowerMsg = msg.toLowerCase();
      if (lowerMsg.includes('password') || lowerMsg.includes('encrypted') || lowerMsg.includes('erar_missing_password') || lowerMsg.includes('erar_bad_password')) {
        return {
          format: 'rar',
          formatLabel: 'RAR',
          entries: [],
          fileCount: 0,
          folderCount: 0,
          totalUncompressedSize: 0,
          encrypted: true,
          needsPassword: true,
          warning: password
            ? 'Podane hasło do archiwum RAR jest nieprawidłowe.'
            : 'Archiwum RAR jest zabezpieczone hasłem. Wpisz hasło, aby podejrzeć zawartość.',
          extractFileBlob: async () => {
            throw new Error('Wymagane prawidłowe hasło do archiwum RAR.');
          },
        };
      }
      throw new Error(`Nie udało się odczytać archiwum RAR: ${msg}`);
    }
  }

  // 2. ZIP (.zip / .cbz)
  if (isZipMagic(bytes) || lowerName.endsWith('.zip') || lowerName.endsWith('.cbz')) {
    const cdEntries = parseZipCentralDirectory(bytes);
    if (cdEntries && cdEntries.length > 0) {
      const rawNameByNormPath = new Map<string, string>();
      for (const e of cdEntries) {
        if (!e.isDirectory) {
          rawNameByNormPath.set(e.path, e.rawPath);
        }
      }
      const summary = summarizeEntries(cdEntries);
      return {
        format: 'zip',
        formatLabel: 'ZIP',
        ...summary,
        extractFileBlob: async (entryPath: string) => {
          const targetEntry = summary.entries.find((e) => e.path === entryPath);
          if (targetEntry?.encrypted) {
            throw new Error('Ten plik w archiwum ZIP jest zaszyfrowany hasłem.');
          }
          const rawTarget = rawNameByNormPath.get(entryPath) || entryPath;
          const unzipped = unzipSync(bytes, {
            filter: (info) =>
              info.name === rawTarget || normalizeArchivePath(info.name) === entryPath,
          });
          const data =
            unzipped[rawTarget] ||
            Object.entries(unzipped).find(
              ([k]) => normalizeArchivePath(k) === entryPath
            )?.[1];
          if (!data) {
            throw new Error('Nie udało się rozpakować pliku z archiwum ZIP.');
          }
          return new Blob([new Uint8Array(data)], {
            type: inferMimeFromFileName(entryPath),
          });
        },
      };
    }

    // Fallback: full unzipSync
    const unzippedAll = unzipSync(bytes);
    const rawEntries: ArchiveEntry[] = [];
    for (const [rawPath, content] of Object.entries(unzippedAll)) {
      const isDir = rawPath.endsWith('/') && content.length === 0;
      const entry = makeArchiveEntry({
        rawPath,
        isDirectory: isDir,
        size: content.length,
      });
      if (entry) rawEntries.push(entry);
    }
    const summary = summarizeEntries(rawEntries);
    return {
      format: 'zip',
      formatLabel: 'ZIP',
      ...summary,
      extractFileBlob: async (entryPath: string) => {
        const hit = Object.entries(unzippedAll).find(
          ([k]) => normalizeArchivePath(k) === entryPath
        )?.[1];
        if (!hit) {
          throw new Error('Nie znaleziono pliku w archiwum ZIP.');
        }
        return new Blob([new Uint8Array(hit)], {
          type: inferMimeFromFileName(entryPath),
        });
      },
    };
  }

  // 3. GZIP / TAR.GZ / TGZ
  if (
    isGzipMagic(bytes) ||
    lowerName.endsWith('.tar.gz') ||
    lowerName.endsWith('.tgz') ||
    lowerName.endsWith('.gz') ||
    lowerName.endsWith('.gzip')
  ) {
    const decompressed = gunzipSync(bytes);
    if (
      isTarArchiveBuffer(decompressed) ||
      lowerName.endsWith('.tar.gz') ||
      lowerName.endsWith('.tgz')
    ) {
      const { entries, slices } = parseTarBuffer(decompressed);
      const summary = summarizeEntries(entries);
      return {
        format: 'tar.gz',
        formatLabel: 'TAR.GZ',
        ...summary,
        extractFileBlob: async (entryPath: string) => {
          const slice = slices.get(entryPath);
          if (!slice) throw new Error('Nie znaleziono pliku w archiwum TAR.GZ.');
          return new Blob([new Uint8Array(slice)], {
            type: inferMimeFromFileName(entryPath),
          });
        },
      };
    }

    const innerName =
      fileName.replace(/\.(gz|gzip)$/i, '') || 'rozpakowany_plik';
    const singleEntry = makeArchiveEntry({
      rawPath: innerName,
      isDirectory: false,
      size: decompressed.length,
    });
    const summary = summarizeEntries(singleEntry ? [singleEntry] : []);
    return {
      format: 'gz',
      formatLabel: 'GZIP',
      ...summary,
      extractFileBlob: async () =>
        new Blob([new Uint8Array(decompressed)], {
          type: inferMimeFromFileName(innerName),
        }),
    };
  }

  // 4. Plain TAR
  if (isTarArchiveBuffer(bytes) || lowerName.endsWith('.tar')) {
    const { entries, slices } = parseTarBuffer(bytes);
    const summary = summarizeEntries(entries);
    return {
      format: 'tar',
      formatLabel: 'TAR',
      ...summary,
      extractFileBlob: async (entryPath: string) => {
        const slice = slices.get(entryPath);
        if (!slice) throw new Error('Nie znaleziono pliku w archiwum TAR.');
        return new Blob([new Uint8Array(slice)], {
          type: inferMimeFromFileName(entryPath),
        });
      },
    };
  }

  // 5. 7z / other compressed archives
  if (is7zMagic(bytes) || lowerName.endsWith('.7z')) {
    return {
      format: '7z',
      formatLabel: '7Z',
      entries: [],
      fileCount: 0,
      folderCount: 0,
      totalUncompressedSize: 0,
      encrypted: false,
      warning:
        'Format .7z nie obsługuje podglądu zawartości bez pobrania — pobierz plik na urządzenie, aby go rozpakować.',
      extractFileBlob: async () => {
        throw new Error('Format .7z wymaga pobrania na urządzenie.');
      },
    };
  }

  return {
    format: 'unsupported',
    formatLabel: 'Archiwum',
    entries: [],
    fileCount: 0,
    folderCount: 0,
    totalUncompressedSize: 0,
    encrypted: false,
    warning: 'Ten format archiwum nie obsługuje podglądu zawartości — użyj przycisku Pobierz.',
    extractFileBlob: async () => {
      throw new Error('Nieobsługiwany format archiwum.');
    },
  };
}

// ---------------------------------------------------------------------------
// Authenticated & Public Shared file Blob fetcher + Cover Snapshot cache
// ---------------------------------------------------------------------------

export interface CoverSourceDescriptor {
  id: string;
  name: string;
  mimeType: string;
  size?: string | number;
  shortcutDetails?: { targetId?: string; targetMimeType?: string };
  sharedCollectionCode?: string;
  storageOrigin?: 'drive' | 'drive-copy' | 'external' | string;
}

const MAX_COVER_TEXT_BYTES = 8 * 1024 * 1024;
const MAX_COVER_ARCHIVE_BYTES = 25 * 1024 * 1024;
const MAX_COVER_CACHE = 400;
const MAX_COVER_CONCURRENCY = 3;

export type CoverSnapshotData =
  | {
      kind: 'text';
      formatLabel: string;
      encoding: string;
      lines: string[];
      totalLines: number;
    }
  | {
      kind: 'csv';
      delimiter: string;
      headers: string[];
      rows: string[][];
      totalRows: number;
      totalCols: number;
    }
  | {
      kind: 'archive';
      formatLabel: string;
      entries: Array<{
        name: string;
        path: string;
        isDirectory: boolean;
        size: number;
      }>;
      fileCount: number;
      folderCount: number;
      totalUncompressedSize: number;
      encrypted: boolean;
      warning?: string;
      previewImageUrl?: string | null;
      previewImageName?: string | null;
    };

const coverSnapshotCache = new Map<string, CoverSnapshotData | null>();
const coverSnapshotInflight = new Map<string, Promise<CoverSnapshotData | null>>();
let activeCoverFetches = 0;
const coverQueue: Array<() => void> = [];

function acquireCoverSlot(): Promise<void> {
  if (activeCoverFetches < MAX_COVER_CONCURRENCY) {
    activeCoverFetches += 1;
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    coverQueue.push(() => {
      activeCoverFetches += 1;
      resolve();
    });
  });
}

function releaseCoverSlot() {
  activeCoverFetches = Math.max(0, activeCoverFetches - 1);
  const next = coverQueue.shift();
  if (next) next();
}

export function getCoverKindForItem(item: CoverSourceDescriptor): 'csv' | 'text' | 'archive' | null {
  if (isFolder(item.mimeType, item.shortcutDetails)) return null;
  const effMime = getEffectiveMimeType(item.mimeType, item.shortcutDetails);
  if (isCsvFile(effMime, item.name)) return 'csv';
  if (isArchiveFile(effMime, item.name)) return 'archive';
  if (isTextPreviewFile(effMime, item.name)) return 'text';
  return null;
}

export async function fetchRawFileBlobForItem(item: CoverSourceDescriptor): Promise<Blob> {
  const isExternalShared = Boolean(
    item.sharedCollectionCode && (item.storageOrigin === 'external' || item.id.startsWith('ext-'))
  );
  if (item.sharedCollectionCode) {
    const normCode = normalizeShareCode(item.sharedCollectionCode);
    const publicBlob = await fetchPublicSharedFileBlob(normCode, {
      id: item.id,
      mimeType: item.mimeType,
      shortcutDetails: item.shortcutDetails,
      storageOrigin: item.storageOrigin,
    });
    if (publicBlob) return publicBlob;
    if (isExternalShared) {
      throw new Error('Nie znaleziono pliku w pamięci folderu udostępnionego.');
    }
  }

  const effId = getEffectiveDriveId(item);
  const res = await authorizedFetch(`/api/drive/preview/${encodeURIComponent(effId)}`);
  if (!res.ok) {
    throw new Error(`Nie udało się wczytać pliku (HTTP ${res.status}).`);
  }
  const blob = await res.blob();
  if (blob.size === 0 && Number(item.size) > 0) {
    throw new Error('Otrzymano pustą odpowiedź pliku.');
  }
  return blob;
}

function rememberCoverSnapshot(key: string, value: CoverSnapshotData | null) {
  if (coverSnapshotCache.size >= MAX_COVER_CACHE) {
    const oldestKey = coverSnapshotCache.keys().next().value;
    if (oldestKey) {
      const old = coverSnapshotCache.get(oldestKey);
      if (old?.kind === 'archive' && old.previewImageUrl) {
        URL.revokeObjectURL(old.previewImageUrl);
      }
      coverSnapshotCache.delete(oldestKey);
    }
  }
  coverSnapshotCache.set(key, value);
}

const NATIVE_COVER_IMG_EXTS = ['.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp'];

export function getCachedCoverSnapshot(item: CoverSourceDescriptor): CoverSnapshotData | null | undefined {
  const cacheKey = `${item.sharedCollectionCode || 'drive'}:${item.id}`;
  return coverSnapshotCache.get(cacheKey);
}

export function fetchCoverSnapshotForItem(
  item: CoverSourceDescriptor
): Promise<CoverSnapshotData | null> {
  const coverKind = getCoverKindForItem(item);
  if (!coverKind) return Promise.resolve(null);

  const cacheKey = `${item.sharedCollectionCode || 'drive'}:${item.id}`;
  if (coverSnapshotCache.has(cacheKey)) {
    return Promise.resolve(coverSnapshotCache.get(cacheKey) ?? null);
  }

  const numericSize = Number(item.size) || 0;
  const maxBytes = coverKind === 'archive' ? MAX_COVER_ARCHIVE_BYTES : MAX_COVER_TEXT_BYTES;
  if (numericSize > maxBytes) {
    return Promise.resolve(null);
  }

  const existing = coverSnapshotInflight.get(cacheKey);
  if (existing) return existing;

  const task = (async (): Promise<CoverSnapshotData | null> => {
    await acquireCoverSlot();
    try {
      const blob = await fetchRawFileBlobForItem(item);
      if (blob.size > maxBytes) {
        rememberCoverSnapshot(cacheKey, null);
        return null;
      }

      if (coverKind === 'text') {
        const { text, encoding } = await decodeTextBlob(blob);
        const rawLines = text.replace(/^\uFEFF/, '').split(/\r\n|\n|\r/);
        const lines = rawLines.slice(0, 8).map((l) => l.slice(0, 140));
        const lowerName = (item.name || '').toLowerCase();
        const formatLabel = lowerName.endsWith('.json')
          ? 'JSON'
          : lowerName.endsWith('.md')
          ? 'MD'
          : lowerName.endsWith('.log')
          ? 'LOG'
          : 'TXT';
        const snap: CoverSnapshotData = {
          kind: 'text',
          formatLabel,
          encoding,
          lines,
          totalLines: rawLines.length,
        };
        rememberCoverSnapshot(cacheKey, snap);
        return snap;
      }

      if (coverKind === 'csv') {
        const { text } = await decodeTextBlob(blob);
        const parsed = parseCsvContent(text, 'auto', 6);
        const snap: CoverSnapshotData = {
          kind: 'csv',
          delimiter: parsed.delimiter,
          headers: parsed.headers.slice(0, 5),
          rows: parsed.rows.slice(0, 4).map((r) => r.slice(0, 5)),
          totalRows: parsed.totalRows,
          totalCols: parsed.columnCount,
        };
        rememberCoverSnapshot(cacheKey, snap);
        return snap;
      }

      // Archive cover snapshot
      const inspected = await inspectArchiveBlob(blob, item.name);
      const sortedEntries = [...inspected.entries].sort((a, b) => {
        if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
        return a.path.localeCompare(b.path, 'pl', { numeric: true, sensitivity: 'base' });
      });

      let previewImageUrl: string | null = null;
      let previewImageName: string | null = null;
      const firstSmallImage = sortedEntries.find(
        (e) =>
          !e.isDirectory &&
          !e.encrypted &&
          e.size > 0 &&
          e.size <= 6 * 1024 * 1024 &&
          NATIVE_COVER_IMG_EXTS.some((ext) => e.name.toLowerCase().endsWith(ext))
      );

      if (firstSmallImage) {
        try {
          const imgBlob = await inspected.extractFileBlob(firstSmallImage.path);
          if (imgBlob.size > 0) {
            previewImageUrl = URL.createObjectURL(imgBlob);
            previewImageName = firstSmallImage.name;
          }
        } catch {
          // Ignore single thumbnail extraction failure
        }
      }

      const snap: CoverSnapshotData = {
        kind: 'archive',
        formatLabel: inspected.formatLabel,
        entries: sortedEntries.slice(0, 6).map((e) => ({
          name: e.name,
          path: e.path,
          isDirectory: e.isDirectory,
          size: e.size,
        })),
        fileCount: inspected.fileCount,
        folderCount: inspected.folderCount,
        totalUncompressedSize: inspected.totalUncompressedSize,
        encrypted: inspected.encrypted,
        warning: inspected.warning,
        previewImageUrl,
        previewImageName,
      };
      rememberCoverSnapshot(cacheKey, snap);
      return snap;
    } catch {
      return null;
    } finally {
      coverSnapshotInflight.delete(cacheKey);
      releaseCoverSlot();
    }
  })();

  coverSnapshotInflight.set(cacheKey, task);
  return task;
}
