import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Check,
  Copy,
  Folder,
  FolderSearch,
  HardDrive,
  Loader2,
  LogOut,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import {
  authorizedFetch,
  connectDriveAccountOAuth,
  getAllConnectedDriveOAuthTokens,
  getDefaultDriveOAuthToken,
  readJsonSafe,
  subscribeDriveOAuthTokens,
} from '../firebase';
import type {
  AccountStorageInfo,
  DriveAccountConfig,
  DriveFile,
  FirebaseAccessRequest,
  ServiceStatus,
} from '../types/drive';
import { extractFolderIdFromInput, formatBytes } from '../utils/formatters';
import { DriveApiHelpBanner, isDriveApiDisabledError } from './DriveApiHelpBanner';
import { FirebaseAccessRequestsPanel } from './FirebaseAccessRequestsPanel';
import { PWAInstallButton } from './PWAInstallButton';

const GIB = 1024 * 1024 * 1024;

interface SetupModalProps {
  status: ServiceStatus | null;
  accounts: DriveAccountConfig[];
  storageMap: Record<string, AccountStorageInfo>;
  userEmail: string;
  rtdbError: string | null;
  rtdbUrl: string;
  isAdmin?: boolean;
  initialTab?: 'accounts' | 'add-account';
  accessRequests?: FirebaseAccessRequest[];
  approvedUids?: Set<string>;
  requestsError?: string | null;
  onSaveAccounts: (accounts: DriveAccountConfig[]) => void;
  onRefreshStatus: () => Promise<void>;
  onRefreshStorage: () => void;
  onLogout: () => Promise<void>;
  onClose: () => void;
}

