import { zipSync } from 'fflate';
import type { DriveAccountConfig, DriveFile, FolderStatsResponse, SharedCollectionItem } from '../types/drive';
import { inferAudioMimeType } from './formatters';

const FOLDER_MIME = 'application/vnd.google-apps.folder';
const SHORTCUT_MIME = 'application/vnd.google-apps.shortcut';
const DRIVE_API_BASE = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD_BASE = 'https://www.googleapis.com/upload/drive/v3';
const DRIVE_FILE_FIELDS =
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

export interface BrowserOAuthTokenRef {
  accessToken: string;
  email: string;
  displayName: string;
  expiresAt: number;
}

export interface BrowserDriveContext {
  projectId: string;
  userEmail: string;
  userName: string;
  getTokenForAccount: (accountId?: string, accountEmail?: string) => BrowserOAuthTokenRef | null;
  getExplicitTokenForAccount: (
    accountId?: string,
    accountEmail?: string
  ) => BrowserOAuthTokenRef | null;
  getDefaultToken: () => BrowserOAuthTokenRef | null;
  getAllTokens: () => BrowserOAuthTokenRef[];
}

interface CachedBrowserFileMeta {
  name?: string;
  mimeType?: string;
  size?: string;
  thumbnailLink?: string;
  shortcutTargetId?: string;
  shortcutTargetMimeType?: string;
  accountId?: string;
  accessToken?: string;
  expiresAt: number;
}

const META_TTL_MS = 10 * 60 * 1000;
const fileMetaCache = new Map<string, CachedBrowserFileMeta>();
const folderAccountTokenCache = new Map<string, { accountId?: string; accessToken: string }>();

function cacheFilesMeta(
  files: DriveFile[],
  accessToken: string,
  accountId?: string
): void {
  if (fileMetaCache.size > 5000) {
    fileMetaCache.clear();
  }
  const expiresAt = Date.now() + META_TTL_MS;
  for (const f of files) {
    if (!f?.id) continue;
    fileMetaCache.set(f.id, {
      name: f.name,
      mimeType: f.mimeType,
      size: f.size,
      thumbnailLink: f.thumbnailLink,
      shortcutTargetId: f.shortcutDetails?.targetId,
      shortcutTargetMimeType: f.shortcutDetails?.targetMimeType,
      accountId: accountId || f.sourceAccountId,
      accessToken,
      expiresAt,
    });
    const isFolderOrFolderShortcut =
      f.mimeType === FOLDER_MIME ||
      (f.mimeType === SHORTCUT_MIME && f.shortcutDetails?.targetMimeType === FOLDER_MIME);
    if (isFolderOrFolderShortcut) {
      folderAccountTokenCache.set(f.id, {
        accountId: accountId || f.sourceAccountId,
        accessToken,
      });
      if (f.shortcutDetails?.targetId) {
        folderAccountTokenCache.set(f.shortcutDetails.targetId, {
          accountId: accountId || f.sourceAccountId,
          accessToken,
        });
      }
    }
  }
}

function getCachedMeta(fileId: string): CachedBrowserFileMeta | null {
  const entry = fileMetaCache.get(fileId);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    fileMetaCache.delete(fileId);
    return null;
  }
  return entry;
}

function escapeDriveQuery(input: string): string {
  return input.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function oauthRequiredResponse(message: string): Response {
  return jsonResponse(
    {
      error: message,
      code: 'DRIVE_OAUTH_REQUIRED',
    },
    401
  );
}

async function parseDriveApiError(res: Response, fallback: string): Promise<string> {
  let rawMessage = '';
  try {
    const text = await res.text();
    const parsed = JSON.parse(text) as { error?: { message?: string } | string; message?: string };
    if (typeof parsed.error === 'string' && parsed.error.trim()) rawMessage = parsed.error.trim();
    else if (parsed.error && typeof parsed.error === 'object' && parsed.error.message) {
      rawMessage = parsed.error.message.trim();
    } else if (typeof parsed.message === 'string' && parsed.message.trim()) {
      rawMessage = parsed.message.trim();
    } else if (text.trim()) {
      rawMessage = text.trim().slice(0, 220);
    }
  } catch {
    // Ignore parse error
  }

  if (rawMessage) {
    const lower = rawMessage.toLowerCase();
    if (lower.includes('has not been used in project') || lower.includes('is disabled')) {
      return 'Google Drive API nie jest jeszcze włączone w projekcie dysk-googl (707910673363). Włącz API w Google Cloud Console: https://console.developers.google.com/apis/api/drive.googleapis.com/overview?project=707910673363';
    }
    return rawMessage;
  }
  return `${fallback} (HTTP ${res.status})`;
}

async function parseResponseJsonSafe<T>(res: Response, fallback: string): Promise<T> {
  if (res.status === 204) {
    return {} as T;
  }
  const text = await res.text();
  const trimmed = text.trim();
  if (!trimmed) {
    return {} as T;
  }
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    throw new Error(`${fallback} (nieprawidłowa odpowiedź JSON)`);
  }
}

