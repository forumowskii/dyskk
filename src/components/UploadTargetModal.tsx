import { useEffect, useMemo, useState } from 'react';
import { FolderOpen, HardDrive, Loader2, Upload, X } from 'lucide-react';
import type { AccountStorageInfo, DriveAccountConfig } from '../types/drive';
import { formatBytes } from '../utils/formatters';
import {
  extractUploadBatchFromFiles,
  getUploadBatchSummaryLabel,
  type ExtractedUploadBatch,
} from '../utils/folderUpload';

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
  } | null;
  defaultAccountId?: string;
  onConfirm: (targetFolderId: string, targetLabel: string, accountId: string) => void;
  onClose: () => void;
}

export function UploadTargetModal({
  files,
  uploadBatch,
  accounts,
  storageMap,
  currentFolderTarget,
  defaultAccountId,
  onConfirm,
  onClose,
}: UploadTargetModalProps) {
  const validAccounts = useMemo(
    () => accounts.filter((a) => a.folderId.trim().length > 0),
    [accounts]
  );

  const effectiveBatch = useMemo(
    () => uploadBatch || extractUploadBatchFromFiles(files),
    [uploadBatch, files]
  );

  const totalUploadBytes = effectiveBatch.totalBytes;

  const [selectedChoice, setSelectedChoice] = useState<string>(() => {
    if (currentFolderTarget?.folderId) {
      return `current:${currentFolderTarget.folderId}`;
    }
    if (defaultAccountId && validAccounts.some((a) => a.id === defaultAccountId)) {
      return `acc:${defaultAccountId}`;
    }
    // Prefer the account with the most free space
    let best = validAccounts[0];
    let bestFree = -1;
    for (const acc of validAccounts) {
      const info = storageMap[acc.id];
      const free = info ? info.freeBytes : Number.MAX_SAFE_INTEGER;
      if (free > bestFree) {
        bestFree = free;
        best = acc;
      }
    }
    return best ? `acc:${best.id}` : '';
  });

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedChoice) return;

    if (selectedChoice.startsWith('current:') && currentFolderTarget) {
      onConfirm(
        currentFolderTarget.folderId,
        `${currentFolderTarget.accountName} / ${currentFolderTarget.folderName}`,
        currentFolderTarget.accountId
      );
      return;
    }

    if (selectedChoice.startsWith('acc:')) {
      const accId = selectedChoice.slice('acc:'.length);
      const acc = validAccounts.find((a) => a.id === accId);
      if (acc) {
        onConfirm(acc.folderId, acc.email || acc.name, acc.id);
      }
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/45 p-0 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] backdrop-blur-xs sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
    >
      <div className="flex max-h-[90dvh] w-full max-w-lg flex-col overflow-hidden rounded-t-2xl border border-[#E1E3E1] bg-white shadow-2xl sm:rounded-2xl">
        <div className="flex items-center justify-between border-b border-[#E1E3E1] px-5 py-4">
          <div className="flex items-center gap-2.5">
            <Upload className="h-5 w-5 text-[#0B57D0]" />
            <h2 className="text-[15px] font-semibold text-[#1F1F1F]">Wybierz folder docelowy</h2>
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

        <form onSubmit={handleSubmit} className="space-y-4 p-5">
          {/* Files / folder summary */}
          <div className="flex items-center justify-between rounded-xl border border-[#E1E3E1] bg-[#F8FAFD] px-3.5 py-2.5 text-xs">
            <span className="truncate font-medium text-[#1F1F1F]">
              {getUploadBatchSummaryLabel(effectiveBatch)}
            </span>
            <span className="ml-3 font-mono tabular-nums text-[#444746] shrink-0">
              {formatBytes(totalUploadBytes)}
            </span>
          </div>

          {/* Current folder quick choice if navigated inside a subfolder */}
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
                <FolderOpen className="h-4 w-4 shrink-0 text-[#444746]" />
                <div className="min-w-0">
                  <p className="truncate text-xs font-semibold text-[#1F1F1F]">
                    Otwarty folder: {currentFolderTarget.folderName}
                  </p>
                  <p className="truncate text-[11px] text-[#444746]">
                    {currentFolderTarget.accountName}
                  </p>
                </div>
              </div>
              {storageMap[currentFolderTarget.accountId] && (
                <span className="font-mono text-[11px] font-semibold tabular-nums text-[#188038] shrink-0">
                  Wolne: {formatBytes(storageMap[currentFolderTarget.accountId].freeBytes)}
                </span>
              )}
            </button>
          )}

          {/* Account choices with free space indicators */}
          <div className="max-h-72 space-y-2 overflow-y-auto pr-1">
            {validAccounts.length === 0 ? (
              <p className="py-4 text-center text-xs text-[#444746]">
                Brak skonfigurowanych folderów. Dodaj je w Ustawieniach.
              </p>
            ) : (
              validAccounts.map((acc, idx) => {
                const info = storageMap[acc.id];
                const limitBytes =
                  info?.limitBytes ?? Math.round((acc.quotaLimitGb || 15) * 1024 * 1024 * 1024);
                const usedBytes =
                  info?.usedBytes ?? Math.round((acc.extraUsedGb || 0) * 1024 * 1024 * 1024);
                const bufferBytes =
                  info?.bufferBytes ?? Math.round((acc.bufferGb || 0) * 1024 * 1024 * 1024);
                const freeBytes =
                  info?.freeBytes ?? Math.max(0, limitBytes - usedBytes - bufferBytes);
                const pct =
                  limitBytes > 0
                    ? Math.min(100, Math.round(((usedBytes + bufferBytes) / limitBytes) * 100))
                    : 0;
                const notEnoughSpace = info && !info.loading && totalUploadBytes > freeBytes;
                const readOnlyHint = info && !info.loading && info.canUpload === false && !info.error;
                const isSelected = selectedChoice === `acc:${acc.id}`;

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
                          #{idx + 1} · {acc.name}
                        </span>
                        {acc.additionalFolders && acc.additionalFolders.length > 0 && (
                          <span className="rounded-full bg-[#C2E7FF] px-1.5 py-0.5 text-[10px] font-medium text-[#001D35] shrink-0">
                            +{acc.additionalFolders.length} fold.
                          </span>
                        )}
                        {acc.email && (
                          <span className="hidden truncate text-[11px] text-[#5F6368] sm:inline">
                            ({acc.email})
                          </span>
                        )}
                      </div>

                      {info?.loading ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-[#444746] shrink-0" />
                      ) : (
                        <span
                          className={`font-mono text-[11px] font-semibold tabular-nums shrink-0 ${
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

                    {/* Storage progress bar */}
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

          <div className="flex items-center justify-end gap-2 border-t border-[#E1E3E1] pt-3.5">
            <button
              type="button"
              onClick={onClose}
              className="rounded-full px-4 py-2 text-xs font-medium text-[#0B57D0] hover:bg-[#EDF2FA]"
            >
              Anuluj
            </button>
            <button
              type="submit"
              disabled={!selectedChoice}
              className="inline-flex items-center gap-1.5 rounded-full bg-[#0B57D0] px-5 py-2 text-xs font-medium text-white hover:bg-[#0842A0] disabled:opacity-40"
            >
              <Upload className="h-3.5 w-3.5" />
              Wyślij tutaj
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