function createEmptyAccount(index: number): DriveAccountConfig {
  return {
    id: `acc-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    name: `Konto ${index}`,
    email: '',
    folderId: '',
    pathLabel: '',
    quotaLimitGb: 15,
    extraUsedGb: 0,
    bufferGb: 0,
  };
}

export function SetupModal({
  status,
  accounts,
  storageMap,
  userEmail,
  rtdbError,
  rtdbUrl,
  isAdmin = false,
  initialTab = 'accounts',
  accessRequests = [],
  approvedUids = new Set<string>(),
  requestsError = null,
  onSaveAccounts,
  onRefreshStatus,
  onRefreshStorage,
  onLogout,
  onClose,
}: SetupModalProps) {
  const [activeTab, setActiveTab] = useState<'accounts' | 'add-account'>(() =>
    isAdmin ? initialTab : 'accounts'
  );
  const [draftAccounts, setDraftAccounts] = useState<DriveAccountConfig[]>(() =>
    accounts.map((a) => ({ ...a }))
  );
  const [usedDraftText, setUsedDraftText] = useState<Record<string, string>>({});
  const [limitDraftText, setLimitDraftText] = useState<Record<string, string>>({});
  const [bufferDraftText, setBufferDraftText] = useState<Record<string, string>>({});
  const [copiedEmail, setCopiedEmail] = useState(false);
  const [detecting, setDetecting] = useState(false);
  const [detectedFolders, setDetectedFolders] = useState<DriveFile[]>([]);
  const [detectError, setDetectError] = useState<string | null>(null);
  const [oauthVersion, setOAuthVersion] = useState(0);
  const [refreshingSessionOAuth, setRefreshingSessionOAuth] = useState(false);

  const pendingRequestsCount = accessRequests.filter(
    (r) => r.status === 'pending' && !approvedUids.has(r.uid)
  ).length;

  const defaultDriveOAuth = getDefaultDriveOAuthToken();

  useEffect(() => {
    return subscribeDriveOAuthTokens(() => {
      setOAuthVersion((v) => v + 1);
    });
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const handleRefreshDriveSession = async () => {
    setRefreshingSessionOAuth(true);
    try {
      await connectDriveAccountOAuth(undefined, userEmail);
    } catch {
      // Errors surface via Drive status banner if needed
    } finally {
      setRefreshingSessionOAuth(false);
    }
  };

  const handleDetectFolders = async () => {
    setDetecting(true);
    setDetectError(null);
    try {
      const res = await authorizedFetch('/api/drive/roots');
      const data = await readJsonSafe<{ folders?: DriveFile[]; error?: string }>(
        res,
        'Nie udało się przeskanować folderów.'
      );
      if (!res.ok) {
        throw new Error(data.error || 'Nie udało się przeskanować folderów.');
      }
      setDetectedFolders(data.folders || []);
    } catch (err) {
      setDetectError(err instanceof Error ? err.message : 'Błąd skanowania folderów.');
    } finally {
      setDetecting(false);
    }
  };

  useEffect(() => {
    if (
      status?.configured &&
      (status.mode !== 'browser-oauth' || getAllConnectedDriveOAuthTokens().length > 0)
    ) {
      void handleDetectFolders();
    }
  }, [status?.configured, status?.mode, oauthVersion]);

  const handleCopyEmail = async () => {
    if (!status?.clientEmail) return;
    try {
      await navigator.clipboard.writeText(status.clientEmail);
      setCopiedEmail(true);
      setTimeout(() => setCopiedEmail(false), 1800);
    } catch {
      // Clipboard blocked
    }
  };

  const updateAccountField = (
    id: string,
    field: keyof DriveAccountConfig,
    value: string | number
  ) => {
    setDraftAccounts((prev) =>
      prev.map((acc) => (acc.id === id ? { ...acc, [field]: value } : acc))
    );
  };

  const addAccountRow = () => {
    setDraftAccounts((prev) => [...prev, createEmptyAccount(prev.length + 1)]);
  };

  const removeAccountRow = (id: string) => {
    setDraftAccounts((prev) => prev.filter((acc) => acc.id !== id));
  };

  const moveAccountRow = (index: number, direction: -1 | 1) => {
    const targetIdx = index + direction;
    if (targetIdx < 0 || targetIdx >= draftAccounts.length) return;
    setDraftAccounts((prev) => {
      const copy = [...prev];
      const [moved] = copy.splice(index, 1);
      copy.splice(targetIdx, 0, moved);
      return copy;
    });
  };

  const removeAdditionalFolder = (accountId: string, linkedFolderId: string) => {
    setDraftAccounts((prev) =>
      prev.map((acc) => {
        if (acc.id !== accountId) return acc;
        const nextLinked = (acc.additionalFolders || []).filter((lf) => lf.id !== linkedFolderId);
        return {
          ...acc,
          additionalFolders: nextLinked.length > 0 ? nextLinked : undefined,
        };
      })
    );
  };

  const addDetectedFolderAsAccount = (folder: DriveFile) => {
    const rawOwnerEmail =
      folder.owners?.[0]?.emailAddress || folder.owners?.[0]?.displayName || '';
    const ownerEmail = rawOwnerEmail.trim();
    const normalizedEmail =
      ownerEmail && ownerEmail !== 'Team Drive' ? ownerEmail.toLowerCase() : '';
    const cleanPath = `/${folder.name}`;

    setDraftAccounts((prev) => {
      // Skip if already present as main folderId or in additionalFolders
      const alreadyPresent = prev.some(
        (a) =>
          extractFolderIdFromInput(a.folderId) === folder.id ||
          (a.additionalFolders || []).some(
            (lf) => extractFolderIdFromInput(lf.folderId) === folder.id
          )
      );
      if (alreadyPresent) return prev;

      // If an account with the same email already exists, attach under its additionalFolders
      if (normalizedEmail) {
        const sameEmailIdx = prev.findIndex(
          (a) =>
            a.folderId.trim().length > 0 &&
            a.email.trim().toLowerCase() === normalizedEmail
        );
        if (sameEmailIdx !== -1) {
          const next = [...prev];
          const target = next[sameEmailIdx];
          next[sameEmailIdx] = {
            ...target,
            additionalFolders: [
              ...(target.additionalFolders || []),
              {
                id: `lf-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                name: folder.name || 'Folder',
                folderId: folder.id,
              },
            ],
          };
          return next;
        }
      }

      const emptyIdx = prev.findIndex((a) => !a.folderId.trim());
      if (emptyIdx !== -1) {
        const next = [...prev];
        next[emptyIdx] = {
          ...next[emptyIdx],
          name: next[emptyIdx].name || folder.name,
          email: next[emptyIdx].email || ownerEmail,
          folderId: folder.id,
          pathLabel: next[emptyIdx].pathLabel || cleanPath,
        };
        return next;
      }

      return [
        ...prev,
        {
          id: `acc-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          name: folder.name || `Konto ${prev.length + 1}`,
          email: ownerEmail,
          folderId: folder.id,
          pathLabel: cleanPath,
          quotaLimitGb: 15,
          extraUsedGb: 0,
          bufferGb: 0,
        },
      ];
    });
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    const detectedNameById = new Map(detectedFolders.map((f) => [f.id, f.name]));

    const cleanedRaw = draftAccounts
      .map((acc, idx) => {
        const cleanMainId = extractFolderIdFromInput(acc.folderId);
        const detectedMainName = cleanMainId ? detectedNameById.get(cleanMainId) : undefined;
        const cleanLinked = (acc.additionalFolders || [])
          .map((lf, li) => {
            const cleanSubId = extractFolderIdFromInput(lf.folderId);
            const detectedSubName = cleanSubId ? detectedNameById.get(cleanSubId) : undefined;
            const rawSubName = lf.name.trim();
            const resolvedSubName =
              detectedSubName && (!rawSubName || /^(Konto\s+\d+|Folder)$/i.test(rawSubName))
                ? detectedSubName
                : rawSubName || detectedSubName || 'Folder';
            return {
              id: lf.id || `lf-${li + 1}`,
              name: resolvedSubName,
              folderId: cleanSubId,
            };
          })
          .filter((lf) => lf.folderId.length > 0);

        const rawName = acc.name.trim();
        const resolvedName =
          detectedMainName && (!rawName || /^Konto\s+\d+$/i.test(rawName))
            ? detectedMainName
            : rawName || detectedMainName || `Konto ${idx + 1}`;
        const rawPath = acc.pathLabel.trim();
        const resolvedPath =
          rawPath || (detectedMainName ? `/${detectedMainName}` : '');

        return {
          ...acc,
          name: resolvedName,
          email: acc.email.trim(),
          folderId: cleanMainId,
          pathLabel: resolvedPath,
          quotaLimitGb:
            typeof acc.quotaLimitGb === 'number' &&
            Number.isFinite(acc.quotaLimitGb) &&
            acc.quotaLimitGb > 0
              ? acc.quotaLimitGb
              : 15,
          extraUsedGb:
            typeof acc.extraUsedGb === 'number' &&
            Number.isFinite(acc.extraUsedGb) &&
            acc.extraUsedGb > 0
              ? acc.extraUsedGb
              : 0,
          bufferGb:
            typeof acc.bufferGb === 'number' &&
            Number.isFinite(acc.bufferGb) &&
            acc.bufferGb > 0
              ? acc.bufferGb
              : 0,
          ...(cleanLinked.length > 0 ? { additionalFolders: cleanLinked } : { additionalFolders: undefined }),
        };
      })
      .filter((acc) => acc.folderId || acc.email || acc.pathLabel);

    // Consolidate rows sharing the same non-empty email into the primary account's additionalFolders
    const consolidated: DriveAccountConfig[] = [];
    const emailToIndex = new Map<string, number>();

    for (const acc of cleanedRaw) {
      const normEmail = acc.email.toLowerCase();
      if (normEmail && normEmail !== 'team drive' && emailToIndex.has(normEmail)) {
        const primaryIdx = emailToIndex.get(normEmail)!;
        const primary = consolidated[primaryIdx];
        const existingIds = new Set([
          primary.folderId,
          ...(primary.additionalFolders || []).map((lf) => lf.folderId),
        ]);
        const extraToAttach = [
          ...(acc.folderId && !existingIds.has(acc.folderId)
            ? [
                {
                  id: `lf-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                  name: acc.pathLabel.replace(/^\//, '') || acc.name || 'Folder',
                  folderId: acc.folderId,
                },
              ]
            : []),
          ...(acc.additionalFolders || []).filter((lf) => !existingIds.has(lf.folderId)),
        ];
        if (extraToAttach.length > 0) {
          consolidated[primaryIdx] = {
            ...primary,
            additionalFolders: [...(primary.additionalFolders || []), ...extraToAttach],
          };
        }
      } else {
        if (normEmail && normEmail !== 'team drive') {
          emailToIndex.set(normEmail, consolidated.length);
        }
        consolidated.push(acc);
      }
    }

    onSaveAccounts(consolidated);
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/45 p-0 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] backdrop-blur-xs sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
    >
      <div className="flex max-h-[92dvh] w-full max-w-3xl flex-col overflow-hidden rounded-t-2xl border border-[#E1E3E1] bg-white shadow-2xl sm:rounded-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[#E1E3E1] px-4 py-3.5 sm:px-5 sm:py-4">
          <div className="flex items-center gap-2.5">
            <HardDrive className="h-5 w-5 text-[#0B57D0]" />
            <h2 className="text-[16px] font-semibold text-[#1F1F1F]">Ustawienia</h2>
          </div>
          <div className="flex items-center gap-2">
            <PWAInstallButton compact />
            <button
              type="button"
              onClick={onClose}
              className="rounded-full p-1.5 text-[#444746] transition-colors hover:bg-[#F0F4F9]"
              aria-label="Zamknij ustawienia"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {isAdmin && (
          <div className="flex items-center gap-1 border-b border-[#E1E3E1] bg-[#F8FAFD] px-4 py-2 sm:px-5">
            <button
              type="button"
              onClick={() => setActiveTab('accounts')}
              className={`rounded-full px-3.5 py-1.5 text-xs font-medium transition-colors ${
                activeTab === 'accounts'
                  ? 'bg-[#C2E7FF] text-[#001D35]'
                  : 'text-[#444746] hover:bg-[#E9EEF6]'
              }`}
            >
              Konta i foldery
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('add-account')}
              className={`inline-flex items-center gap-2 rounded-full px-3.5 py-1.5 text-xs font-medium transition-colors ${
                activeTab === 'add-account'
                  ? 'bg-[#C2E7FF] text-[#001D35]'
                  : 'text-[#444746] hover:bg-[#E9EEF6]'
              }`}
            >
              <span>Dodaj kolejne konto</span>
              {pendingRequestsCount > 0 && (
                <span className="rounded-full bg-[#D93025] px-1.5 py-0.5 text-[10px] font-semibold leading-none text-white">
                  {pendingRequestsCount}
                </span>
              )}
            </button>
          </div>
        )}

        <div className="flex-1 space-y-4 overflow-y-auto p-4 sm:p-5">
          {isAdmin && activeTab === 'add-account' ? (
            <div className="space-y-4">
              <FirebaseAccessRequestsPanel
                rtdbUrl={rtdbUrl}
                requests={accessRequests}
                approvedUids={approvedUids}
                error={requestsError}
              />

              <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[#E1E3E1] bg-white p-4">
                <div>
                  <p className="text-xs font-semibold text-[#1F1F1F]">
                    Dodaj kolejny folder lub konto Google Drive
                  </p>
                  <p className="mt-0.5 text-[11px] text-[#5F6368]">
                    Możesz też podpiąć nowy folder Google Drive bezpośrednio do swojego obszaru
                    roboczego.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    addAccountRow();
                    setActiveTab('accounts');
                  }}
                  className="inline-flex items-center gap-1.5 rounded-full bg-[#C2E7FF] px-3.5 py-1.5 text-xs font-medium text-[#001D35] hover:bg-[#B3DFFC]"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Dodaj folder Drive
                </button>
              </div>
            </div>
          ) : (
            <>
          {/* Compact Service Account & Session Bar */}
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <div className="flex items-center justify-between gap-2 rounded-xl border border-[#E1E3E1] bg-[#F8FAFD] px-3.5 py-2.5">
              <div className="flex min-w-0 items-center gap-2">
                {status?.configured ? (
                  <ShieldCheck className="h-4 w-4 shrink-0 text-[#188038]" />
                ) : (
                  <AlertTriangle className="h-4 w-4 shrink-0 text-[#F29900]" />
                )}
                <div className="min-w-0">
                  <span className="block text-[11px] text-[#5F6368]">
                    {status?.mode === 'browser-oauth' ? 'Tryb połączenia' : 'Konto usługi'}
                  </span>
                  <span className="block truncate font-mono text-xs text-[#1F1F1F]">
                    {status?.clientEmail || status?.error || 'Brak konfiguracji'}
                  </span>
                </div>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                {status?.clientEmail && status?.mode !== 'browser-oauth' && (
                  <button
                    type="button"
                    onClick={handleCopyEmail}
                    title="Kopiuj e-mail konta usługi"
                    className="rounded-full border border-[#C4C7C5] bg-white p-1.5 text-[#444746] transition-colors hover:bg-[#F0F4F9]"
                  >
                    {copiedEmail ? (
                      <Check className="h-3.5 w-3.5 text-[#188038]" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void onRefreshStatus()}
                  title="Odśwież połączenie"
                  className="rounded-full border border-[#C4C7C5] bg-white p-1.5 text-[#444746] transition-colors hover:bg-[#F0F4F9]"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            <div className="flex items-center justify-between gap-2 rounded-xl border border-[#E1E3E1] bg-[#F8FAFD] px-3.5 py-2.5">
              <div className="min-w-0">
                <span className="block text-[11px] text-[#5F6368]">Zalogowano</span>
                <span className="block truncate font-mono text-xs text-[#1F1F1F]">
                  {userEmail || 'Użytkownik'}
                </span>
                {defaultDriveOAuth ? (
                  <span className="mt-0.5 block truncate text-[11px] font-medium text-[#137333]">
                    Dostęp do Dysku Google aktywny
                  </span>
                ) : status?.mode === 'browser-oauth' ? (
                  <button
                    type="button"
                    disabled={refreshingSessionOAuth}
                    onClick={() => void handleRefreshDriveSession()}
                    className="mt-0.5 inline-flex items-center gap-1 text-[11px] font-medium text-[#0B57D0] hover:underline disabled:opacity-50"
                  >
                    {refreshingSessionOAuth && <Loader2 className="h-3 w-3 animate-spin" />}
                    Odśwież dostęp do Dysku
                  </button>
                ) : null}
              </div>
              <button
                type="button"
                onClick={() => void onLogout()}
                className="inline-flex items-center gap-1.5 rounded-full border border-[#C4C7C5] bg-white px-3 py-1.5 text-xs font-medium text-[#1F1F1F] transition-colors hover:bg-[#FCE8E6] hover:text-[#D93025] shrink-0"
              >
                <LogOut className="h-3.5 w-3.5" />
                Wyloguj
              </button>
            </div>
          </div>

          {rtdbError && (
            <div className="rounded-xl border border-[#F4C7C3] bg-[#FCE8E6] px-3.5 py-2 text-xs text-[#D93025]">
              {rtdbError}
            </div>
          )}

          {/* Accounts List */}
          <form onSubmit={handleSave} className="space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-[#5F6368]">
                Konta ({draftAccounts.length})
              </h3>
              <div className="flex items-center gap-2">
                {draftAccounts.length > 0 && status?.configured && (
                  <button
                    type="button"
                    onClick={onRefreshStorage}
                    title="Przelicz zajęte miejsce na kontach"
                    className="inline-flex items-center gap-1 rounded-full border border-[#C4C7C5] bg-white px-3 py-1 text-[11px] font-medium text-[#444746] transition-colors hover:bg-[#F0F4F9] whitespace-nowrap shrink-0"
                  >
                    <RefreshCw className="h-3 w-3" />
                    Przelicz miejsce
                  </button>
                )}
                <button
                  type="button"
                  onClick={addAccountRow}
                  className="inline-flex items-center gap-1 rounded-full bg-[#C2E7FF] px-3 py-1 text-xs font-medium text-[#001D35] transition-colors hover:bg-[#B3DFFC] whitespace-nowrap shrink-0"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Dodaj konto
                </button>
              </div>
            </div>

            {draftAccounts.length === 0 ? (
              <div className="rounded-xl border border-dashed border-[#C4C7C5] bg-[#F8FAFD] p-4 text-center text-xs text-[#5F6368]">
                Brak zapisanych kont.
              </div>
            ) : (
              <div className="divide-y divide-[#E1E3E1] rounded-xl border border-[#E1E3E1] bg-[#F8FAFD]">
                {draftAccounts.map((acc, index) => {
                  const info = storageMap[acc.id];
                  const folderBytes = info?.folderBytes ?? 0;
                  const extraBytes = Math.round((acc.extraUsedGb ?? 0) * GIB);
                  const usedBytes = folderBytes + extraBytes;
                  const bufferGb =
                    typeof acc.bufferGb === 'number' && acc.bufferGb > 0 ? acc.bufferGb : 0;
                  const bufferBytes = Math.round(bufferGb * GIB);
                  const limitGb =
                    typeof acc.quotaLimitGb === 'number' && acc.quotaLimitGb > 0
                      ? acc.quotaLimitGb
                      : 15;
                  const limitBytes = Math.round(limitGb * GIB);
                  const freeBytes = Math.max(0, limitBytes - usedBytes - bufferBytes);
                  const usedAndBufferBytes = usedBytes + bufferBytes;
                  const pct =
                    limitBytes > 0
                      ? Math.min(100, Math.round((usedAndBufferBytes / limitBytes) * 100))
                      : 0;
                  const computedUsedGbStr = Number((usedBytes / GIB).toFixed(2)).toString();
                  const usedFieldValue =
                    usedDraftText[acc.id] !== undefined ? usedDraftText[acc.id] : computedUsedGbStr;

                  return (
                    <div key={acc.id} className="space-y-2.5 p-3.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-xs font-semibold text-[#0B57D0] tabular-nums">
                          #{index + 1}
                        </span>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            disabled={index === 0}
                            onClick={() => moveAccountRow(index, -1)}
                            aria-label="Przesuń konto wyżej"
                            className="rounded-full p-1 text-[#444746] transition-colors hover:bg-[#E9EEF6] disabled:opacity-30"
                          >
                            <ArrowUp className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={index === draftAccounts.length - 1}
                            onClick={() => moveAccountRow(index, 1)}
                            aria-label="Przesuń konto niżej"
                            className="rounded-full p-1 text-[#444746] transition-colors hover:bg-[#E9EEF6] disabled:opacity-30"
                          >
                            <ArrowDown className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => removeAccountRow(acc.id)}
                            aria-label="Usuń konto"
                            className="rounded-full p-1 text-[#444746] transition-colors hover:bg-[#FCE8E6] hover:text-[#D93025]"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>

                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-12">
                        <input
                          type="text"
                          value={acc.name}
                          onChange={(e) => updateAccountField(acc.id, 'name', e.target.value)}
                          placeholder={`Nazwa (np. Konto ${index + 1})`}
                          aria-label="Nazwa konta"
                          className="w-full rounded-lg border border-[#C4C7C5] bg-white px-2.5 py-1.5 text-[16px] sm:text-xs text-[#1F1F1F] placeholder-[#747775] focus:border-[#0B57D0] focus:outline-none lg:col-span-3"
                        />
                        <input
                          type="email"
                          value={acc.email}
                          onChange={(e) => updateAccountField(acc.id, 'email', e.target.value)}
                          placeholder="E-mail"
                          aria-label="Adres e-mail"
                          className="w-full rounded-lg border border-[#C4C7C5] bg-white px-2.5 py-1.5 text-[16px] sm:text-xs text-[#1F1F1F] placeholder-[#747775] focus:border-[#0B57D0] focus:outline-none lg:col-span-3"
                        />
                        <input
                          type="text"
                          value={acc.pathLabel}
                          onChange={(e) => updateAccountField(acc.id, 'pathLabel', e.target.value)}
                          placeholder="Ścieżka (np. /Dysk)"
                          aria-label="Ścieżka"
                          className="w-full rounded-lg border border-[#C4C7C5] bg-white px-2.5 py-1.5 font-mono text-[16px] sm:text-xs text-[#1F1F1F] placeholder-[#747775] focus:border-[#0B57D0] focus:outline-none lg:col-span-2"
                        />
                        <input
                          type="text"
                          value={acc.folderId}
                          onChange={(e) => updateAccountField(acc.id, 'folderId', e.target.value)}
                          placeholder="ID folderu lub link"
                          aria-label="ID folderu"
                          className="w-full rounded-lg border border-[#C4C7C5] bg-white px-2.5 py-1.5 font-mono text-[16px] sm:text-xs text-[#1F1F1F] placeholder-[#747775] focus:border-[#0B57D0] focus:outline-none lg:col-span-4"
                        />
                      </div>

                      {/* Storage usage bar + editable Zajęte obecnie, Limit i Bufor */}
                      <div className="flex flex-col gap-2.5 rounded-xl border border-[#E1E3E1] bg-white px-3 py-2.5">
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 font-mono text-[11px] tabular-nums">
                            {info?.loading ? (
                              <span className="inline-flex items-center gap-1 text-[#5F6368]">
                                <Loader2 className="h-3 w-3 animate-spin" />
                                Liczenie miejsca...
                              </span>
                            ) : (
                              <>
                                <span className="text-[#1F1F1F]">
                                  Zajęte: {formatBytes(usedBytes)}
                                </span>
                                {bufferBytes > 0 && (
                                  <span className="text-[#5F6368]">
                                    Bufor: {formatBytes(bufferBytes)}
                                  </span>
                                )}
                                <span className="font-semibold text-[#188038]">
                                  Wolne: {formatBytes(freeBytes)}
                                </span>
                                {folderBytes > 0 && (
                                  <span className="text-[#5F6368]">
                                    (Drive: {formatBytes(folderBytes)})
                                  </span>
                                )}
                              </>
                            )}
                          </div>
                          <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#E1E3E1]">
                            <div
                              className={`h-full rounded-full transition-all ${
                                pct > 90
                                  ? 'bg-[#D93025]'
                                  : pct > 75
                                  ? 'bg-[#F29900]'
                                  : 'bg-[#0B57D0]'
                              }`}
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2.5">
                          <label className="flex items-center gap-1.5 text-[11px] text-[#444746]">
                            <span>Zajęte (GB)</span>
                            <input
                              type="number"
                              min={0}
                              step="0.01"
                              value={usedFieldValue}
                              onChange={(e) => {
                                const raw = e.target.value;
                                setUsedDraftText((prev) => ({ ...prev, [acc.id]: raw }));
                                const parsed = Number(raw.replace(',', '.'));
                                if (Number.isFinite(parsed) && parsed >= 0) {
                                  const folderGb = folderBytes / GIB;
                                  const nextExtra = Math.max(
                                    0,
                                    Number((parsed - folderGb).toFixed(4))
                                  );
                                  updateAccountField(acc.id, 'extraUsedGb', nextExtra);
                                }
                              }}
                              onBlur={() => {
                                setUsedDraftText((prev) => {
                                  const copy = { ...prev };
                                  delete copy[acc.id];
                                  return copy;
                                });
                              }}
                              className="w-20 rounded-lg border border-[#C4C7C5] bg-[#F8FAFD] px-2 py-1 text-right font-mono text-[16px] sm:text-xs text-[#1F1F1F] tabular-nums focus:border-[#0B57D0] focus:outline-none"
                            />
                          </label>

                          <label className="flex items-center gap-1.5 text-[11px] text-[#444746]">
                            <span>Limit (GB)</span>
                            <input
                              type="number"
                              min={0.1}
                              step="0.5"
                              value={
                                limitDraftText[acc.id] !== undefined
                                  ? limitDraftText[acc.id]
                                  : String(limitGb)
                              }
                              onChange={(e) => {
                                const raw = e.target.value;
                                setLimitDraftText((prev) => ({ ...prev, [acc.id]: raw }));
                                const n = Number(raw.replace(',', '.'));
                                if (Number.isFinite(n) && n > 0) {
                                  updateAccountField(acc.id, 'quotaLimitGb', n);
                                }
                              }}
                              onBlur={() => {
                                setLimitDraftText((prev) => {
                                  const copy = { ...prev };
                                  delete copy[acc.id];
                                  return copy;
                                });
                              }}
                              className="w-20 rounded-lg border border-[#C4C7C5] bg-[#F8FAFD] px-2 py-1 text-right font-mono text-[16px] sm:text-xs text-[#1F1F1F] tabular-nums focus:border-[#0B57D0] focus:outline-none"
                            />
                          </label>

                          <label className="flex items-center gap-1.5 text-[11px] text-[#444746]">
                            <span>Bufor (GB)</span>
                            <input
                              type="number"
                              min={0}
                              step="0.1"
                              value={
                                bufferDraftText[acc.id] !== undefined
                                  ? bufferDraftText[acc.id]
                                  : String(bufferGb)
                              }
                              onChange={(e) => {
                                const raw = e.target.value;
                                setBufferDraftText((prev) => ({ ...prev, [acc.id]: raw }));
                                if (raw.trim() === '') {
                                  updateAccountField(acc.id, 'bufferGb', 0);
                                  return;
                                }
                                const n = Number(raw.replace(',', '.'));
                                if (Number.isFinite(n) && n >= 0) {
                                  updateAccountField(acc.id, 'bufferGb', n);
                                }
                              }}
                              onBlur={() => {
                                setBufferDraftText((prev) => {
                                  const copy = { ...prev };
                                  delete copy[acc.id];
                                  return copy;
                                });
                              }}
                              className="w-20 rounded-lg border border-[#C4C7C5] bg-[#F8FAFD] px-2 py-1 text-right font-mono text-[16px] sm:text-xs text-[#1F1F1F] tabular-nums focus:border-[#0B57D0] focus:outline-none"
                            />
                          </label>
                        </div>
                      </div>

                      {acc.additionalFolders && acc.additionalFolders.length > 0 && (
                        <div className="rounded-xl border border-[#C2E7FF] bg-[#EDF2FA] px-3 py-2">
                          <p className="text-[11px] font-medium text-[#001D35]">
                            Podpięte dodatkowe foldery (wspólny limit miejsca)
                          </p>
                          <div className="mt-1.5 flex flex-wrap gap-1.5">
                            {acc.additionalFolders.map((lf) => (
                              <span
                                key={lf.id}
                                className="inline-flex items-center gap-1.5 rounded-full border border-[#C4C7C5] bg-white px-2.5 py-0.5 text-[11px] text-[#1F1F1F]"
                                title={lf.folderId}
                              >
                                <Folder className="h-3 w-3 text-[#0B57D0]" />
                                <span className="max-w-[160px] truncate font-medium">{lf.name}</span>
                                <button
                                  type="button"
                                  onClick={() => removeAdditionalFolder(acc.id, lf.id)}
                                  aria-label={`Odepnij folder ${lf.name}`}
                                  className="rounded-full p-0.5 text-[#5F6368] hover:bg-[#FCE8E6] hover:text-[#D93025]"
                                >
                                  <X className="h-3 w-3" />
                                </button>
                              </span>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {/* Detected Shared Folders */}
            <div className="rounded-xl border border-[#E1E3E1] bg-[#F8FAFD] p-3.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <FolderSearch className="h-4 w-4 text-[#444746]" />
                  <h4 className="text-xs font-semibold text-[#1F1F1F]">Wykryte foldery</h4>
                </div>
                <button
                  type="button"
                  disabled={!status?.configured || detecting}
                  onClick={handleDetectFolders}
                  className="inline-flex items-center gap-1 rounded-full border border-[#C4C7C5] bg-white px-3 py-1 text-[11px] font-medium text-[#1F1F1F] transition-colors hover:bg-[#F0F4F9] disabled:opacity-50 whitespace-nowrap shrink-0"
                >
                  {detecting ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <RefreshCw className="h-3 w-3" />
                  )}
                  Skanuj
                </button>
              </div>

              {detectError &&
                (isDriveApiDisabledError(detectError) ? (
                  <DriveApiHelpBanner
                    compact
                    message={detectError}
                    onRetry={() => void handleDetectFolders()}
                    retryLabel="Skanuj ponownie"
                  />
                ) : (
                  <p className="mt-2 break-words text-xs text-[#D93025]">{detectError}</p>
                ))}

              {!status?.configured ? (
                <p className="mt-2 text-xs text-[#5F6368]">Konto usługi niepołączone.</p>
              ) : detecting ? (
                <p className="mt-2 text-xs text-[#5F6368]">Skanowanie...</p>
              ) : detectedFolders.length === 0 ? (
                <p className="mt-2 text-xs text-[#5F6368]">Brak udostępnionych folderów.</p>
              ) : (
                <div className="mt-2.5 max-h-44 divide-y divide-[#E1E3E1] overflow-y-auto rounded-lg border border-[#E1E3E1] bg-white">
                  {detectedFolders.map((folder) => {
                    const ownerEmail =
                      folder.owners?.[0]?.emailAddress || folder.owners?.[0]?.displayName || '';
                    const normalizedOwner =
                      ownerEmail && ownerEmail !== 'Team Drive'
                        ? ownerEmail.trim().toLowerCase()
                        : '';
                    const mainIdx = draftAccounts.findIndex(
                      (a) => extractFolderIdFromInput(a.folderId) === folder.id
                    );
                    const linkedIdx = draftAccounts.findIndex((a) =>
                      (a.additionalFolders || []).some(
                        (lf) => extractFolderIdFromInput(lf.folderId) === folder.id
                      )
                    );
                    const sameEmailIdx = normalizedOwner
                      ? draftAccounts.findIndex(
                          (a) =>
                            a.folderId.trim().length > 0 &&
                            a.email.trim().toLowerCase() === normalizedOwner
                        )
                      : -1;

                    return (
                      <div
                        key={folder.id}
                        className="flex items-center justify-between gap-2 px-3 py-2 text-xs"
                      >
                        <div className="min-w-0 flex-1">
                          <span className="truncate font-medium text-[#1F1F1F]">{folder.name}</span>
                          {ownerEmail && (
                            <span className="ml-2 truncate text-[11px] text-[#5F6368]">
                              {ownerEmail}
                            </span>
                          )}
                        </div>
                        {mainIdx !== -1 ? (
                          <span className="font-mono text-[11px] font-medium text-[#188038] shrink-0">
                            #{mainIdx + 1}
                          </span>
                        ) : linkedIdx !== -1 ? (
                          <span className="font-mono text-[11px] font-medium text-[#0B57D0] shrink-0">
                            Podpięto pod #{linkedIdx + 1}
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => addDetectedFolderAsAccount(folder)}
                            className="inline-flex items-center gap-1 rounded-full bg-[#C2E7FF] px-2.5 py-0.5 text-[11px] font-medium text-[#001D35] transition-colors hover:bg-[#B3DFFC] shrink-0"
                          >
                            <Plus className="h-3 w-3" />
                            {sameEmailIdx !== -1 ? `Podepnij pod #${sameEmailIdx + 1}` : 'Dodaj'}
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-[#E1E3E1] pt-3.5">
              <button
                type="button"
                onClick={onClose}
                className="rounded-full px-4 py-2 text-xs font-medium text-[#0B57D0] transition-colors hover:bg-[#EDF2FA] whitespace-nowrap shrink-0"
              >
                Anuluj
              </button>
              <button
                type="submit"
                className="rounded-full bg-[#0B57D0] px-5 py-2 text-xs font-medium text-white transition-colors hover:bg-[#0842A0] whitespace-nowrap shrink-0"
              >
                Zapisz
              </button>
            </div>
          </form>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
