import {
  File,
  FileArchive,
  FileAudio,
  FileCode2,
  FileSpreadsheet,
  FileText,
  FileVideo,
  Folder,
  Image,
  Presentation,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

export const FOLDER_MIME = 'application/vnd.google-apps.folder';
export const SHORTCUT_MIME = 'application/vnd.google-apps.shortcut';
export const HIDDEN_COLLECTION_STORAGE_FOLDER = '.DualDrive-Udostepnione';

export function isHiddenCollectionStorageFolder(name?: string | null): boolean {
  const lower = (name || '').trim().toLowerCase();
  return (
    lower === '.dualdrive-udostepnione' ||
    lower === '.dualdrive-shared' ||
    lower === '__dualdrive_shared__'
  );
}

export interface ShortcutDetailsLike {
  targetId?: string;
  targetMimeType?: string;
}

export function getEffectiveMimeType(
  mimeType?: string,
  shortcutDetails?: ShortcutDetailsLike | null
): string {
  if (mimeType === SHORTCUT_MIME && shortcutDetails?.targetMimeType) {
    return shortcutDetails.targetMimeType;
  }
  return mimeType || '';
}

export function getEffectiveDriveId(file: {
  id: string;
  mimeType?: string;
  shortcutDetails?: ShortcutDetailsLike | null;
}): string {
  if (file.mimeType === SHORTCUT_MIME && file.shortcutDetails?.targetId) {
    return file.shortcutDetails.targetId;
  }
  return file.id;
}

export function formatBytes(bytes?: string | number | null): string {
  if (bytes === undefined || bytes === null || bytes === '') return '--';
  const num = typeof bytes === 'string' ? Number(bytes) : bytes;
  if (!Number.isFinite(num) || num < 0) return '--';
  if (num === 0) return '0 B';

  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const exp = Math.min(Math.floor(Math.log(num) / Math.log(1024)), units.length - 1);
  const val = num / Math.pow(1024, exp);
  return `${val >= 100 || exp === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[exp]}`;
}

export function formatDate(iso?: string | null): string {
  if (!iso) return '--';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '--';
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `${y}-${m}-${d} ${hh}:${mm}`;
}

export function formatDualDriveZipName(date: Date = new Date()): string {
  const dd = String(date.getDate()).padStart(2, '0');
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const yyyy = String(date.getFullYear());
  const hh = String(date.getHours()).padStart(2, '0');
  const min = String(date.getMinutes()).padStart(2, '0');
  return `Dualdrive_${dd}.${mm}.${yyyy}${hh}:${min}`;
}

export function isFolder(
  mimeType?: string,
  shortcutDetails?: ShortcutDetailsLike | null
): boolean {
  return getEffectiveMimeType(mimeType, shortcutDetails) === FOLDER_MIME;
}

const HEIC_MIME_SET = new Set([
  'image/heic',
  'image/heif',
  'image/heic-sequence',
  'image/heif-sequence',
  'image/x-heic',
  'image/x-heif',
  'application/heic',
  'application/heif',
]);

export function isHeicFile(mimeType?: string, fileName?: string): boolean {
  const lowerMime = (mimeType || '').toLowerCase().split(';')[0].trim();
  if (HEIC_MIME_SET.has(lowerMime) || lowerMime.includes('heic') || lowerMime.includes('heif')) {
    return true;
  }
  if (fileName) {
    const lowerName = fileName.toLowerCase().trim();
    if (
      lowerName.endsWith('.heic') ||
      lowerName.endsWith('.heif') ||
      lowerName.endsWith('.hif')
    ) {
      return true;
    }
  }
  return false;
}

function hasNativeImageExtension(fileName?: string): boolean {
  if (!fileName) return false;
  const lower = fileName.toLowerCase().trim();
  return (
    lower.endsWith('.jpg') ||
    lower.endsWith('.jpeg') ||
    lower.endsWith('.png') ||
    lower.endsWith('.webp') ||
    lower.endsWith('.gif') ||
    lower.endsWith('.bmp') ||
    lower.endsWith('.avif')
  );
}

export function isPreviewableImage(mimeType: string, fileName?: string): boolean {
  const lowerMime = (mimeType || '').toLowerCase().split(';')[0].trim();
  if (isHeicFile(lowerMime, fileName)) {
    return true;
  }
  if (lowerMime.startsWith('image/') && lowerMime !== 'image/svg+xml') {
    return true;
  }
  if ((!lowerMime || lowerMime === 'application/octet-stream') && hasNativeImageExtension(fileName)) {
    return true;
  }
  return false;
}

const NON_BROWSER_IMAGE_MIMES = new Set([
  'image/heic',
  'image/heif',
  'image/heic-sequence',
  'image/heif-sequence',
  'image/x-heic',
  'image/x-heif',
  'application/heic',
  'application/heif',
  'image/tiff',
  'image/x-adobe-dng',
  'image/x-canon-cr2',
  'image/x-nikon-nef',
  'image/x-sony-arw',
]);

export function isBrowserNativeImage(mimeType: string, fileName?: string): boolean {
  const lowerMime = (mimeType || '').toLowerCase().split(';')[0].trim();
  if (isHeicFile(lowerMime, fileName) || NON_BROWSER_IMAGE_MIMES.has(lowerMime)) {
    return false;
  }
  if (fileName) {
    const lowerName = fileName.toLowerCase();
    if (
      lowerName.endsWith('.dng') ||
      lowerName.endsWith('.cr2') ||
      lowerName.endsWith('.nef') ||
      lowerName.endsWith('.arw') ||
      lowerName.endsWith('.tiff') ||
      lowerName.endsWith('.tif')
    ) {
      return false;
    }
  }
  return isPreviewableImage(lowerMime, fileName);
}

const AUDIO_EXTENSION_MIME_MAP: Record<string, string> = {
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.opus': 'audio/opus',
  '.flac': 'audio/flac',
  '.wma': 'audio/x-ms-wma',
  '.aiff': 'audio/aiff',
  '.aif': 'audio/aiff',
  '.alac': 'audio/mp4',
  '.amr': 'audio/amr',
  '.caf': 'audio/x-caf',
  '.weba': 'audio/webm',
  '.mid': 'audio/midi',
  '.midi': 'audio/midi',
};

const ARCHIVE_EXTENSIONS = [
  '.zip',
  '.rar',
  '.7z',
  '.tar',
  '.gz',
  '.tgz',
  '.bz2',
  '.xz',
  '.iso',
];

export function inferAudioMimeType(fileName?: string): string | null {
  if (!fileName) return null;
  const lower = fileName.toLowerCase().trim();
  for (const [ext, mime] of Object.entries(AUDIO_EXTENSION_MIME_MAP)) {
    if (lower.endsWith(ext)) return mime;
  }
  return null;
}

export function isAudioFile(mimeType?: string, fileName?: string): boolean {
  const lowerMime = (mimeType || '').toLowerCase().split(';')[0].trim();
  if (lowerMime.startsWith('audio/')) {
    return true;
  }
  return Boolean(inferAudioMimeType(fileName));
}

const VIDEO_EXTENSIONS = ['.mp4', '.m4v', '.mov', '.webm', '.mkv', '.avi', '.3gp'];

export function isVideoFile(mimeType?: string, fileName?: string): boolean {
  const lowerMime = (mimeType || '').toLowerCase().split(';')[0].trim();
  if (lowerMime.startsWith('video/')) {
    return true;
  }
  if (fileName) {
    const lowerName = fileName.toLowerCase().trim();
    return VIDEO_EXTENSIONS.some((ext) => lowerName.endsWith(ext));
  }
  return false;
}

const CSV_EXTENSIONS = ['.csv', '.tsv'];
const TEXT_EXTENSIONS = [
  '.txt',
  '.log',
  '.md',
  '.markdown',
  '.json',
  '.jsonl',
  '.xml',
  '.yaml',
  '.yml',
  '.ini',
  '.cfg',
  '.conf',
  '.env',
  '.sql',
  '.js',
  '.ts',
  '.tsx',
  '.jsx',
  '.css',
  '.html',
  '.htm',
  '.py',
  '.java',
  '.c',
  '.cpp',
  '.h',
  '.sh',
  '.bat',
  '.ps1',
  '.srt',
  '.vtt',
  '.nfo',
  '.readme',
];

const ARCHIVE_INSPECTABLE_EXTENSIONS = [
  '.zip',
  '.rar',
  '.tar',
  '.tar.gz',
  '.tgz',
  '.gz',
  '.gzip',
  '.cbz',
  '.cbr',
];

export function isCsvFile(mimeType?: string, fileName?: string): boolean {
  const lowerMime = (mimeType || '').toLowerCase().split(';')[0].trim();
  const lowerName = (fileName || '').toLowerCase().trim();
  if (
    lowerMime === 'text/csv' ||
    lowerMime === 'application/csv' ||
    lowerMime === 'text/tab-separated-values' ||
    lowerMime === 'text/tsv'
  ) {
    return true;
  }
  if (lowerName && CSV_EXTENSIONS.some((ext) => lowerName.endsWith(ext))) {
    return true;
  }
  return false;
}

export function isArchiveInspectable(mimeType?: string, fileName?: string): boolean {
  const lowerMime = (mimeType || '').toLowerCase().split(';')[0].trim();
  const lowerName = (fileName || '').toLowerCase().trim();
  if (
    lowerMime === 'application/zip' ||
    lowerMime === 'application/x-zip-compressed' ||
    lowerMime === 'application/x-rar-compressed' ||
    lowerMime === 'application/vnd.rar' ||
    lowerMime === 'application/x-rar' ||
    lowerMime === 'application/x-tar' ||
    lowerMime === 'application/gzip' ||
    lowerMime === 'application/x-gzip'
  ) {
    return true;
  }
  if (lowerName && ARCHIVE_INSPECTABLE_EXTENSIONS.some((ext) => lowerName.endsWith(ext))) {
    return true;
  }
  return false;
}

export function isTextPreviewFile(mimeType?: string, fileName?: string): boolean {
  if (
    isCsvFile(mimeType, fileName) ||
    isPreviewableImage(mimeType || '', fileName) ||
    isAudioFile(mimeType, fileName) ||
    isVideoFile(mimeType, fileName) ||
    isArchiveFile(mimeType, fileName)
  ) {
    return false;
  }
  const lowerMime = (mimeType || '').toLowerCase().split(';')[0].trim();
  if (isPreviewablePdf(lowerMime) || lowerMime === FOLDER_MIME) {
    return false;
  }
  if (
    lowerMime.startsWith('text/') ||
    lowerMime === 'application/json' ||
    lowerMime === 'application/xml' ||
    lowerMime === 'application/javascript' ||
    lowerMime === 'application/typescript' ||
    lowerMime === 'application/x-yaml' ||
    lowerMime === 'application/x-sh'
  ) {
    return true;
  }
  if (fileName) {
    const lowerName = fileName.toLowerCase().trim();
    return TEXT_EXTENSIONS.some((ext) => lowerName.endsWith(ext));
  }
  return false;
}

export function inferMimeFromFileName(fileName?: string): string {
  const lower = (fileName || '').toLowerCase().trim();
  if (!lower) return 'application/octet-stream';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.gif')) return 'image/gif';
  if (lower.endsWith('.bmp')) return 'image/bmp';
  if (lower.endsWith('.svg')) return 'image/svg+xml';
  if (lower.endsWith('.heic')) return 'image/heic';
  if (lower.endsWith('.heif')) return 'image/heif';
  if (lower.endsWith('.pdf')) return 'application/pdf';
  if (lower.endsWith('.csv')) return 'text/csv';
  if (lower.endsWith('.tsv')) return 'text/tab-separated-values';
  if (lower.endsWith('.txt') || lower.endsWith('.log') || lower.endsWith('.nfo')) return 'text/plain';
  if (lower.endsWith('.md') || lower.endsWith('.markdown')) return 'text/markdown';
  if (lower.endsWith('.json') || lower.endsWith('.jsonl')) return 'application/json';
  if (lower.endsWith('.xml')) return 'application/xml';
  if (lower.endsWith('.html') || lower.endsWith('.htm')) return 'text/html';
  if (lower.endsWith('.mp4') || lower.endsWith('.m4v')) return 'video/mp4';
  if (lower.endsWith('.mov')) return 'video/quicktime';
  if (lower.endsWith('.webm')) return 'video/webm';
  if (lower.endsWith('.zip') || lower.endsWith('.cbz')) return 'application/zip';
  if (lower.endsWith('.rar') || lower.endsWith('.cbr')) return 'application/vnd.rar';
  if (lower.endsWith('.tar')) return 'application/x-tar';
  if (lower.endsWith('.gz') || lower.endsWith('.tgz')) return 'application/gzip';
  const audioMime = inferAudioMimeType(lower);
  if (audioMime) return audioMime;
  if (TEXT_EXTENSIONS.some((ext) => lower.endsWith(ext))) return 'text/plain';
  return 'application/octet-stream';
}

export function isArchiveFile(mimeType?: string, fileName?: string): boolean {
  const lowerMime = (mimeType || '').toLowerCase().split(';')[0].trim();
  if (
    lowerMime.includes('zip') ||
    lowerMime.includes('rar') ||
    lowerMime.includes('7z') ||
    lowerMime.includes('tar') ||
    lowerMime.includes('gzip') ||
    lowerMime.includes('compressed')
  ) {
    return true;
  }
  if (fileName) {
    const lowerName = fileName.toLowerCase().trim();
    return ARCHIVE_EXTENSIONS.some((ext) => lowerName.endsWith(ext));
  }
  return false;
}

export function isPreviewablePdf(mimeType: string): boolean {
  return (
    mimeType === 'application/pdf' ||
    mimeType === 'application/vnd.google-apps.document' ||
    mimeType === 'application/vnd.google-apps.spreadsheet' ||
    mimeType === 'application/vnd.google-apps.presentation'
  );
}

export function isPreviewable(
  mimeType: string,
  fileName?: string,
  shortcutDetails?: ShortcutDetailsLike | null
): boolean {
  const eff = getEffectiveMimeType(mimeType, shortcutDetails);
  return (
    isPreviewableImage(eff, fileName) ||
    isPreviewablePdf(eff) ||
    isAudioFile(eff, fileName) ||
    isVideoFile(eff, fileName) ||
    isCsvFile(eff, fileName) ||
    isTextPreviewFile(eff, fileName) ||
    isArchiveFile(eff, fileName)
  );
}

export function extractFolderIdFromInput(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const folderMatch = trimmed.match(/\/folders\/([a-zA-Z0-9_-]+)/);
  if (folderMatch?.[1]) {
    return folderMatch[1];
  }
  const idParamMatch = trimmed.match(/[?&]id=([a-zA-Z0-9_-]+)/);
  if (idParamMatch?.[1]) {
    return idParamMatch[1];
  }
  return trimmed;
}

export function getFileIconMeta(
  mimeType: string,
  fileName?: string,
  shortcutDetails?: ShortcutDetailsLike | null
): {
  Icon: LucideIcon;
  colorClass: string;
  label: string;
} {
  const effMime = getEffectiveMimeType(mimeType, shortcutDetails);
  if (effMime === FOLDER_MIME) {
    return { Icon: Folder, colorClass: 'text-[#444746]', label: 'Folder' };
  }
  if (effMime.startsWith('image/') || isHeicFile(effMime, fileName)) {
    return { Icon: Image, colorClass: 'text-[#D93025]', label: 'Obraz' };
  }
  if (effMime === 'application/pdf') {
    return { Icon: FileText, colorClass: 'text-[#D93025]', label: 'PDF' };
  }
  if (isCsvFile(effMime, fileName)) {
    return { Icon: FileSpreadsheet, colorClass: 'text-[#188038]', label: 'CSV' };
  }
  if (
    effMime === 'application/vnd.google-apps.spreadsheet' ||
    effMime.includes('spreadsheet') ||
    effMime.includes('excel')
  ) {
    return { Icon: FileSpreadsheet, colorClass: 'text-[#188038]', label: 'Arkusz' };
  }
  if (
    effMime === 'application/vnd.google-apps.presentation' ||
    effMime.includes('presentation') ||
    effMime.includes('powerpoint')
  ) {
    return { Icon: Presentation, colorClass: 'text-[#F29900]', label: 'Prezentacja' };
  }
  if (isArchiveFile(effMime, fileName)) {
    const lowerName = (fileName || '').toLowerCase();
    const archLabel =
      lowerName.endsWith('.rar') || lowerName.endsWith('.cbr') || effMime.includes('rar')
        ? 'RAR'
        : lowerName.endsWith('.zip') || lowerName.endsWith('.cbz') || effMime.includes('zip')
        ? 'ZIP'
        : lowerName.endsWith('.7z')
        ? '7Z'
        : lowerName.endsWith('.tar.gz') || lowerName.endsWith('.tgz')
        ? 'TAR.GZ'
        : lowerName.endsWith('.tar')
        ? 'TAR'
        : 'Archiwum';
    return { Icon: FileArchive, colorClass: 'text-[#E37400]', label: archLabel };
  }
  if (isTextPreviewFile(effMime, fileName)) {
    const lowerName = (fileName || '').toLowerCase();
    const txtLabel = lowerName.endsWith('.md') || lowerName.endsWith('.markdown')
      ? 'Markdown'
      : lowerName.endsWith('.json') || lowerName.endsWith('.jsonl')
      ? 'JSON'
      : lowerName.endsWith('.log')
      ? 'LOG'
      : 'TXT';
    return { Icon: FileText, colorClass: 'text-[#1A73E8]', label: txtLabel };
  }
  if (
    effMime === 'application/vnd.google-apps.document' ||
    effMime.includes('wordprocessing') ||
    effMime.startsWith('text/')
  ) {
    return { Icon: FileText, colorClass: 'text-[#1A73E8]', label: 'Dokument' };
  }
  if (effMime.startsWith('video/')) {
    return { Icon: FileVideo, colorClass: 'text-[#D93025]', label: 'Wideo' };
  }
  if (isAudioFile(effMime, fileName)) {
    return { Icon: FileAudio, colorClass: 'text-[#00897B]', label: 'Audio' };
  }
  if (
    effMime.includes('json') ||
    effMime.includes('javascript') ||
    effMime.includes('typescript') ||
    effMime.includes('xml') ||
    effMime.includes('html')
  ) {
    return { Icon: FileCode2, colorClass: 'text-[#1A73E8]', label: 'Kod' };
  }
  return { Icon: File, colorClass: 'text-[#5F6368]', label: 'Plik' };
}

export function getSafeDriveExternalUrl(
  rawUrl: string | undefined | null,
  itemId: string,
  folder: boolean
): string {
  if (rawUrl && typeof rawUrl === 'string') {
    try {
      const parsed = new URL(rawUrl.trim());
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        return parsed.toString();
      }
    } catch {
      // Fall back to safe Google Drive URL
    }
  }
  const safeId = encodeURIComponent(itemId);
  return folder
    ? `https://drive.google.com/drive/folders/${safeId}`
    : `https://drive.google.com/file/d/${safeId}/view`;
}

export function getSafeGoogleThumbnailUrl(
  rawUrl: string | undefined | null,
  targetSize = 480
): string | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:') return null;
    const host = parsed.hostname.toLowerCase();
    const isGoogleThumbHost =
      host === 'drive.google.com' ||
      host.endsWith('.googleusercontent.com') ||
      host.endsWith('.ggpht.com');
    if (!isGoogleThumbHost) return null;
    const clamped = Math.max(120, Math.min(2400, Math.round(targetSize)));
    const str = parsed.toString();
    if (/=s\d+(-[a-zA-Z0-9_-]+)?$/.test(str)) {
      return str.replace(/=s\d+(-[a-zA-Z0-9_-]+)?$/, `=s${clamped}`);
    }
    return str;
  } catch {
    return null;
  }
}
