import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
import { FaceIdLockScreen } from './components/FaceIdLockScreen';
import { FileShareView } from './components/FileShareView';
import { GlobalSearchPanel } from './components/GlobalSearchPanel';
import { LoginScreen } from './components/LoginScreen';
import { ReadyDownloadBanner } from './components/MultiFileDownloadModal';
import { OfflineIndicator } from './components/OfflineIndicator';
import { PreviewModal } from './components/PreviewModal';
import { PublicSharedView } from './components/PublicSharedView';
import { PWAInstallButton } from './components/PWAInstallButton';
import {
  SequentialAccountFixModal,
  type ReconcileProgressState,
  type SequentialAccountStep,
} from './components/SequentialAccountFixModal';
import { SetupModal } from './components/SetupModal';
import {
  AddToSharedCollectionModal,
  SharedCollectionFormModal,
} from './components/SharedCollectionModal';
import { TransferToastBar } from './components/TransferToastBar';
import {
  UnifiedDriveView,
  type UnifiedBreadcrumb,
  type UnifiedNavTab,
} from './components/UnifiedDriveView';
import {
  UploadConflictModal,
  suggestUniqueUploadName,
  type UploadConflictItem,
  type UploadConflictResolution,
} from './components/UploadConflictModal';
import {
  UploadTargetModal,
  type SplitUploadAssignment,
  type UploadTargetDecision,
} from './components/UploadTargetModal';
import type { User } from 'firebase/auth';
import {
  authorizedFetch,
  connectDriveAccountOAuth,
  fetchMySharedCollectionsFromServer,
  formatShareCode,
  getAllConnectedDriveOAuthTokens,
  getCachedAuthUser,
  getCurrentIdToken,
  getDefaultDriveOAuthToken,
  getDriveOAuthTokenForAccount,
  getDriveTokensSignature,
  getExplicitDriveOAuthForAccount,
  getSavedRtdbUrl,
  getStrictDriveOAuthForAccount,
  invalidateDriveOAuthToken,
  isAdminEmail,
  isBrowserOnlyDriveMode,
  migrateStarredFileInRtdb,
  normalizeShareCode,
  pruneExpiredDriveOAuthTokens,
  publishSharedCollectionToPublicRtdb,
  readJsonSafe,
  removeFolderFromRtdb,
  removePublicSharedMediaTreeFromRtdb,
  removeSharedCollectionFromRtdb,
  removeSplitFolderGroupFromRtdb,
  removeStarredFromRtdb,
  restoreDriveOAuthTokensForUid,
  saveAccountsToRtdb,
  saveCachedAuthUser,
  saveShareToRtdb,
  saveSharedCollectionToRtdb,
  saveStarredToRtdb,
  signOutFirebase,
  subscribeAccessRequestsFromRtdb,
  subscribeAccountsFromRtdb,
  subscribeAuthState,
  subscribeDriveOAuthTokens,
  subscribeFoldersFromRtdb,
  subscribeSharedCollectionsFromRtdb,
  subscribeSharedWithMeFromRtdb,
  subscribeSplitFoldersFromRtdb,
  subscribeStarredFromRtdb,
  subscribeUserAccessStatus,
  syncSharedCollectionsToServer,
  translateAuthError,
  upsertFolderInRtdb,
  upsertSplitFolderGroupInRtdb,
} from './firebase';
import { downloadItemsAsZip } from './utils/authorizedMedia';
import {
  dismissDownloadTask,
  formatDownloadByteProgress,
  useDownloadProgressItems,
} from './utils/downloadTracker';
import { uploadFileDirectlyToGoogleDrive } from './utils/driveBrowserApi';
import { saveBlobOnDevice } from './utils/mobileDownload';
import {
  evictPublicMediaCache,
  fetchPublicSharedZipBlob,
  MAX_EXTERNAL_SHARED_FILE_BYTES,
  saveExternalFileToPublicRtdb,
  seedPublicCollectionThumbsFromSources,
  syncSharedCollectionPublicMedia,
  type PublicThumbSeedPair,
} from './utils/publicShareMedia';
import type { AuthUserSummary, UserAccessEvaluation } from './firebase';
import type {
  AccountStorageInfo,
  DriveAccountConfig,
  DriveFile,
  FirebaseAccessRequest,
  FolderStatsResponse,
  SavedFolderRecord,
  ServiceStatus,
  SharedCollection,
  SharedCollectionItem,
  SplitFolderGroup,
  SplitFolderMember,
  ToastMessage,
  TransferProgressItem,
  ViewMode,
} from './types/drive';
import type { FileShareQueuedDriveItem } from './types/fileshare';
import {
  extractFolderIdFromInput,
  FOLDER_MIME,
  formatBytes,
  formatDualDriveZipName,
  getEffectiveDriveId,
  HIDDEN_COLLECTION_STORAGE_FOLDER,
  isFolder,
  isHiddenCollectionStorageFolder,
} from './utils/formatters';
import {
  getUploadBatchSummaryLabel,
  normalizeToUploadBatch,
  type ExtractedUploadBatch,
} from './utils/folderUpload';
import { shouldLockWithFaceId } from './utils/biometricLock';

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

function isPublicSharedLocation(): boolean {
  if (typeof window === 'undefined') return false;
  const path = window.location.pathname;
  const hash = window.location.hash || '';
  return (
    path === '/shared' ||
    path.startsWith('/shared/') ||
    hash === '#/shared' ||
    hash.startsWith('#/shared/') ||
    hash.startsWith('#/shared?')
  );
}

function isFileShareLocation(): boolean {
  if (typeof window === 'undefined') return false;
  const path = window.location.pathname;
  const hash = window.location.hash || '';
  return (
    path === '/fileshare' ||
    path.startsWith('/fileshare/') ||
    hash === '#/fileshare' ||
    hash.startsWith('#/fileshare/') ||
    hash.startsWith('#/fileshare?')
  );
}

