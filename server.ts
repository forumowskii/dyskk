import 'dotenv/config';
import crypto from 'crypto';
import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import fs from 'fs';
import { google } from 'googleapis';
import type { drive_v3 } from 'googleapis';
import http from 'http';
import multer from 'multer';
import os from 'os';
import path from 'path';
import { Readable } from 'stream';
import { fileURLToPath } from 'url';
import { Zip, ZipPassThrough } from 'fflate';
import { attachFileShareWsServer } from './server/fileshareWs.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const DRIVE_ID_REGEX = /^(root|[a-zA-Z0-9_-]{3,128})$/;
const FIREBASE_PROJECT_ID = 'dysk-googl';
const PUBLIC_FIREBASE_RTDB_URL =
  'https://dysk-public-default-rtdb.europe-west1.firebasedatabase.app';
const FIREBASE_ISSUER = `https://securetoken.google.com/${FIREBASE_PROJECT_ID}`;
const FIREBASE_CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';
const SESSION_COOKIE_NAME = 'dualdrive_session';
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

function isHiddenCollectionStorageFolderServer(name?: string | null): boolean {
  const clean = (name || '').trim().toLowerCase();
  return (
    clean === '.dualdrive-udostepnione' ||
    clean === '.dualdrive-shared' ||
    clean === '__dualdrive_shared__'
  );
}

function resolveSessionSigningKey(): string {
  const fromEnv = process.env.SESSION_SECRET?.trim();
  if (fromEnv) return fromEnv;
  const secretPath = path.join(os.tmpdir(), '.dualdrive-session-secret');
  try {
    const existing = fs.readFileSync(secretPath, 'utf8').trim();
    if (existing.length >= 32) return existing;
  } catch {
    // Secret file doesn't exist yet
  }
  const generated = crypto.randomBytes(32).toString('hex');
  try {
    fs.writeFileSync(secretPath, generated, { encoding: 'utf8', mode: 0o600 });
  } catch {
    // Fallback to in-memory key if tmpdir is unwritable
  }
  return generated;
}

const SESSION_SIGNING_KEY = resolveSessionSigningKey();

const jwtVerifierClient = new google.auth.OAuth2();
let cachedFirebaseCerts: Record<string, string> | null = null;
let cachedCertsExpiresAt = 0;

interface AuthenticatedUser {
  uid: string;
  email: string;
  name?: string;
}

const FOLDER_MIME = 'application/vnd.google-apps.folder';
const SHORTCUT_MIME = 'application/vnd.google-apps.shortcut';
const DRIVE_LIST_FIELDS =
  'nextPageToken, files(id, name, mimeType, size, modifiedTime, createdTime, parents, owners(displayName, emailAddress), webViewLink, iconLink, thumbnailLink, hasThumbnail, driveId, shortcutDetails(targetId, targetMimeType), capabilities(canEdit, canRename, canTrash, canDelete, canAddChildren))';

const GOOGLE_EXPORT_MAP: Record<string, { mimeType: string; extension: string }> = {
  'application/vnd.google-apps.document': {
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    extension: '.docx',
  },
  'application/vnd.google-apps.spreadsheet': {
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    extension: '.xlsx',
  },
  'application/vnd.google-apps.presentation': {
    mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    extension: '.pptx',
  },
  'application/vnd.google-apps.drawing': {
    mimeType: 'image/png',
    extension: '.png',
  },
};

const SAFE_INLINE_MIME_PREFIXES = ['image/', 'video/', 'audio/'];
const SAFE_INLINE_MIME_EXACT = new Set([
  'application/pdf',
  'text/plain',
  'text/csv',
  'application/json',
]);

interface ServiceAccountCreds {
  client_email: string;
  private_key: string;
  project_id?: string;
}

type GoogleAuthClient = InstanceType<typeof google.auth.GoogleAuth>;

let cachedDriveClient: drive_v3.Drive | null = null;
let cachedAuthClient: GoogleAuthClient | null = null;
let cachedCredsMeta: { clientEmail: string; projectId: string | null } | null = null;
let cachedRawEnv: string | undefined = undefined;
let cachedInitError: string | null = null;

function parseServiceAccountCredentials(raw: string): ServiceAccountCreds {
  const trimmed = raw.trim();
  let jsonStr = trimmed;

  if (!trimmed.startsWith('{')) {
    try {
      const decoded = Buffer.from(trimmed, 'base64').toString('utf8').trim();
      if (decoded.startsWith('{')) {
        jsonStr = decoded;
      }
    } catch {
      // Fall through to JSON.parse error handling
    }
  }

  const parsed = JSON.parse(jsonStr) as Partial<ServiceAccountCreds>;
  if (!parsed.client_email || !parsed.private_key) {
    throw new Error('GOOGLE_SERVICE_ACCOUNT_JSON must contain client_email and private_key.');
  }

  const normalizedKey = parsed.private_key.includes('\\n')
    ? parsed.private_key.replace(/\\n/g, '\n')
    : parsed.private_key;

  return {
    client_email: parsed.client_email,
    private_key: normalizedKey,
    project_id: parsed.project_id,
  };
}

function getDriveClient(): {
  drive: drive_v3.Drive | null;
  auth: GoogleAuthClient | null;
  clientEmail: string | null;
  projectId: string | null;
  error: string | null;
} {
  const raw = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;

  if (!raw || !raw.trim()) {
    cachedDriveClient = null;
    cachedAuthClient = null;
    cachedCredsMeta = null;
    cachedRawEnv = undefined;
    cachedInitError =
      'Zmienna GOOGLE_SERVICE_ACCOUNT_JSON nie jest ustawiona. Dodaj klucz JSON konta usługi w sekretach serwera, aby się połączyć.';
    return {
      drive: null,
      auth: null,
      clientEmail: null,
      projectId: null,
      error: cachedInitError,
    };
  }

  if (raw === cachedRawEnv && (cachedDriveClient || cachedInitError)) {
    return {
      drive: cachedDriveClient,
      auth: cachedAuthClient,
      clientEmail: cachedCredsMeta?.clientEmail ?? null,
      projectId: cachedCredsMeta?.projectId ?? null,
      error: cachedInitError,
    };
  }

  cachedRawEnv = raw;
  try {
    const credentials = parseServiceAccountCredentials(raw);
    const auth = new google.auth.GoogleAuth({
      credentials,
      scopes: ['https://www.googleapis.com/auth/drive'],
    });
    cachedAuthClient = auth;
    cachedDriveClient = google.drive({ version: 'v3', auth });
    cachedCredsMeta = {
      clientEmail: credentials.client_email,
      projectId: credentials.project_id ?? null,
    };
    cachedInitError = null;
  } catch (err) {
    cachedDriveClient = null;
    cachedAuthClient = null;
    cachedCredsMeta = null;
    cachedInitError =
      err instanceof Error
        ? `Nieprawidłowy klucz GOOGLE_SERVICE_ACCOUNT_JSON: ${err.message}`
        : 'Nieprawidłowy format JSON konta usługi.';
  }

  return {
    drive: cachedDriveClient,
    auth: cachedAuthClient,
    clientEmail: cachedCredsMeta?.clientEmail ?? null,
    projectId: cachedCredsMeta?.projectId ?? null,
    error: cachedInitError,
  };
}

function isValidDriveId(id: unknown): id is string {
  return typeof id === 'string' && DRIVE_ID_REGEX.test(id);
}

function escapeDriveQueryString(input: string): string {
  return input.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

function isTrustedGoogleThumbnailUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return (
      host.endsWith('.googleusercontent.com') ||
      host === 'googleusercontent.com' ||
      host.endsWith('.google.com')
    );
  } catch {
    return false;
  }
}

interface CachedFileMeta {
  name?: string;
  mimeType: string;
  size?: string;
  thumbnailLink?: string;
  shortcutTargetId?: string;
  shortcutTargetMimeType?: string;
  expiresAt: number;
}

const FILE_META_CACHE_TTL_MS = 5 * 60 * 1000;
const FILE_META_CACHE_MAX = 5000;
const fileMetaCache = new Map<string, CachedFileMeta>();

interface CachedThumbEntry {
  buffer: Buffer;
  contentType: string;
  expiresAt: number;
}

const THUMB_BUFFER_CACHE_TTL_MS = 15 * 60 * 1000;
const THUMB_BUFFER_CACHE_MAX = 300;
const THUMB_BUFFER_MAX_BYTES = 2 * 1024 * 1024;
const thumbBufferCache = new Map<string, CachedThumbEntry>();

interface CachedPreviewEntry {
  buffer: Buffer;
  contentType: string;
  fileName: string;
  expiresAt: number;
}

const PREVIEW_CACHE_TTL_MS = 10 * 60 * 1000;
const PREVIEW_CACHE_SINGLE_MAX_BYTES = 12 * 1024 * 1024;
const PREVIEW_CACHE_TOTAL_MAX_BYTES = 64 * 1024 * 1024;
const previewBufferCache = new Map<string, CachedPreviewEntry>();
let previewBufferCacheBytes = 0;

function getCachedPreviewBuffer(fileId: string): CachedPreviewEntry | null {
  const entry = previewBufferCache.get(fileId);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    previewBufferCache.delete(fileId);
    previewBufferCacheBytes = Math.max(0, previewBufferCacheBytes - entry.buffer.length);
    return null;
  }
  previewBufferCache.delete(fileId);
  previewBufferCache.set(fileId, entry);
  return entry;
}

function setCachedPreviewBuffer(
  fileId: string,
  buffer: Buffer,
  contentType: string,
  fileName: string
) {
  if (buffer.length === 0 || buffer.length > PREVIEW_CACHE_SINGLE_MAX_BYTES) return;
  const existing = previewBufferCache.get(fileId);
  if (existing) {
    previewBufferCache.delete(fileId);
    previewBufferCacheBytes = Math.max(0, previewBufferCacheBytes - existing.buffer.length);
  }
  while (
    previewBufferCacheBytes + buffer.length > PREVIEW_CACHE_TOTAL_MAX_BYTES &&
    previewBufferCache.size > 0
  ) {
    const oldestKey = previewBufferCache.keys().next().value;
    if (!oldestKey) break;
    const removed = previewBufferCache.get(oldestKey);
    previewBufferCache.delete(oldestKey);
    if (removed) {
      previewBufferCacheBytes = Math.max(0, previewBufferCacheBytes - removed.buffer.length);
    }
  }
  previewBufferCache.set(fileId, {
    buffer,
    contentType,
    fileName,
    expiresAt: Date.now() + PREVIEW_CACHE_TTL_MS,
  });
  previewBufferCacheBytes += buffer.length;
}

let cachedGoogleAccessToken: { token: string; expiresAt: number } | null = null;

async function getCachedGoogleAccessToken(auth: GoogleAuthClient): Promise<string | null> {
  const now = Date.now();
  if (cachedGoogleAccessToken && now < cachedGoogleAccessToken.expiresAt) {
    return cachedGoogleAccessToken.token;
  }
  try {
    const tokenRes = await auth.getAccessToken();
    const token =
      typeof tokenRes === 'string'
        ? tokenRes
        : (tokenRes as { token?: string | null } | null)?.token || null;
    if (token) {
      cachedGoogleAccessToken = {
        token,
        expiresAt: now + 45 * 60 * 1000,
      };
      return token;
    }
  } catch {
    // Fall back to null
  }
  return null;
}

function getCachedThumbBuffer(key: string): CachedThumbEntry | null {
  const entry = thumbBufferCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    thumbBufferCache.delete(key);
    return null;
  }
  // LRU refresh
  thumbBufferCache.delete(key);
  thumbBufferCache.set(key, entry);
  return entry;
}

function setCachedThumbBuffer(key: string, buffer: Buffer, contentType: string) {
  if (buffer.length === 0 || buffer.length > THUMB_BUFFER_MAX_BYTES) return;
  if (thumbBufferCache.size >= THUMB_BUFFER_CACHE_MAX) {
    const oldestKey = thumbBufferCache.keys().next().value;
    if (oldestKey) thumbBufferCache.delete(oldestKey);
  }
  thumbBufferCache.set(key, {
    buffer,
    contentType,
    expiresAt: Date.now() + THUMB_BUFFER_CACHE_TTL_MS,
  });
}

function cacheFileMetaList(
  files: Array<{
    id?: string | null;
    name?: string | null;
    mimeType?: string | null;
    size?: string | null;
    thumbnailLink?: string | null;
    shortcutDetails?: { targetId?: string | null; targetMimeType?: string | null } | null;
  }>
) {
  const now = Date.now();
  if (fileMetaCache.size > FILE_META_CACHE_MAX) {
    fileMetaCache.clear();
  }
  for (const f of files) {
    if (!f.id || !f.mimeType) continue;
    fileMetaCache.set(f.id, {
      name: f.name || undefined,
      mimeType: f.mimeType,
      size: f.size || undefined,
      thumbnailLink: f.thumbnailLink || undefined,
      shortcutTargetId: f.shortcutDetails?.targetId || undefined,
      shortcutTargetMimeType: f.shortcutDetails?.targetMimeType || undefined,
      expiresAt: now + FILE_META_CACHE_TTL_MS,
    });
  }
}

function getCachedFileMeta(fileId: string): CachedFileMeta | null {
  const entry = fileMetaCache.get(fileId);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    fileMetaCache.delete(fileId);
    return null;
  }
  return entry;
}

function resizeGoogleThumbnailUrl(rawUrl: string, targetSize: number): string {
  const clamped = Math.max(120, Math.min(2400, Math.round(targetSize)));
  if (/=s\d+(-[a-zA-Z0-9_-]+)?$/.test(rawUrl)) {
    return rawUrl.replace(/=s\d+(-[a-zA-Z0-9_-]+)?$/, `=s${clamped}`);
  }
  return rawUrl;
}

function extractDriveErrorMessage(err: unknown): { status: number; message: string } {
  if (err && typeof err === 'object') {
    const maybeErr = err as {
      code?: number | string;
      status?: number;
      message?: string;
      response?: { status?: number; data?: unknown };
    };
    const rawStatus =
      maybeErr.response?.status ||
      maybeErr.status ||
      (typeof maybeErr.code === 'number' ? maybeErr.code : 500);
    const status = rawStatus >= 400 && rawStatus < 600 ? rawStatus : 500;

    let apiMessage = '';
    const data = maybeErr.response?.data;
    if (Buffer.isBuffer(data)) {
      try {
        const parsed = JSON.parse(data.toString('utf8')) as { error?: { message?: string } | string };
        if (typeof parsed.error === 'string') apiMessage = parsed.error;
        else if (parsed.error?.message) apiMessage = parsed.error.message;
      } catch {
        apiMessage = data.toString('utf8').slice(0, 300);
      }
    } else if (typeof data === 'string') {
      try {
        const parsed = JSON.parse(data) as { error?: { message?: string } | string };
        if (typeof parsed.error === 'string') apiMessage = parsed.error;
        else if (parsed.error?.message) apiMessage = parsed.error.message;
      } catch {
        apiMessage = data.slice(0, 300);
      }
    } else if (data && typeof data === 'object') {
      const obj = data as { error?: { message?: string } | string; message?: string };
      if (typeof obj.error === 'string') apiMessage = obj.error;
      else if (obj.error?.message) apiMessage = obj.error.message;
      else if (typeof obj.message === 'string') apiMessage = obj.message;
    }

    if (!apiMessage) {
      apiMessage = maybeErr.message || 'Żądanie Google Drive API nie powiodło się.';
    }
    const lowerApi = apiMessage.toLowerCase();
    if (lowerApi.includes('has not been used in project') || lowerApi.includes('is disabled')) {
      apiMessage =
        'Google Drive API nie jest jeszcze włączone w projekcie dysk-googl (707910673363). Włącz API w Google Cloud Console: https://console.developers.google.com/apis/api/drive.googleapis.com/overview?project=707910673363';
    }
    return { status, message: apiMessage };
  }
  return { status: 500, message: 'Nieoczekiwany błąd serwera.' };
}

function isDriveOAuthErrorStatus(status: number, message: string): boolean {
  if (status === 401) return true;
  const lower = message.toLowerCase();
  return (
    lower.includes('invalid credentials') ||
    lower.includes('unauthenticated') ||
    lower.includes('invalid authentication credentials') ||
    lower.includes('login required') ||
    lower.includes('połącz główne konto google drive')
  );
}

function requireDrive(req: Request, res: Response, next: NextFunction) {
  const client = getDriveClient();
  const oauthToken = extractDriveOAuthToken(req);
  if ((!client.drive || !client.auth) && !oauthToken) {
    res.status(401).json({
      error:
        'Połącz główne konto Google Drive w tej sesji, aby przeglądać i edytować udostępnione foldery.',
      code: 'DRIVE_OAUTH_REQUIRED',
    });
    return;
  }
  (req as Request & { drive: drive_v3.Drive | null; driveAuth: GoogleAuthClient | null }).drive =
    client.drive;
  (req as Request & { drive: drive_v3.Drive | null; driveAuth: GoogleAuthClient | null }).driveAuth =
    client.auth;
  next();
}

function getDriveFromReq(req: Request): drive_v3.Drive | null {
  return (req as Request & { drive?: drive_v3.Drive | null }).drive ?? null;
}

function getAuthFromReq(req: Request): GoogleAuthClient | null {
  return (req as Request & { driveAuth?: GoogleAuthClient | null }).driveAuth ?? null;
}

function sanitizeOAuthToken(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 4096 || /[\s\r\n]/.test(trimmed)) {
    return null;
  }
  return trimmed;
}

function extractDriveOAuthToken(req: Request): string | null {
  const raw = req.headers['x-drive-oauth-token'];
  const val = Array.isArray(raw) ? raw[0] : raw;
  return sanitizeOAuthToken(val);
}

function getDriveClientForToken(oauthToken: string): drive_v3.Drive {
  const oauth2Client = new google.auth.OAuth2();
  oauth2Client.setCredentials({ access_token: oauthToken });
  return google.drive({ version: 'v3', auth: oauth2Client });
}

interface DriveCandidate {
  drive: drive_v3.Drive;
  oauthToken: string | null;
}

function getDriveCandidatesForReq(
  req: Request,
  preferredOAuthToken?: string | null
): DriveCandidate[] {
  const candidates: DriveCandidate[] = [];
  const seenTokens = new Set<string>();
  const cleanPreferred = sanitizeOAuthToken(preferredOAuthToken);
  const headerToken = extractDriveOAuthToken(req);

  for (const tok of [cleanPreferred, headerToken]) {
    if (tok && !seenTokens.has(tok)) {
      seenTokens.add(tok);
      candidates.push({ drive: getDriveClientForToken(tok), oauthToken: tok });
    }
  }
  const saDrive = getDriveFromReq(req);
  if (saDrive) {
    candidates.push({ drive: saDrive, oauthToken: null });
  }
  return candidates;
}

async function runDriveReadWithFallback<T>(
  candidates: DriveCandidate[],
  fn: (candidate: DriveCandidate) => Promise<T>
): Promise<{ result: T; candidate: DriveCandidate }> {
  let lastErr: unknown;
  for (let i = 0; i < candidates.length; i++) {
    const candidate = candidates[i];
    try {
      const result = await fn(candidate);
      return { result, candidate };
    } catch (err) {
      lastErr = err;
      const parsed = extractDriveErrorMessage(err);
      const retryable = parsed.status === 401 || parsed.status === 403 || parsed.status === 404;
      if (i < candidates.length - 1 && retryable) {
        continue;
      }
      throw err;
    }
  }
  throw lastErr || new Error('Połącz główne konto Google Drive, aby wykonać tę operację.');
}

async function listDriveFilesPage(
  drive: drive_v3.Drive,
  q: string,
  fields: string,
  pageToken?: string,
  pageSize = 1000
) {
  try {
    return await drive.files.list({
      q,
      fields,
      pageSize,
      pageToken,
      supportsAllDrives: true,
      includeItemsFromAllDrives: true,
      corpora: 'allDrives',
    });
  } catch (err) {
    const parsed = extractDriveErrorMessage(err);
    if (parsed.status === 400) {
      return drive.files.list({
        q,
        fields,
        pageSize,
        pageToken,
        supportsAllDrives: true,
        includeItemsFromAllDrives: true,
      });
    }
    throw err;
  }
}

function getWriteDriveForReq(req: Request): {
  drive: drive_v3.Drive;
  oauthToken: string | null;
} {
  const oauthToken = extractDriveOAuthToken(req);
  if (oauthToken) {
    return { drive: getDriveClientForToken(oauthToken), oauthToken };
  }
  const saDrive = getDriveFromReq(req);
  if (saDrive) {
    return { drive: saDrive, oauthToken: null };
  }
  throw new Error('Połącz główne konto Google Drive, aby wykonać tę operację.');
}

function isSafeInlineMime(mimeType: string): boolean {
  const normalized = mimeType.toLowerCase().split(';')[0].trim();
  if (normalized === 'image/svg+xml') {
    return false;
  }
  if (SAFE_INLINE_MIME_EXACT.has(normalized)) {
    return true;
  }
  return SAFE_INLINE_MIME_PREFIXES.some((prefix) => normalized.startsWith(prefix));
}

function sanitizeFilenameForHeader(name: string): string {
  const ascii = (name || 'plik')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\x20-\x7E]/g, '_')
    .replace(/[\r\n"\\;]/g, '_')
    .trim();
  return ascii || 'plik';
}

function buildContentDisposition(disposition: 'inline' | 'attachment', rawName: string): string {
  const cleanRaw = (rawName || 'plik').replace(/[\r\n]/g, '_');
  const asciiFallback = sanitizeFilenameForHeader(cleanRaw);
  const encodedUtf8 = encodeURIComponent(cleanRaw).replace(
    /['()!*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`
  );
  return `${disposition}; filename="${asciiFallback}"; filename*=UTF-8''${encodedUtf8}`;
}

function formatServerDualDriveZipName(date: Date = new Date()): string {
  const dd = String(date.getDate()).padStart(2, '0');
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const yyyy = String(date.getFullYear());
  const hh = String(date.getHours()).padStart(2, '0');
  const min = String(date.getMinutes()).padStart(2, '0');
  return `Dualdrive_${dd}.${mm}.${yyyy}${hh}:${min}`;
}

async function getFirebasePublicCerts(): Promise<Record<string, string>> {
  const now = Date.now();
  if (cachedFirebaseCerts && now < cachedCertsExpiresAt) {
    return cachedFirebaseCerts;
  }

  const resp = await fetch(FIREBASE_CERTS_URL);
  if (!resp.ok) {
    throw new Error('Nie udało się pobrać certyfikatów Firebase Auth.');
  }

  const cacheControl = resp.headers.get('cache-control') || '';
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
  const maxAgeSeconds = maxAgeMatch ? Number(maxAgeMatch[1]) : 3600;
  const certsText = await resp.text();
  let certs: Record<string, string>;
  try {
    certs = JSON.parse(certsText) as Record<string, string>;
  } catch {
    throw new Error('Nie udało się odczytać certyfikatów Firebase Auth.');
  }
  cachedFirebaseCerts = certs;
  cachedCertsExpiresAt = now + Math.max(60, maxAgeSeconds) * 1000;
  return certs;
}

async function verifyFirebaseIdToken(idToken: string): Promise<AuthenticatedUser> {
  const certs = await getFirebasePublicCerts();
  const ticket = await jwtVerifierClient.verifySignedJwtWithCertsAsync(
    idToken,
    certs,
    FIREBASE_PROJECT_ID,
    [FIREBASE_ISSUER]
  );
  const payload = ticket.getPayload();
  if (!payload?.sub) {
    throw new Error('Token Firebase nie zawiera identyfikatora użytkownika.');
  }
  return {
    uid: payload.sub,
    email: typeof payload.email === 'string' ? payload.email : '',
    name: typeof payload.name === 'string' ? payload.name : undefined,
  };
}

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  if (!cookieHeader) return {};
  const result: Record<string, string> = {};
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    try {
      result[key] = decodeURIComponent(val);
    } catch {
      result[key] = val;
    }
  }
  return result;
}

