import { useEffect, useMemo, useState } from 'react';
import { Copy, Download, Eye, Loader2, Search, X } from 'lucide-react';
import { authorizedFetch, readJsonSafe } from '../firebase';
import type { DriveAccountConfig, DriveFile, SavedFolderRecord } from '../types/drive';
import { downloadAuthorizedFile } from '../utils/authorizedMedia';
import {
  formatBytes,
  formatDate,
  getFileIconMeta,
  isFolder,
  isHiddenCollectionStorageFolder,
} from '../utils/formatters';
import { DriveApiHelpBanner, isDriveApiDisabledError } from './DriveApiHelpBanner';

interface GlobalSearchPanelProps {
  configured: boolean;
  accounts: DriveAccountConfig[];
  savedFolders?: SavedFolderRecord[];
  hiddenItemIds?: Set<string>;
  onPreview: (file: DriveFile, pool?: DriveFile[]) => void;
  onTransferToAccount: (file: DriveFile, targetAccountId: string, mode: 'copy' | 'move') => void;
  onTransferToSavedFolder?: (
    file: DriveFile,
    targetFolderId: string,
    targetLabel: string,
    mode: 'copy' | 'move'
  ) => void;
  onClose: () => void;
}

export function GlobalSearchPanel({
  configured,
  accounts,
  savedFolders = [],
  hiddenItemIds,
  onPreview,
  onTransferToAccount,
  onTransferToSavedFolder,
  onClose,
}: GlobalSearchPanelProps) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<DriveFile[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const validAccounts = useMemo(
    () => accounts.filter((a) => a.folderId.trim().length > 0),
    [accounts]
  );
  const uploadableFolders = useMemo(
    () => savedFolders.filter((f) => f.canUpload && f.id.trim().length > 0),
    [savedFolders]
  );
  const [selectedTargetKey, setSelectedTargetKey] = useState<string>(() => {
    if (validAccounts[0]) return `acc:${validAccounts[0].id}`;
    if (uploadableFolders[0]) return `folder:${uploadableFolders[0].id}`;
    return '';
  });

  useEffect(() => {
    const validKeys = new Set<string>([
      ...validAccounts.map((a) => `acc:${a.id}`),
      ...uploadableFolders.map((f) => `folder:${f.id}`),
    ]);
    if (!validKeys.has(selectedTargetKey)) {
      const nextKey = validAccounts[0]
        ? `acc:${validAccounts[0].id}`
        : uploadableFolders[0]
        ? `folder:${uploadableFolders[0].id}`
        : '';
      if (nextKey !== selectedTargetKey) {
        setSelectedTargetKey(nextKey);
      }
    }
  }, [validAccounts, uploadableFolders, selectedTargetKey]);

  useEffect(() => {
    const trimmed = query.trim();
    if (!configured || !trimmed) {
      setResults([]);
      setError(null);
      return;
    }

    const timer = setTimeout(async () => {
      setLoading(true);
      setError(null);
      try {
        const res = await authorizedFetch(`/api/drive/search-global?q=${encodeURIComponent(trimmed)}`);
        const data = await readJsonSafe<{ files?: DriveFile[]; error?: string }>(
          res,
          'Globalne wyszukiwanie nie powiodło się.'
        );
        if (!res.ok) {
          throw new Error(data.error || 'Globalne wyszukiwanie nie powiodło się.');
        }
        const filtered = (data.files || []).filter((f) => {
          if (isHiddenCollectionStorageFolder(f.name)) return false;
          if (hiddenItemIds?.has(f.id)) return false;
          if (hiddenItemIds && f.parents?.some((p) => hiddenItemIds.has(p))) return false;
          return true;
        });
        setResults(filtered);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Globalne wyszukiwanie nie powiodło się.');
      } finally {
        setLoading(false);
      }
    }, 260);

    return () => clearTimeout(timer);
  }, [query, configured, hiddenItemIds]);

  return (
    <section className="mb-3 rounded-2xl border border-[#E1E3E1] bg-white shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E1E3E1] px-4 py-3">
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          <Search className="h-4 w-4 shrink-0 text-[#0B57D0]" />
          <input
            type="text"
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Szukaj plików jednocześnie we wszystkich podłączonych kontach..."
            className="w-full bg-transparent text-sm text-[#1F1F1F] placeholder-[#5F6368] focus:outline-none"
          />
          {loading && <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[#0B57D0]" />}
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              className="rounded-full p-1 text-[#444746] hover:bg-[#F0F4F9]"
              aria-label="Wyczyść globalne wyszukiwanie"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {(validAccounts.length > 0 || uploadableFolders.length > 0) && (
            <div className="flex items-center gap-1.5 text-xs">
              <span className="hidden text-[#444746] sm:inline">Kopiuj do:</span>
              <select
                value={selectedTargetKey}
                onChange={(e) => setSelectedTargetKey(e.target.value)}
                className="max-w-[220px] rounded-lg border border-[#C4C7C5] bg-white px-2.5 py-1 text-xs text-[#1F1F1F] focus:border-[#0B57D0] focus:outline-none"
              >
                {validAccounts.length > 0 && (
                  <optgroup label="Konta">
                    {validAccounts.map((acc) => {
                      const orderIdx = accounts.findIndex((a) => a.id === acc.id) + 1;
                      return (
                        <option key={`acc:${acc.id}`} value={`acc:${acc.id}`}>
                          #{orderIdx} {acc.email?.trim() || acc.name}
                          {acc.email?.trim() && acc.name && acc.name !== acc.email.trim()
                            ? ` (${acc.name})`
                            : ''}
                        </option>
                      );
                    })}
                  </optgroup>
                )}
                {uploadableFolders.length > 0 && (
                  <optgroup label="Oznaczone foldery">
                    {uploadableFolders.map((folder) => (
                      <option key={`folder:${folder.id}`} value={`folder:${folder.id}`}>
                        {folder.name} ({formatBytes(folder.totalBytes)})
                      </option>
                    ))}
                  </optgroup>
                )}
              </select>
            </div>
          )}

          <button
            type="button"
            onClick={onClose}
            className="rounded-full border border-[#C4C7C5] px-3.5 py-1 text-xs font-medium text-[#444746] transition-colors hover:bg-[#F0F4F9] whitespace-nowrap shrink-0"
          >
            Zamknij
          </button>
        </div>
      </div>

      {error &&
        (isDriveApiDisabledError(error) ? (
          <div className="px-4 pb-3">
            <DriveApiHelpBanner compact message={error} />
          </div>
        ) : (
          <div className="px-4 py-3 text-xs text-[#D93025]">{error}</div>
        ))}

      {!query.trim() ? (
        <div className="px-4 py-3 text-xs text-[#5F6368]">
          Wpisz nazwę pliku, aby przeszukać wszystkie podłączone dyski jednocześnie.
        </div>
      ) : !loading && results.length === 0 ? (
        <div className="px-4 py-4 text-xs text-[#5F6368]">
          Brak pasujących plików dla zapytania &ldquo;{query}&rdquo;.
        </div>
      ) : (
        <div className="max-h-64 divide-y divide-[#E1E3E1] overflow-y-auto">
          {results.map((file) => {
            const { Icon, colorClass } = getFileIconMeta(file.mimeType, file.name);
            const ownerEmail =
              file.owners?.[0]?.emailAddress || file.owners?.[0]?.displayName || 'Udostępniony';
            const folder = isFolder(file.mimeType);
            const previewOk = !folder;

            return (
              <div
                key={file.id}
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-2 text-xs transition-colors hover:bg-[#F0F4F9]"
              >
                <div className="flex min-w-0 flex-1 items-center gap-2.5">
                  <Icon className={`h-4 w-4 shrink-0 ${colorClass}`} />
                  <div className="min-w-0">
                    <p className="truncate font-medium text-[#1F1F1F]">{file.name}</p>
                    <p className="truncate text-[11px] text-[#5F6368]">
                      <span>{ownerEmail}</span>
                      <span aria-hidden="true"> · </span>
                      <span className="font-mono tabular-nums">{formatBytes(file.size)}</span>
                      <span aria-hidden="true"> · </span>
                      <span className="font-mono tabular-nums">{formatDate(file.modifiedTime)}</span>
                    </p>
                  </div>
                </div>

                {!folder && (
                  <div className="flex items-center gap-1.5 shrink-0">
                    {previewOk && (
                      <button
                        type="button"
                        onClick={() => onPreview(file, results)}
                        className="inline-flex items-center gap-1 rounded-full border border-[#C4C7C5] px-2.5 py-1 text-[11px] text-[#1F1F1F] hover:bg-white whitespace-nowrap shrink-0"
                      >
                        <Eye className="h-3 w-3" />
                        Podgląd
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() =>
                        void downloadAuthorizedFile(
                          `/api/drive/preview/${encodeURIComponent(file.id)}?download=1`,
                          file.name
                        )
                      }
                      className="rounded-full border border-[#C4C7C5] p-1.5 text-[#444746] hover:bg-white"
                      title="Pobierz"
                      aria-label="Pobierz"
                    >
                      <Download className="h-3 w-3" />
                    </button>
                    {selectedTargetKey && (
                      <button
                        type="button"
                        onClick={() => {
                          if (selectedTargetKey.startsWith('folder:')) {
                            const folderId = selectedTargetKey.slice('folder:'.length);
                            const f = uploadableFolders.find((item) => item.id === folderId);
                            if (f && onTransferToSavedFolder) {
                              onTransferToSavedFolder(file, f.id, f.name, 'copy');
                            }
                          } else if (selectedTargetKey.startsWith('acc:')) {
                            const accountId = selectedTargetKey.slice('acc:'.length);
                            onTransferToAccount(file, accountId, 'copy');
                          }
                        }}
                        className="inline-flex items-center gap-1 rounded-full bg-[#C2E7FF] px-3 py-1 text-[11px] font-medium text-[#001D35] hover:bg-[#B3DFFC] whitespace-nowrap shrink-0"
                      >
                        <Copy className="h-3 w-3" />
                        Kopiuj
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
