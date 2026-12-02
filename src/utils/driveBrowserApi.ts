import type { DriveAccountConfig, DriveFile, FolderStatsResponse } from '../types/drive';

const FOLDER_MIME = 'application/vnd.google-apps.folder';
const DRIVE_API_BASE = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD_BASE = 'https://www.googleapis.com/upload/drive/v3';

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
  if (fileMetaCache.size > 3000) {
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
      accountId: accountId || f.sourceAccountId,
      accessToken,
      expiresAt,
    });
    if (f.mimeType === FOLDER_MIME) {
      folderAccountTokenCache.set(f.id, {
        accountId: accountId || f.sourceAccountId,
        accessToken,
      });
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

function resolveBestToken(
  ctx: BrowserDriveContext,
  explicitToken?: string | null,
  fileOrFolderId?: string,
  accountId?: string,
  accountEmail?: string
): string | null {
  if (explicitToken && explicitToken.trim()) {
    return explicitToken.trim();
  }
  if (accountId || accountEmail) {
    const byAcc = ctx.getExplicitTokenForAccount(accountId, accountEmail);
    if (byAcc?.accessToken) return byAcc.accessToken;
  }
  const def = ctx.getDefaultToken();
  if (def?.accessToken) return def.accessToken;
  if (fileOrFolderId) {
    const cachedFile = getCachedMeta(fileOrFolderId);
    if (cachedFile?.accessToken) return cachedFile.accessToken;
    const cachedFolder = folderAccountTokenCache.get(fileOrFolderId);
    if (cachedFolder?.accessToken) return cachedFolder.accessToken;
  }
  if (accountId || accountEmail) {
    const fallbackAcc = ctx.getTokenForAccount(accountId, accountEmail);
    if (fallbackAcc?.accessToken) return fallbackAcc.accessToken;
  }
  const all = ctx.getAllTokens();
  return all[0]?.accessToken || null;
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
      const params = new URLSearchParams({
        q: `'${currentId}' in parents and trashed = false`,
        fields: 'nextPageToken, files(id, mimeType, size)',
        pageSize: '500',
        supportsAllDrives: 'true',
        includeItemsFromAllDrives: 'true',
      });
      if (pageToken) params.set('pageToken', pageToken);

      const listRes = await driveFetchJson<{
        nextPageToken?: string;
        files?: Array<{ id?: string; mimeType?: string; size?: string }>;
      }>(`/files?${params.toString()}`, accessToken);

      for (const item of listRes.files || []) {
        if (!item.id) continue;
        if (item.mimeType === FOLDER_MIME) {
          if (!visited.has(item.id)) {
            folderCount += 1;
            if (visited.size < MAX_FOLDERS) {
              visited.add(item.id);
              queue.push(item.id);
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
            const params = new URLSearchParams({
              q: `mimeType = '${FOLDER_MIME}' and trashed = false`,
              fields:
                'files(id, name, mimeType, modifiedTime, parents, owners(displayName, emailAddress), driveId, capabilities(canAddChildren, canEdit))',
              orderBy: 'modifiedTime desc',
              pageSize: '100',
              supportsAllDrives: 'true',
              includeItemsFromAllDrives: 'true',
            });
            const [foldersData, drivesData] = await Promise.all([
              driveFetchJson<{ files?: DriveFile[] }>(`/files?${params.toString()}`, tok.accessToken),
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

            for (const f of foldersData.files || []) {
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

    if (pathname === '/api/drive/files') {
      const folderId = parsedUrl.searchParams.get('folderId')?.trim() || '';
      const search = parsedUrl.searchParams.get('search')?.trim() || '';
      const scope = parsedUrl.searchParams.get('scope') === 'everywhere' ? 'everywhere' : 'folder';
      const pageToken = parsedUrl.searchParams.get('pageToken') || '';

      const accessToken = resolveBestToken(ctx, explicitToken, folderId);
      if (!accessToken) {
        return oauthRequiredResponse(
          'Połącz konto Google Drive w przeglądarce, aby wyświetlić zawartość folderu.'
        );
      }

      const queryParts = ['trashed = false'];
      if (search) {
        queryParts.push(`name contains '${escapeDriveQuery(search)}'`);
        if (scope === 'folder' && folderId) {
          queryParts.push(`'${folderId}' in parents`);
        }
      } else if (folderId) {
        queryParts.push(`'${folderId}' in parents`);
      }

      const params = new URLSearchParams({
        q: queryParts.join(' and '),
        fields:
          'nextPageToken, files(id, name, mimeType, size, modifiedTime, createdTime, parents, owners(displayName, emailAddress), webViewLink, iconLink, thumbnailLink, hasThumbnail, driveId, capabilities(canEdit, canRename, canTrash, canDelete, canAddChildren))',
        orderBy: 'folder,name',
        pageSize: '100',
        supportsAllDrives: 'true',
        includeItemsFromAllDrives: 'true',
      });
      if (pageToken) params.set('pageToken', pageToken);

      const listRes = await driveFetchJson<{ files?: DriveFile[]; nextPageToken?: string }>(
        `/files?${params.toString()}`,
        accessToken
      );
      const files = listRes.files || [];
      const cachedFolder = folderId ? folderAccountTokenCache.get(folderId) : undefined;
      cacheFilesMeta(files, accessToken, cachedFolder?.accountId);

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
        token: string;
      }> = [];

      for (const acc of rawAccounts) {
        if (!acc.id || !acc.folderId) continue;
        const tok =
          explicitToken ||
          ctx.getTokenForAccount(acc.id, acc.email)?.accessToken ||
          allTokens[0]?.accessToken ||
          '';
        if (!tok) continue;

        const extra = Array.isArray(acc.additionalFolderIds) ? acc.additionalFolderIds : [];
        const uniqueFolderIds = Array.from(new Set([acc.folderId, ...extra].filter(Boolean)));
        for (const fId of uniqueFolderIds) {
          folderAccountTokenCache.set(fId, { accountId: acc.id, accessToken: tok });
          folderQueries.push({ acc, fId, token: tok });
        }
      }

      let firstError: (Error & { status?: number }) | null = null;
      let successCount = 0;

      const results = await Promise.all(
        folderQueries.map(async ({ acc, fId, token }) => {
          const queryParts = ['trashed = false', `'${fId}' in parents`];
          if (search) {
            queryParts.push(`name contains '${escapeDriveQuery(search)}'`);
          }
          const params = new URLSearchParams({
            q: queryParts.join(' and '),
            fields:
              'files(id, name, mimeType, size, modifiedTime, createdTime, parents, owners(displayName, emailAddress), webViewLink, iconLink, thumbnailLink, hasThumbnail, driveId, capabilities(canEdit, canRename, canTrash, canDelete, canAddChildren))',
            orderBy: 'folder,name',
            pageSize: '100',
            supportsAllDrives: 'true',
            includeItemsFromAllDrives: 'true',
          });
          try {
            const listRes = await driveFetchJson<{ files?: DriveFile[] }>(
              `/files?${params.toString()}`,
              token
            );
            successCount += 1;
            const listed = (listRes.files || []).map((f) => ({
              ...f,
              sourceAccountId: acc.id,
              sourceAccountName: acc.name || 'Konto',
              sourceAccountEmail: acc.email || '',
            }));
            cacheFilesMeta(listed, token, acc.id);
            return listed;
          } catch (err) {
            if (!firstError && err instanceof Error) {
              firstError = err as Error & { status?: number };
            }
            return [];
          }
        })
      );

      if (folderQueries.length > 0 && successCount === 0 && firstError) {
        throw firstError;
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
          const aFolder = a.mimeType === FOLDER_MIME ? 0 : 1;
          const bFolder = b.mimeType === FOLDER_MIME ? 0 : 1;
          if (aFolder !== bFolder) return aFolder - bFolder;
          return (a.name || '').localeCompare(b.name || '', 'pl', { sensitivity: 'base' });
        });

      return jsonResponse({ files: merged });
    }

    if (pathname === '/api/drive/accounts-storage' && method === 'POST') {
      const rawAccounts = Array.isArray(bodyObj.accounts)
        ? (bodyObj.accounts as Array<{
            id: string;
            folderId: string;
            additionalFolderIds?: string[];
            quotaLimitGb?: number;
            extraUsedGb?: number;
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
              limitBytes,
              freeBytes: Math.max(0, limitBytes - extraBytes),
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
              limitBytes,
              freeBytes: Math.max(0, limitBytes - totalUsed),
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
              limitBytes,
              freeBytes: Math.max(0, limitBytes - extraBytes),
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
      const token = resolveBestToken(ctx, explicitToken, folderId);
      if (!token) {
        return oauthRequiredResponse(
          'Połącz konto Google Drive, aby obliczyć rozmiar folderu.'
        );
      }
      const stats = await computeFolderStatsBrowser(token, folderId);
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
                'files(id, name, mimeType, size, modifiedTime, parents, owners(displayName, emailAddress), webViewLink, thumbnailLink, driveId, capabilities(canEdit, canRename, canTrash, canDelete))',
              orderBy: 'modifiedTime desc',
              pageSize: '60',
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
      const token = resolveBestToken(ctx, explicitToken, fileId);
      if (!token) {
        return new Response(null, { status: 401 });
      }

      let meta = getCachedMeta(fileId);
      let fetchedFresh = false;
      const refreshMeta = async () => {
        if (fetchedFresh) return;
        fetchedFresh = true;
        const fetched = await driveFetchJson<{
          id: string;
          name?: string;
          mimeType?: string;
          thumbnailLink?: string;
        }>(
          `/files/${encodeURIComponent(fileId)}?fields=id,name,mimeType,thumbnailLink&supportsAllDrives=true`,
          token
        );
        cacheFilesMeta([fetched as DriveFile], token);
        meta = getCachedMeta(fileId);
      };

      if (!meta || !meta.mimeType || !meta.thumbnailLink) {
        try {
          await refreshMeta();
        } catch {
          if (!meta) return new Response(null, { status: 404 });
        }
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
          try {
            await refreshMeta();
            if (meta?.thumbnailLink && meta.thumbnailLink !== prevLink) {
              const retryResp = await tryBrowserThumbFetch(meta.thumbnailLink);
              if (retryResp) return retryResp;
            }
          } catch {
            // Ignore metadata refresh error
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
          `${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`,
          { headers: { Authorization: `Bearer ${token}` } }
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

      return new Response(null, { status: 404 });
    }

    if (pathname.startsWith('/api/drive/preview/')) {
      const fileId = decodeURIComponent(pathname.slice('/api/drive/preview/'.length));
      const isDownload = parsedUrl.searchParams.get('download') === '1';
      const token = resolveBestToken(ctx, explicitToken, fileId);
      if (!token) {
        return oauthRequiredResponse('Połącz konto Google Drive, aby otworzyć podgląd pliku.');
      }

      let meta = getCachedMeta(fileId);
      if (!meta || !meta.mimeType) {
        const fetched = await driveFetchJson<{
          id: string;
          name?: string;
          mimeType?: string;
        }>(
          `/files/${encodeURIComponent(fileId)}?fields=id,name,mimeType&supportsAllDrives=true`,
          token
        );
        cacheFilesMeta([fetched as DriveFile], token);
        meta = getCachedMeta(fileId);
      }

      let mimeType = meta?.mimeType || 'application/octet-stream';
      const lowerMetaName = (meta?.name || '').toLowerCase();
      if (
        (!mimeType || mimeType === 'application/octet-stream') &&
        (lowerMetaName.endsWith('.heic') ||
          lowerMetaName.endsWith('.heif') ||
          lowerMetaName.endsWith('.hif'))
      ) {
        mimeType = lowerMetaName.endsWith('.heif') ? 'image/heif' : 'image/heic';
      }
      const exportInfo = GOOGLE_EXPORT_MAP[mimeType];

      if (exportInfo) {
        const targetMime = isDownload ? exportInfo.mimeType : 'application/pdf';
        const exportResp = await fetch(
          `${DRIVE_API_BASE}/files/${encodeURIComponent(
            fileId
          )}/export?mimeType=${encodeURIComponent(targetMime)}`,
          { headers: { Authorization: `Bearer ${token}` } }
        );
        if (!exportResp.ok) {
          return jsonResponse(
            { error: await parseDriveApiError(exportResp, 'Nie udało się wyeksportować pliku.') },
            exportResp.status
          );
        }
        return new Response(exportResp.body, {
          status: 200,
          headers: {
            'Content-Type': exportResp.headers.get('content-type') || targetMime,
          },
        });
      }

      const mediaResp = await fetch(
        `${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      if (!mediaResp.ok) {
        return jsonResponse(
          { error: await parseDriveApiError(mediaResp, 'Nie udało się pobrać pliku.') },
          mediaResp.status
        );
      }
      const outHeaders = new Headers();
      const upstreamType = mediaResp.headers.get('content-type');
      const resolvedType =
        upstreamType && upstreamType !== 'application/octet-stream' ? upstreamType : mimeType;
      outHeaders.set('Content-Type', resolvedType);
      const contentLen = mediaResp.headers.get('content-length');
      if (contentLen) outHeaders.set('Content-Length', contentLen);
      return new Response(mediaResp.body, { status: 200, headers: outHeaders });
    }

    if (pathname === '/api/drive/folder' && method === 'POST') {
      const name = typeof bodyObj.name === 'string' ? bodyObj.name.trim() : '';
      const parentId = typeof bodyObj.parentId === 'string' ? bodyObj.parentId.trim() : '';
      const token = resolveBestToken(ctx, explicitToken, parentId);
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
      const token = resolveBestToken(ctx, explicitToken, parentId || fileId);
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
      const email = typeof bodyObj.email === 'string' ? bodyObj.email.trim() : '';
      const role = bodyObj.role === 'writer' ? 'writer' : 'reader';
      const token = resolveBestToken(ctx, explicitToken, fileId);
      if (!token) {
        return jsonResponse({ success: false, driveShared: false });
      }
      try {
        await driveFetchJson(
          `/files/${encodeURIComponent(fileId)}/permissions?supportsAllDrives=true&sendNotificationEmail=false`,
          token,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              type: 'user',
              role,
              emailAddress: email,
            }),
          }
        );
        return jsonResponse({ success: true, driveShared: true });
      } catch {
        return jsonResponse({ success: true, driveShared: false });
      }
    }

    if (pathname === '/api/drive/transfer' && method === 'POST') {
      const fileId = typeof bodyObj.fileId === 'string' ? bodyObj.fileId.trim() : '';
      const sourceParentId =
        typeof bodyObj.sourceParentId === 'string' ? bodyObj.sourceParentId.trim() : '';
      const targetParentId =
        typeof bodyObj.targetParentId === 'string' ? bodyObj.targetParentId.trim() : '';
      const mode = bodyObj.mode === 'move' ? 'move' : 'copy';

      const targetToken = resolveBestToken(ctx, explicitToken, targetParentId);
      const sourceToken =
        getCachedMeta(fileId)?.accessToken ||
        resolveBestToken(ctx, explicitToken, sourceParentId || fileId) ||
        targetToken;

      if (!targetToken || !sourceToken) {
        return oauthRequiredResponse('Połącz konto Google Drive, aby wykonać transfer pliku.');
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

      if (mode === 'move' && sourceToken === targetToken && sourceParentId) {
        const moved = await driveFetchJson<DriveFile>(
          `/files/${encodeURIComponent(fileId)}?addParents=${encodeURIComponent(
            targetParentId
          )}&removeParents=${encodeURIComponent(
            sourceParentId
          )}&supportsAllDrives=true&fields=id,name,mimeType,size,modifiedTime,parents`,
          targetToken,
          { method: 'PATCH' }
        );
        return jsonResponse({ file: moved, moveStatus: 'unlinked' });
      }

      const origMime = sourceMeta.mimeType || 'application/octet-stream';
      const exportInfo = GOOGLE_EXPORT_MAP[origMime];
      let downloadUrl = `${DRIVE_API_BASE}/files/${encodeURIComponent(
        fileId
      )}?alt=media&supportsAllDrives=true`;
      let uploadMime = origMime;
      let uploadName = sourceMeta.name || 'Plik';

      if (exportInfo) {
        downloadUrl = `${DRIVE_API_BASE}/files/${encodeURIComponent(
          fileId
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
        targetParentId,
        uploadName,
        uploadMime,
        fileBlob
      );

      if (mode === 'copy') {
        return jsonResponse({ file: uploaded, moveStatus: 'copied' });
      }

      try {
        await driveFetchJson(
          `/files/${encodeURIComponent(fileId)}?supportsAllDrives=true`,
          sourceToken,
          {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ trashed: true }),
          }
        );
        return jsonResponse({ file: uploaded, moveStatus: 'trashed' });
      } catch {
        return jsonResponse({ file: uploaded, moveStatus: 'copy_only_permission_denied' });
      }
    }

    return jsonResponse({ error: `Nieznany endpoint przeglądarkowy: ${pathname}` }, 404);
  } catch (err) {
    const status =
      err && typeof err === 'object' && typeof (err as { status?: number }).status === 'number'
        ? (err as { status: number }).status
        : 500;
    const message = err instanceof Error ? err.message : 'Błąd żądania Google Drive API.';
    return jsonResponse({ error: message }, status >= 400 && status < 600 ? status : 500);
  }
}

async function uploadBlobToGoogleDrive(
  accessToken: string,
  parentId: string,
  name: string,
  mimeType: string,
  blob: Blob
): Promise<DriveFile> {
  if (blob.size === 0) {
    return driveFetchJson<DriveFile>(
      '/files?supportsAllDrives=true&fields=id,name,mimeType,size,modifiedTime,parents',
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

  const initRes = await fetch(
    `${DRIVE_UPLOAD_BASE}/files?uploadType=resumable&supportsAllDrives=true&fields=id,name,mimeType,size,modifiedTime,parents`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Type': mimeType,
        'X-Upload-Content-Length': String(blob.size),
      },
      body: JSON.stringify({
        name,
        mimeType,
        parents: [parentId],
      }),
    }
  );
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
}): Promise<DriveFile> {
  const { file, parentId, accessToken, onProgress } = params;
  const mimeType = file.type || 'application/octet-stream';

  if (file.size === 0) {
    onProgress(50);
    const created = await uploadBlobToGoogleDrive(accessToken, parentId, file.name, mimeType, file);
    onProgress(100);
    return created;
  }

  const initRes = await fetch(
    `${DRIVE_UPLOAD_BASE}/files?uploadType=resumable&supportsAllDrives=true&fields=id,name,mimeType,size,modifiedTime,parents`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Type': mimeType,
        'X-Upload-Content-Length': String(file.size),
      },
      body: JSON.stringify({
        name: file.name,
        mimeType,
        parents: [parentId],
      }),
    }
  );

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
