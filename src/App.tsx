import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Menu,
  RefreshCw,
  Search,
  Settings,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import { AccessPendingScreen } from './components/AccessPendingScreen';
import { AccountMenuPopover } from './components/AccountMenuPopover';
import {
  ConfirmTrashModal,
  DriveOAuthConnectModal,
  FileInfoModal,
  ShareModal,
  TextPromptModal,
} from './components/ActionModals';
import { AppLogo } from './components/AppLogo';
import { GlobalSearchPanel } from './components/GlobalSearchPanel';
import { LoginScreen } from './components/LoginScreen';
import { OfflineIndicator } from './components/OfflineIndicator';
import { PreviewModal } from './components/PreviewModal';
import { PWAInstallButton } from './components/PWAInstallButton';
import { SetupModal } from './components/SetupModal';
import { TransferToastBar } from './components/TransferToastBar';
import { UnifiedDriveView, type UnifiedNavTab } from './components/UnifiedDriveView';
import { UploadTargetModal } from './components/UploadTargetModal';
import {
  authorizedFetch,
  connectDriveAccountOAuth,
  getCachedAuthUser,
  getConfiguredApiBaseUrl,
  getCurrentIdToken,
  getDefaultDriveOAuthToken,
  getDriveOAuthTokenForAccount,
  getExplicitDriveOAuthForAccount,
  getSavedRtdbUrl,
  isAdminEmail,
  isBrowserOnlyDriveMode,
  readJsonSafe,
  removeFolderFromRtdb,
  removeStarredFromRtdb,
  resolveApiUrl,
  saveAccountsToRtdb,
  saveCachedAuthUser,
  saveShareToRtdb,
  saveStarredToRtdb,
  signOutFirebase,
  subscribeAccessRequestsFromRtdb,
  subscribeAccountsFromRtdb,
  subscribeAuthState,
  subscribeDriveOAuthTokens,
  subscribeFoldersFromRtdb,
  subscribeSharedWithMeFromRtdb,
  subscribeStarredFromRtdb,
  subscribeUserAccessStatus,
  translateAuthError,
  upsertFolderInRtdb,
} from './firebase';
import { uploadFileDirectlyToGoogleDrive } from './utils/driveBrowserApi';
import type { AuthUserSummary, UserAccessEvaluation } from './firebase';
import type {
  AccountStorageInfo,
  BreadcrumbItem,
  DriveAccountConfig,
  DriveFile,
  FirebaseAccessRequest,
  FolderStatsResponse,
  SavedFolderRecord,
  ServiceStatus,
  ToastMessage,
  TransferProgressItem,
  ViewMode,
} from './types/drive';
import {
  extractFolderIdFromInput,
  formatBytes,
  getEffectiveDriveId,
  isFolder,
  isPreviewable,
} from './utils/formatters';

interface UnifiedBreadcrumb extends BreadcrumbItem {
  accountId: string;
  accountName: string;
}

const ACCOUNTS_STORAGE_KEY = 'dualdrive_accounts_v2';
const VIEW_MODE_KEY = 'dualdrive_view_mode';

function loadInitialAccounts(): DriveAccountConfig[] {
  try {
    const raw = localStorage.getItem(ACCOUNTS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as DriveAccountConfig[];
      if (Array.isArray(parsed)) {
        return parsed.filter((a) => a.folderId || a.email || a.pathLabel);
      }
    }
  } catch {
    // Ignore invalid storage
  }
  return [];
}

function loadInitialViewMode(): ViewMode {
  const saved = localStorage.getItem(VIEW_MODE_KEY);
  return saved === 'list' ? 'list' : 'grid';
}