function FileShareStandalonePage({ onBackToDrive }: { onBackToDrive: () => void }) {
  const [authUid, setAuthUid] = useState<string | null>(() => getCachedAuthUser()?.uid || null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  useEffect(() => {
    const unsubscribe = subscribeAuthState((user) => {
      setAuthUid(user?.uid || null);
    });
    return unsubscribe;
  }, []);

  useEffect(() => {
    if (!toastMsg) return;
    const t = window.setTimeout(() => setToastMsg(null), 3200);
    return () => window.clearTimeout(t);
  }, [toastMsg]);

  return (
    <>
      <FileShareView
        authUid={authUid}
        standalone
        isAuthenticated={Boolean(authUid)}
        onBackToDrive={onBackToDrive}
        onToast={(msg) => setToastMsg(msg)}
      />
      {toastMsg && (
        <div className="pointer-events-none fixed bottom-20 left-1/2 z-50 max-w-[92vw] -translate-x-1/2 rounded-full bg-[#1F1F1F] px-4 py-2 text-xs font-medium text-white shadow-lg">
          {toastMsg}
        </div>
      )}
      <ReadyDownloadBanner />
      <OfflineIndicator />
    </>
  );
}

export default function App() {
  const [isPublicRoute, setIsPublicRoute] = useState<boolean>(isPublicSharedLocation);
  const [isFileShareRoute, setIsFileShareRoute] = useState<boolean>(isFileShareLocation);

  useEffect(() => {
    const syncRoute = () => {
      setIsPublicRoute(isPublicSharedLocation());
      setIsFileShareRoute(isFileShareLocation());
    };
    window.addEventListener('popstate', syncRoute);
    window.addEventListener('hashchange', syncRoute);
    return () => {
      window.removeEventListener('popstate', syncRoute);
      window.removeEventListener('hashchange', syncRoute);
    };
  }, []);

  if (isPublicRoute) {
    return (
      <>
        <PublicSharedView />
        <OfflineIndicator />
      </>
    );
  }
  if (isFileShareRoute) {
    return (
      <FileShareStandalonePage
        onBackToDrive={() => {
          window.history.pushState({}, '', '/');
          setIsFileShareRoute(false);
        }}
      />
    );
  }
  return <AuthenticatedApp />;
}

function AuthenticatedApp() {
  const [cachedUserHint] = useState<AuthUserSummary | null>(getCachedAuthUser);
  const [authLoading, setAuthLoading] = useState(true);
  const [authUser, setAuthUser] = useState<AuthUserSummary | null>(null);
  const [sessionReady, setSessionReady] = useState(false);
  const [isBiometricLocked, setIsBiometricLocked] = useState(false);
  const biometricCheckedUidRef = useRef<string | null>(null);

  const [status, setStatus] = useState<ServiceStatus | null>(null);
  const statusRef = useRef<ServiceStatus | null>(null);
  statusRef.current = status;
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
  const [missingStarredIds, setMissingStarredIds] = useState<Set<string>>(() => new Set());
  const starredVerifySigRef = useRef<string>('');
  const starredVerifyRunningRef = useRef(false);

  const [sharedCollections, setSharedCollections] = useState<SharedCollection[]>([]);
  const sharedCollectionsRef = useRef<SharedCollection[]>([]);
  sharedCollectionsRef.current = sharedCollections;
  const [sharedCollectionsHydrated, setSharedCollectionsHydrated] = useState(false);
  const hiddenCollectionRootIdsRef = useRef<Map<string, string>>(new Map());
  const hiddenCollectionStorageFolderCacheRef = useRef<Map<string, string>>(new Map());
  const isolatedCollectionItemIds = useMemo(() => {
    const ids = new Set<string>();
    for (const rootFolderId of hiddenCollectionRootIdsRef.current.values()) {
      if (rootFolderId) ids.add(rootFolderId);
    }
    for (const colFolderId of hiddenCollectionStorageFolderCacheRef.current.values()) {
      if (colFolderId) ids.add(colFolderId);
    }
    const collect = (items: SharedCollectionItem[], force = false) => {
      for (const item of items) {
        const isIsolated = force || item.isolated === true;
        if (isIsolated && item.id) {
          ids.add(item.id);
          if (item.shortcutDetails?.targetId) {
            ids.add(item.shortcutDetails.targetId);
          }
        }
        if (Array.isArray(item.children) && item.children.length > 0) {
          collect(item.children, isIsolated);
        }
      }
    };
    for (const col of sharedCollections) {
      collect(col.items);
    }
    return ids;
  }, [sharedCollections]);
  const isolatedCollectionItemIdsRef = useRef<Set<string>>(isolatedCollectionItemIds);
  isolatedCollectionItemIdsRef.current = isolatedCollectionItemIds;
  const [splitFolders, setSplitFolders] = useState<SplitFolderGroup[]>([]);
  const splitFoldersRef = useRef<SplitFolderGroup[]>([]);
  splitFoldersRef.current = splitFolders;
  const [activeCollectionId, setActiveCollectionId] = useState<string | null>(null);
  const [collectionFormModal, setCollectionFormModal] = useState<{
    mode: 'create' | 'edit';
    collection?: SharedCollection;
    preselectedItems?: DriveFile[];
  } | null>(null);
  const [addToCollectionItems, setAddToCollectionItems] = useState<DriveFile[] | null>(null);
  const [deleteCollectionTarget, setDeleteCollectionTarget] = useState<SharedCollection | null>(null);
  const [driveTokensVersion, setDriveTokensVersion] = useState(0);
  const [sequentialFixModalOpen, setSequentialFixModalOpen] = useState(false);
  const [sequentialConnectingKey, setSequentialConnectingKey] = useState<string | null>(null);
  const [sequentialConnectError, setSequentialConnectError] = useState<string | null>(null);
  const [autoRunAfterLogin, setAutoRunAfterLogin] = useState(true);
  const autoRunAfterLoginRef = useRef(true);
  autoRunAfterLoginRef.current = autoRunAfterLogin;
  const reconcileRunningRef = useRef(false);
  const [reconcileState, setReconcileState] = useState<ReconcileProgressState>({
    phase: 'idle',
    scannedFolders: 0,
    foundCount: 0,
    movedCount: 0,
    failedCount: 0,
    skippedCount: 0,
    missingEmails: [],
  });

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
  const [unifiedAccountErrors, setUnifiedAccountErrors] = useState<
    Record<string, { needsOAuth?: boolean; error?: string }>
  >({});
  const [unifiedSearchQuery, setUnifiedSearchQuery] = useState('');
  const unifiedSearchRef = useRef(unifiedSearchQuery);
  unifiedSearchRef.current = unifiedSearchQuery;
  const [unifiedNav, setUnifiedNav] = useState<UnifiedNavTab>('home');
  const [unifiedAccountFilter, setUnifiedAccountFilter] = useState<string>('all');
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [queuedFileShareItems, setQueuedFileShareItems] = useState<FileShareQueuedDriveItem[]>(
    []
  );

  const [pendingUpload, setPendingUpload] = useState<{
    batch: ExtractedUploadBatch;
    files: File[];
    currentFolderTarget?: {
      folderId: string;
      folderName: string;
      accountId: string;
      accountName: string;
      splitTargets?: SplitFolderMember[];
    } | null;
    folderPathSegments?: string[];
    folderPathLabel?: string;
    defaultAccountId?: string;
    targetCollectionId?: string;
  } | null>(null);

  const [pendingConflict, setPendingConflict] = useState<{
    batch: ExtractedUploadBatch;
    targetFolderId: string;
    targetLabel: string;
    accountId?: string;
    driveOAuthToken: string;
    conflicts: UploadConflictItem[];
    existingNamesLower: Set<string>;
    existingByLowerName: Map<string, DriveFile>;
    targetCollectionId?: string;
  } | null>(null);

  const [folderPrepareState, setFolderPrepareState] = useState<{
    active: boolean;
    label?: string;
    message?: string;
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
  const [infoFolderPathState, setInfoFolderPathState] = useState<{
    folderId: string;
    loading: boolean;
    parentSegments: string[];
    ancestors: Array<{ id: string; name: string }>;
    displayPath: string;
  } | null>(null);
  const [infoTransferBusy, setInfoTransferBusy] = useState(false);
  const [infoTransferError, setInfoTransferError] = useState<string | null>(null);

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
    requireExactAccount?: boolean;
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

  const downloadItems = useDownloadProgressItems();
  const dismissTransfer = useCallback((id: string) => {
    dismissDownloadTask(id);
    setTransfers((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const authUserUid = authUser?.uid || '';
  const authUserEmail = authUser?.email || '';
  const isAdmin = isAdminEmail(authUserEmail);
  const isAccessApproved = isAdmin || accessEvaluation.status === 'approved';

  const persistAccounts = useCallback(
    async (nextAccounts: DriveAccountConfig[]) => {
      accountsRef.current = nextAccounts;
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

  const syncBackendAuthSession = useCallback((user: User) => {
    if (isBrowserOnlyDriveMode()) return;
    void (async () => {
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer =
        controller && typeof window !== 'undefined'
          ? window.setTimeout(() => controller.abort(), 4000)
          : null;
      try {
        const idToken = await user.getIdToken();
        await authorizedFetch('/api/auth/session', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ idToken }),
          ...(controller ? { signal: controller.signal } : {}),
        });
      } catch {
        // Bearer token fallback covers API fetch calls
      } finally {
        if (timer !== null && typeof window !== 'undefined') {
          window.clearTimeout(timer);
        }
      }
    })();
  }, []);

  const handleDirectAuthSuccess = useCallback(
    (user: User) => {
      restoreDriveOAuthTokensForUid(user.uid);
      const summary = saveCachedAuthUser(user);
      setAuthUser(summary);
      setAuthLoading(false);
      setSessionReady(true);
      syncBackendAuthSession(user);
    },
    [syncBackendAuthSession]
  );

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
        setSharedCollections([]);
        setSharedCollectionsHydrated(false);
        setSplitFolders([]);
        setActiveCollectionId(null);
        setAccessRequests([]);
        setApprovedUids(new Set());
        setAccessEvaluation({ status: 'checking', request: null });
        setSetupOpen(false);
        setIsBiometricLocked(false);
        biometricCheckedUidRef.current = null;
        return;
      }

      const summary = saveCachedAuthUser(user);
      setAuthUser(summary);
      setAuthLoading(false);
      setSessionReady(true);
      syncBackendAuthSession(user);
    });

    return () => {
      active = false;
      unsub();
    };
  }, [syncBackendAuthSession]);

  const handleLogout = useCallback(async () => {
    try {
      await signOutFirebase().catch(() => {});
      if (!isBrowserOnlyDriveMode()) {
        await fetch('/api/auth/logout', {
          method: 'POST',
          headers: { 'X-Requested-With': 'DualDrive' },
          credentials: 'same-origin',
        }).catch(() => {});
      }
    } finally {
      localStorage.removeItem(ACCOUNTS_STORAGE_KEY);
      setAccounts([]);
      setAccountStorageMap({});
      setSavedFolders([]);
      setSharedFiles([]);
      setStarredFiles([]);
      setSharedCollections([]);
      setSharedCollectionsHydrated(false);
      setSplitFolders([]);
      setActiveCollectionId(null);
      setUnifiedBreadcrumbs([]);
      setUnifiedFiles([]);
      setUnifiedNeedsOAuth(false);
      setUnifiedAccountErrors({});
      setStatus(null);
      setIsBiometricLocked(false);
      biometricCheckedUidRef.current = null;
      setSessionReady(false);
      setAuthUser(null);
    }
  }, []);

  // Gate mobile sessions behind Face ID / backup PIN lock screen on startup
  useEffect(() => {
    if (!authUserUid || !sessionReady || !isAccessApproved) {
      if (!authUserUid) {
        biometricCheckedUidRef.current = null;
        setIsBiometricLocked(false);
      }
      return;
    }
    if (biometricCheckedUidRef.current !== authUserUid) {
      biometricCheckedUidRef.current = authUserUid;
      if (shouldLockWithFaceId(authUserUid)) {
        setIsBiometricLocked(true);
      }
    }
  }, [authUserUid, sessionReady, isAccessApproved]);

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

    let unmounted = false;
    const unsubCollections = subscribeSharedCollectionsFromRtdb(
      rtdbUrl,
      authUserUid,
      (cols) => {
        if (unmounted) return;
        if (cols.length > 0) {
          setSharedCollections(cols);
          setSharedCollectionsHydrated(true);
        } else {
          // If RTDB is empty, recover any collections preserved on server store once on boot
          void fetchMySharedCollectionsFromServer()
            .then((serverCols) => {
              if (unmounted) return;
              if (serverCols.length > 0) {
                setSharedCollections(serverCols);
              } else {
                setSharedCollections([]);
              }
            })
            .finally(() => {
              if (!unmounted) setSharedCollectionsHydrated(true);
            });
        }
      },
      () => {
        if (unmounted) return;
        void fetchMySharedCollectionsFromServer()
          .then((serverCols) => {
            if (unmounted) return;
            if (serverCols.length > 0) {
              setSharedCollections(serverCols);
            }
          })
          .finally(() => {
            if (!unmounted) setSharedCollectionsHydrated(true);
          });
      }
    );

    const unsubSplitFolders = subscribeSplitFoldersFromRtdb(rtdbUrl, authUserUid, (groups) => {
      setSplitFolders(groups);
    });

    return () => {
      unmounted = true;
      unsubAccounts();
      unsubFolders();
      unsubShared();
      unsubStarred();
      unsubCollections();
      unsubSplitFolders();
    };
  }, [authUserUid, authUserEmail, sessionReady, isAccessApproved, rtdbUrl]);

  const fetchStatus = useCallback(async () => {
    try {
      pruneExpiredDriveOAuthTokens();
      const res = await authorizedFetch('/api/drive/status');
      const data = await readJsonSafe<ServiceStatus>(
        res,
        'Nie udało się odczytać statusu połączenia Google Drive.'
      );
      setStatus(data);
      if (data.oauthRequired && accountsRef.current.some((a) => a.folderId.trim().length > 0)) {
        setUnifiedNeedsOAuth(true);
      }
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
          .join(',')}:${a.quotaLimitGb ?? 15}:${a.extraUsedGb ?? 0}:${a.bufferGb ?? 0}`
    )
    .join('|');

  const storageRefreshInflightRef = useRef<Promise<void> | null>(null);
  const lastStorageRefreshAtRef = useRef(0);

  const refreshAccountsStorage = useCallback(async (force = false) => {
    const valid = accountsRef.current.filter((a) => a.folderId.trim().length > 0);
    if (valid.length === 0) {
      setAccountStorageMap({});
      return;
    }

    if (storageRefreshInflightRef.current) {
      return storageRefreshInflightRef.current;
    }
    if (!force && Date.now() - lastStorageRefreshAtRef.current < 1500) {
      return;
    }

    const run = (async () => {
      lastStorageRefreshAtRef.current = Date.now();
      setStorageLoading(true);
      setAccountStorageMap((prev) => {
        const next = { ...prev };
        for (const acc of valid) {
          const limitBytes = Math.round((acc.quotaLimitGb || 15) * 1024 * 1024 * 1024);
          const extraBytes = Math.round((acc.extraUsedGb || 0) * 1024 * 1024 * 1024);
          const bufferBytes = Math.round((acc.bufferGb || 0) * 1024 * 1024 * 1024);
          next[acc.id] = next[acc.id]
            ? {
                ...next[acc.id],
                bufferBytes,
                limitBytes,
                freeBytes: Math.max(
                  0,
                  limitBytes - (next[acc.id].usedBytes ?? extraBytes) - bufferBytes
                ),
                loading: true,
              }
            : {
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
              bufferGb: a.bufferGb || 0,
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
        storageRefreshInflightRef.current = null;
      }
    })();

    storageRefreshInflightRef.current = run;
    return run;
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
    pruneExpiredDriveOAuthTokens();
    const reqSeq = ++unifiedFetchSeqRef.current;
    const valid = accountsRef.current.filter((a) => a.folderId.trim().length > 0);
    const crumbs = unifiedBreadcrumbsRef.current;
    if (valid.length === 0 && crumbs.length === 0) {
      setUnifiedFiles([]);
      setUnifiedError(null);
      setUnifiedNeedsOAuth(false);
      setUnifiedAccountErrors({});
      setUnifiedLoading(false);
      return;
    }

    const query = unifiedSearchRef.current.trim();
    setUnifiedLoading(true);
    setUnifiedError(null);
    setUnifiedNeedsOAuth(false);
    setUnifiedAccountErrors({});

    try {
      if (crumbs.length > 0) {
        const activeCrumb = crumbs[crumbs.length - 1];
        const splitGroupMap = new Map<string, SplitFolderGroup>();
        for (const grp of splitFoldersRef.current) {
          for (const m of grp.members || []) {
            if (m.folderId) splitGroupMap.set(m.folderId, grp);
          }
        }

        const matchedGroup =
          splitGroupMap.get(activeCrumb.id) ||
          (activeCrumb.extraTargets || [])
            .map((t) => splitGroupMap.get(t.folderId))
            .find((g): g is SplitFolderGroup => Boolean(g));

        const targets: SplitFolderMember[] = [];
        const seenTargetFolders = new Set<string>();
        const pushTarget = (m: SplitFolderMember) => {
          if (!m.folderId || seenTargetFolders.has(m.folderId)) return;
          seenTargetFolders.add(m.folderId);
          targets.push(m);
        };

        pushTarget({
          accountId: activeCrumb.accountId,
          folderId: activeCrumb.id,
          accountName: activeCrumb.accountName,
        });
        for (const m of activeCrumb.extraTargets || []) pushTarget(m);
        for (const m of matchedGroup?.members || []) pushTarget(m);

        const fetchTargetFiles = async (target: SplitFolderMember): Promise<{
          accountId: string;
          files: DriveFile[];
          needsOAuth?: boolean;
          error?: string;
        }> => {
          const targetAccId = target.accountId || activeCrumb.accountId;
          const targetAccInfo = resolveAccountInfo(targetAccId);
          const collected: DriveFile[] = [];
          let pageToken: string | null = null;
          let pageCount = 0;

          do {
            if (reqSeq !== unifiedFetchSeqRef.current) {
              return { accountId: targetAccId, files: [] };
            }
            const params = new URLSearchParams();
            params.set('folderId', target.folderId);
            if (query) {
              params.set('search', query);
              params.set('scope', 'folder');
            }
            if (pageToken) {
              params.set('pageToken', pageToken);
            }

            const res = await authorizedFetch(`/api/drive/files?${params.toString()}`, {
              driveOAuthToken: targetAccInfo.token,
            });
            const data = await readJsonSafe<{
              files?: DriveFile[];
              nextPageToken?: string | null;
              error?: string;
              code?: string;
            }>(res, 'Nie udało się wczytać folderu.');
            if (reqSeq !== unifiedFetchSeqRef.current) {
              return { accountId: targetAccId, files: [] };
            }
            if (!res.ok) {
              const hasViewingToken =
                statusRef.current?.mode !== 'browser-oauth'
                  ? !statusRef.current?.oauthRequired
                  : Boolean(targetAccInfo.token || getDefaultDriveOAuthToken());
              const isOAuth =
                data.code === 'DRIVE_OAUTH_REQUIRED' ||
                res.status === 401 ||
                !hasViewingToken;
              if ((res.status === 401 || data.code === 'DRIVE_OAUTH_REQUIRED') && targetAccInfo.token) {
                invalidateDriveOAuthToken(targetAccInfo.token);
              }
              if (isOAuth) {
                return { accountId: targetAccId, files: collected, needsOAuth: true, error: data.error };
              }
              return {
                accountId: targetAccId,
                files: collected,
                error: data.error || 'Nie udało się wczytać folderu.',
              };
            }
            const tagged = (data.files || []).map((f) => ({
              ...f,
              sourceAccountId: target.accountId || targetAccInfo.account?.id || activeCrumb.accountId,
              sourceAccountName: target.accountName || targetAccInfo.accountName || activeCrumb.accountName,
              sourceAccountEmail: target.accountEmail || targetAccInfo.accountEmail,
            }));
            collected.push(...tagged);
            pageToken = data.nextPageToken || null;
            pageCount += 1;

            if (pageToken && targets.length === 1) {
              const seenSoFar = new Set<string>();
              setUnifiedFiles(
                collected.filter((f) => {
                  if (!f.id || seenSoFar.has(f.id)) return false;
                  seenSoFar.add(f.id);
                  return true;
                })
              );
              setUnifiedLoading(false);
            }
          } while (pageToken && pageCount < 100);

          return { accountId: targetAccId, files: collected };
        };

        const targetResults = await Promise.all(targets.map(fetchTargetFiles));
        if (reqSeq !== unifiedFetchSeqRef.current) return;

        const nextAccErrors: Record<string, { needsOAuth?: boolean; error?: string }> = {};
        for (const tr of targetResults) {
          if (tr.accountId && (tr.needsOAuth || tr.error)) {
            nextAccErrors[tr.accountId] = {
              ...(tr.needsOAuth ? { needsOAuth: true } : {}),
              ...(tr.error ? { error: tr.error } : {}),
            };
          }
        }
        setUnifiedAccountErrors(nextAccErrors);

        const allFilesRaw = targetResults.flatMap((r) => r.files);
        if (allFilesRaw.length === 0) {
          const needsOAuthResult = targetResults.find((r) => r.needsOAuth);
          if (needsOAuthResult) {
            setUnifiedNeedsOAuth(true);
            setUnifiedFiles([]);
            setUnifiedLoading(false);
            return;
          }
          const errResult = targetResults.find((r) => r.error);
          if (errResult?.error) {
            throw new Error(errResult.error);
          }
        }

        // Deduplicate files and merge subfolders sharing a SplitFolderGroup or matching name within a split parent
        const mergedFolderMap = new Map<string, DriveFile>();
        const seenFileIds = new Set<string>();
        const finalFiles: DriveFile[] = [];

        for (const item of allFilesRaw) {
          if (!item.id) continue;
          const folderItem = isFolder(item.mimeType, item.shortcutDetails);
          if (!folderItem) {
            if (seenFileIds.has(item.id)) continue;
            seenFileIds.add(item.id);
            finalFiles.push(item);
            continue;
          }

          const effId = getEffectiveDriveId(item);
          const grp = splitGroupMap.get(effId);
          const shouldMergeByName = targets.length > 1;
          const mergeKey = grp
            ? `grp:${grp.id}`
            : shouldMergeByName
            ? `name:${(item.name || '').trim().toLowerCase()}`
            : `id:${item.id}`;

          const existing = mergedFolderMap.get(mergeKey);
          const itemMember: SplitFolderMember = {
            accountId: item.sourceAccountId || '',
            folderId: effId,
            accountName: item.sourceAccountName,
            accountEmail: item.sourceAccountEmail,
          };

          if (existing) {
            const nextTargets = [...(existing.splitTargets || [])];
            if (!nextTargets.some((t) => t.folderId === effId)) {
              nextTargets.push(itemMember);
            }
            if (grp) {
              for (const gm of grp.members) {
                if (!nextTargets.some((t) => t.folderId === gm.folderId)) {
                  nextTargets.push(gm);
                }
              }
            }
            existing.splitTargets = nextTargets;
          } else {
            const initialTargets: SplitFolderMember[] = [];
            const seenT = new Set<string>();
            const pushT = (t: SplitFolderMember) => {
              if (!t.folderId || seenT.has(t.folderId)) return;
              seenT.add(t.folderId);
              initialTargets.push(t);
            };
            pushT(itemMember);
            if (grp) {
              for (const gm of grp.members) pushT(gm);
            }
            const nextFolder: DriveFile = {
              ...item,
              ...(initialTargets.length > 1 ? { splitTargets: initialTargets } : {}),
            };
            mergedFolderMap.set(mergeKey, nextFolder);
            finalFiles.push(nextFolder);
          }
        }

        const isVisibleDriveItem = (item: DriveFile) => {
          if (isHiddenCollectionStorageFolder(item.name)) {
            if (item.id) isolatedCollectionItemIdsRef.current.add(item.id);
            return false;
          }
          if (isolatedCollectionItemIdsRef.current.has(item.id)) return false;
          if (item.parents?.some((p) => isolatedCollectionItemIdsRef.current.has(p))) return false;
          return true;
        };

        setUnifiedFiles(finalFiles.filter(isVisibleDriveItem));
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
          accountErrors?: Record<string, { status?: number; code?: string; error?: string }>;
        }>(res, 'Nie udało się połączyć plików z kont.');
        if (reqSeq !== unifiedFetchSeqRef.current) return;

        let hasAnyOAuthAccountError = false;
        const hasViewingToken =
          statusRef.current?.mode !== 'browser-oauth'
            ? !statusRef.current?.oauthRequired
            : Boolean(getDefaultDriveOAuthToken() || getAllConnectedDriveOAuthTokens().length > 0);
        if (data.accountErrors && typeof data.accountErrors === 'object') {
          const mappedErrors: Record<string, { needsOAuth?: boolean; error?: string }> = {};
          for (const [accId, info] of Object.entries(data.accountErrors)) {
            if (!info) continue;
            const accInfo = resolveAccountInfo(accId);
            const isOAuth =
              info.code === 'DRIVE_OAUTH_REQUIRED' ||
              info.status === 401 ||
              !hasViewingToken;
            if (isOAuth) {
              hasAnyOAuthAccountError = true;
            }
            mappedErrors[accId] = {
              ...(isOAuth ? { needsOAuth: true } : {}),
              ...(info.error ? { error: info.error } : {}),
            };
            if (info.status === 401) {
              if (accInfo.explicitToken) invalidateDriveOAuthToken(accInfo.explicitToken);
            }
          }
          setUnifiedAccountErrors(mappedErrors);
        }

        if (!res.ok) {
          if (data.code === 'DRIVE_OAUTH_REQUIRED' || res.status === 401 || hasAnyOAuthAccountError) {
            const defTok = getDefaultDriveOAuthToken()?.accessToken;
            if (defTok && res.status === 401 && data.accountErrors && Object.keys(data.accountErrors).length > 0) {
              const any401 = Object.values(data.accountErrors).some((e) => e.status === 401);
              if (any401) {
                invalidateDriveOAuthToken(defTok);
              }
            }
            setUnifiedNeedsOAuth(true);
            setUnifiedFiles([]);
            setUnifiedLoading(false);
            return;
          }
          throw new Error(data.error || 'Nie udało się połączyć plików z kont.');
        }
        const rootSplitGroupMap = new Map<string, SplitFolderGroup>();
        for (const grp of splitFoldersRef.current) {
          for (const m of grp.members || []) {
            if (m.folderId) rootSplitGroupMap.set(m.folderId, grp);
          }
        }
        const rootMergedFolders = new Map<string, DriveFile>();
        const rootFilesOut: DriveFile[] = [];
        for (const item of data.files || []) {
          if (!item.id) continue;
          if (isHiddenCollectionStorageFolder(item.name)) {
            isolatedCollectionItemIdsRef.current.add(item.id);
            continue;
          }
          if (isolatedCollectionItemIdsRef.current.has(item.id)) continue;
          if (item.parents?.some((p) => isolatedCollectionItemIdsRef.current.has(p))) continue;

          if (isFolder(item.mimeType, item.shortcutDetails)) {
            const effId = getEffectiveDriveId(item);
            const grp = rootSplitGroupMap.get(effId);
            if (grp) {
              const existing = rootMergedFolders.get(grp.id);
              const memberEntry: SplitFolderMember = {
                accountId: item.sourceAccountId || '',
                folderId: effId,
                accountName: item.sourceAccountName,
                accountEmail: item.sourceAccountEmail,
              };
              if (existing) {
                const nextTargets = [...(existing.splitTargets || [])];
                if (!nextTargets.some((t) => t.folderId === effId)) {
                  nextTargets.push(memberEntry);
                }
                for (const gm of grp.members) {
                  if (!nextTargets.some((t) => t.folderId === gm.folderId)) {
                    nextTargets.push(gm);
                  }
                }
                existing.splitTargets = nextTargets;
              } else {
                const initialTargets: SplitFolderMember[] = [];
                const seenT = new Set<string>();
                const pushT = (t: SplitFolderMember) => {
                  if (!t.folderId || seenT.has(t.folderId)) return;
                  seenT.add(t.folderId);
                  initialTargets.push(t);
                };
                pushT(memberEntry);
                for (const gm of grp.members) pushT(gm);
                const mergedFolder: DriveFile = {
                  ...item,
                  ...(initialTargets.length > 1 ? { splitTargets: initialTargets } : {}),
                };
                rootMergedFolders.set(grp.id, mergedFolder);
                rootFilesOut.push(mergedFolder);
              }
              continue;
            }
          }
          rootFilesOut.push(item);
        }
        const noConnectedTokens =
          Boolean(statusRef.current?.oauthRequired) ||
          (statusRef.current?.mode === 'browser-oauth' &&
            getAllConnectedDriveOAuthTokens().length === 0);
        if (rootFilesOut.length === 0 && (hasAnyOAuthAccountError || noConnectedTokens)) {
          setUnifiedNeedsOAuth(true);
        }
        setUnifiedFiles(rootFilesOut);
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

  const unifiedCrumbKey = unifiedBreadcrumbs
    .map((b) =>
      b.extraTargets && b.extraTargets.length > 1
        ? `${b.id}[${b.extraTargets.map((t) => t.folderId).join(',')}]`
        : b.id
    )
    .join('/');

  useEffect(() => {
    if (!status?.configured) return;
    const delay = unifiedSearchQuery.trim() ? 220 : 0;
    const timer = setTimeout(() => {
      void fetchUnifiedFiles();
    }, delay);
    return () => clearTimeout(timer);
  }, [status?.configured, accountsStorageKey, unifiedCrumbKey, unifiedSearchQuery, fetchUnifiedFiles]);

  const lastDriveTokenSigRef = useRef<string>(getDriveTokensSignature());

  // Refresh file list, status & storage whenever Drive OAuth tokens genuinely change (debounced)
  useEffect(() => {
    if (!authUserUid || !sessionReady || !isAccessApproved) return;
    let debounceTimer: number | null = null;
    const unsub = subscribeDriveOAuthTokens(() => {
      const nextSig = getDriveTokensSignature();
      if (nextSig === lastDriveTokenSigRef.current) return;
      lastDriveTokenSigRef.current = nextSig;
      if (debounceTimer !== null) {
        window.clearTimeout(debounceTimer);
      }
      debounceTimer = window.setTimeout(() => {
        debounceTimer = null;
        setDriveTokensVersion((v) => v + 1);
        void fetchStatus();
        void fetchUnifiedFiles();
        void refreshAccountsStorage();
      }, 150);
    });
    return () => {
      if (debounceTimer !== null) {
        window.clearTimeout(debounceTimer);
      }
      unsub();
    };
  }, [authUserUid, sessionReady, isAccessApproved, fetchStatus, fetchUnifiedFiles, refreshAccountsStorage]);

  // Proactively detect expired Google Drive OAuth tokens when tab regains focus or periodically
  useEffect(() => {
    if (!authUserUid || !sessionReady || !isAccessApproved) return;
    const checkExpiry = () => {
      pruneExpiredDriveOAuthTokens();
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        checkExpiry();
      }
    };
    window.addEventListener('focus', checkExpiry);
    document.addEventListener('visibilitychange', onVisibility);
    const intervalId = window.setInterval(checkExpiry, 60_000);
    return () => {
      window.removeEventListener('focus', checkExpiry);
      document.removeEventListener('visibilitychange', onVisibility);
      window.clearInterval(intervalId);
    };
  }, [authUserUid, sessionReady, isAccessApproved]);

  const collectionsMetaSyncSig = sharedCollections
    .map((c) => `${c.id}:${c.updatedAt || 0}:${c.items.length}`)
    .join('|');
  const syncedPublicCollectionSignaturesRef = useRef<Map<string, string>>(new Map());

  // Keep backend & dysk-public Firebase synced in deferred sequential background batches
  useEffect(() => {
    if (!authUserUid || !sessionReady || !isAccessApproved || !sharedCollectionsHydrated) return;
    if (sharedCollections.length === 0) return;

    let cancelled = false;
    const timer = window.setTimeout(() => {
      if (cancelled) return;
      const snapshotCollections = sharedCollectionsRef.current;
      const snapshotAccounts = accountsRef.current;
      const tokenMap: Record<string, string> = {};
      for (const acc of snapshotAccounts) {
        const tok =
          getExplicitDriveOAuthForAccount(acc.id, acc.email)?.accessToken ||
          getDriveOAuthTokenForAccount(acc.id, acc.email)?.accessToken;
        if (tok) {
          tokenMap[acc.id] = tok;
        }
      }
      void syncSharedCollectionsToServer(snapshotCollections, tokenMap);

      void (async () => {
        for (const col of snapshotCollections) {
          if (cancelled) return;
          const colSig = `${col.updatedAt || 0}:${driveTokensVersion}`;
          if (syncedPublicCollectionSignaturesRef.current.get(col.id) === colSig) {
            continue;
          }
          await publishSharedCollectionToPublicRtdb(col).catch(() => {});
          if (cancelled) return;
          await syncSharedCollectionPublicMedia(col, {
            resolveToken: (accId, accEmail) => {
              if (accId && tokenMap[accId]) return tokenMap[accId];
              return getDriveOAuthTokenForAccount(accId, accEmail)?.accessToken ?? null;
            },
          }).catch(() => {});
          if (!cancelled) {
            syncedPublicCollectionSignaturesRef.current.set(col.id, colSig);
          }
        }
      })();
    }, 1800);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    authUserUid,
    sessionReady,
    isAccessApproved,
    sharedCollectionsHydrated,
    collectionsMetaSyncSig,
    accountsStorageKey,
    driveTokensVersion,
  ]);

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
        const folderToken = accountId ? resolveAccountInfo(accountId).token : null;
        const res = await authorizedFetch(
          `/api/drive/folder-stats/${encodeURIComponent(folderId)}`,
          { driveOAuthToken: folderToken }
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

  const handleFetchFolderStats = useCallback(
    async (folderId: string, accountId?: string): Promise<FolderStatsResponse | null> => {
      if (!folderId) return null;
      const folderToken = resolveAccountInfo(accountId).token;
      try {
        const res = await authorizedFetch(
          `/api/drive/folder-stats/${encodeURIComponent(folderId)}`,
          { driveOAuthToken: folderToken }
        );
        if (!res.ok) return null;
        const data = await readJsonSafe<FolderStatsResponse>(
          res,
          'Nie udało się pobrać liczby plików w folderze.'
        );
        if (typeof data?.fileCount === 'number') {
          return data;
        }
        return null;
      } catch {
        return null;
      }
    },
    []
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

  const resolveAccountMetaForDriveFile = useCallback(
    (
      file: DriveFile,
      preferred?: { id?: string; name?: string; email?: string }
    ): { accountId?: string; accountName?: string; accountEmail?: string } => {
      if (preferred?.id) {
        const matchedPref = accountsRef.current.find((a) => a.id === preferred.id);
        return {
          accountId: preferred.id,
          accountName: preferred.name || matchedPref?.name,
          accountEmail: preferred.email || matchedPref?.email,
        };
      }
      const parents = Array.isArray(file.parents) ? file.parents : [];
      for (const acc of accountsRef.current) {
        const rootId = extractFolderIdFromInput(acc.folderId);
        const subIds = (acc.additionalFolders || []).map((lf) =>
          extractFolderIdFromInput(lf.folderId)
        );
        if (parents.some((p) => p === rootId || subIds.includes(p))) {
          return {
            accountId: acc.id,
            accountName: acc.name,
            accountEmail: acc.email,
          };
        }
      }
      const ownerEmail = file.owners?.[0]?.emailAddress?.trim().toLowerCase() || '';
      if (ownerEmail) {
        const byEmail = accountsRef.current.find(
          (a) => a.email.trim().toLowerCase() === ownerEmail
        );
        if (byEmail) {
          return {
            accountId: byEmail.id,
            accountName: byEmail.name,
            accountEmail: byEmail.email,
          };
        }
      }
      return {
        accountId: file.sourceAccountId,
        accountName: file.sourceAccountName,
        accountEmail: file.sourceAccountEmail || file.owners?.[0]?.emailAddress,
      };
    },
    []
  );

  const migrateStarredItemsAfterMove = useCallback(
    async (
      mappings: Array<{ oldId: string; newFile?: DriveFile | null }>,
      targetAccMeta?: { accountId?: string; accountName?: string; accountEmail?: string }
    ) => {
      if (!authUserUid || mappings.length === 0) return;
      const currentStarred = starredFilesRef.current;
      if (currentStarred.length === 0) return;

      const byOldId = new Map<string, DriveFile>();
      for (const entry of mappings) {
        if (entry.oldId && entry.newFile?.id) {
          byOldId.set(entry.oldId, entry.newFile);
        }
      }
      if (byOldId.size === 0) return;

      const replacements = new Map<string, DriveFile>();
      for (const starred of currentStarred) {
        const effStarredId = getEffectiveDriveId(starred);
        const nextRaw =
          byOldId.get(starred.id) || (effStarredId ? byOldId.get(effStarredId) : undefined);
        if (!nextRaw?.id) continue;

        const resolvedAcc = resolveAccountMetaForDriveFile(nextRaw, {
          id: targetAccMeta?.accountId,
          name: targetAccMeta?.accountName,
          email: targetAccMeta?.accountEmail,
        });
        const migrated: DriveFile = {
          ...starred,
          ...nextRaw,
          id: nextRaw.id,
          name: nextRaw.name || starred.name,
          mimeType: nextRaw.mimeType || starred.mimeType,
          sourceAccountId: resolvedAcc.accountId || starred.sourceAccountId,
          sourceAccountName: resolvedAcc.accountName || starred.sourceAccountName,
          sourceAccountEmail: resolvedAcc.accountEmail || starred.sourceAccountEmail,
          starredAt: starred.starredAt || Date.now(),
        };
        replacements.set(starred.id, migrated);
      }

      if (replacements.size === 0) return;

      setStarredFiles((prev) => {
        const seen = new Set<string>();
        const nextList: DriveFile[] = [];
        for (const item of prev) {
          const replacement = replacements.get(item.id) || item;
          if (!replacement.id || seen.has(replacement.id)) continue;
          seen.add(replacement.id);
          nextList.push(replacement);
        }
        return nextList;
      });

      setMissingStarredIds((prev) => {
        if (prev.size === 0) return prev;
        const next = new Set(prev);
        for (const [oldId, migrated] of replacements.entries()) {
          next.delete(oldId);
          next.delete(migrated.id);
        }
        return next;
      });

      await Promise.all(
        Array.from(replacements.entries()).map(([oldId, migrated]) =>
          migrateStarredFileInRtdb(
            authUserUid,
            oldId,
            migrated,
            rtdbUrl,
            migrated.starredAt
          ).catch(() => {})
        )
      );
    },
    [authUserUid, rtdbUrl, resolveAccountMetaForDriveFile]
  );

  const verifyAndHealStarredFiles = useCallback(
    async (force = false) => {
      if (!authUserUid || !sessionReady || starredVerifyRunningRef.current) return;
      const checkable = starredFilesRef.current.filter(
        (f) => f.id && f.storageOrigin !== 'external' && !f.id.startsWith('ext-')
      );
      if (checkable.length === 0) {
        setMissingStarredIds(new Set());
        return;
      }
      const sig = checkable
        .map((f) => f.id)
        .sort()
        .join('|');
      if (!force && starredVerifySigRef.current === sig) return;
      starredVerifySigRef.current = sig;
      starredVerifyRunningRef.current = true;

      try {
        const res = await authorizedFetch('/api/drive/verify-starred', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            items: checkable.map((f) => ({
              id: f.id,
              name: f.name,
              mimeType: f.mimeType,
              size: f.size,
              sourceAccountId: f.sourceAccountId,
            })),
          }),
        });
        if (!res.ok) return;
        const data = await readJsonSafe<{
          results?: Array<{
            oldId: string;
            status: 'ok' | 'relocated' | 'missing' | 'unverified';
            file?: DriveFile;
          }>;
        }>(res, '');
        if (!Array.isArray(data.results) || data.results.length === 0) return;

        const relocatedMappings: Array<{ oldId: string; newFile?: DriveFile | null }> = [];
        const metadataUpdates = new Map<string, DriveFile>();
        const nextMissing = new Set<string>();

        for (const r of data.results) {
          const existing = starredFilesRef.current.find((f) => f.id === r.oldId);
          if (!existing) continue;
          if (r.status === 'relocated' && r.file?.id) {
            relocatedMappings.push({ oldId: r.oldId, newFile: r.file });
          } else if (r.status === 'ok' && r.file?.id) {
            const accMeta = resolveAccountMetaForDriveFile(r.file);
            const updated: DriveFile = {
              ...existing,
              ...r.file,
              sourceAccountId: accMeta.accountId || existing.sourceAccountId,
              sourceAccountName: accMeta.accountName || existing.sourceAccountName,
              sourceAccountEmail: accMeta.accountEmail || existing.sourceAccountEmail,
              starredAt: existing.starredAt || Date.now(),
            };
            const changed =
              updated.name !== existing.name ||
              updated.thumbnailLink !== existing.thumbnailLink ||
              updated.modifiedTime !== existing.modifiedTime ||
              updated.size !== existing.size ||
              updated.sourceAccountId !== existing.sourceAccountId;
            if (changed) {
              metadataUpdates.set(existing.id, updated);
            }
          } else if (r.status === 'missing') {
            nextMissing.add(r.oldId);
          }
        }

        setMissingStarredIds(nextMissing);

        if (relocatedMappings.length > 0) {
          await migrateStarredItemsAfterMove(relocatedMappings);
          starredVerifySigRef.current = '';
        }

        if (metadataUpdates.size > 0) {
          setStarredFiles((prev) =>
            prev.map((item) => metadataUpdates.get(item.id) || item)
          );
          await Promise.all(
            Array.from(metadataUpdates.values()).map((updated) =>
              saveStarredToRtdb(authUserUid, updated, rtdbUrl, updated.starredAt).catch(() => {})
            )
          );
        }
      } catch {
        // Ignore silent background verification errors
      } finally {
        starredVerifyRunningRef.current = false;
      }
    },
    [authUserUid, sessionReady, rtdbUrl, migrateStarredItemsAfterMove, resolveAccountMetaForDriveFile]
  );

  const handleToggleStar = useCallback(
    async (file: DriveFile) => {
      if (!authUserUid) return;
      const alreadyStarred = starredFilesRef.current.some((f) => f.id === file.id);
      try {
        if (alreadyStarred) {
          await removeStarredFromRtdb(authUserUid, file.id, rtdbUrl);
          setMissingStarredIds((prev) => {
            if (!prev.has(file.id)) return prev;
            const next = new Set(prev);
            next.delete(file.id);
            return next;
          });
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

  useEffect(() => {
    if (!authUserUid || !sessionReady || starredFiles.length === 0) return;
    if (unifiedNav !== 'saved' || unifiedBreadcrumbs.length > 0) return;
    void verifyAndHealStarredFiles(false);
  }, [
    authUserUid,
    sessionReady,
    starredFiles,
    unifiedNav,
    unifiedBreadcrumbs.length,
    verifyAndHealStarredFiles,
  ]);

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
      explicitEmail: explicit?.email || '',
      token: anyToken?.accessToken || null,
    };
  };

  const resolveWriteAccountInfo = (accountId?: string) => {
    const validAccs = accountsRef.current.filter((a) => a.folderId.trim().length > 0);
    const acc = accountsRef.current.find((a) => a.id === accountId) || null;
    const primaryUserEmailNorm = (authUser?.email || '').trim().toLowerCase();
    const primaryAcc = primaryUserEmailNorm
      ? validAccs.find((a) => a.email.trim().toLowerCase() === primaryUserEmailNorm) || null
      : null;
    const isPrimaryAccount = Boolean(
      !acc ||
        (primaryAcc && acc.id === primaryAcc.id) ||
        (primaryUserEmailNorm &&
          acc.email.trim().toLowerCase() === primaryUserEmailNorm)
    );
    const strict = getStrictDriveOAuthForAccount(
      acc?.id || accountId,
      acc?.email,
      isPrimaryAccount
    );
    const def = getDefaultDriveOAuthToken();
    const allowDefaultFallback = Boolean(
      def &&
        ((acc?.email &&
          def.email.trim().toLowerCase() === acc.email.trim().toLowerCase()) ||
          (!acc?.email && isPrimaryAccount))
    );
    return {
      account: acc,
      accountName: acc?.name || 'Dysk Google',
      accountEmail: acc?.email || '',
      isPrimaryAccount,
      allowDefaultFallback,
      token: strict?.accessToken || null,
      tokenEmail: strict?.email || '',
    };
  };

  const resolveTokenForExactEmail = (rawEmail?: string | null): string | null => {
    const emailNorm = (rawEmail || '').trim().toLowerCase();
    if (!emailNorm) return null;
    const explicit = getExplicitDriveOAuthForAccount(undefined, emailNorm);
    if (explicit?.accessToken) return explicit.accessToken;
    const def = getDefaultDriveOAuthToken();
    if (def?.accessToken && def.email.trim().toLowerCase() === emailNorm) {
      return def.accessToken;
    }
    const matchingAcc = accountsRef.current.find(
      (a) => a.email.trim().toLowerCase() === emailNorm
    );
    if (matchingAcc) {
      const info = resolveWriteAccountInfo(matchingAcc.id);
      if (info.token) return info.token;
    }
    return null;
  };

  const visibleMisownedCount = useMemo(() => {
    let count = 0;
    for (const item of unifiedFiles) {
      if (!item.id || isFolder(item.mimeType, item.shortcutDetails)) continue;
      if (item.mimeType === 'application/vnd.google-apps.shortcut') continue;
      const acc = accounts.find((a) => a.id === item.sourceAccountId);
      const targetEmail = (acc?.email || item.sourceAccountEmail || '').trim().toLowerCase();
      const ownerEmail = (item.owners?.[0]?.emailAddress || '').trim().toLowerCase();
      if (targetEmail && ownerEmail && ownerEmail !== targetEmail) {
        count += 1;
      }
    }
    return count;
  }, [unifiedFiles, accounts]);

  const hasAnyConnectedDriveToken = useMemo(() => {
    void driveTokensVersion;
    return getAllConnectedDriveOAuthTokens().length > 0;
  }, [driveTokensVersion]);

  const sequentialAccountSteps = useMemo<SequentialAccountStep[]>(() => {
    void driveTokensVersion;
    const steps: SequentialAccountStep[] = [];
    const seenEmails = new Set<string>();
    const valid = accounts.filter((a) => a.folderId.trim().length > 0);
    for (const acc of valid) {
      const emailClean = acc.email.trim();
      const emailLower = emailClean.toLowerCase();
      if (emailLower) seenEmails.add(emailLower);
      const writeInfo = resolveWriteAccountInfo(acc.id);
      steps.push({
        key: `acc:${acc.id}`,
        accountId: acc.id,
        label: acc.name || 'Dysk Google',
        email: emailClean,
        roleLabel: 'Konto zapisu (dysk)',
        connected: Boolean(writeInfo.token),
      });
    }

    const extraOwnerEmails = new Set<string>(reconcileState.missingEmails);
    for (const item of unifiedFiles) {
      if (isFolder(item.mimeType, item.shortcutDetails)) continue;
      const acc = accounts.find((a) => a.id === item.sourceAccountId);
      const targetEmail = (acc?.email || '').trim().toLowerCase();
      const ownerEmail = (item.owners?.[0]?.emailAddress || '').trim();
      const ownerLower = ownerEmail.toLowerCase();
      if (ownerLower && targetEmail && ownerLower !== targetEmail && !seenEmails.has(ownerLower)) {
        extraOwnerEmails.add(ownerLower);
      }
    }

    for (const extraEmail of extraOwnerEmails) {
      const norm = extraEmail.trim().toLowerCase();
      if (!norm || seenEmails.has(norm)) continue;
      seenEmails.add(norm);
      const connected = Boolean(resolveTokenForExactEmail(norm));
      steps.push({
        key: `email:${norm}`,
        label: norm.split('@')[0] || norm,
        email: norm,
        roleLabel: 'Właściciel wykrytych plików',
        connected,
      });
    }

    return steps;
  }, [accounts, unifiedFiles, reconcileState.missingEmails, driveTokensVersion]);

  const resolveTargetsForFolder = (
    folderId: string,
    accountId?: string,
    accountName?: string,
    existingTargets?: SplitFolderMember[]
  ): SplitFolderMember[] => {
    const out: SplitFolderMember[] = [];
    const seen = new Set<string>();
    const pushMember = (m: SplitFolderMember) => {
      if (!m.folderId || seen.has(m.folderId)) return;
      seen.add(m.folderId);
      const acc = accountsRef.current.find((a) => a.id === m.accountId);
      out.push({
        accountId: m.accountId || acc?.id || '',
        folderId: m.folderId,
        accountName: m.accountName || acc?.name,
        accountEmail: m.accountEmail || acc?.email,
      });
    };

    const matchIds = new Set<string>();
    if (folderId) matchIds.add(folderId);
    for (const t of existingTargets || []) {
      if (t.folderId) matchIds.add(t.folderId);
    }

    for (const grp of splitFoldersRef.current) {
      if (grp.members.some((m) => matchIds.has(m.folderId))) {
        for (const m of grp.members) pushMember(m);
      }
    }
    for (const t of existingTargets || []) {
      pushMember(t);
    }
    if (folderId) {
      pushMember({
        accountId: accountId || '',
        folderId,
        accountName,
      });
    }
    return out;
  };

  const linkSplitFolderTargets = async (
    folderName: string,
    pathLabel: string | undefined,
    newMembers: SplitFolderMember[]
  ) => {
    if (!authUserUid || newMembers.length === 0) return;
    const expanded: SplitFolderMember[] = [];
    const seenIds = new Set<string>();
    const pushM = (m: SplitFolderMember) => {
      if (!m.folderId || seenIds.has(m.folderId)) return;
      seenIds.add(m.folderId);
      const acc = accountsRef.current.find((a) => a.id === m.accountId);
      expanded.push({
        accountId: m.accountId || acc?.id || '',
        folderId: m.folderId,
        ...(m.accountName || acc?.name ? { accountName: m.accountName || acc?.name } : {}),
        ...(m.accountEmail || acc?.email ? { accountEmail: m.accountEmail || acc?.email } : {}),
      });
    };

    const incomingIds = new Set(newMembers.map((m) => m.folderId).filter(Boolean));
    const existingGroup = splitFoldersRef.current.find((grp) =>
      grp.members.some((m) => incomingIds.has(m.folderId))
    );
    if (existingGroup) {
      for (const m of existingGroup.members) pushM(m);
    }
    for (const m of newMembers) pushM(m);

    if (expanded.length < 2) return;

    const group: SplitFolderGroup = {
      id:
        existingGroup?.id ||
        `split-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      name: folderName.trim() || existingGroup?.name || 'Folder',
      ...(pathLabel?.trim()
        ? { pathLabel: pathLabel.trim() }
        : existingGroup?.pathLabel
        ? { pathLabel: existingGroup.pathLabel }
        : {}),
      members: expanded,
      updatedAt: Date.now(),
    };

    setSplitFolders((prev) => {
      const filtered = prev.filter((g) => g.id !== group.id);
      return [group, ...filtered];
    });

    // Update active breadcrumbs if the current/parent breadcrumb belongs to this group
    setUnifiedBreadcrumbs((prev) =>
      prev.map((crumb) => {
        if (
          expanded.some((m) => m.folderId === crumb.id) ||
          crumb.extraTargets?.some((t) => expanded.some((m) => m.folderId === t.folderId))
        ) {
          return { ...crumb, extraTargets: expanded };
        }
        return crumb;
      })
    );

    try {
      await upsertSplitFolderGroupInRtdb(authUserUid, group, rtdbUrl);
    } catch {
      // Best-effort sync; optimistic state preserves view in current session
    }
  };

  const uploadBatchDirectly = (
    batch: ExtractedUploadBatch,
    targetFolderId: string,
    targetLabel: string,
    accountId?: string,
    explicitTokenOverride?: string,
    options?: {
      onUploadedRootItems?: (createdFiles: DriveFile[]) => void;
      onFolderIdMapReady?: (folderIdMap: Map<string, string>) => void;
    }
  ) => {
    if (batch.files.length === 0 && batch.emptyFolders.length === 0) return;

    const CHUNK_SIZE = 2 * 1024 * 1024;
    const accInfo = resolveWriteAccountInfo(accountId);
    const driveOAuthToken = explicitTokenOverride || accInfo.token;
    const summaryLabel = getUploadBatchSummaryLabel(batch);

    if (!driveOAuthToken) {
      setOAuthConnectError(null);
      setPendingOAuthAction({
        accountId: accInfo.account?.id || accountId || '',
        accountName: accInfo.account?.name || targetLabel,
        accountEmail: accInfo.accountEmail,
        requireExactAccount: !accInfo.allowDefaultFallback,
        actionSummary:
          batch.files.length === 1 && batch.rootFolderNames.length === 0
            ? `Wysyłanie pliku: ${batch.files[0].file.name}`
            : `Wysyłanie (${summaryLabel}) do: ${targetLabel}`,
        retry: (newToken) => {
          uploadBatchDirectly(batch, targetFolderId, targetLabel, accountId, newToken, options);
        },
      });
      return;
    }

    const batchTransferId = `up-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

    void (async () => {
      // Collect every unique subfolder path in the batch (from files + emptyFolders)
      const folderPathSet = new Set<string>();
      for (const entry of batch.files) {
        const parts = entry.relativePath.split('/').filter(Boolean);
        for (let i = 1; i < parts.length; i += 1) {
          folderPathSet.add(parts.slice(0, i).join('/'));
        }
      }
      for (const dirPath of batch.emptyFolders) {
        const parts = dirPath.split('/').filter(Boolean);
        for (let i = 1; i <= parts.length; i += 1) {
          folderPathSet.add(parts.slice(0, i).join('/'));
        }
      }
      const uniqueFolderPaths = Array.from(folderPathSet).sort((a, b) => {
        const depthDiff = a.split('/').length - b.split('/').length;
        return depthDiff !== 0 ? depthDiff : a.localeCompare(b);
      });

      setFolderPrepareState(null);
      setTransfers((prev) => [
        ...prev,
        {
          id: batchTransferId,
          fileName: summaryLabel,
          mode: 'upload',
          targetLabel,
          progress: 0,
          status: 'active',
          message:
            batch.trashFolderIdsBeforeCreate && batch.trashFolderIdsBeforeCreate.length > 0
              ? 'Podmienianie istniejącego folderu...'
              : uniqueFolderPaths.length > 0
              ? `Tworzenie struktury folderów (${uniqueFolderPaths.length})...`
              : batch.files.length > 1
              ? `Przesyłanie: 0 / ${batch.files.length} plików...`
              : 'Wysyłanie pliku...',
        },
      ]);

      const promptOAuthRetry = (summary: string) => {
        setTransfers((prev) => prev.filter((t) => t.id !== batchTransferId));
        setOAuthConnectError(null);
        setPendingOAuthAction({
          accountId: accInfo.account?.id || accountId || '',
          accountName: accInfo.account?.name || targetLabel,
          accountEmail: accInfo.accountEmail,
          requireExactAccount: !accInfo.allowDefaultFallback,
          actionSummary: summary,
          retry: (newToken) => {
            uploadBatchDirectly(batch, targetFolderId, targetLabel, accountId, newToken, options);
          },
        });
      };

      if (batch.trashFolderIdsBeforeCreate && batch.trashFolderIdsBeforeCreate.length > 0) {
        for (const oldFolderId of batch.trashFolderIdsBeforeCreate) {
          try {
            const delRes = await authorizedFetch(
              `/api/drive/files/${encodeURIComponent(oldFolderId)}?parentId=${encodeURIComponent(
                targetFolderId
              )}`,
              { method: 'DELETE', driveOAuthToken }
            );
            if (!delRes.ok) {
              const delData = await readJsonSafe<{ error?: string; code?: string }>(
                delRes,
                'Nie udało się podmienić istniejącego folderu.'
              );
              if (delData.code === 'DRIVE_OAUTH_REQUIRED') {
                promptOAuthRetry(`Połącz konto Google, aby podmienić folder w: ${targetLabel}`);
                return;
              }
              throw new Error(delData.error || 'Nie udało się podmienić istniejącego folderu.');
            }
          } catch (err) {
            const msg =
              err instanceof Error && err.message
                ? err.message
                : 'Nie udało się podmienić istniejącego folderu.';
            setTransfers((prev) =>
              prev.map((t) =>
                t.id === batchTransferId ? { ...t, status: 'error', message: msg } : t
              )
            );
            addToast({
              type: 'error',
              title: 'Błąd podmieniania folderu',
              description: msg,
            });
            return;
          }
        }
      }

      const folderIdMap = new Map<string, string>([['', targetFolderId]]);
      const createdRootItems: DriveFile[] = [];

      // Create nested subfolders level-by-level (parents always exist before children)
      if (uniqueFolderPaths.length > 0) {
        const byDepth = new Map<number, string[]>();
        for (const p of uniqueFolderPaths) {
          const d = p.split('/').length;
          const list = byDepth.get(d) || [];
          list.push(p);
          byDepth.set(d, list);
        }
        const depths = Array.from(byDepth.keys()).sort((a, b) => a - b);

        for (const depth of depths) {
          const pathsAtDepth = byDepth.get(depth) || [];
          for (let i = 0; i < pathsAtDepth.length; i += 3) {
            const slice = pathsAtDepth.slice(i, i + 3);
            try {
              await Promise.all(
                slice.map(async (relDirPath) => {
                  const lastSlash = relDirPath.lastIndexOf('/');
                  const parentRel = lastSlash >= 0 ? relDirPath.slice(0, lastSlash) : '';
                  const folderName =
                    lastSlash >= 0 ? relDirPath.slice(lastSlash + 1) : relDirPath;
                  const parentDriveId = folderIdMap.get(parentRel) || targetFolderId;

                  const res = await authorizedFetch('/api/drive/folder', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    driveOAuthToken,
                    body: JSON.stringify({ name: folderName, parentId: parentDriveId }),
                  });
                  const data = await readJsonSafe<{
                    file?: DriveFile;
                    error?: string;
                    code?: string;
                  }>(res, `Nie udało się utworzyć folderu „${folderName}”.`);
                  if (!res.ok) {
                    const err = new Error(
                      data.error || `Nie udało się utworzyć folderu „${folderName}”.`
                    ) as Error & { code?: string };
                    err.code = data.code;
                    throw err;
                  }
                  if (data.file?.id) {
                    folderIdMap.set(relDirPath, data.file.id);
                    if (!relDirPath.includes('/')) {
                      createdRootItems.push({
                        ...data.file,
                        sourceAccountId: accountId || '',
                        sourceAccountName: accInfo.accountName,
                        sourceAccountEmail: accInfo.accountEmail,
                      });
                    }
                  }
                })
              );
            } catch (err) {
              const code =
                err && typeof err === 'object' ? (err as { code?: string }).code : undefined;
              const msg =
                err instanceof Error && err.message
                  ? err.message
                  : 'Nie udało się utworzyć struktury folderów.';
              if (code === 'DRIVE_OAUTH_REQUIRED') {
                promptOAuthRetry(
                  `Połącz konto Google, aby utworzyć foldery w: ${targetLabel}`
                );
                return;
              }
              setTransfers((prev) =>
                prev.map((t) =>
                  t.id === batchTransferId ? { ...t, status: 'error', message: msg } : t
                )
              );
              addToast({
                type: 'error',
                title: 'Błąd tworzenia folderu',
                description: msg,
              });
              return;
            }
          }
        }
      }

      if (options?.onFolderIdMapReady) {
        options.onFolderIdMapReady(folderIdMap);
      }

      const totalFiles = batch.files.length;
      if (totalFiles === 0) {
        setTransfers((prev) => prev.filter((t) => t.id !== batchTransferId));
        addToast({
          type: 'success',
          title: `Wysłano do: ${targetLabel}`,
          description:
            uniqueFolderPaths.length === 1
              ? `Utworzono folder „${uniqueFolderPaths[0]}”`
              : `Utworzono ${uniqueFolderPaths.length} folderów`,
        });
        if (options?.onUploadedRootItems && createdRootItems.length > 0) {
          options.onUploadedRootItems(createdRootItems);
        }
        void fetchUnifiedFiles();
        void refreshSavedFolderStatsQuietly(targetFolderId);
        void refreshAccountsStorage();
        return;
      }

      const perFileLoaded = new Array<number>(totalFiles).fill(0);
      const perFileTotal = batch.files.map((e) => Math.max(1, e.file.size || 0));
      const grandTotalBytes = Math.max(
        1,
        perFileTotal.reduce((sum, val) => sum + val, 0)
      );

      let completedCount = 0;
      let succeededCount = 0;
      let failedCount = 0;
      let lastErrorMsg = '';
      let oauthAborted = false;
      let lastProgressUiAt = 0;

      const updateBatchProgress = (force = false) => {
        const now = Date.now();
        if (!force && now - lastProgressUiAt < 100) return;
        lastProgressUiAt = now;

        let loadedSum = 0;
        for (let idx = 0; idx < totalFiles; idx += 1) {
          loadedSum += perFileLoaded[idx];
        }
        const pct =
          completedCount >= totalFiles
            ? 100
            : Math.min(99, Math.round((loadedSum / grandTotalBytes) * 100));

        const statusMessage =
          totalFiles > 1
            ? `Przesyłanie: ${completedCount} / ${totalFiles} plików...`
            : 'Wysyłanie pliku...';

        setTransfers((prev) =>
          prev.map((t) =>
            t.id === batchTransferId
              ? { ...t, progress: pct, message: statusMessage }
              : t
          )
        );
      };

      const uploadSingleEntry = async (entryIndex: number) => {
        if (oauthAborted) return;
        const entry = batch.files[entryIndex];
        const file = entry.file;
        const lastSlash = entry.relativePath.lastIndexOf('/');
        const parentRel = lastSlash >= 0 ? entry.relativePath.slice(0, lastSlash) : '';
        const entryParentId = folderIdMap.get(parentRel) || targetFolderId;

        try {
          const uploadFileName = entry.relativePath.split('/').pop() || file.name;

          if (isBrowserOnlyDriveMode()) {
            const uploadedDriveFile = await uploadFileDirectlyToGoogleDrive({
              file,
              parentId: entryParentId,
              accessToken: driveOAuthToken,
              fileNameOverride: uploadFileName,
              overwriteFileId: entry.overwriteFileId,
              onProgress: (pct) => {
                perFileLoaded[entryIndex] = Math.round((pct / 100) * perFileTotal[entryIndex]);
                updateBatchProgress(false);
              },
            });
            if (!entry.relativePath.includes('/') && uploadedDriveFile?.id) {
              createdRootItems.push({
                ...uploadedDriveFile,
                sourceAccountId: accountId || '',
                sourceAccountName: accInfo.accountName,
                sourceAccountEmail: accInfo.accountEmail,
              });
            }
            perFileLoaded[entryIndex] = perFileTotal[entryIndex];
            succeededCount += 1;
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
            formData.append('parentId', entryParentId);
            formData.append('name', uploadFileName);
            if (entry.overwriteFileId) {
              formData.append('overwriteFileId', entry.overwriteFileId);
            }
            formData.append('file', file);
            const result = await sendFormUploadWithProgress(
              `/api/drive/upload?parentId=${encodeURIComponent(entryParentId)}`,
              formData,
              token,
              driveOAuthToken,
              (pct) => {
                perFileLoaded[entryIndex] = Math.round((pct / 100) * perFileTotal[entryIndex]);
                updateBatchProgress(false);
              }
            );
            if (result.status >= 200 && result.status < 300) {
              if (!entry.relativePath.includes('/')) {
                try {
                  const parsed = JSON.parse(result.responseText) as { file?: DriveFile };
                  if (parsed.file?.id) {
                    createdRootItems.push({
                      ...parsed.file,
                      sourceAccountId: accountId || '',
                      sourceAccountName: accInfo.accountName,
                      sourceAccountEmail: accInfo.accountEmail,
                    });
                  }
                } catch {
                  // Ignore JSON parse error
                }
              }
              perFileLoaded[entryIndex] = perFileTotal[entryIndex];
              succeededCount += 1;
            } else if (parseErrorCode(result.responseText) === 'DRIVE_OAUTH_REQUIRED') {
              if (!oauthAborted) {
                oauthAborted = true;
                promptOAuthRetry(
                  `Ponowne połączenie wymagane do wysłania (${summaryLabel})`
                );
              }
            } else {
              throw new Error(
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
              parentId: entryParentId,
              name: uploadFileName,
              mimeType: file.type || 'application/octet-stream',
              size: file.size,
              ...(entry.overwriteFileId ? { overwriteFileId: entry.overwriteFileId } : {}),
            }),
          });

          const initText = await initRes.text();
          if (!initRes.ok) {
            if (parseErrorCode(initText) === 'DRIVE_OAUTH_REQUIRED') {
              if (!oauthAborted) {
                oauthAborted = true;
                promptOAuthRetry(
                  `Połącz konto Google, aby wysłać do: ${targetLabel}`
                );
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
            if (oauthAborted) return;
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
              `/api/drive/upload/chunk/${encodeURIComponent(sessionId)}`,
              chunkBlob,
              chunkHeaders,
              (loadedInChunk) => {
                perFileLoaded[entryIndex] = Math.min(file.size, offset + loadedInChunk);
                updateBatchProgress(false);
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

            if (end + 1 >= file.size && !entry.relativePath.includes('/')) {
              try {
                const parsed = JSON.parse(chunkResult.responseText) as { file?: DriveFile };
                if (parsed.file?.id) {
                  createdRootItems.push({
                    ...parsed.file,
                    sourceAccountId: accountId || '',
                    sourceAccountName: accInfo.accountName,
                    sourceAccountEmail: accInfo.accountEmail,
                  });
                }
              } catch {
                // Ignore JSON parse error
              }
            }

            offset = end + 1;
            perFileLoaded[entryIndex] = offset;
            updateBatchProgress(false);
          }

          perFileLoaded[entryIndex] = perFileTotal[entryIndex];
          succeededCount += 1;
        } catch (err) {
          failedCount += 1;
          lastErrorMsg =
            err instanceof Error && err.message
              ? err.message
              : 'Wysyłanie pliku nie powiodło się.';
        } finally {
          completedCount += 1;
          updateBatchProgress(true);
        }
      };

      const concurrency = Math.min(4, totalFiles);
      let cursor = 0;
      await Promise.all(
        Array.from({ length: concurrency }, async () => {
          while (!oauthAborted) {
            const idx = cursor;
            cursor += 1;
            if (idx >= totalFiles) break;
            await uploadSingleEntry(idx);
          }
        })
      );

      if (oauthAborted) return;

      if (succeededCount === 0 && failedCount > 0) {
        setTransfers((prev) =>
          prev.map((t) =>
            t.id === batchTransferId
              ? { ...t, status: 'error', message: lastErrorMsg || 'Wysyłanie nie powiodło się.' }
              : t
          )
        );
        addToast({
          type: 'error',
          title:
            totalFiles === 1
              ? `Błąd wysyłania (${batch.files[0].file.name})`
              : `Błąd wysyłania (${totalFiles} plików)`,
          description: lastErrorMsg || 'Wysyłanie nie powiodło się.',
        });
        return;
      }

      setTransfers((prev) => prev.filter((t) => t.id !== batchTransferId));

      if (failedCount === 0) {
        const desc =
          totalFiles === 1 && batch.rootFolderNames.length === 0
            ? batch.files[0].file.name
            : batch.rootFolderNames.length === 1
            ? `Folder „${batch.rootFolderNames[0]}” — przesłano ${succeededCount} plików`
            : batch.rootFolderNames.length > 1
            ? `${batch.rootFolderNames.length} foldery — przesłano ${succeededCount} plików`
            : `Przesłano ${succeededCount} plików`;
        addToast({
          type: 'success',
          title: `Wysłano do: ${targetLabel}`,
          description: desc,
        });
      } else {
        addToast({
          type: 'info',
          title: `Wysłano częściowo do: ${targetLabel}`,
          description: `Przesłano ${succeededCount} z ${totalFiles} plików (${failedCount} błędów).`,
        });
      }

      if (options?.onUploadedRootItems && createdRootItems.length > 0) {
        options.onUploadedRootItems(createdRootItems);
      }

      void fetchUnifiedFiles();
      void refreshSavedFolderStatsQuietly(targetFolderId);
      void refreshAccountsStorage();
    })();
  };

  const listTargetFolderChildren = async (
    folderId: string,
    driveOAuthToken: string
  ): Promise<DriveFile[]> => {
    const existing: DriveFile[] = [];
    let pageToken: string | null = null;
    let pageCount = 0;
    do {
      const params = new URLSearchParams();
      params.set('folderId', folderId);
      if (pageToken) params.set('pageToken', pageToken);
      const res = await authorizedFetch(`/api/drive/files?${params.toString()}`, {
        driveOAuthToken,
      });
      if (!res.ok) break;
      const data = await readJsonSafe<{ files?: DriveFile[]; nextPageToken?: string | null }>(
        res,
        'Nie udało się sprawdzić zawartości folderu.'
      );
      if (Array.isArray(data.files)) {
        existing.push(...data.files);
      }
      pageToken = data.nextPageToken || null;
      pageCount += 1;
    } while (pageToken && pageCount < 30);
    return existing;
  };

  const prepareUploadAndCheckConflicts = async (
    batch: ExtractedUploadBatch,
    targetFolderId: string,
    targetLabel: string,
    accountId?: string,
    explicitTokenOverride?: string,
    targetCollectionId?: string
  ) => {
    if (batch.files.length === 0 && batch.emptyFolders.length === 0) {
      setFolderPrepareState(null);
      return;
    }

    const accInfo = resolveWriteAccountInfo(accountId);
    const driveOAuthToken = explicitTokenOverride || accInfo.token;
    const summaryLabel = getUploadBatchSummaryLabel(batch);

    if (!driveOAuthToken) {
      setFolderPrepareState(null);
      setOAuthConnectError(null);
      setPendingOAuthAction({
        accountId: accInfo.account?.id || accountId || '',
        accountName: accInfo.account?.name || targetLabel,
        accountEmail: accInfo.accountEmail,
        requireExactAccount: !accInfo.allowDefaultFallback,
        actionSummary: `Wysyłanie (${summaryLabel}) do: ${targetLabel}`,
        retry: (newToken) => {
          void prepareUploadAndCheckConflicts(
            batch,
            targetFolderId,
            targetLabel,
            accountId,
            newToken,
            targetCollectionId
          );
        },
      });
      return;
    }

    setFolderPrepareState({
      active: true,
      label: summaryLabel,
      message: 'Sprawdzanie duplikatów nazw w folderze...',
    });

    try {
      const existingChildren = await listTargetFolderChildren(targetFolderId, driveOAuthToken);
      const existingByLowerName = new Map<string, DriveFile>();
      const existingNamesLower = new Set<string>();

      for (const item of existingChildren) {
        const lower = (item.name || '').trim().toLowerCase();
        if (!lower) continue;
        existingNamesLower.add(lower);
        if (!existingByLowerName.has(lower)) {
          existingByLowerName.set(lower, item);
        }
      }

      const conflicts: UploadConflictItem[] = [];
      const seenConflictKeys = new Set<string>();

      for (const folderName of batch.rootFolderNames) {
        const lower = folderName.trim().toLowerCase();
        if (!lower) continue;
        const match = existingByLowerName.get(lower);
        if (match && !seenConflictKeys.has(`folder:${lower}`)) {
          seenConflictKeys.add(`folder:${lower}`);
          conflicts.push({
            kind: 'folder',
            name: folderName,
            existingId: getEffectiveDriveId(match),
          });
        }
      }

      for (const entry of batch.files) {
        if (entry.relativePath.includes('/')) continue;
        const fileName = entry.relativePath.trim() || entry.file.name;
        const lower = fileName.toLowerCase();
        const match = existingByLowerName.get(lower);
        if (match && !seenConflictKeys.has(`file:${lower}`)) {
          seenConflictKeys.add(`file:${lower}`);
          conflicts.push({
            kind: 'file',
            name: fileName,
            existingId: getEffectiveDriveId(match),
            existingSize: match.size,
          });
        }
      }

      if (conflicts.length > 0) {
        setFolderPrepareState(null);
        setPendingConflict({
          batch,
          targetFolderId,
          targetLabel,
          accountId,
          driveOAuthToken,
          conflicts,
          existingNamesLower,
          existingByLowerName,
          targetCollectionId,
        });
        return;
      }
    } catch {
      // Fall through to upload if folder listing check couldn't complete
    }

    uploadBatchDirectly(batch, targetFolderId, targetLabel, accountId, driveOAuthToken, {
      onUploadedRootItems: targetCollectionId
        ? (created) => {
            void attachIsolatedDriveNodesToSharedCollection(targetCollectionId, created);
          }
        : undefined,
    });
  };

  const handleResolveUploadConflict = (resolution: UploadConflictResolution) => {
    if (!pendingConflict) return;
    const {
      batch,
      targetFolderId,
      targetLabel,
      accountId,
      driveOAuthToken,
      conflicts,
      existingNamesLower,
      existingByLowerName,
      targetCollectionId,
    } = pendingConflict;
    setPendingConflict(null);

    const conflictFolderNames = new Set(
      conflicts.filter((c) => c.kind === 'folder').map((c) => c.name.trim().toLowerCase())
    );
    const conflictFileNames = new Set(
      conflicts.filter((c) => c.kind === 'file').map((c) => c.name.trim().toLowerCase())
    );

    let resolvedBatch: ExtractedUploadBatch = batch;

    if (resolution.action === 'replace') {
      const trashFolderIds = conflicts
        .filter((c) => c.kind === 'folder' && c.existingId)
        .map((c) => c.existingId);

      const nextFiles = batch.files.map((entry) => {
        if (entry.relativePath.includes('/')) return entry;
        const lower = (entry.relativePath.trim() || entry.file.name).toLowerCase();
        const existing = existingByLowerName.get(lower);
        if (
          existing &&
          !isFolder(existing.mimeType, existing.shortcutDetails) &&
          !existing.mimeType?.startsWith('application/vnd.google-apps.')
        ) {
          return { ...entry, overwriteFileId: getEffectiveDriveId(existing) };
        }
        return entry;
      });

      resolvedBatch = {
        ...batch,
        files: nextFiles,
        ...(trashFolderIds.length > 0 ? { trashFolderIdsBeforeCreate: trashFolderIds } : {}),
      };
    } else if (resolution.action === 'rename') {
      const occupied = new Set<string>(existingNamesLower);
      const folderRenameMap = new Map<string, string>();
      const fileRenameMap = new Map<string, string>();

      if (conflicts.length === 1 && resolution.singleCustomName) {
        const single = conflicts[0];
        if (single.kind === 'folder') {
          folderRenameMap.set(single.name.trim().toLowerCase(), resolution.singleCustomName);
        } else {
          fileRenameMap.set(single.name.trim().toLowerCase(), resolution.singleCustomName);
        }
      } else {
        for (const folderName of batch.rootFolderNames) {
          const lower = folderName.trim().toLowerCase();
          if (conflictFolderNames.has(lower) && !folderRenameMap.has(lower)) {
            const unique = suggestUniqueUploadName(folderName, occupied, true);
            occupied.add(unique.toLowerCase());
            folderRenameMap.set(lower, unique);
          }
        }
        for (const entry of batch.files) {
          if (entry.relativePath.includes('/')) continue;
          const fileName = entry.relativePath.trim() || entry.file.name;
          const lower = fileName.toLowerCase();
          if (conflictFileNames.has(lower) && !fileRenameMap.has(lower)) {
            const unique = suggestUniqueUploadName(fileName, occupied, false);
            occupied.add(unique.toLowerCase());
            fileRenameMap.set(lower, unique);
          }
        }
      }

      const nextFiles = batch.files.map((entry) => {
        if (!entry.relativePath.includes('/')) {
          const fileName = entry.relativePath.trim() || entry.file.name;
          const renamed = fileRenameMap.get(fileName.toLowerCase());
          return renamed ? { ...entry, relativePath: renamed } : entry;
        }
        const slashIdx = entry.relativePath.indexOf('/');
        const rootSeg = entry.relativePath.slice(0, slashIdx);
        const renamedRoot = folderRenameMap.get(rootSeg.trim().toLowerCase());
        if (renamedRoot) {
          return {
            ...entry,
            relativePath: `${renamedRoot}${entry.relativePath.slice(slashIdx)}`,
          };
        }
        return entry;
      });

      const nextEmptyFolders = batch.emptyFolders.map((dirPath) => {
        const slashIdx = dirPath.indexOf('/');
        const rootSeg = slashIdx >= 0 ? dirPath.slice(0, slashIdx) : dirPath;
        const renamedRoot = folderRenameMap.get(rootSeg.trim().toLowerCase());
        if (!renamedRoot) return dirPath;
        return slashIdx >= 0 ? `${renamedRoot}${dirPath.slice(slashIdx)}` : renamedRoot;
      });

      const nextRoots = batch.rootFolderNames.map((rootName) => {
        return folderRenameMap.get(rootName.trim().toLowerCase()) || rootName;
      });

      resolvedBatch = {
        ...batch,
        files: nextFiles,
        emptyFolders: nextEmptyFolders,
        rootFolderNames: nextRoots,
      };
    }

    uploadBatchDirectly(resolvedBatch, targetFolderId, targetLabel, accountId, driveOAuthToken, {
      onUploadedRootItems: targetCollectionId
        ? (created) => {
            void attachIsolatedDriveNodesToSharedCollection(targetCollectionId, created);
          }
        : undefined,
    });
  };

  const isConfiguredAccountRootId = (folderId: string): boolean => {
    if (!folderId) return false;
    return accountsRef.current.some((a) => {
      if (extractFolderIdFromInput(a.folderId) === folderId) return true;
      return (a.additionalFolders || []).some(
        (lf) => extractFolderIdFromInput(lf.folderId) === folderId
      );
    });
  };

  const computePathContext = (
    directFolder?: {
      id: string;
      name: string;
      accountId: string;
      splitTargets?: SplitFolderMember[];
    } | null
  ) => {
    const crumbs = unifiedBreadcrumbsRef.current;
    const segs: string[] = [];
    crumbs.forEach((c, idx) => {
      if (idx === 0 && isConfiguredAccountRootId(c.id)) {
        return;
      }
      segs.push(c.name);
    });
    if (directFolder?.id) {
      const lastCrumb = crumbs[crumbs.length - 1];
      if (!lastCrumb || lastCrumb.id !== directFolder.id) {
        if (!isConfiguredAccountRootId(directFolder.id)) {
          segs.push(directFolder.name);
        }
      }
    }

    const rootName =
      unifiedNav === 'home'
        ? 'Strona główna'
        : unifiedNav === 'shared'
        ? 'Udostępnione'
        : unifiedNav === 'saved'
        ? 'Oznaczone gwiazdką'
        : 'Mój dysk';
    const labelParts = [rootName, ...crumbs.map((c) => c.name)];
    if (directFolder?.id) {
      const lastCrumb = crumbs[crumbs.length - 1];
      if (!lastCrumb || lastCrumb.id !== directFolder.id) {
        labelParts.push(directFolder.name);
      }
    }

    return {
      segments: segs,
      pathLabel: labelParts.join(' / '),
    };
  };

  const ensureFolderPathWithAncestors = async (
    accountId: string,
    segments: string[],
    driveOAuthToken: string
  ): Promise<{ targetParentId: string; ancestors: Array<{ id: string; name: string }> }> => {
    const acc = accountsRef.current.find((a) => a.id === accountId);
    let currentParentId = extractFolderIdFromInput(acc?.folderId || '');
    if (!currentParentId) {
      throw new Error(
        `Konto ${acc?.email || acc?.name || accountId} nie ma skonfigurowanego folderu.`
      );
    }

    const ancestors: Array<{ id: string; name: string }> = [];
    for (const rawSeg of segments) {
      const seg = rawSeg.trim();
      if (!seg) continue;
      const children = await listTargetFolderChildren(currentParentId, driveOAuthToken);
      const found = children.find(
        (c) =>
          isFolder(c.mimeType, c.shortcutDetails) &&
          (c.name || '').trim().toLowerCase() === seg.toLowerCase()
      );
      if (found) {
        currentParentId = getEffectiveDriveId(found);
        ancestors.push({ id: currentParentId, name: found.name || seg });
        continue;
      }

      const createRes = await authorizedFetch('/api/drive/folder', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        driveOAuthToken,
        body: JSON.stringify({ name: seg, parentId: currentParentId }),
      });
      const createData = await readJsonSafe<{ file?: DriveFile; error?: string }>(
        createRes,
        `Nie udało się utworzyć folderu „${seg}”.`
      );
      if (!createRes.ok || !createData.file?.id) {
        throw new Error(createData.error || `Nie udało się utworzyć folderu „${seg}”.`);
      }
      currentParentId = createData.file.id;
      ancestors.push({ id: currentParentId, name: createData.file.name || seg });
    }

    return { targetParentId: currentParentId, ancestors };
  };

  const ensureFolderPathOnAccount = async (
    accountId: string,
    segments: string[],
    driveOAuthToken: string,
    existingTargets?: SplitFolderMember[]
  ): Promise<string> => {
    const matchedExisting = (existingTargets || []).find(
      (t) => t.accountId === accountId && t.folderId
    );
    if (matchedExisting?.folderId) {
      return matchedExisting.folderId;
    }

    const { targetParentId } = await ensureFolderPathWithAncestors(
      accountId,
      segments,
      driveOAuthToken
    );
    return targetParentId;
  };

  const runAutoReconcileAcrossAccounts = async () => {
    if (reconcileRunningRef.current) return;
    reconcileRunningRef.current = true;
    const batchId = `reconcile-${Date.now()}`;
    const EXPORTABLE_WORKSPACE_MIMES = new Set([
      'application/vnd.google-apps.document',
      'application/vnd.google-apps.spreadsheet',
      'application/vnd.google-apps.presentation',
      'application/vnd.google-apps.drawing',
    ]);

    try {
      const valid = accountsRef.current.filter((a) => a.folderId.trim().length > 0);
      if (valid.length === 0) return;

      setReconcileState({
        phase: 'scanning',
        scannedFolders: 0,
        foundCount: 0,
        movedCount: 0,
        failedCount: 0,
        skippedCount: 0,
        currentLabel: 'Skanowanie folderów na podłączonych kontach...',
        missingEmails: [],
      });

      interface ReconcileQueueItem {
        file: DriveFile;
        targetAcc: DriveAccountConfig;
        targetToken: string;
        ownerEmail: string;
        ownerToken: string;
        parentId: string;
        segments: string[];
      }

      const missingEmailsSet = new Set<string>();
      const queueMap = new Map<string, ReconcileQueueItem>();
      let scannedFolders = 0;
      let skippedCount = 0;

      for (const acc of valid) {
        const targetEmail = acc.email.trim().toLowerCase();
        const writeInfo = resolveWriteAccountInfo(acc.id);
        const readInfo = resolveAccountInfo(acc.id);
        const scanToken =
          writeInfo.token || readInfo.token || getDefaultDriveOAuthToken()?.accessToken || '';

        if (!targetEmail) {
          if (!writeInfo.token) {
            missingEmailsSet.add(acc.name || acc.id);
          }
          continue;
        }
        if (!scanToken) {
          missingEmailsSet.add(targetEmail);
          continue;
        }

        const rootIds = Array.from(
          new Set(
            [
              extractFolderIdFromInput(acc.folderId),
              ...(acc.additionalFolders || []).map((lf) => extractFolderIdFromInput(lf.folderId)),
            ].filter(Boolean)
          )
        );

        const visitedFolders = new Set<string>();
        const folderQueue: Array<{ folderId: string; segments: string[]; depth: number }> =
          rootIds.map((id) => ({ folderId: id, segments: [], depth: 0 }));

        while (folderQueue.length > 0) {
          const current = folderQueue.shift()!;
          if (!current.folderId || visitedFolders.has(current.folderId) || current.depth > 12) {
            continue;
          }
          visitedFolders.add(current.folderId);
          scannedFolders += 1;
          setReconcileState((prev) => ({
            ...prev,
            scannedFolders,
            currentLabel:
              current.segments.length > 0
                ? `${acc.email}: /${current.segments.join('/')}`
                : `${acc.email}: folder główny`,
          }));

          const children = await listTargetFolderChildren(current.folderId, scanToken);
          for (const child of children) {
            if (!child.id) continue;
            if (isHiddenCollectionStorageFolder(child.name)) continue;

            if (isFolder(child.mimeType, child.shortcutDetails)) {
              const effFolderId = getEffectiveDriveId(child);
              if (effFolderId && !visitedFolders.has(effFolderId)) {
                folderQueue.push({
                  folderId: effFolderId,
                  segments: [...current.segments, child.name || 'Folder'],
                  depth: current.depth + 1,
                });
              }
              continue;
            }

            if (child.mimeType === 'application/vnd.google-apps.shortcut') {
              continue;
            }

            if (
              child.mimeType?.startsWith('application/vnd.google-apps.') &&
              !EXPORTABLE_WORKSPACE_MIMES.has(child.mimeType)
            ) {
              skippedCount += 1;
              continue;
            }

            const ownerEmail = (child.owners?.[0]?.emailAddress || '').trim().toLowerCase();
            if (!ownerEmail || ownerEmail === targetEmail) {
              continue;
            }

            if (!writeInfo.token) {
              missingEmailsSet.add(targetEmail);
            }
            const ownerToken = resolveTokenForExactEmail(ownerEmail);
            if (!ownerToken) {
              missingEmailsSet.add(ownerEmail);
            }

            if (writeInfo.token && ownerToken && !queueMap.has(child.id)) {
              queueMap.set(child.id, {
                file: child,
                targetAcc: acc,
                targetToken: writeInfo.token,
                ownerEmail,
                ownerToken,
                parentId: current.folderId,
                segments: current.segments,
              });
            }
          }
        }
      }

      const missingEmails = Array.from(missingEmailsSet);
      const migrationQueue = Array.from(queueMap.values());

      if (missingEmails.length > 0 && migrationQueue.length === 0) {
        setReconcileState({
          phase: 'error',
          scannedFolders,
          foundCount: 0,
          movedCount: 0,
          failedCount: 0,
          skippedCount,
          missingEmails,
          message: `Zaloguj brakujące konta (${missingEmails.join(', ')}), aby odczytać i przenieść pliki.`,
        });
        setSequentialFixModalOpen(true);
        return;
      }

      if (migrationQueue.length === 0) {
        setReconcileState({
          phase: 'done',
          scannedFolders,
          foundCount: 0,
          movedCount: 0,
          failedCount: 0,
          skippedCount,
          missingEmails,
          message:
            skippedCount > 0
              ? `Wszystkie obsługiwane pliki są już na właściwych kontach (pominięto ${skippedCount} plików systemowych Google).`
              : 'Wszystkie pliki są już zapisane na właściwych kontach.',
        });
        addToast({
          type: 'info',
          title: 'Wszystkie pliki są już na właściwych kontach',
        });
        return;
      }

      setTransfers((prev) => [
        ...prev,
        {
          id: batchId,
          fileName: `${migrationQueue.length} plików`,
          mode: 'move',
          targetLabel: 'Właściwe konta',
          progress: 0,
          status: 'active',
          message: `Porządkowanie 0 / ${migrationQueue.length}...`,
        },
      ]);

      setReconcileState({
        phase: 'moving',
        scannedFolders,
        foundCount: migrationQueue.length,
        movedCount: 0,
        failedCount: 0,
        skippedCount,
        missingEmails,
        currentLabel: migrationQueue[0]?.file.name || '',
      });

      const resolvedDestParentCache = new Map<string, string>();
      const resolveDestParentForTarget = async (item: ReconcileQueueItem): Promise<string> => {
        const cacheKey = `${item.targetAcc.id}:${item.parentId}`;
        const cached = resolvedDestParentCache.get(cacheKey);
        if (cached) return cached;

        const targetRootIds = new Set(
          [
            extractFolderIdFromInput(item.targetAcc.folderId),
            ...(item.targetAcc.additionalFolders || []).map((lf) =>
              extractFolderIdFromInput(lf.folderId)
            ),
          ].filter(Boolean)
        );
        if (targetRootIds.has(item.parentId)) {
          resolvedDestParentCache.set(cacheKey, item.parentId);
          return item.parentId;
        }

        const matchedSplit = splitFoldersRef.current.find((grp) =>
          grp.members.some((m) => m.folderId === item.parentId)
        );
        const existingTargetMember = matchedSplit?.members.find(
          (m) => m.accountId === item.targetAcc.id && m.folderId
        );
        if (existingTargetMember?.folderId) {
          resolvedDestParentCache.set(cacheKey, existingTargetMember.folderId);
          return existingTargetMember.folderId;
        }

        // Check if target account can write directly into the same parent folder
        try {
          const metaRes = await authorizedFetch(
            `/api/drive/meta/${encodeURIComponent(item.parentId)}`,
            { driveOAuthToken: item.targetToken }
          );
          if (metaRes.ok) {
            const metaData = await readJsonSafe<{ file?: DriveFile }>(metaRes, '');
            const targetEmailNorm = item.targetAcc.email.trim().toLowerCase();
            const parentOwnerNorm = (metaData.file?.owners?.[0]?.emailAddress || '')
              .trim()
              .toLowerCase();
            const canAdd =
              metaData.file?.capabilities?.canAddChildren === true ||
              (Boolean(parentOwnerNorm) && parentOwnerNorm === targetEmailNorm);
            if (canAdd) {
              resolvedDestParentCache.set(cacheKey, item.parentId);
              return item.parentId;
            }
          }
        } catch {
          // Fall back to mirroring the folder path on the target account
        }

        const ensured = await ensureFolderPathWithAncestors(
          item.targetAcc.id,
          item.segments,
          item.targetToken
        );
        if (item.segments.length > 0 && ensured.targetParentId !== item.parentId) {
          const folderName = item.segments[item.segments.length - 1];
          const pathLabel = `/${item.segments.join('/')}`;
          await linkSplitFolderTargets(folderName, pathLabel, [
            {
              accountId: item.targetAcc.id,
              folderId: ensured.targetParentId,
              accountName: item.targetAcc.name,
              accountEmail: item.targetAcc.email,
            },
            {
              accountId: item.targetAcc.id,
              folderId: item.parentId,
              accountName: item.targetAcc.name,
              accountEmail: item.targetAcc.email,
            },
          ]);
        }
        resolvedDestParentCache.set(cacheKey, ensured.targetParentId);
        return ensured.targetParentId;
      };

      let movedCount = 0;
      let failedCount = 0;

      for (let i = 0; i < migrationQueue.length; i += 1) {
        const entry = migrationQueue[i];
        const targetDestLabel = entry.targetAcc.email || entry.targetAcc.name;
        const pct = Math.round(((i + 1) / migrationQueue.length) * 100);
        setReconcileState((prev) => ({
          ...prev,
          currentLabel: `${entry.file.name} → ${targetDestLabel}`,
        }));
        setTransfers((prev) =>
          prev.map((t) =>
            t.id === batchId
              ? {
                  ...t,
                  progress: pct,
                  message: `Przenoszenie ${i + 1} / ${migrationQueue.length}: ${entry.file.name}`,
                }
              : t
          )
        );

        try {
          const destParentId = await resolveDestParentForTarget(entry);
          const res = await authorizedFetch('/api/drive/transfer', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            driveOAuthToken: entry.targetToken,
            body: JSON.stringify({
              fileId: entry.file.id,
              sourceParentId: entry.parentId,
              targetParentId: destParentId,
              mode: 'move',
              sameAccount: false,
              permanentDeleteSource: true,
              sourceOAuthToken: entry.ownerToken,
              trackedStarredIds: starredFilesRef.current.map((f) => f.id),
            }),
          });
          const data = await readJsonSafe<{
            file?: DriveFile;
            idMap?: Record<string, DriveFile>;
            moveStatus?: string;
            error?: string;
          }>(
            res,
            'Nie udało się przenieść pliku na docelowe konto.'
          );
          if (!res.ok) {
            throw new Error(data.error || 'Nie udało się przenieść pliku.');
          }
          if (data.moveStatus !== 'copy_only_permission_denied' && (data.file || data.idMap)) {
            const mappings: Array<{ oldId: string; newFile?: DriveFile | null }> = [];
            if (data.idMap) {
              for (const [oldId, newFile] of Object.entries(data.idMap)) {
                mappings.push({ oldId, newFile });
              }
            }
            if (data.file) {
              mappings.push({ oldId: entry.file.id, newFile: data.file });
            }
            await migrateStarredItemsAfterMove(mappings, {
              accountId: entry.targetAcc.id,
              accountName: entry.targetAcc.name,
              accountEmail: entry.targetAcc.email,
            });
          }
          movedCount += 1;
        } catch {
          failedCount += 1;
        }

        setReconcileState((prev) => ({
          ...prev,
          movedCount,
          failedCount,
        }));
      }

      const finalMsg =
        missingEmails.length > 0
          ? `Przeniesiono ${movedCount} plików. Zaloguj jeszcze: ${missingEmails.join(', ')}.`
          : failedCount > 0
          ? `Przeniesiono ${movedCount} plików na właściwe konta (${failedCount} z błędem).`
          : `Gotowe! Przeniesiono ${movedCount} plików na właściwe konta w tych samych folderach.`;

      setReconcileState({
        phase: missingEmails.length > 0 ? 'error' : 'done',
        scannedFolders,
        foundCount: migrationQueue.length,
        movedCount,
        failedCount,
        skippedCount,
        missingEmails,
        message: finalMsg,
      });

      setTransfers((prev) =>
        prev.map((t) =>
          t.id === batchId
            ? {
                ...t,
                progress: 100,
                status: failedCount > 0 && movedCount === 0 ? 'error' : 'completed',
                message: finalMsg,
              }
            : t
        )
      );
      setTimeout(() => dismissTransfer(batchId), 6000);

      addToast({
        type: failedCount > 0 && movedCount === 0 ? 'error' : 'success',
        title: 'Porządkowanie kont zakończone',
        description: finalMsg,
      });

      await fetchUnifiedFiles();
      await refreshAccountsStorage();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Błąd porządkowania kont.';
      setReconcileState((prev) => ({
        ...prev,
        phase: 'error',
        message: msg,
      }));
      addToast({
        type: 'error',
        title: 'Błąd przenoszenia na właściwe konta',
        description: msg,
      });
    } finally {
      reconcileRunningRef.current = false;
    }
  };

  const handleLoginSequentialStep = async (step: SequentialAccountStep) => {
    setSequentialConnectError(null);
    setSequentialConnectingKey(step.key);
    try {
      const entry = await connectDriveAccountOAuth(
        step.accountId || undefined,
        step.email || undefined
      );
      if (step.accountId && entry.email) {
        const matchedAcc = accountsRef.current.find((a) => a.id === step.accountId);
        if (matchedAcc && !matchedAcc.email.trim()) {
          const updatedAccounts = accountsRef.current.map((a) =>
            a.id === matchedAcc.id ? { ...a, email: entry.email } : a
          );
          await persistAccounts(updatedAccounts);
        }
      }

      await Promise.all([
        fetchStatus(),
        fetchUnifiedFiles(),
        refreshAccountsStorage(),
      ]);

      // Check synchronously if all configured accounts & extra owner emails are now connected
      const valid = accountsRef.current.filter((a) => a.folderId.trim().length > 0);
      const allAccountsReady = valid.every((acc) => {
        const effEmail =
          acc.id === step.accountId && !acc.email.trim() && entry.email
            ? entry.email
            : acc.email;
        const matchedAcc = { ...acc, email: effEmail };
        const primaryUserEmailNorm = (authUser?.email || '').trim().toLowerCase();
        const isPrimary =
          (primaryUserEmailNorm && effEmail.trim().toLowerCase() === primaryUserEmailNorm) ||
          valid[0]?.id === matchedAcc.id;
        return Boolean(getStrictDriveOAuthForAccount(matchedAcc.id, matchedAcc.email, isPrimary));
      });
      const allMissingEmailsReady = reconcileState.missingEmails.every((em) =>
        Boolean(resolveTokenForExactEmail(em))
      );

      if (autoRunAfterLoginRef.current && allAccountsReady && allMissingEmailsReady) {
        void runAutoReconcileAcrossAccounts();
      }
    } catch (err) {
      setSequentialConnectError(translateAuthError(err).message);
    } finally {
      setSequentialConnectingKey(null);
    }
  };

  const ensureHiddenCollectionFolderOnAccount = async (
    accountId: string,
    collectionId: string,
    driveOAuthToken: string,
    collectionOverride?: { name?: string; code?: string }
  ): Promise<string> => {
    const cacheKey = `${accountId}:${collectionId}`;
    const cached = hiddenCollectionStorageFolderCacheRef.current.get(cacheKey);
    if (cached) return cached;

    const acc = accountsRef.current.find((a) => a.id === accountId);
    const rootFolderId = extractFolderIdFromInput(acc?.folderId || '');
    if (!rootFolderId) {
      throw new Error(`Konto ${acc?.email || acc?.name || accountId} nie ma skonfigurowanego folderu.`);
    }

    let hiddenRootId = hiddenCollectionRootIdsRef.current.get(accountId) || '';
    if (!hiddenRootId) {
      const rootChildren = await listTargetFolderChildren(rootFolderId, driveOAuthToken);
      const existingRoot = rootChildren.find(
        (c) =>
          isFolder(c.mimeType, c.shortcutDetails) &&
          isHiddenCollectionStorageFolder(c.name)
      );
      if (existingRoot) {
        hiddenRootId = getEffectiveDriveId(existingRoot);
      } else {
        const res = await authorizedFetch('/api/drive/folder', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          driveOAuthToken,
          body: JSON.stringify({
            name: HIDDEN_COLLECTION_STORAGE_FOLDER,
            parentId: rootFolderId,
          }),
        });
        const data = await readJsonSafe<{ file?: DriveFile; error?: string }>(
          res,
          'Nie udało się utworzyć prywatnego folderu na udostępnienia z kodem.'
        );
        if (!res.ok || !data.file?.id) {
          throw new Error(
            data.error || 'Nie udało się utworzyć prywatnego folderu na udostępnienia z kodem.'
          );
        }
        hiddenRootId = data.file.id;
      }
      hiddenCollectionRootIdsRef.current.set(accountId, hiddenRootId);
      isolatedCollectionItemIdsRef.current.add(hiddenRootId);
    }

    const collection = sharedCollectionsRef.current.find((c) => c.id === collectionId);
    const colName = collectionOverride?.name || collection?.name || 'Udostepnienie';
    const colCode = collectionOverride?.code || collection?.code || '';
    const colLabelBase = colName.replace(/[\\/:*?"<>|]/g, '_').trim().slice(0, 64);
    const colSubfolderName = colCode
      ? `${colLabelBase} [${colCode}]`
      : `Folder-${collectionId.slice(0, 12)}`;

    const hiddenChildren = await listTargetFolderChildren(hiddenRootId, driveOAuthToken);
    const matchedSub = hiddenChildren.find(
      (c) =>
        isFolder(c.mimeType, c.shortcutDetails) &&
        ((colCode && (c.name || '').includes(`[${colCode}]`)) ||
          (c.name || '').trim().toLowerCase() === colSubfolderName.toLowerCase())
    );
    let colFolderId = matchedSub ? getEffectiveDriveId(matchedSub) : '';
    if (!colFolderId) {
      const res = await authorizedFetch('/api/drive/folder', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        driveOAuthToken,
        body: JSON.stringify({
          name: colSubfolderName,
          parentId: hiddenRootId,
        }),
      });
      const data = await readJsonSafe<{ file?: DriveFile; error?: string }>(
        res,
        `Nie udało się utworzyć folderu „${colSubfolderName}”.`
      );
      if (!res.ok || !data.file?.id) {
        throw new Error(data.error || `Nie udało się utworzyć folderu „${colSubfolderName}”.`);
      }
      colFolderId = data.file.id;
    }

    hiddenCollectionStorageFolderCacheRef.current.set(cacheKey, colFolderId);
    isolatedCollectionItemIdsRef.current.add(colFolderId);
    return colFolderId;
  };

  const handleUnifiedRequestUpload = (
    input: FileList | File[] | ExtractedUploadBatch,
    directFolder?: {
      id: string;
      name: string;
      accountId: string;
      splitTargets?: SplitFolderMember[];
    }
  ) => {
    const batch = normalizeToUploadBatch(input);
    if (batch.files.length === 0 && batch.emptyFolders.length === 0) {
      setFolderPrepareState(null);
      return;
    }

    const validAccounts = accounts.filter((a) => a.folderId.trim().length > 0);
    if (directFolder?.id && validAccounts.length <= 1) {
      const acc = accounts.find((a) => a.id === directFolder.accountId);
      const accLabel = acc?.email || acc?.name || '';
      const label = accLabel ? `${accLabel} / ${directFolder.name}` : directFolder.name;
      void prepareUploadAndCheckConflicts(batch, directFolder.id, label, directFolder.accountId);
      return;
    }

    setFolderPrepareState(null);
    const activeCrumb = unifiedBreadcrumbs[unifiedBreadcrumbs.length - 1];
    const pathCtx = computePathContext(directFolder);

    const targetFolderInfo = directFolder?.id
      ? {
          folderId: directFolder.id,
          folderName: directFolder.name,
          accountId: directFolder.accountId,
          accountName:
            accounts.find((a) => a.id === directFolder.accountId)?.email ||
            accounts.find((a) => a.id === directFolder.accountId)?.name ||
            'Dysk',
          splitTargets: resolveTargetsForFolder(
            directFolder.id,
            directFolder.accountId,
            undefined,
            directFolder.splitTargets
          ),
        }
      : activeCrumb
      ? {
          folderId: activeCrumb.id,
          folderName: activeCrumb.name,
          accountId: activeCrumb.accountId,
          accountName: activeCrumb.accountName,
          splitTargets: resolveTargetsForFolder(
            activeCrumb.id,
            activeCrumb.accountId,
            activeCrumb.accountName,
            activeCrumb.extraTargets
          ),
        }
      : null;

    setPendingUpload({
      batch,
      files: batch.files.map((e) => e.file),
      currentFolderTarget: targetFolderInfo,
      folderPathSegments: pathCtx.segments,
      folderPathLabel: pathCtx.pathLabel,
      defaultAccountId:
        unifiedAccountFilter !== 'all'
          ? unifiedAccountFilter
          : directFolder?.accountId || activeCrumb?.accountId,
    });
  };

  const executeSplitAssignments = async (
    assignments: SplitUploadAssignment[],
    opts: {
      currentFolderTarget?: {
        folderId: string;
        folderName: string;
        accountId: string;
        accountName: string;
        splitTargets?: SplitFolderMember[];
      } | null;
      folderPathSegments?: string[];
      folderPathLabel?: string;
      linkWithCurrentPath: boolean;
      targetCollectionId?: string;
    }
  ) => {
    if (assignments.length === 0) return;

    // 1. Ensure strict per-account OAuth tokens exist for every assigned account before starting split
    for (const assignment of assignments) {
      const info = resolveWriteAccountInfo(assignment.accountId);
      if (!info.token) {
        setOAuthConnectError(null);
        setPendingOAuthAction({
          accountId: info.account?.id || assignment.accountId,
          accountName: info.accountName,
          accountEmail: info.accountEmail,
          requireExactAccount: !info.allowDefaultFallback,
          actionSummary: `Wysyłanie Split (${getUploadBatchSummaryLabel(
            assignment.batch
          )}) na konto: ${info.accountEmail || info.accountName}`,
          retry: () => {
            void executeSplitAssignments(assignments, opts);
          },
        });
        return;
      }
    }

    const totalFilesCount = assignments.reduce((s, a) => s + a.batch.files.length, 0);
    setFolderPrepareState({
      active: true,
      label: `Split (${totalFilesCount} plików)`,
      message: `Przygotowanie folderów na ${assignments.length} kontach...`,
    });

    try {
      const segments = opts.folderPathSegments || [];
      const existingSplitTargets = opts.currentFolderTarget
        ? resolveTargetsForFolder(
            opts.currentFolderTarget.folderId,
            opts.currentFolderTarget.accountId,
            opts.currentFolderTarget.accountName,
            opts.currentFolderTarget.splitTargets
          )
        : [];

      const resolvedPlans: Array<{
        accountId: string;
        token: string;
        label: string;
        targetFolderId: string;
        batch: ExtractedUploadBatch;
      }> = [];

      for (const assignment of assignments) {
        const info = resolveWriteAccountInfo(assignment.accountId);
        const token = info.token;
        if (!token || !info.account) {
          throw new Error(`Brak autoryzacji dla konta ${info.accountEmail || info.accountName}.`);
        }

        let targetFolderId = extractFolderIdFromInput(info.account.folderId);
        if (opts.targetCollectionId) {
          targetFolderId = await ensureHiddenCollectionFolderOnAccount(
            assignment.accountId,
            opts.targetCollectionId,
            token
          );
        } else if (opts.currentFolderTarget && opts.linkWithCurrentPath) {
          if (
            opts.currentFolderTarget.accountId === assignment.accountId &&
            opts.currentFolderTarget.folderId
          ) {
            targetFolderId = opts.currentFolderTarget.folderId;
          } else {
            targetFolderId = await ensureFolderPathOnAccount(
              assignment.accountId,
              segments,
              token,
              existingSplitTargets
            );
          }
        }

        const accLabel = info.accountEmail || info.accountName;
        const label =
          opts.currentFolderTarget && opts.linkWithCurrentPath
            ? `${accLabel} / ${opts.currentFolderTarget.folderName}`
            : accLabel;

        resolvedPlans.push({
          accountId: assignment.accountId,
          token,
          label,
          targetFolderId,
          batch: assignment.batch,
        });
      }

      // Link current folder across all accounts right away when splitting inside a folder
      if (!opts.targetCollectionId && opts.currentFolderTarget && opts.linkWithCurrentPath) {
        const membersToLink: SplitFolderMember[] = [
          ...existingSplitTargets,
          ...resolvedPlans.map((p) => {
            const acc = accountsRef.current.find((a) => a.id === p.accountId);
            return {
              accountId: p.accountId,
              folderId: p.targetFolderId,
              accountName: acc?.name,
              accountEmail: acc?.email,
            };
          }),
        ];
        await linkSplitFolderTargets(
          opts.currentFolderTarget.folderName,
          opts.folderPathLabel,
          membersToLink
        );
      }

      setFolderPrepareState(null);

      // Shared map for linking newly uploaded subfolders (e.g. dropped "Wesele" across 2 accounts)
      const sharedRelFolders = new Map<string, SplitFolderMember[]>();

      for (const plan of resolvedPlans) {
        const acc = accountsRef.current.find((a) => a.id === plan.accountId);
        uploadBatchDirectly(
          plan.batch,
          plan.targetFolderId,
          plan.label,
          plan.accountId,
          plan.token,
          {
            onUploadedRootItems: opts.targetCollectionId
              ? (created) => {
                  void attachIsolatedDriveNodesToSharedCollection(opts.targetCollectionId!, created);
                }
              : undefined,
            onFolderIdMapReady:
              !opts.targetCollectionId && opts.linkWithCurrentPath
                ? (folderMap) => {
                    for (const [relPath, createdId] of folderMap.entries()) {
                      if (!relPath || !createdId) continue;
                      const list = sharedRelFolders.get(relPath) || [];
                      list.push({
                        accountId: plan.accountId,
                        folderId: createdId,
                        accountName: acc?.name,
                        accountEmail: acc?.email,
                      });
                      sharedRelFolders.set(relPath, list);
                      if (list.length >= 2) {
                        const folderName = relPath.split('/').pop() || relPath;
                        const fullPath = opts.folderPathLabel
                          ? `${opts.folderPathLabel} / ${relPath}`
                          : relPath;
                        void linkSplitFolderTargets(folderName, fullPath, list);
                      }
                    }
                  }
                : undefined,
          }
        );
      }
    } catch (err) {
      setFolderPrepareState(null);
      addToast({
        type: 'error',
        title: 'Błąd podziału wysyłania (Split)',
        description: err instanceof Error ? err.message : 'Nie udało się przygotować folderów.',
      });
    }
  };

  const handleConfirmUploadTarget = (decision: UploadTargetDecision) => {
    if (!pendingUpload) return;
    const {
      batch,
      currentFolderTarget,
      folderPathSegments,
      folderPathLabel,
      targetCollectionId,
    } = pendingUpload;
    setPendingUpload(null);

    if (decision.mode === 'split') {
      void executeSplitAssignments(decision.assignments, {
        currentFolderTarget,
        folderPathSegments,
        folderPathLabel,
        linkWithCurrentPath: decision.linkWithCurrentPath,
        targetCollectionId,
      });
      return;
    }

    const { accountId, targetFolderId, targetLabel, useDirectCurrentFolder, linkWithCurrentPath } =
      decision;
    const accInfo = resolveWriteAccountInfo(accountId);

    const runSingleUpload = async (token: string) => {
      let effectiveTargetId = targetFolderId;
      if (targetCollectionId) {
        try {
          setFolderPrepareState({
            active: true,
            label: getUploadBatchSummaryLabel(batch),
            message: 'Przygotowanie wydzielonego folderu dla udostępnienia z kodem...',
          });
          effectiveTargetId = await ensureHiddenCollectionFolderOnAccount(
            accountId,
            targetCollectionId,
            token
          );
        } catch (err) {
          setFolderPrepareState(null);
          addToast({
            type: 'error',
            title: 'Nie udało się przygotować miejsca na udostępnienie',
            description: err instanceof Error ? err.message : 'Błąd Google Drive.',
          });
          return;
        }
      } else if (!useDirectCurrentFolder && linkWithCurrentPath && currentFolderTarget) {
        try {
          setFolderPrepareState({
            active: true,
            label: currentFolderTarget.folderName,
            message: 'Tworzenie pasującej ścieżki folderu...',
          });
          const existingTargets = resolveTargetsForFolder(
            currentFolderTarget.folderId,
            currentFolderTarget.accountId,
            currentFolderTarget.accountName,
            currentFolderTarget.splitTargets
          );
          effectiveTargetId = await ensureFolderPathOnAccount(
            accountId,
            folderPathSegments || [currentFolderTarget.folderName],
            token,
            existingTargets
          );
          await linkSplitFolderTargets(currentFolderTarget.folderName, folderPathLabel, [
            ...existingTargets,
            {
              accountId,
              folderId: effectiveTargetId,
              accountName: accInfo.accountName,
              accountEmail: accInfo.accountEmail,
            },
          ]);
        } catch (err) {
          setFolderPrepareState(null);
          addToast({
            type: 'error',
            title: 'Nie udało się połączyć ścieżki folderu',
            description: err instanceof Error ? err.message : 'Błąd Google Drive.',
          });
          return;
        }
      }

      void prepareUploadAndCheckConflicts(
        batch,
        effectiveTargetId,
        targetLabel,
        accountId,
        token,
        targetCollectionId
      );
    };

    if (accInfo.token) {
      void runSingleUpload(accInfo.token);
      return;
    }

    // If this specific account has not been connected yet, prompt user to pick its Google account
    setOAuthConnectError(null);
    setPendingOAuthAction({
      accountId: accInfo.account?.id || accountId,
      accountName: accInfo.accountName,
      accountEmail: accInfo.accountEmail,
      requireExactAccount: !accInfo.allowDefaultFallback,
      actionSummary: `Wysyłanie (${getUploadBatchSummaryLabel(batch)}) do: ${targetLabel}`,
      retry: (newToken) => {
        void runSingleUpload(newToken);
      },
    });
  };

  const executeBatchTransfer = async (
    itemsToTransfer: DriveFile[],
    opts: {
      targetFolderId: string;
      targetAccountId: string;
      targetLabel: string;
      mode: 'copy' | 'move';
      preservePath?: boolean;
      explicitTokenOverride?: string;
    }
  ) => {
    const activeCrumb = unifiedBreadcrumbsRef.current[unifiedBreadcrumbsRef.current.length - 1];
    const items = itemsToTransfer.filter((item) => {
      if (!item.id) return false;
      const effId = getEffectiveDriveId(item);
      if (opts.preservePath) {
        if (isConfiguredAccountRootId(effId)) return false;
        if (
          opts.mode === 'move' &&
          item.sourceAccountId === opts.targetAccountId &&
          (!item.splitTargets || item.splitTargets.length <= 1)
        ) {
          return false;
        }
        return true;
      }
      if (item.id === opts.targetFolderId || effId === opts.targetFolderId) return false;
      if (opts.mode === 'move' && item.parents?.includes(opts.targetFolderId)) return false;
      return true;
    });

    if (items.length === 0) {
      addToast({
        type: 'info',
        title: opts.preservePath
          ? 'Elementy znajdują się już na wybranym koncie'
          : 'Elementy znajdują się już w wybranym folderze',
      });
      return;
    }

    const targetAccInfo = resolveWriteAccountInfo(opts.targetAccountId);
    const targetToken = opts.explicitTokenOverride || targetAccInfo.token;

    if (!targetToken) {
      setOAuthConnectError(null);
      setPendingOAuthAction({
        accountId: targetAccInfo.account?.id || opts.targetAccountId || '',
        accountName: targetAccInfo.account?.name || opts.targetLabel,
        accountEmail: targetAccInfo.accountEmail,
        requireExactAccount: !targetAccInfo.allowDefaultFallback,
        actionSummary: `${opts.mode === 'move' ? 'Przenoszenie' : 'Kopiowanie'} ${
          items.length === 1 ? `„${items[0].name}”` : `${items.length} elementów`
        } do: ${opts.targetLabel}`,
        retry: (newToken) => {
          void executeBatchTransfer(itemsToTransfer, {
            ...opts,
            explicitTokenOverride: newToken,
          });
        },
      });
      return;
    }

    const batchId = `tr-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const summaryLabel =
      items.length === 1 ? items[0].name : `${items.length} elementów`;

    setTransfers((prev) => [
      ...prev,
      {
        id: batchId,
        fileName: summaryLabel,
        mode: opts.mode,
        targetLabel: opts.targetLabel,
        progress: items.length === 1 ? -1 : 0,
        status: 'active',
        message: opts.preservePath
          ? 'Przygotowywanie ścieżki na koncie docelowym...'
          : items.length === 1
          ? opts.mode === 'move'
            ? `Przenoszenie do: ${opts.targetLabel}...`
            : `Kopiowanie do: ${opts.targetLabel}...`
          : `${opts.mode === 'move' ? 'Przenoszenie' : 'Kopiowanie'}: 0 / ${items.length}...`,
      },
    ]);

    const resolvedParentPromiseCache = new Map<string, Promise<string>>();

    const linkAncestorsForPreservedPath = async (
      segments: string[],
      sourceAncestors: Array<{ id: string; name: string }>,
      targetAncestors: Array<{ id: string; name: string }>,
      sourceAccountId: string
    ) => {
      if (
        segments.length === 0 ||
        !sourceAccountId ||
        sourceAccountId === opts.targetAccountId ||
        sourceAncestors.length !== segments.length ||
        targetAncestors.length !== segments.length
      ) {
        return;
      }
      const sourceAcc = accountsRef.current.find((a) => a.id === sourceAccountId);
      let runningPath = '';
      for (let i = 0; i < segments.length; i += 1) {
        const segName = segments[i];
        runningPath = runningPath ? `${runningPath}/${segName}` : `/${segName}`;
        const srcAnc = sourceAncestors[i];
        const dstAnc = targetAncestors[i];
        if (srcAnc?.id && dstAnc?.id && srcAnc.id !== dstAnc.id) {
          await linkSplitFolderTargets(segName, runningPath, [
            {
              accountId: sourceAccountId,
              folderId: srcAnc.id,
              accountName: sourceAcc?.name,
              accountEmail: sourceAcc?.email,
            },
            {
              accountId: opts.targetAccountId,
              folderId: dstAnc.id,
              accountName: targetAccInfo.account?.name,
              accountEmail: targetAccInfo.accountEmail,
            },
          ]);
        }
      }
    };

    const resolveTargetParentForItem = (
      item: DriveFile,
      sourceAccountId: string,
      sourceParentId: string
    ): Promise<string> => {
      if (!opts.preservePath || !opts.targetAccountId) {
        return Promise.resolve(opts.targetFolderId);
      }

      const itemIsFolder = isFolder(item.mimeType, item.shortcutDetails);

      if (!itemIsFolder) {
        if (!sourceParentId || isConfiguredAccountRootId(sourceParentId)) {
          return Promise.resolve(opts.targetFolderId);
        }

        // Fast path: if file sits inside active breadcrumb and already has a linked target on targetAccountId
        if (
          activeCrumb &&
          (activeCrumb.id === sourceParentId ||
            activeCrumb.extraTargets?.some((t) => t.folderId === sourceParentId))
        ) {
          const matchedTarget = activeCrumb.extraTargets?.find(
            (t) => t.accountId === opts.targetAccountId
          )?.folderId;
          if (matchedTarget) {
            return Promise.resolve(matchedTarget);
          }
        }

        const cacheKey = `file:${sourceAccountId}:${sourceParentId}`;
        const existingPromise = resolvedParentPromiseCache.get(cacheKey);
        if (existingPromise) return existingPromise;

        const promise = (async () => {
          const parentMeta = await resolveFolderPathDetails({
            id: sourceParentId,
            name: activeCrumb?.name || 'Folder',
            mimeType: FOLDER_MIME,
            sourceAccountId,
          });
          const fullSegments = [
            ...parentMeta.parentSegments,
            ...(parentMeta.folderName ? [parentMeta.folderName] : []),
          ];
          const fullSourceAncestors = [
            ...parentMeta.ancestors,
            ...(parentMeta.folderName ? [{ id: sourceParentId, name: parentMeta.folderName }] : []),
          ];
          if (fullSegments.length === 0) {
            return opts.targetFolderId;
          }
          const ensured = await ensureFolderPathWithAncestors(
            opts.targetAccountId,
            fullSegments,
            targetToken
          );
          await linkAncestorsForPreservedPath(
            fullSegments,
            fullSourceAncestors,
            ensured.ancestors,
            sourceAccountId
          );
          return ensured.targetParentId;
        })();

        resolvedParentPromiseCache.set(cacheKey, promise);
        return promise;
      }

      const effFolderId = getEffectiveDriveId(item);
      const cacheKey = `folder:${sourceAccountId}:${sourceParentId || effFolderId}`;
      const existingPromise = resolvedParentPromiseCache.get(cacheKey);
      if (existingPromise) return existingPromise;

      const promise = (async () => {
        const details = await resolveFolderPathDetails(item);
        if (details.parentSegments.length === 0) {
          return opts.targetFolderId;
        }
        const ensured = await ensureFolderPathWithAncestors(
          opts.targetAccountId,
          details.parentSegments,
          targetToken
        );
        await linkAncestorsForPreservedPath(
          details.parentSegments,
          details.ancestors,
          ensured.ancestors,
          sourceAccountId
        );
        return ensured.targetParentId;
      })();

      resolvedParentPromiseCache.set(cacheKey, promise);
      return promise;
    };

    let completed = 0;
    let succeeded = 0;
    let failed = 0;
    let copyOnlyPermissionDenied = 0;
    let lastError = '';
    let oauthTriggered = false;
    const touchedTargetFolderIds = new Set<string>([opts.targetFolderId]);

    const runSingleTransfer = async (item: DriveFile) => {
      if (oauthTriggered) return;
      const itemIsFolder = isFolder(item.mimeType, item.shortcutDetails);
      const effId = getEffectiveDriveId(item);
      const defaultSourceAccountId = item.sourceAccountId || activeCrumb?.accountId || '';

      try {
        // If moving a split folder via "Przenieś na konto", consolidate every non-target split member
        const memberUnits: Array<{
          fileId: string;
          sourceAccountId: string;
          sourceParentId: string;
        }> = [];
        if (
          opts.preservePath &&
          opts.mode === 'move' &&
          itemIsFolder &&
          item.splitTargets &&
          item.splitTargets.length > 0
        ) {
          const seenMemberIds = new Set<string>();
          for (const m of item.splitTargets) {
            if (!m.folderId || m.accountId === opts.targetAccountId || seenMemberIds.has(m.folderId)) {
              continue;
            }
            seenMemberIds.add(m.folderId);
            const matchedParent = activeCrumb?.extraTargets?.find(
              (t) => t.accountId === m.accountId
            )?.folderId;
            memberUnits.push({
              fileId: m.folderId,
              sourceAccountId: m.accountId,
              sourceParentId:
                item.parents?.[0] ||
                matchedParent ||
                activeCrumb?.id ||
                resolveAccountInfo(m.accountId).account?.folderId ||
                '',
            });
          }
        }
        if (memberUnits.length === 0) {
          const matchedSplitParent = activeCrumb?.extraTargets?.find(
            (t) => t.accountId === defaultSourceAccountId
          )?.folderId;
          const fallbackParentId =
            item.parents?.[0] ||
            matchedSplitParent ||
            activeCrumb?.id ||
            resolveAccountInfo(defaultSourceAccountId).account?.folderId ||
            '';
          memberUnits.push({
            fileId: effId,
            sourceAccountId: defaultSourceAccountId,
            sourceParentId: fallbackParentId,
          });
        }

        const primaryUnit = memberUnits[0];
        const effectiveTargetParentId = await resolveTargetParentForItem(
          item,
          primaryUnit.sourceAccountId,
          primaryUnit.sourceParentId
        );
        touchedTargetFolderIds.add(effectiveTargetParentId);

        if (items.length === 1) {
          setTransfers((prev) =>
            prev.map((t) =>
              t.id === batchId
                ? {
                    ...t,
                    message:
                      opts.mode === 'move'
                        ? `Przenoszenie do: ${opts.targetLabel}...`
                        : `Kopiowanie do: ${opts.targetLabel}...`,
                  }
                : t
            )
          );
        }

        let lastCreatedFolder: DriveFile | null = null;
        const movedFolderIds: string[] = [];

        for (const unit of memberUnits) {
          if (oauthTriggered) return;
          const sourceAccInfo = resolveAccountInfo(unit.sourceAccountId);
          const sourceToken = sourceAccInfo.explicitToken || sourceAccInfo.token || '';
          const sourceEmailNorm = (
            sourceAccInfo.explicitEmail ||
            sourceAccInfo.accountEmail ||
            ''
          )
            .trim()
            .toLowerCase();
          const targetEmailNorm = (
            targetAccInfo.tokenEmail ||
            targetAccInfo.accountEmail ||
            ''
          )
            .trim()
            .toLowerCase();
          const sameAccount =
            Boolean(
              unit.sourceAccountId &&
                opts.targetAccountId &&
                unit.sourceAccountId === opts.targetAccountId
            ) ||
            Boolean(
              (!unit.sourceAccountId || !opts.targetAccountId) &&
                sourceToken &&
                targetToken &&
                sourceToken === targetToken &&
                (!sourceEmailNorm || !targetEmailNorm || sourceEmailNorm === targetEmailNorm)
            );

          const res = await authorizedFetch('/api/drive/transfer', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            driveOAuthToken: targetToken,
            body: JSON.stringify({
              fileId: unit.fileId,
              sourceParentId: unit.sourceParentId,
              targetParentId: effectiveTargetParentId,
              mode: opts.mode,
              mergeExisting: Boolean(opts.preservePath && itemIsFolder),
              sourceOAuthToken: sourceToken || undefined,
              sameAccount,
              trackedStarredIds: starredFilesRef.current.map((f) => f.id),
            }),
          });

          const data = await readJsonSafe<{
            file?: DriveFile;
            idMap?: Record<string, DriveFile>;
            moveStatus?: 'copied' | 'deleted' | 'trashed' | 'unlinked' | 'copy_only_permission_denied';
            error?: string;
            code?: string;
          }>(res, 'Transfer nie powiódł się.');

          if (!res.ok) {
            if (data.code === 'DRIVE_OAUTH_REQUIRED' && !oauthTriggered) {
              oauthTriggered = true;
              setTransfers((prev) => prev.filter((t) => t.id !== batchId));
              setOAuthConnectError(null);
              setPendingOAuthAction({
                accountId: targetAccInfo.account?.id || opts.targetAccountId || '',
                accountName: targetAccInfo.account?.name || opts.targetLabel,
                accountEmail: targetAccInfo.accountEmail,
                requireExactAccount: !targetAccInfo.allowDefaultFallback,
                actionSummary: `Połącz konto Google, aby zapisać w: ${opts.targetLabel}`,
                retry: (newToken) => {
                  void executeBatchTransfer(itemsToTransfer, {
                    ...opts,
                    explicitTokenOverride: newToken,
                  });
                },
              });
              return;
            }
            throw new Error(data.error || 'Transfer nie powiódł się.');
          }

          if (data.file) lastCreatedFolder = data.file;
          if (opts.mode === 'move' && data.moveStatus === 'copy_only_permission_denied') {
            copyOnlyPermissionDenied += 1;
          } else if (opts.mode === 'move') {
            if (itemIsFolder) movedFolderIds.push(unit.fileId);
            const mappings: Array<{ oldId: string; newFile?: DriveFile | null }> = [];
            if (data.idMap) {
              for (const [oldId, newFile] of Object.entries(data.idMap)) {
                mappings.push({ oldId, newFile });
              }
            }
            if (data.file) {
              mappings.push({ oldId: unit.fileId, newFile: data.file });
              mappings.push({ oldId: item.id, newFile: data.file });
            }
            await migrateStarredItemsAfterMove(mappings, {
              accountId: opts.targetAccountId,
              accountName: targetAccInfo.account?.name,
              accountEmail: targetAccInfo.accountEmail,
            });
          }
        }

        // Keep splitFolders & savedFolders synchronized if a folder moved accounts
        if (opts.preservePath && opts.mode === 'move' && itemIsFolder && authUserUid && movedFolderIds.length > 0) {
          const movedSet = new Set(movedFolderIds);
          for (const grp of splitFoldersRef.current) {
            if (!grp.members.some((m) => movedSet.has(m.folderId))) continue;
            const remaining = grp.members.filter((m) => !movedSet.has(m.folderId));
            if (lastCreatedFolder?.id && !remaining.some((m) => m.folderId === lastCreatedFolder!.id)) {
              remaining.push({
                accountId: opts.targetAccountId,
                folderId: lastCreatedFolder.id,
                accountName: targetAccInfo.account?.name,
                accountEmail: targetAccInfo.accountEmail,
              });
            }
            if (remaining.length < 2) {
              setSplitFolders((prev) => prev.filter((g) => g.id !== grp.id));
              void removeSplitFolderGroupFromRtdb(authUserUid, grp.id, rtdbUrl).catch(() => {});
            } else {
              const updatedGrp = { ...grp, members: remaining, updatedAt: Date.now() };
              setSplitFolders((prev) => prev.map((g) => (g.id === grp.id ? updatedGrp : g)));
              void upsertSplitFolderGroupInRtdb(authUserUid, updatedGrp, rtdbUrl).catch(() => {});
            }
          }

          if (lastCreatedFolder?.id) {
            const oldSaved = savedFoldersRef.current.find(
              (f) => f.id === effId || movedFolderIds.includes(f.id)
            );
            if (oldSaved) {
              void removeFolderFromRtdb(authUserUid, oldSaved.id, rtdbUrl).catch(() => {});
              void calculateAndSaveFolderToRtdb(
                lastCreatedFolder.id,
                lastCreatedFolder.name || item.name,
                effectiveTargetParentId,
                oldSaved.pathLabel || `/${item.name}`,
                opts.targetAccountId,
                true
              );
            }
          }
        }

        succeeded += 1;
      } catch (err) {
        failed += 1;
        lastError =
          err instanceof Error && err.message
            ? err.message
            : 'Transfer między kontami nie powiódł się.';
      } finally {
        completed += 1;
        if (!oauthTriggered && items.length > 1) {
          const pct = Math.min(99, Math.round((completed / items.length) * 100));
          setTransfers((prev) =>
            prev.map((t) =>
              t.id === batchId
                ? {
                    ...t,
                    progress: pct,
                    message: `${opts.mode === 'move' ? 'Przenoszenie' : 'Kopiowanie'}: ${completed} / ${items.length}...`,
                  }
                : t
            )
          );
        }
      }
    };

    const concurrency = Math.min(3, items.length);
    let cursor = 0;
    await Promise.all(
      Array.from({ length: concurrency }, async () => {
        while (!oauthTriggered) {
          const idx = cursor;
          cursor += 1;
          if (idx >= items.length) break;
          await runSingleTransfer(items[idx]);
        }
      })
    );

    if (oauthTriggered) return;

    if (succeeded === 0 && failed > 0) {
      setTransfers((prev) =>
        prev.map((t) =>
          t.id === batchId ? { ...t, status: 'error', message: lastError } : t
        )
      );
      addToast({
        type: 'error',
        title: `Błąd ${opts.mode === 'move' ? 'przenoszenia' : 'kopiowania'}`,
        description: lastError,
      });
      return;
    }

    setTransfers((prev) => prev.filter((t) => t.id !== batchId));

    if (failed === 0) {
      if (opts.mode === 'move' && copyOnlyPermissionDenied === succeeded) {
        addToast({
          type: 'info',
          title: `Skopiowano do: ${opts.targetLabel}`,
          description:
            items.length === 1
              ? 'Plik źródłowy pozostał na miejscu (brak uprawnień do usunięcia oryginału).'
              : `Skopiowano ${succeeded} elementów, ale oryginały pozostały z powodu braku uprawnień.`,
        });
      } else {
        addToast({
          type: 'success',
          title: `${opts.mode === 'move' ? 'Przeniesiono' : 'Skopiowano'} na konto: ${opts.targetLabel}`,
          description:
            items.length === 1 ? items[0].name : `Przetworzono ${succeeded} elementów`,
        });
      }
    } else {
      addToast({
        type: 'info',
        title: `Zakończono częściowo (${succeeded} z ${items.length})`,
        description: `${failed} elementów nie udało się przetworzyć.`,
      });
    }

    void fetchUnifiedFiles();
    void refreshAccountsStorage();
    for (const folderId of touchedTargetFolderIds) {
      void refreshSavedFolderStatsQuietly(folderId);
    }
    if (opts.mode === 'move' && activeCrumb?.id) {
      void refreshSavedFolderStatsQuietly(activeCrumb.id);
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

    await executeBatchTransfer([file], {
      targetFolderId: targetAcc.folderId,
      targetAccountId: targetAcc.id,
      targetLabel: targetAcc.email || targetAcc.name,
      mode,
      preservePath: true,
    });
  };

  const handleTransferToSavedFolder = async (
    file: DriveFile,
    targetFolderId: string,
    targetLabel: string,
    mode: 'copy' | 'move'
  ) => {
    const matchedFolder = savedFoldersRef.current.find((f) => f.id === targetFolderId);
    await executeBatchTransfer([file], {
      targetFolderId,
      targetAccountId: matchedFolder?.accountId || '',
      targetLabel,
      mode,
    });
  };

  const resolveFolderPathDetails = useCallback(async (folderFile: DriveFile) => {
    const effId = getEffectiveDriveId(folderFile);
    const activeCrumb = unifiedBreadcrumbsRef.current[unifiedBreadcrumbsRef.current.length - 1];
    const sourceAccId =
      folderFile.sourceAccountId ||
      folderFile.splitTargets?.[0]?.accountId ||
      activeCrumb?.accountId ||
      '';
    const accInfo = resolveAccountInfo(sourceAccId);
    const allRootIds = Array.from(
      new Set(
        accountsRef.current.flatMap((a) => [
          extractFolderIdFromInput(a.folderId),
          ...(a.additionalFolders || []).map((lf) => extractFolderIdFromInput(lf.folderId)),
        ])
      )
    ).filter(Boolean);

    // Fallback path computed from breadcrumbs if folder sits in current breadcrumb
    const crumbs = unifiedBreadcrumbsRef.current;
    const fallbackSegments: string[] = [];
    const fallbackAncestors: Array<{ id: string; name: string }> = [];
    if (
      crumbs.length > 0 &&
      (!folderFile.parents?.length ||
        crumbs[crumbs.length - 1]?.id === folderFile.parents?.[0] ||
        crumbs[crumbs.length - 1]?.extraTargets?.some((t) =>
          folderFile.parents?.includes(t.folderId)
        ))
    ) {
      crumbs.forEach((c, idx) => {
        if (idx === 0 && isConfiguredAccountRootId(c.id)) return;
        fallbackSegments.push(c.name);
        fallbackAncestors.push({ id: c.id, name: c.name });
      });
    }

    try {
      const qs = allRootIds.length > 0 ? `?rootIds=${encodeURIComponent(allRootIds.join(','))}` : '';
      const res = await authorizedFetch(`/api/drive/folder-path/${encodeURIComponent(effId)}${qs}`, {
        driveOAuthToken: accInfo.token,
      });
      if (res.ok) {
        const data = await readJsonSafe<{
          folderName?: string;
          parentSegments?: string[];
          ancestors?: Array<{ id: string; name: string }>;
          displayPath?: string;
        }>(res, 'Nie udało się odczytać ścieżki.');
        if (Array.isArray(data.parentSegments)) {
          const resolvedName = data.folderName || folderFile.name;
          return {
            folderName: resolvedName,
            parentSegments: data.parentSegments,
            ancestors: Array.isArray(data.ancestors) ? data.ancestors : [],
            displayPath:
              data.displayPath ||
              `/${[...data.parentSegments, resolvedName].filter(Boolean).join('/')}`,
          };
        }
      }
    } catch {
      // Fall back cleanly to breadcrumb path
    }

    return {
      folderName: folderFile.name,
      parentSegments: fallbackSegments,
      ancestors: fallbackAncestors,
      displayPath: `/${[...fallbackSegments, folderFile.name].filter(Boolean).join('/')}`,
    };
  }, []);

  useEffect(() => {
    if (!infoTarget || !isFolder(infoTarget.mimeType, infoTarget.shortcutDetails)) {
      setInfoFolderPathState(null);
      setInfoTransferBusy(false);
      setInfoTransferError(null);
      return;
    }

    const effId = getEffectiveDriveId(infoTarget);
    setInfoTransferBusy(false);
    setInfoTransferError(null);
    if (isConfiguredAccountRootId(effId) || isolatedCollectionItemIdsRef.current.has(effId)) {
      setInfoFolderPathState(null);
      return;
    }

    let cancelled = false;
    setInfoFolderPathState({
      folderId: effId,
      loading: true,
      parentSegments: [],
      ancestors: [],
      displayPath: `/${infoTarget.name}`,
    });

    void resolveFolderPathDetails(infoTarget).then((details) => {
      if (cancelled) return;
      setInfoFolderPathState({
        folderId: effId,
        loading: false,
        parentSegments: details.parentSegments,
        ancestors: details.ancestors,
        displayPath: details.displayPath,
      });
    });

    return () => {
      cancelled = true;
    };
  }, [infoTarget, resolveFolderPathDetails]);

  const handleChangeFolderAccount = async (
    folderFile: DriveFile,
    targetAccountId: string,
    opts: { permanentDeleteSource: boolean },
    explicitTokenOverride?: string
  ) => {
    const targetAcc = accountsRef.current.find((a) => a.id === targetAccountId);
    if (!targetAcc?.folderId) {
      setInfoTransferError('Wybrane konto nie ma skonfigurowanego folderu głównego.');
      return;
    }

    const targetAccInfo = resolveWriteAccountInfo(targetAccountId);
    const targetToken = explicitTokenOverride || targetAccInfo.token;
    if (!targetToken) {
      setOAuthConnectError(null);
      setPendingOAuthAction({
        accountId: targetAcc.id,
        accountName: targetAcc.name,
        accountEmail: targetAcc.email,
        requireExactAccount: !targetAccInfo.allowDefaultFallback,
        actionSummary: `Przeniesienie folderu „${folderFile.name}” na konto: ${
          targetAcc.email || targetAcc.name
        }`,
        retry: (newToken) => {
          void handleChangeFolderAccount(folderFile, targetAccountId, opts, newToken);
        },
      });
      return;
    }

    const effId = getEffectiveDriveId(folderFile);
    const activeCrumb = unifiedBreadcrumbsRef.current[unifiedBreadcrumbsRef.current.length - 1];
    const sourceMembersRaw: Array<{ accountId: string; folderId: string }> = [];
    const seenMemberIds = new Set<string>();
    const pushSourceMember = (accId: string, fId: string) => {
      if (!fId || seenMemberIds.has(fId)) return;
      if (accId === targetAccountId) return;
      seenMemberIds.add(fId);
      sourceMembersRaw.push({ accountId: accId, folderId: fId });
    };

    if (folderFile.splitTargets && folderFile.splitTargets.length > 0) {
      for (const m of folderFile.splitTargets) {
        pushSourceMember(m.accountId, m.folderId);
      }
    }
    if (seenMemberIds.size === 0) {
      pushSourceMember(
        folderFile.sourceAccountId || activeCrumb?.accountId || '',
        effId
      );
    }

    if (sourceMembersRaw.length === 0) {
      setInfoTransferError('Ten folder znajduje się już na wybranym koncie.');
      return;
    }

    setInfoTransferBusy(true);
    setInfoTransferError(null);
    const migrationId = `mig-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const targetLabel = targetAcc.email?.trim() || targetAcc.name;
    setTransfers((prev) => [
      ...prev,
      {
        id: migrationId,
        fileName: folderFile.name,
        mode: 'move',
        targetLabel,
        progress: -1,
        status: 'active',
        message: `Przygotowywanie ścieżki na koncie ${targetLabel}...`,
      },
    ]);

    try {
      const pathDetails =
        infoFolderPathState &&
        infoFolderPathState.folderId === effId &&
        !infoFolderPathState.loading
          ? infoFolderPathState
          : await resolveFolderPathDetails(folderFile);

      const { targetParentId, ancestors: targetAncestors } =
        await ensureFolderPathWithAncestors(
          targetAccountId,
          pathDetails.parentSegments,
          targetToken
        );

      // Keep shared parent segments unified across accounts if source ancestors exist
      const primarySourceAccId = sourceMembersRaw[0]?.accountId || '';
      const primarySourceAcc = accountsRef.current.find((a) => a.id === primarySourceAccId);
      if (
        pathDetails.parentSegments.length > 0 &&
        pathDetails.ancestors.length === pathDetails.parentSegments.length &&
        targetAncestors.length === pathDetails.parentSegments.length &&
        primarySourceAccId &&
        primarySourceAccId !== targetAccountId
      ) {
        let runningPath = '';
        for (let i = 0; i < pathDetails.parentSegments.length; i += 1) {
          const segName = pathDetails.parentSegments[i];
          runningPath = runningPath ? `${runningPath}/${segName}` : `/${segName}`;
          const srcAnc = pathDetails.ancestors[i];
          const dstAnc = targetAncestors[i];
          if (srcAnc?.id && dstAnc?.id && srcAnc.id !== dstAnc.id) {
            await linkSplitFolderTargets(segName, runningPath, [
              {
                accountId: primarySourceAccId,
                folderId: srcAnc.id,
                accountName: primarySourceAcc?.name,
                accountEmail: primarySourceAcc?.email,
              },
              {
                accountId: targetAccountId,
                folderId: dstAnc.id,
                accountName: targetAcc.name,
                accountEmail: targetAcc.email,
              },
            ]);
          }
        }
      }

      setTransfers((prev) =>
        prev.map((t) =>
          t.id === migrationId
            ? {
                ...t,
                message: `Przenoszenie zawartości (${pathDetails.displayPath})...`,
              }
            : t
        )
      );

      let lastCreatedFolder: DriveFile | null = null;
      let anyCopyOnlyFallback = false;
      let anyDeletedPermanently = false;
      const movedFolderIds: string[] = [];

      for (let i = 0; i < sourceMembersRaw.length; i += 1) {
        const member = sourceMembersRaw[i];
        const sourceAccInfo = resolveAccountInfo(member.accountId);
        const sourceToken = sourceAccInfo.explicitToken || sourceAccInfo.token || '';
        const directParentId =
          pathDetails.ancestors[pathDetails.ancestors.length - 1]?.id ||
          folderFile.parents?.[0] ||
          sourceAccInfo.account?.folderId ||
          '';

        const res = await authorizedFetch('/api/drive/transfer', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          driveOAuthToken: targetToken,
          body: JSON.stringify({
            fileId: member.folderId,
            sourceParentId: directParentId,
            targetParentId,
            mode: 'move',
            mergeExisting: true,
            permanentDeleteSource: opts.permanentDeleteSource,
            sourceOAuthToken: sourceToken || undefined,
            sameAccount: false,
            trackedStarredIds: starredFilesRef.current.map((f) => f.id),
          }),
        });

        const data = await readJsonSafe<{
          file?: DriveFile;
          idMap?: Record<string, DriveFile>;
          moveStatus?: 'copied' | 'deleted' | 'trashed' | 'unlinked' | 'copy_only_permission_denied';
          error?: string;
          code?: string;
        }>(res, 'Nie udało się przenieść folderu na wybrane konto.');

        if (!res.ok) {
          if (data.code === 'DRIVE_OAUTH_REQUIRED') {
            setTransfers((prev) => prev.filter((t) => t.id !== migrationId));
            setInfoTransferBusy(false);
            setOAuthConnectError(null);
            setPendingOAuthAction({
              accountId: targetAcc.id,
              accountName: targetAcc.name,
              accountEmail: targetAcc.email,
              requireExactAccount: !targetAccInfo.allowDefaultFallback,
              actionSummary: `Połącz konto Google, aby zapisać folder w: ${targetLabel}`,
              retry: (newToken) => {
                void handleChangeFolderAccount(folderFile, targetAccountId, opts, newToken);
              },
            });
            return;
          }
          throw new Error(data.error || 'Nie udało się przenieść folderu na wybrane konto.');
        }

        if (data.file) lastCreatedFolder = data.file;
        if (data.moveStatus === 'copy_only_permission_denied') {
          anyCopyOnlyFallback = true;
        } else {
          movedFolderIds.push(member.folderId);
          if (data.moveStatus === 'deleted') anyDeletedPermanently = true;
          const mappings: Array<{ oldId: string; newFile?: DriveFile | null }> = [];
          if (data.idMap) {
            for (const [oldId, newFile] of Object.entries(data.idMap)) {
              mappings.push({ oldId, newFile });
            }
          }
          if (data.file) {
            mappings.push({ oldId: member.folderId, newFile: data.file });
            mappings.push({ oldId: folderFile.id, newFile: data.file });
            mappings.push({ oldId: effId, newFile: data.file });
          }
          await migrateStarredItemsAfterMove(mappings, {
            accountId: targetAccountId,
            accountName: targetAcc.name,
            accountEmail: targetAcc.email,
          });
        }
      }

      // Update / clean up splitFolders groups for the moved folder(s)
      if (authUserUid && movedFolderIds.length > 0) {
        const movedSet = new Set(movedFolderIds);
        for (const grp of splitFoldersRef.current) {
          if (!grp.members.some((m) => movedSet.has(m.folderId))) continue;
          const remaining = grp.members.filter((m) => !movedSet.has(m.folderId));
          if (lastCreatedFolder?.id && !remaining.some((m) => m.folderId === lastCreatedFolder!.id)) {
            remaining.push({
              accountId: targetAccountId,
              folderId: lastCreatedFolder.id,
              accountName: targetAcc.name,
              accountEmail: targetAcc.email,
            });
          }
          if (remaining.length < 2) {
            setSplitFolders((prev) => prev.filter((g) => g.id !== grp.id));
            void removeSplitFolderGroupFromRtdb(authUserUid, grp.id, rtdbUrl).catch(() => {});
          } else {
            const updatedGrp = { ...grp, members: remaining, updatedAt: Date.now() };
            setSplitFolders((prev) => prev.map((g) => (g.id === grp.id ? updatedGrp : g)));
            void upsertSplitFolderGroupInRtdb(authUserUid, updatedGrp, rtdbUrl).catch(() => {});
          }
        }
      }

      // Migrate savedFolder stats if the moved folder was starred/calculated
      if (authUserUid && lastCreatedFolder?.id) {
        const oldSaved = savedFoldersRef.current.find(
          (f) => f.id === effId || movedFolderIds.includes(f.id)
        );
        if (oldSaved) {
          void removeFolderFromRtdb(authUserUid, oldSaved.id, rtdbUrl).catch(() => {});
          void calculateAndSaveFolderToRtdb(
            lastCreatedFolder.id,
            lastCreatedFolder.name || folderFile.name,
            targetParentId,
            pathDetails.displayPath,
            targetAccountId,
            true
          );
        }
      }

      setTransfers((prev) => prev.filter((t) => t.id !== migrationId));
      setInfoTransferBusy(false);
      setInfoTarget(null);

      addToast({
        type: anyCopyOnlyFallback ? 'info' : 'success',
        title: anyCopyOnlyFallback
          ? `Skopiowano folder na konto: ${targetLabel}`
          : `Przeniesiono folder na konto: ${targetLabel}`,
        description: anyCopyOnlyFallback
          ? `Ścieżka ${pathDetails.displayPath} — oryginał pozostał na koncie źródłowym z powodu braku uprawnień do usunięcia.`
          : anyDeletedPermanently
          ? `Ścieżka ${pathDetails.displayPath} (źródło trwale usunięte)`
          : `Ścieżka: ${pathDetails.displayPath}`,
      });

      void fetchUnifiedFiles();
      void refreshAccountsStorage();
    } catch (err) {
      const msg =
        err instanceof Error && err.message
          ? err.message
          : 'Nie udało się zmienić konta przechowywania folderu.';
      setTransfers((prev) =>
        prev.map((t) => (t.id === migrationId ? { ...t, status: 'error', message: msg } : t))
      );
      setInfoTransferBusy(false);
      setInfoTransferError(msg);
    }
  };

  const handleDuplicateItem = async (file: DriveFile, explicitTokenOverride?: string) => {
    const activeCrumb = unifiedBreadcrumbs[unifiedBreadcrumbs.length - 1];
    const targetAccountId = file.sourceAccountId || activeCrumb?.accountId || '';
    const matchedSplitParent = activeCrumb?.extraTargets?.find(
      (t) => t.accountId === targetAccountId
    )?.folderId;
    const parentId =
      file.parents?.[0] ||
      matchedSplitParent ||
      activeCrumb?.id ||
      accounts.find((a) => a.id === targetAccountId)?.folderId ||
      '';
    const accInfo = resolveWriteAccountInfo(targetAccountId);
    const driveOAuthToken = explicitTokenOverride || accInfo.token;

    if (!driveOAuthToken) {
      setOAuthConnectError(null);
      setPendingOAuthAction({
        accountId: accInfo.account?.id || targetAccountId,
        accountName: accInfo.accountName,
        accountEmail: accInfo.accountEmail,
        requireExactAccount: !accInfo.allowDefaultFallback,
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
            requireExactAccount: !accInfo.allowDefaultFallback,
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

  const handleConfirmShare = async (
    recipientEmail: string,
    role: 'reader' | 'writer',
    explicitTokenOverride?: string
  ) => {
    if (!shareTarget || !authUserUid) return;
    setModalBusy(true);
    const activeCrumb = unifiedBreadcrumbs[unifiedBreadcrumbs.length - 1];
    const accountId = shareTarget.sourceAccountId || activeCrumb?.accountId || '';
    const accInfo = resolveAccountInfo(accountId);
    const driveOAuthToken = explicitTokenOverride || accInfo.token;
    const effectiveFileId = getEffectiveDriveId(shareTarget);
    try {
      const shareRes = await authorizedFetch('/api/drive/share', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        driveOAuthToken,
        body: JSON.stringify({
          fileId: effectiveFileId,
          email: recipientEmail,
          role,
          shareType: 'user',
          sourceOAuthToken: driveOAuthToken || undefined,
        }),
      });
      const shareData = (await shareRes.json().catch(() => ({}))) as {
        driveShared?: boolean;
        reason?: string;
        code?: string;
        webViewLink?: string;
      };

      if (shareData.code === 'DRIVE_OAUTH_REQUIRED' && !explicitTokenOverride) {
        setModalBusy(false);
        setOAuthConnectError(null);
        setPendingOAuthAction({
          accountId: accInfo.account?.id || accountId,
          accountName: accInfo.accountName,
          accountEmail: accInfo.accountEmail,
          actionSummary: `Udostępnianie „${shareTarget.name}” dla ${recipientEmail}`,
          retry: (newToken) => {
            void handleConfirmShare(recipientEmail, role, newToken);
          },
        });
        return;
      }

      const sharedItemForRtdb: DriveFile = shareData.webViewLink
        ? { ...shareTarget, webViewLink: shareData.webViewLink }
        : shareTarget;

      let rtdbWarning = '';
      try {
        await saveShareToRtdb(
          authUserUid,
          authUserEmail || 'Użytkownik',
          authUser?.displayName || '',
          recipientEmail,
          role,
          sharedItemForRtdb,
          rtdbUrl
        );
      } catch (rtdbErr) {
        rtdbWarning =
          rtdbErr instanceof Error ? rtdbErr.message : 'Błąd zapisu w Firebase RTDB.';
        if (!shareData.driveShared) {
          throw rtdbErr;
        }
      }

      if (shareData.driveShared) {
        addToast({
          type: 'success',
          title: `Udostępniono dla: ${recipientEmail}`,
          description: rtdbWarning
            ? `Nadano dostęp na Dysku Google (${shareTarget.name}), ale nie zapisano w zakładce: ${rtdbWarning}`
            : `Nadano dostęp na Dysku Google i w zakładce „Udostępnione mnie” (${shareTarget.name}).`,
        });
      } else {
        addToast({
          type: 'info',
          title: `Zapisano udostępnienie dla: ${recipientEmail}`,
          description: shareData.reason
            ? `Dodano w zakładce „Udostępnione mnie”, ale Dysk Google zwrócił: ${shareData.reason}`
            : `Element „${shareTarget.name}” pojawi się w zakładce „Udostępnione mnie” u odbiorcy.`,
        });
      }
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

  const handleShareAnyoneLink = async (
    role: 'reader' | 'writer',
    explicitTokenOverride?: string
  ) => {
    if (!shareTarget) return;
    setModalBusy(true);
    const activeCrumb = unifiedBreadcrumbs[unifiedBreadcrumbs.length - 1];
    const accountId = shareTarget.sourceAccountId || activeCrumb?.accountId || '';
    const accInfo = resolveAccountInfo(accountId);
    const driveOAuthToken = explicitTokenOverride || accInfo.token;
    const effectiveFileId = getEffectiveDriveId(shareTarget);

    if (!driveOAuthToken) {
      setModalBusy(false);
      setOAuthConnectError(null);
      setPendingOAuthAction({
        accountId: accInfo.account?.id || accountId,
        accountName: accInfo.accountName,
        accountEmail: accInfo.accountEmail,
        actionSummary: `Włączenie udostępniania linkiem dla „${shareTarget.name}”`,
        retry: (newToken) => {
          void handleShareAnyoneLink(role, newToken);
        },
      });
      return;
    }

    try {
      const res = await authorizedFetch('/api/drive/share', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        driveOAuthToken,
        body: JSON.stringify({
          fileId: effectiveFileId,
          role,
          shareType: 'anyone',
          sourceOAuthToken: driveOAuthToken,
        }),
      });
      const data = await readJsonSafe<{
        driveShared?: boolean;
        webViewLink?: string;
        error?: string;
        code?: string;
      }>(res, 'Nie udało się włączyć udostępniania linkiem.');

      if (!res.ok) {
        if (data.code === 'DRIVE_OAUTH_REQUIRED' && !explicitTokenOverride) {
          setModalBusy(false);
          setOAuthConnectError(null);
          setPendingOAuthAction({
            accountId: accInfo.account?.id || accountId,
            accountName: accInfo.accountName,
            accountEmail: accInfo.accountEmail,
            actionSummary: `Połącz konto Google, aby włączyć link dla „${shareTarget.name}”`,
            retry: (newToken) => {
              void handleShareAnyoneLink(role, newToken);
            },
          });
          return;
        }
        throw new Error(data.error || 'Nie udało się włączyć udostępniania linkiem.');
      }

      const linkToCopy =
        data.webViewLink ||
        shareTarget.webViewLink ||
        (isFolder(shareTarget.mimeType, shareTarget.shortcutDetails)
          ? `https://drive.google.com/drive/folders/${effectiveFileId}`
          : `https://drive.google.com/file/d/${effectiveFileId}/view`);

      try {
        await navigator.clipboard?.writeText(linkToCopy);
      } catch {
        // Clipboard blocked; toast still confirms link enabled
      }

      addToast({
        type: 'success',
        title: 'Włączono udostępnianie linkiem i skopiowano link',
        description: shareTarget.name,
      });
      setShareTarget(null);
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Nie udało się włączyć udostępniania linkiem',
        description: err instanceof Error ? err.message : 'Błąd Dysku Google.',
      });
    } finally {
      setModalBusy(false);
    }
  };

  const handleConfirmTextModal = async (
    name: string,
    chosenAccountId?: string,
    explicitTokenOverride?: string
  ) => {
    if (!promptModal) return;
    setModalBusy(true);

    const currentUnifiedCrumb = unifiedBreadcrumbs[unifiedBreadcrumbs.length - 1];
    const validAccounts = accounts.filter((a) => a.folderId.trim().length > 0);
    const acc =
      accounts.find((a) => a.id === chosenAccountId) ||
      (promptModal.mode === 'rename'
        ? accounts.find((a) => a.id === promptModal.targetFile?.sourceAccountId) ||
          accounts.find((a) => a.id === currentUnifiedCrumb?.accountId)
        : accounts.find((a) => a.id === currentUnifiedCrumb?.accountId) ||
          accounts.find((a) => a.id === promptModal.targetFile?.sourceAccountId)) ||
      accounts.find((a) => a.id === unifiedAccountFilter) ||
      validAccounts[0] ||
      null;
    const accountLabel =
      (promptModal.mode === 'rename'
        ? promptModal.targetFile?.sourceAccountName || acc?.name || currentUnifiedCrumb?.accountName
        : chosenAccountId && acc
        ? acc.email || acc.name
        : currentUnifiedCrumb?.accountName || acc?.name || promptModal.targetFile?.sourceAccountName) ||
      'Dysk';
    const driveOAuthToken = resolveAccountInfo(acc?.id).token;
    const writeAccInfo = resolveWriteAccountInfo(acc?.id);
    const effectiveCreateToken = explicitTokenOverride || writeAccInfo.token;

    try {
      if (promptModal.mode === 'create-folder') {
        const matchedCrumbTarget = currentUnifiedCrumb?.extraTargets?.find(
          (t) => t.accountId === acc?.id
        )?.folderId;
        const parentId = matchedCrumbTarget || currentUnifiedCrumb?.id || acc?.folderId || '';
        if (!parentId) {
          throw new Error('Brak wybranego konta lub folderu docelowego.');
        }
        if (!effectiveCreateToken) {
          setModalBusy(false);
          setOAuthConnectError(null);
          setPendingOAuthAction({
            accountId: writeAccInfo.account?.id || acc?.id || '',
            accountName: writeAccInfo.accountName || accountLabel,
            accountEmail: writeAccInfo.accountEmail,
            requireExactAccount: !writeAccInfo.allowDefaultFallback,
            actionSummary: `Tworzenie folderu „${name}” na koncie: ${
              writeAccInfo.accountEmail || accountLabel
            }`,
            retry: (newToken) => {
              void handleConfirmTextModal(name, chosenAccountId || acc?.id, newToken);
            },
          });
          return;
        }

        const res = await authorizedFetch('/api/drive/folder', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          driveOAuthToken: effectiveCreateToken,
          body: JSON.stringify({ name, parentId }),
        });
        const data = await readJsonSafe<{ file?: DriveFile; error?: string; code?: string }>(
          res,
          'Nie udało się utworzyć folderu.'
        );
        if (!res.ok) {
          if (data.code === 'DRIVE_OAUTH_REQUIRED' && !explicitTokenOverride) {
            setModalBusy(false);
            setOAuthConnectError(null);
            setPendingOAuthAction({
              accountId: writeAccInfo.account?.id || acc?.id || '',
              accountName: writeAccInfo.accountName || accountLabel,
              accountEmail: writeAccInfo.accountEmail,
              requireExactAccount: !writeAccInfo.allowDefaultFallback,
              actionSummary: `Połącz konto Google, aby utworzyć folder „${name}” w: ${
                writeAccInfo.accountEmail || accountLabel
              }`,
              retry: (newToken) => {
                void handleConfirmTextModal(name, chosenAccountId || acc?.id, newToken);
              },
            });
            return;
          }
          throw new Error(data.error || 'Nie udało się utworzyć folderu.');
        }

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
        const target = promptModal.targetFile;
        const targetsToRename =
          target.splitTargets && target.splitTargets.length > 1
            ? target.splitTargets
            : [{ accountId: acc?.id || target.sourceAccountId || '', folderId: target.id }];

        let renamedCount = 0;
        let lastRenameError = '';
        for (const t of targetsToRename) {
          const tok = resolveAccountInfo(t.accountId).token || driveOAuthToken;
          const res = await authorizedFetch(
            `/api/drive/files/${encodeURIComponent(t.folderId)}`,
            {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json' },
              driveOAuthToken: tok,
              body: JSON.stringify({ name }),
            }
          );
          const data = await readJsonSafe<{ error?: string }>(
            res,
            'Nie udało się zmienić nazwy.'
          );
          if (!res.ok) {
            lastRenameError = data.error || 'Nie udało się zmienić nazwy.';
          } else {
            renamedCount += 1;
          }
        }
        if (renamedCount === 0) {
          throw new Error(lastRenameError || 'Nie udało się zmienić nazwy.');
        }

        if (authUserUid && isFolder(target.mimeType, target.shortcutDetails)) {
          const matchedGrp = splitFoldersRef.current.find((g) =>
            g.members.some((m) => m.folderId === target.id || m.folderId === getEffectiveDriveId(target))
          );
          if (matchedGrp) {
            void upsertSplitFolderGroupInRtdb(
              authUserUid,
              { ...matchedGrp, name, updatedAt: Date.now() },
              rtdbUrl
            ).catch(() => {});
          }
        }

        if (authUserUid) {
          const effTargetId = getEffectiveDriveId(target);
          const starredMatch = starredFilesRef.current.find(
            (f) => f.id === target.id || f.id === effTargetId
          );
          if (starredMatch) {
            const updatedStarred = { ...starredMatch, name };
            setStarredFiles((prev) =>
              prev.map((f) => (f.id === starredMatch.id ? updatedStarred : f))
            );
            void saveStarredToRtdb(
              authUserUid,
              updatedStarred,
              rtdbUrl,
              starredMatch.starredAt
            ).catch(() => {});
          }
        }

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

      const activeCrumb = unifiedBreadcrumbs[unifiedBreadcrumbs.length - 1];
      for (const file of itemsToDelete) {
        if (file.storageOrigin === 'external' || file.id.startsWith('ext-')) {
          continue;
        }
        const deleteTargets =
          isFolder(file.mimeType, file.shortcutDetails) &&
          file.splitTargets &&
          file.splitTargets.length > 1
            ? file.splitTargets.map((t) => ({
                id: t.folderId,
                accountId: t.accountId,
                parentId: '',
              }))
            : [
                {
                  id: file.id,
                  accountId: file.sourceAccountId || '',
                  parentId:
                    file.parents?.[0] ||
                    activeCrumb?.extraTargets?.find((t) => t.accountId === file.sourceAccountId)
                      ?.folderId ||
                    activeParentId ||
                    accounts.find((a) => a.id === file.sourceAccountId)?.folderId ||
                    '',
                },
              ];

        for (const target of deleteTargets) {
          const driveOAuthToken = resolveAccountInfo(target.accountId).token;
          try {
            const res = await authorizedFetch(
              `/api/drive/files/${encodeURIComponent(target.id)}?parentId=${encodeURIComponent(
                target.parentId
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
            if (authUserUid && savedFoldersRef.current.some((f) => f.id === target.id)) {
              void removeFolderFromRtdb(authUserUid, target.id, rtdbUrl).catch(() => {});
            }
            if (authUserUid && starredFilesRef.current.some((f) => f.id === target.id)) {
              void removeStarredFromRtdb(authUserUid, target.id, rtdbUrl).catch(() => {});
            }
            if (authUserUid) {
              for (const grp of splitFoldersRef.current) {
                if (grp.members.some((m) => m.folderId === target.id)) {
                  const remaining = grp.members.filter((m) => m.folderId !== target.id);
                  if (remaining.length < 2) {
                    void removeSplitFolderGroupFromRtdb(authUserUid, grp.id, rtdbUrl).catch(
                      () => {}
                    );
                  } else {
                    void upsertSplitFolderGroupInRtdb(
                      authUserUid,
                      { ...grp, members: remaining, updatedAt: Date.now() },
                      rtdbUrl
                    ).catch(() => {});
                  }
                }
              }
            }
          } catch (err) {
            lastError = err instanceof Error ? err.message : 'Błąd żądania.';
          }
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
        onAuthSuccess={handleDirectAuthSuccess}
        onOpenFileShare={() => {
          window.history.pushState({}, '', '/fileshare');
          window.dispatchEvent(new PopStateEvent('popstate'));
        }}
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

  if (isBiometricLocked) {
    return (
      <FaceIdLockScreen
        uid={authUserUid}
        onUnlock={() => setIsBiometricLocked(false)}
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

  const handleCopyPlainText = (text: string, label: string) => {
    void navigator.clipboard?.writeText(text).then(
      () =>
        addToast({
          type: 'success',
          title: label,
        }),
      () =>
        addToast({
          type: 'error',
          title: 'Nie udało się skopiować do schowka',
        })
    );
  };

  const buildAccountTokenMap = (): Record<string, string> => {
    const tokenMap: Record<string, string> = {};
    for (const acc of accountsRef.current) {
      const tok =
        getExplicitDriveOAuthForAccount(acc.id, acc.email)?.accessToken ||
        getDriveOAuthTokenForAccount(acc.id, acc.email)?.accessToken;
      if (tok) tokenMap[acc.id] = tok;
    }
    return tokenMap;
  };

  const mergeSharedCollectionTrees = (
    existing: SharedCollectionItem[],
    incoming: SharedCollectionItem[]
  ): SharedCollectionItem[] => {
    const out = existing.map((item) => ({ ...item }));
    for (const nextItem of incoming) {
      const nextIsFolder = isFolder(nextItem.mimeType, nextItem.shortcutDetails);
      const nextEffId = getEffectiveDriveId(nextItem);
      const sameIdIdx = out.findIndex((it) => getEffectiveDriveId(it) === nextEffId);
      if (sameIdIdx !== -1) {
        if (nextIsFolder && Array.isArray(nextItem.children)) {
          out[sameIdIdx] = {
            ...out[sameIdIdx],
            children: mergeSharedCollectionTrees(out[sameIdIdx].children || [], nextItem.children),
          };
        }
        continue;
      }
      if (nextIsFolder) {
        const sameNameFolderIdx = out.findIndex(
          (it) =>
            isFolder(it.mimeType, it.shortcutDetails) &&
            it.name.trim().toLowerCase() === nextItem.name.trim().toLowerCase()
        );
        if (sameNameFolderIdx !== -1) {
          out[sameNameFolderIdx] = {
            ...out[sameNameFolderIdx],
            children: mergeSharedCollectionTrees(
              out[sameNameFolderIdx].children || [],
              nextItem.children || []
            ),
          };
          continue;
        }
      }
      out.push(nextItem);
    }
    return out;
  };

  const insertItemsIntoCollectionTree = (
    items: SharedCollectionItem[],
    freshItems: SharedCollectionItem[],
    targetSubfolderId?: string | null
  ): { nextItems: SharedCollectionItem[]; inserted: boolean } => {
    if (!targetSubfolderId) {
      return {
        nextItems: mergeSharedCollectionTrees(items, freshItems),
        inserted: true,
      };
    }
    let inserted = false;
    const walk = (nodes: SharedCollectionItem[]): SharedCollectionItem[] =>
      nodes.map((node) => {
        if (node.id === targetSubfolderId || node.shortcutDetails?.targetId === targetSubfolderId) {
          inserted = true;
          return {
            ...node,
            children: mergeSharedCollectionTrees(node.children || [], freshItems),
          };
        }
        if (Array.isArray(node.children) && node.children.length > 0) {
          return {
            ...node,
            children: walk(node.children),
          };
        }
        return node;
      });

    const nextItems = walk(items);
    if (!inserted) {
      return {
        nextItems: mergeSharedCollectionTrees(items, freshItems),
        inserted: true,
      };
    }
    return { nextItems, inserted };
  };

  const removeItemsFromCollectionTree = (
    items: SharedCollectionItem[],
    targetIdSet: Set<string>
  ): { nextItems: SharedCollectionItem[]; removedNodes: SharedCollectionItem[] } => {
    const removedNodes: SharedCollectionItem[] = [];
    const walk = (nodes: SharedCollectionItem[]): SharedCollectionItem[] => {
      const kept: SharedCollectionItem[] = [];
      for (const node of nodes) {
        const effId = getEffectiveDriveId(node);
        if (targetIdSet.has(node.id) || (effId && targetIdSet.has(effId))) {
          removedNodes.push(node);
          continue;
        }
        if (Array.isArray(node.children) && node.children.length > 0) {
          kept.push({
            ...node,
            children: walk(node.children),
          });
        } else {
          kept.push(node);
        }
      }
      return kept;
    };
    return {
      nextItems: walk(items),
      removedNodes,
    };
  };

  const collectIsolatedDriveNodesForTrash = (
    nodes: SharedCollectionItem[]
  ): Array<{ id: string; accountId?: string }> => {
    const collected: Array<{ id: string; accountId?: string }> = [];
    const walk = (list: SharedCollectionItem[], parentIsolated: boolean) => {
      for (const item of list) {
        const isExt = item.storageOrigin === 'external' || item.id.startsWith('ext-');
        if (isExt) continue;
        const isIso = parentIsolated || item.isolated === true || item.storageOrigin === 'drive-copy';
        if (isIso && item.id) {
          collected.push({
            id: getEffectiveDriveId(item),
            accountId: item.sourceAccountId,
          });
          // Trashing a duplicated Drive folder trashes its contents automatically on Drive
          if (isFolder(item.mimeType, item.shortcutDetails)) {
            continue;
          }
        }
        if (Array.isArray(item.children) && item.children.length > 0) {
          walk(item.children, isIso);
        }
      }
    };
    walk(nodes, false);
    return collected;
  };

  const findCollectionItemsByIds = (
    items: SharedCollectionItem[],
    targetIds: Set<string>
  ): SharedCollectionItem[] => {
    const found: SharedCollectionItem[] = [];
    const seen = new Set<string>();
    const walk = (nodes: SharedCollectionItem[]) => {
      for (const node of nodes) {
        const effId = getEffectiveDriveId(node);
        if (
          (targetIds.has(node.id) || (effId && targetIds.has(effId))) &&
          !seen.has(node.id)
        ) {
          seen.add(node.id);
          found.push(node);
          continue;
        }
        if (Array.isArray(node.children) && node.children.length > 0) {
          walk(node.children);
        }
      }
    };
    walk(items);
    return found;
  };

  const buildCollectionDriveFolderLink = (fileId: string, isDir: boolean) =>
    isDir
      ? `https://drive.google.com/drive/folders/${encodeURIComponent(fileId)}`
      : `https://drive.google.com/file/d/${encodeURIComponent(fileId)}/view`;

  const duplicateDriveItemTreeIntoHiddenFolder = async (
    item: DriveFile,
    targetParentId: string,
    accountId: string,
    driveToken: string,
    collectionMeta: { id: string; name: string; code: string },
    depth = 0
  ): Promise<{
    node: SharedCollectionItem;
    createdIds: string[];
    thumbSeeds: PublicThumbSeedPair[];
  }> => {
    const createdIds: string[] = [];
    const thumbSeeds: PublicThumbSeedPair[] = [];
    const effId = getEffectiveDriveId(item);
    const acc = accountsRef.current.find((a) => a.id === accountId);

    if (item.storageOrigin === 'external' || item.id.startsWith('ext-')) {
      return {
        node: {
          id: item.id,
          name: item.name || 'Plik',
          mimeType: item.mimeType || 'application/octet-stream',
          ...(item.size ? { size: item.size } : {}),
          ...(item.modifiedTime ? { modifiedTime: item.modifiedTime } : {}),
          storageOrigin: 'external',
          addedAt: Date.now(),
        },
        createdIds,
        thumbSeeds,
      };
    }

    const folder = isFolder(item.mimeType, item.shortcutDetails);
    if (!folder) {
      const copyRes = await authorizedFetch('/api/drive/copy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        driveOAuthToken: driveToken,
        body: JSON.stringify({
          fileId: effId,
          parentId: targetParentId,
          name: item.name || 'Plik',
        }),
      });
      const copyData = await readJsonSafe<{ file?: DriveFile; error?: string }>(
        copyRes,
        `Nie udało się zduplikować pliku „${item.name}” do folderu z kodem.`
      );
      if (!copyRes.ok || !copyData.file?.id) {
        throw new Error(
          copyData.error || `Nie udało się zduplikować pliku „${item.name}” do folderu z kodem.`
        );
      }
      const copied = copyData.file;
      createdIds.push(copied.id);
      isolatedCollectionItemIdsRef.current.add(copied.id);

      const resolvedName = copied.name || item.name || 'Plik';
      const resolvedMime = copied.mimeType || item.mimeType || 'application/octet-stream';
      thumbSeeds.push({
        sourceFileId: effId,
        targetItemId: copied.id,
        name: resolvedName,
        mimeType: resolvedMime,
        token: driveToken,
      });

      if (!isBrowserOnlyDriveMode()) {
        await authorizedFetch('/api/drive/share', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          driveOAuthToken: driveToken,
          body: JSON.stringify({
            fileId: copied.id,
            role: 'reader',
            shareType: 'anyone',
            sourceOAuthToken: driveToken,
          }),
        }).catch(() => {});
      }

      return {
        node: {
          id: copied.id,
          name: resolvedName,
          mimeType: resolvedMime,
          ...((copied.size || item.size) ? { size: copied.size || item.size } : {}),
          ...((copied.modifiedTime || item.modifiedTime)
            ? { modifiedTime: copied.modifiedTime || item.modifiedTime }
            : {}),
          ...((copied.thumbnailLink || item.thumbnailLink)
            ? { thumbnailLink: copied.thumbnailLink || item.thumbnailLink }
            : {}),
          webViewLink:
            copied.webViewLink || buildCollectionDriveFolderLink(copied.id, false),
          ...(accountId ? { sourceAccountId: accountId } : {}),
          ...(acc?.name || item.sourceAccountName
            ? { sourceAccountName: acc?.name || item.sourceAccountName }
            : {}),
          ...(acc?.email || item.sourceAccountEmail
            ? { sourceAccountEmail: acc?.email || item.sourceAccountEmail }
            : {}),
          isolated: true,
          storageOrigin: 'drive-copy',
          addedAt: Date.now(),
        },
        createdIds,
        thumbSeeds,
      };
    }

    // Folder: create isolated folder inside .DualDrive-Udostepnione/<Collection> [CODE]
    const createDirRes = await authorizedFetch('/api/drive/folder', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      driveOAuthToken: driveToken,
      body: JSON.stringify({
        name: item.name || 'Folder',
        parentId: targetParentId,
      }),
    });
    const createDirData = await readJsonSafe<{ file?: DriveFile; error?: string }>(
      createDirRes,
      `Nie udało się utworzyć kopii folderu „${item.name}”.`
    );
    if (!createDirRes.ok || !createDirData.file?.id) {
      throw new Error(
        createDirData.error || `Nie udało się utworzyć kopii folderu „${item.name}”.`
      );
    }
    const newFolderId = createDirData.file.id;
    createdIds.push(newFolderId);
    isolatedCollectionItemIdsRef.current.add(newFolderId);

    if (!isBrowserOnlyDriveMode()) {
      await authorizedFetch('/api/drive/share', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        driveOAuthToken: driveToken,
        body: JSON.stringify({
          fileId: newFolderId,
          role: 'reader',
          shareType: 'anyone',
          sourceOAuthToken: driveToken,
        }),
      }).catch(() => {});
    }

    const childrenNodes: SharedCollectionItem[] = [];
    if (depth < 12) {
      const targetsToCrawl = resolveTargetsForFolder(
        effId,
        accountId,
        item.sourceAccountName,
        item.splitTargets
      );
      for (const target of targetsToCrawl) {
        const tAccId = target.accountId || accountId;
        const tToken = resolveWriteAccountInfo(tAccId).token || resolveAccountInfo(tAccId).token;
        if (!tToken) continue;

        let tTargetParentId = newFolderId;
        if (tAccId !== accountId) {
          tTargetParentId = await ensureHiddenCollectionFolderOnAccount(
            tAccId,
            collectionMeta.id,
            tToken,
            collectionMeta
          );
        }
        const sourceChildren = await listTargetFolderChildren(target.folderId, tToken);
        for (const child of sourceChildren) {
          if (
            isolatedCollectionItemIdsRef.current.has(child.id) ||
            isHiddenCollectionStorageFolder(child.name)
          ) {
            continue;
          }
          const subRes = await duplicateDriveItemTreeIntoHiddenFolder(
            {
              ...child,
              sourceAccountId: tAccId,
            },
            tTargetParentId,
            tAccId,
            tToken,
            collectionMeta,
            depth + 1
          );
          childrenNodes.push(subRes.node);
          createdIds.push(...subRes.createdIds);
          thumbSeeds.push(...subRes.thumbSeeds);
        }
      }
    }

    return {
      node: {
        id: newFolderId,
        name: createDirData.file.name || item.name || 'Folder',
        mimeType: FOLDER_MIME,
        modifiedTime: createDirData.file.modifiedTime || item.modifiedTime,
        webViewLink:
          createDirData.file.webViewLink || buildCollectionDriveFolderLink(newFolderId, true),
        ...(accountId ? { sourceAccountId: accountId } : {}),
        ...(acc?.name || item.sourceAccountName
          ? { sourceAccountName: acc?.name || item.sourceAccountName }
          : {}),
        ...(acc?.email || item.sourceAccountEmail
          ? { sourceAccountEmail: acc?.email || item.sourceAccountEmail }
          : {}),
        isolated: true,
        storageOrigin: 'drive-copy',
        addedAt: Date.now(),
        ...(childrenNodes.length > 0 ? { children: childrenNodes } : {}),
      },
      createdIds,
      thumbSeeds,
    };
  };

  const convertDriveFilesToCollectionItems = async (
    itemsToConvert: DriveFile[],
    collectionMeta: { id: string; name: string; code: string },
    tokenOverrideByAccount?: Record<string, string>
  ): Promise<SharedCollectionItem[]> => {
    const out: SharedCollectionItem[] = [];
    const allThumbSeeds: PublicThumbSeedPair[] = [];
    const seen = new Set<string>();
    const validAccs = accountsRef.current.filter((a) => a.folderId.trim().length > 0);
    const defaultAccId = validAccs[0]?.id || '';

    for (const f of itemsToConvert) {
      const effId = getEffectiveDriveId(f);
      if (!effId || seen.has(effId)) continue;
      seen.add(effId);

      if (f.storageOrigin === 'external' || f.id.startsWith('ext-')) {
        out.push({
          id: f.id,
          name: f.name || 'Plik',
          mimeType: f.mimeType || 'application/octet-stream',
          ...(f.size ? { size: f.size } : {}),
          ...(f.modifiedTime ? { modifiedTime: f.modifiedTime } : {}),
          storageOrigin: 'external',
          addedAt: Date.now(),
        });
        continue;
      }

      const accId = f.sourceAccountId || defaultAccId;
      const writeInfo = resolveWriteAccountInfo(accId);
      const readInfo = resolveAccountInfo(accId);
      const driveToken =
        tokenOverrideByAccount?.[accId] || writeInfo.token || readInfo.token;

      if (!driveToken) {
        const missingErr = new Error(
          `Połącz konto ${
            writeInfo.accountEmail || writeInfo.accountName || 'Google Drive'
          }, aby zduplikować pliki do folderu z kodem.`
        ) as Error & { missingAccountId?: string; missingAccountEmail?: string; missingAccountName?: string };
        missingErr.missingAccountId = accId;
        missingErr.missingAccountEmail = writeInfo.accountEmail;
        missingErr.missingAccountName = writeInfo.accountName;
        throw missingErr;
      }

      const containerFolderId = await ensureHiddenCollectionFolderOnAccount(
        accId,
        collectionMeta.id,
        driveToken,
        collectionMeta
      );

      const { node, thumbSeeds } = await duplicateDriveItemTreeIntoHiddenFolder(
        f,
        containerFolderId,
        accId,
        driveToken,
        collectionMeta
      );
      out.push(node);
      allThumbSeeds.push(...thumbSeeds);
    }

    if (allThumbSeeds.length > 0) {
      await seedPublicCollectionThumbsFromSources(collectionMeta.code, allThumbSeeds).catch(
        () => {}
      );
      evictPublicMediaCache(collectionMeta.code);
    }
    return out;
  };

  async function attachIsolatedDriveNodesToSharedCollection(
    collectionId: string,
    itemsToAttach: DriveFile[],
    targetSubfolderId?: string | null
  ) {
    if (!authUserUid || itemsToAttach.length === 0) return;
    const latestTarget = sharedCollectionsRef.current.find((c) => c.id === collectionId);
    if (!latestTarget) return;

    const now = Date.now();
    const nodes: SharedCollectionItem[] = itemsToAttach.map((f) => ({
      id: getEffectiveDriveId(f),
      name: f.name,
      mimeType: f.mimeType || 'application/octet-stream',
      ...(f.size !== undefined ? { size: f.size } : {}),
      ...(f.thumbnailLink ? { thumbnailLink: f.thumbnailLink } : {}),
      ...(f.iconLink ? { iconLink: f.iconLink } : {}),
      ...(f.modifiedTime ? { modifiedTime: f.modifiedTime } : {}),
      ...(f.sourceAccountId ? { sourceAccountId: f.sourceAccountId } : {}),
      ...(f.sourceAccountEmail ? { sourceAccountEmail: f.sourceAccountEmail } : {}),
      ...(f.shortcutDetails ? { shortcutDetails: f.shortcutDetails } : {}),
      isolated: true,
      storageOrigin: 'drive-copy',
      addedAt: now,
    }));

    const { nextItems } = insertItemsIntoCollectionTree(
      latestTarget.items,
      nodes,
      targetSubfolderId
    );
    const updated: SharedCollection = {
      ...latestTarget,
      updatedAt: Date.now(),
      items: nextItems,
    };

    try {
      await saveSharedCollectionToRtdb(authUserUid, updated, rtdbUrl);
      const nextList = sharedCollectionsRef.current.map((c) =>
        c.id === updated.id ? updated : c
      );
      setSharedCollections(nextList);
      await syncSharedCollectionsToServer(nextList, buildAccountTokenMap(), { forceEmpty: true });
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Nie udało się przypisać plików do folderu z kodem',
        description: err instanceof Error ? err.message : 'Błąd zapisu.',
      });
    }
  }

  async function appendItemsToSharedCollection(
    collectionId: string,
    itemsToAdd: DriveFile[],
    targetSubfolderId?: string | null,
    tokenOverrideByAccount?: Record<string, string>
  ) {
    if (!authUserUid || itemsToAdd.length === 0) return;
    const target = sharedCollectionsRef.current.find((c) => c.id === collectionId);
    if (!target) return;

    setFolderPrepareState({
      active: true,
      label: itemsToAdd.length === 1 ? itemsToAdd[0].name : `${itemsToAdd.length} elementów`,
      message: `Kopiowanie do folderu z kodem „${target.name}”...`,
    });

    try {
      const converted = await convertDriveFilesToCollectionItems(
        itemsToAdd,
        { id: target.id, name: target.name, code: target.code },
        tokenOverrideByAccount
      );
      if (converted.length === 0) return;

      const latestTarget =
        sharedCollectionsRef.current.find((c) => c.id === collectionId) || target;
      const { nextItems } = insertItemsIntoCollectionTree(
        latestTarget.items,
        converted,
        targetSubfolderId
      );

      const updated: SharedCollection = {
        ...latestTarget,
        updatedAt: Date.now(),
        items: nextItems,
      };

      await saveSharedCollectionToRtdb(authUserUid, updated, rtdbUrl);
      const nextList = sharedCollectionsRef.current.map((c) =>
        c.id === updated.id ? updated : c
      );
      setSharedCollections(nextList);
      await syncSharedCollectionsToServer(nextList, buildAccountTokenMap(), { forceEmpty: true });
      addToast({
        type: 'success',
        title: `Zduplikowano do „${updated.name}”`,
        description: `Kod dostępu: ${updated.code} · +${converted.length} elem. (oryginały na Dysku pozostały nietknięte)`,
      });
    } catch (err) {
      const typed = err as Error & {
        missingAccountId?: string;
        missingAccountEmail?: string;
        missingAccountName?: string;
      };
      if (typed.missingAccountId !== undefined) {
        setOAuthConnectError(null);
        setPendingOAuthAction({
          accountId: typed.missingAccountId,
          accountName: typed.missingAccountName || 'Konto Google Drive',
          accountEmail: typed.missingAccountEmail,
          requireExactAccount: Boolean(typed.missingAccountEmail),
          actionSummary: `Kopiowanie do folderu z kodem „${target.name}”`,
          retry: (newToken) => {
            void appendItemsToSharedCollection(collectionId, itemsToAdd, targetSubfolderId, {
              ...(tokenOverrideByAccount || {}),
              [typed.missingAccountId!]: newToken,
            });
          },
        });
        return;
      }
      addToast({
        type: 'error',
        title: 'Nie udało się dodać do folderu z kodem',
        description: err instanceof Error ? err.message : 'Błąd kopiowania.',
      });
    } finally {
      setFolderPrepareState(null);
    }
  }

  const handleSaveCollectionForm = async (payload: {
    name: string;
    description: string;
    code: string;
  }) => {
    if (!authUserUid || !collectionFormModal) return;
    setModalBusy(true);
    try {
      const normalizedNewCode = normalizeShareCode(payload.code);
      const formattedNewCode = formatShareCode(normalizedNewCode);
      const duplicateCodeOwner = sharedCollectionsRef.current.find(
        (c) =>
          normalizeShareCode(c.code) === normalizedNewCode &&
          c.id !== collectionFormModal.collection?.id
      );
      if (duplicateCodeOwner) {
        throw new Error(`Kod „${formattedNewCode}” jest już używany przez inny folder.`);
      }

      if (collectionFormModal.mode === 'create') {
        const newColId = `col-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        const initialItems =
          collectionFormModal.preselectedItems && collectionFormModal.preselectedItems.length > 0
            ? await convertDriveFilesToCollectionItems(collectionFormModal.preselectedItems, {
                id: newColId,
                name: payload.name,
                code: formattedNewCode,
              })
            : [];
        const created: SharedCollection = {
          id: newColId,
          code: formattedNewCode,
          name: payload.name,
          ...(payload.description ? { description: payload.description } : {}),
          ownerUid: authUserUid,
          createdAt: Date.now(),
          updatedAt: Date.now(),
          items: initialItems,
        };
        await saveSharedCollectionToRtdb(authUserUid, created, rtdbUrl);
        const nextList = [created, ...sharedCollectionsRef.current.filter((c) => c.id !== created.id)];
        setSharedCollections(nextList);
        await syncSharedCollectionsToServer(nextList, buildAccountTokenMap(), { forceEmpty: true });
        setUnifiedNav('shared');
        setActiveCollectionId(created.id);
        setUnifiedBreadcrumbs([]);
        setCollectionFormModal(null);
        addToast({
          type: 'success',
          title: `Utworzono folder „${created.name}”`,
          description: `Kod dostępu dla strony /shared: ${created.code}`,
        });
      } else if (collectionFormModal.collection) {
        const prev = collectionFormModal.collection;
        const updated: SharedCollection = {
          ...prev,
          name: payload.name,
          description: payload.description || undefined,
          code: formattedNewCode,
          updatedAt: Date.now(),
        };
        await saveSharedCollectionToRtdb(authUserUid, updated, rtdbUrl, prev.code);
        const nextList = sharedCollectionsRef.current.map((c) =>
          c.id === updated.id ? updated : c
        );
        setSharedCollections(nextList);
        await syncSharedCollectionsToServer(nextList, buildAccountTokenMap(), { forceEmpty: true });
        setCollectionFormModal(null);
        addToast({
          type: 'success',
          title: 'Zaktualizowano folder z kodem',
          description: `Aktualny kod: ${updated.code}`,
        });
      }
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Nie udało się zapisać folderu z kodem',
        description: err instanceof Error ? err.message : 'Błąd zapisu.',
      });
    } finally {
      setModalBusy(false);
    }
  };

  const handleRemoveItemsFromCollection = async (collectionId: string, itemIds: string[]) => {
    if (!authUserUid || itemIds.length === 0) return;
    const target = sharedCollectionsRef.current.find((c) => c.id === collectionId);
    if (!target) return;
    const idSet = new Set(itemIds);
    const { nextItems, removedNodes } = removeItemsFromCollectionTree(target.items, idSet);
    if (removedNodes.length === 0) return;

    const updated: SharedCollection = {
      ...target,
      updatedAt: Date.now(),
      items: nextItems,
    };
    try {
      await saveSharedCollectionToRtdb(authUserUid, updated, rtdbUrl);
      void removePublicSharedMediaTreeFromRtdb(updated.code, removedNodes).catch(() => {});
      for (const removed of removedNodes) {
        evictPublicMediaCache(updated.code, removed.id);
      }

      // Best-effort trash ONLY isolated Drive duplicates created for this collection
      const isolatedCopiesToTrash = collectIsolatedDriveNodesForTrash(removedNodes);
      for (const copyTarget of isolatedCopiesToTrash) {
        const tok =
          resolveWriteAccountInfo(copyTarget.accountId).token ||
          resolveAccountInfo(copyTarget.accountId).token;
        if (!tok) continue;
        void authorizedFetch(`/api/drive/files/${encodeURIComponent(copyTarget.id)}`, {
          method: 'DELETE',
          driveOAuthToken: tok,
        }).catch(() => {});
      }

      const nextList = sharedCollectionsRef.current.map((c) =>
        c.id === updated.id ? updated : c
      );
      setSharedCollections(nextList);
      await syncSharedCollectionsToServer(nextList, buildAccountTokenMap(), { forceEmpty: true });
      addToast({
        type: 'info',
        title:
          removedNodes.length === 1
            ? `Usunięto „${removedNodes[0].name}” z folderu „${updated.name}”`
            : `Usunięto ${removedNodes.length} elem. z folderu „${updated.name}”`,
      });
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Nie udało się usunąć z folderu z kodem',
        description: err instanceof Error ? err.message : 'Błąd zapisu.',
      });
    }
  };

  const handleRemoveItemFromCollection = async (collectionId: string, itemId: string) => {
    await handleRemoveItemsFromCollection(collectionId, [itemId]);
  };

  const handleConfirmDeleteCollection = async () => {
    if (!authUserUid || !deleteCollectionTarget) return;
    setModalBusy(true);
    const target = deleteCollectionTarget;
    try {
      await removeSharedCollectionFromRtdb(authUserUid, target.id, target.code, rtdbUrl);
      evictPublicMediaCache(target.code);

      // Best-effort cleanup of hidden isolated Drive storage folder for this collection
      const hiddenCacheSuffix = `:${target.id}`;
      for (const [cacheKey, hiddenSubfolderId] of hiddenCollectionStorageFolderCacheRef.current.entries()) {
        if (!cacheKey.endsWith(hiddenCacheSuffix) || !hiddenSubfolderId) continue;
        const accId = cacheKey.slice(0, cacheKey.length - hiddenCacheSuffix.length);
        const tok = resolveWriteAccountInfo(accId).token || resolveAccountInfo(accId).token;
        if (tok) {
          void authorizedFetch(`/api/drive/files/${encodeURIComponent(hiddenSubfolderId)}`, {
            method: 'DELETE',
            driveOAuthToken: tok,
          }).catch(() => {});
        }
        hiddenCollectionStorageFolderCacheRef.current.delete(cacheKey);
      }
      const isolatedCopies = collectIsolatedDriveNodesForTrash(target.items);
      for (const copyTarget of isolatedCopies) {
        const tok =
          resolveWriteAccountInfo(copyTarget.accountId).token ||
          resolveAccountInfo(copyTarget.accountId).token;
        if (!tok) continue;
        void authorizedFetch(`/api/drive/files/${encodeURIComponent(copyTarget.id)}`, {
          method: 'DELETE',
          driveOAuthToken: tok,
        }).catch(() => {});
      }

      const nextList = sharedCollectionsRef.current.filter((c) => c.id !== target.id);
      setSharedCollections(nextList);
      await syncSharedCollectionsToServer(nextList, buildAccountTokenMap(), { forceEmpty: true });
      if (activeCollectionId === target.id) {
        setActiveCollectionId(null);
      }
      setDeleteCollectionTarget(null);
      addToast({
        type: 'info',
        title: `Usunięto folder z kodem „${target.name}”`,
      });
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Nie udało się usunąć folderu z kodem',
        description: err instanceof Error ? err.message : 'Błąd usuwania.',
      });
    } finally {
      setModalBusy(false);
    }
  };

  const handleUploadToSharedCollection = (
    collectionId: string,
    input: FileList | File[] | ExtractedUploadBatch,
    targetSubfolderId?: string | null
  ) => {
    const batch = normalizeToUploadBatch(input);
    setFolderPrepareState(null);
    if (batch.files.length === 0 && batch.emptyFolders.length === 0) return;
    if (!authUserUid) return;

    const targetCol = sharedCollectionsRef.current.find((c) => c.id === collectionId);
    if (!targetCol) return;

    const validEntries: Array<{ file: File; relativePath: string }> = [];
    const oversizedNames: string[] = [];
    for (const entry of batch.files) {
      if (entry.file.size > MAX_EXTERNAL_SHARED_FILE_BYTES) {
        oversizedNames.push(entry.file.name);
      } else {
        validEntries.push(entry);
      }
    }

    if (oversizedNames.length > 0) {
      addToast({
        type: 'error',
        title: `Przekroczono limit 40 MB (${oversizedNames.length} plik.)`,
        description: `Pominięto zbyt duże pliki: ${oversizedNames.slice(0, 3).join(', ')}`,
      });
    }

    if (validEntries.length === 0 && batch.emptyFolders.length === 0) return;

    const transferId = `ext-up-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const summaryLabel = getUploadBatchSummaryLabel(batch);
    const totalBytes = validEntries.reduce((acc, e) => acc + (e.file.size || 0), 0);

    setTransfers((prev) => [
      ...prev,
      {
        id: transferId,
        fileName: summaryLabel,
        mode: 'upload',
        targetLabel: `Folder z kodem: ${targetCol.name}`,
        progress: 0,
        status: 'active',
        message: 'Zapisywanie bezpośrednio w folderze z kodem (bez Dysku Google)...',
      },
    ]);

    void (async () => {
      try {
        const rootNodes: SharedCollectionItem[] = [];
        const folderCache = new Map<string, SharedCollectionItem>();

        const ensureExternalSubfolder = (segments: string[]): SharedCollectionItem | null => {
          let parentChildren = rootNodes;
          let pathAcc = '';
          let currentFolder: SharedCollectionItem | null = null;
          for (const seg of segments) {
            const cleanSeg = seg.trim();
            if (!cleanSeg) continue;
            pathAcc = pathAcc ? `${pathAcc}/${cleanSeg}` : cleanSeg;
            let existing = folderCache.get(pathAcc);
            if (!existing) {
              existing = {
                id: `ext-dir-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
                name: cleanSeg,
                mimeType: FOLDER_MIME,
                storageOrigin: 'external',
                addedAt: Date.now(),
                children: [],
              };
              folderCache.set(pathAcc, existing);
              parentChildren.push(existing);
            }
            if (!existing.children) existing.children = [];
            parentChildren = existing.children;
            currentFolder = existing;
          }
          return currentFolder;
        };

        for (const folderRel of batch.emptyFolders) {
          const segs = folderRel.split('/').filter(Boolean);
          if (segs.length > 0) {
            ensureExternalSubfolder(segs);
          }
        }

        let uploadedBytesBefore = 0;
        for (let idx = 0; idx < validEntries.length; idx += 1) {
          const entry = validEntries[idx];
          const relParts = (entry.relativePath || entry.file.name).split('/').filter(Boolean);
          const folderParts = relParts.slice(0, -1);
          const fileName = relParts[relParts.length - 1] || entry.file.name || 'Plik';
          const extId = `ext-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 7)}`;

          const savedMeta = await saveExternalFileToPublicRtdb(targetCol.code, entry.file, extId, {
            onProgress: (ratio) => {
              const currentLoaded = uploadedBytesBefore + entry.file.size * ratio;
              const pct =
                totalBytes > 0
                  ? Math.min(99, Math.round((currentLoaded / totalBytes) * 100))
                  : Math.round(((idx + ratio) / Math.max(1, validEntries.length)) * 100);
              setTransfers((prev) =>
                prev.map((t) =>
                  t.id === transferId
                    ? {
                        ...t,
                        progress: pct,
                        message: `${idx + 1}/${validEntries.length}: ${fileName}`,
                      }
                    : t
                )
              );
            },
          });
          uploadedBytesBefore += entry.file.size;

          const fileNode: SharedCollectionItem = {
            id: extId,
            name: fileName,
            mimeType: savedMeta.mimeType,
            size: String(entry.file.size),
            modifiedTime: new Date().toISOString(),
            storageOrigin: 'external',
            ...(savedMeta.chunkCount && savedMeta.chunkCount > 0
              ? { chunkCount: savedMeta.chunkCount }
              : {}),
            addedAt: Date.now(),
          };

          const parentFolder =
            folderParts.length > 0 ? ensureExternalSubfolder(folderParts) : null;
          if (parentFolder) {
            if (!parentFolder.children) parentFolder.children = [];
            parentFolder.children.push(fileNode);
          } else {
            rootNodes.push(fileNode);
          }
        }

        const latestTarget =
          sharedCollectionsRef.current.find((c) => c.id === collectionId) || targetCol;
        const { nextItems } = insertItemsIntoCollectionTree(
          latestTarget.items,
          rootNodes,
          targetSubfolderId
        );

        const updated: SharedCollection = {
          ...latestTarget,
          updatedAt: Date.now(),
          items: nextItems,
        };

        await saveSharedCollectionToRtdb(authUserUid, updated, rtdbUrl);
        const nextList = sharedCollectionsRef.current.map((c) =>
          c.id === updated.id ? updated : c
        );
        setSharedCollections(nextList);
        await syncSharedCollectionsToServer(nextList, buildAccountTokenMap(), { forceEmpty: true });

        setTransfers((prev) => prev.filter((t) => t.id !== transferId));
        addToast({
          type: 'success',
          title: `Dodano do folderu „${updated.name}”`,
          description: `Przechowywane wyłącznie w udostępnionym folderze (bez zapisu na Dysku Google) · ${validEntries.length} plik.`,
        });
      } catch (err) {
        const msg =
          err instanceof Error
            ? err.message
            : 'Nie udało się zapisać plików w folderze z kodem.';
        setTransfers((prev) =>
          prev.map((t) => (t.id === transferId ? { ...t, status: 'error', message: msg } : t))
        );
        addToast({
          type: 'error',
          title: 'Błąd dodawania plików do folderu z kodem',
          description: msg,
        });
      }
    })();
  };

  const handleDownloadZipItems = async (itemsToZip: DriveFile[], zipName: string) => {
    if (itemsToZip.length === 0) return;

    const currentCol =
      unifiedNav === 'shared' && activeCollectionId
        ? sharedCollectionsRef.current.find((c) => c.id === activeCollectionId) || null
        : null;
    const anyExternal = itemsToZip.some(
      (f) => f.storageOrigin === 'external' || f.id.startsWith('ext-') || Boolean(f.sharedCollectionCode)
    );
    const zipCollection =
      currentCol ||
      (itemsToZip[0]?.sharedCollectionCode
        ? sharedCollectionsRef.current.find(
            (c) => normalizeShareCode(c.code) === normalizeShareCode(itemsToZip[0].sharedCollectionCode || '')
          ) || null
        : null);

    const isCollectionZip = Boolean(zipCollection && (currentCol || anyExternal));
    if (isBrowserOnlyDriveMode() && !isCollectionZip) {
      addToast({
        type: 'error',
        title: 'Pobieranie archiwum ZIP wymaga serwera aplikacji',
        description: 'W trybie statycznym bez backendu pakowanie ZIP z Dysku jest niedostępne.',
      });
      return;
    }

    const cleanZipName = (zipName || formatDualDriveZipName()).trim();

    const transferId = `zip-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    setTransfers((prev) => [
      ...prev,
      {
        id: transferId,
        fileName: `${cleanZipName}.zip`,
        mode: 'download',
        targetLabel: `${itemsToZip.length} elem.`,
        progress: -1,
        status: 'active',
        message: 'Pakowanie plików do archiwum ZIP...',
      },
    ]);

    try {
      if (isCollectionZip && zipCollection) {
        const pickedNodes = findCollectionItemsByIds(
          zipCollection.items,
          new Set(itemsToZip.map((it) => it.id))
        );
        const rootNodes: SharedCollectionItem[] =
          pickedNodes.length > 0
            ? pickedNodes
            : itemsToZip.map((it) => ({
                id: it.id,
                name: it.name,
                mimeType: it.mimeType,
                size: it.size,
                sourceAccountId: it.sourceAccountId,
                shortcutDetails: it.shortcutDetails,
                storageOrigin: it.storageOrigin,
                addedAt: Date.now(),
              }));

        const zipBlob = await fetchPublicSharedZipBlob(zipCollection.code, rootNodes, {
          ids: rootNodes.map((n) => n.id),
          zipName: cleanZipName,
          onProgress: ({ loaded, total, pct, message }) => {
            setTransfers((prev) =>
              prev.map((t) =>
                t.id === transferId
                  ? {
                      ...t,
                      progress: pct,
                      message:
                        message ||
                        formatDownloadByteProgress(loaded, total, 'Pakowanie i pobieranie ZIP'),
                    }
                  : t
              )
            );
          },
        });
        saveBlobOnDevice(zipBlob, `${cleanZipName}.zip`);

        setTransfers((prev) => prev.filter((t) => t.id !== transferId));
        addToast({
          type: 'success',
          title: 'Pobrano archiwum ZIP',
          description: `${cleanZipName}.zip`,
        });
        return;
      }

      const tokensByAccountId = buildAccountTokenMap();
      const defaultTok = getDefaultDriveOAuthToken()?.accessToken;
      if (defaultTok) {
        tokensByAccountId['__default__'] = defaultTok;
      }

      const expandedZipItems: Array<{
        id: string;
        name: string;
        mimeType: string;
        sourceAccountId?: string;
        oauthToken?: string;
        shortcutDetails?: { targetId?: string; targetMimeType?: string };
      }> = [];

      for (const f of itemsToZip) {
        const effId = getEffectiveDriveId(f);
        if (isFolder(f.mimeType, f.shortcutDetails)) {
          const targets = resolveTargetsForFolder(
            effId,
            f.sourceAccountId,
            f.sourceAccountName,
            f.splitTargets
          );
          if (targets.length > 1) {
            for (const t of targets) {
              expandedZipItems.push({
                id: t.folderId,
                name: f.name,
                mimeType: 'application/vnd.google-apps.folder',
                sourceAccountId: t.accountId || f.sourceAccountId,
                oauthToken: resolveAccountInfo(t.accountId || f.sourceAccountId).token || undefined,
              });
            }
            continue;
          }
        }
        expandedZipItems.push({
          id: f.id,
          name: f.name,
          mimeType: f.mimeType,
          sourceAccountId: f.sourceAccountId,
          oauthToken: resolveAccountInfo(f.sourceAccountId).token || undefined,
          shortcutDetails: f.shortcutDetails,
        });
      }

      await downloadItemsAsZip({
        items: expandedZipItems,
        zipName: cleanZipName,
        tokensByAccountId,
        onProgress: ({ loaded, total, pct }) => {
          setTransfers((prev) =>
            prev.map((t) =>
              t.id === transferId
                ? {
                    ...t,
                    progress: pct,
                    message: formatDownloadByteProgress(loaded, total, 'Pakowanie i pobieranie ZIP'),
                  }
                : t
            )
          );
        },
      });

      setTransfers((prev) => prev.filter((t) => t.id !== transferId));
      addToast({
        type: 'success',
        title: 'Pobrano archiwum ZIP',
        description: `${cleanZipName}.zip`,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Nie udało się pobrać archiwum ZIP.';
      setTransfers((prev) =>
        prev.map((t) => (t.id === transferId ? { ...t, status: 'error', message: msg } : t))
      );
      addToast({
        type: 'error',
        title: 'Błąd tworzenia archiwum ZIP',
        description: msg,
      });
    }
  };

  const activeCollectionObj = activeCollectionId
    ? sharedCollections.find((c) => c.id === activeCollectionId) || null
    : null;
  const activePreviewPool: DriveFile[] =
    unifiedNav === 'shared' && activeCollectionObj && unifiedBreadcrumbs.length === 0
      ? activeCollectionObj.items.map((it) => ({
          id: it.id,
          name: it.name,
          mimeType: it.mimeType,
          size: it.size,
          modifiedTime: it.modifiedTime,
          thumbnailLink: it.thumbnailLink,
          webViewLink: it.webViewLink,
          sourceAccountId: it.sourceAccountId,
          sourceAccountName: it.sourceAccountName,
          sourceAccountEmail: it.sourceAccountEmail,
          shortcutDetails: it.shortcutDetails,
          ...(it.storageOrigin ? { storageOrigin: it.storageOrigin } : {}),
          sharedCollectionCode: activeCollectionObj.code,
        }))
      : unifiedNav === 'shared' && unifiedBreadcrumbs.length === 0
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
              hiddenItemIds={isolatedCollectionItemIds}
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
          authUid={authUser.uid}
          queuedFileShareItems={queuedFileShareItems}
          onClearQueuedFileShareItems={() => setQueuedFileShareItems([])}
          onSendViaFileShare={(items) => {
            const validFiles = items.filter((f) => !isFolder(f.mimeType, f.shortcutDetails));
            if (validFiles.length === 0) {
              addToast({
                type: 'info',
                title: 'Wybierz pliki do wysłania',
                description: 'Przez FileShare można wysyłać pliki (bez folderów).',
              });
              return;
            }
            setQueuedFileShareItems(
              validFiles.map((f) => ({
                id: f.id,
                name: f.name,
                mimeType: f.mimeType,
                size: f.size,
                sourceAccountId: f.sourceAccountId,
                sharedCollectionCode: f.sharedCollectionCode,
                storageOrigin: f.storageOrigin,
              }))
            );
            setUnifiedNav('fileshare');
            setUnifiedBreadcrumbs([]);
            setActiveCollectionId(null);
            addToast({
              type: 'success',
              title: 'Gotowe do wysłania przez FileShare',
              description: `Kliknij wybrane urządzenie, aby wysłać (${validFiles.length}).`,
            });
          }}
          needsDriveOAuth={
            unifiedNeedsOAuth ||
            ((Boolean(status?.oauthRequired) ||
              (status?.mode === 'browser-oauth' && !hasAnyConnectedDriveToken)) &&
              !hasAnyConnectedDriveToken &&
              accounts.some((a) => a.folderId.trim().length > 0))
          }
          accountErrors={unifiedAccountErrors}
          onConnectDriveOAuth={(requestedAccountId) => {
            const primaryEmailNorm = (authUserEmail || '').trim().toLowerCase();
            const matchedAcc = requestedAccountId
              ? accounts.find((a) => a.id === requestedAccountId) || null
              : null;
            const primaryAcc =
              (primaryEmailNorm
                ? accounts.find((a) => a.email.trim().toLowerCase() === primaryEmailNorm)
                : null) || null;
            const effectiveAcc = matchedAcc || primaryAcc;
            const hintEmail = matchedAcc?.email || authUserEmail || primaryAcc?.email || '';
            void connectDriveAccountOAuth(effectiveAcc?.id || undefined, hintEmail)
              .then((entry) => {
                if (effectiveAcc?.id && !effectiveAcc.email.trim() && entry.email) {
                  const updatedAccounts = accountsRef.current.map((a) =>
                    a.id === effectiveAcc.id ? { ...a, email: entry.email } : a
                  );
                  void persistAccounts(updatedAccounts);
                }
                void fetchStatus();
                void fetchUnifiedFiles();
                void refreshAccountsStorage();
              })
              .catch((err) => {
                const translated = translateAuthError(err);
                setOAuthConnectError(translated);
                setPendingOAuthAction({
                  accountId: effectiveAcc?.id || '',
                  accountName: effectiveAcc?.name || 'Konto główne Google Drive',
                  accountEmail: hintEmail,
                  actionSummary: 'Zaloguj konto główne, aby przeglądać pliki i foldery',
                  requireExactAccount: Boolean(hintEmail),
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
          missingStarredIds={missingStarredIds}
          sharedCollections={sharedCollections}
          hiddenItemIds={isolatedCollectionItemIds}
          splitFolders={splitFolders}
          activeCollectionId={activeCollectionId}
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
            if (nav !== 'shared') {
              setActiveCollectionId(null);
            }
            if (nav === 'saved') {
              void verifyAndHealStarredFiles(true);
            }
          }}
          onSelectCollection={(colId) => {
            setUnifiedNav('shared');
            setActiveCollectionId(colId);
            setUnifiedBreadcrumbs([]);
          }}
          onCreateSharedCollection={(preselectedItems) => {
            setCollectionFormModal({
              mode: 'create',
              preselectedItems,
            });
          }}
          onEditSharedCollection={(col) => {
            setCollectionFormModal({
              mode: 'edit',
              collection: col,
            });
          }}
          onDeleteSharedCollection={(col) => {
            setDeleteCollectionTarget(col);
          }}
          onAddItemsToSharedCollection={(itemsToAdd, targetColId) => {
            if (targetColId) {
              void appendItemsToSharedCollection(targetColId, itemsToAdd);
            } else {
              setAddToCollectionItems(itemsToAdd);
            }
          }}
          onRemoveItemFromSharedCollection={(colId, itemId) =>
            void handleRemoveItemFromCollection(colId, itemId)
          }
          onUploadToSharedCollection={handleUploadToSharedCollection}
          onDownloadZipItems={(itemsToZip, zipName) =>
            void handleDownloadZipItems(itemsToZip, zipName)
          }
          onCopyText={handleCopyPlainText}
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
            const extraTargets = resolveTargetsForFolder(
              targetFolderId,
              accountId,
              accountName,
              folder.splitTargets
            );
            setUnifiedSearchQuery('');
            setUnifiedBreadcrumbs((prev) => [
              ...prev,
              {
                id: targetFolderId,
                name: folder.name,
                accountId,
                accountName,
                ...(extraTargets.length > 1 ? { extraTargets } : {}),
              },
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
            if (unifiedNav === 'saved') {
              void verifyAndHealStarredFiles(true);
            }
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
          onDeleteItem={(file) => {
            if (unifiedNav === 'shared' && activeCollectionObj && unifiedBreadcrumbs.length === 0) {
              void handleRemoveItemsFromCollection(activeCollectionObj.id, [file.id]);
              return;
            }
            setTrashModal([file]);
          }}
          onBatchDeleteItems={(itemsToDelete) => {
            if (itemsToDelete.length === 0) return;
            if (unifiedNav === 'shared' && activeCollectionObj && unifiedBreadcrumbs.length === 0) {
              void handleRemoveItemsFromCollection(
                activeCollectionObj.id,
                itemsToDelete.map((it) => it.id)
              );
              return;
            }
            setTrashModal(itemsToDelete);
          }}
          onTransferItems={(itemsToTransfer, targetAccountId, mode) => {
            const targetAcc = accounts.find((a) => a.id === targetAccountId);
            if (!targetAcc?.folderId) return;
            void executeBatchTransfer(itemsToTransfer, {
              targetFolderId: targetAcc.folderId,
              targetAccountId: targetAcc.id,
              targetLabel: targetAcc.email || targetAcc.name,
              mode,
              preservePath: true,
            });
          }}
          onMoveItemsToFolder={(itemsToMove, targetFolder) => {
            void executeBatchTransfer(itemsToMove, {
              targetFolderId: targetFolder.folderId,
              targetAccountId: targetFolder.accountId,
              targetLabel: targetFolder.folderName,
              mode: targetFolder.mode || 'move',
            });
          }}
          onCopyLink={copyItemsLinks}
          onFetchFolderStats={handleFetchFolderStats}
          onFolderPrepareProgress={(state) =>
            setFolderPrepareState(state.active ? state : null)
          }
          onSaveAndCalculateFolder={(folderId, folderName, parentId, pathLabel, accountId) =>
            void calculateAndSaveFolderToRtdb(
              folderId,
              folderName,
              parentId,
              pathLabel,
              accountId
            )
          }
        />
      </main>

      {/* Modals */}
      {setupOpen && (
        <SetupModal
          status={status}
          accounts={accounts}
          storageMap={accountStorageMap}
          authUserUid={authUserUid}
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
          accountSteps={sequentialAccountSteps}
          misownedFilesCount={visibleMisownedCount}
          reconcileBusy={
            reconcileState.phase === 'scanning' || reconcileState.phase === 'moving'
          }
          onOpenSequentialFix={() => {
            setSequentialConnectError(null);
            setSequentialFixModalOpen(true);
          }}
          onLoginSequentialStep={(step) => {
            void handleLoginSequentialStep(step);
          }}
          onTestFaceIdLock={() => {
            setSetupOpen(false);
            setIsBiometricLocked(true);
          }}
          onLogout={handleLogout}
          onClose={() => setSetupOpen(false)}
        />
      )}

      {sequentialFixModalOpen && (
        <SequentialAccountFixModal
          steps={sequentialAccountSteps}
          visibleMisownedCount={visibleMisownedCount}
          connectingKey={sequentialConnectingKey}
          connectError={sequentialConnectError}
          autoRunAfterLogin={autoRunAfterLogin}
          onToggleAutoRun={setAutoRunAfterLogin}
          reconcileState={reconcileState}
          onLoginStep={(step) => {
            void handleLoginSequentialStep(step);
          }}
          onRunReconcile={() => {
            void runAutoReconcileAcrossAccounts();
          }}
          onClose={() => {
            setSequentialConnectError(null);
            setSequentialFixModalOpen(false);
          }}
        />
      )}

      {pendingUpload && (
        <UploadTargetModal
          files={pendingUpload.files}
          uploadBatch={pendingUpload.batch}
          accounts={accounts}
          storageMap={accountStorageMap}
          currentFolderTarget={pendingUpload.currentFolderTarget}
          folderPathLabel={pendingUpload.folderPathLabel}
          defaultAccountId={pendingUpload.defaultAccountId}
          primaryUserEmail={authUser.email}
          onConfirm={(decision) => handleConfirmUploadTarget(decision)}
          onClose={() => setPendingUpload(null)}
        />
      )}

      {pendingConflict && (
        <UploadConflictModal
          conflicts={pendingConflict.conflicts}
          existingNamesLower={pendingConflict.existingNamesLower}
          targetLabel={pendingConflict.targetLabel}
          onResolve={handleResolveUploadConflict}
          onCancel={() => setPendingConflict(null)}
        />
      )}

      {pendingOAuthAction &&
        (() => {
          const defaultEntry = getDefaultDriveOAuthToken();
          const targetEmailNorm = (pendingOAuthAction.accountEmail || '').trim().toLowerCase();
          const defaultMatchesTarget = Boolean(
            defaultEntry &&
              targetEmailNorm &&
              defaultEntry.email.trim().toLowerCase() === targetEmailNorm
          );
          const allowFallbackBtn = Boolean(
            defaultEntry && (!pendingOAuthAction.requireExactAccount || defaultMatchesTarget)
          );
          return (
            <DriveOAuthConnectModal
              accountName={pendingOAuthAction.accountName}
              accountEmail={pendingOAuthAction.accountEmail}
              actionSummary={pendingOAuthAction.actionSummary}
              fallbackConnectedEmail={allowFallbackBtn ? defaultEntry?.email || null : null}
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
                  if (pendingOAuthAction.accountId && entry.email) {
                    const matchedAcc = accountsRef.current.find(
                      (a) => a.id === pendingOAuthAction.accountId
                    );
                    if (matchedAcc && !matchedAcc.email.trim()) {
                      const updatedAccounts = accountsRef.current.map((a) =>
                        a.id === matchedAcc.id ? { ...a, email: entry.email } : a
                      );
                      void persistAccounts(updatedAccounts);
                    }
                  }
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
                allowFallbackBtn && defaultEntry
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
            (f) => !isFolder(f.mimeType, f.shortcutDetails)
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
          const validAccounts = accounts.filter((a) => a.folderId.trim().length > 0);
          const getAccFreeBytes = (a?: DriveAccountConfig | null) => {
            if (!a) return undefined;
            const info = accountStorageMap[a.id];
            const limitBytes =
              info?.limitBytes ?? Math.round((a.quotaLimitGb || 15) * 1024 * 1024 * 1024);
            const usedBytes =
              info?.usedBytes ?? Math.round((a.extraUsedGb || 0) * 1024 * 1024 * 1024);
            const bufferBytes =
              info?.bufferBytes ?? Math.round((a.bufferGb || 0) * 1024 * 1024 * 1024);
            return info?.freeBytes ?? Math.max(0, limitBytes - usedBytes - bufferBytes);
          };
          const validAccountOptions = validAccounts.map((a) => {
            const info = accountStorageMap[a.id];
            const limitBytes =
              info?.limitBytes ?? Math.round((a.quotaLimitGb || 15) * 1024 * 1024 * 1024);
            return {
              id: a.id,
              name: a.name,
              email: a.email,
              freeBytes: getAccFreeBytes(a),
              limitBytes,
            };
          });
          const showUnifiedAccountOptions =
            promptModal.mode === 'create-folder' && unifiedBreadcrumbs.length === 0;
          const activeModalAccount =
            accounts.find((a) => a.id === currentCrumb?.accountId) ||
            accounts.find((a) => a.id === promptModal.targetFile?.sourceAccountId) ||
            accounts.find((a) => a.id === unifiedAccountFilter) ||
            validAccounts[0] ||
            null;

          return (
            <TextPromptModal
              mode={promptModal.mode}
              accountLabel={
                currentCrumb?.accountName ||
                promptModal.targetFile?.sourceAccountName ||
                activeModalAccount?.email ||
                activeModalAccount?.name ||
                'Dysk'
              }
              accountEmail={activeModalAccount?.email || ''}
              accountFreeBytes={getAccFreeBytes(activeModalAccount)}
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
          onShareAnyoneLink={handleShareAnyoneLink}
          onCopyLink={() => copyItemsLinks([shareTarget])}
          onClose={() => !modalBusy && setShareTarget(null)}
        />
      )}

      {infoTarget &&
        (() => {
          const validAccounts = accounts.filter((a) => a.folderId.trim().length > 0);
          const getAccFreeBytes = (a?: DriveAccountConfig | null) => {
            if (!a) return undefined;
            const info = accountStorageMap[a.id];
            const limitBytes =
              info?.limitBytes ?? Math.round((a.quotaLimitGb || 15) * 1024 * 1024 * 1024);
            const usedBytes =
              info?.usedBytes ?? Math.round((a.extraUsedGb || 0) * 1024 * 1024 * 1024);
            const bufferBytes =
              info?.bufferBytes ?? Math.round((a.bufferGb || 0) * 1024 * 1024 * 1024);
            return info?.freeBytes ?? Math.max(0, limitBytes - usedBytes - bufferBytes);
          };
          const accountOptions = validAccounts.map((a) => {
            const info = accountStorageMap[a.id];
            const limitBytes =
              info?.limitBytes ?? Math.round((a.quotaLimitGb || 15) * 1024 * 1024 * 1024);
            return {
              id: a.id,
              name: a.name,
              email: a.email,
              freeBytes: getAccFreeBytes(a),
              limitBytes,
            };
          });
          const effId = getEffectiveDriveId(infoTarget);
          const isInfoFolder = isFolder(infoTarget.mimeType, infoTarget.shortcutDetails);
          const activeCrumb = unifiedBreadcrumbs[unifiedBreadcrumbs.length - 1];
          const currentAccId =
            infoTarget.sourceAccountId ||
            activeCrumb?.accountId ||
            validAccounts[0]?.id ||
            '';

          const formatMemberLabel = (m: SplitFolderMember): string => {
            const matchedAcc = accounts.find((a) => a.id === m.accountId);
            return (
              m.accountEmail ||
              matchedAcc?.email ||
              m.accountName ||
              matchedAcc?.name ||
              m.accountId
            );
          };

          let isSplit = false;
          let splitLabels: string[] | undefined;

          if (isInfoFolder) {
            const folderTargets = resolveTargetsForFolder(
              effId,
              infoTarget.sourceAccountId,
              infoTarget.sourceAccountName,
              infoTarget.splitTargets
            );
            isSplit = folderTargets.length > 1;
            if (isSplit) {
              splitLabels = Array.from(
                new Set(folderTargets.map(formatMemberLabel).filter(Boolean))
              );
            }
          } else {
            // For individual files: check whether parent folder (or active breadcrumb) is a Split folder
            const parentIds = new Set(infoTarget.parents || []);
            const matchedGroup = splitFolders.find(
              (grp) =>
                grp.members.length > 1 &&
                (grp.members.some((m) => parentIds.has(m.folderId)) ||
                  (activeCrumb &&
                    (grp.members.some((m) => m.folderId === activeCrumb.id) ||
                      activeCrumb.extraTargets?.some((t) =>
                        grp.members.some((m) => m.folderId === t.folderId)
                      ))))
            );
            const breadcrumbTargets =
              activeCrumb?.extraTargets && activeCrumb.extraTargets.length > 1
                ? activeCrumb.extraTargets
                : [];
            const effectiveParentTargets =
              matchedGroup?.members && matchedGroup.members.length > 1
                ? matchedGroup.members
                : breadcrumbTargets;
            if (effectiveParentTargets.length > 1) {
              splitLabels = Array.from(
                new Set(effectiveParentTargets.map(formatMemberLabel).filter(Boolean))
              );
            }
          }

          const matchedFileAcc = accounts.find((a) => a.id === currentAccId);
          const fileStorageAccountLabel =
            infoTarget.sourceAccountEmail ||
            matchedFileAcc?.email ||
            infoTarget.sourceAccountName ||
            matchedFileAcc?.name ||
            undefined;

          const isInsideCodeCol =
            unifiedNav === 'shared' &&
            Boolean(activeCollectionId) &&
            unifiedBreadcrumbs.length === 0;

          return (
            <FileInfoModal
              file={infoTarget}
              accountOptions={accountOptions}
              currentAccountId={currentAccId}
              folderPathDisplay={
                infoFolderPathState?.folderId === effId ? infoFolderPathState.displayPath : null
              }
              folderPathLoading={
                infoFolderPathState?.folderId === effId ? infoFolderPathState.loading : false
              }
              isSplitFolder={isSplit}
              splitAccountLabels={splitLabels}
              fileStorageAccountLabel={fileStorageAccountLabel}
              isConfiguredRoot={isConfiguredAccountRootId(effId)}
              isVirtualCollectionItem={
                isInsideCodeCol || isolatedCollectionItemIds.has(infoTarget.id)
              }
              transferBusy={infoTransferBusy}
              transferError={infoTransferError}
              onChangeFolderAccount={(targetAccId, opts) =>
                handleChangeFolderAccount(infoTarget, targetAccId, opts)
              }
              onClose={() => {
                if (!infoTransferBusy) setInfoTarget(null);
              }}
            />
          );
        })()}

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

      {collectionFormModal && (
        <SharedCollectionFormModal
          mode={collectionFormModal.mode}
          initialCollection={collectionFormModal.collection}
          preselectedItems={collectionFormModal.preselectedItems}
          busy={modalBusy}
          onConfirm={handleSaveCollectionForm}
          onClose={() => !modalBusy && setCollectionFormModal(null)}
        />
      )}

      {addToCollectionItems && addToCollectionItems.length > 0 && (
        <AddToSharedCollectionModal
          items={addToCollectionItems}
          collections={sharedCollections}
          busy={modalBusy}
          onSelectCollection={async (colId) => {
            setModalBusy(true);
            try {
              await appendItemsToSharedCollection(colId, addToCollectionItems);
              setAddToCollectionItems(null);
            } finally {
              setModalBusy(false);
            }
          }}
          onCreateNewForItems={() => {
            const items = addToCollectionItems;
            setAddToCollectionItems(null);
            setCollectionFormModal({
              mode: 'create',
              preselectedItems: items,
            });
          }}
          onClose={() => !modalBusy && setAddToCollectionItems(null)}
        />
      )}

      {deleteCollectionTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-sm rounded-2xl border border-[#E1E3E1] bg-white p-5 shadow-2xl">
            <h3 className="text-[15px] font-semibold text-[#1F1F1F]">
              Usunąć folder z kodem?
            </h3>
            <p className="mt-1.5 text-xs text-[#444746]">
              Folder <span className="font-semibold text-[#1F1F1F]">{deleteCollectionTarget.name}</span>{' '}
              (kod <span className="font-mono font-semibold text-[#0B57D0]">{deleteCollectionTarget.code}</span>)
              przestanie działać pod adresem /shared. Oryginalne pliki na Dysku Google pozostaną nienaruszone.
            </p>
            <div className="mt-5 flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={modalBusy}
                onClick={() => setDeleteCollectionTarget(null)}
                className="rounded-full px-4 py-2 text-xs font-medium text-[#444746] hover:bg-[#F0F4F9] disabled:opacity-50"
              >
                Anuluj
              </button>
              <button
                type="button"
                disabled={modalBusy}
                onClick={() => void handleConfirmDeleteCollection()}
                className="rounded-full bg-[#D93025] px-4 py-2 text-xs font-medium text-white hover:bg-[#B3261E] disabled:opacity-60"
              >
                {modalBusy ? 'Usuwanie...' : 'Usuń folder'}
              </button>
            </div>
          </div>
        </div>
      )}

      <TransferToastBar
        transfers={
          folderPrepareState?.active
            ? [
                {
                  id: 'prepare-folder',
                  fileName: folderPrepareState.label || 'Wczytywanie folderu...',
                  mode: 'upload',
                  targetLabel: 'Dysk Google',
                  progress: -1,
                  status: 'active',
                  message:
                    folderPrepareState.message || 'Wczytywanie zawartości folderu...',
                },
                ...transfers,
                ...downloadItems,
              ]
            : [...transfers, ...downloadItems]
        }
        toasts={toasts}
        onDismissToast={dismissToast}
        onDismissTransfer={dismissTransfer}
      />
      <OfflineIndicator />
      <ReadyDownloadBanner />
    </div>
  );
}