async function driveFetchJson<T>(
  pathOrUrl: string,
  accessToken: string,
  init: RequestInit = {}
): Promise<T> {
  const url = pathOrUrl.startsWith('http') ? pathOrUrl : `${DRIVE_API_BASE}${pathOrUrl}`;
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${accessToken}`);
  const res = await fetch(url, { ...init, headers });
  if (!res.ok) {
    const msg = await parseDriveApiError(res, 'Żądanie Google Drive API nie powiodło się');
    const err = new Error(msg) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }
  return parseResponseJsonSafe<T>(res, 'Błąd parsowania odpowiedzi Google Drive API');
}

function getCandidateTokens(
  ctx: BrowserDriveContext,
  explicitToken?: string | null,
  fileOrFolderId?: string,
  accountId?: string,
  accountEmail?: string
): string[] {
  const seen = new Set<string>();
  const list: string[] = [];
  const push = (tok?: string | null) => {
    const clean = tok?.trim();
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    list.push(clean);
  };

  push(explicitToken);
  if (accountId || accountEmail) {
    push(ctx.getExplicitTokenForAccount(accountId, accountEmail)?.accessToken);
  }
  if (fileOrFolderId) {
    push(getCachedMeta(fileOrFolderId)?.accessToken);
    push(folderAccountTokenCache.get(fileOrFolderId)?.accessToken);
  }
  push(ctx.getDefaultToken()?.accessToken);
  if (accountId || accountEmail) {
    push(ctx.getTokenForAccount(accountId, accountEmail)?.accessToken);
  }
  for (const entry of ctx.getAllTokens()) {
    push(entry.accessToken);
  }
  return list;
}

function resolveBestToken(
  ctx: BrowserDriveContext,
  explicitToken?: string | null,
  fileOrFolderId?: string,
  accountId?: string,
  accountEmail?: string
): string | null {
  return getCandidateTokens(ctx, explicitToken, fileOrFolderId, accountId, accountEmail)[0] || null;
}

function isRetryableAuthOrNotFound(err: unknown): boolean {
  const status =
    err && typeof err === 'object' && typeof (err as { status?: number }).status === 'number'
      ? (err as { status: number }).status
      : 0;
  return status === 401 || status === 403 || status === 404;
}

async function runWithTokenFallback<T>(
  tokens: string[],
  fn: (token: string) => Promise<T>
): Promise<{ result: T; token: string }> {
  let lastErr: unknown;
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    try {
      const result = await fn(tok);
      return { result, token: tok };
    } catch (err) {
      lastErr = err;
      if (i < tokens.length - 1 && isRetryableAuthOrNotFound(err)) {
        continue;
      }
      throw err;
    }
  }
  throw lastErr || new Error('Brak tokenu Google Drive.');
}

async function listFolderPageWithCorporaFallback(
  query: string,
  fields: string,
  accessToken: string,
  pageToken?: string,
  pageSize = 1000
): Promise<{ files?: DriveFile[]; nextPageToken?: string }> {
  const params = new URLSearchParams({
    q: query,
    fields,
    pageSize: String(pageSize),
    supportsAllDrives: 'true',
    includeItemsFromAllDrives: 'true',
    corpora: 'allDrives',
  });
  if (pageToken) params.set('pageToken', pageToken);
  try {
    return await driveFetchJson<{ files?: DriveFile[]; nextPageToken?: string }>(
      `/files?${params.toString()}`,
      accessToken
    );
  } catch (err) {
    const status =
      err && typeof err === 'object' && typeof (err as { status?: number }).status === 'number'
        ? (err as { status: number }).status
        : 0;
    if (status === 400) {
      params.delete('corpora');
      return driveFetchJson<{ files?: DriveFile[]; nextPageToken?: string }>(
        `/files?${params.toString()}`,
        accessToken
      );
    }
    throw err;
  }
}

function resizeGoogleThumbnailUrl(rawUrl: string, targetSize: number): string {
  const clamped = Math.max(120, Math.min(2400, Math.round(targetSize)));
  if (/=s\d+(-[a-zA-Z0-9_-]+)?$/.test(rawUrl)) {
    return rawUrl.replace(/=s\d+(-[a-zA-Z0-9_-]+)?$/, `=s${clamped}`);
  }
  return rawUrl;
}

async function computeFolderStatsBrowser(
  accessToken: string,
  rootFolderIds: string | string[]
): Promise<FolderStatsResponse & { truncated: boolean }> {
  const roots = Array.from(
    new Set((Array.isArray(rootFolderIds) ? rootFolderIds : [rootFolderIds]).filter(Boolean))
  );
  const primaryFolderId = roots[0] || 'root';

  let folderName = 'Mój Dysk';
  let parentId = '';
  let ownerEmail = '';
  let canUpload = true;
  let isSharedDrive = false;

  if (primaryFolderId !== 'root') {
    const meta = await driveFetchJson<{
      id?: string;
      name?: string;
      parents?: string[];
      owners?: Array<{ displayName?: string; emailAddress?: string }>;
      driveId?: string;
      capabilities?: { canAddChildren?: boolean; canEdit?: boolean };
    }>(
      `/files/${encodeURIComponent(
        primaryFolderId
      )}?fields=id,name,mimeType,parents,owners(displayName,emailAddress),driveId,capabilities(canAddChildren,canEdit)&supportsAllDrives=true`,
      accessToken
    );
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
      const listRes = await listFolderPageWithCorporaFallback(
        `'${currentId}' in parents and trashed = false`,
        'nextPageToken, files(id, mimeType, size, shortcutDetails(targetId, targetMimeType))',
        accessToken,
        pageToken,
        1000
      );

      for (const item of listRes.files || []) {
        if (!item.id) continue;
        const effectiveMime =
          item.mimeType === SHORTCUT_MIME && item.shortcutDetails?.targetMimeType
            ? item.shortcutDetails.targetMimeType
            : item.mimeType;
        const effectiveId =
          item.mimeType === SHORTCUT_MIME && item.shortcutDetails?.targetId
            ? item.shortcutDetails.targetId
            : item.id;
        if (effectiveMime === FOLDER_MIME) {
          if (!visited.has(effectiveId)) {
            folderCount += 1;
            if (visited.size < MAX_FOLDERS) {
              visited.add(effectiveId);
              queue.push(effectiveId);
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

      pageToken = listRes.nextPageToken || undefined;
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

export async function handleBrowserDriveApi(
  rawUrl: string,
  init: RequestInit & { driveOAuthToken?: string | null },
  ctx: BrowserDriveContext
): Promise<Response> {
  const parsedUrl = new URL(rawUrl, 'https://dualdrive.local');
  const pathname = parsedUrl.pathname;
  const method = (init.method || 'GET').toUpperCase();
  const headers = new Headers(init.headers);
  const hasExplicitNullToken =
    Object.prototype.hasOwnProperty.call(init, 'driveOAuthToken') &&
    init.driveOAuthToken === null;
  const explicitToken = init.driveOAuthToken || headers.get('X-Drive-OAuth-Token');

  let bodyObj: Record<string, unknown> = {};
  if (typeof init.body === 'string' && init.body.trim().startsWith('{')) {
    try {
      bodyObj = JSON.parse(init.body) as Record<string, unknown>;
    } catch {
      bodyObj = {};
    }
  }

  try {
    if (pathname === '/api/auth/session' || pathname === '/api/auth/logout') {
      return jsonResponse({ authenticated: true, mode: 'browser-oauth' });
    }

    if (pathname === '/api/drive/status') {
      return jsonResponse({
        configured: true,
        mode: 'browser-oauth',
        oauthRequired: ctx.getAllTokens().length === 0,
        clientEmail: 'Tryb przeglądarkowy (Google OAuth)',
        projectId: ctx.projectId,
        error: null,
        quota: null,
        user: {
          displayName: ctx.userName || null,
          emailAddress: ctx.userEmail || null,
        },
      });
    }

    if (pathname === '/api/drive/roots') {
      const tokens = explicitToken
        ? [{ accessToken: explicitToken }]
        : ctx.getAllTokens();
      if (tokens.length === 0) {
        return oauthRequiredResponse(
          'Połącz konto Google Drive w ustawieniach, aby przeskanować foldery.'
        );
      }

      const seen = new Set<string>();
      const combined: DriveFile[] = [];
      let firstError: (Error & { status?: number }) | null = null;
      let successCount = 0;

      await Promise.all(
        tokens.map(async (tok) => {
          try {
            const fetchAllFolders = async () => {
              const allFolders: DriveFile[] = [];
              let pageToken: string | undefined;
              let pageCount = 0;
              do {
                const params = new URLSearchParams({
                  q: `mimeType = '${FOLDER_MIME}' and trashed = false`,
                  fields:
                    'nextPageToken, files(id, name, mimeType, modifiedTime, parents, owners(displayName, emailAddress), driveId, capabilities(canAddChildren, canEdit))',
                  orderBy: 'modifiedTime desc',
                  pageSize: '500',
                  supportsAllDrives: 'true',
                  includeItemsFromAllDrives: 'true',
                });
                if (pageToken) params.set('pageToken', pageToken);
                const pageRes = await driveFetchJson<{ files?: DriveFile[]; nextPageToken?: string }>(
                  `/files?${params.toString()}`,
                  tok.accessToken
                );
                allFolders.push(...(pageRes.files || []));
                pageToken = pageRes.nextPageToken || undefined;
                pageCount += 1;
              } while (pageToken && pageCount < 5);
              return allFolders;
            };

            const [fetchedFolders, drivesData] = await Promise.all([
              fetchAllFolders(),
              driveFetchJson<{ drives?: Array<{ id?: string; name?: string }> }>(
                '/drives?pageSize=50&fields=drives(id,name)',
                tok.accessToken
              ).catch(() => ({ drives: [] })),
            ]);

            successCount += 1;

            for (const sd of drivesData.drives || []) {
              if (!sd.id || seen.has(sd.id)) continue;
              seen.add(sd.id);
              const item: DriveFile = {
                id: sd.id,
                name: sd.name || 'Dysk współdzielony',
                mimeType: FOLDER_MIME,
                driveId: sd.id,
                isSharedDrive: true,
                owners: [{ displayName: 'Dysk współdzielony', emailAddress: 'Team Drive' }],
              };
              cacheFilesMeta([item], tok.accessToken);
              combined.push(item);
            }

            for (const f of fetchedFolders) {
              if (!f.id || seen.has(f.id)) continue;
              seen.add(f.id);
              cacheFilesMeta([f], tok.accessToken);
              combined.push(f);
            }
          } catch (err) {
            if (!firstError && err instanceof Error) {
              firstError = err as Error & { status?: number };
            }
          }
        })
      );

      if (successCount === 0 && firstError) {
        throw firstError;
      }

      return jsonResponse({ folders: combined });
    }

    if (pathname.startsWith('/api/drive/meta/')) {
      const fileId = decodeURIComponent(pathname.slice('/api/drive/meta/'.length));
      if (fileId === 'root') {
        return jsonResponse({
          file: {
            id: 'root',
            name: 'Mój Dysk',
            mimeType: FOLDER_MIME,
          },
        });
      }
      const tokens = getCandidateTokens(ctx, explicitToken, fileId);
      if (tokens.length === 0) {
        return oauthRequiredResponse('Połącz konto Google Drive, aby odczytać metadane.');
      }
      const { result: file, token: usedToken } = await runWithTokenFallback(tokens, (tok) =>
        driveFetchJson<DriveFile>(
          `/files/${encodeURIComponent(
            fileId
          )}?fields=id,name,mimeType,size,modifiedTime,parents,owners(displayName,emailAddress),driveId,shortcutDetails(targetId,targetMimeType),capabilities(canEdit,canRename,canTrash,canDelete,canAddChildren)&supportsAllDrives=true`,
          tok
        )
      );
      cacheFilesMeta([file], usedToken);
      return jsonResponse({ file });
    }

    if (pathname === '/api/drive/files') {
      const folderId = parsedUrl.searchParams.get('folderId')?.trim() || '';
      const search = parsedUrl.searchParams.get('search')?.trim() || '';
      const scope = parsedUrl.searchParams.get('scope') === 'everywhere' ? 'everywhere' : 'folder';
      const pageToken = parsedUrl.searchParams.get('pageToken') || '';

      const tokens = getCandidateTokens(ctx, explicitToken, folderId);
      if (tokens.length === 0) {
        return oauthRequiredResponse(
          'Połącz konto Google Drive w przeglądarkce, aby wyświetlić zawartość folderu.'
        );
      }

      const fetchFolderContents = async (tok: string) => {
        let effectiveFolderId = folderId;
        const cachedFolderMeta = folderId ? getCachedMeta(folderId) : null;
        if (
          cachedFolderMeta?.mimeType === SHORTCUT_MIME &&
          cachedFolderMeta.shortcutTargetId
        ) {
          effectiveFolderId = cachedFolderMeta.shortcutTargetId;
        }

        const buildQuery = (fId: string) => {
          const queryParts = ['trashed = false'];
          if (search) {
            queryParts.push(`name contains '${escapeDriveQuery(search)}'`);
            if (scope === 'folder' && fId) {
              queryParts.push(`'${fId}' in parents`);
            }
          } else if (fId) {
            queryParts.push(`'${fId}' in parents`);
          }
          return queryParts.join(' and ');
        };

        let listRes = await listFolderPageWithCorporaFallback(
          buildQuery(effectiveFolderId),
          DRIVE_FILE_FIELDS,
          tok,
          pageToken || undefined,
          1000
        );

        // If queried folder is a Drive Shortcut, transparently follow targetId
        if (
          !pageToken &&
          !search &&
          effectiveFolderId &&
          effectiveFolderId !== 'root' &&
          (listRes.files || []).length === 0
        ) {
          const meta = await driveFetchJson<DriveFile>(
            `/files/${encodeURIComponent(
              effectiveFolderId
            )}?fields=id,mimeType,shortcutDetails(targetId,targetMimeType)&supportsAllDrives=true`,
            tok
          ).catch(() => null);
          if (meta?.mimeType === SHORTCUT_MIME && meta.shortcutDetails?.targetId) {
            effectiveFolderId = meta.shortcutDetails.targetId;
            listRes = await listFolderPageWithCorporaFallback(
              buildQuery(effectiveFolderId),
              DRIVE_FILE_FIELDS,
              tok,
              undefined,
              1000
            );
          }
        }
        return listRes;
      };

      const { result: listRes, token: usedToken } = await runWithTokenFallback(
        tokens,
        fetchFolderContents
      );
      const files = listRes.files || [];
      const cachedFolder = folderId ? folderAccountTokenCache.get(folderId) : undefined;
      cacheFilesMeta(files, usedToken, cachedFolder?.accountId);
      if (folderId) {
        folderAccountTokenCache.set(folderId, {
          accountId: cachedFolder?.accountId,
          accessToken: usedToken,
        });
      }

      return jsonResponse({
        files,
        nextPageToken: listRes.nextPageToken || null,
      });
    }

    if (pathname === '/api/drive/files-merged' && method === 'POST') {
      const rawAccounts = Array.isArray(bodyObj.accounts)
        ? (bodyObj.accounts as Array<
            Partial<DriveAccountConfig> & { additionalFolderIds?: string[] }
          >)
        : [];
      const search = typeof bodyObj.search === 'string' ? bodyObj.search.trim() : '';

      if (rawAccounts.length === 0) {
        return jsonResponse({ files: [] });
      }

      const allTokens = ctx.getAllTokens();
      if (allTokens.length === 0 && !explicitToken) {
        return oauthRequiredResponse(
          'Połącz co najmniej jedno konto Google Drive, aby wyświetlić pliki w trybie przeglądarkowym.'
        );
      }

      const folderQueries: Array<{
        acc: Partial<DriveAccountConfig>;
        fId: string;
        tokens: string[];
        hasExplicitToken: boolean;
      }> = [];
      const accountErrors: Record<string, { status: number; code?: string; error: string }> = {};

      for (const acc of rawAccounts) {
        if (!acc.id || !acc.folderId) continue;
        const explicitForAcc = ctx.getExplicitTokenForAccount(acc.id, acc.email)?.accessToken || null;
        const candidateTokens = getCandidateTokens(
          ctx,
          explicitToken,
          acc.folderId,
          acc.id,
          acc.email
        );
        if (candidateTokens.length === 0) {
          accountErrors[acc.id] = {
            status: 401,
            code: 'DRIVE_OAUTH_REQUIRED',
            error: `Połącz konto Google Drive (${acc.email || acc.name || acc.id}), aby wyświetlić pliki.`,
          };
          continue;
        }

        const extra = Array.isArray(acc.additionalFolderIds) ? acc.additionalFolderIds : [];
        const uniqueFolderIds = Array.from(new Set([acc.folderId, ...extra].filter(Boolean)));
        const defaultTok = ctx.getDefaultToken();
        const accEmailNorm = (acc.email || '').trim().toLowerCase();
        const headerMatchesAcc = Boolean(
          explicitToken &&
            defaultTok &&
            defaultTok.accessToken === explicitToken &&
            (!accEmailNorm ||
              !defaultTok.email ||
              defaultTok.email.trim().toLowerCase() === accEmailNorm)
        );
        const accHasOwnToken = Boolean(explicitForAcc || headerMatchesAcc);
        for (const fId of uniqueFolderIds) {
          const perFolderTokens = getCandidateTokens(ctx, explicitToken, fId, acc.id, acc.email);
          folderAccountTokenCache.set(fId, {
            accountId: acc.id,
            accessToken: perFolderTokens[0] || candidateTokens[0],
          });
          folderQueries.push({
            acc,
            fId,
            tokens: perFolderTokens.length > 0 ? perFolderTokens : candidateTokens,
            hasExplicitToken: accHasOwnToken,
          });
        }
      }

      if (folderQueries.length === 0 && Object.keys(accountErrors).length > 0) {
        const firstAccErr = Object.values(accountErrors)[0];
        return jsonResponse(
          {
            error: firstAccErr.error,
            code: 'DRIVE_OAUTH_REQUIRED',
            accountErrors,
          },
          401
        );
      }

      let firstError: (Error & { status?: number }) | null = null;
      let successCount = 0;

      const results = await Promise.all(
        folderQueries.map(async ({ acc, fId, tokens, hasExplicitToken }) => {
          try {
            const { result: folderFiles, token: usedToken } = await runWithTokenFallback(
              tokens,
              async (tok) => {
                let targetFolderId = fId;
                const cachedMeta = getCachedMeta(fId);
                if (cachedMeta?.mimeType === SHORTCUT_MIME && cachedMeta.shortcutTargetId) {
                  targetFolderId = cachedMeta.shortcutTargetId;
                }

                const listAllPages = async (parentIdToQuery: string) => {
                  const collected: DriveFile[] = [];
                  let pageToken: string | undefined;
                  let pageCount = 0;
                  const queryParts = ['trashed = false', `'${parentIdToQuery}' in parents`];
                  if (search) {
                    queryParts.push(`name contains '${escapeDriveQuery(search)}'`);
                  }
                  const query = queryParts.join(' and ');

                  do {
                    const listRes = await listFolderPageWithCorporaFallback(
                      query,
                      DRIVE_FILE_FIELDS,
                      tok,
                      pageToken,
                      1000
                    );
                    collected.push(...(listRes.files || []));
                    pageToken = listRes.nextPageToken || undefined;
                    pageCount += 1;
                  } while (pageToken && pageCount < 100);
                  return collected;
                };

                let collected = await listAllPages(targetFolderId);
                if (!search && targetFolderId !== 'root' && collected.length === 0) {
                  const meta = await driveFetchJson<DriveFile>(
                    `/files/${encodeURIComponent(
                      targetFolderId
                    )}?fields=id,mimeType,shortcutDetails(targetId,targetMimeType)&supportsAllDrives=true`,
                    tok
                  ).catch(() => null);
                  if (meta?.mimeType === SHORTCUT_MIME && meta.shortcutDetails?.targetId) {
                    collected = await listAllPages(meta.shortcutDetails.targetId);
                  }
                }
                return collected;
              }
            );

            successCount += 1;
            folderAccountTokenCache.set(fId, { accountId: acc.id, accessToken: usedToken });
            const listed = folderFiles.map((f) => ({
              ...f,
              sourceAccountId: acc.id,
              sourceAccountName: acc.name || 'Konto',
              sourceAccountEmail: acc.email || '',
            }));
            cacheFilesMeta(listed, usedToken, acc.id);
            return listed;
          } catch (err) {
            if (!firstError && err instanceof Error) {
              firstError = err as Error & { status?: number };
            }
            const errStatus =
              err && typeof err === 'object' && typeof (err as { status?: number }).status === 'number'
                ? (err as { status: number }).status
                : 500;
            const errMsg = err instanceof Error ? err.message : 'Błąd wczytywania konta.';
            const needsOAuthForAcc = errStatus === 401;
            if (acc.id && !accountErrors[acc.id]) {
              accountErrors[acc.id] = {
                status: errStatus,
                ...(needsOAuthForAcc ? { code: 'DRIVE_OAUTH_REQUIRED' } : {}),
                error: errMsg,
              };
            }
            return [];
          }
        })
      );

      const fatalErr = firstError as (Error & { status?: number }) | null;
      if (folderQueries.length > 0 && successCount === 0 && fatalErr) {
        const firstStatus = fatalErr.status || 500;
        const anyOAuth =
          firstStatus === 401 ||
          Object.values(accountErrors).some((e) => e.code === 'DRIVE_OAUTH_REQUIRED');
        return jsonResponse(
          {
            error: fatalErr.message || 'Nie udało się wczytać plików z kont Google Drive.',
            ...(anyOAuth ? { code: 'DRIVE_OAUTH_REQUIRED' } : {}),
            accountErrors,
          },
          firstStatus >= 400 && firstStatus < 600 ? firstStatus : 500
        );
      }

      const seen = new Set<string>();
      const merged = results
        .flat()
        .filter((item) => {
          if (!item.id || seen.has(item.id)) return false;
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

      return jsonResponse({
        files: merged,
        ...(Object.keys(accountErrors).length > 0 ? { accountErrors } : {}),
      });
    }

    if (pathname === '/api/drive/verify-starred' && method === 'POST') {
      const rawItems = Array.isArray(bodyObj.items) ? bodyObj.items : [];
      const itemsToCheck = rawItems
        .filter(
          (it): it is { id: string; name?: string; mimeType?: string; size?: string } =>
            Boolean(it && typeof it === 'object' && typeof (it as { id?: unknown }).id === 'string')
        )
        .slice(0, 100);

      if (itemsToCheck.length === 0) {
        return jsonResponse({ results: [] });
      }

      const defaultTokens = getCandidateTokens(ctx, explicitToken);
      if (defaultTokens.length === 0) {
        return jsonResponse({
          results: itemsToCheck.map((it) => ({ oldId: it.id, status: 'unverified' })),
        });
      }

      const metaFields =
        'id,name,mimeType,size,modifiedTime,parents,trashed,owners(displayName,emailAddress),webViewLink,thumbnailLink,shortcutDetails(targetId,targetMimeType),capabilities(canEdit,canRename,canTrash,canDelete,canAddChildren)';

      const tryFindRelocatedCopyBrowser = async (
        item: { id: string; name?: string; mimeType?: string; size?: string },
        tokens: string[]
      ): Promise<DriveFile | null> => {
        const targetName = (item.name || '').trim();
        if (!targetName) return null;
        const escaped = escapeDriveQuery(targetName);
        const isItemFolder = item.mimeType === FOLDER_MIME;
        const queryParts = [`name = '${escaped}'`, 'trashed = false'];
        if (isItemFolder) {
          queryParts.push(`mimeType = '${FOLDER_MIME}'`);
        }
        try {
          const { result: searchRes, token: usedToken } = await runWithTokenFallback(
            tokens,
            (tok) =>
              listFolderPageWithCorporaFallback(
                queryParts.join(' and '),
                `files(${metaFields})`,
                tok,
                undefined,
                25
              )
          );
          const matches = (searchRes.files || []).filter((f) => {
            if (!f.id || f.id === item.id || (f as DriveFile & { trashed?: boolean }).trashed) {
              return false;
            }
            return true;
          });
          if (matches.length === 0) return null;

          const targetSize = Number(item.size);
          let best: DriveFile | null = null;
          if (!isItemFolder && Number.isFinite(targetSize) && targetSize > 0) {
            best =
              matches.find((f) => f.mimeType === item.mimeType && Number(f.size) === targetSize) ||
              matches.find((f) => Number(f.size) === targetSize) ||
              null;
            if (!best) {
              const sameMime = matches.filter((f) => f.mimeType === item.mimeType);
              best = sameMime.length === 1 ? sameMime[0] : null;
            }
          } else {
            const sameMime = item.mimeType
              ? matches.filter((f) => f.mimeType === item.mimeType)
              : matches;
            best = sameMime[0] || (matches.length === 1 ? matches[0] : null);
          }

          if (best) cacheFilesMeta([best], usedToken);
          return best;
        } catch {
          return null;
        }
      };

      const results: Array<{
        oldId: string;
        status: 'ok' | 'relocated' | 'missing' | 'unverified';
        file?: DriveFile;
      }> = new Array(itemsToCheck.length);

      let cursor = 0;
      const workerCount = Math.min(4, itemsToCheck.length);
      await Promise.all(
        Array.from({ length: workerCount }, async () => {
          while (cursor < itemsToCheck.length) {
            const idx = cursor;
            cursor += 1;
            const item = itemsToCheck[idx];
            const tokens = getCandidateTokens(ctx, explicitToken, item.id);
            if (tokens.length === 0) {
              results[idx] = { oldId: item.id, status: 'unverified' };
              continue;
            }
            try {
              const { result: liveFile, token: usedToken } = await runWithTokenFallback(
                tokens,
                (tok) =>
                  driveFetchJson<DriveFile & { trashed?: boolean }>(
                    `/files/${encodeURIComponent(
                      item.id
                    )}?fields=${encodeURIComponent(metaFields)}&supportsAllDrives=true`,
                    tok
                  )
              );
              if (liveFile && !liveFile.trashed) {
                cacheFilesMeta([liveFile], usedToken);
                results[idx] = { oldId: item.id, status: 'ok', file: liveFile };
                continue;
              }
              const relocated = await tryFindRelocatedCopyBrowser(item, tokens);
              if (relocated) {
                results[idx] = { oldId: item.id, status: 'relocated', file: relocated };
              } else {
                results[idx] = { oldId: item.id, status: 'missing' };
              }
            } catch (err) {
              const status =
                err && typeof err === 'object' && typeof (err as { status?: number }).status === 'number'
                  ? (err as { status: number }).status
                  : 500;
              if (status === 404) {
                const relocated = await tryFindRelocatedCopyBrowser(item, tokens);
                if (relocated) {
                  results[idx] = { oldId: item.id, status: 'relocated', file: relocated };
                } else {
                  results[idx] = { oldId: item.id, status: 'missing' };
                }
              } else {
                results[idx] = { oldId: item.id, status: 'unverified' };
              }
            }
          }
        })
      );

      return jsonResponse({ results });
    }

    if (pathname === '/api/drive/accounts-storage' && method === 'POST') {
      const rawAccounts = Array.isArray(bodyObj.accounts)
        ? (bodyObj.accounts as Array<{
            id: string;
            folderId: string;
            additionalFolderIds?: string[];
            quotaLimitGb?: number;
            extraUsedGb?: number;
            bufferGb?: number;
          }>)
        : [];

      const items = await Promise.all(
        rawAccounts.map(async (acc) => {
          const limitGb =
            typeof acc.quotaLimitGb === 'number' &&
            Number.isFinite(acc.quotaLimitGb) &&
            acc.quotaLimitGb > 0
              ? acc.quotaLimitGb
              : 15;
          const limitBytes = Math.round(limitGb * 1024 * 1024 * 1024);
          const extraGb =
            typeof acc.extraUsedGb === 'number' &&
            Number.isFinite(acc.extraUsedGb) &&
            acc.extraUsedGb > 0
              ? acc.extraUsedGb
              : 0;
          const extraBytes = Math.round(extraGb * 1024 * 1024 * 1024);
          const bufferGb =
            typeof acc.bufferGb === 'number' &&
            Number.isFinite(acc.bufferGb) &&
            acc.bufferGb > 0
              ? acc.bufferGb
              : 0;
          const bufferBytes = Math.round(bufferGb * 1024 * 1024 * 1024);
          const extraFolderIds = Array.isArray(acc.additionalFolderIds)
            ? acc.additionalFolderIds.filter(Boolean)
            : [];
          const allRootIds = [acc.folderId, ...extraFolderIds].filter(Boolean);
          const token = resolveBestToken(ctx, explicitToken, acc.folderId, acc.id);

          if (!token || allRootIds.length === 0) {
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
            };
          }

          try {
            const stats = await computeFolderStatsBrowser(token, allRootIds);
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
              truncated: stats.truncated,
            };
          } catch (err) {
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
              canUpload: false,
              error: err instanceof Error ? err.message : 'Błąd obliczania miejsca.',
            };
          }
        })
      );

      return jsonResponse({ storage: items });
    }

    if (pathname.startsWith('/api/drive/folder-stats/')) {
      const folderId = decodeURIComponent(pathname.slice('/api/drive/folder-stats/'.length));
      const tokens = getCandidateTokens(ctx, explicitToken, folderId);
      if (tokens.length === 0) {
        return oauthRequiredResponse(
          'Połącz konto Google Drive, aby obliczyć rozmiar folderu.'
        );
      }
      const { result: stats } = await runWithTokenFallback(tokens, (tok) =>
        computeFolderStatsBrowser(tok, folderId)
      );
      return jsonResponse(stats);
    }

    if (pathname === '/api/drive/search-global') {
      const q = parsedUrl.searchParams.get('q')?.trim() || '';
      if (!q) return jsonResponse({ files: [] });

      const tokens = explicitToken ? [{ accessToken: explicitToken }] : ctx.getAllTokens();
      if (tokens.length === 0) {
        return oauthRequiredResponse('Połącz konto Google Drive, aby wyszukiwać pliki.');
      }

      const seen = new Set<string>();
      const allFiles: DriveFile[] = [];

      await Promise.all(
        tokens.map(async (tok) => {
          try {
            const params = new URLSearchParams({
              q: `name contains '${escapeDriveQuery(q)}' and trashed = false`,
              fields:
                'files(id, name, mimeType, size, modifiedTime, parents, owners(displayName, emailAddress), webViewLink, thumbnailLink, driveId, shortcutDetails(targetId, targetMimeType), capabilities(canEdit, canRename, canTrash, canDelete))',
              orderBy: 'modifiedTime desc',
              pageSize: '500',
              supportsAllDrives: 'true',
              includeItemsFromAllDrives: 'true',
            });
            const res = await driveFetchJson<{ files?: DriveFile[] }>(
              `/files?${params.toString()}`,
              tok.accessToken
            );
            for (const f of res.files || []) {
              if (!f.id || seen.has(f.id)) continue;
              seen.add(f.id);
              cacheFilesMeta([f], tok.accessToken);
              allFiles.push(f);
            }
          } catch {
            // Skip failed account
          }
        })
      );

      return jsonResponse({ files: allFiles });
    }

    if (pathname.startsWith('/api/drive/thumbnail/')) {
      const fileId = decodeURIComponent(pathname.slice('/api/drive/thumbnail/'.length));
      const sizeParam = Number(parsedUrl.searchParams.get('size') || 480);
      const tokens = getCandidateTokens(ctx, explicitToken, fileId);
      if (tokens.length === 0) {
        return new Response(null, { status: 401 });
      }

      const fetchThumbWithToken = async (tok: string): Promise<Response> => {
        let meta = getCachedMeta(fileId);
        let targetId =
          meta?.mimeType === SHORTCUT_MIME && meta.shortcutTargetId
            ? meta.shortcutTargetId
            : fileId;
        let fetchedFresh = false;
        const refreshMeta = async () => {
          if (fetchedFresh) return;
          fetchedFresh = true;
          const fetched = await driveFetchJson<DriveFile>(
            `/files/${encodeURIComponent(
              targetId
            )}?fields=id,name,mimeType,thumbnailLink,shortcutDetails(targetId,targetMimeType)&supportsAllDrives=true`,
            tok
          );
          if (fetched.mimeType === SHORTCUT_MIME && fetched.shortcutDetails?.targetId) {
            targetId = fetched.shortcutDetails.targetId;
            const targetFetched = await driveFetchJson<DriveFile>(
              `/files/${encodeURIComponent(
                targetId
              )}?fields=id,name,mimeType,thumbnailLink&supportsAllDrives=true`,
              tok
            );
            cacheFilesMeta([fetched, targetFetched], tok);
            meta = getCachedMeta(targetId);
            return;
          }
          cacheFilesMeta([fetched], tok);
          meta = getCachedMeta(targetId);
        };

        if (!meta || !meta.mimeType || !meta.thumbnailLink) {
          await refreshMeta();
        }

        const tryBrowserThumbFetch = async (thumbLink: string): Promise<Response | null> => {
          try {
            const sized = resizeGoogleThumbnailUrl(thumbLink, sizeParam);
            const thumbResp = await fetch(sized);
            if (thumbResp.ok) {
              const cType = thumbResp.headers.get('content-type') || 'image/jpeg';
              if (cType.startsWith('image/') && cType !== 'image/svg+xml') {
                const buf = await thumbResp.arrayBuffer();
                return new Response(buf, {
                  status: 200,
                  headers: { 'Content-Type': cType },
                });
              }
            }
          } catch {
            // Fall back if lh3/drive blocks CORS
          }
          return null;
        };

        if (meta?.thumbnailLink) {
          const firstTry = await tryBrowserThumbFetch(meta.thumbnailLink);
          if (firstTry) return firstTry;

          if (!fetchedFresh) {
            const prevLink = meta.thumbnailLink;
            await refreshMeta().catch(() => {});
            if (meta?.thumbnailLink && meta.thumbnailLink !== prevLink) {
              const retryResp = await tryBrowserThumbFetch(meta.thumbnailLink);
              if (retryResp) return retryResp;
            }
          }
        }

        const mimeType = meta?.mimeType || '';
        const lowerMime = mimeType.toLowerCase();
        const lowerName = (meta?.name || '').toLowerCase();
        const isRawUnrenderable =
          lowerMime.includes('heic') ||
          lowerMime.includes('heif') ||
          lowerName.endsWith('.heic') ||
          lowerName.endsWith('.heif') ||
          lowerName.endsWith('.hif');

        if (mimeType.startsWith('image/') && mimeType !== 'image/svg+xml' && !isRawUnrenderable) {
          const mediaResp = await fetch(
            `${DRIVE_API_BASE}/files/${encodeURIComponent(targetId)}?alt=media&supportsAllDrives=true`,
            { headers: { Authorization: `Bearer ${tok}` } }
          );
          if (mediaResp.ok) {
            return new Response(mediaResp.body, {
              status: 200,
              headers: {
                'Content-Type': mediaResp.headers.get('content-type') || mimeType,
              },
            });
          }
        }

        const err = new Error('Brak miniatury') as Error & { status?: number };
        err.status = 404;
        throw err;
      };

      try {
        const { result } = await runWithTokenFallback(tokens, fetchThumbWithToken);
        return result;
      } catch {
        return new Response(null, { status: 404 });
      }
    }

    if (pathname.startsWith('/api/drive/preview/')) {
      const fileId = decodeURIComponent(pathname.slice('/api/drive/preview/'.length));
      const isDownload = parsedUrl.searchParams.get('download') === '1';
      const tokens = getCandidateTokens(ctx, explicitToken, fileId);
      if (tokens.length === 0) {
        return oauthRequiredResponse('Połącz konto Google Drive, aby otworzyć podgląd pliku.');
      }

      const fetchPreviewWithToken = async (tok: string): Promise<Response> => {
        let meta = getCachedMeta(fileId);
        let targetId =
          meta?.mimeType === SHORTCUT_MIME && meta.shortcutTargetId
            ? meta.shortcutTargetId
            : fileId;
        if (!meta || !meta.mimeType || meta.mimeType === SHORTCUT_MIME) {
          const fetched = await driveFetchJson<DriveFile>(
            `/files/${encodeURIComponent(
              targetId
            )}?fields=id,name,mimeType,shortcutDetails(targetId,targetMimeType)&supportsAllDrives=true`,
            tok
          );
          if (fetched.mimeType === SHORTCUT_MIME && fetched.shortcutDetails?.targetId) {
            targetId = fetched.shortcutDetails.targetId;
            const targetFetched = await driveFetchJson<DriveFile>(
              `/files/${encodeURIComponent(
                targetId
              )}?fields=id,name,mimeType&supportsAllDrives=true`,
              tok
            );
            cacheFilesMeta([fetched, targetFetched], tok);
            meta = getCachedMeta(targetId);
          } else {
            cacheFilesMeta([fetched], tok);
            meta = getCachedMeta(targetId);
          }
        }

        let mimeType = meta?.mimeType || 'application/octet-stream';
        const lowerMetaName = (meta?.name || '').toLowerCase();
        if (!mimeType || mimeType === 'application/octet-stream') {
          if (
            lowerMetaName.endsWith('.heic') ||
            lowerMetaName.endsWith('.heif') ||
            lowerMetaName.endsWith('.hif')
          ) {
            mimeType = lowerMetaName.endsWith('.heif') ? 'image/heif' : 'image/heic';
          } else {
            const audioMime = inferAudioMimeType(meta?.name);
            if (audioMime) {
              mimeType = audioMime;
            }
          }
        }
        const exportInfo = GOOGLE_EXPORT_MAP[mimeType];

        if (exportInfo) {
          const targetMime = isDownload ? exportInfo.mimeType : 'application/pdf';
          const exportResp = await fetch(
            `${DRIVE_API_BASE}/files/${encodeURIComponent(
              targetId
            )}/export?mimeType=${encodeURIComponent(targetMime)}`,
            { headers: { Authorization: `Bearer ${tok}` } }
          );
          if (!exportResp.ok) {
            const err = new Error(
              await parseDriveApiError(exportResp, 'Nie udało się wyeksportować pliku.')
            ) as Error & { status?: number };
            err.status = exportResp.status;
            throw err;
          }
          return new Response(exportResp.body, {
            status: 200,
            headers: {
              'Content-Type': exportResp.headers.get('content-type') || targetMime,
            },
          });
        }

        const mediaResp = await fetch(
          `${DRIVE_API_BASE}/files/${encodeURIComponent(targetId)}?alt=media&supportsAllDrives=true`,
          { headers: { Authorization: `Bearer ${tok}` } }
        );
        if (!mediaResp.ok) {
          const err = new Error(
            await parseDriveApiError(mediaResp, 'Nie udało się pobrać pliku.')
          ) as Error & { status?: number };
          err.status = mediaResp.status;
          throw err;
        }
        const outHeaders = new Headers();
        const upstreamType = mediaResp.headers.get('content-type');
        const resolvedType =
          upstreamType && upstreamType !== 'application/octet-stream' ? upstreamType : mimeType;
        outHeaders.set('Content-Type', resolvedType);
        const contentLen = mediaResp.headers.get('content-length');
        if (contentLen) outHeaders.set('Content-Length', contentLen);
        return new Response(mediaResp.body, { status: 200, headers: outHeaders });
      };

      const { result } = await runWithTokenFallback(tokens, fetchPreviewWithToken);
      return result;
    }

    if (pathname === '/api/drive/folder' && method === 'POST') {
      const name = typeof bodyObj.name === 'string' ? bodyObj.name.trim() : '';
      const parentId = typeof bodyObj.parentId === 'string' ? bodyObj.parentId.trim() : '';
      const token =
        !explicitToken && hasExplicitNullToken
          ? null
          : resolveBestToken(ctx, explicitToken, parentId);
      if (!token) {
        return oauthRequiredResponse('Połącz konto Google Drive, aby utworzyć folder.');
      }
      const created = await driveFetchJson<DriveFile>(
        '/files?supportsAllDrives=true&fields=id,name,mimeType,modifiedTime,parents,owners(displayName,emailAddress),capabilities(canAddChildren,canEdit)',
        token,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name,
            mimeType: FOLDER_MIME,
            parents: [parentId],
          }),
        }
      );
      cacheFilesMeta([created], token);
      return jsonResponse({ file: created }, 201);
    }

    if (pathname.startsWith('/api/drive/files/') && method === 'PATCH') {
      const fileId = decodeURIComponent(pathname.slice('/api/drive/files/'.length));
      const name = typeof bodyObj.name === 'string' ? bodyObj.name.trim() : '';
      const token = resolveBestToken(ctx, explicitToken, fileId);
      if (!token) {
        return oauthRequiredResponse('Połącz konto Google Drive, aby zmienić nazwę.');
      }
      const updated = await driveFetchJson<DriveFile>(
        `/files/${encodeURIComponent(fileId)}?supportsAllDrives=true&fields=id,name,mimeType,modifiedTime`,
        token,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name }),
        }
      );
      return jsonResponse({ file: updated });
    }

    if (pathname.startsWith('/api/drive/files/') && method === 'DELETE') {
      const fileId = decodeURIComponent(pathname.slice('/api/drive/files/'.length));
      const parentId = parsedUrl.searchParams.get('parentId')?.trim() || '';
      const token = resolveBestToken(ctx, explicitToken, fileId);
      if (!token) {
        return oauthRequiredResponse('Połącz konto Google Drive, aby usunąć element.');
      }
      try {
        await driveFetchJson(
          `/files/${encodeURIComponent(fileId)}?supportsAllDrives=true`,
          token,
          {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ trashed: true }),
          }
        );
        return jsonResponse({ success: true, method: 'trashed' });
      } catch (err) {
        if (parentId) {
          await driveFetchJson(
            `/files/${encodeURIComponent(fileId)}?removeParents=${encodeURIComponent(
              parentId
            )}&supportsAllDrives=true`,
            token,
            { method: 'PATCH' }
          );
          return jsonResponse({ success: true, method: 'unlinked' });
        }
        throw err;
      }
    }

    if (pathname === '/api/drive/copy' && method === 'POST') {
      const fileId = typeof bodyObj.fileId === 'string' ? bodyObj.fileId.trim() : '';
      const parentId = typeof bodyObj.parentId === 'string' ? bodyObj.parentId.trim() : '';
      const name = typeof bodyObj.name === 'string' ? bodyObj.name.trim() : '';
      const token =
        !explicitToken && hasExplicitNullToken
          ? null
          : resolveBestToken(ctx, explicitToken, parentId || fileId);
      if (!token) {
        return oauthRequiredResponse('Połącz konto Google Drive, aby utworzyć kopię pliku.');
      }
      const copied = await driveFetchJson<DriveFile>(
        `/files/${encodeURIComponent(
          fileId
        )}/copy?supportsAllDrives=true&fields=id,name,mimeType,size,modifiedTime,parents,capabilities(canEdit,canRename,canTrash,canDelete)`,
        token,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...(name ? { name } : {}),
            ...(parentId ? { parents: [parentId] } : {}),
          }),
        }
      );
      cacheFilesMeta([copied], token);
      return jsonResponse({ file: copied }, 201);
    }

    if (pathname === '/api/drive/share' && method === 'POST') {
      const fileId = typeof bodyObj.fileId === 'string' ? bodyObj.fileId.trim() : '';
      const email = typeof bodyObj.email === 'string' ? bodyObj.email.trim().toLowerCase() : '';
      const role = bodyObj.role === 'writer' ? 'writer' : 'reader';
      const shareType = bodyObj.shareType === 'anyone' ? 'anyone' : 'user';
      const sourceOAuthToken =
        typeof bodyObj.sourceOAuthToken === 'string' ? bodyObj.sourceOAuthToken.trim() : '';

      const tokens = getCandidateTokens(ctx, sourceOAuthToken || explicitToken, fileId);
      if (tokens.length === 0) {
        if (shareType === 'anyone') {
          return oauthRequiredResponse('Połącz konto Google Drive, aby włączyć link udostępniania.');
        }
        return jsonResponse({
          success: false,
          driveShared: false,
          code: 'DRIVE_OAUTH_REQUIRED',
          reason: 'Brak aktywnego połączenia Google Drive OAuth dla tego pliku.',
        });
      }

      try {
        const { result } = await runWithTokenFallback(tokens, async (tok) => {
          const permBody =
            shareType === 'anyone'
              ? { type: 'anyone', role }
              : { type: 'user', role, emailAddress: email };
          const q =
            shareType === 'user'
              ? 'supportsAllDrives=true&sendNotificationEmail=false'
              : 'supportsAllDrives=true';
          await driveFetchJson(
            `/files/${encodeURIComponent(fileId)}/permissions?${q}`,
            tok,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(permBody),
            }
          );
          const meta = await driveFetchJson<{ id: string; webViewLink?: string }>(
            `/files/${encodeURIComponent(fileId)}?fields=id,webViewLink&supportsAllDrives=true`,
            tok
          ).catch(() => null);
          return { webViewLink: meta?.webViewLink || null };
        });

        return jsonResponse({
          success: true,
          driveShared: true,
          webViewLink: result.webViewLink,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Nie udało się nadać uprawnień na Dysku Google.';
        const status =
          err && typeof err === 'object' && typeof (err as { status?: number }).status === 'number'
            ? (err as { status: number }).status
            : 400;
        if (shareType === 'anyone') {
          return jsonResponse(
            {
              success: false,
              driveShared: false,
              error: msg,
              ...(status === 401 ? { code: 'DRIVE_OAUTH_REQUIRED' } : {}),
            },
            status >= 400 && status < 600 ? status : 400
          );
        }
        return jsonResponse({
          success: true,
          driveShared: false,
          reason: msg,
          ...(status === 401 ? { code: 'DRIVE_OAUTH_REQUIRED' } : {}),
        });
      }
    }

    if (pathname === '/api/drive/transfer' && method === 'POST') {
      const fileId = typeof bodyObj.fileId === 'string' ? bodyObj.fileId.trim() : '';
      const sourceParentId =
        typeof bodyObj.sourceParentId === 'string' ? bodyObj.sourceParentId.trim() : '';
      const targetParentId =
        typeof bodyObj.targetParentId === 'string' ? bodyObj.targetParentId.trim() : '';
      const mode = bodyObj.mode === 'move' ? 'move' : 'copy';
      const sameAccountHint = Boolean(bodyObj.sameAccount);
      const mergeExisting = Boolean(bodyObj.mergeExisting);
      const permanentDeleteSource = Boolean(bodyObj.permanentDeleteSource);
      const sourceOAuthBody =
        typeof bodyObj.sourceOAuthToken === 'string' ? bodyObj.sourceOAuthToken.trim() : '';

      if (!fileId || !targetParentId) {
        return jsonResponse({ error: 'Wymagane jest ID pliku i folderu docelowego.' }, 400);
      }
      if (fileId === targetParentId) {
        return jsonResponse({ error: 'Nie można przenieść folderu do samego siebie.' }, 400);
      }

      const targetToken =
        !explicitToken && hasExplicitNullToken
          ? null
          : resolveBestToken(ctx, explicitToken, targetParentId);
      const sourceToken =
        sourceOAuthBody ||
        getCachedMeta(fileId)?.accessToken ||
        resolveBestToken(ctx, explicitToken, sourceParentId || fileId) ||
        targetToken;

      if (!targetToken || !sourceToken) {
        return oauthRequiredResponse('Połącz konto Google Drive, aby wykonać transfer.');
      }

      const sourceMeta = await driveFetchJson<{
        id: string;
        name?: string;
        mimeType?: string;
        parents?: string[];
      }>(
        `/files/${encodeURIComponent(fileId)}?fields=id,name,mimeType,parents&supportsAllDrives=true`,
        sourceToken
      );

      const effectiveSourceParent =
        (sourceParentId && sourceParentId !== 'root' ? sourceParentId : '') ||
        sourceMeta.parents?.[0] ||
        '';

      // Fast same-account move via addParents/removeParents (files AND folders)
      const explicitCrossAccountMove = bodyObj.sameAccount === false;
      if (
        mode === 'move' &&
        !explicitCrossAccountMove &&
        (sameAccountHint || sourceToken === targetToken)
      ) {
        if (sourceMeta.parents?.includes(targetParentId)) {
          return jsonResponse({ file: sourceMeta, moveStatus: 'unlinked' });
        }
        try {
          const params = new URLSearchParams({
            addParents: targetParentId,
            supportsAllDrives: 'true',
            fields: 'id,name,mimeType,size,modifiedTime,parents,webViewLink,thumbnailLink,owners(displayName,emailAddress)',
          });
          if (effectiveSourceParent) {
            params.set('removeParents', effectiveSourceParent);
          }
          const moved = await driveFetchJson<DriveFile>(
            `/files/${encodeURIComponent(fileId)}?${params.toString()}`,
            targetToken,
            { method: 'PATCH' }
          );
          cacheFilesMeta([moved], targetToken);
          return jsonResponse({ file: moved, moveStatus: 'unlinked', idMap: { [fileId]: moved } });
        } catch {
          // Fall back to stream transfer + delete source if fast move isn't allowed
        }
      }

      const trashOrUnlinkBrowser = async (
        itemId: string,
        parentToUnlink: string
      ): Promise<'deleted' | 'trashed' | 'unlinked' | 'copy_only_permission_denied'> => {
        const cleanupTokens = Array.from(new Set([sourceToken, targetToken].filter(Boolean)));
        if (permanentDeleteSource) {
          for (const tok of cleanupTokens) {
            try {
              await driveFetchJson(
                `/files/${encodeURIComponent(itemId)}?supportsAllDrives=true`,
                tok,
                { method: 'DELETE' }
              );
              return 'deleted';
            } catch {
              // Try next token or fall back to trash
            }
          }
        }
        for (const tok of cleanupTokens) {
          try {
            await driveFetchJson(
              `/files/${encodeURIComponent(itemId)}?supportsAllDrives=true`,
              tok,
              {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ trashed: true }),
              }
            );
            return 'trashed';
          } catch {
            // Try next token or unlink
          }
        }
        if (parentToUnlink) {
          for (const tok of cleanupTokens) {
            try {
              await driveFetchJson(
                `/files/${encodeURIComponent(itemId)}?removeParents=${encodeURIComponent(
                  parentToUnlink
                )}&supportsAllDrives=true`,
                tok,
                { method: 'PATCH' }
              );
              return 'unlinked';
            } catch {
              // Try next token
            }
          }
        }
        return 'copy_only_permission_denied';
      };

      const transferBrowserSingleFile = async (
        metaItem: { id: string; name?: string; mimeType?: string },
        destParentId: string
      ): Promise<DriveFile> => {
        const origMime = metaItem.mimeType || 'application/octet-stream';
        const exportInfo = GOOGLE_EXPORT_MAP[origMime];
        let downloadUrl = `${DRIVE_API_BASE}/files/${encodeURIComponent(
          metaItem.id
        )}?alt=media&supportsAllDrives=true`;
        let uploadMime = origMime;
        let uploadName = metaItem.name || 'Plik';

        if (exportInfo) {
          downloadUrl = `${DRIVE_API_BASE}/files/${encodeURIComponent(
            metaItem.id
          )}/export?mimeType=${encodeURIComponent(exportInfo.mimeType)}`;
          uploadMime = exportInfo.mimeType;
          if (!uploadName.endsWith(exportInfo.extension)) {
            uploadName += exportInfo.extension;
          }
        }

        const mediaResp = await fetch(downloadUrl, {
          headers: { Authorization: `Bearer ${sourceToken}` },
        });
        if (!mediaResp.ok) {
          throw new Error(await parseDriveApiError(mediaResp, 'Nie udało się pobrać pliku źródłowego.'));
        }
        const fileBlob = await mediaResp.blob();

        const uploaded = await uploadBlobToGoogleDrive(
          targetToken,
          destParentId,
          uploadName,
          uploadMime,
          fileBlob
        );
        cacheFilesMeta([uploaded], targetToken);
        return uploaded;
      };

      const findExistingBrowserSubfolder = async (
        folderName: string,
        destParentId: string
      ): Promise<DriveFile | null> => {
        if (!mergeExisting) return null;
        try {
          const params = new URLSearchParams({
            q: `'${destParentId}' in parents and mimeType = '${FOLDER_MIME}' and trashed = false and name = '${escapeDriveQuery(
              folderName
            )}'`,
            fields: 'files(id,name,mimeType,modifiedTime,parents)',
            pageSize: '5',
            supportsAllDrives: 'true',
            includeItemsFromAllDrives: 'true',
          });
          const res = await driveFetchJson<{ files?: DriveFile[] }>(
            `/files?${params.toString()}`,
            targetToken
          );
          return res.files?.[0] || null;
        } catch {
          return null;
        }
      };

      const rawTrackedIds = Array.isArray(bodyObj.trackedStarredIds)
        ? (bodyObj.trackedStarredIds as unknown[]).filter(
            (id): id is string => typeof id === 'string' && id.length > 0
          )
        : [];
      const trackedStarredSet = new Set<string>(rawTrackedIds);
      const idMap: Record<string, DriveFile> = {};
      const recordBrowserIdMapping = (oldId: string | null | undefined, nextFile: DriveFile) => {
        if (!oldId || !nextFile?.id) return;
        if (Object.keys(idMap).length < 2000 || trackedStarredSet.has(oldId) || oldId === fileId) {
          idMap[oldId] = nextFile;
        }
      };

      const transferBrowserFolderRecursive = async (
        srcFolderId: string,
        srcFolderName: string,
        destParentId: string,
        depth = 0
      ): Promise<{ createdFolder: DriveFile; hadPartialError: boolean }> => {
        if (depth > 12) {
          throw new Error('Przekroczono maksymalną głębokość zagnieżdżenia folderów (12).');
        }
        const existingTarget = await findExistingBrowserSubfolder(srcFolderName, destParentId);
        const createdFolder =
          existingTarget ||
          (await driveFetchJson<DriveFile>(
            '/files?supportsAllDrives=true&fields=id,name,mimeType,modifiedTime,parents,webViewLink,thumbnailLink,owners(displayName,emailAddress)',
            targetToken,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                name: srcFolderName,
                mimeType: FOLDER_MIME,
                parents: [destParentId],
              }),
            }
          ));
        recordBrowserIdMapping(srcFolderId, createdFolder);

        let nextPageToken: string | undefined;
        let hadPartialError = false;
        do {
          const listParams = new URLSearchParams({
            q: `'${srcFolderId}' in parents and trashed = false`,
            fields: 'nextPageToken, files(id, name, mimeType, parents)',
            pageSize: '1000',
            supportsAllDrives: 'true',
            includeItemsFromAllDrives: 'true',
          });
          if (nextPageToken) listParams.set('pageToken', nextPageToken);
          const listRes = await driveFetchJson<{ files?: DriveFile[]; nextPageToken?: string }>(
            `/files?${listParams.toString()}`,
            sourceToken
          );
          for (const child of listRes.files || []) {
            if (!child.id) continue;
            if (child.mimeType === FOLDER_MIME) {
              const sub = await transferBrowserFolderRecursive(
                child.id,
                child.name || 'Folder',
                createdFolder.id,
                depth + 1
              );
              if (sub.hadPartialError) hadPartialError = true;
            } else {
              try {
                const uploadedChild = await transferBrowserSingleFile(child, createdFolder.id);
                recordBrowserIdMapping(child.id, uploadedChild);
              } catch {
                hadPartialError = true;
              }
            }
          }
          nextPageToken = listRes.nextPageToken;
        } while (nextPageToken);

        return { createdFolder, hadPartialError };
      };

      if (sourceMeta.mimeType === FOLDER_MIME) {
        const { createdFolder, hadPartialError } = await transferBrowserFolderRecursive(
          fileId,
          sourceMeta.name || 'Folder',
          targetParentId
        );
        if (mode === 'copy') {
          return jsonResponse({ file: createdFolder, moveStatus: 'copied', idMap }, 201);
        }
        const moveStatus = hadPartialError
          ? 'copy_only_permission_denied'
          : await trashOrUnlinkBrowser(fileId, effectiveSourceParent);
        return jsonResponse({ file: createdFolder, moveStatus, idMap }, 201);
      }

      const uploaded = await transferBrowserSingleFile(sourceMeta, targetParentId);
      recordBrowserIdMapping(fileId, uploaded);

      if (mode === 'copy') {
        return jsonResponse({ file: uploaded, moveStatus: 'copied', idMap }, 201);
      }

      const moveStatus = await trashOrUnlinkBrowser(fileId, effectiveSourceParent);
      return jsonResponse({ file: uploaded, moveStatus, idMap }, 201);
    }

    // 12b. Resolve relative folder path segments from configured root
    const pathMatch = pathname.match(/^\/api\/drive\/folder-path\/([^/]+)$/);
    if (method === 'GET' && pathMatch) {
      const folderId = decodeURIComponent(pathMatch[1]).trim();
      const rawRoots = parsedUrl.searchParams.get('rootIds') || '';
      const stopRootIds = new Set(
        rawRoots
          .split(',')
          .map((id) => id.trim())
          .filter((id) => id && id !== 'root')
      );
      const tokens = getCandidateTokens(ctx, explicitToken, folderId);
      if (tokens.length === 0) {
        return oauthRequiredResponse('Połącz konto Google Drive, aby odczytać ścieżkę folderu.');
      }

      const { result } = await runWithTokenFallback(tokens, async (token) => {
        const readNode = async (id: string) => {
          const meta = await driveFetchJson<{ id: string; name?: string; parents?: string[] }>(
            `/files/${encodeURIComponent(id)}?fields=id,name,parents&supportsAllDrives=true`,
            token
          );
          cacheFilesMeta([meta as DriveFile], token);
          return {
            id: meta.id || id,
            name: meta.name || 'Folder',
            parents: meta.parents || [],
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
        return {
          folderId: targetNode.id,
          folderName: targetNode.name,
          parentSegments,
          ancestors: chain,
          displayPath: `/${[...parentSegments, targetNode.name].filter(Boolean).join('/')}`,
        };
      });

      return jsonResponse(result);
    }

    // 13. Folder Tree Crawl for Shared Collection snapshots
    const treeMatch = pathname.match(/^\/api\/drive\/folder-tree\/([^/]+)$/);
    if (method === 'GET' && treeMatch) {
      const rootId = decodeURIComponent(treeMatch[1]);
      const sourceAccountId = parsedUrl.searchParams.get('accountId') || undefined;
      const tokens = getCandidateTokens(ctx, explicitToken, rootId, sourceAccountId);
      if (tokens.length === 0) {
        return oauthRequiredResponse('Połącz konto Google Drive, aby pobrać drzewo folderu.');
      }

      const crawlTree = async (
        folderId: string,
        token: string,
        depth = 0,
        budget = { remaining: 1000 },
        visited = new Set<string>()
      ): Promise<SharedCollectionItem[]> => {
        if (depth > 8 || budget.remaining <= 0 || visited.has(folderId)) return [];
        visited.add(folderId);
        const list: SharedCollectionItem[] = [];
        let pageToken: string | undefined;
        do {
          const params = new URLSearchParams({
            q: `'${folderId}' in parents and trashed = false`,
            fields:
              'nextPageToken, files(id, name, mimeType, size, modifiedTime, thumbnailLink, webViewLink, shortcutDetails(targetId, targetMimeType))',
            pageSize: '1000',
            supportsAllDrives: 'true',
            includeItemsFromAllDrives: 'true',
          });
          if (pageToken) params.set('pageToken', pageToken);
          const page = await driveFetchJson<{ files?: DriveFile[]; nextPageToken?: string }>(
            `/files?${params.toString()}`,
            token
          );
          for (const f of page.files || []) {
            if (!f.id || budget.remaining <= 0) continue;
            budget.remaining -= 1;
            const effId =
              f.mimeType === SHORTCUT_MIME && f.shortcutDetails?.targetId
                ? f.shortcutDetails.targetId
                : f.id;
            const effMime =
              f.mimeType === SHORTCUT_MIME && f.shortcutDetails?.targetMimeType
                ? f.shortcutDetails.targetMimeType
                : f.mimeType;
            let children: SharedCollectionItem[] | undefined;
            if (effMime === FOLDER_MIME) {
              children = await crawlTree(effId, token, depth + 1, budget, visited);
            }
            list.push({
              id: f.id,
              name: f.name || 'Plik',
              mimeType: f.mimeType || 'application/octet-stream',
              ...(f.size ? { size: f.size } : {}),
              ...(f.modifiedTime ? { modifiedTime: f.modifiedTime } : {}),
              ...(f.thumbnailLink ? { thumbnailLink: f.thumbnailLink } : {}),
              ...(f.webViewLink ? { webViewLink: f.webViewLink } : {}),
              ...(sourceAccountId ? { sourceAccountId } : {}),
              ...(f.shortcutDetails ? { shortcutDetails: f.shortcutDetails } : {}),
              addedAt: Date.now(),
              ...(children ? { children } : {}),
            });
          }
          pageToken = page.nextPageToken;
        } while (pageToken && budget.remaining > 0);
        return list;
      };

      const { result: items } = await runWithTokenFallback(tokens, (tok) => crawlTree(rootId, tok));
      return jsonResponse({ items });
    }

    // 14. Browser-mode ZIP download for folders & multi-select
    if (method === 'POST' && pathname === '/api/drive/download-zip') {
      const rawItems = Array.isArray(bodyObj.items) ? (bodyObj.items as DriveFile[]) : [];
      const tokensByAccountId =
        bodyObj.tokensByAccountId && typeof bodyObj.tokensByAccountId === 'object'
          ? (bodyObj.tokensByAccountId as Record<string, string>)
          : {};
      if (rawItems.length === 0) {
        return jsonResponse({ error: 'Brak elementów do spakowania w ZIP.' }, 400);
      }

      const zipEntries: Record<string, Uint8Array> = {};
      const usedPaths = new Set<string>();
      const cleanSeg = (s: string) =>
        s.replace(/[\x00-\x1f\x7f<>:"/\\|?*]+/g, '_').replace(/^\.+/, '').trim() || 'plik';

      const uniqueZipPath = (rawPath: string) => {
        const clean = rawPath
          .split('/')
          .filter((p) => p && p !== '.' && p !== '..')
          .map(cleanSeg)
          .join('/') || 'plik';
        if (!usedPaths.has(clean.toLowerCase())) {
          usedPaths.add(clean.toLowerCase());
          return clean;
        }
        const slash = clean.lastIndexOf('/');
        const dir = slash >= 0 ? clean.slice(0, slash + 1) : '';
        const name = slash >= 0 ? clean.slice(slash + 1) : clean;
        const dot = name.lastIndexOf('.');
        const base = dot > 0 ? name.slice(0, dot) : name;
        const ext = dot > 0 ? name.slice(dot) : '';
        let n = 2;
        while (n < 5000) {
          const cand = `${dir}${base} (${n})${ext}`;
          if (!usedPaths.has(cand.toLowerCase())) {
            usedPaths.add(cand.toLowerCase());
            return cand;
          }
          n += 1;
        }
        return clean;
      };

      const collectIntoZip = async (
        itemsToZip: DriveFile[],
        prefix: string,
        visited = new Set<string>()
      ) => {
        for (const item of itemsToZip) {
          if (Object.keys(zipEntries).length >= 500) break;
          const accToken = item.sourceAccountId ? tokensByAccountId[item.sourceAccountId] : undefined;
          const tokens = getCandidateTokens(
            ctx,
            accToken || explicitToken,
            item.id,
            item.sourceAccountId
          );
          if (tokens.length === 0) continue;

          const effMime =
            item.mimeType === SHORTCUT_MIME && item.shortcutDetails?.targetMimeType
              ? item.shortcutDetails.targetMimeType
              : item.mimeType || 'application/octet-stream';
          const effId =
            item.mimeType === SHORTCUT_MIME && item.shortcutDetails?.targetId
              ? item.shortcutDetails.targetId
              : item.id;
          const pathHere = prefix ? `${prefix}/${cleanSeg(item.name)}` : cleanSeg(item.name);

          if (effMime === FOLDER_MIME) {
            if (visited.has(effId)) continue;
            visited.add(effId);
            const { result: children } = await runWithTokenFallback(tokens, async (tok) => {
              const collected: DriveFile[] = [];
              let pt: string | undefined;
              do {
                const params = new URLSearchParams({
                  q: `'${effId}' in parents and trashed = false`,
                  fields: 'nextPageToken, files(id, name, mimeType, shortcutDetails(targetId, targetMimeType))',
                  pageSize: '1000',
                  supportsAllDrives: 'true',
                  includeItemsFromAllDrives: 'true',
                });
                if (pt) params.set('pageToken', pt);
                const page = await driveFetchJson<{ files?: DriveFile[]; nextPageToken?: string }>(
                  `/files?${params.toString()}`,
                  tok
                );
                collected.push(...(page.files || []));
                pt = page.nextPageToken;
              } while (pt);
              return collected;
            });
            await collectIntoZip(
              children.map((c: DriveFile) => ({ ...c, sourceAccountId: item.sourceAccountId })),
              pathHere,
              visited
            );
          } else {
            const exportSpec = GOOGLE_EXPORT_MAP[effMime];
            const finalPath = uniqueZipPath(
              exportSpec && !pathHere.toLowerCase().endsWith(exportSpec.extension)
                ? `${pathHere}${exportSpec.extension}`
                : pathHere
            );
            try {
              const { result: bytes } = await runWithTokenFallback(tokens, async (tok) => {
                const targetUrl = exportSpec
                  ? `${DRIVE_API_BASE}/files/${encodeURIComponent(
                      effId
                    )}/export?mimeType=${encodeURIComponent(exportSpec.mimeType)}`
                  : `${DRIVE_API_BASE}/files/${encodeURIComponent(
                      effId
                    )}?alt=media&supportsAllDrives=true`;
                const r = await fetch(targetUrl, {
                  headers: { Authorization: `Bearer ${tok}` },
                });
                if (!r.ok) {
                  const err = new Error(`HTTP ${r.status}`) as Error & { status?: number };
                  err.status = r.status;
                  throw err;
                }
                return new Uint8Array(await r.arrayBuffer());
              });
              zipEntries[finalPath] = bytes;
            } catch {
              // Skip unreadable file
            }
          }
        }
      };

      await collectIntoZip(rawItems, '');
      if (Object.keys(zipEntries).length === 0) {
        return jsonResponse({ error: 'Brak plików do spakowania w ZIP.' }, 404);
      }
      const zipped = zipSync(zipEntries, { level: 0 });
      return new Response(new Uint8Array(zipped), {
        status: 200,
        headers: { 'Content-Type': 'application/zip' },
      });
    }

    return jsonResponse({ error: `Nieznany endpoint przeglądarkowy: ${pathname}` }, 404);
  } catch (err) {
    const status =
      err && typeof err === 'object' && typeof (err as { status?: number }).status === 'number'
        ? (err as { status: number }).status
        : 500;
    const errCode =
      err && typeof err === 'object' && typeof (err as { code?: string }).code === 'string'
        ? (err as { code: string }).code
        : undefined;
    const message = err instanceof Error ? err.message : 'Błąd żądania Google Drive API.';
    return jsonResponse(
      {
        error: message,
        ...(status === 401 || errCode === 'DRIVE_OAUTH_REQUIRED'
          ? { code: 'DRIVE_OAUTH_REQUIRED' }
          : {}),
      },
      status >= 400 && status < 600 ? status : 500
    );
  }
}

async function uploadBlobToGoogleDrive(
  accessToken: string,
  parentId: string,
  name: string,
  mimeType: string,
  blob: Blob,
  overwriteFileId?: string
): Promise<DriveFile> {
  if (blob.size === 0) {
    if (overwriteFileId) {
      const emptyUpdate = await fetch(
        `${DRIVE_UPLOAD_BASE}/files/${encodeURIComponent(
          overwriteFileId
        )}?uploadType=media&supportsAllDrives=true&fields=id,name,mimeType,size,modifiedTime,parents,owners(displayName,emailAddress)`,
        {
          method: 'PATCH',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': mimeType,
          },
          body: blob,
        }
      );
      if (!emptyUpdate.ok) {
        throw new Error(await parseDriveApiError(emptyUpdate, 'Nie udało się podmienić pliku.'));
      }
      return parseResponseJsonSafe<DriveFile>(emptyUpdate, 'Błąd odpowiedzi po podmianie pliku.');
    }
    return driveFetchJson<DriveFile>(
      '/files?supportsAllDrives=true&fields=id,name,mimeType,size,modifiedTime,parents,owners(displayName,emailAddress)',
      accessToken,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name,
          mimeType,
          parents: [parentId],
        }),
      }
    );
  }

  const initUrl = overwriteFileId
    ? `${DRIVE_UPLOAD_BASE}/files/${encodeURIComponent(
        overwriteFileId
      )}?uploadType=resumable&supportsAllDrives=true&fields=id,name,mimeType,size,modifiedTime,parents,owners(displayName,emailAddress)`
    : `${DRIVE_UPLOAD_BASE}/files?uploadType=resumable&supportsAllDrives=true&fields=id,name,mimeType,size,modifiedTime,parents,owners(displayName,emailAddress)`;

  const initRes = await fetch(initUrl, {
    method: overwriteFileId ? 'PATCH' : 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json; charset=UTF-8',
      'X-Upload-Content-Type': mimeType,
      'X-Upload-Content-Length': String(blob.size),
    },
    body: JSON.stringify(
      overwriteFileId
        ? { name, mimeType }
        : {
            name,
            mimeType,
            parents: [parentId],
          }
    ),
  });
  if (!initRes.ok) {
    throw new Error(await parseDriveApiError(initRes, 'Nie udało się rozpocząć wysyłania do Google Drive.'));
  }
  const uploadUrl = initRes.headers.get('location');
  if (!uploadUrl) {
    throw new Error('Google Drive nie zwrócił adresu sesji wysyłania.');
  }

  const putRes = await fetch(uploadUrl, {
    method: 'PUT',
    headers: {
      'Content-Type': mimeType,
    },
    body: blob,
  });
  if (!putRes.ok) {
    throw new Error(await parseDriveApiError(putRes, 'Wysyłanie pliku do Google Drive nie powiodło się.'));
  }
  return parseResponseJsonSafe<DriveFile>(putRes, 'Błąd odpowiedzi po wysłaniu pliku.');
}