export default function App() {
  const [cachedUserHint] = useState<AuthUserSummary | null>(getCachedAuthUser);
  const [authLoading, setAuthLoading] = useState(true);
  const [authUser, setAuthUser] = useState<AuthUserSummary | null>(null);
  const [sessionReady, setSessionReady] = useState(false);

  const [status, setStatus] = useState<ServiceStatus | null>(null);
  const [viewMode, setViewMode] = useState<ViewMode>(loadInitialViewMode);

  const [accounts, setAccounts] = useState<DriveAccountConfig[]>(loadInitialAccounts);
  const accountsRef = useRef<DriveAccountConfig[]>(accounts);
  accountsRef.current = accounts;

  const [accountStorageMap, setAccountStorageMap] = useState<Record<string, AccountStorageInfo>>(
    {}
  );
  const [storageLoading, setStorageLoading] = useState(false);

  const [savedFolders, setSavedFolders] = useState<SavedFolderRecord[]>([]);
  const savedFoldersRef = useRef<SavedFolderRecord[]>([]);
  savedFoldersRef.current = savedFolders;
  const [calculatingFolderId, setCalculatingFolderId] = useState<string | null>(null);

  const [sharedFiles, setSharedFiles] = useState<DriveFile[]>([]);
  const [starredFiles, setStarredFiles] = useState<DriveFile[]>([]);
  const starredFilesRef = useRef<DriveFile[]>([]);
  starredFilesRef.current = starredFiles;

  const [rtdbUrl] = useState<string>(getSavedRtdbUrl);
  const [rtdbError, setRtdbError] = useState<string | null>(null);
  const migratedKeysRef = useRef<Set<string>>(new Set());

  // Unified Google Drive view state
  const [unifiedBreadcrumbs, setUnifiedBreadcrumbs] = useState<UnifiedBreadcrumb[]>([]);
  const unifiedBreadcrumbsRef = useRef<UnifiedBreadcrumb[]>(unifiedBreadcrumbs);
  unifiedBreadcrumbsRef.current = unifiedBreadcrumbs;
  const [unifiedFiles, setUnifiedFiles] = useState<DriveFile[]>([]);
  const [unifiedLoading, setUnifiedLoading] = useState(false);
  const [unifiedError, setUnifiedError] = useState<string | null>(null);
  const [unifiedNeedsOAuth, setUnifiedNeedsOAuth] = useState(false);
  const [unifiedSearchQuery, setUnifiedSearchQuery] = useState('');
  const unifiedSearchRef = useRef(unifiedSearchQuery);
  unifiedSearchRef.current = unifiedSearchQuery;
  const [unifiedNav, setUnifiedNav] = useState<UnifiedNavTab>('home');
  const [unifiedAccountFilter, setUnifiedAccountFilter] = useState<string>('all');
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);

  const [pendingUpload, setPendingUpload] = useState<{
    files: File[];
    currentFolderTarget?: {
      folderId: string;
      folderName: string;
      accountId: string;
      accountName: string;
    } | null;
    defaultAccountId?: string;
  } | null>(null);

  const [globalSearchOpen, setGlobalSearchOpen] = useState(false);
  const [setupOpen, setSetupOpen] = useState(false);
  const [setupInitialTab, setSetupInitialTab] = useState<'accounts' | 'add-account'>('accounts');
  const [accessCheckNonce, setAccessCheckNonce] = useState(0);
  const [accessEvaluation, setAccessEvaluation] = useState<UserAccessEvaluation>({
    status: 'checking',
    request: null,
  });
  const [accessRequests, setAccessRequests] = useState<FirebaseAccessRequest[]>([]);
  const [approvedUids, setApprovedUids] = useState<Set<string>>(() => new Set());
  const [requestsError, setRequestsError] = useState<string | null>(null);
  const [previewTarget, setPreviewTarget] = useState<DriveFile | null>(null);
  const [previewPool, setPreviewPool] = useState<DriveFile[] | null>(null);
  const [shareTarget, setShareTarget] = useState<DriveFile | null>(null);
  const [infoTarget, setInfoTarget] = useState<DriveFile | null>(null);

  const [promptModal, setPromptModal] = useState<{
    mode: 'create-folder' | 'rename';
    targetFile?: DriveFile;
  } | null>(null);
  const [modalBusy, setModalBusy] = useState(false);

  const [trashModal, setTrashModal] = useState<DriveFile[] | null>(null);
  const [pendingOAuthAction, setPendingOAuthAction] = useState<{
    accountId: string;
    accountName: string;
    accountEmail?: string;
    actionSummary: string;
    retry: (oauthToken: string) => void;
  } | null>(null);
  const [oauthConnectBusy, setOAuthConnectBusy] = useState(false);
  const [oauthConnectError, setOAuthConnectError] = useState<{
    code: string;
    message: string;
  } | null>(null);

  const [transfers, setTransfers] = useState<TransferProgressItem[]>([]);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  const handleSetViewMode = (mode: ViewMode) => {
    setViewMode(mode);
    localStorage.setItem(VIEW_MODE_KEY, mode);
  };

  const addToast = useCallback((toast: Omit<ToastMessage, 'id'>) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    setToasts((prev) => [...prev, { ...toast, id }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 5500);
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const dismissTransfer = useCallback((id: string) => {
    setTransfers((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const authUserUid = authUser?.uid || '';
  const authUserEmail = authUser?.email || '';
  const isAdmin = isAdminEmail(authUserEmail);
  const isAccessApproved = isAdmin || accessEvaluation.status === 'approved';

  const persistAccounts = useCallback(
    async (nextAccounts: DriveAccountConfig[]) => {
      setAccounts(nextAccounts);
      localStorage.setItem(ACCOUNTS_STORAGE_KEY, JSON.stringify(nextAccounts));
      if (!authUserUid) return;
      try {
        await saveAccountsToRtdb(authUserUid, nextAccounts, rtdbUrl);
        setRtdbError(null);
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : 'Nie udało się zapisać do Firebase Realtime Database.';
        setRtdbError(msg);
        addToast({
          type: 'error',
          title: 'Błąd zapisu w Firebase RTDB',
          description: msg,
        });
      }
    },
    [authUserUid, rtdbUrl, addToast]
  );

  // Prevent browser from opening dropped files outside drop zones
  useEffect(() => {
    const preventWindowDrag = (e: DragEvent) => {
      if (e.dataTransfer?.types?.includes('Files')) {
        e.preventDefault();
      }
    };
    window.addEventListener('dragover', preventWindowDrag);
    window.addEventListener('drop', preventWindowDrag);
    return () => {
      window.removeEventListener('dragover', preventWindowDrag);
      window.removeEventListener('drop', preventWindowDrag);
    };
  }, []);

  // Restore & track Firebase Authentication session
  useEffect(() => {
    let active = true;
    const unsub = subscribeAuthState((user) => {
      if (!active) return;
      if (!user) {
        setAuthUser(null);
        setSessionReady(false);
        setAuthLoading(false);
        setStatus(null);
        setSavedFolders([]);
        setSharedFiles([]);
        setStarredFiles([]);
        setAccessRequests([]);
        setApprovedUids(new Set());
        setAccessEvaluation({ status: 'checking', request: null });
        setSetupOpen(false);
        return;
      }

      const summary = saveCachedAuthUser(user);
      setAuthUser(summary);
      setAuthLoading(false);

      void (async () => {
        try {
          if (!isBrowserOnlyDriveMode()) {
            const idToken = await user.getIdToken();
            await authorizedFetch('/api/auth/session', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({ idToken }),
            });
          }
        } catch {
          // Bearer token fallback still covers API fetch calls
        } finally {
          if (active) {
            setSessionReady(true);
          }
        }
      })();
    });

    return () => {
      active = false;
      unsub();
    };
  }, []);

  const handleLogout = useCallback(async () => {
    try {
      if (!isBrowserOnlyDriveMode()) {
        const apiBase = getConfiguredApiBaseUrl();
        await fetch(resolveApiUrl('/api/auth/logout'), {
          method: 'POST',
          headers: { 'X-Requested-With': 'DualDrive' },
          credentials: apiBase ? 'omit' : 'same-origin',
        }).catch(() => {});
      }
      localStorage.removeItem(ACCOUNTS_STORAGE_KEY);
      setAccounts([]);
      setAccountStorageMap({});
      setSavedFolders([]);
      setSharedFiles([]);
      setStarredFiles([]);
      setUnifiedBreadcrumbs([]);
      setUnifiedFiles([]);
      await signOutFirebase();
    } catch {
      // Ignore logout failure
    }
  }, []);

  // Enforce Firebase approval check before unlocking the main app
  useEffect(() => {
    if (!authUserUid || !sessionReady) return;
    if (isAdmin) {
      setAccessEvaluation({ status: 'approved', request: null });
      return;
    }
    setAccessEvaluation({ status: 'checking', request: null });
    return subscribeUserAccessStatus(
      rtdbUrl,
      authUserUid,
      authUserEmail,
      (nextEval) => {
        setAccessEvaluation(nextEval);
      }
    );
  }, [authUserUid, authUserEmail, sessionReady, isAdmin, rtdbUrl, accessCheckNonce]);

  // Admin: subscribe to pending Firebase access requests
  useEffect(() => {
    if (!authUserUid || !sessionReady || !isAdmin) {
      setAccessRequests([]);
      setApprovedUids(new Set());
      setRequestsError(null);
      return;
    }
    setRequestsError(null);
    return subscribeAccessRequestsFromRtdb(
      rtdbUrl,
      (reqs, approved) => {
        setAccessRequests(reqs);
        setApprovedUids(approved);
        setRequestsError(null);
      },
      (errMessage) => {
        setRequestsError(errMessage);
      }
    );
  }, [authUserUid, sessionReady, isAdmin, rtdbUrl]);

  // Subscribe in real time to Firebase Realtime Database when authenticated and approved
  useEffect(() => {
    if (!authUserUid || !sessionReady || !isAccessApproved) return;
    setRtdbError(null);
    const migrationKey = `${authUserUid}:${rtdbUrl}`;

    const unsubAccounts = subscribeAccountsFromRtdb(
      rtdbUrl,
      authUserUid,
      (remoteAccounts, existsInDb) => {
        setRtdbError(null);
        if (existsInDb) {
          const prevJson = JSON.stringify(accountsRef.current);
          const nextJson = JSON.stringify(remoteAccounts);
          if (prevJson !== nextJson) {
            setAccounts(remoteAccounts);
            localStorage.setItem(ACCOUNTS_STORAGE_KEY, nextJson);
          }
        } else if (accountsRef.current.length > 0 && !migratedKeysRef.current.has(migrationKey)) {
          migratedKeysRef.current.add(migrationKey);
          void saveAccountsToRtdb(authUserUid, accountsRef.current, rtdbUrl).catch(() => {});
        }
      },
      (errMessage) => {
        setRtdbError(errMessage);
      }
    );

    const unsubFolders = subscribeFoldersFromRtdb(rtdbUrl, authUserUid, (remoteFolders) => {
      const prevJson = JSON.stringify(savedFoldersRef.current);
      const nextJson = JSON.stringify(remoteFolders);
      if (prevJson !== nextJson) {
        setSavedFolders(remoteFolders);
      }
    });

    const unsubShared = authUserEmail
      ? subscribeSharedWithMeFromRtdb(rtdbUrl, authUserEmail, (items) => {
          setSharedFiles(items);
        })
      : () => {};

    const unsubStarred = subscribeStarredFromRtdb(rtdbUrl, authUserUid, (items) => {
      setStarredFiles(items);
    });

    return () => {
      unsubAccounts();
      unsubFolders();
      unsubShared();
      unsubStarred();
    };
  }, [authUserUid, authUserEmail, sessionReady, isAccessApproved, rtdbUrl]);

  const fetchStatus = useCallback(async () => {
    try {
      const res = await authorizedFetch('/api/drive/status');
      const data = await readJsonSafe<ServiceStatus>(
        res,
        'Nie udało się odczytać statusu połączenia Google Drive.'
      );
      setStatus(data);
    } catch {
      setStatus({
        configured: false,
        clientEmail: null,
        projectId: null,
        error: 'Nie można połączyć z backendowym API serwera.',
        quota: null,
        user: null,
      });
    }
  }, []);

  useEffect(() => {
    if (authUserUid && sessionReady && isAccessApproved) {
      void fetchStatus();
    }
  }, [authUserUid, sessionReady, isAccessApproved, fetchStatus]);

  const accountsStorageKey = accounts
    .map(
      (a) =>
        `${a.id}:${a.folderId}:${(a.additionalFolders || [])
          .map((lf) => lf.folderId)
          .join(',')}:${a.quotaLimitGb ?? 15}:${a.extraUsedGb ?? 0}`
    )
    .join('|');

  const refreshAccountsStorage = useCallback(async () => {
    const valid = accountsRef.current.filter((a) => a.folderId.trim().length > 0);
    if (valid.length === 0) {
      setAccountStorageMap({});
      return;
    }

    setStorageLoading(true);
    setAccountStorageMap((prev) => {
      const next = { ...prev };
      for (const acc of valid) {
        const limitBytes = Math.round((acc.quotaLimitGb || 15) * 1024 * 1024 * 1024);
        const extraBytes = Math.round((acc.extraUsedGb || 0) * 1024 * 1024 * 1024);
        next[acc.id] = next[acc.id]
          ? {
              ...next[acc.id],
              limitBytes,
              loading: true,
            }
          : {
              accountId: acc.id,
              folderId: acc.folderId,
              folderBytes: 0,
              usedBytes: extraBytes,
              limitBytes,
              freeBytes: Math.max(0, limitBytes - extraBytes),
              fileCount: 0,
              folderCount: 0,
              canUpload: true,
              loading: true,
            };
      }
      return next;
    });

    try {
      const res = await authorizedFetch('/api/drive/accounts-storage', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          accounts: valid.map((a) => ({
            id: a.id,
            folderId: extractFolderIdFromInput(a.folderId),
            additionalFolderIds: (a.additionalFolders || [])
              .map((lf) => extractFolderIdFromInput(lf.folderId))
              .filter(Boolean),
            quotaLimitGb: a.quotaLimitGb || 15,
            extraUsedGb: a.extraUsedGb || 0,
            oauthToken: resolveAccountInfo(a.id).explicitToken || undefined,
          })),
        }),
      });
      const data = await readJsonSafe<{ storage?: AccountStorageInfo[] }>(
        res,
        'Nie udało się odczytać zajętości miejsca.'
      );
      if (res.ok && Array.isArray(data.storage)) {
        const nextMap: Record<string, AccountStorageInfo> = {};
        for (const item of data.storage) {
          nextMap[item.accountId] = { ...item, loading: false };
        }
        setAccountStorageMap(nextMap);
      }
    } catch {
      setAccountStorageMap((prev) => {
        const next: Record<string, AccountStorageInfo> = {};
        for (const [k, v] of Object.entries(prev)) {
          next[k] = { ...v, loading: false };
        }
        return next;
      });
    } finally {
      setStorageLoading(false);
    }
  }, []);

  useEffect(() => {
    if (status?.configured && accountsStorageKey) {
      void refreshAccountsStorage();
    } else if (!accountsStorageKey) {
      setAccountStorageMap({});
    }
  }, [status?.configured, accountsStorageKey, refreshAccountsStorage]);

  const unifiedFetchSeqRef = useRef(0);

  const fetchUnifiedFiles = useCallback(async () => {
    const reqSeq = ++unifiedFetchSeqRef.current;
    const valid = accountsRef.current.filter((a) => a.folderId.trim().length > 0);
    const crumbs = unifiedBreadcrumbsRef.current;
    if (valid.length === 0 && crumbs.length === 0) {
      setUnifiedFiles([]);
      setUnifiedError(null);
      setUnifiedLoading(false);
      return;
    }

    const query = unifiedSearchRef.current.trim();
    setUnifiedLoading(true);
    setUnifiedError(null);
    setUnifiedNeedsOAuth(false);

    try {
      if (crumbs.length > 0) {
        const activeCrumb = crumbs[crumbs.length - 1];
        const activeAccountToken = resolveAccountInfo(activeCrumb.accountId).token;
        const allFiles: DriveFile[] = [];
        let pageToken: string | null = null;
        let pageCount = 0;

        do {
          if (reqSeq !== unifiedFetchSeqRef.current) return;
          const params = new URLSearchParams();
          params.set('folderId', activeCrumb.id);
          if (query) {
            params.set('search', query);
            params.set('scope', 'folder');
          }
          if (pageToken) {
            params.set('pageToken', pageToken);
          }

          const res = await authorizedFetch(`/api/drive/files?${params.toString()}`, {
            driveOAuthToken: activeAccountToken,
          });
          const data = await readJsonSafe<{
            files?: DriveFile[];
            nextPageToken?: string | null;
            error?: string;
            code?: string;
          }>(res, 'Nie udało się wczytać folderu.');
          if (reqSeq !== unifiedFetchSeqRef.current) return;
          if (!res.ok) {
            if (data.code === 'DRIVE_OAUTH_REQUIRED') {
              setUnifiedNeedsOAuth(true);
              setUnifiedFiles([]);
              setUnifiedLoading(false);
              return;
            }
            throw new Error(data.error || 'Nie udało się wczytać folderu.');
          }
          const tagged = (data.files || []).map((f) => ({
            ...f,
            sourceAccountId: activeCrumb.accountId,
            sourceAccountName: activeCrumb.accountName,
          }));
          allFiles.push(...tagged);
          pageToken = data.nextPageToken || null;
          pageCount += 1;

          if (pageToken) {
            const seenSoFar = new Set<string>();
            setUnifiedFiles(
              allFiles.filter((f) => {
                if (!f.id || seenSoFar.has(f.id)) return false;
                seenSoFar.add(f.id);
                return true;
              })
            );
            setUnifiedLoading(false);
          }
        } while (pageToken && pageCount < 100);

        if (reqSeq !== unifiedFetchSeqRef.current) return;
        const seen = new Set<string>();
        setUnifiedFiles(
          allFiles.filter((f) => {
            if (!f.id || seen.has(f.id)) return false;
            seen.add(f.id);
            return true;
          })
        );
      } else {
        const res = await authorizedFetch('/api/drive/files-merged', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            accounts: valid.map((a) => ({
              id: a.id,
              name: a.name,
              email: a.email,
              folderId: extractFolderIdFromInput(a.folderId),
              additionalFolderIds: (a.additionalFolders || [])
                .map((lf) => extractFolderIdFromInput(lf.folderId))
                .filter(Boolean),
              oauthToken: resolveAccountInfo(a.id).explicitToken || undefined,
            })),
            search: query,
          }),
        });
        const data = await readJsonSafe<{
          files?: DriveFile[];
          error?: string;
          code?: string;
        }>(res, 'Nie udało się połączyć plików z kont.');
        if (reqSeq !== unifiedFetchSeqRef.current) return;
        if (!res.ok) {
          if (data.code === 'DRIVE_OAUTH_REQUIRED') {
            setUnifiedNeedsOAuth(true);
            setUnifiedFiles([]);
            setUnifiedLoading(false);
            return;
          }
          throw new Error(data.error || 'Nie udało się połączyć plików z kont.');
        }
        setUnifiedFiles(data.files || []);
      }
      if (reqSeq === unifiedFetchSeqRef.current) {
        setUnifiedLoading(false);
      }
    } catch (err) {
      if (reqSeq === unifiedFetchSeqRef.current) {
        setUnifiedLoading(false);
        setUnifiedError(err instanceof Error ? err.message : 'Błąd ładowania połączonego dysku.');
      }
    }
  }, []);

  const unifiedCrumbKey = unifiedBreadcrumbs.map((b) => b.id).join('/');

  useEffect(() => {
    if (!status?.configured) return;
    const delay = unifiedSearchQuery.trim() ? 220 : 0;
    const timer = setTimeout(() => {
      void fetchUnifiedFiles();
    }, delay);
    return () => clearTimeout(timer);
  }, [status?.configured, accountsStorageKey, unifiedCrumbKey, unifiedSearchQuery, fetchUnifiedFiles]);

  // Refresh file list, status & storage whenever a Drive OAuth token is connected/changed
  useEffect(() => {
    if (!authUserUid || !sessionReady || !isAccessApproved) return;
    return subscribeDriveOAuthTokens(() => {
      void fetchStatus();
      void fetchUnifiedFiles();
      void refreshAccountsStorage();
    });
  }, [authUserUid, sessionReady, isAccessApproved, fetchStatus, fetchUnifiedFiles, refreshAccountsStorage]);

  const calculateAndSaveFolderToRtdb = useCallback(
    async (
      folderId: string,
      folderName: string,
      parentId: string,
      pathLabel: string,
      accountId = '',
      silent = false
    ) => {
      if (!authUserUid || !folderId) return;
      if (!silent) {
        setCalculatingFolderId(folderId);
      }
      try {
        const res = await authorizedFetch(
          `/api/drive/folder-stats/${encodeURIComponent(folderId)}`
        );
        const data = await readJsonSafe<FolderStatsResponse & { error?: string }>(
          res,
          'Nie udało się obliczyć rozmiaru folderu.'
        );
        if (!res.ok) {
          throw new Error(data.error || 'Nie udało się obliczyć rozmiaru folderu.');
        }

        const existing = savedFoldersRef.current.find((f) => f.id === folderId);
        const record: SavedFolderRecord = {
          id: folderId,
          name: data.name || folderName || existing?.name || 'Folder',
          parentId: parentId || data.parentId || existing?.parentId || '',
          accountId: accountId || existing?.accountId || '',
          pathLabel: pathLabel || existing?.pathLabel || `/${data.name || folderName}`,
          ownerEmail: data.ownerEmail || existing?.ownerEmail || '',
          fileCount: data.fileCount,
          folderCount: data.folderCount,
          totalBytes: data.totalBytes,
          canUpload: data.canUpload,
          updatedAt: Date.now(),
        };

        await upsertFolderInRtdb(authUserUid, record, rtdbUrl);
        if (!silent) {
          addToast({
            type: 'success',
            title: `Zapisano i obliczono folder: ${record.name}`,
            description: `${formatBytes(record.totalBytes)} · ${record.fileCount} pl. · ${record.folderCount} podfolderów`,
          });
        }
      } catch (err) {
        if (!silent) {
          addToast({
            type: 'error',
            title: `Błąd obliczania folderu (${folderName})`,
            description: err instanceof Error ? err.message : 'Błąd zapytania do Google Drive.',
          });
        }
      } finally {
        if (!silent) {
          setCalculatingFolderId((prev) => (prev === folderId ? null : prev));
        }
      }
    },
    [authUserUid, rtdbUrl, addToast]
  );

  const autoResolvedFolderIdsRef = useRef<Set<string>>(new Set());

  const resolveGenericRootFolderNames = useCallback(() => {
    if (!authUserUid || !status?.configured) return;
    if (isBrowserOnlyDriveMode() && !getDefaultDriveOAuthToken()) return;

    const isGeneric = (label: string) => {
      const t = label.trim();
      return !t || /^(Konto\s+\d+|Folder)$/i.test(t);
    };

    for (const acc of accountsRef.current) {
      const mainId = extractFolderIdFromInput(acc.folderId);
      const mainLabel = acc.pathLabel?.replace(/^\//, '').trim() || acc.name;
      if (
        mainId &&
        isGeneric(mainLabel) &&
        !autoResolvedFolderIdsRef.current.has(mainId) &&
        !savedFoldersRef.current.some((f) => f.id === mainId)
      ) {
        autoResolvedFolderIdsRef.current.add(mainId);
        void calculateAndSaveFolderToRtdb(mainId, mainLabel, '', acc.pathLabel || '', acc.id, true);
      }

      for (const lf of acc.additionalFolders || []) {
        const subId = extractFolderIdFromInput(lf.folderId);
        if (
          subId &&
          isGeneric(lf.name || '') &&
          !autoResolvedFolderIdsRef.current.has(subId) &&
          !savedFoldersRef.current.some((f) => f.id === subId)
        ) {
          autoResolvedFolderIdsRef.current.add(subId);
          void calculateAndSaveFolderToRtdb(subId, lf.name || 'Folder', '', '', acc.id, true);
        }
      }
    }
  }, [authUserUid, status?.configured, calculateAndSaveFolderToRtdb]);

  useEffect(() => {
    resolveGenericRootFolderNames();
  }, [accountsStorageKey, resolveGenericRootFolderNames]);

  useEffect(() => {
    if (!authUserUid || !sessionReady) return;
    return subscribeDriveOAuthTokens(() => {
      resolveGenericRootFolderNames();
    });
  }, [authUserUid, sessionReady, resolveGenericRootFolderNames]);

  const refreshSavedFolderStatsQuietly = useCallback(
    async (folderId: string) => {
      if (!authUserUid || !folderId) return;
      const existing = savedFoldersRef.current.find((f) => f.id === folderId);
      if (!existing) return;
      await calculateAndSaveFolderToRtdb(
        existing.id,
        existing.name,
        existing.parentId,
        existing.pathLabel,
        existing.accountId,
        true
      );
    },
    [authUserUid, calculateAndSaveFolderToRtdb]
  );

  const handleRemoveSavedFolder = async (folderId: string) => {
    if (!authUserUid) return;
    try {
      await removeFolderFromRtdb(authUserUid, folderId, rtdbUrl);
      addToast({
        type: 'info',
        title: 'Usunięto folder z obliczonych',
      });
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Nie udało się usunąć folderu',
        description: err instanceof Error ? err.message : 'Błąd Firebase RTDB.',
      });
    }
  };

  const handleToggleStar = useCallback(
    async (file: DriveFile) => {
      if (!authUserUid) return;
      const alreadyStarred = starredFilesRef.current.some((f) => f.id === file.id);
      try {
        if (alreadyStarred) {
          await removeStarredFromRtdb(authUserUid, file.id, rtdbUrl);
          addToast({
            type: 'info',
            title: `Usunięto gwiazdkę: ${file.name}`,
          });
        } else {
          await saveStarredToRtdb(authUserUid, file, rtdbUrl);
          addToast({
            type: 'success',
            title: `Dodano gwiazdkę: ${file.name}`,
          });
        }
      } catch (err) {
        addToast({
          type: 'error',
          title: 'Nie udało się zapisać gwiazdki',
          description: err instanceof Error ? err.message : 'Błąd Firebase RTDB.',
        });
      }
    },
    [authUserUid, rtdbUrl, addToast]
  );

  const handleSaveAccountsFromModal = (newAccounts: DriveAccountConfig[]) => {
    void persistAccounts(newAccounts);

    if (status?.configured) {
      newAccounts.forEach((acc) => {
        if (acc.folderId && !savedFoldersRef.current.some((f) => f.id === acc.folderId)) {
          void calculateAndSaveFolderToRtdb(
            acc.folderId,
            acc.pathLabel?.replace(/^\//, '') || acc.name,
            '',
            acc.pathLabel || '',
            acc.id,
            true
          );
        }
        (acc.additionalFolders || []).forEach((lf) => {
          if (lf.folderId && !savedFoldersRef.current.some((f) => f.id === lf.folderId)) {
            void calculateAndSaveFolderToRtdb(
              lf.folderId,
              lf.name || acc.name,
              '',
              lf.name ? `/${lf.name}` : '',
              acc.id,
              true
            );
          }
        });
      });
    }

    addToast({
      type: 'info',
      title: 'Zapisano listę kont',
      description: `Liczba zapisanych kont w Firebase RTDB: ${newAccounts.length}.`,
    });
  };

  const extractUploadErrorText = (status: number, rawText: string, fallback: string): string => {
    const trimmed = rawText.trim();
    if (trimmed) {
      try {
        const parsed = JSON.parse(trimmed) as {
          error?: string | { message?: string };
          message?: string;
        };
        if (typeof parsed.error === 'string' && parsed.error.trim()) {
          return parsed.error.trim();
        }
        if (parsed.error && typeof parsed.error === 'object' && parsed.error.message) {
          return parsed.error.message.trim();
        }
        if (typeof parsed.message === 'string' && parsed.message.trim()) {
          return parsed.message.trim();
        }
      } catch {
        // Not JSON; fall through
      }
      const lower = trimmed.toLowerCase();
      if (!lower.startsWith('<!doctype') && !lower.startsWith('<html')) {
        return `Błąd HTTP ${status}: ${trimmed.slice(0, 220)}`;
      }
    }
    return status ? `${fallback} (HTTP ${status})` : fallback;
  };

  const sendRawChunkWithProgress = (
    url: string,
    body: Blob,
    headers: Record<string, string>,
    onProgress: (loaded: number) => void
  ): Promise<{ status: number; responseText: string }> =>
    new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', url);
      xhr.withCredentials = true;
      xhr.setRequestHeader('X-Requested-With', 'DualDrive');
      Object.entries(headers).forEach(([k, v]) => {
        xhr.setRequestHeader(k, v);
      });
      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable) {
          onProgress(event.loaded);
        }
      };
      xhr.onload = () => {
        resolve({ status: xhr.status, responseText: xhr.responseText || '' });
      };
      xhr.onerror = () => {
        reject(new Error('Połączenie sieciowe zostało przerwane.'));
      };
      xhr.send(body);
    });

  const sendFormUploadWithProgress = (
    url: string,
    formData: FormData,
    token: string | null,
    driveOAuthToken: string | null,
    onProgress: (pct: number) => void
  ): Promise<{ status: number; responseText: string }> =>
    new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', url);
      xhr.withCredentials = true;
      xhr.setRequestHeader('X-Requested-With', 'DualDrive');
      if (token) {
        xhr.setRequestHeader('Authorization', `Bearer ${token}`);
      }
      if (driveOAuthToken) {
        xhr.setRequestHeader('X-Drive-OAuth-Token', driveOAuthToken);
      }
      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable && event.total > 0) {
          onProgress(Math.round((event.loaded / event.total) * 100));
        }
      };
      xhr.onload = () => {
        resolve({ status: xhr.status, responseText: xhr.responseText || '' });
      };
      xhr.onerror = () => {
        reject(new Error('Połączenie sieciowe zostało przerwane.'));
      };
      xhr.send(formData);
    });

  const parseErrorCode = (rawText: string): string | null => {
    try {
      const parsed = JSON.parse(rawText) as { code?: string };
      return typeof parsed.code === 'string' ? parsed.code : null;
    } catch {
      return null;
    }
  };

  const resolveAccountInfo = (accountId?: string) => {
    const acc = accountsRef.current.find((a) => a.id === accountId) || null;
    const explicit = getExplicitDriveOAuthForAccount(acc?.id || accountId, acc?.email);
    const anyToken = getDriveOAuthTokenForAccount(acc?.id || accountId, acc?.email);
    return {
      account: acc,
      accountName: acc?.name || 'Dysk Google',
      accountEmail: acc?.email || '',
      explicitToken: explicit?.accessToken || null,
      token: anyToken?.accessToken || null,
    };
  };

  const uploadFilesDirectly = (
    filesToUpload: File[],
    targetFolderId: string,
    targetLabel: string,
    accountId?: string,
    explicitTokenOverride?: string
  ) => {
    const CHUNK_SIZE = 2 * 1024 * 1024;
    const accInfo = resolveAccountInfo(accountId);
    const driveOAuthToken = explicitTokenOverride || accInfo.token;

    if (!driveOAuthToken) {
      setOAuthConnectError(null);
      setPendingOAuthAction({
        accountId: accInfo.account?.id || accountId || '',
        accountName: accInfo.account?.name || targetLabel,
        accountEmail: accInfo.accountEmail,
        actionSummary:
          filesToUpload.length === 1
            ? `Wysyłanie pliku: ${filesToUpload[0].name}`
            : `Wysyłanie ${filesToUpload.length} plików do: ${targetLabel}`,
        retry: (newToken) => {
          uploadFilesDirectly(filesToUpload, targetFolderId, targetLabel, accountId, newToken);
        },
      });
      return;
    }

    let oauthPromptQueued = false;

    filesToUpload.forEach((file) => {
      void (async () => {
        const transferId = `up-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        setTransfers((prev) => [
          ...prev,
          {
            id: transferId,
            fileName: file.name,
            mode: 'upload',
            targetLabel,
            progress: 0,
            status: 'active',
          },
        ]);

        const markSuccess = () => {
          setTransfers((prev) => prev.filter((t) => t.id !== transferId));
          addToast({
            type: 'success',
            title: `Wysłano do: ${targetLabel}`,
            description: file.name,
          });
          void fetchUnifiedFiles();
          void refreshSavedFolderStatsQuietly(targetFolderId);
          void refreshAccountsStorage();
        };

        const markError = (errMsg: string) => {
          setTransfers((prev) =>
            prev.map((t) =>
              t.id === transferId ? { ...t, status: 'error', message: errMsg } : t
            )
          );
          addToast({
            type: 'error',
            title: `Błąd wysyłania (${file.name})`,
            description: errMsg,
          });
        };

        try {
          if (isBrowserOnlyDriveMode()) {
            await uploadFileDirectlyToGoogleDrive({
              file,
              parentId: targetFolderId,
              accessToken: driveOAuthToken,
              onProgress: (pct) => {
                setTransfers((prev) =>
                  prev.map((t) => (t.id === transferId ? { ...t, progress: pct } : t))
                );
              },
            });
            markSuccess();
            return;
          }

          if (file.size === 0) {
            let token: string | null = null;
            try {
              token = await getCurrentIdToken();
            } catch {
              token = null;
            }
            const formData = new FormData();
            formData.append('parentId', targetFolderId);
            formData.append('file', file);
            const result = await sendFormUploadWithProgress(
              resolveApiUrl(`/api/drive/upload?parentId=${encodeURIComponent(targetFolderId)}`),
              formData,
              token,
              driveOAuthToken,
              (pct) => {
                setTransfers((prev) =>
                  prev.map((t) => (t.id === transferId ? { ...t, progress: pct } : t))
                );
              }
            );
            if (result.status >= 200 && result.status < 300) {
              markSuccess();
            } else if (parseErrorCode(result.responseText) === 'DRIVE_OAUTH_REQUIRED') {
              setTransfers((prev) => prev.filter((t) => t.id !== transferId));
              if (!oauthPromptQueued) {
                oauthPromptQueued = true;
                setOAuthConnectError(null);
                setPendingOAuthAction({
                  accountId: accInfo.account?.id || accountId || '',
                  accountName: accInfo.account?.name || targetLabel,
                  accountEmail: accInfo.accountEmail,
                  actionSummary: `Ponowne połączenie wymagane do wysłania (${filesToUpload.length} pl.)`,
                  retry: (newToken) => {
                    uploadFilesDirectly(filesToUpload, targetFolderId, targetLabel, accountId, newToken);
                  },
                });
              }
            } else {
              markError(
                extractUploadErrorText(
                  result.status,
                  result.responseText,
                  'Wysyłanie pliku nie powiodło się.'
                )
              );
            }
            return;
          }

          const initRes = await authorizedFetch('/api/drive/upload/init', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            driveOAuthToken,
            body: JSON.stringify({
              parentId: targetFolderId,
              name: file.name,
              mimeType: file.type || 'application/octet-stream',
              size: file.size,
            }),
          });

          const initText = await initRes.text();
          if (!initRes.ok) {
            if (parseErrorCode(initText) === 'DRIVE_OAUTH_REQUIRED') {
              setTransfers((prev) => prev.filter((t) => t.id !== transferId));
              if (!oauthPromptQueued) {
                oauthPromptQueued = true;
                setOAuthConnectError(null);
                setPendingOAuthAction({
                  accountId: accInfo.account?.id || accountId || '',
                  accountName: accInfo.account?.name || targetLabel,
                  accountEmail: accInfo.accountEmail,
                  actionSummary: `Połącz konto Google, aby wysłać do: ${targetLabel}`,
                  retry: (newToken) => {
                    uploadFilesDirectly(filesToUpload, targetFolderId, targetLabel, accountId, newToken);
                  },
                });
              }
              return;
            }
            throw new Error(
              extractUploadErrorText(
                initRes.status,
                initText,
                'Nie udało się rozpocząć wysyłania pliku.'
              )
            );
          }

          let sessionId = '';
          try {
            const parsedInit = JSON.parse(initText) as { sessionId?: string };
            sessionId = parsedInit.sessionId || '';
          } catch {
            sessionId = '';
          }
          if (!sessionId) {
            throw new Error('Serwer nie zwrócił identyfikatora sesji wysyłania.');
          }

          let offset = 0;
          while (offset < file.size) {
            const end = Math.min(offset + CHUNK_SIZE, file.size) - 1;
            const chunkBlob = file.slice(offset, end + 1);

            let chunkToken: string | null = null;
            try {
              chunkToken = await getCurrentIdToken();
            } catch {
              chunkToken = null;
            }

            const chunkHeaders: Record<string, string> = {
              'Content-Type': 'application/octet-stream',
              'X-Upload-Start': String(offset),
              'X-Upload-End': String(end),
              'X-Upload-Total': String(file.size),
            };
            if (chunkToken) {
              chunkHeaders['Authorization'] = `Bearer ${chunkToken}`;
            }

            const chunkResult = await sendRawChunkWithProgress(
              resolveApiUrl(`/api/drive/upload/chunk/${encodeURIComponent(sessionId)}`),
              chunkBlob,
              chunkHeaders,
              (loadedInChunk) => {
                const overall = Math.min(
                  99,
                  Math.round(((offset + loadedInChunk) / file.size) * 100)
                );
                setTransfers((prev) =>
                  prev.map((t) => (t.id === transferId ? { ...t, progress: overall } : t))
                );
              }
            );

            if (chunkResult.status < 200 || chunkResult.status >= 300) {
              throw new Error(
                extractUploadErrorText(
                  chunkResult.status,
                  chunkResult.responseText,
                  'Wysyłanie fragmentu pliku nie powiodło się.'
                )
              );
            }

            offset = end + 1;
            const chunkPct = Math.round((offset / file.size) * 100);
            setTransfers((prev) =>
              prev.map((t) => (t.id === transferId ? { ...t, progress: chunkPct } : t))
            );
          }

          markSuccess();
        } catch (err) {
          const message =
            err instanceof Error && err.message
              ? err.message
              : 'Wysyłanie pliku nie powiodło się.';
          markError(message);
        }
      })();
    });
  };

  const handleUnifiedRequestUpload = (
    fileList: FileList | File[],
    directFolder?: { id: string; name: string; accountId: string }
  ) => {
    const filesArr = Array.from(fileList);
    if (filesArr.length === 0) return;

    if (directFolder?.id) {
      const accName = accounts.find((a) => a.id === directFolder.accountId)?.name || '';
      const label = accName ? `${accName} / ${directFolder.name}` : directFolder.name;
      uploadFilesDirectly(filesArr, directFolder.id, label, directFolder.accountId);
      return;
    }

    const activeCrumb = unifiedBreadcrumbs[unifiedBreadcrumbs.length - 1];
    setPendingUpload({
      files: filesArr,
      currentFolderTarget: activeCrumb
        ? {
            folderId: activeCrumb.id,
            folderName: activeCrumb.name,
            accountId: activeCrumb.accountId,
            accountName: activeCrumb.accountName,
          }
        : null,
      defaultAccountId:
        unifiedAccountFilter !== 'all' ? unifiedAccountFilter : activeCrumb?.accountId,
    });
  };

  const handleConfirmUploadTarget = (
    targetFolderId: string,
    targetLabel: string,
    accountId: string
  ) => {
    if (!pendingUpload) return;
    const { files: filesToSend } = pendingUpload;
    setPendingUpload(null);

    const accInfo = resolveAccountInfo(accountId);
    if (accInfo.token) {
      uploadFilesDirectly(filesToSend, targetFolderId, targetLabel, accountId, accInfo.token);
      return;
    }

    // If this specific account has not been connected yet, prompt user to pick its Google account (or use an already connected one)
    setOAuthConnectError(null);
    setPendingOAuthAction({
      accountId: accInfo.account?.id || accountId,
      accountName: accInfo.accountName,
      accountEmail: accInfo.accountEmail,
      actionSummary:
        filesToSend.length === 1
          ? `Wysyłanie pliku „${filesToSend[0].name}” do: ${targetLabel}`
          : `Wysyłanie ${filesToSend.length} plików do: ${targetLabel}`,
      retry: (newToken) => {
        uploadFilesDirectly(filesToSend, targetFolderId, targetLabel, accountId, newToken);
      },
    });
  };

  const executeTransfer = async (
    file: DriveFile,
    sourceParentId: string,
    targetParentId: string,
    mode: 'copy' | 'move',
    sourceLabel: string | undefined,
    targetLabel: string,
    onDone: () => void,
    targetAccountId?: string,
    explicitTokenOverride?: string
  ) => {
    const accInfo = resolveAccountInfo(targetAccountId);
    const driveOAuthToken = explicitTokenOverride || accInfo.token;

    if (!driveOAuthToken) {
      setOAuthConnectError(null);
      setPendingOAuthAction({
        accountId: accInfo.account?.id || targetAccountId || '',
        accountName: accInfo.account?.name || targetLabel,
        accountEmail: accInfo.accountEmail,
        actionSummary: `${mode === 'move' ? 'Przenoszenie' : 'Kopiowanie'} „${file.name}” do: ${targetLabel}`,
        retry: (newToken) => {
          void executeTransfer(
            file,
            sourceParentId,
            targetParentId,
            mode,
            sourceLabel,
            targetLabel,
            onDone,
            targetAccountId,
            newToken
          );
        },
      });
      return;
    }

    const transferId = `tr-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setTransfers((prev) => [
      ...prev,
      {
        id: transferId,
        fileName: file.name,
        mode,
        sourceLabel,
        targetLabel,
        progress: -1,
        status: 'active',
        message: sourceLabel
          ? `Strumieniowanie: ${sourceLabel} → ${targetLabel}...`
          : `Strumieniowanie do: ${targetLabel}...`,
      },
    ]);

    try {
      const res = await authorizedFetch('/api/drive/transfer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        driveOAuthToken,
        body: JSON.stringify({
          fileId: file.id,
          sourceParentId,
          targetParentId,
          mode,
        }),
      });

      const data = await readJsonSafe<{
        file?: DriveFile;
        moveStatus?: 'copied' | 'trashed' | 'unlinked' | 'copy_only_permission_denied';
        error?: string;
        code?: string;
      }>(res, 'Transfer nie powiodł się.');

      if (!res.ok) {
        if (data.code === 'DRIVE_OAUTH_REQUIRED') {
          setTransfers((prev) => prev.filter((t) => t.id !== transferId));
          setOAuthConnectError(null);
          setPendingOAuthAction({
            accountId: accInfo.account?.id || targetAccountId || '',
            accountName: accInfo.account?.name || targetLabel,
            accountEmail: accInfo.accountEmail,
            actionSummary: `Połącz konto Google, aby zapisać „${file.name}” w: ${targetLabel}`,
            retry: (newToken) => {
              void executeTransfer(
                file,
                sourceParentId,
                targetParentId,
                mode,
                sourceLabel,
                targetLabel,
                onDone,
                targetAccountId,
                newToken
              );
            },
          });
          return;
        }
        throw new Error(data.error || 'Transfer nie powiódł się.');
      }

      setTransfers((prev) => prev.filter((t) => t.id !== transferId));

      if (mode === 'move' && data.moveStatus === 'copy_only_permission_denied') {
        addToast({
          type: 'info',
          title: `Skopiowano „${file.name}” do: ${targetLabel}`,
          description:
            'Plik źródłowy pozostał na miejscu, ponieważ konto nie ma uprawnień do usunięcia oryginału.',
        });
      } else if (mode === 'move' && data.moveStatus === 'unlinked') {
        addToast({
          type: 'success',
          title: `Przeniesiono „${file.name}” do: ${targetLabel}`,
          description: 'Skopiowano do miejsca docelowego i odpięto z folderu źródłowego.',
        });
      } else {
        addToast({
          type: 'success',
          title: `${mode === 'move' ? 'Przeniesiono' : 'Skopiowano'} do: ${targetLabel}`,
          description: file.name,
        });
      }

      onDone();
      void refreshSavedFolderStatsQuietly(targetParentId);
      if (mode === 'move' && sourceParentId) {
        void refreshSavedFolderStatsQuietly(sourceParentId);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Transfer między kontami nie powiódł się.';
      setTransfers((prev) =>
        prev.map((t) => (t.id === transferId ? { ...t, status: 'error', message: msg } : t))
      );
      addToast({
        type: 'error',
        title: `Błąd transferu (${file.name})`,
        description: msg,
      });
    }
  };

  const handleTransferToSpecificAccount = async (
    file: DriveFile,
    targetAccountId: string,
    mode: 'copy' | 'move'
  ) => {
    const targetAcc = accounts.find((a) => a.id === targetAccountId);
    if (!targetAcc?.folderId) {
      addToast({
        type: 'error',
        title: 'Wybrane konto nie ma ID folderu',
      });
      return;
    }

    await executeTransfer(
      file,
      file.parents?.[0] || '',
      targetAcc.folderId,
      mode,
      undefined,
      targetAcc.name,
      () => {
        void fetchUnifiedFiles();
        void refreshAccountsStorage();
      },
      targetAcc.id
    );
  };

  const handleTransferToSavedFolder = async (
    file: DriveFile,
    targetFolderId: string,
    targetLabel: string,
    mode: 'copy' | 'move'
  ) => {
    const matchedFolder = savedFoldersRef.current.find((f) => f.id === targetFolderId);
    await executeTransfer(
      file,
      file.parents?.[0] || '',
      targetFolderId,
      mode,
      undefined,
      targetLabel,
      () => {
        void fetchUnifiedFiles();
        void refreshAccountsStorage();
      },
      matchedFolder?.accountId
    );
  };

  const handleDuplicateItem = async (file: DriveFile, explicitTokenOverride?: string) => {
    const activeCrumb = unifiedBreadcrumbs[unifiedBreadcrumbs.length - 1];
    const targetAccountId = activeCrumb?.accountId || file.sourceAccountId || '';
    const parentId =
      activeCrumb?.id ||
      file.parents?.[0] ||
      accounts.find((a) => a.id === file.sourceAccountId)?.folderId ||
      '';
    const accInfo = resolveAccountInfo(targetAccountId);
    const driveOAuthToken = explicitTokenOverride || accInfo.token;

    if (!driveOAuthToken) {
      setOAuthConnectError(null);
      setPendingOAuthAction({
        accountId: accInfo.account?.id || targetAccountId,
        accountName: accInfo.accountName,
        accountEmail: accInfo.accountEmail,
        actionSummary: `Tworzenie kopii pliku: ${file.name}`,
        retry: (newToken) => {
          void handleDuplicateItem(file, newToken);
        },
      });
      return;
    }

    try {
      const res = await authorizedFetch('/api/drive/copy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        driveOAuthToken,
        body: JSON.stringify({
          fileId: file.id,
          parentId,
          name: `Kopia - ${file.name}`,
        }),
      });
      const data = await readJsonSafe<{ file?: DriveFile; error?: string; code?: string }>(
        res,
        'Nie udało się utworzyć kopii.'
      );
      if (!res.ok) {
        if (data.code === 'DRIVE_OAUTH_REQUIRED') {
          setOAuthConnectError(null);
          setPendingOAuthAction({
            accountId: accInfo.account?.id || targetAccountId,
            accountName: accInfo.accountName,
            accountEmail: accInfo.accountEmail,
            actionSummary: `Połącz konto Google, aby utworzyć kopię: ${file.name}`,
            retry: (newToken) => {
              void handleDuplicateItem(file, newToken);
            },
          });
          return;
        }
        throw new Error(data.error || 'Nie udało się utworzyć kopii.');
      }
      addToast({
        type: 'success',
        title: 'Utworzono kopię pliku',
        description: data.file?.name || `Kopia - ${file.name}`,
      });
      void fetchUnifiedFiles();
      void refreshAccountsStorage();
    } catch (err) {
      addToast({
        type: 'error',
        title: `Błąd tworzenia kopii (${file.name})`,
        description: err instanceof Error ? err.message : 'Błąd żądania.',
      });
    }
  };

  const handleConfirmShare = async (recipientEmail: string, role: 'reader' | 'writer') => {
    if (!shareTarget || !authUserUid) return;
    setModalBusy(true);
    const accInfo = resolveAccountInfo(shareTarget.sourceAccountId);
    try {
      const shareRes = await authorizedFetch('/api/drive/share', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        driveOAuthToken: accInfo.token,
        body: JSON.stringify({
          fileId: shareTarget.id,
          email: recipientEmail,
          role,
        }),
      });
      const shareData = (await shareRes.json().catch(() => ({}))) as {
        driveShared?: boolean;
      };

      await saveShareToRtdb(
        authUserUid,
        authUserEmail || 'Użytkownik',
        authUser?.displayName || '',
        recipientEmail,
        role,
        shareTarget,
        rtdbUrl
      );

      addToast({
        type: 'success',
        title: `Udostępniono dla: ${recipientEmail}`,
        description: shareData.driveShared
          ? `Nadano dostęp na Dysku Google i w zakładce „Udostępnione mnie” (${shareTarget.name}).`
          : `Element „${shareTarget.name}” pojawi się w zakładce „Udostępnione mnie” u odbiorcy.`,
      });
      setShareTarget(null);
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Nie udało się udostępnić elementu',
        description: err instanceof Error ? err.message : 'Błąd zapisu udostępnienia.',
      });
    } finally {
      setModalBusy(false);
    }
  };

  const handleConfirmTextModal = async (name: string, chosenAccountId?: string) => {
    if (!promptModal) return;
    setModalBusy(true);

    const currentUnifiedCrumb = unifiedBreadcrumbs[unifiedBreadcrumbs.length - 1];
    const validAccounts = accounts.filter((a) => a.folderId.trim().length > 0);
    const acc =
      accounts.find((a) => a.id === chosenAccountId) ||
      accounts.find((a) => a.id === currentUnifiedCrumb?.accountId) ||
      accounts.find((a) => a.id === promptModal.targetFile?.sourceAccountId) ||
      accounts.find((a) => a.id === unifiedAccountFilter) ||
      validAccounts[0] ||
      null;
    const accountLabel =
      currentUnifiedCrumb?.accountName ||
      acc?.name ||
      promptModal.targetFile?.sourceAccountName ||
      'Dysk';
    const driveOAuthToken = resolveAccountInfo(acc?.id).token;

    try {
      if (promptModal.mode === 'create-folder') {
        const parentId = currentUnifiedCrumb?.id || acc?.folderId || '';
        if (!parentId) {
          throw new Error('Brak wybranego konta lub folderu docelowego.');
        }

        const res = await authorizedFetch('/api/drive/folder', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          driveOAuthToken,
          body: JSON.stringify({ name, parentId }),
        });
        const data = await readJsonSafe<{ file?: DriveFile; error?: string }>(
          res,
          'Nie udało się utworzyć folderu.'
        );
        if (!res.ok) throw new Error(data.error || 'Nie udało się utworzyć folderu.');

        if (authUserUid && data.file?.id) {
          const basePath =
            unifiedBreadcrumbs.length > 0
              ? `/${unifiedBreadcrumbs.map((b) => b.name).join('/')}`
              : acc?.pathLabel || '';
          const newRecord: SavedFolderRecord = {
            id: data.file.id,
            name: data.file.name || name,
            parentId,
            accountId: acc?.id || '',
            pathLabel: `${basePath}/${data.file.name || name}`.replace(/\/+/g, '/'),
            ownerEmail: data.file.owners?.[0]?.emailAddress || acc?.email || '',
            fileCount: 0,
            folderCount: 0,
            totalBytes: 0,
            canUpload:
              data.file.capabilities?.canAddChildren ?? data.file.capabilities?.canEdit ?? true,
            updatedAt: Date.now(),
          };
          void upsertFolderInRtdb(authUserUid, newRecord, rtdbUrl).catch(() => {});
          void refreshSavedFolderStatsQuietly(parentId);
        }

        addToast({
          type: 'success',
          title: `Utworzono folder (${accountLabel})`,
          description: name,
        });
        void fetchUnifiedFiles();
      } else if (promptModal.mode === 'rename' && promptModal.targetFile) {
        const res = await authorizedFetch(
          `/api/drive/files/${encodeURIComponent(promptModal.targetFile.id)}`,
          {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            driveOAuthToken,
            body: JSON.stringify({ name }),
          }
        );
        const data = await readJsonSafe<{ error?: string }>(
          res,
          'Nie udało się zmienić nazwy.'
        );
        if (!res.ok) throw new Error(data.error || 'Nie udało się zmienić nazwy.');

        addToast({
          type: 'success',
          title: `Zmieniono nazwę (${accountLabel})`,
          description: `${promptModal.targetFile.name} → ${name}`,
        });
        void fetchUnifiedFiles();
      }
      setPromptModal(null);
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Operacja nie powiodła się',
        description: err instanceof Error ? err.message : 'Błąd żądania.',
      });
    } finally {
      setModalBusy(false);
    }
  };

  const handleConfirmTrash = async () => {
    if (!trashModal || trashModal.length === 0) return;
    setModalBusy(true);
    const itemsToDelete = trashModal;
    const activeParentId = unifiedBreadcrumbs[unifiedBreadcrumbs.length - 1]?.id || '';

    try {
      let removed = 0;
      let lastMethod: 'trashed' | 'unlinked' = 'trashed';
      let lastError = '';

      for (const file of itemsToDelete) {
        const currentParentId =
          activeParentId ||
          file.parents?.[0] ||
          accounts.find((a) => a.id === file.sourceAccountId)?.folderId ||
          '';
        const driveOAuthToken = resolveAccountInfo(file.sourceAccountId).token;

        try {
          const res = await authorizedFetch(
            `/api/drive/files/${encodeURIComponent(file.id)}?parentId=${encodeURIComponent(
              currentParentId
            )}`,
            { method: 'DELETE', driveOAuthToken }
          );
          const data = await readJsonSafe<{ method?: 'trashed' | 'unlinked'; error?: string }>(
            res,
            'Nie udało się usunąć elementu.'
          );
          if (!res.ok) {
            lastError = data.error || 'Nie udało się usunąć elementu.';
            continue;
          }
          removed += 1;
          if (data.method) lastMethod = data.method;
          if (authUserUid && savedFoldersRef.current.some((f) => f.id === file.id)) {
            void removeFolderFromRtdb(authUserUid, file.id, rtdbUrl).catch(() => {});
          }
          if (authUserUid && starredFilesRef.current.some((f) => f.id === file.id)) {
            void removeStarredFromRtdb(authUserUid, file.id, rtdbUrl).catch(() => {});
          }
        } catch (err) {
          lastError = err instanceof Error ? err.message : 'Błąd żądania.';
        }
      }

      if (removed === 0) {
        throw new Error(lastError || 'Nie udało się usunąć wybranych elementów.');
      }

      if (itemsToDelete.length === 1) {
        const single = itemsToDelete[0];
        addToast({
          type: 'success',
          title:
            lastMethod === 'unlinked'
              ? `Odpięto „${single.name}” z udostępnionego folderu`
              : `Przeniesiono „${single.name}” do kosza`,
        });
      } else {
        addToast({
          type: 'success',
          title: `Przeniesiono do kosza (${removed} z ${itemsToDelete.length})`,
        });
      }

      setTrashModal(null);
      void fetchUnifiedFiles();
      void refreshAccountsStorage();
      if (activeParentId) {
        void refreshSavedFolderStatsQuietly(activeParentId);
      }
    } catch (err) {
      addToast({
        type: 'error',
        title:
          itemsToDelete.length === 1
            ? `Nie można usunąć „${itemsToDelete[0].name}”`
            : 'Nie udało się usunąć zaznaczonych elementów',
        description: err instanceof Error ? err.message : 'Błąd żądania.',
      });
    } finally {
      setModalBusy(false);
    }
  };

  if (authLoading || !authUser || !sessionReady) {
    return (
      <LoginScreen
        authLoading={authLoading || (Boolean(authUser) && !sessionReady)}
        cachedUser={cachedUserHint}
      />
    );
  }

  if (!isAccessApproved) {
    return (
      <AccessPendingScreen
        authUser={authUser}
        rtdbUrl={rtdbUrl}
        checking={accessEvaluation.status === 'checking'}
        reason={accessEvaluation.reason}
        existingRequest={accessEvaluation.request}
        onRecheck={() => setAccessCheckNonce((n) => n + 1)}
        onLogout={handleLogout}
      />
    );
  }

  const pendingRequestsCount = isAdmin
    ? accessRequests.filter((r) => r.status === 'pending' && !approvedUids.has(r.uid)).length
    : 0;

  const copyItemsLinks = (itemsToCopy: DriveFile[]) => {
    const links = itemsToCopy
      .map((f) => f.webViewLink || `https://drive.google.com/file/d/${f.id}/view`)
      .join('\n');
    void navigator.clipboard?.writeText(links).then(
      () =>
        addToast({
          type: 'success',
          title:
            itemsToCopy.length === 1
              ? 'Skopiowano link do schowka'
              : `Skopiowano ${itemsToCopy.length} linków do schowka`,
        }),
      () =>
        addToast({
          type: 'error',
          title: 'Nie udało się skopiować linku',
        })
    );
  };

  const activePreviewPool =
    unifiedNav === 'shared' && unifiedBreadcrumbs.length === 0
      ? sharedFiles
      : unifiedNav === 'saved' && unifiedBreadcrumbs.length === 0
      ? starredFiles
      : unifiedFiles;

  return (
    <div className="flex min-h-[100dvh] flex-col bg-[#F8FAFD] pb-[env(safe-area-inset-bottom)] text-[#1F1F1F]">
      {/* Google Drive Top Bar (mobile 2-row + iPhone safe-area top bar) */}
      <header className="sticky top-0 z-30 flex w-full flex-wrap items-center justify-between gap-x-2 gap-y-2 bg-[#F8FAFD] px-3 pt-[max(0.5rem,env(safe-area-inset-top))] pb-2 pl-[max(0.75rem,env(safe-area-inset-left))] pr-[max(0.75rem,env(safe-area-inset-right))] sm:h-16 sm:flex-nowrap sm:gap-3 sm:px-4 sm:py-0 sm:pt-[env(safe-area-inset-top)]">
        {/* Left Brand: Hamburger (mobile) + DualDrive Logo + "Dysk" */}
        <div className="flex shrink-0 items-center gap-1.5 sm:gap-2 md:w-60">
          <button
            type="button"
            onClick={() => setMobileSidebarOpen(true)}
            aria-label="Otwórz menu"
            className="flex h-10 w-10 items-center justify-center rounded-full text-[#444746] hover:bg-[#E9EEF6] md:hidden"
          >
            <Menu className="h-5 w-5" />
          </button>
          <button
            type="button"
            onClick={() => {
              setUnifiedNav('home');
              setUnifiedAccountFilter('all');
              setUnifiedBreadcrumbs([]);
              setUnifiedSearchQuery('');
            }}
            className="flex items-center gap-2 rounded-lg px-1 py-1 text-left focus:outline-none sm:gap-2.5"
          >
            <AppLogo className="h-8 w-8 shrink-0 sm:h-9 sm:w-9" />
            <span className="text-[20px] sm:text-[22px] font-normal tracking-tight text-[#444746]">
              Dysk
            </span>
          </button>
        </div>

        {/* Center Search Pill ("Szukaj na Dysku") */}
        <div className="order-last flex w-full min-w-0 items-center sm:order-none sm:flex-1 sm:max-w-[720px]">
          <div className="flex h-11 sm:h-12 w-full items-center gap-2 rounded-full bg-[#E9EEF6] px-3.5 transition-all focus-within:bg-white focus-within:shadow-[0_1px_4px_rgba(60,64,67,0.28)]">
            <Search className="h-5 w-5 shrink-0 text-[#444746]" />
            <input
              type="text"
              value={unifiedSearchQuery}
              onChange={(e) => setUnifiedSearchQuery(e.target.value)}
              placeholder="Szukaj na Dysku"
              className="min-w-0 flex-1 bg-transparent text-[16px] sm:text-[15px] text-[#1F1F1F] placeholder-[#444746] focus:outline-none"
            />
            {unifiedSearchQuery && (
              <button
                type="button"
                onClick={() => setUnifiedSearchQuery('')}
                aria-label="Wyczyść szukanie"
                className="rounded-full p-1 text-[#444746] hover:bg-black/5"
              >
                <X className="h-4 w-4" />
              </button>
            )}
            <button
              type="button"
              onClick={() => setGlobalSearchOpen((prev) => !prev)}
              title="Wyszukiwanie globalne we wszystkich kontach"
              aria-label="Opcje wyszukiwania"
              className={`rounded-full p-2 transition-colors ${
                globalSearchOpen
                  ? 'bg-[#C2E7FF] text-[#001D35]'
                  : 'text-[#444746] hover:bg-black/5'
              }`}
            >
              <SlidersHorizontal className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Right Utility Icons + PWA Install + Profile & Logout */}
        <div className="flex shrink-0 items-center gap-1 sm:gap-1.5">
          <PWAInstallButton compact />

          <button
            type="button"
            onClick={() => {
              void fetchUnifiedFiles();
              void refreshAccountsStorage();
            }}
            title="Odśwież"
            aria-label="Odśwież"
            className="flex h-9 w-9 sm:h-10 sm:w-10 items-center justify-center rounded-full text-[#444746] hover:bg-[#E9EEF6]"
          >
            <RefreshCw className="h-4 w-4 sm:h-5 sm:w-5" />
          </button>

          <button
            type="button"
            onClick={() => {
              setSetupInitialTab('accounts');
              setSetupOpen(true);
            }}
            title="Ustawienia"
            aria-label="Ustawienia"
            className="flex h-9 w-9 sm:h-10 sm:w-10 items-center justify-center rounded-full text-[#444746] hover:bg-[#E9EEF6]"
          >
            <Settings className="h-4 w-4 sm:h-5 sm:w-5" />
          </button>

          <AccountMenuPopover
            authUser={authUser}
            accounts={accounts}
            storageMap={accountStorageMap}
            pendingRequestsCount={pendingRequestsCount}
            onOpenSetup={() => {
              setSetupInitialTab('accounts');
              setSetupOpen(true);
            }}
            onOpenAddAccount={() => {
              setSetupInitialTab(isAdmin ? 'add-account' : 'accounts');
              setSetupOpen(true);
            }}
            onOpenStorage={() => {
              setUnifiedNav('storage');
              setUnifiedAccountFilter('all');
              setUnifiedBreadcrumbs([]);
            }}
            onSelectAccount={(accountId) => {
              setUnifiedNav('drive');
              setUnifiedAccountFilter(accountId);
              setUnifiedBreadcrumbs([]);
            }}
            onLogout={() => void handleLogout()}
          />
        </div>
      </header>

      {/* Main Workspace */}
      <main className="flex min-h-0 flex-1 flex-col">
        {globalSearchOpen && (
          <div className="px-4 pt-2 sm:px-6">
            <GlobalSearchPanel
              configured={Boolean(status?.configured)}
              accounts={accounts}
              savedFolders={savedFolders}
              onPreview={(file, pool) => {
                setPreviewPool(pool || null);
                setPreviewTarget(file);
              }}
              onTransferToAccount={(file, targetAccountId, mode) =>
                void handleTransferToSpecificAccount(file, targetAccountId, mode)
              }
              onTransferToSavedFolder={(file, targetFolderId, targetLabel, mode) =>
                void handleTransferToSavedFolder(file, targetFolderId, targetLabel, mode)
              }
              onClose={() => setGlobalSearchOpen(false)}
            />
          </div>
        )}

        <UnifiedDriveView
          serviceConfigured={Boolean(status?.configured)}
          userEmail={authUser.email}
          needsDriveOAuth={unifiedNeedsOAuth}
          onConnectDriveOAuth={() => {
            const firstAcc = accounts.find((a) => a.folderId.trim().length > 0) || accounts[0];
            const hintEmail = authUserEmail || firstAcc?.email || '';
            void connectDriveAccountOAuth(undefined, hintEmail)
              .then(() => {
                void fetchStatus();
                void fetchUnifiedFiles();
                void refreshAccountsStorage();
              })
              .catch((err) => {
                const translated = translateAuthError(err);
                setOAuthConnectError(translated);
                setPendingOAuthAction({
                  accountId: '',
                  accountName: 'Konto Google Drive',
                  accountEmail: hintEmail,
                  actionSummary: 'Potwierdź dostęp do Dysku Google w tej karcie',
                  retry: () => {
                    void fetchStatus();
                    void fetchUnifiedFiles();
                    void refreshAccountsStorage();
                  },
                });
              });
          }}
          viewMode={viewMode}
          accounts={accounts}
          storageMap={accountStorageMap}
          storageLoading={storageLoading}
          files={unifiedFiles}
          sharedFiles={sharedFiles}
          starredFiles={starredFiles}
          loading={unifiedLoading}
          error={unifiedError}
          breadcrumbs={unifiedBreadcrumbs}
          savedFolders={savedFolders}
          calculatingFolderId={calculatingFolderId}
          searchQuery={unifiedSearchQuery}
          activeNav={unifiedNav}
          selectedAccountFilter={unifiedAccountFilter}
          mobileSidebarOpen={mobileSidebarOpen}
          onCloseMobileSidebar={() => setMobileSidebarOpen(false)}
          onChangeNav={(nav) => {
            setUnifiedNav(nav);
            setUnifiedBreadcrumbs([]);
          }}
          onSelectAccountFilter={(accId) => {
            setUnifiedAccountFilter(accId);
            setUnifiedBreadcrumbs([]);
          }}
          onSearchChange={setUnifiedSearchQuery}
          onSetViewMode={handleSetViewMode}
          onNavigateFolder={(folder) => {
            const parentCrumb = unifiedBreadcrumbs[unifiedBreadcrumbs.length - 1];
            const accountId = folder.sourceAccountId || parentCrumb?.accountId || '';
            const accountName =
              folder.sourceAccountName ||
              accounts.find((a) => a.id === accountId)?.name ||
              parentCrumb?.accountName ||
              folder.sharedByEmail ||
              '';
            const targetFolderId = getEffectiveDriveId(folder);
            setUnifiedNav('drive');
            setUnifiedSearchQuery('');
            setUnifiedBreadcrumbs((prev) => [
              ...prev,
              { id: targetFolderId, name: folder.name, accountId, accountName },
            ]);
          }}
          onNavigateBreadcrumb={(idx) => {
            setUnifiedSearchQuery('');
            if (idx < 0) {
              setUnifiedBreadcrumbs([]);
            } else {
              setUnifiedBreadcrumbs((prev) => prev.slice(0, idx + 1));
            }
          }}
          onNavigateUp={() => {
            setUnifiedSearchQuery('');
            setUnifiedBreadcrumbs((prev) => prev.slice(0, -1));
          }}
          onRefresh={() => {
            void fetchUnifiedFiles();
            void refreshAccountsStorage();
          }}
          onRefreshStorage={() => void refreshAccountsStorage()}
          onUpdateAccountLimits={(updatedAccounts) => {
            void persistAccounts(updatedAccounts);
            addToast({
              type: 'info',
              title: 'Zaktualizowano limity miejsca',
            });
          }}
          onRequestUpload={handleUnifiedRequestUpload}
          onRequestCreateFolder={() => setPromptModal({ mode: 'create-folder' })}
          onOpenSetupModal={() => setSetupOpen(true)}
          onPreviewItem={(file, pool) => {
            setPreviewPool(pool || null);
            setPreviewTarget(file);
          }}
          onToggleStar={(file) => void handleToggleStar(file)}
          onRenameItem={(file) => setPromptModal({ mode: 'rename', targetFile: file })}
          onDuplicateItem={(file) => void handleDuplicateItem(file)}
          onShareItem={(file) => setShareTarget(file)}
          onShowFileInfo={(file) => setInfoTarget(file)}
          onDeleteItem={(file) => setTrashModal([file])}
          onBatchDeleteItems={(itemsToDelete) => {
            if (itemsToDelete.length > 0) {
              setTrashModal(itemsToDelete);
            }
          }}
          onTransferItems={(itemsToTransfer, targetAccountId, mode) => {
            const targetAcc = accounts.find((a) => a.id === targetAccountId);
            if (!targetAcc?.folderId) return;
            const activeParentId = unifiedBreadcrumbs[unifiedBreadcrumbs.length - 1]?.id || '';
            const accInfo = resolveAccountInfo(targetAcc.id);

            const runBatchTransfer = async (oauthToken: string) => {
              for (const item of itemsToTransfer) {
                const sourceParentId =
                  activeParentId ||
                  item.parents?.[0] ||
                  accounts.find((a) => a.id === item.sourceAccountId)?.folderId ||
                  '';
                await executeTransfer(
                  item,
                  sourceParentId,
                  targetAcc.folderId,
                  mode,
                  item.sourceAccountName,
                  targetAcc.name,
                  () => {
                    void fetchUnifiedFiles();
                    void refreshAccountsStorage();
                  },
                  targetAcc.id,
                  oauthToken
                );
              }
            };

            if (!accInfo.token) {
              setOAuthConnectError(null);
              setPendingOAuthAction({
                accountId: targetAcc.id,
                accountName: targetAcc.name,
                accountEmail: targetAcc.email,
                actionSummary: `${mode === 'move' ? 'Przenoszenie' : 'Kopiowanie'} ${
                  itemsToTransfer.length
                } elementów do: ${targetAcc.name}`,
                retry: (newToken) => {
                  void runBatchTransfer(newToken);
                },
              });
              return;
            }

            void runBatchTransfer(accInfo.token);
          }}
          onCopyLink={copyItemsLinks}
          onSaveAndCalculateFolder={(folderId, folderName, parentId, pathLabel, accountId) =>
            void calculateAndSaveFolderToRtdb(
              folderId,
              folderName,
              parentId,
              pathLabel,
              accountId
            )
          }
          onOpenSavedFolder={(folder) => {
            const matched =
              accounts.find((a) => a.id === folder.accountId) ||
              accounts.find((a) => a.folderId === folder.id) ||
              null;
            const accId = matched?.id || folder.accountId || '';
            const accName = matched?.name || 'Folder';
            setUnifiedNav('drive');
            setUnifiedAccountFilter('all');
            setUnifiedSearchQuery('');
            if (matched && matched.folderId && matched.folderId !== folder.id) {
              setUnifiedBreadcrumbs([
                {
                  id: matched.folderId,
                  name: matched.name,
                  accountId: matched.id,
                  accountName: matched.name,
                },
                {
                  id: folder.id,
                  name: folder.name,
                  accountId: accId,
                  accountName: accName,
                },
              ]);
            } else {
              setUnifiedBreadcrumbs([
                {
                  id: folder.id,
                  name: folder.name,
                  accountId: accId,
                  accountName: accName,
                },
              ]);
            }
          }}
          onRemoveSavedFolder={(folderId) => void handleRemoveSavedFolder(folderId)}
        />
      </main>

      {/* Modals */}
      {setupOpen && (
        <SetupModal
          status={status}
          accounts={accounts}
          storageMap={accountStorageMap}
          userEmail={authUser.email}
          rtdbError={rtdbError}
          rtdbUrl={rtdbUrl}
          isAdmin={isAdmin}
          initialTab={setupInitialTab}
          accessRequests={accessRequests}
          approvedUids={approvedUids}
          requestsError={requestsError}
          onSaveAccounts={handleSaveAccountsFromModal}
          onRefreshStatus={fetchStatus}
          onRefreshStorage={() => void refreshAccountsStorage()}
          onLogout={handleLogout}
          onClose={() => setSetupOpen(false)}
        />
      )}

      {pendingUpload && (
        <UploadTargetModal
          files={pendingUpload.files}
          accounts={accounts}
          storageMap={accountStorageMap}
          currentFolderTarget={pendingUpload.currentFolderTarget}
          defaultAccountId={pendingUpload.defaultAccountId}
          onConfirm={(targetFolderId, targetLabel, accountId) =>
            handleConfirmUploadTarget(targetFolderId, targetLabel, accountId)
          }
          onClose={() => setPendingUpload(null)}
        />
      )}

      {pendingOAuthAction &&
        (() => {
          const defaultEntry = getDefaultDriveOAuthToken();
          return (
            <DriveOAuthConnectModal
              accountName={pendingOAuthAction.accountName}
              accountEmail={pendingOAuthAction.accountEmail}
              actionSummary={pendingOAuthAction.actionSummary}
              fallbackConnectedEmail={defaultEntry?.email || null}
              busy={oauthConnectBusy}
              error={oauthConnectError?.message || null}
              errorCode={oauthConnectError?.code || null}
              onConnectAccount={async () => {
                setOAuthConnectBusy(true);
                setOAuthConnectError(null);
                try {
                  const entry = await connectDriveAccountOAuth(
                    pendingOAuthAction.accountId || undefined,
                    pendingOAuthAction.accountEmail
                  );
                  const retryFn = pendingOAuthAction.retry;
                  setPendingOAuthAction(null);
                  retryFn(entry.accessToken);
                } catch (err) {
                  setOAuthConnectError(translateAuthError(err));
                } finally {
                  setOAuthConnectBusy(false);
                }
              }}
              onUseFallback={
                defaultEntry
                  ? () => {
                      const retryFn = pendingOAuthAction.retry;
                      setPendingOAuthAction(null);
                      retryFn(defaultEntry.accessToken);
                    }
                  : undefined
              }
              onClose={() => {
                if (!oauthConnectBusy) {
                  setPendingOAuthAction(null);
                  setOAuthConnectError(null);
                }
              }}
            />
          );
        })()}

      {previewTarget &&
        (() => {
          const sourcePool = previewPool || activePreviewPool;
          const previewableFiles = sourcePool.filter(
            (f) =>
              !isFolder(f.mimeType, f.shortcutDetails) &&
              isPreviewable(f.mimeType, f.name, f.shortcutDetails)
          );
          const currentIdx = previewableFiles.findIndex((f) => f.id === previewTarget.id);
          const hasPrev = currentIdx > 0;
          const hasNext = currentIdx >= 0 && currentIdx < previewableFiles.length - 1;

          return (
            <PreviewModal
              file={previewTarget}
              isStarred={starredFiles.some((f) => f.id === previewTarget.id)}
              onToggleStar={() => void handleToggleStar(previewTarget)}
              hasPrev={hasPrev}
              hasNext={hasNext}
              prevFileId={hasPrev ? previewableFiles[currentIdx - 1].id : null}
              nextFileId={hasNext ? previewableFiles[currentIdx + 1].id : null}
              prevFile={hasPrev ? previewableFiles[currentIdx - 1] : null}
              nextFile={hasNext ? previewableFiles[currentIdx + 1] : null}
              currentIndex={currentIdx}
              totalCount={previewableFiles.length}
              onPrev={() => {
                if (hasPrev) {
                  setPreviewTarget(previewableFiles[currentIdx - 1]);
                }
              }}
              onNext={() => {
                if (hasNext) {
                  setPreviewTarget(previewableFiles[currentIdx + 1]);
                }
              }}
              onClose={() => {
                setPreviewTarget(null);
                setPreviewPool(null);
              }}
            />
          );
        })()}

      {promptModal &&
        (() => {
          const currentCrumb = unifiedBreadcrumbs[unifiedBreadcrumbs.length - 1];
          const validAccountOptions = accounts
            .filter((a) => a.folderId.trim().length > 0)
            .map((a) => ({ id: a.id, name: a.name }));
          const showUnifiedAccountOptions =
            promptModal.mode === 'create-folder' && unifiedBreadcrumbs.length === 0;

          return (
            <TextPromptModal
              mode={promptModal.mode}
              accountLabel={
                currentCrumb?.accountName ||
                promptModal.targetFile?.sourceAccountName ||
                'Dysk'
              }
              targetFile={promptModal.targetFile}
              accountOptions={showUnifiedAccountOptions ? validAccountOptions : undefined}
              initialAccountId={
                unifiedAccountFilter !== 'all' ? unifiedAccountFilter : validAccountOptions[0]?.id
              }
              busy={modalBusy}
              onConfirm={handleConfirmTextModal}
              onClose={() => !modalBusy && setPromptModal(null)}
            />
          );
        })()}

      {shareTarget && (
        <ShareModal
          file={shareTarget}
          busy={modalBusy}
          onConfirm={handleConfirmShare}
          onCopyLink={() => copyItemsLinks([shareTarget])}
          onClose={() => !modalBusy && setShareTarget(null)}
        />
      )}

      {infoTarget && <FileInfoModal file={infoTarget} onClose={() => setInfoTarget(null)} />}

      {trashModal && trashModal.length > 0 && (
        <ConfirmTrashModal
          accountLabel={
            trashModal[0].sourceAccountName ||
            unifiedBreadcrumbs[unifiedBreadcrumbs.length - 1]?.accountName ||
            'Dysk'
          }
          files={trashModal}
          busy={modalBusy}
          onConfirm={handleConfirmTrash}
          onClose={() => !modalBusy && setTrashModal(null)}
        />
      )}

      <TransferToastBar
        transfers={transfers}
        toasts={toasts}
        onDismissToast={dismissToast}
        onDismissTransfer={dismissTransfer}
      />
      <OfflineIndicator />
    </div>
  );
}
