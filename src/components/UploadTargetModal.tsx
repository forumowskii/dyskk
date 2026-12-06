import { useEffect, useMemo, useState } from 'react';
import {
  Check,
  FolderOpen,
  GitFork,
  HardDrive,
  Loader2,
  Upload,
  X,
} from 'lucide-react';
import type {
  AccountStorageInfo,
  DriveAccountConfig,
  SplitFolderMember,
} from '../types/drive';
import { formatBytes } from '../utils/formatters';
import {
  extractUploadBatchFromFiles,
  getUploadBatchSummaryLabel,
  type ExtractedUploadBatch,
  type UploadFileEntry,
} from '../utils/folderUpload';
import { getStrictDriveOAuthForAccount, subscribeDriveOAuthTokens } from '../firebase';

export type SplitStrategy = 'even' | 'free-space' | 'manual';

export interface SplitUploadAssignment {
  accountId: string;
  batch: ExtractedUploadBatch;
}

export type UploadTargetDecision =
  | {
      mode: 'single';
      accountId: string;
      targetFolderId: string;
      targetLabel: string;
      useDirectCurrentFolder: boolean;
      linkWithCurrentPath: boolean;
    }
  | {
      mode: 'split';
      strategy: SplitStrategy;
      assignments: SplitUploadAssignment[];
      linkWithCurrentPath: boolean;
    };

interface UploadTargetModalProps {
  files: File[];
  uploadBatch?: ExtractedUploadBatch;
  accounts: DriveAccountConfig[];
  storageMap: Record<string, AccountStorageInfo>;
  currentFolderTarget?: {
    folderId: string;
    folderName: string;
    accountId: string;
    accountName: string;
    splitTargets?: SplitFolderMember[];
  } | null;
  folderPathLabel?: string;
  defaultAccountId?: string;
  primaryUserEmail?: string;
  onConfirm: (decision: UploadTargetDecision) => void;
  onClose: () => void;
}

function computeAccountFreeBytes(
  acc: DriveAccountConfig,
  storageMap: Record<string, AccountStorageInfo>
): number {
  const info = storageMap[acc.id];
  if (info) return Math.max(0, info.freeBytes);
  const limitBytes = Math.round((acc.quotaLimitGb || 15) * 1024 * 1024 * 1024);
  const usedBytes = Math.round((acc.extraUsedGb || 0) * 1024 * 1024 * 1024);
  const bufferBytes = Math.round((acc.bufferGb || 0) * 1024 * 1024 * 1024);
  return Math.max(0, limitBytes - usedBytes - bufferBytes);
}