export async function uploadFileDirectlyToGoogleDrive(params: {
  file: File;
  parentId: string;
  accessToken: string;
  onProgress: (pct: number) => void;
  fileNameOverride?: string;
  overwriteFileId?: string;
}): Promise<DriveFile> {
  const { file, parentId, accessToken, onProgress, fileNameOverride, overwriteFileId } = params;
  const targetName = (fileNameOverride || file.name).trim() || file.name;
  const mimeType = file.type || 'application/octet-stream';

  if (file.size === 0) {
    onProgress(50);
    const created = await uploadBlobToGoogleDrive(
      accessToken,
      parentId,
      targetName,
      mimeType,
      file,
      overwriteFileId
    );
    onProgress(100);
    return created;
  }

  const initUrl = overwriteFileId
    ? `${DRIVE_UPLOAD_BASE}/files/${encodeURIComponent(
        overwriteFileId
      )}?uploadType=resumable&supportsAllDrives=true&fields=id,name,mimeType,size,modifiedTime,parents`
    : `${DRIVE_UPLOAD_BASE}/files?uploadType=resumable&supportsAllDrives=true&fields=id,name,mimeType,size,modifiedTime,parents`;

  const initRes = await fetch(initUrl, {
    method: overwriteFileId ? 'PATCH' : 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json; charset=UTF-8',
      'X-Upload-Content-Type': mimeType,
      'X-Upload-Content-Length': String(file.size),
    },
    body: JSON.stringify(
      overwriteFileId
        ? { name: targetName, mimeType }
        : {
            name: targetName,
            mimeType,
            parents: [parentId],
          }
    ),
  });

  if (!initRes.ok) {
    if (initRes.status === 401) {
      const err = new Error('Sesja OAuth Google Drive wygasła.') as Error & { code?: string };
      err.code = 'DRIVE_OAUTH_REQUIRED';
      throw err;
    }
    throw new Error(
      await parseDriveApiError(initRes, 'Nie udało się rozpocząć wysyłania do Google Drive.')
    );
  }

  const uploadUrl = initRes.headers.get('location');
  if (!uploadUrl) {
    throw new Error('Google Drive nie zwrócił adresu sesji wysyłania.');
  }

  // Upload via XMLHttpRequest in 4 MB aligned chunks (16 * 256 KB) for smooth progress + 308 resume handling
  const CHUNK_SIZE = 4 * 1024 * 1024;
  let offset = 0;
  let finalFile: DriveFile | null = null;

  while (offset < file.size) {
    const end = Math.min(offset + CHUNK_SIZE, file.size) - 1;
    const chunkBlob = file.slice(offset, end + 1);

    const chunkResult = await new Promise<{ status: number; responseText: string }>(
      (resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open('PUT', uploadUrl);
        xhr.setRequestHeader('Content-Type', mimeType);
        xhr.setRequestHeader('Content-Range', `bytes ${offset}-${end}/${file.size}`);
        xhr.upload.onprogress = (event) => {
          if (event.lengthComputable) {
            const pct = Math.min(99, Math.round(((offset + event.loaded) / file.size) * 100));
            onProgress(pct);
          }
        };
        xhr.onload = () => resolve({ status: xhr.status, responseText: xhr.responseText || '' });
        xhr.onerror = () => reject(new Error('Połączenie sieciowe zostało przerwane podczas wysyłania.'));
        xhr.send(chunkBlob);
      }
    );

    if (chunkResult.status === 308) {
      offset = end + 1;
      onProgress(Math.round((offset / file.size) * 100));
      continue;
    }

    if (chunkResult.status >= 200 && chunkResult.status < 300) {
      try {
        finalFile = JSON.parse(chunkResult.responseText) as DriveFile;
      } catch {
        finalFile = { id: '', name: file.name, mimeType };
      }
      onProgress(100);
      offset = file.size;
      break;
    }

    throw new Error(
      `Błąd Google Drive (${chunkResult.status}): ${chunkResult.responseText.slice(0, 200)}`
    );
  }

  return finalFile || { id: '', name: file.name, mimeType };
}
