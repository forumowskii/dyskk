import { useEffect, useState } from 'react';
import { AlertTriangle, Copy, Folder, File as FileIcon, Pencil, RefreshCw, X } from 'lucide-react';
import { formatBytes } from '../utils/formatters';

export interface UploadConflictItem {
  kind: 'file' | 'folder';
  name: string;
  existingId: string;
  existingSize?: string;
}

export type UploadConflictResolution =
  | { action: 'replace' }
  | { action: 'keep-both' }
  | { action: 'rename'; singleCustomName?: string };

export function suggestUniqueUploadName(
  originalName: string,
  occupiedLowerNames: Set<string>,
  isFolderItem: boolean
): string {
  const trimmed = originalName.trim() || 'Element';
  const dotIdx = !isFolderItem ? trimmed.lastIndexOf('.') : -1;
  const hasExt = dotIdx > 0;
  const stem = hasExt ? trimmed.slice(0, dotIdx) : trimmed;
  const ext = hasExt ? trimmed.slice(dotIdx) : '';

  let counter = 2;
  while (counter < 1000) {
    const candidate = `${stem} (${counter})${ext}`;
    if (!occupiedLowerNames.has(candidate.toLowerCase())) {
      return candidate;
    }
    counter += 1;
  }
  return `${stem} (${Date.now()})${ext}`;
}

interface UploadConflictModalProps {
  conflicts: UploadConflictItem[];
  existingNamesLower: Set<string>;
  targetLabel: string;
  onResolve: (resolution: UploadConflictResolution) => void;
  onCancel: () => void;
}