function signSessionToken(user: AuthenticatedUser): string {
  const payloadObj = {
    uid: user.uid,
    email: user.email,
    name: user.name || '',
    exp: Date.now() + SESSION_TTL_MS,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payloadObj), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', SESSION_SIGNING_KEY)
    .update(payloadB64)
    .digest('base64url');
  return `${payloadB64}.${sig}`;
}

function verifySessionToken(token: string): AuthenticatedUser | null {
  const dotIdx = token.indexOf('.');
  if (dotIdx <= 0) return null;
  const payloadB64 = token.slice(0, dotIdx);
  const sigB64 = token.slice(dotIdx + 1);
  if (!payloadB64 || !sigB64) return null;

  const expectedSig = crypto
    .createHmac('sha256', SESSION_SIGNING_KEY)
    .update(payloadB64)
    .digest('base64url');

  const sigBuf = Buffer.from(sigB64);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }

  try {
    const decoded = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
      uid?: string;
      email?: string;
      name?: string;
      exp?: number;
    };
    if (!decoded.uid || typeof decoded.exp !== 'number' || decoded.exp < Date.now()) {
      return null;
    }
    return {
      uid: decoded.uid,
      email: decoded.email || '',
      name: decoded.name || undefined,
    };
  } catch {
    return null;
  }
}

function isHttpsRequest(req: Request): boolean {
  const forwarded = req.headers['x-forwarded-proto'];
  if (typeof forwarded === 'string' && forwarded.split(',')[0].trim() === 'https') {
    return true;
  }
  const origin = req.headers.origin;
  if (typeof origin === 'string' && origin.startsWith('https://')) {
    return true;
  }
  const referer = req.headers.referer;
  if (typeof referer === 'string' && referer.startsWith('https://')) {
    return true;
  }
  return req.secure;
}

function setSessionCookieHeader(req: Request, res: Response, token: string, maxAgeSeconds: number) {
  const https = isHttpsRequest(req);
  const expiresUtc =
    maxAgeSeconds > 0
      ? new Date(Date.now() + maxAgeSeconds * 1000).toUTCString()
      : 'Thu, 01 Jan 1970 00:00:00 GMT';
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    `Max-Age=${maxAgeSeconds}`,
    `Expires=${expiresUtc}`,
    'HttpOnly',
  ];
  if (https) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function hasValidCsrfGuard(req: Request): boolean {
  if (req.headers['x-requested-with']) {
    return true;
  }
  const origin = req.headers.origin;
  const host = (req.headers['x-forwarded-host'] || req.headers.host) as string | undefined;
  if (!origin || !host) {
    return false;
  }
  try {
    const originHost = new URL(origin).host;
    return originHost === host.split(',')[0].trim();
  } catch {
    return false;
  }
}