function buildAssignmentsForAccounts(
  batch: ExtractedUploadBatch,
  selectedAccountIds: string[],
  strategy: SplitStrategy,
  manualMap: Record<number, string>,
  accounts: DriveAccountConfig[],
  storageMap: Record<string, AccountStorageInfo>
): SplitUploadAssignment[] {
  if (selectedAccountIds.length === 0) return [];

  const accSet = new Set(selectedAccountIds);
  const buckets = new Map<string, UploadFileEntry[]>();
  for (const id of selectedAccountIds) {
    buckets.set(id, []);
  }

  if (strategy === 'even') {
    batch.files.forEach((entry, idx) => {
      const targetId = selectedAccountIds[idx % selectedAccountIds.length];
      buckets.get(targetId)?.push(entry);
    });
  } else if (strategy === 'free-space') {
    const remainingFree = new Map<string, number>();
    for (const id of selectedAccountIds) {
      const acc = accounts.find((a) => a.id === id);
      remainingFree.set(id, acc ? computeAccountFreeBytes(acc, storageMap) : 0);
    }
    const indexed = batch.files.map((entry, idx) => ({
      entry,
      idx,
      size: entry.file.size || 0,
    }));
    indexed.sort((a, b) => b.size - a.size);
    const chosenByIdx = new Array<string>(batch.files.length);

    for (const item of indexed) {
      let bestId = selectedAccountIds[0];
      let bestFree = -Infinity;
      for (const id of selectedAccountIds) {
        const rem = remainingFree.get(id) ?? 0;
        if (rem > bestFree) {
          bestFree = rem;
          bestId = id;
        }
      }
      chosenByIdx[item.idx] = bestId;
      remainingFree.set(bestId, (remainingFree.get(bestId) ?? 0) - item.size);
    }
    batch.files.forEach((entry, idx) => {
      buckets.get(chosenByIdx[idx])?.push(entry);
    });
  } else {
    batch.files.forEach((entry, idx) => {
      const manualId = manualMap[idx];
      const fallbackId = selectedAccountIds[idx % selectedAccountIds.length];
      const targetId = manualId && accSet.has(manualId) ? manualId : fallbackId;
      buckets.get(targetId)?.push(entry);
    });
  }

  const out: SplitUploadAssignment[] = [];
  selectedAccountIds.forEach((accountId, accIdx) => {
    const accFiles = buckets.get(accountId) || [];
    const includeEmptyFolders = accIdx === 0 && batch.emptyFolders.length > 0;
    if (accFiles.length === 0 && !includeEmptyFolders) return;

    const rootNamesSet = new Set<string>();
    for (const entry of accFiles) {
      const slashIdx = entry.relativePath.indexOf('/');
      if (slashIdx > 0) {
        rootNamesSet.add(entry.relativePath.slice(0, slashIdx));
      }
    }
    const emptyFolders = includeEmptyFolders ? batch.emptyFolders : [];
    for (const dir of emptyFolders) {
      const rootSeg = dir.split('/')[0];
      if (rootSeg) rootNamesSet.add(rootSeg);
    }
    const totalBytes = accFiles.reduce((sum, e) => sum + (e.file.size || 0), 0);

    out.push({
      accountId,
      batch: {
        files: accFiles,
        emptyFolders,
        rootFolderNames: Array.from(rootNamesSet),
        totalBytes,
      },
    });
  });

  return out;
}