export function UploadConflictModal({
  conflicts,
  existingNamesLower,
  targetLabel,
  onResolve,
  onCancel,
}: UploadConflictModalProps) {
  const isSingle = conflicts.length === 1;
  const singleConflict = isSingle ? conflicts[0] : null;
  const [customName, setCustomName] = useState<string>(() =>
    singleConflict
      ? suggestUniqueUploadName(
          singleConflict.name,
          existingNamesLower,
          singleConflict.kind === 'folder'
        )
      : ''
  );
  const [nameError, setNameError] = useState<string | null>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onCancel]);

  const handleRenameSubmit = () => {
    if (!singleConflict) {
      onResolve({ action: 'rename' });
      return;
    }
    const clean = customName.trim();
    if (!clean || clean.length > 255) {
      setNameError('Wpisz nazwę od 1 do 255 znaków.');
      return;
    }
    if (clean.includes('/') || clean.includes('\\')) {
      setNameError('Nazwa nie może zawierać ukośników.');
      return;
    }
    if (existingNamesLower.has(clean.toLowerCase())) {
      setNameError('Element o takiej nazwie już istnieje w tym folderze.');
      return;
    }
    setNameError(null);
    onResolve({ action: 'rename', singleCustomName: clean });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/45 p-0 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] backdrop-blur-xs sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
    >
      <div className="flex max-h-[90dvh] w-full max-w-lg flex-col overflow-hidden rounded-t-2xl border border-[#E1E3E1] bg-white shadow-2xl sm:rounded-2xl">
        <div className="flex items-center justify-between border-b border-[#E1E3E1] px-5 py-4">
          <div className="flex min-w-0 items-center gap-2.5">
            <AlertTriangle className="h-5 w-5 shrink-0 text-[#E37400]" />
            <div className="min-w-0">
              <h2 className="truncate text-[15px] font-semibold text-[#1F1F1F]">
                {isSingle
                  ? 'Element o tej nazwie już istnieje'
                  : `Wykryto duplikaty nazw (${conflicts.length})`}
              </h2>
              <p className="truncate text-[11px] text-[#5F6368]">Folder: {targetLabel}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onCancel}
            aria-label="Anuluj"
            className="rounded-full p-1.5 text-[#444746] hover:bg-[#F0F4F9]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 overflow-y-auto p-5">
          {singleConflict ? (
            <div className="space-y-3">
              <p className="text-xs leading-relaxed text-[#444746]">
                W folderze docelowym znajduje się już{' '}
                {singleConflict.kind === 'folder' ? 'folder' : 'plik'} o nazwie{' '}
                <strong className="font-semibold text-[#1F1F1F]">
                  „{singleConflict.name}”
                </strong>
                {singleConflict.existingSize
                  ? ` (${formatBytes(singleConflict.existingSize)})`
                  : ''}
                . Co chcesz zrobić?
              </p>

              <div>
                <label
                  htmlFor="conflict-rename-input"
                  className="block text-[11px] font-medium text-[#444746]"
                >
                  Nowa nazwa (dla opcji „Zmień nazwę”)
                </label>
                <input
                  id="conflict-rename-input"
                  type="text"
                  value={customName}
                  onChange={(e) => {
                    setCustomName(e.target.value);
                    if (nameError) setNameError(null);
                  }}
                  className="mt-1.5 w-full rounded-lg border border-[#C4C7C5] bg-white px-3 py-2 text-[16px] sm:text-xs text-[#1F1F1F] focus:border-[#0B57D0] focus:outline-none"
                />
                {nameError && <p className="mt-1.5 text-[11px] text-[#D93025]">{nameError}</p>}
              </div>
            </div>
          ) : (
            <div className="space-y-2.5">
              <p className="text-xs leading-relaxed text-[#444746]">
                W folderze docelowym istnieje już {conflicts.length} elementów o takich samych
                nazwach. Wybierz, jak obsłużyć konflikty:
              </p>
              <ul className="max-h-36 divide-y divide-[#E1E3E1] overflow-y-auto rounded-xl border border-[#E1E3E1] bg-[#F8FAFD] text-xs">
                {conflicts.slice(0, 8).map((c) => (
                  <li key={`${c.kind}:${c.existingId}:${c.name}`} className="flex items-center justify-between gap-2 px-3 py-2">
                    <span className="flex min-w-0 items-center gap-2">
                      {c.kind === 'folder' ? (
                        <Folder className="h-3.5 w-3.5 shrink-0 fill-[#444746] text-[#444746]" />
                      ) : (
                        <FileIcon className="h-3.5 w-3.5 shrink-0 text-[#0B57D0]" />
                      )}
                      <span className="truncate font-medium text-[#1F1F1F]">{c.name}</span>
                    </span>
                    {c.existingSize && (
                      <span className="shrink-0 font-mono text-[11px] text-[#5F6368]">
                        {formatBytes(c.existingSize)}
                      </span>
                    )}
                  </li>
                ))}
                {conflicts.length > 8 && (
                  <li className="px-3 py-1.5 text-[11px] text-[#5F6368]">
                    …oraz {conflicts.length - 8} więcej
                  </li>
                )}
              </ul>
              <p className="text-[11px] text-[#5F6368]">
                Opcja „Zmień nazwę” automatycznie doda końcówkę np. (2) do duplikatów.
              </p>
            </div>
          )}

          <div className="flex flex-col gap-2 border-t border-[#E1E3E1] pt-3.5 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
            <button
              type="button"
              onClick={onCancel}
              className="order-last rounded-full px-3.5 py-2 text-xs font-medium text-[#5F6368] hover:bg-[#F0F4F9] sm:order-none"
            >
              Anuluj
            </button>

            <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
              <button
                type="button"
                onClick={() => onResolve({ action: 'keep-both' })}
                className="inline-flex items-center justify-center gap-1.5 rounded-full border border-[#C4C7C5] bg-white px-4 py-2 text-xs font-medium text-[#1F1F1F] hover:bg-[#F0F4F9]"
              >
                <Copy className="h-3.5 w-3.5 text-[#444746]" />
                Zachowaj oba
              </button>

              <button
                type="button"
                onClick={() => onResolve({ action: 'replace' })}
                className="inline-flex items-center justify-center gap-1.5 rounded-full border border-[#F4C7C3] bg-[#FCE8E6] px-4 py-2 text-xs font-medium text-[#B3261E] hover:bg-[#FAD2CF]"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Podmień
              </button>

              <button
                type="button"
                onClick={handleRenameSubmit}
                className="inline-flex items-center justify-center gap-1.5 rounded-full bg-[#0B57D0] px-4 py-2 text-xs font-medium text-white hover:bg-[#0842A0]"
              >
                <Pencil className="h-3.5 w-3.5" />
                Zmień nazwę
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