async function requireAuth(req: Request, res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    const bearerToken = authHeader.slice(7).trim();
    if (bearerToken) {
      try {
        const user = await verifyFirebaseIdToken(bearerToken);
        (req as Request & { authUser?: AuthenticatedUser }).authUser = user;
        next();
        return;
      } catch {
        res.status(401).json({ error: 'Sesja wygasła lub token jest nieprawidłowy.' });
        return;
      }
    }
  }

  const cookies = parseCookies(req.headers.cookie);
  const sessionToken = cookies[SESSION_COOKIE_NAME];
  if (sessionToken) {
    const user = verifySessionToken(sessionToken);
    if (user) {
      const isMutation = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method.toUpperCase());
      if (isMutation && !hasValidCsrfGuard(req)) {
        res.status(403).json({ error: 'Brak prawidłowego nagłówka pochodzenia żądania.' });
        return;
      }
      (req as Request & { authUser?: AuthenticatedUser }).authUser = user;
      next();
      return;
    }
  }

  res.status(401).json({ error: 'Wymagane zalogowanie.' });
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 150 * 1024 * 1024,
  },
});

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '1mb' }));

  // Create HttpOnly session cookie from verified Firebase Auth ID token
  app.post('/api/auth/session', async (req: Request, res: Response) => {
    if (!hasValidCsrfGuard(req)) {
      res.status(403).json({ error: 'Brak prawidłowego nagłówka pochodzenia żądania.' });
      return;
    }
    const idToken = typeof req.body?.idToken === 'string' ? req.body.idToken.trim() : '';
    if (!idToken) {
      res.status(400).json({ error: 'Brak tokenu logowania Firebase.' });
      return;
    }

    try {
      const user = await verifyFirebaseIdToken(idToken);
      const sessionToken = signSessionToken(user);
      setSessionCookieHeader(req, res, sessionToken, Math.floor(SESSION_TTL_MS / 1000));
      res.json({ authenticated: true, user });
    } catch {
      res.status(401).json({ error: 'Nie udało się zweryfikować tokenu Firebase Auth.' });
    }
  });

  app.post('/api/auth/logout', (req: Request, res: Response) => {
    if (!hasValidCsrfGuard(req)) {
      res.status(403).json({ error: 'Brak prawidłowego nagłówka pochodzenia żądania.' });
      return;
    }
    setSessionCookieHeader(req, res, '', 0);
    res.json({ success: true });
  });

  // Clear HttpOnly session cookie during error / white-screen recovery
  app.post('/api/auth/reset-cookies', (req: Request, res: Response) => {
    const expiredParts = [
      `${SESSION_COOKIE_NAME}=; Path=/; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; SameSite=Lax`,
      `${SESSION_COOKIE_NAME}=; Path=/; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; Secure; SameSite=None; Partitioned`,
    ];
    res.setHeader('Set-Cookie', expiredParts);
    res.json({ reset: true });
  });

  app.get('/api/auth/me', requireAuth, (req: Request, res: Response) => {
    const user = (req as Request & { authUser?: AuthenticatedUser }).authUser;
    res.json({ authenticated: true, user });
  });

  // Protect all Google Drive backend routes behind authenticated user check
  app.use('/api/drive', requireAuth);

  // Health & Google Drive Connection Status (prefers main connected Google account OAuth, or Service Account)
  app.get('/api/drive/status', async (req: Request, res: Response) => {
    const oauthToken = extractDriveOAuthToken(req);
    const { drive: saDrive, clientEmail, projectId, error } = getDriveClient();

    let oauthTokenInvalid = false;
    if (oauthToken) {
      const oauthDrive = getDriveClientForToken(oauthToken);
      try {
        const aboutRes = await oauthDrive.about.get({
          fields:
            'user(displayName,emailAddress),storageQuota(limit,usage,usageInDrive,usageInDriveTrash)',
        });
        res.json({
          configured: true,
          oauthRequired: false,
          clientEmail:
            aboutRes.data.user?.emailAddress || clientEmail || 'Główne konto Google Drive (OAuth)',
          projectId: projectId || FIREBASE_PROJECT_ID,
          error: null,
          quota: aboutRes.data.storageQuota
            ? {
                limit: aboutRes.data.storageQuota.limit ?? null,
                usage: aboutRes.data.storageQuota.usage ?? null,
                usageInDrive: aboutRes.data.storageQuota.usageInDrive ?? null,
                usageInDriveTrash: aboutRes.data.storageQuota.usageInDriveTrash ?? null,
              }
            : null,
          user: aboutRes.data.user
            ? {
                displayName: aboutRes.data.user.displayName ?? null,
                emailAddress: aboutRes.data.user.emailAddress ?? null,
              }
            : null,
        });
        return;
      } catch (err) {
        const parsed = extractDriveErrorMessage(err);
        if (isDriveOAuthErrorStatus(parsed.status, parsed.message)) {
          oauthTokenInvalid = true;
        }
        // Fall through to Service Account or browser-oauth ready status
      }
    }

    if (!saDrive) {
      res.json({
        configured: true,
        mode: 'browser-oauth',
        oauthRequired: !oauthToken || oauthTokenInvalid,
        clientEmail: 'Główne konto Google Drive (OAuth)',
        projectId: FIREBASE_PROJECT_ID,
        error: null,
        quota: null,
        user: null,
      });
      return;
    }

    try {
      const aboutRes = await saDrive.about.get({
        fields: 'user(displayName,emailAddress),storageQuota(limit,usage,usageInDrive,usageInDriveTrash)',
      });
      res.json({
        configured: true,
        clientEmail,
        projectId,
        error: null,
        quota: aboutRes.data.storageQuota
          ? {
              limit: aboutRes.data.storageQuota.limit ?? null,
              usage: aboutRes.data.storageQuota.usage ?? null,
              usageInDrive: aboutRes.data.storageQuota.usageInDrive ?? null,
              usageInDriveTrash: aboutRes.data.storageQuota.usageInDriveTrash ?? null,
            }
          : null,
        user: aboutRes.data.user
          ? {
              displayName: aboutRes.data.user.displayName ?? null,
              emailAddress: aboutRes.data.user.emailAddress ?? null,
            }
          : null,
      });
    } catch (err) {
      const parsed = extractDriveErrorMessage(err);
      res.json({
        configured: false,
        clientEmail,
        projectId,
        error: error || `Błąd uwierzytelniania: ${parsed.message}`,
        quota: null,
        user: null,
      });
    }
  });

  // Auto-detect shared folders and Shared Drives accessible to the main Google account or Service Account
  app.get('/api/drive/roots', requireDrive, async (req: Request, res: Response) => {
    const { drive } = getWriteDriveForReq(req);
    try {
      const [foldersRes, sharedDrivesRes] = await Promise.all([
        drive.files.list({
          q: `mimeType = '${FOLDER_MIME}' and trashed = false`,
          fields:
            'files(id, name, mimeType, modifiedTime, parents, owners(displayName, emailAddress), driveId, capabilities(canAddChildren, canEdit))',
          orderBy: 'modifiedTime desc',
          pageSize: 500,
          supportsAllDrives: true,
          includeItemsFromAllDrives: true,
        }),
        drive.drives
          .list({
            pageSize: 50,
            fields: 'drives(id, name)',
          })
          .catch(() => ({ data: { drives: [] } })),
      ]);

      const folders = foldersRes.data.files || [];
      const sharedDrives = (sharedDrivesRes.data.drives || []).map((sd) => ({
        id: sd.id || '',
        name: sd.name || 'Dysk współdzielony',
        mimeType: FOLDER_MIME,
        driveId: sd.id || '',
        isSharedDrive: true,
        owners: [{ displayName: 'Dysk współdzielony', emailAddress: 'Team Drive' }],
      }));

      const seen = new Set<string>();
      const combined = [...sharedDrives, ...folders].filter((item) => {
        if (!item.id || seen.has(item.id)) return false;
        seen.add(item.id);
        return true;
      });

      res.json({ folders: combined });
    } catch (err) {
      const parsed = extractDriveErrorMessage(err);
      res.status(parsed.status).json({
        error: parsed.message,
        ...(isDriveOAuthErrorStatus(parsed.status, parsed.message)
          ? { code: 'DRIVE_OAUTH_REQUIRED' }
          : {}),
      });
    }
  });

  // Get single folder/file metadata
  app.get('/api/drive/meta/:fileId', requireDrive, async (req: Request, res: Response) => {
    const fileId = req.params.fileId;
    if (!isValidDriveId(fileId)) {
      res.status(400).json({ error: 'Nieprawidłowe ID pliku lub folderu Google Drive.' });
      return;
    }

    const candidates = getDriveCandidatesForReq(req);
    try {
      if (fileId === 'root') {
        res.json({
          file: {
            id: 'root',
            name: 'Mój Dysk',
            mimeType: FOLDER_MIME,
          },
        });
        return;
      }

      const { result: fileRes } = await runDriveReadWithFallback(candidates, ({ drive }) =>
        drive.files.get({
          fileId,
          fields:
            'id, name, mimeType, size, modifiedTime, parents, trashed, owners(displayName, emailAddress), webViewLink, thumbnailLink, driveId, shortcutDetails(targetId, targetMimeType), capabilities(canEdit, canRename, canTrash, canDelete, canAddChildren)',
          supportsAllDrives: true,
        })
      );

      cacheFileMetaList([fileRes.data]);
      res.json({ file: fileRes.data });
    } catch (err) {
      const parsed = extractDriveErrorMessage(err);
      res.status(parsed.status).json({
        error: parsed.message,
        ...(isDriveOAuthErrorStatus(parsed.status, parsed.message)
          ? { code: 'DRIVE_OAUTH_REQUIRED' }
          : {}),
      });
    }
  });

  // List files inside a folder (or search within folder / across drive)
  app.get('/api/drive/files', requireDrive, async (req: Request, res: Response) => {
    const folderId = typeof req.query.folderId === 'string' ? req.query.folderId.trim() : '';
    const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
    const searchScope = req.query.scope === 'everywhere' ? 'everywhere' : 'folder';
    const pageToken = typeof req.query.pageToken === 'string' ? req.query.pageToken : undefined;

    if (!isValidDriveId(folderId) && !(search && searchScope === 'everywhere')) {
      res.status(400).json({ error: 'Wymagane jest prawidłowe ID folderu.' });
      return;
    }

    const candidates = getDriveCandidatesForReq(req);
    try {
      const { result: listRes } = await runDriveReadWithFallback(candidates, async ({ drive }) => {
        let effectiveFolderId = folderId;
        const cachedFolder = folderId ? getCachedFileMeta(folderId) : null;
        if (cachedFolder?.mimeType === SHORTCUT_MIME && cachedFolder.shortcutTargetId) {
          effectiveFolderId = cachedFolder.shortcutTargetId;
        }

        const buildQuery = (fId: string) => {
          const queryParts: string[] = ['trashed = false'];
          if (search) {
            const escaped = escapeDriveQueryString(search);
            queryParts.push(`name contains '${escaped}'`);
            if (searchScope === 'folder' && isValidDriveId(fId)) {
              queryParts.push(`'${fId}' in parents`);
            }
          } else {
            queryParts.push(`'${fId}' in parents`);
          }
          return queryParts.join(' and ');
        };

        let firstAttempt = await listDriveFilesPage(
          drive,
          buildQuery(effectiveFolderId),
          DRIVE_LIST_FIELDS,
          pageToken,
          1000
        );

        // If queried folderId is a Google Drive Shortcut, resolve targetId transparently
        if (
          !pageToken &&
          !search &&
          isValidDriveId(effectiveFolderId) &&
          effectiveFolderId !== 'root' &&
          (firstAttempt.data.files || []).length === 0
        ) {
          const metaRes = await drive.files
            .get({
              fileId: effectiveFolderId,
              fields: 'id, mimeType, shortcutDetails(targetId, targetMimeType)',
              supportsAllDrives: true,
            })
            .catch(() => null);
          const targetId = metaRes?.data?.shortcutDetails?.targetId;
          if (
            metaRes?.data?.mimeType === SHORTCUT_MIME &&
            targetId &&
            isValidDriveId(targetId)
          ) {
            cacheFileMetaList([metaRes.data]);
            firstAttempt = await listDriveFilesPage(
              drive,
              buildQuery(targetId),
              DRIVE_LIST_FIELDS,
              undefined,
              1000
            );
          }
        }
        return firstAttempt;
      });

      const listed = (listRes.data.files || []).filter((f) => {
        if (isHiddenCollectionStorageFolderServer(f.name)) {
          if (f.id) hiddenStorageFolderIds.add(f.id);
          return false;
        }
        return true;
      });
      cacheFileMetaList(listRes.data.files || []);

      res.json({
        files: listed,
        nextPageToken: listRes.data.nextPageToken || null,
      });
    } catch (err) {
      const parsed = extractDriveErrorMessage(err);
      res.status(parsed.status).json({
        error: parsed.message,
        ...(isDriveOAuthErrorStatus(parsed.status, parsed.message)
          ? { code: 'DRIVE_OAUTH_REQUIRED' }
          : {}),
      });
    }
  });

  // Global Search across all files accessible to the main Google account or Service Account
  app.get('/api/drive/search-global', requireDrive, async (req: Request, res: Response) => {
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    if (!q) {
      res.json({ files: [] });
      return;
    }

    const candidates = getDriveCandidatesForReq(req);
    try {
      const escaped = escapeDriveQueryString(q);
      const { result: listRes } = await runDriveReadWithFallback(candidates, ({ drive }) =>
        drive.files.list({
          q: `name contains '${escaped}' and trashed = false`,
          fields:
            'files(id, name, mimeType, size, modifiedTime, parents, owners(displayName, emailAddress), webViewLink, thumbnailLink, driveId, shortcutDetails(targetId, targetMimeType), capabilities(canEdit, canRename, canTrash, canDelete))',
          orderBy: 'modifiedTime desc',
          pageSize: 500,
          supportsAllDrives: true,
          includeItemsFromAllDrives: true,
        })
      );

      const rawListed = listRes.data.files || [];
      cacheFileMetaList(rawListed);
      const listed = rawListed.filter((f) => {
        if (isHiddenCollectionStorageFolderServer(f.name)) {
          if (f.id) hiddenStorageFolderIds.add(f.id);
          return false;
        }
        if (f.id && serverIsolatedItemIds.has(f.id)) return false;
        if (f.parents?.some((p) => hiddenStorageFolderIds.has(p))) return false;
        return true;
      });
      res.json({ files: listed });
    } catch (err) {
      const parsed = extractDriveErrorMessage(err);
      res.status(parsed.status).json({
        error: parsed.message,
        ...(isDriveOAuthErrorStatus(parsed.status, parsed.message)
          ? { code: 'DRIVE_OAUTH_REQUIRED' }
          : {}),
      });
    }
  });

  // Verify starred files and relocate any moved/trashed items to their active Drive copy
  app.post('/api/drive/verify-starred', requireDrive, async (req: Request, res: Response) => {
    const rawItems: unknown[] = Array.isArray(req.body?.items) ? req.body.items : [];
    const itemsToCheck = rawItems
      .filter(
        (it: unknown): it is { id: string; name?: string; mimeType?: string; size?: string } =>
          Boolean(it && typeof it === 'object' && typeof (it as { id?: unknown }).id === 'string')
      )
      .slice(0, 100);

    if (itemsToCheck.length === 0) {
      res.json({ results: [] });
      return;
    }

    const candidates = getDriveCandidatesForReq(req);
    const metaFields =
      'id, name, mimeType, size, modifiedTime, parents, trashed, owners(displayName, emailAddress), webViewLink, thumbnailLink, shortcutDetails(targetId, targetMimeType), capabilities(canEdit, canRename, canTrash, canDelete, canAddChildren)';
    const searchFields =
      'files(id, name, mimeType, size, modifiedTime, parents, trashed, owners(displayName, emailAddress), webViewLink, thumbnailLink, shortcutDetails(targetId, targetMimeType), capabilities(canEdit, canRename, canTrash, canDelete, canAddChildren))';

    const tryFindRelocatedCopy = async (item: {
      id: string;
      name?: string;
      mimeType?: string;
      size?: string;
    }): Promise<drive_v3.Schema$File | null> => {
      const targetName = (item.name || '').trim();
      if (!targetName) return null;
      const escaped = escapeDriveQueryString(targetName);
      const isItemFolder = item.mimeType === FOLDER_MIME;
      const queryParts = [`name = '${escaped}'`, 'trashed = false'];
      if (isItemFolder) {
        queryParts.push(`mimeType = '${FOLDER_MIME}'`);
      }

      try {
        const { result: searchRes } = await runDriveReadWithFallback(candidates, ({ drive }) =>
          drive.files.list({
            q: queryParts.join(' and '),
            fields: searchFields,
            orderBy: 'modifiedTime desc',
            pageSize: 25,
            supportsAllDrives: true,
            includeItemsFromAllDrives: true,
          })
        );

        const matches = (searchRes.data.files || []).filter((f) => {
          if (!f.id || f.id === item.id || f.trashed) return false;
          if (isHiddenCollectionStorageFolderServer(f.name)) return false;
          if (serverIsolatedItemIds.has(f.id)) return false;
          if (f.parents?.some((p) => hiddenStorageFolderIds.has(p))) return false;
          return true;
        });

        if (matches.length === 0) return null;

        const targetSize = Number(item.size);
        if (!isItemFolder && Number.isFinite(targetSize) && targetSize > 0) {
          const exactSizeAndMime = matches.filter(
            (f) => f.mimeType === item.mimeType && Number(f.size) === targetSize
          );
          if (exactSizeAndMime.length > 0) return exactSizeAndMime[0];

          const exactSizeOnly = matches.filter((f) => Number(f.size) === targetSize);
          if (exactSizeOnly.length > 0) return exactSizeOnly[0];

          // When size was recorded, only allow fallback if mimeType matches and there is a single candidate
          const sameMimeMatches = matches.filter((f) => f.mimeType === item.mimeType);
          return sameMimeMatches.length === 1 ? sameMimeMatches[0] : null;
        }

        const sameMime = item.mimeType
          ? matches.filter((f) => f.mimeType === item.mimeType)
          : matches;
        if (sameMime.length === 1) return sameMime[0];
        if (sameMime.length > 1) return sameMime[0];
        return matches.length === 1 ? matches[0] : null;
      } catch {
        return null;
      }
    };

    type VerifyResult = {
      oldId: string;
      status: 'ok' | 'relocated' | 'missing' | 'unverified';
      file?: drive_v3.Schema$File;
    };

    const results: VerifyResult[] = new Array(itemsToCheck.length);
    let cursor = 0;
    const workerCount = Math.min(4, itemsToCheck.length);

    await Promise.all(
      Array.from({ length: workerCount }, async () => {
        while (cursor < itemsToCheck.length) {
          const idx = cursor;
          cursor += 1;
          const item = itemsToCheck[idx];
          if (!isValidDriveId(item.id)) {
            results[idx] = { oldId: item.id, status: 'missing' };
            continue;
          }
          try {
            const { result: metaRes } = await runDriveReadWithFallback(candidates, ({ drive }) =>
              drive.files.get({
                fileId: item.id,
                fields: metaFields,
                supportsAllDrives: true,
              })
            );
            const liveFile = metaRes.data;
            if (liveFile && !liveFile.trashed) {
              cacheFileMetaList([liveFile]);
              results[idx] = { oldId: item.id, status: 'ok', file: liveFile };
              continue;
            }
            const relocated = await tryFindRelocatedCopy(item);
            if (relocated) {
              cacheFileMetaList([relocated]);
              results[idx] = { oldId: item.id, status: 'relocated', file: relocated };
            } else {
              results[idx] = { oldId: item.id, status: 'missing' };
            }
          } catch (err) {
            const parsed = extractDriveErrorMessage(err);
            if (parsed.status === 404) {
              const relocated = await tryFindRelocatedCopy(item);
              if (relocated) {
                cacheFileMetaList([relocated]);
                results[idx] = { oldId: item.id, status: 'relocated', file: relocated };
              } else {
                results[idx] = { oldId: item.id, status: 'missing' };
              }
            } else if (isDriveOAuthErrorStatus(parsed.status, parsed.message)) {
              results[idx] = { oldId: item.id, status: 'unverified' };
            } else {
              results[idx] = { oldId: item.id, status: 'unverified' };
            }
          }
        }
      })
    );

    res.json({ results });
  });

  // Thumbnail proxy for Grid View & fast crisp Preview Stage 1
  app.get('/api/drive/thumbnail/:fileId', requireDrive, async (req: Request, res: Response) => {
    const fileId = req.params.fileId;
    if (!isValidDriveId(fileId) || fileId === 'root') {
      res.status(400).end();
      return;
    }

    const rawSize = typeof req.query.size === 'string' ? Number(req.query.size) : 480;
    const requestedSize = Number.isFinite(rawSize) ? Math.max(120, Math.min(2400, rawSize)) : 480;
    const authUserUid = (req as Request & { authUser?: AuthenticatedUser }).authUser?.uid || 'anon';
    const cacheKey = `${authUserUid}:${fileId}:${requestedSize}`;

    const cachedThumb = getCachedThumbBuffer(cacheKey);
    if (cachedThumb) {
      res.setHeader('Content-Type', cachedThumb.contentType);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, max-age=3600');
      res.send(cachedThumb.buffer);
      return;
    }

    const candidates = getDriveCandidatesForReq(req);
    const saAuth = getAuthFromReq(req);

    try {
      const result = await runDriveReadWithFallback(candidates, async ({ drive, oauthToken }) => {
        const cached = getCachedFileMeta(fileId);
        let targetId =
          cached?.mimeType === SHORTCUT_MIME &&
          cached.shortcutTargetId &&
          isValidDriveId(cached.shortcutTargetId)
            ? cached.shortcutTargetId
            : fileId;
        let thumbUrl = targetId === fileId ? cached?.thumbnailLink : getCachedFileMeta(targetId)?.thumbnailLink;
        let mimeType = (targetId === fileId ? cached?.mimeType : getCachedFileMeta(targetId)?.mimeType) || '';
        let fileName = (targetId === fileId ? cached?.name : getCachedFileMeta(targetId)?.name) || '';
        let fetchedFresh = false;

        const refreshMeta = async () => {
          if (fetchedFresh) return;
          fetchedFresh = true;
          const metaRes = await drive.files.get({
            fileId: targetId,
            fields: 'id, name, mimeType, thumbnailLink, shortcutDetails(targetId, targetMimeType)',
            supportsAllDrives: true,
          });
          if (
            metaRes.data.mimeType === SHORTCUT_MIME &&
            metaRes.data.shortcutDetails?.targetId &&
            isValidDriveId(metaRes.data.shortcutDetails.targetId)
          ) {
            cacheFileMetaList([metaRes.data]);
            targetId = metaRes.data.shortcutDetails.targetId;
            const targetMetaRes = await drive.files.get({
              fileId: targetId,
              fields: 'id, name, mimeType, thumbnailLink',
              supportsAllDrives: true,
            });
            thumbUrl = targetMetaRes.data.thumbnailLink || undefined;
            mimeType = targetMetaRes.data.mimeType || mimeType;
            fileName = targetMetaRes.data.name || fileName;
            cacheFileMetaList([targetMetaRes.data]);
            return;
          }
          thumbUrl = metaRes.data.thumbnailLink || undefined;
          mimeType = metaRes.data.mimeType || mimeType;
          fileName = metaRes.data.name || fileName;
          cacheFileMetaList([metaRes.data]);
        };

        if (!cached || !thumbUrl || mimeType === SHORTCUT_MIME) {
          await refreshMeta();
        }

        const tryFetchThumbnail = async (
          candidateUrl: string
        ): Promise<{ buffer: Buffer; contentType: string } | null> => {
          if (!isTrustedGoogleThumbnailUrl(candidateUrl)) return null;
          const sizedUrl = resizeGoogleThumbnailUrl(candidateUrl, requestedSize);
          const token = oauthToken || (saAuth ? await getCachedGoogleAccessToken(saAuth) : null);
          const headers: Record<string, string> = {};
          if (token) {
            headers['Authorization'] = `Bearer ${token}`;
          }

          const thumbResp = await fetch(sizedUrl, { headers });
          if (!thumbResp.ok) return null;
          const contentType = thumbResp.headers.get('content-type') || 'image/jpeg';
          if (!contentType.startsWith('image/') || contentType === 'image/svg+xml') {
            return null;
          }
          const arrBuf = await thumbResp.arrayBuffer();
          return { buffer: Buffer.from(arrBuf), contentType };
        };

        if (thumbUrl) {
          const hit = await tryFetchThumbnail(thumbUrl);
          if (hit) {
            return { kind: 'buffer' as const, ...hit };
          }
          if (!fetchedFresh) {
            const prevThumb = thumbUrl;
            await refreshMeta();
            if (thumbUrl && thumbUrl !== prevThumb) {
              const hitRetry = await tryFetchThumbnail(thumbUrl);
              if (hitRetry) {
                return { kind: 'buffer' as const, ...hitRetry };
              }
            }
          }
        }

        const lowerMime = mimeType.toLowerCase();
        const lowerName = fileName.toLowerCase();
        const isRawUnrenderable =
          lowerMime.includes('heic') ||
          lowerMime.includes('heif') ||
          lowerName.endsWith('.heic') ||
          lowerName.endsWith('.heif') ||
          lowerName.endsWith('.hif');
        if (mimeType.startsWith('image/') && mimeType !== 'image/svg+xml' && !isRawUnrenderable) {
          const mediaRes = await drive.files.get(
            { fileId: targetId, alt: 'media', supportsAllDrives: true },
            { responseType: 'stream' }
          );
          return {
            kind: 'stream' as const,
            stream: mediaRes.data as unknown as Readable,
            contentType: mimeType,
          };
        }

        const notFoundErr = new Error('Brak miniatury') as Error & { status?: number };
        notFoundErr.status = 404;
        throw notFoundErr;
      });

      if (result.result.kind === 'buffer') {
        setCachedThumbBuffer(cacheKey, result.result.buffer, result.result.contentType);
        res.setHeader('Content-Type', result.result.contentType);
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'private, max-age=3600');
        res.send(result.result.buffer);
        return;
      }

      res.setHeader('Content-Type', result.result.contentType);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, max-age=1800');
      result.result.stream.pipe(res);
    } catch {
      if (!res.headersSent) {
        res.status(404).end();
      }
    }
  });

  async function computeFolderStats(drive: drive_v3.Drive, rootFolderIds: string | string[]) {
    const roots = Array.from(
      new Set((Array.isArray(rootFolderIds) ? rootFolderIds : [rootFolderIds]).filter(isValidDriveId))
    );
    const primaryFolderId = roots[0] || 'root';

    let folderName = 'Mój Dysk konta usługi';
    let parentId = '';
    let ownerEmail = '';
    let canUpload = true;
    let isSharedDrive = false;

    if (primaryFolderId !== 'root') {
      const metaRes = await drive.files.get({
        fileId: primaryFolderId,
        fields:
          'id, name, mimeType, parents, owners(displayName, emailAddress), driveId, capabilities(canAddChildren, canEdit)',
        supportsAllDrives: true,
      });
      const meta = metaRes.data;
      folderName = meta.name || 'Folder';
      parentId = meta.parents?.[0] || '';
      ownerEmail = meta.owners?.[0]?.emailAddress || meta.owners?.[0]?.displayName || '';
      isSharedDrive = Boolean(meta.driveId);
      if (meta.capabilities) {
        canUpload = Boolean(meta.capabilities.canAddChildren ?? meta.capabilities.canEdit ?? true);
      }
    }

    const queue: string[] = [...roots];
    const visited = new Set<string>(roots);
    const seenFiles = new Set<string>();
    let fileCount = 0;
    let folderCount = 0;
    let totalBytes = 0;
    let truncated = false;
    const MAX_FOLDERS = 160;
    const MAX_ITEMS = 3500;

    while (queue.length > 0 && visited.size <= MAX_FOLDERS && fileCount + folderCount < MAX_ITEMS) {
      const currentId = queue.shift()!;
      let pageToken: string | undefined = undefined;

      do {
        const listRes: {
          data: {
            nextPageToken?: string | null;
            files?: Array<{
              id?: string | null;
              mimeType?: string | null;
              size?: string | null;
              shortcutDetails?: { targetId?: string | null; targetMimeType?: string | null } | null;
            }>;
          };
        } = await listDriveFilesPage(
          drive,
          `'${currentId}' in parents and trashed = false`,
          'nextPageToken, files(id, mimeType, size, shortcutDetails(targetId, targetMimeType))',
          pageToken,
          1000
        );

        const items = listRes.data.files || [];
        for (const item of items) {
          if (!item.id) continue;
          const effMime =
            item.mimeType === SHORTCUT_MIME && item.shortcutDetails?.targetMimeType
              ? item.shortcutDetails.targetMimeType
              : item.mimeType;
          const effId =
            item.mimeType === SHORTCUT_MIME && item.shortcutDetails?.targetId
              ? item.shortcutDetails.targetId
              : item.id;
          if (effMime === FOLDER_MIME && isValidDriveId(effId)) {
            if (!visited.has(effId)) {
              folderCount += 1;
              if (visited.size < MAX_FOLDERS) {
                visited.add(effId);
                queue.push(effId);
              } else {
                truncated = true;
              }
            }
          } else if (!seenFiles.has(item.id)) {
            seenFiles.add(item.id);
            fileCount += 1;
            const n = Number(item.size);
            if (Number.isFinite(n) && n > 0) {
              totalBytes += n;
            }
          }
          if (fileCount + folderCount >= MAX_ITEMS) {
            truncated = true;
            break;
          }
        }

        pageToken = listRes.data.nextPageToken || undefined;
      } while (pageToken && fileCount + folderCount < MAX_ITEMS);
    }

    return {
      id: primaryFolderId,
      name: folderName,
      parentId,
      ownerEmail,
      fileCount,
      folderCount,
      totalBytes,
      canUpload,
      isSharedDrive,
      truncated,
    };
  }

  // Merge top-level files/folders (or search results) across multiple configured Drive accounts
  app.post('/api/drive/files-merged', requireDrive, async (req: Request, res: Response) => {
    const rawAccounts: unknown[] = Array.isArray(req.body?.accounts) ? req.body.accounts : [];
    const search = typeof req.body?.search === 'string' ? req.body.search.trim() : '';

    interface MergedAccountInput {
      id: string;
      name?: string;
      email?: string;
      folderId: string;
      additionalFolderIds?: string[];
      oauthToken?: string;
    }

    const validAccounts: MergedAccountInput[] = rawAccounts
      .filter((a: unknown): a is MergedAccountInput =>
        Boolean(
          a &&
            typeof a === 'object' &&
            typeof (a as { id?: unknown }).id === 'string' &&
            isValidDriveId((a as { folderId?: unknown }).folderId)
        )
      )
      .slice(0, 30);

    if (validAccounts.length === 0) {
      res.json({ files: [] });
      return;
    }

    try {
      const folderQueries: Array<{ acc: MergedAccountInput; fId: string }> = [];
      for (const acc of validAccounts) {
        const extra = Array.isArray(acc.additionalFolderIds)
          ? acc.additionalFolderIds.filter(isValidDriveId)
          : [];
        const uniqueFolderIds = Array.from(new Set([acc.folderId, ...extra]));
        for (const fId of uniqueFolderIds) {
          folderQueries.push({ acc, fId });
        }
      }

      let firstError: unknown = null;
      let successCount = 0;
      const accountErrors: Record<string, { status: number; code?: string; error: string }> = {};

      const results = await Promise.all(
        folderQueries.map(async ({ acc, fId }) => {
          const candidates = getDriveCandidatesForReq(req, acc.oauthToken);
          try {
            const { result: folderFiles } = await runDriveReadWithFallback(
              candidates,
              async ({ drive }) => {
                let targetFolderId = fId;
                const cachedMeta = getCachedFileMeta(fId);
                if (
                  cachedMeta?.mimeType === SHORTCUT_MIME &&
                  cachedMeta.shortcutTargetId &&
                  isValidDriveId(cachedMeta.shortcutTargetId)
                ) {
                  targetFolderId = cachedMeta.shortcutTargetId;
                }

                const fetchAllPages = async (parentIdToQuery: string) => {
                  const collected: drive_v3.Schema$File[] = [];
                  let pageToken: string | undefined;
                  let pageCount = 0;
                  const queryParts = ['trashed = false', `'${parentIdToQuery}' in parents`];
                  if (search) {
                    queryParts.push(`name contains '${escapeDriveQueryString(search)}'`);
                  }
                  const query = queryParts.join(' and ');

                  do {
                    const listRes = await listDriveFilesPage(
                      drive,
                      query,
                      DRIVE_LIST_FIELDS,
                      pageToken,
                      1000
                    );
                    const batch = listRes.data.files || [];
                    collected.push(...batch);
                    pageToken = listRes.data.nextPageToken || undefined;
                    pageCount += 1;
                  } while (pageToken && pageCount < 100);
                  return collected;
                };

                let collected = await fetchAllPages(targetFolderId);
                if (!search && targetFolderId !== 'root' && collected.length === 0) {
                  const metaRes = await drive.files
                    .get({
                      fileId: targetFolderId,
                      fields: 'id, mimeType, shortcutDetails(targetId, targetMimeType)',
                      supportsAllDrives: true,
                    })
                    .catch(() => null);
                  const shortcutTarget = metaRes?.data?.shortcutDetails?.targetId;
                  if (
                    metaRes?.data?.mimeType === SHORTCUT_MIME &&
                    shortcutTarget &&
                    isValidDriveId(shortcutTarget)
                  ) {
                    cacheFileMetaList([metaRes.data]);
                    collected = await fetchAllPages(shortcutTarget);
                  }
                }
                return collected;
              }
            );

            successCount += 1;
            cacheFileMetaList(folderFiles);
            return folderFiles.map((f) => ({
              ...f,
              sourceAccountId: acc.id,
              sourceAccountName: acc.name || 'Konto',
              sourceAccountEmail: acc.email || '',
            }));
          } catch (err) {
            if (!firstError) firstError = err;
            const parsedAccErr = extractDriveErrorMessage(err);
            const hasReadCandidate = candidates.length > 0;
            const needsOAuthForAcc =
              isDriveOAuthErrorStatus(parsedAccErr.status, parsedAccErr.message) ||
              (!hasReadCandidate && (parsedAccErr.status === 403 || parsedAccErr.status === 404));
            if (!accountErrors[acc.id]) {
              accountErrors[acc.id] = {
                status: parsedAccErr.status,
                ...(needsOAuthForAcc ? { code: 'DRIVE_OAUTH_REQUIRED' } : {}),
                error: parsedAccErr.message,
              };
            }
            return [];
          }
        })
      );

      if (folderQueries.length > 0 && successCount === 0 && firstError) {
        const parsed = extractDriveErrorMessage(firstError);
        const anyOAuth = Object.values(accountErrors).some(
          (entry) => entry.code === 'DRIVE_OAUTH_REQUIRED'
        );
        res.status(parsed.status).json({
          error: parsed.message,
          ...(isDriveOAuthErrorStatus(parsed.status, parsed.message) || anyOAuth
            ? { code: 'DRIVE_OAUTH_REQUIRED' }
            : {}),
          accountErrors,
        });
        return;
      }

      const seen = new Set<string>();
      const merged = results
        .flat()
        .filter((item) => {
          if (!item.id) return false;
          if (isHiddenCollectionStorageFolderServer(item.name)) {
            hiddenStorageFolderIds.add(item.id);
            return false;
          }
          if (serverIsolatedItemIds.has(item.id)) return false;
          if (item.parents?.some((p) => hiddenStorageFolderIds.has(p))) return false;
          if (seen.has(item.id)) return false;
          seen.add(item.id);
          return true;
        })
        .sort((a, b) => {
          const aEffMime =
            a.mimeType === SHORTCUT_MIME && a.shortcutDetails?.targetMimeType
              ? a.shortcutDetails.targetMimeType
              : a.mimeType;
          const bEffMime =
            b.mimeType === SHORTCUT_MIME && b.shortcutDetails?.targetMimeType
              ? b.shortcutDetails.targetMimeType
              : b.mimeType;
          const aFolder = aEffMime === FOLDER_MIME ? 0 : 1;
          const bFolder = bEffMime === FOLDER_MIME ? 0 : 1;
          if (aFolder !== bFolder) return aFolder - bFolder;
          return (a.name || '').localeCompare(b.name || '', 'pl', { sensitivity: 'base' });
        });

      res.json({
        files: merged,
        ...(Object.keys(accountErrors).length > 0 ? { accountErrors } : {}),
      });
    } catch (err) {
      const parsed = extractDriveErrorMessage(err);
      res.status(parsed.status).json({
        error: parsed.message,
        ...(isDriveOAuthErrorStatus(parsed.status, parsed.message)
          ? { code: 'DRIVE_OAUTH_REQUIRED' }
          : {}),
      });
    }
  });

  // Compute used and free storage across multiple accounts in parallel (summing linked folders once per account)
  app.post('/api/drive/accounts-storage', requireDrive, async (req: Request, res: Response) => {
    const rawAccounts: unknown[] = Array.isArray(req.body?.accounts) ? req.body.accounts : [];
    interface StorageAccountInput {
      id: string;
      folderId: string;
      additionalFolderIds?: string[];
      quotaLimitGb?: number;
      extraUsedGb?: number;
      bufferGb?: number;
      oauthToken?: string;
    }

    const validAccounts: StorageAccountInput[] = rawAccounts
      .filter((a: unknown): a is StorageAccountInput =>
        Boolean(
          a &&
            typeof a === 'object' &&
            typeof (a as { id?: unknown }).id === 'string' &&
            isValidDriveId((a as { folderId?: unknown }).folderId)
        )
      )
      .slice(0, 30);

    const items = await Promise.all(
      validAccounts.map(async (acc) => {
        const limitGb =
          typeof acc.quotaLimitGb === 'number' && Number.isFinite(acc.quotaLimitGb) && acc.quotaLimitGb > 0
            ? acc.quotaLimitGb
            : 15;
        const limitBytes = Math.round(limitGb * 1024 * 1024 * 1024);
        const extraGb =
          typeof acc.extraUsedGb === 'number' && Number.isFinite(acc.extraUsedGb) && acc.extraUsedGb > 0
            ? acc.extraUsedGb
            : 0;
        const extraBytes = Math.round(extraGb * 1024 * 1024 * 1024);
        const bufferGb =
          typeof acc.bufferGb === 'number' && Number.isFinite(acc.bufferGb) && acc.bufferGb > 0
            ? acc.bufferGb
            : 0;
        const bufferBytes = Math.round(bufferGb * 1024 * 1024 * 1024);
        const extraFolderIds = Array.isArray(acc.additionalFolderIds)
          ? acc.additionalFolderIds.filter(isValidDriveId)
          : [];
        const allRootIds = [acc.folderId, ...extraFolderIds];
        const candidates = getDriveCandidatesForReq(req, acc.oauthToken);

        try {
          const { result: stats } = await runDriveReadWithFallback(candidates, ({ drive }) =>
            computeFolderStats(drive, allRootIds)
          );
          const totalUsed = stats.totalBytes + extraBytes;
          return {
            accountId: acc.id,
            folderId: acc.folderId,
            folderBytes: stats.totalBytes,
            usedBytes: totalUsed,
            bufferBytes,
            limitBytes,
            freeBytes: Math.max(0, limitBytes - totalUsed - bufferBytes),
            fileCount: stats.fileCount,
            folderCount: stats.folderCount,
            canUpload: stats.canUpload,
          };
        } catch (err) {
          const parsed = extractDriveErrorMessage(err);
          return {
            accountId: acc.id,
            folderId: acc.folderId,
            folderBytes: 0,
            usedBytes: extraBytes,
            bufferBytes,
            limitBytes,
            freeBytes: Math.max(0, limitBytes - extraBytes - bufferBytes),
            fileCount: 0,
            folderCount: 0,
            canUpload: true,
            error: parsed.message,
          };
        }
      })
    );

    res.json({ storage: items });
  });

  // Calculate recursive folder size, item counts, and upload capability
  app.get('/api/drive/folder-stats/:folderId', requireDrive, async (req: Request, res: Response) => {
    const folderId = req.params.folderId;
    if (!isValidDriveId(folderId)) {
      res.status(400).json({ error: 'Nieprawidłowe ID folderu Google Drive.' });
      return;
    }

    const candidates = getDriveCandidatesForReq(req);
    try {
      const { result: stats } = await runDriveReadWithFallback(candidates, ({ drive }) =>
        computeFolderStats(drive, folderId)
      );
      res.json(stats);
    } catch (err) {
      const parsed = extractDriveErrorMessage(err);
      res.status(parsed.status).json({ error: parsed.message });
    }
  });

  // Create new folder
  app.post('/api/drive/folder', requireDrive, async (req: Request, res: Response) => {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const parentId = typeof req.body?.parentId === 'string' ? req.body.parentId.trim() : '';

    if (!name || name.length > 255) {
      res.status(400).json({ error: 'Nazwa folderu musi mieć od 1 do 255 znaków.' });
      return;
    }
    if (!isValidDriveId(parentId)) {
      res.status(400).json({ error: 'Wymagane jest prawidłowe ID folderu nadrzędnego.' });
      return;
    }

    const serviceDrive = getDriveFromReq(req);
    const { drive: writeDrive, oauthToken } = getWriteDriveForReq(req);
    const runCreate = (d: drive_v3.Drive) =>
      d.files.create({
        requestBody: {
          name,
          mimeType: FOLDER_MIME,
          parents: [parentId],
        },
        fields:
          'id, name, mimeType, size, modifiedTime, parents, owners(displayName, emailAddress), capabilities(canEdit, canRename, canTrash, canDelete, canAddChildren)',
        supportsAllDrives: true,
      });

    try {
      let createRes;
      try {
        createRes = await runCreate(writeDrive);
      } catch (err) {
        if (oauthToken && serviceDrive) {
          createRes = await runCreate(serviceDrive);
        } else {
          throw err;
        }
      }

      res.status(201).json({ file: createRes.data });
    } catch (err) {
      const parsed = extractDriveErrorMessage(err);
      const isAuthOrQuotaErr =
        parsed.status === 401 || isQuotaErrorMessage(parsed.message);
      res.status(parsed.status).json({
        error: parsed.message,
        ...(isAuthOrQuotaErr ? { code: 'DRIVE_OAUTH_REQUIRED' } : {}),
      });
    }
  });

  // Rename file or folder
  app.patch('/api/drive/files/:fileId', requireDrive, async (req: Request, res: Response) => {
    const fileId = req.params.fileId;
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';

    if (!isValidDriveId(fileId) || fileId === 'root') {
      res.status(400).json({ error: 'Nieprawidłowe ID elementu.' });
      return;
    }
    if (!name || name.length > 255) {
      res.status(400).json({ error: 'Nazwa musi mieć od 1 do 255 znaków.' });
      return;
    }

    const serviceDrive = getDriveFromReq(req);
    const { drive: writeDrive, oauthToken } = getWriteDriveForReq(req);
    const runRename = (d: drive_v3.Drive) =>
      d.files.update({
        fileId,
        requestBody: { name },
        fields:
          'id, name, mimeType, size, modifiedTime, parents, owners(displayName, emailAddress), capabilities(canEdit, canRename, canTrash, canDelete, canAddChildren)',
        supportsAllDrives: true,
      });

    try {
      let updateRes;
      try {
        updateRes = await runRename(writeDrive);
      } catch (err) {
        if (oauthToken && serviceDrive) {
          updateRes = await runRename(serviceDrive);
        } else {
          throw err;
        }
      }

      res.json({ file: updateRes.data });
    } catch (err) {
      const parsed = extractDriveErrorMessage(err);
      res.status(parsed.status).json({ error: parsed.message });
    }
  });

  // Delete (move to trash, with removeParents fallback if SA/editor cannot trash user-owned item)
  app.delete('/api/drive/files/:fileId', requireDrive, async (req: Request, res: Response) => {
    const fileId = req.params.fileId;
    const parentId = typeof req.query.parentId === 'string' ? req.query.parentId.trim() : '';

    if (!isValidDriveId(fileId) || fileId === 'root') {
      res.status(400).json({ error: 'Nieprawidłowe ID elementu.' });
      return;
    }

    const serviceDrive = getDriveFromReq(req);
    const { drive: writeDrive, oauthToken } = getWriteDriveForReq(req);
    const tryTrash = async (d: drive_v3.Drive) => {
      await d.files.update({
        fileId,
        requestBody: { trashed: true },
        supportsAllDrives: true,
      });
    };

    try {
      try {
        await tryTrash(writeDrive);
      } catch (err) {
        if (oauthToken && serviceDrive) {
          await tryTrash(serviceDrive);
        } else {
          throw err;
        }
      }
      res.json({ success: true, method: 'trashed' });
    } catch (err) {
      const parsed = extractDriveErrorMessage(err);
      if (parsed.status === 403 && isValidDriveId(parentId) && parentId !== 'root') {
        try {
          await writeDrive.files.update({
            fileId,
            removeParents: parentId,
            supportsAllDrives: true,
          });
          res.json({ success: true, method: 'unlinked' });
          return;
        } catch (fallbackErr) {
          const fallbackParsed = extractDriveErrorMessage(fallbackErr);
          res.status(fallbackParsed.status).json({ error: fallbackParsed.message });
          return;
        }
      }
      res.status(parsed.status).json({ error: parsed.message });
    }
  });

  // Resolve real Drive parent path segments relative to configured root folder ID(s)
  app.get('/api/drive/folder-path/:folderId', requireDrive, async (req: Request, res: Response) => {
    const folderId = (req.params.folderId || '').trim();
    if (!isValidDriveId(folderId) || folderId === 'root') {
      res.status(400).json({ error: 'Nieprawidłowe ID folderu.' });
      return;
    }

    const rawRootIds = typeof req.query.rootIds === 'string' ? req.query.rootIds : '';
    const stopRootIds = new Set(
      rawRootIds
        .split(',')
        .map((id) => id.trim())
        .filter((id) => isValidDriveId(id) && id !== 'root')
    );

    const candidates = getDriveCandidatesForReq(req);
    try {
      const { result } = await runDriveReadWithFallback(candidates, async ({ drive }) => {
        const readNode = async (id: string) => {
          const metaRes = await drive.files.get({
            fileId: id,
            fields: 'id, name, parents',
            supportsAllDrives: true,
          });
          cacheFileMetaList([metaRes.data]);
          return {
            id: metaRes.data.id || id,
            name: metaRes.data.name || 'Folder',
            parents: metaRes.data.parents || [],
          };
        };

        const targetNode = await readNode(folderId);
        const chain: Array<{ id: string; name: string }> = [];
        const visited = new Set<string>([targetNode.id]);
        let cursorParentId = targetNode.parents[0] || '';
        let depth = 0;

        while (cursorParentId && depth < 16 && !visited.has(cursorParentId)) {
          if (stopRootIds.has(cursorParentId) || cursorParentId === 'root') {
            break;
          }
          visited.add(cursorParentId);
          try {
            const parentNode = await readNode(cursorParentId);
            if (!parentNode.parents || parentNode.parents.length === 0) {
              // If user configured a shared subfolder or 'My Drive' root wasn't in stopRootIds,
              // stop when reaching Google Drive's top-level root ("My Drive" / "Mój dysk").
              break;
            }
            chain.unshift({ id: parentNode.id, name: parentNode.name });
            cursorParentId = parentNode.parents[0] || '';
          } catch {
            break;
          }
          depth += 1;
        }

        const parentSegments = chain.map((c) => c.name);
        const displayPath = `/${[...parentSegments, targetNode.name].filter(Boolean).join('/')}`;
        return {
          folderId: targetNode.id,
          folderName: targetNode.name,
          parentSegments,
          ancestors: chain,
          displayPath,
        };
      });

      res.json(result);
    } catch (err) {
      const parsed = extractDriveErrorMessage(err);
      res.status(parsed.status).json({ error: parsed.message });
    }
  });

  // Duplicate / Make a copy of a file ("Utwórz kopię")
  app.post('/api/drive/copy', requireDrive, async (req: Request, res: Response) => {
    const fileId = typeof req.body?.fileId === 'string' ? req.body.fileId.trim() : '';
    const parentId = typeof req.body?.parentId === 'string' ? req.body.parentId.trim() : '';
    const customName = typeof req.body?.name === 'string' ? req.body.name.trim() : '';

    if (!isValidDriveId(fileId) || fileId === 'root') {
      res.status(400).json({ error: 'Nieprawidłowe ID pliku źródłowego.' });
      return;
    }
    if (parentId && !isValidDriveId(parentId)) {
      res.status(400).json({ error: 'Nieprawidłowe ID folderu docelowego.' });
      return;
    }

    const serviceDrive = getDriveFromReq(req);
    const { drive: writeDrive } = getWriteDriveForReq(req);
    try {
      let meta;
      try {
        const metaRes = await writeDrive.files.get({
          fileId,
          fields: 'id, name, mimeType, parents',
          supportsAllDrives: true,
        });
        meta = metaRes.data;
      } catch (err) {
        if (!serviceDrive) throw err;
        const metaRes = await serviceDrive.files.get({
          fileId,
          fields: 'id, name, mimeType, parents',
          supportsAllDrives: true,
        });
        meta = metaRes.data;
      }

      if (meta.mimeType === FOLDER_MIME) {
        res.status(400).json({
          error:
            'Kopiowanie całego folderu jedną operacją nie jest obsługiwane — otwórz folder i skopiuj pliki w środku.',
        });
        return;
      }

      const targetName = customName || `Kopia - ${meta.name || 'plik'}`;
      const targetParent = parentId || meta.parents?.[0];

      const copyRes = await writeDrive.files.copy({
        fileId,
        requestBody: {
          name: targetName.slice(0, 255),
          ...(targetParent && isValidDriveId(targetParent) && targetParent !== 'root'
            ? { parents: [targetParent] }
            : {}),
        },
        fields:
          'id, name, mimeType, size, modifiedTime, createdTime, parents, owners(displayName, emailAddress), webViewLink, iconLink, thumbnailLink, hasThumbnail, driveId, capabilities(canEdit, canRename, canTrash, canDelete, canAddChildren)',
        supportsAllDrives: true,
      });

      cacheFileMetaList([copyRes.data]);
      const authUserUid = (req as Request & { authUser?: AuthenticatedUser }).authUser?.uid || 'anon';
      if (copyRes.data.id) {
        for (const thumbSize of [320, 480, 640, 1200, 2048]) {
          const srcCachedThumb = getCachedThumbBuffer(`${authUserUid}:${fileId}:${thumbSize}`);
          if (srcCachedThumb) {
            setCachedThumbBuffer(
              `${authUserUid}:${copyRes.data.id}:${thumbSize}`,
              srcCachedThumb.buffer,
              srcCachedThumb.contentType
            );
          }
        }
      }
      res.status(201).json({ file: copyRes.data });
    } catch (err) {
      const parsed = extractDriveErrorMessage(err);
      const isQuotaErr = isQuotaErrorMessage(parsed.message);
      res.status(parsed.status).json({
        error: formatUploadErrorMessage(parsed.message),
        ...(isQuotaErr ? { code: 'DRIVE_OAUTH_REQUIRED' } : {}),
      });
    }
  });

  // Grant Google Drive permission when supported (pairs with Firebase RTDB in-app sharing)
  app.post('/api/drive/share', requireDrive, async (req: Request, res: Response) => {
    const fileId = typeof req.body?.fileId === 'string' ? req.body.fileId.trim() : '';
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const role = req.body?.role === 'writer' ? 'writer' : 'reader';
    const shareType = req.body?.shareType === 'anyone' ? 'anyone' : 'user';
    const sourceOAuthToken = sanitizeOAuthToken(req.body?.sourceOAuthToken);

    if (!isValidDriveId(fileId) || fileId === 'root') {
      res.status(400).json({ error: 'Nieprawidłowe ID elementu.' });
      return;
    }
    if (shareType === 'user' && (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) {
      res.status(400).json({ error: 'Podaj prawidłowy adres e-mail odbiorcy.' });
      return;
    }

    const candidates = getDriveCandidatesForReq(req, sourceOAuthToken);
    try {
      const { result } = await runDriveReadWithFallback(candidates, async ({ drive }) => {
        const permBody: drive_v3.Schema$Permission =
          shareType === 'anyone'
            ? { type: 'anyone', role }
            : { type: 'user', role, emailAddress: email };

        await drive.permissions.create({
          fileId,
          ...(shareType === 'user' ? { sendNotificationEmail: false } : {}),
          supportsAllDrives: true,
          requestBody: permBody,
        });

        const metaRes = await drive.files
          .get({
            fileId,
            fields: 'id, webViewLink',
            supportsAllDrives: true,
          })
          .catch(() => null);
        return { webViewLink: metaRes?.data?.webViewLink || null };
      });

      res.json({ driveShared: true, webViewLink: result.webViewLink });
    } catch (err) {
      const parsed = extractDriveErrorMessage(err);
      if (shareType === 'anyone') {
        res.status(parsed.status).json({
          error: parsed.message,
          driveShared: false,
          ...(parsed.status === 401 ? { code: 'DRIVE_OAUTH_REQUIRED' } : {}),
        });
        return;
      }
      // Still return 200 with clear reason so Firebase RTDB app-level sharing can report exact status
      res.json({
        driveShared: false,
        reason: parsed.message,
        ...(parsed.status === 401 ? { code: 'DRIVE_OAUTH_REQUIRED' } : {}),
      });
    }
  });

  interface ResumableUploadSession {
    ownerUid: string;
    uploadUri: string;
    totalSize: number;
    mimeType: string;
    expiresAt: number;
  }

  const resumableSessions = new Map<string, ResumableUploadSession>();

  function isQuotaErrorMessage(rawMessage: string): boolean {
    const lower = rawMessage.toLowerCase();
    return lower.includes('storage quota') || lower.includes('quota');
  }

  function formatUploadErrorMessage(rawMessage: string): string {
    if (isQuotaErrorMessage(rawMessage)) {
      return 'Połącz główne konto Google Drive w ustawieniach lub w oknie wysyłania, aby przesyłać pliki z wykorzystaniem wolnego miejsca na koncie Google.';
    }
    return rawMessage;
  }

  // Initiate Google Drive resumable upload session (bypasses proxy size caps via chunked PUT/POST)
  app.post('/api/drive/upload/init', requireDrive, async (req: Request, res: Response) => {
    const parentId = typeof req.body?.parentId === 'string' ? req.body.parentId.trim() : '';
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const overwriteFileId =
      typeof req.body?.overwriteFileId === 'string' ? req.body.overwriteFileId.trim() : '';
    const mimeType =
      typeof req.body?.mimeType === 'string' && req.body.mimeType.trim()
        ? req.body.mimeType.trim()
        : 'application/octet-stream';
    const totalSize =
      typeof req.body?.size === 'number' && Number.isFinite(req.body.size) && req.body.size >= 0
        ? Math.round(req.body.size)
        : 0;

    if (!isValidDriveId(parentId)) {
      res.status(400).json({ error: 'Wymagane jest prawidłowe ID folderu docelowego.' });
      return;
    }
    if (overwriteFileId && (!isValidDriveId(overwriteFileId) || overwriteFileId === 'root')) {
      res.status(400).json({ error: 'Nieprawidłowe ID nadpisywanego pliku.' });
      return;
    }
    if (!name || name.length > 255) {
      res.status(400).json({ error: 'Nazwa pliku musi mieć od 1 do 255 znaków.' });
      return;
    }

    const auth = getAuthFromReq(req);
    const userOAuthToken = extractDriveOAuthToken(req);
    const authUserUid = (req as Request & { authUser?: AuthenticatedUser }).authUser?.uid || '';

    try {
      const token = userOAuthToken || (auth ? await getCachedGoogleAccessToken(auth) : null);
      if (!token) {
        res.status(401).json({
          error: 'Połącz główne konto Google Drive w tej sesji, aby przesyłać pliki.',
          code: 'DRIVE_OAUTH_REQUIRED',
        });
        return;
      }

      const initParams = new URLSearchParams({
        uploadType: 'resumable',
        supportsAllDrives: 'true',
        fields:
          'id, name, mimeType, size, modifiedTime, parents, owners(displayName, emailAddress), thumbnailLink, capabilities(canEdit, canRename, canTrash, canDelete)',
      });

      const targetInitUrl = overwriteFileId
        ? `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(
            overwriteFileId
          )}?${initParams.toString()}`
        : `https://www.googleapis.com/upload/drive/v3/files?${initParams.toString()}`;

      const initResp = await fetch(targetInitUrl, {
        method: overwriteFileId ? 'PATCH' : 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json; charset=UTF-8',
          'X-Upload-Content-Type': mimeType,
          ...(totalSize > 0 ? { 'X-Upload-Content-Length': String(totalSize) } : {}),
        },
        body: JSON.stringify(
          overwriteFileId
            ? { name, mimeType }
            : {
                name,
                parents: [parentId],
              }
        ),
      });

      if (!initResp.ok) {
        const errText = await initResp.text();
        let errMessage = `Błąd inicjalizacji wysyłania (HTTP ${initResp.status}).`;
        try {
          const parsed = JSON.parse(errText) as { error?: { message?: string } | string };
          if (typeof parsed.error === 'string') errMessage = parsed.error;
          else if (parsed.error?.message) errMessage = parsed.error.message;
        } catch {
          if (errText) errMessage = errText.slice(0, 300);
        }
        const isQuotaErr = isQuotaErrorMessage(errMessage);
        res.status(initResp.status >= 400 && initResp.status < 600 ? initResp.status : 500).json({
          error: formatUploadErrorMessage(errMessage),
          ...(isQuotaErr ? { code: 'DRIVE_OAUTH_REQUIRED' } : {}),
        });
        return;
      }

      const uploadUri = initResp.headers.get('location');
      if (!uploadUri) {
        res.status(502).json({ error: 'Google Drive nie zwrócił adresu sesji wysyłania.' });
        return;
      }
      try {
        const parsedUploadUrl = new URL(uploadUri);
        if (
          parsedUploadUrl.protocol !== 'https:' ||
          !parsedUploadUrl.hostname.toLowerCase().endsWith('.googleapis.com')
        ) {
          res.status(502).json({ error: 'Nieprawidłowy adres sesji wysyłania Google Drive.' });
          return;
        }
      } catch {
        res.status(502).json({ error: 'Nieprawidłowy adres sesji wysyłania Google Drive.' });
        return;
      }

      const now = Date.now();
      for (const [key, val] of resumableSessions.entries()) {
        if (val.expiresAt < now) resumableSessions.delete(key);
      }
      if (resumableSessions.size >= 200) {
        const oldest = resumableSessions.keys().next().value;
        if (oldest) resumableSessions.delete(oldest);
      }

      const sessionId = crypto.randomBytes(16).toString('hex');
      resumableSessions.set(sessionId, {
        ownerUid: authUserUid,
        uploadUri,
        totalSize,
        mimeType,
        expiresAt: now + 30 * 60 * 1000,
      });

      res.json({ sessionId });
    } catch (err) {
      const parsed = extractDriveErrorMessage(err);
      const isQuotaErr = isQuotaErrorMessage(parsed.message);
      res.status(parsed.status).json({
        error: formatUploadErrorMessage(parsed.message),
        ...(isQuotaErr ? { code: 'DRIVE_OAUTH_REQUIRED' } : {}),
      });
    }
  });

  // Upload a single raw binary chunk to an initialized Google Drive resumable upload session
  app.post(
    '/api/drive/upload/chunk/:sessionId',
    requireDrive,
    express.raw({ type: 'application/octet-stream', limit: '8mb' }),
    async (req: Request, res: Response) => {
      const sessionId = req.params.sessionId;
      const authUserUid = (req as Request & { authUser?: AuthenticatedUser }).authUser?.uid || '';
      const session = resumableSessions.get(sessionId);
      if (!session || Date.now() > session.expiresAt || session.ownerUid !== authUserUid) {
        res.status(404).json({ error: 'Sesja wysyłania wygasła. Spróbuj ponownie.' });
        return;
      }

      const chunkBuf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const start = Number(req.headers['x-upload-start']);
      const end = Number(req.headers['x-upload-end']);
      const total = Number(req.headers['x-upload-total']);

      if (
        !Number.isFinite(start) ||
        !Number.isFinite(end) ||
        !Number.isFinite(total) ||
        start < 0 ||
        total < 0
      ) {
        res.status(400).json({ error: 'Nieprawidłowy zakres bajtów fragmentu.' });
        return;
      }

      try {
        const putHeaders: Record<string, string> = {
          'Content-Type': session.mimeType,
          'Content-Length': String(chunkBuf.length),
        };
        if (total > 0) {
          putHeaders['Content-Range'] = `bytes ${start}-${end}/${total}`;
        }

        const chunkResp = await fetch(session.uploadUri, {
          method: 'PUT',
          headers: putHeaders,
          body: new Uint8Array(chunkBuf),
        });

        if (chunkResp.status === 308) {
          res.json({ complete: false });
          return;
        }

        if (chunkResp.ok) {
          resumableSessions.delete(sessionId);
          const createdText = await chunkResp.text();
          let createdFile: {
            id?: string | null;
            name?: string | null;
            mimeType?: string | null;
            thumbnailLink?: string | null;
          } = {};
          try {
            createdFile = JSON.parse(createdText) as typeof createdFile;
          } catch {
            createdFile = {};
          }
          cacheFileMetaList([createdFile]);
          res.status(201).json({ complete: true, file: createdFile });
          return;
        }

        resumableSessions.delete(sessionId);
        const errText = await chunkResp.text();
        let errMessage = `Wysyłanie fragmentu nie powiodło się (HTTP ${chunkResp.status}).`;
        try {
          const parsed = JSON.parse(errText) as { error?: { message?: string } | string };
          if (typeof parsed.error === 'string') errMessage = parsed.error;
          else if (parsed.error?.message) errMessage = parsed.error.message;
        } catch {
          if (errText) errMessage = errText.slice(0, 300);
        }
        const isQuotaErr = isQuotaErrorMessage(errMessage);
        res.status(chunkResp.status >= 400 && chunkResp.status < 600 ? chunkResp.status : 500).json({
          error: formatUploadErrorMessage(errMessage),
          ...(isQuotaErr ? { code: 'DRIVE_OAUTH_REQUIRED' } : {}),
        });
      } catch (err) {
        resumableSessions.delete(sessionId);
        const parsed = extractDriveErrorMessage(err);
        const isQuotaErr = isQuotaErrorMessage(parsed.message);
        res.status(parsed.status).json({
          error: formatUploadErrorMessage(parsed.message),
          ...(isQuotaErr ? { code: 'DRIVE_OAUTH_REQUIRED' } : {}),
        });
      }
    }
  );

  // Upload file directly to a Drive folder (in-memory stream, zero temp files on disk)
  app.post('/api/drive/upload', requireDrive, (req: Request, res: Response) => {
    upload.single('file')(req, res, async (multerErr) => {
      if (multerErr) {
        const parsed = extractDriveErrorMessage(multerErr);
        res.status(parsed.status === 500 ? 400 : parsed.status).json({ error: parsed.message });
        return;
      }

      const parentId =
        (typeof req.query.parentId === 'string' ? req.query.parentId.trim() : '') ||
        (typeof req.body?.parentId === 'string' ? req.body.parentId.trim() : '');
      const overwriteFileId =
        (typeof req.query.overwriteFileId === 'string'
          ? req.query.overwriteFileId.trim()
          : '') ||
        (typeof req.body?.overwriteFileId === 'string' ? req.body.overwriteFileId.trim() : '');
      const customName =
        (typeof req.query.name === 'string' ? req.query.name.trim() : '') ||
        (typeof req.body?.name === 'string' ? req.body.name.trim() : '');

      if (!isValidDriveId(parentId)) {
        res.status(400).json({ error: 'Wymagane jest prawidłowe ID folderu docelowego.' });
        return;
      }
      if (overwriteFileId && (!isValidDriveId(overwriteFileId) || overwriteFileId === 'root')) {
        res.status(400).json({ error: 'Nieprawidłowe ID nadpisywanego pliku.' });
        return;
      }

      if (!req.file) {
        res.status(400).json({ error: 'Nie dołączono żadnego pliku do wysłania.' });
        return;
      }

      const targetName = customName || req.file.originalname;
      const { drive: writeDrive } = getWriteDriveForReq(req);
      try {
        const stream = Readable.from([req.file.buffer]);
        const createRes = overwriteFileId
          ? await writeDrive.files.update({
              fileId: overwriteFileId,
              requestBody: {
                name: targetName,
              },
              media: {
                mimeType: req.file.mimetype || 'application/octet-stream',
                body: stream,
              },
              fields:
                'id, name, mimeType, size, modifiedTime, parents, owners(displayName, emailAddress), thumbnailLink, capabilities(canEdit, canRename, canTrash, canDelete)',
              supportsAllDrives: true,
            })
          : await writeDrive.files.create({
              requestBody: {
                name: targetName,
                parents: [parentId],
              },
              media: {
                mimeType: req.file.mimetype || 'application/octet-stream',
                body: stream,
              },
              fields:
                'id, name, mimeType, size, modifiedTime, parents, owners(displayName, emailAddress), thumbnailLink, capabilities(canEdit, canRename, canTrash, canDelete)',
              supportsAllDrives: true,
            });

        cacheFileMetaList([createRes.data]);
        res.status(201).json({ file: createRes.data });
      } catch (err) {
        const parsed = extractDriveErrorMessage(err);
        const isQuotaErr = isQuotaErrorMessage(parsed.message);
        res.status(parsed.status).json({
          error: formatUploadErrorMessage(parsed.message),
          ...(isQuotaErr ? { code: 'DRIVE_OAUTH_REQUIRED' } : {}),
        });
      }
    });
  });

  // Transfer (Copy or Move) — supports same-account fast move (files & folders) and cross-account streaming + source cleanup
  app.post('/api/drive/transfer', requireDrive, async (req: Request, res: Response) => {
    const fileId = typeof req.body?.fileId === 'string' ? req.body.fileId.trim() : '';
    const targetParentId =
      typeof req.body?.targetParentId === 'string' ? req.body.targetParentId.trim() : '';
    const sourceParentId =
      typeof req.body?.sourceParentId === 'string' ? req.body.sourceParentId.trim() : '';
    const mode = req.body?.mode === 'move' ? 'move' : 'copy';
    const sameAccountHint = Boolean(req.body?.sameAccount);
    const mergeExisting = Boolean(req.body?.mergeExisting);
    const permanentDeleteSource = Boolean(req.body?.permanentDeleteSource);
    const sourceOAuthToken = sanitizeOAuthToken(req.body?.sourceOAuthToken);

    if (!isValidDriveId(fileId) || fileId === 'root') {
      res.status(400).json({ error: 'Nieprawidłowe ID pliku źródłowego.' });
      return;
    }
    if (!isValidDriveId(targetParentId)) {
      res.status(400).json({ error: 'Nieprawidłowe ID folderu docelowego.' });
      return;
    }
    if (fileId === targetParentId) {
      res.status(400).json({ error: 'Nie można przenieść folderu do samego siebie.' });
      return;
    }

    const serviceDrive = getDriveFromReq(req);
    const { drive: targetDrive, oauthToken: targetOAuthToken } = getWriteDriveForReq(req);
    const sourceCandidates = getDriveCandidatesForReq(req, sourceOAuthToken);
    const targetCandidates = getDriveCandidatesForReq(req);

    const trashOrUnlinkSource = async (
      itemId: string,
      preferredParentId: string | undefined,
      primaryDrive: drive_v3.Drive
    ): Promise<'deleted' | 'trashed' | 'unlinked' | 'copy_only_permission_denied'> => {
      const candidateDrives: drive_v3.Drive[] = [primaryDrive];
      for (const sc of sourceCandidates) {
        if (!candidateDrives.includes(sc.drive)) candidateDrives.push(sc.drive);
      }
      if (targetDrive && !candidateDrives.includes(targetDrive)) candidateDrives.push(targetDrive);
      if (serviceDrive && !candidateDrives.includes(serviceDrive)) candidateDrives.push(serviceDrive);

      if (permanentDeleteSource) {
        for (const d of candidateDrives) {
          try {
            await d.files.delete({
              fileId: itemId,
              supportsAllDrives: true,
            });
            return 'deleted';
          } catch {
            // Fall back to trashing / unlinking if permanent delete is disallowed
          }
        }
      }

      for (const d of candidateDrives) {
        try {
          await d.files.update({
            fileId: itemId,
            requestBody: { trashed: true },
            supportsAllDrives: true,
          });
          return 'trashed';
        } catch {
          // Try removeParents or next drive
        }
      }

      if (preferredParentId && isValidDriveId(preferredParentId) && preferredParentId !== 'root') {
        for (const d of candidateDrives) {
          try {
            await d.files.update({
              fileId: itemId,
              removeParents: preferredParentId,
              supportsAllDrives: true,
            });
            return 'unlinked';
          } catch {
            // Try next drive
          }
        }
      }

      return 'copy_only_permission_denied';
    };

    const transferSingleFileStream = async (
      srcMeta: { id: string; name: string; mimeType: string; parents?: string[] | null },
      destParentId: string,
      readDrive: drive_v3.Drive
    ) => {
      let uploadName = srcMeta.name;
      let uploadMimeType = srcMeta.mimeType;
      let sourceStream: Readable;

      const exportSpec = GOOGLE_EXPORT_MAP[srcMeta.mimeType];
      if (exportSpec) {
        const exportRes = await readDrive.files.export(
          { fileId: srcMeta.id, mimeType: exportSpec.mimeType },
          { responseType: 'stream' }
        );
        sourceStream = exportRes.data as unknown as Readable;
        uploadMimeType = exportSpec.mimeType;
        if (!uploadName.toLowerCase().endsWith(exportSpec.extension)) {
          uploadName = `${uploadName}${exportSpec.extension}`;
        }
      } else if (srcMeta.mimeType.startsWith('application/vnd.google-apps.')) {
        throw new Error(
          `Typ Google Workspace (${srcMeta.mimeType}) nie może być przesłany bezpośrednio między kontami.`
        );
      } else {
        const downloadRes = await readDrive.files.get(
          { fileId: srcMeta.id, alt: 'media', supportsAllDrives: true },
          { responseType: 'stream' }
        );
        sourceStream = downloadRes.data as unknown as Readable;
      }

      const createdRes = await targetDrive.files.create({
        requestBody: {
          name: uploadName,
          parents: [destParentId],
        },
        media: {
          mimeType: uploadMimeType,
          body: sourceStream,
        },
        fields:
          'id, name, mimeType, size, modifiedTime, parents, owners(displayName, emailAddress), webViewLink, thumbnailLink, shortcutDetails(targetId, targetMimeType), capabilities(canEdit, canRename, canTrash, canDelete)',
        supportsAllDrives: true,
      });

      cacheFileMetaList([createdRes.data]);
      return createdRes.data;
    };

    const findExistingTargetSubfolder = async (
      folderName: string,
      destParentId: string
    ): Promise<drive_v3.Schema$File | null> => {
      if (!mergeExisting) return null;
      try {
        const listRes = await listDriveFilesPage(
          targetDrive,
          `'${destParentId}' in parents and mimeType = '${FOLDER_MIME}' and trashed = false and name = '${escapeDriveQueryString(
            folderName
          )}'`,
          'files(id, name, mimeType, size, modifiedTime, parents, owners(displayName, emailAddress), webViewLink, thumbnailLink, capabilities(canEdit, canRename, canTrash, canDelete, canAddChildren))',
          undefined,
          5
        );
        return listRes.data.files?.[0] || null;
      } catch {
        return null;
      }
    };

    const rawTrackedIds = Array.isArray(req.body?.trackedStarredIds)
      ? (req.body.trackedStarredIds as unknown[]).filter(
          (id): id is string => typeof id === 'string' && id.length > 0
        )
      : [];
    const trackedStarredSet = new Set<string>(rawTrackedIds);
    const idMap: Record<string, drive_v3.Schema$File> = {};
    const recordIdMapping = (oldId: string | null | undefined, nextFile: drive_v3.Schema$File) => {
      if (!oldId || !nextFile?.id) return;
      if (Object.keys(idMap).length < 2000 || trackedStarredSet.has(oldId) || oldId === fileId) {
        idMap[oldId] = nextFile;
      }
    };

    const transferFolderRecursive = async (
      srcFolderId: string,
      srcFolderName: string,
      destParentId: string,
      readDrive: drive_v3.Drive,
      depth = 0
    ): Promise<{ createdFolder: drive_v3.Schema$File; hadPartialError: boolean }> => {
      if (depth > 12) {
        throw new Error('Przekroczono maksymalną głębokość zagnieżdżenia folderów (12).');
      }

      const existingFolder = await findExistingTargetSubfolder(srcFolderName, destParentId);
      const createdFolder =
        existingFolder ||
        (
          await targetDrive.files.create({
            requestBody: {
              name: srcFolderName,
              mimeType: FOLDER_MIME,
              parents: [destParentId],
            },
            fields:
              'id, name, mimeType, size, modifiedTime, parents, owners(displayName, emailAddress), webViewLink, thumbnailLink, capabilities(canEdit, canRename, canTrash, canDelete, canAddChildren)',
            supportsAllDrives: true,
          })
        ).data;
      const newFolderId = createdFolder.id;
      if (!newFolderId) {
        throw new Error('Nie udało się utworzyć folderu docelowego.');
      }
      recordIdMapping(srcFolderId, createdFolder);

      let pageToken: string | undefined;
      let hadPartialError = false;
      const folderChildren: Array<{ id: string; name: string }> = [];
      const fileChildren: Array<{
        id: string;
        name: string;
        mimeType: string;
        parents?: string[] | null;
      }> = [];

      do {
        const listRes = await listDriveFilesPage(
          readDrive,
          `'${srcFolderId}' in parents and trashed = false`,
          'nextPageToken, files(id, name, mimeType, size, parents)',
          pageToken,
          1000
        );
        for (const child of listRes.data.files || []) {
          if (!child.id || !child.name || !child.mimeType) continue;
          if (child.mimeType === FOLDER_MIME) {
            folderChildren.push({ id: child.id, name: child.name });
          } else {
            fileChildren.push({
              id: child.id,
              name: child.name,
              mimeType: child.mimeType,
              parents: child.parents,
            });
          }
        }
        pageToken = listRes.data.nextPageToken || undefined;
      } while (pageToken);

      if (fileChildren.length > 0) {
        let cursor = 0;
        const workerCount = Math.min(4, fileChildren.length);
        await Promise.all(
          Array.from({ length: workerCount }, async () => {
            while (cursor < fileChildren.length) {
              const idx = cursor;
              cursor += 1;
              const fileChild = fileChildren[idx];
              try {
                const createdChild = await transferSingleFileStream(fileChild, newFolderId, readDrive);
                recordIdMapping(fileChild.id, createdChild);
              } catch {
                hadPartialError = true;
              }
            }
          })
        );
      }

      for (const subFolder of folderChildren) {
        const sub = await transferFolderRecursive(
          subFolder.id,
          subFolder.name,
          newFolderId,
          readDrive,
          depth + 1
        );
        if (sub.hadPartialError) hadPartialError = true;
      }

      return { createdFolder, hadPartialError };
    };

    try {
      const mergedCandidates: DriveCandidate[] = [...sourceCandidates];
      for (const tc of targetCandidates) {
        if (!mergedCandidates.some((c) => c.oauthToken === tc.oauthToken)) {
          mergedCandidates.push(tc);
        }
      }

      const { result: metaRes, candidate: readCandidate } = await runDriveReadWithFallback(
        mergedCandidates,
        ({ drive }) =>
          drive.files.get({
            fileId,
            fields: 'id, name, mimeType, size, parents, driveId',
            supportsAllDrives: true,
          })
      );

      const meta = metaRes.data;
      const readDrive = readCandidate.drive;

      if (!meta.name || !meta.mimeType) {
        res.status(404).json({ error: 'Nie udało się odczytać metadanych elementu źródłowego.' });
        return;
      }

      const effectiveSourceParent =
        (isValidDriveId(sourceParentId) && sourceParentId !== 'root' ? sourceParentId : '') ||
        meta.parents?.[0] ||
        '';

      // Same-account / fast in-place Move (works for BOTH files AND folders)
      const explicitCrossAccountMove = req.body?.sameAccount === false;
      const tokensMatch =
        !explicitCrossAccountMove &&
        (sameAccountHint ||
          (Boolean(sourceOAuthToken) &&
            Boolean(targetOAuthToken) &&
            sourceOAuthToken === targetOAuthToken) ||
          (!sourceOAuthToken && !targetOAuthToken));

      if (mode === 'move' && tokensMatch) {
        if (meta.parents?.includes(targetParentId)) {
          res.status(200).json({
            file: meta,
            mode,
            moveStatus: 'unlinked',
          });
          return;
        }
        try {
          const movedRes = await targetDrive.files.update({
            fileId,
            addParents: targetParentId,
            ...(effectiveSourceParent ? { removeParents: effectiveSourceParent } : {}),
            fields:
              'id, name, mimeType, size, modifiedTime, parents, owners(displayName, emailAddress), webViewLink, thumbnailLink, shortcutDetails(targetId, targetMimeType), capabilities(canEdit, canRename, canTrash, canDelete)',
            supportsAllDrives: true,
          });
          cacheFileMetaList([movedRes.data]);
          recordIdMapping(fileId, movedRes.data);
          res.status(200).json({
            file: movedRes.data,
            mode,
            moveStatus: 'unlinked',
            idMap,
          });
          return;
        } catch {
          // Cross-drive or permission mismatch: fall back to streaming copy + delete/unlink source
        }
      }

      if (meta.mimeType === FOLDER_MIME) {
        const { createdFolder, hadPartialError } = await transferFolderRecursive(
          fileId,
          meta.name,
          targetParentId,
          readDrive
        );
        let moveStatus:
          | 'copied'
          | 'deleted'
          | 'trashed'
          | 'unlinked'
          | 'copy_only_permission_denied' = 'copied';
        if (mode === 'move') {
          moveStatus = hadPartialError
            ? 'copy_only_permission_denied'
            : await trashOrUnlinkSource(fileId, effectiveSourceParent, readDrive);
        }
        res.status(201).json({
          file: createdFolder,
          mode,
          moveStatus,
          idMap,
        });
        return;
      }

      const createdFile = await transferSingleFileStream(
        { id: fileId, name: meta.name, mimeType: meta.mimeType, parents: meta.parents },
        targetParentId,
        readDrive
      );
      recordIdMapping(fileId, createdFile);

      let moveStatus:
        | 'copied'
        | 'deleted'
        | 'trashed'
        | 'unlinked'
        | 'copy_only_permission_denied' = 'copied';
      if (mode === 'move') {
        moveStatus = await trashOrUnlinkSource(fileId, effectiveSourceParent, readDrive);
      }

      res.status(201).json({
        file: createdFile,
        mode,
        moveStatus,
        idMap,
      });
    } catch (err) {
      const parsed = extractDriveErrorMessage(err);
      const isQuotaErr = isQuotaErrorMessage(parsed.message);
      res.status(parsed.status).json({
        error: formatUploadErrorMessage(parsed.message),
        ...(isQuotaErr ? { code: 'DRIVE_OAUTH_REQUIRED' } : {}),
      });
    }
  });

  // Preview / Download stream proxy (direct upstream fetch with cached token, Content-Length & RAM cache)
  app.get('/api/drive/preview/:fileId', requireDrive, async (req: Request, res: Response) => {
    const fileId = req.params.fileId;
    const forceDownload = req.query.download === '1';

    if (!isValidDriveId(fileId) || fileId === 'root') {
      res.status(400).json({ error: 'Nieprawidłowe ID pliku.' });
      return;
    }
    const authUserUid = (req as Request & { authUser?: AuthenticatedUser }).authUser?.uid || 'anon';
    await streamAuthenticatedDriveFile({
      fileId,
      forceDownload,
      authUserUid,
      candidates: getDriveCandidatesForReq(req),
      saAuth: getAuthFromReq(req),
      req,
      res,
    });
  });

  interface DriveDownloadTicket {
    expiresAt: number;
    saAuth: GoogleAuthClient | null;
    kind: 'file' | 'zip';
    fileId?: string;
    fileCandidates?: DriveCandidate[];
    zipFileName?: string;
    zipItems?: Array<{
      id: string;
      name: string;
      mimeType: string;
      sourceAccountId?: string;
      oauthToken?: string;
      shortcutDetails?: { targetId?: string; targetMimeType?: string };
      candidates: DriveCandidate[];
    }>;
  }

  const driveDownloadTickets = new Map<string, DriveDownloadTicket>();

  function pruneExpiredDownloadTickets() {
    const now = Date.now();
    for (const [key, ticket] of driveDownloadTickets.entries()) {
      if (ticket.expiresAt < now) {
        driveDownloadTickets.delete(key);
      }
    }
  }

  async function streamAuthenticatedDriveFile(params: {
    fileId: string;
    forceDownload: boolean;
    authUserUid: string;
    candidates: DriveCandidate[];
    saAuth: GoogleAuthClient | null;
    req: Request;
    res: Response;
  }): Promise<void> {
    const { fileId, forceDownload, authUserUid, candidates, saAuth, req, res } = params;
    const previewCacheKey = `${authUserUid}:${fileId}`;

    if (!forceDownload) {
      const cachedPreview = getCachedPreviewBuffer(previewCacheKey);
      if (cachedPreview) {
        res.setHeader('Content-Type', cachedPreview.contentType);
        res.setHeader(
          'Content-Disposition',
          buildContentDisposition('inline', cachedPreview.fileName)
        );
        res.setHeader('Content-Length', String(cachedPreview.buffer.length));
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'private, max-age=600');
        res.send(cachedPreview.buffer);
        return;
      }
    }
    const upstreamAbort = new AbortController();
    req.on('close', () => {
      if (!res.writableEnded) {
        upstreamAbort.abort();
      }
    });

    try {
      const { result: previewPayload } = await runDriveReadWithFallback(
        candidates,
        async ({ drive, oauthToken }) => {
          const cached = getCachedFileMeta(fileId);
          let targetId =
            cached?.mimeType === SHORTCUT_MIME &&
            cached.shortcutTargetId &&
            isValidDriveId(cached.shortcutTargetId)
              ? cached.shortcutTargetId
              : fileId;
          let fileName =
            (targetId === fileId ? cached?.name : getCachedFileMeta(targetId)?.name) || '';
          let rawMime =
            (targetId === fileId ? cached?.mimeType : getCachedFileMeta(targetId)?.mimeType) || '';
          let knownSize = cached?.size ? Number(cached.size) : 0;

          if (!fileName || !rawMime || rawMime === SHORTCUT_MIME) {
            const metaRes = await drive.files.get({
              fileId: targetId,
              fields: 'id, name, mimeType, size, thumbnailLink, shortcutDetails(targetId, targetMimeType)',
              supportsAllDrives: true,
            });
            if (
              metaRes.data.mimeType === SHORTCUT_MIME &&
              metaRes.data.shortcutDetails?.targetId &&
              isValidDriveId(metaRes.data.shortcutDetails.targetId)
            ) {
              cacheFileMetaList([metaRes.data]);
              targetId = metaRes.data.shortcutDetails.targetId;
              const targetMetaRes = await drive.files.get({
                fileId: targetId,
                fields: 'id, name, mimeType, size, thumbnailLink',
                supportsAllDrives: true,
              });
              fileName = targetMetaRes.data.name || 'plik';
              rawMime = targetMetaRes.data.mimeType || 'application/octet-stream';
              knownSize = targetMetaRes.data.size ? Number(targetMetaRes.data.size) : 0;
              cacheFileMetaList([targetMetaRes.data]);
            } else {
              fileName = metaRes.data.name || 'plik';
              rawMime = metaRes.data.mimeType || 'application/octet-stream';
              knownSize = metaRes.data.size ? Number(metaRes.data.size) : 0;
              cacheFileMetaList([metaRes.data]);
            }
          }

          const token = oauthToken || (saAuth ? await getCachedGoogleAccessToken(saAuth) : null);
          let targetMime = rawMime;
          const lowerFileName = fileName.toLowerCase();
          if (!targetMime || targetMime === 'application/octet-stream') {
            if (
              lowerFileName.endsWith('.heic') ||
              lowerFileName.endsWith('.heif') ||
              lowerFileName.endsWith('.hif')
            ) {
              targetMime = lowerFileName.endsWith('.heif') ? 'image/heif' : 'image/heic';
            } else if (lowerFileName.endsWith('.mp3')) {
              targetMime = 'audio/mpeg';
            } else if (lowerFileName.endsWith('.wav')) {
              targetMime = 'audio/wav';
            } else if (lowerFileName.endsWith('.m4a') || lowerFileName.endsWith('.alac')) {
              targetMime = 'audio/mp4';
            } else if (lowerFileName.endsWith('.aac')) {
              targetMime = 'audio/aac';
            } else if (lowerFileName.endsWith('.ogg') || lowerFileName.endsWith('.oga')) {
              targetMime = 'audio/ogg';
            } else if (lowerFileName.endsWith('.opus')) {
              targetMime = 'audio/opus';
            } else if (lowerFileName.endsWith('.flac')) {
              targetMime = 'audio/flac';
            } else if (lowerFileName.endsWith('.weba')) {
              targetMime = 'audio/webm';
            } else if (lowerFileName.endsWith('.aiff') || lowerFileName.endsWith('.aif')) {
              targetMime = 'audio/aiff';
            }
          }
          let stream: Readable;
          let contentLengthHeader: string | null =
            Number.isFinite(knownSize) && knownSize > 0 ? String(knownSize) : null;

          if (rawMime.startsWith('application/vnd.google-apps.')) {
            targetMime = 'application/pdf';
            contentLengthHeader = null;
            if (token) {
              const exportResp = await fetch(
                `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
                  targetId
                )}/export?mimeType=application%2Fpdf`,
                {
                  headers: { Authorization: `Bearer ${token}` },
                  signal: upstreamAbort.signal,
                }
              );
              if (!exportResp.ok || !exportResp.body) {
                const exportErr = new Error(
                  `Eksport pliku nie powiódł się (HTTP ${exportResp.status}).`
                ) as Error & { status?: number };
                exportErr.status = exportResp.status;
                throw exportErr;
              }
              contentLengthHeader = exportResp.headers.get('content-length');
              stream = Readable.fromWeb(
                exportResp.body as unknown as import('stream/web').ReadableStream
              );
            } else {
              const exportRes = await drive.files.export(
                { fileId: targetId, mimeType: 'application/pdf' },
                { responseType: 'stream' }
              );
              stream = exportRes.data as unknown as Readable;
            }
          } else if (token) {
            const mediaResp = await fetch(
              `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
                targetId
              )}?alt=media&supportsAllDrives=true`,
              {
                headers: { Authorization: `Bearer ${token}` },
                signal: upstreamAbort.signal,
              }
            );
            if (!mediaResp.ok || !mediaResp.body) {
              const mediaErr = new Error(
                `Pobieranie pliku nie powiodło się (HTTP ${mediaResp.status}).`
              ) as Error & { status?: number };
              mediaErr.status = mediaResp.status;
              throw mediaErr;
            }
            contentLengthHeader = mediaResp.headers.get('content-length') || contentLengthHeader;
            stream = Readable.fromWeb(
              mediaResp.body as unknown as import('stream/web').ReadableStream
            );
          } else {
            const mediaRes = await drive.files.get(
              { fileId: targetId, alt: 'media', supportsAllDrives: true },
              { responseType: 'stream' }
            );
            stream = mediaRes.data as unknown as Readable;
          }

          return { fileName, targetMime, stream, contentLengthHeader };
        }
      );

      const { fileName, targetMime, stream, contentLengthHeader } = previewPayload;

      const safeInline = !forceDownload && isSafeInlineMime(targetMime);
      const headerMime = safeInline ? targetMime : 'application/octet-stream';
      const disposition = safeInline ? 'inline' : 'attachment';

      res.setHeader('Content-Type', headerMime);
      res.setHeader(
        'Content-Disposition',
        buildContentDisposition(disposition, fileName)
      );
      if (contentLengthHeader) {
        res.setHeader('Content-Length', contentLengthHeader);
      }
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader(
        'Cache-Control',
        forceDownload ? 'private, no-store' : 'private, max-age=600'
      );

      // Cache inline previews up to PREVIEW_CACHE_SINGLE_MAX_BYTES in RAM while streaming immediately
      const shouldCache =
        safeInline &&
        (!contentLengthHeader || Number(contentLengthHeader) <= PREVIEW_CACHE_SINGLE_MAX_BYTES);
      const collectedChunks: Buffer[] = [];
      let collectedLen = 0;
      let cacheAborted = !shouldCache;

      stream.on('data', (chunk: Buffer) => {
        if (!cacheAborted) {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          if (collectedLen + buf.length <= PREVIEW_CACHE_SINGLE_MAX_BYTES) {
            collectedChunks.push(buf);
            collectedLen += buf.length;
          } else {
            cacheAborted = true;
            collectedChunks.length = 0;
          }
        }
      });

      stream.on('end', () => {
        if (!cacheAborted && collectedLen > 0) {
          setCachedPreviewBuffer(previewCacheKey, Buffer.concat(collectedChunks), headerMime, fileName);
        }
      });

      stream.on('error', () => {
        if (upstreamAbort.signal.aborted) {
          if (!res.writableEnded) res.end();
          return;
        }
        if (!res.headersSent) {
          res.status(502).json({ error: 'Strumień przerwany podczas odczytu z Google Drive.' });
        } else {
          res.end();
        }
      });

      stream.pipe(res);
    } catch (err) {
      if (upstreamAbort.signal.aborted) {
        if (!res.writableEnded) res.end();
        return;
      }
      const parsed = extractDriveErrorMessage(err);
      if (!res.headersSent) {
        res.status(parsed.status).json({ error: parsed.message });
      }
    }
  }

  // Compute recursive folder tree snapshot for Shared Collections & ZIP export
  interface ServerSharedItem {
    id: string;
    name: string;
    mimeType: string;
    size?: string;
    modifiedTime?: string;
    thumbnailLink?: string;
    webViewLink?: string;
    sourceAccountId?: string;
    isolated?: boolean;
    storageOrigin?: 'drive-copy' | 'external';
    chunkCount?: number;
    shortcutDetails?: {
      targetId?: string;
      targetMimeType?: string;
    };
    addedAt: number;
    children?: ServerSharedItem[];
  }

  interface ServerSharedCollection {
    id: string;
    code: string;
    name: string;
    description?: string;
    ownerUid: string;
    createdAt: number;
    updatedAt: number;
    items: ServerSharedItem[];
  }

  const SHARE_DATA_DIR = path.resolve(__dirname, '.dualdrive-data');
  const SHARE_DATA_FILE = path.join(SHARE_DATA_DIR, 'shared-collections.json');
  const sharedCollectionsById = new Map<string, ServerSharedCollection>();
  const sharedCodeToId = new Map<string, string>();
  const serverIsolatedItemIds = new Set<string>();
  const hiddenStorageFolderIds = new Set<string>();
  const ownerOAuthTokenMemory = new Map<
    string,
    { defaultToken: string | null; byAccountId: Record<string, string>; updatedAt: number }
  >();

  function normalizeShareCodeServer(raw: string): string {
    return raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  }

  function formatShareCodeServer(raw: string): string {
    const clean = normalizeShareCodeServer(raw);
    if (clean.length === 8) {
      return `${clean.slice(0, 4)}-${clean.slice(4)}`;
    }
    return clean;
  }

  function isValidShareCodeServer(normalized: string): boolean {
    return /^[A-Z0-9]{4,24}$/.test(normalized);
  }

  function sanitizeServerSharedItems(raw: unknown, depth = 0): ServerSharedItem[] {
    const rawList = Array.isArray(raw)
      ? raw
      : raw && typeof raw === 'object'
      ? Object.values(raw as Record<string, unknown>)
      : null;
    if (!rawList || depth > 10) return [];
    const result: ServerSharedItem[] = [];
    for (const entry of rawList) {
      if (!entry || typeof entry !== 'object') continue;
      const obj = entry as Record<string, unknown>;
      const id = typeof obj.id === 'string' ? obj.id.trim() : '';
      if (!isValidDriveId(id) || id === 'root') continue;
      const name =
        typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim().slice(0, 255) : 'Plik';
      const mimeType =
        typeof obj.mimeType === 'string' && obj.mimeType.trim()
          ? obj.mimeType.trim().slice(0, 200)
          : 'application/octet-stream';
      const shortcutRaw =
        obj.shortcutDetails && typeof obj.shortcutDetails === 'object'
          ? (obj.shortcutDetails as Record<string, unknown>)
          : null;
      const shortcutTargetId =
        shortcutRaw && typeof shortcutRaw.targetId === 'string' && isValidDriveId(shortcutRaw.targetId)
          ? shortcutRaw.targetId
          : undefined;
      const shortcutTargetMimeType =
        shortcutRaw && typeof shortcutRaw.targetMimeType === 'string'
          ? shortcutRaw.targetMimeType
          : undefined;

      const children = obj.children
        ? sanitizeServerSharedItems(obj.children, depth + 1)
        : undefined;

      result.push({
        id,
        name,
        mimeType,
        ...(typeof obj.size === 'string' && obj.size ? { size: obj.size } : {}),
        ...(typeof obj.modifiedTime === 'string' && obj.modifiedTime
          ? { modifiedTime: obj.modifiedTime }
          : {}),
        ...(typeof obj.thumbnailLink === 'string' && isTrustedGoogleThumbnailUrl(obj.thumbnailLink)
          ? { thumbnailLink: obj.thumbnailLink }
          : {}),
        ...(typeof obj.webViewLink === 'string' && obj.webViewLink.startsWith('https://')
          ? { webViewLink: obj.webViewLink }
          : {}),
        ...(typeof obj.sourceAccountId === 'string' && obj.sourceAccountId
          ? { sourceAccountId: obj.sourceAccountId.slice(0, 128) }
          : {}),
        ...(obj.isolated === true ? { isolated: true } : {}),
        ...(obj.storageOrigin === 'drive-copy' || obj.storageOrigin === 'external'
          ? { storageOrigin: obj.storageOrigin }
          : {}),
        ...(typeof obj.chunkCount === 'number' &&
        Number.isFinite(obj.chunkCount) &&
        obj.chunkCount > 0
          ? { chunkCount: Math.floor(obj.chunkCount) }
          : {}),
        ...(shortcutTargetId || shortcutTargetMimeType
          ? {
              shortcutDetails: {
                ...(shortcutTargetId ? { targetId: shortcutTargetId } : {}),
                ...(shortcutTargetMimeType ? { targetMimeType: shortcutTargetMimeType } : {}),
              },
            }
          : {}),
        addedAt:
          typeof obj.addedAt === 'number' && Number.isFinite(obj.addedAt) ? obj.addedAt : Date.now(),
        ...(children && children.length > 0 ? { children } : {}),
      });
      if (result.length >= 2500) break;
    }
    return result;
  }

  function registerIsolatedItemsRecursive(items: ServerSharedItem[], forceAll = false) {
    for (const item of items) {
      const isIsolated = forceAll || item.isolated === true;
      if (isIsolated && item.id) {
        serverIsolatedItemIds.add(item.id);
        if (item.shortcutDetails?.targetId) {
          serverIsolatedItemIds.add(item.shortcutDetails.targetId);
        }
      }
      if (Array.isArray(item.children) && item.children.length > 0) {
        registerIsolatedItemsRecursive(item.children, isIsolated);
      }
    }
  }

  function rebuildShareCodeIndex() {
    sharedCodeToId.clear();
    serverIsolatedItemIds.clear();
    for (const [id, col] of sharedCollectionsById.entries()) {
      const norm = normalizeShareCodeServer(col.code);
      if (isValidShareCodeServer(norm)) {
        sharedCodeToId.set(norm, id);
      }
      registerIsolatedItemsRecursive(col.items);
    }
  }

  function loadSharedCollectionsFromDisk() {
    try {
      if (!fs.existsSync(SHARE_DATA_FILE)) return;
      const raw = fs.readFileSync(SHARE_DATA_FILE, 'utf8');
      const parsed = JSON.parse(raw) as unknown;
      if (!Array.isArray(parsed)) return;
      sharedCollectionsById.clear();
      for (const row of parsed) {
        if (!row || typeof row !== 'object') continue;
        const obj = row as Record<string, unknown>;
        const id = typeof obj.id === 'string' ? obj.id.trim() : '';
        const code = typeof obj.code === 'string' ? obj.code.trim().toUpperCase() : '';
        const ownerUid = typeof obj.ownerUid === 'string' ? obj.ownerUid.trim() : '';
        const name = typeof obj.name === 'string' ? obj.name.trim() : '';
        if (!id || !isValidShareCodeServer(normalizeShareCodeServer(code)) || !ownerUid || !name) {
          continue;
        }
        sharedCollectionsById.set(id, {
          id,
          code,
          name: name.slice(0, 180),
          ...(typeof obj.description === 'string' && obj.description.trim()
            ? { description: obj.description.trim().slice(0, 500) }
            : {}),
          ownerUid,
          createdAt:
            typeof obj.createdAt === 'number' && Number.isFinite(obj.createdAt)
              ? obj.createdAt
              : Date.now(),
          updatedAt:
            typeof obj.updatedAt === 'number' && Number.isFinite(obj.updatedAt)
              ? obj.updatedAt
              : Date.now(),
          items: sanitizeServerSharedItems(obj.items),
        });
      }
      rebuildShareCodeIndex();
    } catch {
      // Ignore corrupt disk store on boot
    }
  }

  function persistSharedCollectionsToDisk() {
    try {
      fs.mkdirSync(SHARE_DATA_DIR, { recursive: true });
      const tmpPath = `${SHARE_DATA_FILE}.tmp`;
      const list = Array.from(sharedCollectionsById.values());
      fs.writeFileSync(tmpPath, JSON.stringify(list), { encoding: 'utf8', mode: 0o600 });
      fs.renameSync(tmpPath, SHARE_DATA_FILE);
    } catch {
      // Ignore disk write failure
    }
  }

  loadSharedCollectionsFromDisk();

  function toPublicSharedItems(items: ServerSharedItem[]): Array<Record<string, unknown>> {
    return items.map((item) => ({
      id: item.id,
      name: item.name,
      mimeType: item.mimeType,
      ...(item.size ? { size: item.size } : {}),
      ...(item.modifiedTime ? { modifiedTime: item.modifiedTime } : {}),
      ...(item.shortcutDetails ? { shortcutDetails: item.shortcutDetails } : {}),
      addedAt: item.addedAt,
      ...(Array.isArray(item.children) ? { children: toPublicSharedItems(item.children) } : {}),
    }));
  }

  function toPublicSharedCollection(col: ServerSharedCollection) {
    return {
      id: col.id,
      code: col.code,
      name: col.name,
      ...(col.description ? { description: col.description } : {}),
      createdAt: col.createdAt,
      updatedAt: col.updatedAt,
      items: toPublicSharedItems(col.items),
    };
  }

  async function crawlFolderTreeItems(
    drive: drive_v3.Drive,
    rootFolderId: string,
    sourceAccountId?: string,
    depth = 0,
    budget = { remaining: 1500 },
    visited = new Set<string>()
  ): Promise<ServerSharedItem[]> {
    if (depth > 10 || budget.remaining <= 0 || visited.has(rootFolderId)) {
      return [];
    }
    visited.add(rootFolderId);
    const items: ServerSharedItem[] = [];
    let pageToken: string | undefined;

    do {
      const listRes = await listDriveFilesPage(
        drive,
        `'${rootFolderId}' in parents and trashed = false`,
        'nextPageToken, files(id, name, mimeType, size, modifiedTime, thumbnailLink, webViewLink, shortcutDetails(targetId, targetMimeType))',
        pageToken,
        1000
      );
      for (const f of listRes.data.files || []) {
        if (!f.id || !f.mimeType || budget.remaining <= 0) continue;
        budget.remaining -= 1;
        const effId =
          f.mimeType === SHORTCUT_MIME &&
          f.shortcutDetails?.targetId &&
          isValidDriveId(f.shortcutDetails.targetId)
            ? f.shortcutDetails.targetId
            : f.id;
        const effMime =
          f.mimeType === SHORTCUT_MIME && f.shortcutDetails?.targetMimeType
            ? f.shortcutDetails.targetMimeType
            : f.mimeType;

        let children: ServerSharedItem[] | undefined;
        if (effMime === FOLDER_MIME && isValidDriveId(effId)) {
          children = await crawlFolderTreeItems(
            drive,
            effId,
            sourceAccountId,
            depth + 1,
            budget,
            visited
          );
        }

        items.push({
          id: f.id,
          name: f.name || 'Plik',
          mimeType: f.mimeType,
          ...(f.size ? { size: f.size } : {}),
          ...(f.modifiedTime ? { modifiedTime: f.modifiedTime } : {}),
          ...(f.thumbnailLink ? { thumbnailLink: f.thumbnailLink } : {}),
          ...(f.webViewLink ? { webViewLink: f.webViewLink } : {}),
          ...(sourceAccountId ? { sourceAccountId } : {}),
          ...(f.shortcutDetails?.targetId || f.shortcutDetails?.targetMimeType
            ? {
                shortcutDetails: {
                  ...(f.shortcutDetails.targetId ? { targetId: f.shortcutDetails.targetId } : {}),
                  ...(f.shortcutDetails.targetMimeType
                    ? { targetMimeType: f.shortcutDetails.targetMimeType }
                    : {}),
                },
              }
            : {}),
          addedAt: Date.now(),
          ...(children ? { children } : {}),
        });
      }
      pageToken = listRes.data.nextPageToken || undefined;
    } while (pageToken && budget.remaining > 0);

    return items;
  }

  function sanitizeZipSegment(raw: string): string {
    const cleaned = raw
      .replace(/[\x00-\x1f\x7f<>:"/\\|?*]+/g, '_')
      .replace(/^\.+/, '')
      .trim();
    return cleaned || 'plik';
  }

  function deduplicateZipPath(rawPath: string, usedPaths: Set<string>): string {
    const cleanSegments = rawPath
      .split('/')
      .filter((seg) => seg && seg !== '.' && seg !== '..')
      .map(sanitizeZipSegment);
    let candidate = cleanSegments.join('/') || 'plik';
    if (!usedPaths.has(candidate.toLowerCase())) {
      usedPaths.add(candidate.toLowerCase());
      return candidate;
    }

    const lastSlash = candidate.lastIndexOf('/');
    const dir = lastSlash >= 0 ? candidate.slice(0, lastSlash + 1) : '';
    const file = lastSlash >= 0 ? candidate.slice(lastSlash + 1) : candidate;
    const dotIdx = file.lastIndexOf('.');
    const base = dotIdx > 0 ? file.slice(0, dotIdx) : file;
    const ext = dotIdx > 0 ? file.slice(dotIdx) : '';
    let counter = 2;
    while (counter < 10000) {
      const nextCandidate = `${dir}${base} (${counter})${ext}`;
      if (!usedPaths.has(nextCandidate.toLowerCase())) {
        usedPaths.add(nextCandidate.toLowerCase());
        return nextCandidate;
      }
      counter += 1;
    }
    usedPaths.add(candidate.toLowerCase());
    return candidate;
  }

  async function pipeZipEntriesToResponse(
    res: Response,
    zipFileName: string,
    entries: Array<{ archivePath: string; openStream: () => Promise<Readable> }>,
    req: Request
  ) {
    let clientClosed = false;
    req.on('close', () => {
      if (!res.writableEnded) {
        clientClosed = true;
      }
    });

    res.setHeader('Content-Type', 'application/zip');
    res.setHeader(
      'Content-Disposition',
      buildContentDisposition('attachment', zipFileName)
    );
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');

    const zip = new Zip((err, data, final) => {
      if (clientClosed || res.writableEnded) return;
      if (err) {
        res.end();
        return;
      }
      if (data && data.length > 0) {
        res.write(Buffer.from(data));
      }
      if (final) {
        res.end();
      }
    });

    const usedPaths = new Set<string>();
    for (const entry of entries) {
      if (clientClosed || res.writableEnded) break;
      const finalPath = deduplicateZipPath(entry.archivePath, usedPaths);
      let fileStream: Readable | null = null;
      try {
        fileStream = await entry.openStream();
      } catch {
        continue;
      }

      await new Promise<void>((resolve) => {
        const zipEntry = new ZipPassThrough(finalPath);
        zip.add(zipEntry);
        let ended = false;
        const finish = () => {
          if (ended) return;
          ended = true;
          resolve();
        };

        fileStream!.on('data', (chunk: Buffer | Uint8Array) => {
          if (clientClosed || res.writableEnded) {
            fileStream?.destroy();
            finish();
            return;
          }
          const uint8 =
            chunk instanceof Uint8Array
              ? chunk
              : new Uint8Array(Buffer.from(chunk));
          zipEntry.push(uint8, false);
        });

        fileStream!.on('end', () => {
          zipEntry.push(new Uint8Array(0), true);
          finish();
        });

        fileStream!.on('error', () => {
          zipEntry.push(new Uint8Array(0), true);
          finish();
        });
      });
    }

    if (!clientClosed && !res.writableEnded) {
      zip.end();
    }
  }

  function extractConfirmParamsFromDriveHtml(html: string): Record<string, string> {
    const params: Record<string, string> = {};
    const hiddenRegex =
      /<input[^>]+type=["']hidden["'][^>]*>/gi;
    const matches = html.match(hiddenRegex) || [];
    for (const tag of matches) {
      const nameMatch = tag.match(/name=["']([^"']+)["']/i);
      const valMatch = tag.match(/value=["']([^"']*)["']/i);
      if (nameMatch?.[1] && valMatch?.[1] !== undefined) {
        params[nameMatch[1]] = valMatch[1];
      }
    }
    return params;
  }

  async function fetchPublicGoogleDriveMediaStream(
    fileId: string,
    mimeType: string,
    signal?: AbortSignal,
    rangeHeader?: string
  ): Promise<{
    stream: Readable;
    contentType: string;
    contentLength: string | null;
    contentRange: string | null;
    status: number;
  }> {
    const cleanId = encodeURIComponent(fileId);
    let url = `https://drive.usercontent.google.com/download?id=${cleanId}&export=download&confirm=t`;
    if (mimeType === 'application/vnd.google-apps.document') {
      url = `https://docs.google.com/document/d/${cleanId}/export?format=pdf`;
    } else if (mimeType === 'application/vnd.google-apps.spreadsheet') {
      url = `https://docs.google.com/spreadsheets/d/${cleanId}/export?format=xlsx`;
    } else if (mimeType === 'application/vnd.google-apps.presentation') {
      url = `https://docs.google.com/presentation/d/${cleanId}/export?format=pdf`;
    } else if (mimeType === 'application/vnd.google-apps.drawing') {
      url = `https://docs.google.com/drawings/d/${cleanId}/export/png`;
    }

    const reqHeaders = rangeHeader ? { Range: rangeHeader } : undefined;
    let resp = await fetch(url, { redirect: 'follow', headers: reqHeaders, signal });
    const cType = (resp.headers.get('content-type') || '').toLowerCase();

    if (resp.ok && cType.includes('text/html') && !mimeType.startsWith('text/html')) {
      const html = await resp.text();
      const hidden = extractConfirmParamsFromDriveHtml(html);
      const retryUrl = new URL('https://drive.usercontent.google.com/download');
      retryUrl.searchParams.set('id', fileId);
      retryUrl.searchParams.set('export', 'download');
      retryUrl.searchParams.set('confirm', hidden.confirm || 't');
      if (hidden.uuid) {
        retryUrl.searchParams.set('uuid', hidden.uuid);
      }
      if (hidden.at) {
        retryUrl.searchParams.set('at', hidden.at);
      }
      resp = await fetch(retryUrl.toString(), { redirect: 'follow', headers: reqHeaders, signal });
      const retryType = (resp.headers.get('content-type') || '').toLowerCase();
      if (!resp.ok || retryType.includes('text/html') || !resp.body) {
        throw new Error('Plik nie jest publicznie dostępny w Google Drive.');
      }
    } else if (!resp.ok || !resp.body) {
      const fallbackResp = await fetch(
        `https://drive.google.com/uc?export=download&id=${cleanId}&confirm=t`,
        { redirect: 'follow', headers: reqHeaders, signal }
      );
      const fbType = (fallbackResp.headers.get('content-type') || '').toLowerCase();
      if (!fallbackResp.ok || !fallbackResp.body || (fbType.includes('text/html') && !mimeType.startsWith('text/html'))) {
        throw new Error(`Nie udało się pobrać pliku z Dysku Google (HTTP ${fallbackResp.status}).`);
      }
      resp = fallbackResp;
    }

    return {
      stream: Readable.fromWeb(resp.body as unknown as import('stream/web').ReadableStream),
      contentType: resp.headers.get('content-type') || mimeType || 'application/octet-stream',
      contentLength: resp.headers.get('content-length'),
      contentRange: resp.headers.get('content-range'),
      status: resp.status,
    };
  }

  function getCollectionFallbackCandidates(collection: ServerSharedCollection, sourceAccountId?: string) {
    const candidates: DriveCandidate[] = [];
    const seen = new Set<string>();
    const ownerTokens = ownerOAuthTokenMemory.get(collection.ownerUid);
    if (ownerTokens) {
      const preferred = sourceAccountId ? ownerTokens.byAccountId[sourceAccountId] : null;
      if (preferred && !seen.has(preferred)) {
        seen.add(preferred);
        candidates.push({ drive: getDriveClientForToken(preferred), oauthToken: preferred });
      }
      if (ownerTokens.defaultToken && !seen.has(ownerTokens.defaultToken)) {
        seen.add(ownerTokens.defaultToken);
        candidates.push({
          drive: getDriveClientForToken(ownerTokens.defaultToken),
          oauthToken: ownerTokens.defaultToken,
        });
      }
      for (const tok of Object.values(ownerTokens.byAccountId)) {
        if (tok && !seen.has(tok)) {
          seen.add(tok);
          candidates.push({ drive: getDriveClientForToken(tok), oauthToken: tok });
        }
      }
    }
    const { drive: saDrive } = getDriveClient();
    if (saDrive) {
      candidates.push({ drive: saDrive, oauthToken: null });
    }
    return candidates;
  }

  function sliceBufferWithRange(
    buffer: Buffer,
    contentType: string,
    rangeHeader?: string
  ): {
    stream: Readable;
    contentType: string;
    contentLength: string;
    contentRange?: string;
    status: number;
  } {
    const total = buffer.length;
    if (rangeHeader && rangeHeader.startsWith('bytes=') && total > 0) {
      const rangeSpec = rangeHeader.slice(6).split(',')[0]?.trim() || '';
      const [startStr, endStr] = rangeSpec.split('-');
      let start = startStr ? Number(startStr) : 0;
      let end = endStr ? Number(endStr) : total - 1;
      if (!startStr && endStr) {
        const suffixLen = Number(endStr);
        start = Number.isFinite(suffixLen) ? Math.max(0, total - suffixLen) : 0;
        end = total - 1;
      }
      if (Number.isFinite(start) && Number.isFinite(end) && start >= 0 && start <= end && start < total) {
        const clampedEnd = Math.min(total - 1, end);
        const sliced = buffer.subarray(start, clampedEnd + 1);
        return {
          stream: Readable.from(sliced),
          contentType,
          contentLength: String(sliced.length),
          contentRange: `bytes ${start}-${clampedEnd}/${total}`,
          status: 206,
        };
      }
    }
    return {
      stream: Readable.from(buffer),
      contentType,
      contentLength: String(total),
      status: 200,
    };
  }

  async function fetchPublicMediaBufferFromRtdb(
    code: string,
    fileId: string,
    preferThumb = false
  ): Promise<{ buffer: Buffer; contentType: string } | null> {
    const norm = normalizeShareCodeServer(code);
    if (!isValidShareCodeServer(norm) || !isValidDriveId(fileId) || fileId === 'root') {
      return null;
    }
    try {
      const resp = await fetch(
        `${PUBLIC_FIREBASE_RTDB_URL}/dualdrive/publicMedia/${encodeURIComponent(norm)}/${encodeURIComponent(fileId)}.json`
      );
      if (!resp.ok) return null;
      const raw = (await resp.json()) as Record<string, unknown> | null;
      if (!raw || typeof raw !== 'object') return null;

      let dataUrl = '';
      if (preferThumb) {
        dataUrl =
          (typeof raw.thumbDataUrl === 'string' && raw.thumbDataUrl) ||
          (typeof raw.mediaDataUrl === 'string' && raw.mediaDataUrl) ||
          '';
      } else {
        dataUrl = typeof raw.mediaDataUrl === 'string' && raw.mediaDataUrl ? raw.mediaDataUrl : '';
        if (!dataUrl && typeof raw.chunkCount === 'number' && raw.chunkCount > 0) {
          const chunksResp = await fetch(
            `${PUBLIC_FIREBASE_RTDB_URL}/dualdrive/publicMediaChunks/${encodeURIComponent(
              norm
            )}/${encodeURIComponent(fileId)}.json`
          );
          if (chunksResp.ok) {
            const chunksRaw = (await chunksResp.json()) as unknown;
            if (Array.isArray(chunksRaw)) {
              dataUrl = chunksRaw.filter((c): c is string => typeof c === 'string').join('');
            } else if (chunksRaw && typeof chunksRaw === 'object') {
              dataUrl = Object.entries(chunksRaw as Record<string, unknown>)
                .map(([k, v]) => ({ idx: Number(k), val: typeof v === 'string' ? v : '' }))
                .filter((e) => Number.isFinite(e.idx) && e.val.length > 0)
                .sort((a, b) => a.idx - b.idx)
                .map((e) => e.val)
                .join('');
            }
          }
        }
        if (!dataUrl && typeof raw.thumbDataUrl === 'string' && raw.thumbDataUrl) {
          dataUrl = raw.thumbDataUrl;
        }
      }

      if (!dataUrl || !dataUrl.startsWith('data:')) return null;
      const commaIdx = dataUrl.indexOf(',');
      if (commaIdx === -1) return null;
      const header = dataUrl.slice(0, commaIdx);
      const body = dataUrl.slice(commaIdx + 1);
      const mimeMatch = header.match(/^data:([^;]+)/i);
      const rawMime = (mimeMatch?.[1] || 'application/octet-stream').trim().toLowerCase();
      const contentType =
        rawMime === 'image/svg+xml' || rawMime === 'text/html'
          ? 'application/octet-stream'
          : rawMime;
      const buffer = /;base64$/i.test(header)
        ? Buffer.from(body, 'base64')
        : Buffer.from(decodeURIComponent(body), 'utf8');
      if (buffer.length === 0) return null;
      return { buffer, contentType };
    } catch {
      return null;
    }
  }

  async function openSharedItemStream(
    item: ServerSharedItem,
    collection: ServerSharedCollection,
    signal?: AbortSignal,
    rangeHeader?: string
  ): Promise<{
    stream: Readable;
    contentType: string;
    contentLength: string | null;
    contentRange?: string | null;
    status?: number;
    exportExt?: string;
  }> {
    const isExternalOnly = item.storageOrigin === 'external' || item.id.startsWith('ext-');
    if (isExternalOnly) {
      const rtdbMedia = await fetchPublicMediaBufferFromRtdb(collection.code, item.id, false);
      if (rtdbMedia) {
        return sliceBufferWithRange(rtdbMedia.buffer, rtdbMedia.contentType, rangeHeader);
      }
      throw new Error('Nie znaleziono pliku w pamięci udostępnionego folderu.');
    }

    const targetId =
      item.mimeType === SHORTCUT_MIME &&
      item.shortcutDetails?.targetId &&
      isValidDriveId(item.shortcutDetails.targetId)
        ? item.shortcutDetails.targetId
        : item.id;
    const effMime =
      item.mimeType === SHORTCUT_MIME && item.shortcutDetails?.targetMimeType
        ? item.shortcutDetails.targetMimeType
        : item.mimeType;

    // 1) Try public unauthenticated Google Drive download first if not Google Workspace native doc
    try {
      const pub = await fetchPublicGoogleDriveMediaStream(targetId, effMime, signal, rangeHeader);
      const exportExt =
        effMime === 'application/vnd.google-apps.document' ||
        effMime === 'application/vnd.google-apps.presentation'
          ? '.pdf'
          : effMime === 'application/vnd.google-apps.spreadsheet'
          ? '.xlsx'
          : effMime === 'application/vnd.google-apps.drawing'
          ? '.png'
          : undefined;
      return { ...pub, exportExt };
    } catch {
      // Fall back to Service Account or owner's server-cached OAuth token
    }

    const candidates = getCollectionFallbackCandidates(collection, item.sourceAccountId);
    const { auth: saAuth } = getDriveClient();
    for (const candidate of candidates) {
      try {
        const exportSpec = GOOGLE_EXPORT_MAP[effMime];
        if (exportSpec) {
          const expRes = await candidate.drive.files.export(
            { fileId: targetId, mimeType: exportSpec.mimeType },
            { responseType: 'stream' }
          );
          return {
            stream: expRes.data as unknown as Readable,
            contentType: exportSpec.mimeType,
            contentLength: null,
            exportExt: exportSpec.extension,
          };
        }
        const token =
          candidate.oauthToken || (saAuth ? await getCachedGoogleAccessToken(saAuth) : null);
        if (token) {
          const upstream = await fetch(
            `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
              targetId
            )}?alt=media&supportsAllDrives=true`,
            {
              headers: {
                Authorization: `Bearer ${token}`,
                ...(rangeHeader ? { Range: rangeHeader } : {}),
              },
              signal,
            }
          );
          if (upstream.ok && upstream.body) {
            return {
              stream: Readable.fromWeb(
                upstream.body as unknown as import('stream/web').ReadableStream
              ),
              contentType: upstream.headers.get('content-type') || effMime || 'application/octet-stream',
              contentLength: upstream.headers.get('content-length'),
              contentRange: upstream.headers.get('content-range'),
              status: upstream.status,
            };
          }
        }
        const mediaRes = await candidate.drive.files.get(
          { fileId: targetId, alt: 'media', supportsAllDrives: true },
          { responseType: 'stream' }
        );
        return {
          stream: mediaRes.data as unknown as Readable,
          contentType: effMime || 'application/octet-stream',
          contentLength: item.size || null,
        };
      } catch {
        // Try next candidate
      }
    }

    const rtdbMedia = await fetchPublicMediaBufferFromRtdb(collection.code, item.id, false);
    if (rtdbMedia) {
      return sliceBufferWithRange(rtdbMedia.buffer, rtdbMedia.contentType, rangeHeader);
    }

    throw new Error('Nie udało się odczytać pliku z Dysku Google.');
  }

  // Authenticated recursive folder tree crawl for Shared Collection snapshots
  app.get('/api/drive/folder-tree/:folderId', requireDrive, async (req: Request, res: Response) => {
    const folderId = req.params.folderId;
    if (!isValidDriveId(folderId) || folderId === 'root') {
      res.status(400).json({ error: 'Nieprawidłowe ID folderu.' });
      return;
    }
    const sourceAccountId =
      typeof req.query.accountId === 'string' ? req.query.accountId.trim() : undefined;
    const candidates = getDriveCandidatesForReq(req);
    try {
      const { result: items } = await runDriveReadWithFallback(candidates, ({ drive }) =>
        crawlFolderTreeItems(drive, folderId, sourceAccountId)
      );
      res.json({ items });
    } catch (err) {
      const parsed = extractDriveErrorMessage(err);
      res.status(parsed.status).json({ error: parsed.message });
    }
  });

  // Authenticated ZIP download for whole folders or multi-file selections
  app.post('/api/drive/download-zip', requireDrive, async (req: Request, res: Response) => {
    const rawItems = Array.isArray(req.body?.items) ? req.body.items : [];
    const tokensByAccountId =
      req.body?.tokensByAccountId && typeof req.body.tokensByAccountId === 'object'
        ? (req.body.tokensByAccountId as Record<string, unknown>)
        : {};
    const requestedZipName =
      typeof req.body?.zipName === 'string' && req.body.zipName.trim()
        ? req.body.zipName.trim().slice(0, 120)
        : formatServerDualDriveZipName();
    const zipFileName = requestedZipName.toLowerCase().endsWith('.zip')
      ? requestedZipName
      : `${requestedZipName}.zip`;

    interface ZipRequestItem {
      id: string;
      name: string;
      mimeType: string;
      sourceAccountId?: string;
      oauthToken?: string;
      shortcutDetails?: { targetId?: string; targetMimeType?: string };
    }

    const items: ZipRequestItem[] = rawItems
      .filter((x: unknown): x is ZipRequestItem =>
        Boolean(x && typeof x === 'object' && isValidDriveId((x as { id?: unknown }).id))
      )
      .slice(0, 200);

    if (items.length === 0) {
      res.status(400).json({ error: 'Brak elementów do spakowania w ZIP.' });
      return;
    }

    const saAuth = getAuthFromReq(req);
    const entries: Array<{ archivePath: string; openStream: () => Promise<Readable> }> = [];
    const MAX_ZIP_FILES = 1500;

    const resolveCandidatesForSource = (accountId?: string, explicitTok?: string) => {
      const tokFromMap =
        accountId && typeof tokensByAccountId[accountId] === 'string'
          ? (tokensByAccountId[accountId] as string)
          : null;
      return getDriveCandidatesForReq(req, sanitizeOAuthToken(explicitTok) || tokFromMap);
    };

    const pushFileEntry = (
      fileId: string,
      archivePath: string,
      mimeType: string,
      candidates: DriveCandidate[]
    ) => {
      if (entries.length >= MAX_ZIP_FILES) return;
      const exportSpec = GOOGLE_EXPORT_MAP[mimeType];
      const finalArchivePath =
        exportSpec && !archivePath.toLowerCase().endsWith(exportSpec.extension)
          ? `${archivePath}${exportSpec.extension}`
          : archivePath;

      entries.push({
        archivePath: finalArchivePath,
        openStream: async () => {
          const { result } = await runDriveReadWithFallback(
            candidates,
            async ({ drive, oauthToken }) => {
              if (exportSpec) {
                const expRes = await drive.files.export(
                  { fileId, mimeType: exportSpec.mimeType },
                  { responseType: 'stream' }
                );
                return expRes.data as unknown as Readable;
              }
              const token =
                oauthToken || (saAuth ? await getCachedGoogleAccessToken(saAuth) : null);
              if (token) {
                const upstream = await fetch(
                  `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
                    fileId
                  )}?alt=media&supportsAllDrives=true`,
                  { headers: { Authorization: `Bearer ${token}` } }
                );
                if (!upstream.ok || !upstream.body) {
                  const err = new Error(`HTTP ${upstream.status}`) as Error & { status?: number };
                  err.status = upstream.status;
                  throw err;
                }
                return Readable.fromWeb(
                  upstream.body as unknown as import('stream/web').ReadableStream
                );
              }
              const mediaRes = await drive.files.get(
                { fileId, alt: 'media', supportsAllDrives: true },
                { responseType: 'stream' }
              );
              return mediaRes.data as unknown as Readable;
            }
          );
          return result;
        },
      });
    };

    const expandFolderForZip = async (
      folderId: string,
      prefixPath: string,
      candidates: DriveCandidate[],
      visited = new Set<string>()
    ) => {
      if (visited.has(folderId) || entries.length >= MAX_ZIP_FILES) return;
      visited.add(folderId);

      const { result: children } = await runDriveReadWithFallback(candidates, async ({ drive }) => {
        const list: drive_v3.Schema$File[] = [];
        let pageToken: string | undefined;
        do {
          const listRes = await listDriveFilesPage(
            drive,
            `'${folderId}' in parents and trashed = false`,
            'nextPageToken, files(id, name, mimeType, shortcutDetails(targetId, targetMimeType))',
            pageToken,
            1000
          );
          list.push(...(listRes.data.files || []));
          pageToken = listRes.data.nextPageToken || undefined;
        } while (pageToken && list.length < MAX_ZIP_FILES);
        return list;
      });

      for (const child of children) {
        if (!child.id || entries.length >= MAX_ZIP_FILES) break;
        const childMime =
          child.mimeType === SHORTCUT_MIME && child.shortcutDetails?.targetMimeType
            ? child.shortcutDetails.targetMimeType
            : child.mimeType || 'application/octet-stream';
        const childTargetId =
          child.mimeType === SHORTCUT_MIME &&
          child.shortcutDetails?.targetId &&
          isValidDriveId(child.shortcutDetails.targetId)
            ? child.shortcutDetails.targetId
            : child.id;
        const childName = sanitizeZipSegment(child.name || 'plik');
        const childPath = prefixPath ? `${prefixPath}/${childName}` : childName;

        if (childMime === FOLDER_MIME) {
          await expandFolderForZip(childTargetId, childPath, candidates, visited);
        } else {
          pushFileEntry(childTargetId, childPath, childMime, candidates);
        }
      }
    };

    try {
      for (const item of items) {
        if (entries.length >= MAX_ZIP_FILES) break;
        const candidates = resolveCandidatesForSource(item.sourceAccountId, item.oauthToken);
        const effMime =
          item.mimeType === SHORTCUT_MIME && item.shortcutDetails?.targetMimeType
            ? item.shortcutDetails.targetMimeType
            : item.mimeType || 'application/octet-stream';
        const effId =
          item.mimeType === SHORTCUT_MIME &&
          item.shortcutDetails?.targetId &&
          isValidDriveId(item.shortcutDetails.targetId)
            ? item.shortcutDetails.targetId
            : item.id;
        const safeName = sanitizeZipSegment(item.name || 'plik');

        if (effMime === FOLDER_MIME) {
          await expandFolderForZip(effId, safeName, candidates);
        } else {
          pushFileEntry(effId, safeName, effMime, candidates);
        }
      }

      if (entries.length === 0) {
        res.status(404).json({ error: 'Wybrane foldery są puste — brak plików do pobrania.' });
        return;
      }

      await pipeZipEntriesToResponse(res, zipFileName, entries, req);
    } catch (err) {
      const parsed = extractDriveErrorMessage(err);
      if (!res.headersSent) {
        res.status(parsed.status).json({ error: parsed.message });
      } else if (!res.writableEnded) {
        res.end();
      }
    }
  });

  // Short-lived download tickets so iOS Safari & Android Chrome can use native browser downloads
  app.post('/api/drive/download-ticket', requireDrive, (req: Request, res: Response) => {
    pruneExpiredDownloadTickets();
    const kind = req.body?.kind === 'zip' ? 'zip' : 'file';
    const saAuth = getAuthFromReq(req);

    if (kind === 'file') {
      const fileId = typeof req.body?.fileId === 'string' ? req.body.fileId.trim() : '';
      if (!isValidDriveId(fileId) || fileId === 'root') {
        res.status(400).json({ error: 'Nieprawidłowe ID pliku.' });
        return;
      }
      const ticketId = crypto.randomBytes(20).toString('hex');
      driveDownloadTickets.set(ticketId, {
        kind: 'file',
        fileId,
        fileCandidates: getDriveCandidatesForReq(req, sanitizeOAuthToken(req.body?.oauthToken)),
        saAuth,
        expiresAt: Date.now() + 180_000,
      });
      res.json({ ticketUrl: `/api/download-ticket/${ticketId}` });
      return;
    }

    const rawItems = Array.isArray(req.body?.items) ? req.body.items : [];
    const tokensByAccountId =
      req.body?.tokensByAccountId && typeof req.body.tokensByAccountId === 'object'
        ? (req.body.tokensByAccountId as Record<string, unknown>)
        : {};
    const requestedZipName =
      typeof req.body?.zipName === 'string' && req.body.zipName.trim()
        ? req.body.zipName.trim().slice(0, 120)
        : formatServerDualDriveZipName();
    const zipFileName = requestedZipName.toLowerCase().endsWith('.zip')
      ? requestedZipName
      : `${requestedZipName}.zip`;

    const zipItems: NonNullable<DriveDownloadTicket['zipItems']> = rawItems
      .filter((x: unknown): x is Record<string, unknown> =>
        Boolean(x && typeof x === 'object' && isValidDriveId((x as { id?: unknown }).id))
      )
      .slice(0, 200)
      .map((x: Record<string, unknown>) => {
        const sourceAccountId =
          typeof x.sourceAccountId === 'string' ? x.sourceAccountId : undefined;
        const explicitTok = typeof x.oauthToken === 'string' ? x.oauthToken : undefined;
        const tokFromMap =
          sourceAccountId && typeof tokensByAccountId[sourceAccountId] === 'string'
            ? (tokensByAccountId[sourceAccountId] as string)
            : null;
        return {
          id: String(x.id),
          name: typeof x.name === 'string' && x.name.trim() ? x.name : 'plik',
          mimeType: typeof x.mimeType === 'string' ? x.mimeType : 'application/octet-stream',
          sourceAccountId,
          oauthToken: explicitTok,
          shortcutDetails:
            x.shortcutDetails && typeof x.shortcutDetails === 'object'
              ? (x.shortcutDetails as { targetId?: string; targetMimeType?: string })
              : undefined,
          candidates: getDriveCandidatesForReq(req, sanitizeOAuthToken(explicitTok) || tokFromMap),
        };
      });

    if (zipItems.length === 0) {
      res.status(400).json({ error: 'Brak elementów do spakowania w ZIP.' });
      return;
    }

    const ticketId = crypto.randomBytes(20).toString('hex');
    driveDownloadTickets.set(ticketId, {
      kind: 'zip',
      zipFileName,
      zipItems,
      saAuth,
      expiresAt: Date.now() + 180_000,
    });
    res.json({ ticketUrl: `/api/download-ticket/${ticketId}` });
  });

  app.get('/api/download-ticket/:ticketId', async (req: Request, res: Response) => {
    pruneExpiredDownloadTickets();
    const ticketId = (req.params.ticketId || '').trim();
    const ticket = driveDownloadTickets.get(ticketId);
    if (!ticket || ticket.expiresAt < Date.now()) {
      res.status(404).json({ error: 'Link pobierania wygasł. Spróbuj ponownie.' });
      return;
    }

    if (ticket.kind === 'file' && ticket.fileId) {
      await streamAuthenticatedDriveFile({
        fileId: ticket.fileId,
        forceDownload: true,
        authUserUid: 'ticket',
        candidates: ticket.fileCandidates || [],
        saAuth: ticket.saAuth,
        req,
        res,
      });
      return;
    }

    const zipItems = ticket.zipItems || [];
    const zipFileName = ticket.zipFileName || `${formatServerDualDriveZipName()}.zip`;
    const entries: Array<{ archivePath: string; openStream: () => Promise<Readable> }> = [];
    const MAX_ZIP_FILES = 1500;

    const pushTicketFileEntry = (
      fileId: string,
      archivePath: string,
      mimeType: string,
      candidates: DriveCandidate[]
    ) => {
      if (entries.length >= MAX_ZIP_FILES) return;
      const exportSpec = GOOGLE_EXPORT_MAP[mimeType];
      const finalArchivePath =
        exportSpec && !archivePath.toLowerCase().endsWith(exportSpec.extension)
          ? `${archivePath}${exportSpec.extension}`
          : archivePath;
      entries.push({
        archivePath: finalArchivePath,
        openStream: async () => {
          const { result } = await runDriveReadWithFallback(
            candidates,
            async ({ drive, oauthToken }) => {
              if (exportSpec) {
                const expRes = await drive.files.export(
                  { fileId, mimeType: exportSpec.mimeType },
                  { responseType: 'stream' }
                );
                return expRes.data as unknown as Readable;
              }
              const token =
                oauthToken ||
                (ticket.saAuth ? await getCachedGoogleAccessToken(ticket.saAuth) : null);
              if (token) {
                const upstream = await fetch(
                  `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
                    fileId
                  )}?alt=media&supportsAllDrives=true`,
                  { headers: { Authorization: `Bearer ${token}` } }
                );
                if (!upstream.ok || !upstream.body) {
                  const err = new Error(`HTTP ${upstream.status}`) as Error & { status?: number };
                  err.status = upstream.status;
                  throw err;
                }
                return Readable.fromWeb(
                  upstream.body as unknown as import('stream/web').ReadableStream
                );
              }
              const mediaRes = await drive.files.get(
                { fileId, alt: 'media', supportsAllDrives: true },
                { responseType: 'stream' }
              );
              return mediaRes.data as unknown as Readable;
            }
          );
          return result;
        },
      });
    };

    const expandTicketFolder = async (
      folderId: string,
      prefixPath: string,
      candidates: DriveCandidate[],
      visited = new Set<string>()
    ) => {
      if (visited.has(folderId) || entries.length >= MAX_ZIP_FILES) return;
      visited.add(folderId);
      const { result: children } = await runDriveReadWithFallback(candidates, async ({ drive }) => {
        const list: drive_v3.Schema$File[] = [];
        let pageToken: string | undefined;
        do {
          const listRes = await listDriveFilesPage(
            drive,
            `'${folderId}' in parents and trashed = false`,
            'nextPageToken, files(id, name, mimeType, shortcutDetails(targetId, targetMimeType))',
            pageToken,
            1000
          );
          list.push(...(listRes.data.files || []));
          pageToken = listRes.data.nextPageToken || undefined;
        } while (pageToken && list.length < MAX_ZIP_FILES);
        return list;
      });
      for (const child of children) {
        if (!child.id || entries.length >= MAX_ZIP_FILES) break;
        const childMime =
          child.mimeType === SHORTCUT_MIME && child.shortcutDetails?.targetMimeType
            ? child.shortcutDetails.targetMimeType
            : child.mimeType || 'application/octet-stream';
        const childTargetId =
          child.mimeType === SHORTCUT_MIME &&
          child.shortcutDetails?.targetId &&
          isValidDriveId(child.shortcutDetails.targetId)
            ? child.shortcutDetails.targetId
            : child.id;
        const childName = sanitizeZipSegment(child.name || 'plik');
        const childPath = prefixPath ? `${prefixPath}/${childName}` : childName;
        if (childMime === FOLDER_MIME) {
          await expandTicketFolder(childTargetId, childPath, candidates, visited);
        } else {
          pushTicketFileEntry(childTargetId, childPath, childMime, candidates);
        }
      }
    };

    try {
      for (const item of zipItems) {
        if (entries.length >= MAX_ZIP_FILES) break;
        const effMime =
          item.mimeType === SHORTCUT_MIME && item.shortcutDetails?.targetMimeType
            ? item.shortcutDetails.targetMimeType
            : item.mimeType || 'application/octet-stream';
        const effId =
          item.mimeType === SHORTCUT_MIME &&
          item.shortcutDetails?.targetId &&
          isValidDriveId(item.shortcutDetails.targetId)
            ? item.shortcutDetails.targetId
            : item.id;
        const safeName = sanitizeZipSegment(item.name || 'plik');
        if (effMime === FOLDER_MIME) {
          await expandTicketFolder(effId, safeName, item.candidates);
        } else {
          pushTicketFileEntry(effId, safeName, effMime, item.candidates);
        }
      }
      if (entries.length === 0) {
        res.status(404).json({ error: 'Wybrane foldery są puste — brak plików do pobrania.' });
        return;
      }
      await pipeZipEntriesToResponse(res, zipFileName, entries, req);
    } catch (err) {
      const parsed = extractDriveErrorMessage(err);
      if (!res.headersSent) {
        res.status(parsed.status).json({ error: parsed.message });
      } else if (!res.writableEnded) {
        res.end();
      }
    }
  });

  // Read owner's Shared Collections from server store (boot hydration fallback)
  app.get('/api/shared-collections/mine', requireAuth, (req: Request, res: Response) => {
    const authUser = (req as Request & { authUser?: AuthenticatedUser }).authUser;
    if (!authUser?.uid) {
      res.status(401).json({ error: 'Wymagane zalogowanie.' });
      return;
    }
    const mine = Array.from(sharedCollectionsById.values())
      .filter((col) => col.ownerUid === authUser.uid)
      .sort((a, b) => b.updatedAt - a.updatedAt);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ collections: mine });
  });

  // Sync owner's Shared Collections to server store (authenticated)
  app.post('/api/shared-collections/sync', requireAuth, (req: Request, res: Response) => {
    const authUser = (req as Request & { authUser?: AuthenticatedUser }).authUser;
    if (!authUser?.uid) {
      res.status(401).json({ error: 'Wymagane zalogowanie.' });
      return;
    }

    const rawCollections = Array.isArray(req.body?.collections) ? req.body.collections : [];
    const forceEmpty = req.body?.forceEmpty === true;
    const accountTokensRaw =
      req.body?.accountTokens && typeof req.body.accountTokens === 'object'
        ? (req.body.accountTokens as Record<string, unknown>)
        : {};
    const defaultDriveToken = sanitizeOAuthToken(req.body?.defaultDriveToken);

    const sanitizedAccountTokens: Record<string, string> = {};
    for (const [accId, rawTok] of Object.entries(accountTokensRaw)) {
      const cleanTok = sanitizeOAuthToken(rawTok);
      if (accId && cleanTok) {
        sanitizedAccountTokens[accId] = cleanTok;
      }
    }
    if (defaultDriveToken || Object.keys(sanitizedAccountTokens).length > 0) {
      ownerOAuthTokenMemory.set(authUser.uid, {
        defaultToken: defaultDriveToken,
        byAccountId: sanitizedAccountTokens,
        updatedAt: Date.now(),
      });
    }

    // Protect persisted collections against accidental empty initial sync before RTDB finishes hydrating
    if (rawCollections.length === 0 && !forceEmpty) {
      const existingCount = Array.from(sharedCollectionsById.values()).filter(
        (c) => c.ownerUid === authUser.uid
      ).length;
      res.json({ ok: true, count: existingCount, preserved: true });
      return;
    }

    // Remove previous collections owned by this user, replace with current snapshot
    for (const [id, existing] of sharedCollectionsById.entries()) {
      if (existing.ownerUid === authUser.uid) {
        sharedCollectionsById.delete(id);
      }
    }

    let syncedCount = 0;
    for (const rawCol of rawCollections) {
      if (!rawCol || typeof rawCol !== 'object') continue;
      const obj = rawCol as Record<string, unknown>;
      const id = typeof obj.id === 'string' ? obj.id.trim() : '';
      const rawCode = typeof obj.code === 'string' ? obj.code.trim().toUpperCase() : '';
      const normCode = normalizeShareCodeServer(rawCode);
      const name = typeof obj.name === 'string' ? obj.name.trim() : '';
      if (!id || !isValidShareCodeServer(normCode) || !name) continue;

      const col: ServerSharedCollection = {
        id,
        code: formatShareCodeServer(rawCode),
        name: name.slice(0, 180),
        ...(typeof obj.description === 'string' && obj.description.trim()
          ? { description: obj.description.trim().slice(0, 500) }
          : {}),
        ownerUid: authUser.uid,
        createdAt:
          typeof obj.createdAt === 'number' && Number.isFinite(obj.createdAt)
            ? obj.createdAt
            : Date.now(),
        updatedAt:
          typeof obj.updatedAt === 'number' && Number.isFinite(obj.updatedAt)
            ? obj.updatedAt
            : Date.now(),
        items: sanitizeServerSharedItems(obj.items),
      };
      sharedCollectionsById.set(id, col);
      syncedCount += 1;
    }

    rebuildShareCodeIndex();
    persistSharedCollectionsToDisk();
    res.json({ ok: true, count: syncedCount });
  });

  // Public unauthenticated API for /shared/:code (with Firebase RTDB publicShares fallback)
  async function resolvePublicCollectionAsync(
    codeParam: string,
    forceRefresh = false
  ): Promise<ServerSharedCollection | null> {
    const norm = normalizeShareCodeServer(codeParam);
    if (!isValidShareCodeServer(norm)) return null;
    if (!forceRefresh) {
      const colId = sharedCodeToId.get(norm);
      if (colId) {
        const memHit = sharedCollectionsById.get(colId);
        if (memHit) return memHit;
      }
    }

    // Fallback: look up public index in dedicated dysk-public Firebase Realtime Database
    try {
      const rtdbResp = await fetch(
        `${PUBLIC_FIREBASE_RTDB_URL}/dualdrive/publicShares/${encodeURIComponent(norm)}.json`
      );
      if (rtdbResp.ok) {
        const raw = (await rtdbResp.json()) as Record<string, unknown> | null;
        if (raw && typeof raw === 'object') {
          const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : norm;
          const name =
            typeof raw.name === 'string' && raw.name.trim()
              ? raw.name.trim().slice(0, 180)
              : 'Udostępniony folder';
          const code =
            typeof raw.code === 'string' && raw.code.trim()
              ? formatShareCodeServer(raw.code)
              : formatShareCodeServer(norm);
          const hydrated: ServerSharedCollection = {
            id,
            code,
            name,
            ...(typeof raw.description === 'string' && raw.description.trim()
              ? { description: raw.description.trim().slice(0, 500) }
              : {}),
            ownerUid:
              typeof raw.ownerUid === 'string' && raw.ownerUid.trim()
                ? raw.ownerUid.trim()
                : 'rtdb',
            createdAt:
              typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt)
                ? raw.createdAt
                : Date.now(),
            updatedAt:
              typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt)
                ? raw.updatedAt
                : Date.now(),
            items: sanitizeServerSharedItems(raw.items),
          };
          sharedCollectionsById.set(hydrated.id, hydrated);
          rebuildShareCodeIndex();
          persistSharedCollectionsToDisk();
          return hydrated;
        }
      }
    } catch {
      // Non-fatal RTDB fallback failure
    }

    return null;
  }

  function findItemInCollection(
    items: ServerSharedItem[],
    targetId: string
  ): ServerSharedItem | null {
    for (const item of items) {
      if (item.id === targetId || item.shortcutDetails?.targetId === targetId) {
        return item;
      }
      if (Array.isArray(item.children) && item.children.length > 0) {
        const hit = findItemInCollection(item.children, targetId);
        if (hit) return hit;
      }
    }
    return null;
  }

  app.get('/api/public/shared/:code', async (req: Request, res: Response) => {
    const col = await resolvePublicCollectionAsync(req.params.code || '');
    res.setHeader('Cache-Control', 'no-store');
    if (!col) {
      res.status(404).json({ error: 'Nie znaleziono udostępnionego folderu dla podanego kodu.' });
      return;
    }
    res.json({ collection: toPublicSharedCollection(col) });
  });

  app.get('/api/public/shared/:code/thumb/:fileId', async (req: Request, res: Response) => {
    const codeParam = req.params.code || '';
    const fileId = req.params.fileId;
    if (!isValidDriveId(fileId) || fileId === 'root') {
      res.status(404).end();
      return;
    }

    let col = await resolvePublicCollectionAsync(codeParam);
    let allowedItem = col ? findItemInCollection(col.items, fileId) : null;
    if (!allowedItem) {
      col = await resolvePublicCollectionAsync(codeParam, true);
      allowedItem = col ? findItemInCollection(col.items, fileId) : null;
    }
    if (!col) {
      res.status(404).end();
      return;
    }
    if (!allowedItem) {
      res.status(403).end();
      return;
    }

    const rawSize = typeof req.query.size === 'string' ? Number(req.query.size) : 640;
    const requestedSize = Number.isFinite(rawSize) ? Math.max(160, Math.min(2000, rawSize)) : 640;
    const cacheKey = `pub:${col.id}:${fileId}:${requestedSize}`;
    const cached = getCachedThumbBuffer(cacheKey);
    if (cached) {
      res.setHeader('Content-Type', cached.contentType);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'public, max-age=1800');
      res.send(cached.buffer);
      return;
    }

    const effId =
      allowedItem.mimeType === SHORTCUT_MIME &&
      allowedItem.shortcutDetails?.targetId &&
      isValidDriveId(allowedItem.shortcutDetails.targetId)
        ? allowedItem.shortcutDetails.targetId
        : allowedItem.id;

    try {
      // 0) Fast pre-seeded JPEG thumbnail stored in dysk-public RTDB (external uploads & fresh drive-copy items)
      const rtdbThumb = await fetchPublicMediaBufferFromRtdb(col.code, fileId, true);
      if (rtdbThumb && rtdbThumb.buffer.length > 32) {
        setCachedThumbBuffer(cacheKey, rtdbThumb.buffer, rtdbThumb.contentType);
        res.setHeader('Content-Type', rtdbThumb.contentType);
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'public, max-age=1800');
        res.send(rtdbThumb.buffer);
        return;
      }

      if (allowedItem.storageOrigin === 'external' || allowedItem.id.startsWith('ext-')) {
        res.status(404).end();
        return;
      }

      // 1) Try Google Drive public thumbnail endpoint
      const thumbCandidates: string[] = [];
      if (allowedItem.thumbnailLink && isTrustedGoogleThumbnailUrl(allowedItem.thumbnailLink)) {
        thumbCandidates.push(resizeGoogleThumbnailUrl(allowedItem.thumbnailLink, requestedSize));
      }
      thumbCandidates.push(
        `https://drive.google.com/thumbnail?id=${encodeURIComponent(effId)}&sz=w${requestedSize}`
      );

      for (const tUrl of thumbCandidates) {
        const resp = await fetch(tUrl, { redirect: 'follow' }).catch(() => null);
        if (resp?.ok) {
          const cType = (resp.headers.get('content-type') || '').toLowerCase();
          if (cType.startsWith('image/') && cType !== 'image/svg+xml') {
            const buf = Buffer.from(await resp.arrayBuffer());
            if (buf.length > 32) {
              setCachedThumbBuffer(cacheKey, buf, cType);
              res.setHeader('Content-Type', cType);
              res.setHeader('X-Content-Type-Options', 'nosniff');
              res.setHeader('Cache-Control', 'public, max-age=1800');
              res.send(buf);
              return;
            }
          }
        }
      }

      // 2) Fallback: authenticated server candidate thumbnail/media
      const candidates = getCollectionFallbackCandidates(col, allowedItem.sourceAccountId);
      const { auth: saAuth } = getDriveClient();
      for (const candidate of candidates) {
        try {
          const metaRes = await candidate.drive.files.get({
            fileId: effId,
            fields: 'id, mimeType, thumbnailLink',
            supportsAllDrives: true,
          });
          if (metaRes.data.thumbnailLink && isTrustedGoogleThumbnailUrl(metaRes.data.thumbnailLink)) {
            const token =
              candidate.oauthToken || (saAuth ? await getCachedGoogleAccessToken(saAuth) : null);
            const tResp = await fetch(
              resizeGoogleThumbnailUrl(metaRes.data.thumbnailLink, requestedSize),
              { headers: token ? { Authorization: `Bearer ${token}` } : undefined }
            );
            const tType = (tResp.headers.get('content-type') || '').toLowerCase();
            if (tResp.ok && tType.startsWith('image/') && tType !== 'image/svg+xml') {
              const buf = Buffer.from(await tResp.arrayBuffer());
              if (buf.length > 32) {
                setCachedThumbBuffer(cacheKey, buf, tType);
                res.setHeader('Content-Type', tType);
                res.setHeader('X-Content-Type-Options', 'nosniff');
                res.send(buf);
                return;
              }
            }
          }
        } catch {
          // Try next candidate
        }
      }

      // 3) Fallback for native images & HEIC: stream original media for client decode/display
      const opened = await openSharedItemStream(allowedItem, col);
      const lowerContentType = (opened.contentType || '').toLowerCase();
      if (
        lowerContentType.includes('text/html') ||
        lowerContentType.includes('application/json') ||
        lowerContentType.includes('image/svg+xml')
      ) {
        opened.stream.destroy();
        res.status(404).end();
        return;
      }
      res.setHeader('Content-Type', opened.contentType);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      opened.stream.on('error', () => {
        if (!res.headersSent) {
          res.status(404).end();
        } else if (!res.writableEnded) {
          res.end();
        }
      });
      opened.stream.pipe(res);
    } catch {
      if (!res.headersSent) {
        res.status(404).end();
      }
    }
  });

  app.get('/api/public/shared/:code/file/:fileId', async (req: Request, res: Response) => {
    const codeParam = req.params.code || '';
    const fileId = req.params.fileId;
    const forceDownload = req.query.download === '1';
    const rangeHeader = typeof req.headers.range === 'string' ? req.headers.range : undefined;

    if (!isValidDriveId(fileId) || fileId === 'root') {
      res.status(404).json({ error: 'Nie znaleziono pliku w tym udostępnieniu.' });
      return;
    }

    let col = await resolvePublicCollectionAsync(codeParam);
    let allowedItem = col ? findItemInCollection(col.items, fileId) : null;
    if (!allowedItem) {
      col = await resolvePublicCollectionAsync(codeParam, true);
      allowedItem = col ? findItemInCollection(col.items, fileId) : null;
    }
    if (!col) {
      res.status(404).json({ error: 'Nie znaleziono pliku w tym udostępnieniu.' });
      return;
    }
    if (!allowedItem) {
      res.status(403).json({ error: 'Brak dostępu do tego pliku.' });
      return;
    }

    const upstreamAbort = new AbortController();
    req.on('close', () => {
      if (!res.writableEnded) {
        upstreamAbort.abort();
      }
    });

    try {
      const opened = await openSharedItemStream(
        allowedItem,
        col,
        upstreamAbort.signal,
        forceDownload ? undefined : rangeHeader
      );
      const outName =
        opened.exportExt && !allowedItem.name.toLowerCase().endsWith(opened.exportExt)
          ? `${allowedItem.name}${opened.exportExt}`
          : allowedItem.name;
      const safeInline = !forceDownload && isSafeInlineMime(opened.contentType);
      const headerMime = safeInline ? opened.contentType : 'application/octet-stream';
      const disposition = safeInline ? 'inline' : 'attachment';

      if (opened.status === 206 && opened.contentRange) {
        res.status(206);
        res.setHeader('Content-Range', opened.contentRange);
      }
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('Content-Type', headerMime);
      res.setHeader(
        'Content-Disposition',
        buildContentDisposition(disposition, outName)
      );
      if (opened.contentLength) {
        res.setHeader('Content-Length', opened.contentLength);
      }
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', forceDownload ? 'no-store' : 'public, max-age=600');

      opened.stream.on('error', () => {
        if (!res.writableEnded) res.end();
      });
      opened.stream.pipe(res);
    } catch (err) {
      if (!res.headersSent) {
        res.status(404).json({
          error:
            err instanceof Error
              ? err.message
              : 'Nie udało się pobrać pliku z udostępnionego folderu.',
        });
      }
    }
  });

  app.get('/api/public/shared/:code/zip', async (req: Request, res: Response) => {
    const codeParam = req.params.code || '';
    const folderIdParam =
      typeof req.query.folderId === 'string' ? req.query.folderId.trim() : '';
    const idsParam = typeof req.query.ids === 'string' ? req.query.ids.trim() : '';
    const requestedZipParam =
      typeof req.query.zipName === 'string' ? req.query.zipName.trim().slice(0, 120) : '';
    const requestedIds = idsParam
      ? new Set(idsParam.split(',').map((s) => s.trim()).filter(isValidDriveId))
      : null;

    let col = await resolvePublicCollectionAsync(codeParam);
    if (
      col &&
      ((folderIdParam && isValidDriveId(folderIdParam) && !findItemInCollection(col.items, folderIdParam)) ||
        (requestedIds && requestedIds.size > 0 && Array.from(requestedIds).some((id) => !findItemInCollection(col!.items, id))))
    ) {
      col = (await resolvePublicCollectionAsync(codeParam, true)) || col;
    }
    if (!col) {
      res.status(404).json({ error: 'Nie znaleziono udostępnionego folderu.' });
      return;
    }

    let rootItems: ServerSharedItem[] = col.items;
    let zipBaseName = requestedZipParam || formatServerDualDriveZipName();

    if (folderIdParam) {
      if (!isValidDriveId(folderIdParam)) {
        res.status(400).json({ error: 'Nieprawidłowe ID folderu.' });
        return;
      }
      const targetFolder = findItemInCollection(col.items, folderIdParam);
      if (!targetFolder) {
        res.status(403).json({ error: 'Wybrany folder nie należy do tego udostępnienia.' });
        return;
      }
      rootItems = Array.isArray(targetFolder.children) ? targetFolder.children : [];
    } else if (requestedIds && requestedIds.size > 0) {
      const picked: ServerSharedItem[] = [];
      for (const id of requestedIds) {
        const hit = findItemInCollection(col.items, id);
        if (hit) picked.push(hit);
      }
      rootItems = picked;
    }

    const entries: Array<{ archivePath: string; openStream: () => Promise<Readable> }> = [];
    const MAX_ZIP_FILES = 1500;

    const collectEntries = async (
      list: ServerSharedItem[],
      prefix: string,
      visitedFolders = new Set<string>()
    ) => {
      for (const item of list) {
        if (entries.length >= MAX_ZIP_FILES) break;
        const effMime =
          item.mimeType === SHORTCUT_MIME && item.shortcutDetails?.targetMimeType
            ? item.shortcutDetails.targetMimeType
            : item.mimeType;
        const safeName = sanitizeZipSegment(item.name || 'plik');
        const nextPath = prefix ? `${prefix}/${safeName}` : safeName;

        if (effMime === FOLDER_MIME) {
          let children = item.children;
          if (
            (!Array.isArray(children) || children.length === 0) &&
            item.storageOrigin !== 'external' &&
            !item.id.startsWith('ext-')
          ) {
            const effId =
              item.mimeType === SHORTCUT_MIME &&
              item.shortcutDetails?.targetId &&
              isValidDriveId(item.shortcutDetails.targetId)
                ? item.shortcutDetails.targetId
                : item.id;
            const candidates = getCollectionFallbackCandidates(col, item.sourceAccountId);
            if (candidates.length > 0 && !visitedFolders.has(effId)) {
              visitedFolders.add(effId);
              try {
                children = await crawlFolderTreeItems(
                  candidates[0].drive,
                  effId,
                  item.sourceAccountId,
                  0,
                  { remaining: 600 }
                );
              } catch {
                children = [];
              }
            }
          }
          if (Array.isArray(children) && children.length > 0) {
            await collectEntries(children, nextPath, visitedFolders);
          }
        } else {
          const exportExt =
            effMime === 'application/vnd.google-apps.document' ||
            effMime === 'application/vnd.google-apps.presentation'
              ? '.pdf'
              : effMime === 'application/vnd.google-apps.spreadsheet'
              ? '.xlsx'
              : effMime === 'application/vnd.google-apps.drawing'
              ? '.png'
              : '';
          const finalPath =
            exportExt && !nextPath.toLowerCase().endsWith(exportExt)
              ? `${nextPath}${exportExt}`
              : nextPath;

          entries.push({
            archivePath: finalPath,
            openStream: async () => {
              const opened = await openSharedItemStream(item, col);
              return opened.stream;
            },
          });
        }
      }
    };

    try {
      await collectEntries(rootItems, '');
      if (entries.length === 0) {
        res.status(404).json({ error: 'Brak plików do spakowania w archiwum ZIP.' });
        return;
      }

      const cleanZipBase =
        zipBaseName.replace(/[\x00-\x1f\x7f<>/"\\|?*]+/g, '_').replace(/^\.+/, '').trim() ||
        formatServerDualDriveZipName();
      const zipFileName = cleanZipBase.toLowerCase().endsWith('.zip')
        ? cleanZipBase
        : `${cleanZipBase}.zip`;
      await pipeZipEntriesToResponse(res, zipFileName, entries, req);
    } catch (err) {
      if (!res.headersSent) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Błąd tworzenia archiwum ZIP.',
        });
      } else if (!res.writableEnded) {
        res.end();
      }
    }
  });

  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({ error: 'Nieznany punkt końcowy API.' });
  });

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const parsed = extractDriveErrorMessage(err);
    res.status(parsed.status).json({ error: parsed.message });
  });

  const httpServer = http.createServer(app);
  attachFileShareWsServer(httpServer, {
    verifyIdToken: verifyFirebaseIdToken,
  });

  if (process.env.NODE_ENV === 'production') {
    const distDir = path.resolve(__dirname, 'dist');
    app.use('/shared/assets', express.static(path.join(distDir, 'assets')));
    app.use(express.static(distDir));
    app.get('/{*splat}', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const isHmrDisabled = process.env.DISABLE_HMR === 'true';
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: true,
        ws: { server: httpServer },
        hmr: isHmrDisabled ? false : { server: httpServer },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`DualDrive Manager server running at http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