export function UploadTargetModal({
  files,
  uploadBatch,
  accounts,
  storageMap,
  currentFolderTarget,
  folderPathLabel,
  defaultAccountId,
  primaryUserEmail,
  onConfirm,
  onClose,
}: UploadTargetModalProps) {
  const [, setTokensRevision] = useState(0);
  useEffect(() => subscribeDriveOAuthTokens(() => setTokensRevision((n) => n + 1)), []);

  const validAccounts = useMemo(
    () => accounts.filter((a) => a.folderId.trim().length > 0),
    [accounts]
  );

  const primaryAccountId = useMemo(() => {
    const normPrimary = (primaryUserEmail || '').trim().toLowerCase();
    if (normPrimary) {
      const matched = validAccounts.find(
        (a) => a.email.trim().toLowerCase() === normPrimary
      );
      if (matched) return matched.id;
    }
    return validAccounts[0]?.id || '';
  }, [validAccounts, primaryUserEmail]);

  const effectiveBatch = useMemo(
    () => uploadBatch || extractUploadBatchFromFiles(files),
    [uploadBatch, files]
  );

  const totalUploadBytes = effectiveBatch.totalBytes;
  const canSplit = validAccounts.length >= 2 && effectiveBatch.files.length >= 2;

  const [uploadMode, setUploadMode] = useState<'single' | 'split'>('single');
  const [selectedChoice, setSelectedChoice] = useState<string>(() => {
    if (currentFolderTarget?.folderId) {
      return `current:${currentFolderTarget.folderId}`;
    }
    if (defaultAccountId && validAccounts.some((a) => a.id === defaultAccountId)) {
      return `acc:${defaultAccountId}`;
    }
    let best = validAccounts[0];
    let bestFree = -1;
    for (const acc of validAccounts) {
      const free = computeAccountFreeBytes(acc, storageMap);
      if (free > bestFree) {
        bestFree = free;
        best = acc;
      }
    }
    return best ? `acc:${best.id}` : '';
  });

  const [linkWithCurrentPath, setLinkWithCurrentPath] = useState<boolean>(true);

  const [selectedSplitAccountIds, setSelectedSplitAccountIds] = useState<string[]>(() => {
    const existingSplitAccs = (currentFolderTarget?.splitTargets || [])
      .map((t) => t.accountId)
      .filter((id) => validAccounts.some((a) => a.id === id));
    if (existingSplitAccs.length >= 2) {
      return Array.from(new Set(existingSplitAccs));
    }
    const sorted = [...validAccounts].sort(
      (a, b) => computeAccountFreeBytes(b, storageMap) - computeAccountFreeBytes(a, storageMap)
    );
    return sorted.slice(0, Math.min(2, sorted.length)).map((a) => a.id);
  });

  const [splitStrategy, setSplitStrategy] = useState<SplitStrategy>('even');
  const [manualAccountByIndex, setManualAccountByIndex] = useState<Record<number, string>>({});

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const splitAssignments = useMemo(
    () =>
      buildAssignmentsForAccounts(
        effectiveBatch,
        selectedSplitAccountIds,
        splitStrategy,
        manualAccountByIndex,
        validAccounts,
        storageMap
      ),
    [
      effectiveBatch,
      selectedSplitAccountIds,
      splitStrategy,
      manualAccountByIndex,
      validAccounts,
      storageMap,
    ]
  );

  const assignmentByAccountId = useMemo(() => {
    const map = new Map<string, SplitUploadAssignment>();
    for (const a of splitAssignments) {
      map.set(a.accountId, a);
    }
    return map;
  }, [splitAssignments]);

  const isPickingOtherAccountInsideFolder =
    Boolean(currentFolderTarget?.folderId) &&
    selectedChoice.startsWith('acc:') &&
    selectedChoice.slice('acc:'.length) !== currentFolderTarget?.accountId;

  const toggleSplitAccount = (accountId: string) => {
    setSelectedSplitAccountIds((prev) => {
      if (prev.includes(accountId)) {
        if (prev.length <= 1) return prev;
        return prev.filter((id) => id !== accountId);
      }
      return [...prev, accountId];
    });
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();

    if (uploadMode === 'split' && canSplit) {
      if (selectedSplitAccountIds.length < 2 || splitAssignments.length === 0) return;
      onConfirm({
        mode: 'split',
        strategy: splitStrategy,
        assignments: splitAssignments,
        linkWithCurrentPath,
      });
      return;
    }

    if (!selectedChoice) return;

    if (selectedChoice.startsWith('current:') && currentFolderTarget) {
      onConfirm({
        mode: 'single',
        accountId: currentFolderTarget.accountId,
        targetFolderId: currentFolderTarget.folderId,
        targetLabel: `${currentFolderTarget.accountName} / ${currentFolderTarget.folderName}`,
        useDirectCurrentFolder: true,
        linkWithCurrentPath: true,
      });
      return;
    }

    if (selectedChoice.startsWith('acc:')) {
      const accId = selectedChoice.slice('acc:'.length);
      const acc = validAccounts.find((a) => a.id === accId);
      if (acc) {
        const useDirectSameAcc =
          Boolean(currentFolderTarget?.folderId) && currentFolderTarget?.accountId === acc.id;
        onConfirm({
          mode: 'single',
          accountId: acc.id,
          targetFolderId: useDirectSameAcc && currentFolderTarget ? currentFolderTarget.folderId : acc.folderId,
          targetLabel:
            currentFolderTarget && (useDirectSameAcc || linkWithCurrentPath)
              ? `${acc.email || acc.name} / ${currentFolderTarget.folderName}`
              : acc.email || acc.name,
          useDirectCurrentFolder: useDirectSameAcc,
          linkWithCurrentPath: Boolean(currentFolderTarget?.folderId) && linkWithCurrentPath,
        });
      }
    }
  };

  const splitReady =
    uploadMode === 'split' &&
    selectedSplitAccountIds.length >= 2 &&
    splitAssignments.length > 0;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/45 p-0 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] backdrop-blur-xs sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
    >
      <div className="flex max-h-[90dvh] w-full max-w-xl flex-col overflow-hidden rounded-t-2xl border border-[#E1E3E1] bg-white shadow-2xl sm:rounded-2xl">
        <div className="flex items-center justify-between border-b border-[#E1E3E1] px-5 py-4">
          <div className="flex items-center gap-2.5">
            <Upload className="h-5 w-5 text-[#0B57D0]" />
            <h2 className="text-[15px] font-semibold text-[#1F1F1F]">
              Wybierz miejsce zapisu plików
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Anuluj wysyłanie"
            className="rounded-full p-1.5 text-[#444746] hover:bg-[#F0F4F9]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <div className="flex-1 space-y-3.5 overflow-y-auto p-5">
            {/* Files & target folder path summary */}
            <div className="space-y-1.5 rounded-xl border border-[#E1E3E1] bg-[#F8FAFD] px-3.5 py-2.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="truncate font-medium text-[#1F1F1F]">
                  {getUploadBatchSummaryLabel(effectiveBatch)}
                </span>
                <span className="shrink-0 font-mono tabular-nums text-[#444746]">
                  {formatBytes(totalUploadBytes)}
                </span>
              </div>
              {folderPathLabel && (
                <div className="flex items-center gap-1.5 text-[11px] text-[#444746]">
                  <FolderOpen className="h-3.5 w-3.5 shrink-0 text-[#0B57D0]" />
                  <span className="truncate">
                    Ścieżka docelowa:{' '}
                    <span className="font-medium text-[#1F1F1F]">{folderPathLabel}</span>
                  </span>
                </div>
              )}
            </div>

            {/* Single account vs Multi-account Split segmented toggle */}
            {validAccounts.length >= 2 && (
              <div className="space-y-1.5">
                <div
                  className="grid grid-cols-2 rounded-xl border border-[#E1E3E1] bg-[#F0F4F9] p-1 text-xs font-medium"
                  role="tablist"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={uploadMode === 'single'}
                    onClick={() => setUploadMode('single')}
                    className={`flex min-h-[36px] items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 transition-all ${
                      uploadMode === 'single'
                        ? 'bg-white text-[#0B57D0] shadow-xs'
                        : 'text-[#444746] hover:text-[#1F1F1F]'
                    }`}
                  >
                    <HardDrive className="h-3.5 w-3.5" />
                    <span>Jedno konto</span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    disabled={!canSplit}
                    aria-selected={uploadMode === 'split'}
                    onClick={() => {
                      if (canSplit) setUploadMode('split');
                    }}
                    className={`flex min-h-[36px] items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 transition-all disabled:opacity-45 ${
                      uploadMode === 'split'
                        ? 'bg-white text-[#0B57D0] shadow-xs'
                        : 'text-[#444746] hover:text-[#1F1F1F]'
                    }`}
                  >
                    <GitFork className="h-3.5 w-3.5" />
                    <span>Podziel na konta (Split)</span>
                  </button>
                </div>
                {!canSplit && (
                  <p className="text-[11px] text-[#5F6368]">
                    Tryb Split dzieli partie co najmniej 2 plików pomiędzy wybrane dyski w jednym wspólnym folderze.
                  </p>
                )}
              </div>
            )}

            {uploadMode === 'single' ? (
              <>
                {/* Current folder quick choice if navigated inside or dropped on a folder */}
                {currentFolderTarget && (
                  <button
                    type="button"
                    onClick={() => setSelectedChoice(`current:${currentFolderTarget.folderId}`)}
                    className={`flex w-full items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-left transition-colors ${
                      selectedChoice === `current:${currentFolderTarget.folderId}`
                        ? 'border-[#0B57D0] bg-[#E8F0FE]'
                        : 'border-[#E1E3E1] bg-[#F8FAFD] hover:bg-[#F0F4F9]'
                    }`}
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <FolderOpen className="h-4 w-4 shrink-0 text-[#0B57D0]" />
                      <div className="min-w-0">
                        <p className="truncate text-xs font-semibold text-[#1F1F1F]">
                          Docelowy folder: {currentFolderTarget.folderName}
                        </p>
                        <p className="truncate text-[11px] text-[#444746]">
                          Domyślne konto: {currentFolderTarget.accountName}
                        </p>
                      </div>
                    </div>
                    {storageMap[currentFolderTarget.accountId] && (
                      <span className="shrink-0 font-mono text-[11px] font-semibold tabular-nums text-[#188038]">
                        Wolne: {formatBytes(storageMap[currentFolderTarget.accountId].freeBytes)}
                      </span>
                    )}
                  </button>
                )}

                {/* Account choices with free space indicators */}
                <div className="space-y-2">
                  {validAccounts.length === 0 ? (
                    <p className="py-4 text-center text-xs text-[#444746]">
                      Brak skonfigurowanych folderów. Dodaj je w Ustawieniach.
                    </p>
                  ) : (
                    validAccounts.map((acc, idx) => {
                      const info = storageMap[acc.id];
                      const limitBytes =
                        info?.limitBytes ??
                        Math.round((acc.quotaLimitGb || 15) * 1024 * 1024 * 1024);
                      const usedBytes =
                        info?.usedBytes ??
                        Math.round((acc.extraUsedGb || 0) * 1024 * 1024 * 1024);
                      const bufferBytes =
                        info?.bufferBytes ??
                        Math.round((acc.bufferGb || 0) * 1024 * 1024 * 1024);
                      const freeBytes =
                        info?.freeBytes ?? Math.max(0, limitBytes - usedBytes - bufferBytes);
                      const pct =
                        limitBytes > 0
                          ? Math.min(100, Math.round(((usedBytes + bufferBytes) / limitBytes) * 100))
                          : 0;
                      const notEnoughSpace = info && !info.loading && totalUploadBytes > freeBytes;
                      const readOnlyHint =
                        info && !info.loading && info.canUpload === false && !info.error;
                      const isSelected = selectedChoice === `acc:${acc.id}`;
                      const isPrimaryAcc =
                        acc.id === primaryAccountId ||
                        Boolean(
                          primaryUserEmail &&
                            acc.email.trim().toLowerCase() ===
                              primaryUserEmail.trim().toLowerCase()
                        );
                      const oauthEntry = getStrictDriveOAuthForAccount(
                        acc.id,
                        acc.email,
                        isPrimaryAcc
                      );

                      return (
                        <div
                          key={acc.id}
                          role="button"
                          tabIndex={0}
                          onClick={() => setSelectedChoice(`acc:${acc.id}`)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              setSelectedChoice(`acc:${acc.id}`);
                            }
                          }}
                          className={`w-full cursor-pointer rounded-xl border px-3.5 py-2.5 text-left transition-colors ${
                            isSelected
                              ? 'border-[#0B57D0] bg-[#E8F0FE]'
                              : 'border-[#E1E3E1] bg-[#F8FAFD] hover:bg-[#F0F4F9]'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex min-w-0 items-center gap-2">
                              <HardDrive
                                className={`h-4 w-4 shrink-0 ${
                                  isSelected ? 'text-[#0B57D0]' : 'text-[#444746]'
                                }`}
                              />
                              <span className="truncate text-xs font-semibold text-[#1F1F1F]">
                                #{idx + 1} · {acc.email || acc.name}
                              </span>
                              {acc.email && acc.name && acc.email !== acc.name && (
                                <span className="hidden truncate text-[11px] text-[#5F6368] sm:inline">
                                  ({acc.name})
                                </span>
                              )}
                            </div>

                            {info?.loading ? (
                              <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[#444746]" />
                            ) : (
                              <span
                                className={`shrink-0 font-mono text-[11px] font-semibold tabular-nums ${
                                  notEnoughSpace
                                    ? 'text-[#D93025]'
                                    : pct > 85
                                    ? 'text-[#E37400]'
                                    : 'text-[#188038]'
                                }`}
                              >
                                Wolne: {formatBytes(freeBytes)}
                              </span>
                            )}
                          </div>

                          <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[#E1E3E1]">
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

                          <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#444746]">
                            <span className="font-mono tabular-nums">
                              Wykorzystano {formatBytes(usedBytes)} z {formatBytes(limitBytes)}
                              {bufferBytes > 0 ? ` · Bufor: ${formatBytes(bufferBytes)}` : ''}
                            </span>
                            <div className="flex items-center gap-2">
                              {oauthEntry ? (
                                <span className="text-[10px] font-medium text-[#188038]">
                                  Autoryzacja gotowa
                                </span>
                              ) : (
                                <span className="text-[10px] font-medium text-[#B06000]">
                                  Wymaga logowania konta
                                </span>
                              )}
                              {notEnoughSpace ? (
                                <span className="font-mono text-[#D93025]">Za mało miejsca</span>
                              ) : readOnlyHint ? (
                                <span className="font-mono text-[#E37400]">Sprawdź uprawnienia</span>
                              ) : null}
                            </div>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>

                {/* Preserve folder path when picking another account inside an open folder */}
                {isPickingOtherAccountInsideFolder && currentFolderTarget && (
                  <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-[#C2E7FF] bg-[#EDF2FA]/70 px-3.5 py-2.5 text-xs">
                    <input
                      type="checkbox"
                      checked={linkWithCurrentPath}
                      onChange={(e) => setLinkWithCurrentPath(e.target.checked)}
                      className="mt-0.5 h-4 w-4 rounded border-[#747775] text-[#0B57D0] focus:ring-[#0B57D0]"
                    />
                    <div className="min-w-0">
                      <span className="block font-medium text-[#001D35]">
                        Zachowaj ścieżkę „{currentFolderTarget.folderName}” i połącz w 1 folderze
                      </span>
                      <span className="mt-0.5 block text-[11px] text-[#444746]">
                        Zapisze pliki na wybranym koncie w folderze o tej samej ścieżce i wyświetli je razem w tym folderze.
                      </span>
                    </div>
                  </label>
                )}
              </>
            ) : (
              /* SPLIT MODE */
              <div className="space-y-3.5">
                {/* Split strategy selector */}
                <div className="space-y-1.5">
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-[#5F6368]">
                    Sposób podziału ({effectiveBatch.files.length} plików)
                  </p>
                  <div className="grid grid-cols-3 gap-1.5">
                    {(
                      [
                        { id: 'even', label: 'Po równo (50/50)' },
                        { id: 'free-space', label: 'Wg wolnego miejsca' },
                        { id: 'manual', label: 'Ręcznie' },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setSplitStrategy(opt.id)}
                        className={`rounded-lg border px-2.5 py-2 text-center text-[11px] font-medium transition-colors ${
                          splitStrategy === opt.id
                            ? 'border-[#0B57D0] bg-[#E8F0FE] text-[#0B57D0]'
                            : 'border-[#E1E3E1] bg-[#F8FAFD] text-[#444746] hover:bg-[#F0F4F9]'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Accounts multi-select with live split count + size preview */}
                <div className="space-y-2">
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-[#5F6368]">
                    Konta w podziale ({selectedSplitAccountIds.length} wybrane)
                  </p>
                  {validAccounts.map((acc, idx) => {
                    const checked = selectedSplitAccountIds.includes(acc.id);
                    const freeBytes = computeAccountFreeBytes(acc, storageMap);
                    const assigned = assignmentByAccountId.get(acc.id);
                    const assignedCount = assigned?.batch.files.length || 0;
                    const assignedBytes = assigned?.batch.totalBytes || 0;
                    const exceeds = checked && assignedBytes > freeBytes;

                    return (
                      <button
                        key={acc.id}
                        type="button"
                        onClick={() => toggleSplitAccount(acc.id)}
                        className={`flex w-full items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-left transition-colors ${
                          checked
                            ? 'border-[#0B57D0] bg-[#E8F0FE]'
                            : 'border-[#E1E3E1] bg-[#F8FAFD] hover:bg-[#F0F4F9]'
                        }`}
                      >
                        <div className="flex min-w-0 items-center gap-2.5">
                          <span
                            className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
                              checked
                                ? 'border-[#0B57D0] bg-[#0B57D0] text-white'
                                : 'border-[#747775] bg-white'
                            }`}
                          >
                            {checked && <Check className="h-3 w-3 stroke-[3]" />}
                          </span>
                          <div className="min-w-0">
                            <p className="truncate text-xs font-semibold text-[#1F1F1F]">
                              #{idx + 1} · {acc.email || acc.name}
                            </p>
                            <p className="truncate font-mono text-[11px] tabular-nums text-[#444746]">
                              Wolne: {formatBytes(freeBytes)}
                              {exceeds ? ' · Przekracza limit!' : ''}
                            </p>
                          </div>
                        </div>

                        {checked ? (
                          <span
                            className={`shrink-0 text-right font-mono text-[11px] font-semibold tabular-nums ${
                              exceeds ? 'text-[#D93025]' : 'text-[#0B57D0]'
                            }`}
                          >
                            {assignedCount} pl. · {formatBytes(assignedBytes)}
                          </span>
                        ) : (
                          <span className="shrink-0 text-[11px] text-[#5F6368]">Nie wybrano</span>
                        )}
                      </button>
                    );
                  })}
                  {selectedSplitAccountIds.length < 2 && (
                    <p className="text-[11px] text-[#D93025]">
                      Zaznacz co najmniej 2 konta, aby podzielić pliki.
                    </p>
                  )}
                </div>

                {/* Manual per-file account assignment */}
                {splitStrategy === 'manual' && (
                  <div className="space-y-1.5">
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-[#5F6368]">
                      Przypisanie plików
                    </p>
                    <div className="max-h-48 divide-y divide-[#E1E3E1] overflow-y-auto rounded-xl border border-[#E1E3E1] bg-white">
                      {effectiveBatch.files.map((entry, idx) => {
                        const fallbackId =
                          selectedSplitAccountIds[idx % Math.max(1, selectedSplitAccountIds.length)] ||
                          validAccounts[0]?.id ||
                          '';
                        const currentVal =
                          manualAccountByIndex[idx] &&
                          selectedSplitAccountIds.includes(manualAccountByIndex[idx])
                            ? manualAccountByIndex[idx]
                            : fallbackId;
                        return (
                          <div
                            key={`${entry.relativePath}-${idx}`}
                            className="flex items-center justify-between gap-2 px-3 py-2 text-xs"
                          >
                            <div className="min-w-0 flex-1">
                              <p className="truncate font-medium text-[#1F1F1F]">
                                {entry.relativePath || entry.file.name}
                              </p>
                              <p className="font-mono text-[10px] tabular-nums text-[#5F6368]">
                                {formatBytes(entry.file.size)}
                              </p>
                            </div>
                            <select
                              value={currentVal}
                              onChange={(e) => {
                                const val = e.target.value;
                                setManualAccountByIndex((prev) => ({ ...prev, [idx]: val }));
                              }}
                              aria-label={`Konto dla ${entry.file.name}`}
                              className="max-w-[190px] shrink-0 rounded-lg border border-[#C4C7C5] bg-[#F8FAFD] px-2 py-1 text-[16px] sm:text-xs text-[#1F1F1F] focus:border-[#0B57D0] focus:outline-none"
                            >
                              {selectedSplitAccountIds.map((id) => {
                                const acc = validAccounts.find((a) => a.id === id);
                                if (!acc) return null;
                                return (
                                  <option key={id} value={id}>
                                    {acc.email || acc.name}
                                  </option>
                                );
                              })}
                            </select>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Auto-link folder group notice */}
                {(currentFolderTarget || effectiveBatch.rootFolderNames.length > 0) && (
                  <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-[#C2E7FF] bg-[#EDF2FA]/70 px-3.5 py-2.5 text-xs">
                    <input
                      type="checkbox"
                      checked={linkWithCurrentPath}
                      onChange={(e) => setLinkWithCurrentPath(e.target.checked)}
                      className="mt-0.5 h-4 w-4 rounded border-[#747775] text-[#0B57D0] focus:ring-[#0B57D0]"
                    />
                    <div className="min-w-0">
                      <span className="block font-medium text-[#001D35]">
                        Połącz wszystkie pliki w 1 wspólnym folderze Split
                      </span>
                      <span className="mt-0.5 block text-[11px] text-[#444746]">
                        Pliki zapisane na różnych kontach pozostaną widoczne razem wewnątrz{' '}
                        {currentFolderTarget
                          ? `folderu „${currentFolderTarget.folderName}”`
                          : 'wysyłanego folderu'}
                        .
                      </span>
                    </div>
                  </label>
                )}
              </div>
            )}
          </div>

          <div className="flex items-center justify-end gap-2 border-t border-[#E1E3E1] px-5 py-3.5">
            <button
              type="button"
              onClick={onClose}
              className="rounded-full px-4 py-2 text-xs font-medium text-[#0B57D0] hover:bg-[#EDF2FA]"
            >
              Anuluj
            </button>
            <button
              type="submit"
              disabled={uploadMode === 'split' ? !splitReady : !selectedChoice}
              className="inline-flex items-center gap-1.5 rounded-full bg-[#0B57D0] px-5 py-2 text-xs font-medium text-white hover:bg-[#0842A0] disabled:opacity-40"
            >
              <Upload className="h-3.5 w-3.5" />
              {uploadMode === 'split'
                ? `Podziel i wyślij (${selectedSplitAccountIds.length} konta)`
                : 'Wyślij tutaj'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
