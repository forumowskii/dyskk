import { useEffect, useState } from 'react';
import {
  AlertCircle,
  Check,
  Copy,
  ExternalLink,
  FolderPlus,
  HardDrive,
  Info,
  Link2,
  Loader2,
  Pencil,
  Trash2,
  UserPlus,
  X,
} from 'lucide-react';
import type { DriveFile } from '../types/drive';
import {
  formatBytes,
  formatDate,
  getFileIconMeta,
  getSafeDriveExternalUrl,
  isFolder,
} from '../utils/formatters';

const GIB_BYTES = 1024 * 1024 * 1024;

function formatFreeGbLabel(freeBytes?: number): string {
  if (typeof freeBytes !== 'number' || !Number.isFinite(freeBytes) || freeBytes < 0) {
    return '—';
  }
  const gb = freeBytes / GIB_BYTES;
  if (gb >= 0.1) {
    return `${gb.toFixed(2)} GB`;
  }
  return `${formatBytes(freeBytes)} (${gb.toFixed(2)} GB)`;
}

export interface FolderAccountOption {
  id: string;
  name: string;
  email?: string;
  freeBytes?: number;
  limitBytes?: number;
}

interface TextPromptModalProps {
  mode: 'create-folder' | 'rename';
  accountLabel: string;
  accountEmail?: string;
  accountFreeBytes?: number;
  targetFile?: DriveFile;
  accountOptions?: FolderAccountOption[];
  initialAccountId?: string;
  busy: boolean;
  onConfirm: (name: string, selectedAccountId?: string) => Promise<void>;
  onClose: () => void;
}

export function TextPromptModal({
  mode,
  accountLabel,
  accountEmail,
  accountFreeBytes,
  targetFile,
  accountOptions,
  initialAccountId,
  busy,
  onConfirm,
  onClose,
}: TextPromptModalProps) {
  const [value, setValue] = useState(mode === 'rename' ? targetFile?.name || '' : '');
  const [selectedAccountId, setSelectedAccountId] = useState(
    initialAccountId || accountOptions?.[0]?.id || ''
  );
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [busy, onClose]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = value.trim();
    if (!trimmed) {
      setError('Wpisz nazwę.');
      return;
    }
    setError(null);
    await onConfirm(trimmed, selectedAccountId || undefined);
  };

  const showAccountSelect =
    mode === 'create-folder' && Array.isArray(accountOptions) && accountOptions.length > 1;
  const activeOption =
    accountOptions?.find((opt) => opt.id === selectedAccountId) || accountOptions?.[0];
  const displayEmail =
    activeOption?.email?.trim() ||
    accountEmail?.trim() ||
    activeOption?.name ||
    accountLabel;
  const displayFreeBytes =
    typeof activeOption?.freeBytes === 'number' ? activeOption.freeBytes : accountFreeBytes;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
    >
      <div className="w-full max-w-md rounded-2xl border border-[#E1E3E1] bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b border-[#E1E3E1] px-5 py-4">
          <div className="flex min-w-0 items-center gap-2.5">
            {mode === 'create-folder' ? (
              <FolderPlus className="h-5 w-5 shrink-0 text-[#444746]" />
            ) : (
              <Pencil className="h-5 w-5 shrink-0 text-[#0B57D0]" />
            )}
            <div className="min-w-0">
              <h3 className="truncate text-[15px] font-semibold text-[#1F1F1F]">
                {mode === 'create-folder' ? 'Nowy folder' : `Zmiana nazwy (${accountLabel})`}
              </h3>
              {mode === 'create-folder' && (
                <p className="truncate text-[11px] text-[#5F6368]">
                  {displayEmail}
                  {typeof displayFreeBytes === 'number'
                    ? ` · wolne: ${formatFreeGbLabel(displayFreeBytes)}`
                    : ''}
                </p>
              )}
            </div>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="rounded-full p-1.5 text-[#444746] transition-colors hover:bg-[#F0F4F9] disabled:opacity-50"
            aria-label="Zamknij okno"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 p-5">
          {mode === 'create-folder' && showAccountSelect && accountOptions && (
            <div>
              <label
                className="block text-xs font-medium text-[#444746]"
                htmlFor="drive-folder-account"
              >
                Konto docelowe (e-mail i wolne GB)
              </label>
              <select
                id="drive-folder-account"
                value={selectedAccountId}
                onChange={(e) => setSelectedAccountId(e.target.value)}
                className="mt-1.5 w-full rounded-lg border border-[#C4C7C5] bg-white px-3 py-2 text-[16px] sm:text-xs text-[#1F1F1F] focus:border-[#0B57D0] focus:outline-none"
              >
                {accountOptions.map((opt) => {
                  const mailOrName = opt.email?.trim() || opt.name;
                  const freeLabel =
                    typeof opt.freeBytes === 'number'
                      ? ` — wolne: ${formatFreeGbLabel(opt.freeBytes)}`
                      : '';
                  return (
                    <option key={opt.id} value={opt.id}>
                      {mailOrName}
                      {freeLabel}
                    </option>
                  );
                })}
              </select>
            </div>
          )}

          {mode === 'create-folder' && (
            <div className="flex items-center justify-between gap-2 rounded-xl border border-[#E1E3E1] bg-[#F8FAFD] px-3.5 py-2.5 text-xs">
              <div className="min-w-0">
                <span className="block text-[11px] text-[#5F6368]">Konto Google Drive</span>
                <span className="block truncate font-medium text-[#1F1F1F]">{displayEmail}</span>
              </div>
              {typeof displayFreeBytes === 'number' && (
                <div className="shrink-0 text-right">
                  <span className="block text-[11px] text-[#5F6368]">Pozostało</span>
                  <span className="font-mono text-xs font-semibold tabular-nums text-[#188038]">
                    {formatFreeGbLabel(displayFreeBytes)}
                  </span>
                </div>
              )}
            </div>
          )}

          <div>
            <label className="block text-xs font-medium text-[#444746]" htmlFor="drive-item-name">
              {mode === 'create-folder' ? 'Nazwa folderu' : 'Nowa nazwa'}
            </label>
            <input
              id="drive-item-name"
              type="text"
              autoFocus
              value={value}
              onChange={(e) => setValue(e.target.value)}
              placeholder={mode === 'create-folder' ? 'np. Dokumentacja Q4' : 'Wpisz nową nazwę'}
              className="mt-1.5 w-full rounded-lg border border-[#C4C7C5] bg-white px-3 py-2 text-[16px] sm:text-sm text-[#1F1F1F] placeholder-[#747775] focus:border-[#0B57D0] focus:outline-none"
            />
            {error && <p className="mt-2 text-xs text-[#D93025]">{error}</p>}
          </div>

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              disabled={busy}
              onClick={onClose}
              className="rounded-full px-4 py-2 text-xs font-medium text-[#0B57D0] transition-colors hover:bg-[#EDF2FA] whitespace-nowrap shrink-0"
            >
              Anuluj
            </button>
            <button
              type="submit"
              disabled={busy}
              className="inline-flex items-center gap-2 rounded-full bg-[#0B57D0] px-5 py-2 text-xs font-medium text-white transition-colors hover:bg-[#0842A0] disabled:opacity-60 whitespace-nowrap shrink-0"
            >
              {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {mode === 'create-folder' ? 'Utwórz' : 'Zapisz'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

interface ConfirmTrashModalProps {
  accountLabel: string;
  files: DriveFile[];
  busy: boolean;
  onConfirm: () => Promise<void>;
  onClose: () => void;
}

export function ConfirmTrashModal({
  accountLabel,
  files,
  busy,
  onConfirm,
  onClose,
}: ConfirmTrashModalProps) {
  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [busy, onClose]);

  const singleFile = files.length === 1 ? files[0] : null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
    >
      <div className="w-full max-w-md rounded-2xl border border-[#E1E3E1] bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b border-[#E1E3E1] px-5 py-4">
          <div className="flex min-w-0 items-center gap-2.5">
            <Trash2 className="h-5 w-5 shrink-0 text-[#D93025]" />
            <h3 className="truncate text-[15px] font-semibold text-[#1F1F1F]">
              Przenieś do kosza ({accountLabel})
            </h3>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="rounded-full p-1.5 text-[#444746] transition-colors hover:bg-[#F0F4F9] disabled:opacity-50"
            aria-label="Zamknij okno"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-5">
          {singleFile ? (
            <p className="text-sm text-[#1F1F1F]">
              Czy na pewno chcesz przenieść element{' '}
              <span className="font-semibold">{singleFile.name}</span> do kosza?
            </p>
          ) : (
            <div className="space-y-2">
              <p className="text-sm text-[#1F1F1F]">
                Czy na pewno chcesz przenieść zaznaczone elementy ({files.length}) do kosza?
              </p>
              <ul className="max-h-32 space-y-1 overflow-y-auto rounded-lg border border-[#E1E3E1] bg-[#F8FAFD] px-3 py-2 text-xs text-[#444746]">
                {files.slice(0, 6).map((item) => (
                  <li key={item.id} className="truncate">
                    • {item.name}
                  </li>
                ))}
                {files.length > 6 && (
                  <li className="text-[#5F6368]">…oraz {files.length - 6} więcej</li>
                )}
              </ul>
            </div>
          )}
          <p className="mt-2 text-xs text-[#444746]">
            Jeśli konto nie ma uprawnień właściciela do kosza, element zostanie odpięty z
            udostępnionego folderu.
          </p>

          <div className="mt-5 flex items-center justify-end gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={onClose}
              className="rounded-full px-4 py-2 text-xs font-medium text-[#0B57D0] transition-colors hover:bg-[#EDF2FA] whitespace-nowrap shrink-0"
            >
              Anuluj
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={onConfirm}
              className="inline-flex items-center gap-2 rounded-full bg-[#D93025] px-5 py-2 text-xs font-medium text-white transition-colors hover:bg-[#B3261E] disabled:opacity-60 whitespace-nowrap shrink-0"
            >
              {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Przenieś do kosza
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

interface ShareModalProps {
  file: DriveFile;
  busy: boolean;
  onConfirm: (recipientEmail: string, role: 'reader' | 'writer') => Promise<void>;
  onShareAnyoneLink?: (role: 'reader' | 'writer') => Promise<void>;
  onCopyLink: () => void;
  onClose: () => void;
}

export function ShareModal({
  file,
  busy,
  onConfirm,
  onShareAnyoneLink,
  onCopyLink,
  onClose,
}: ShareModalProps) {
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<'reader' | 'writer'>('reader');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [busy, onClose]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = email.trim().toLowerCase();
    if (!trimmed || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      setError('Wpisz prawidłowy adres e-mail odbiorcy.');
      return;
    }
    setError(null);
    await onConfirm(trimmed, role);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/45 p-0 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] backdrop-blur-xs sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
    >
      <div className="w-full max-w-md rounded-t-2xl border border-[#E1E3E1] bg-white shadow-2xl sm:rounded-2xl">
        <div className="flex items-center justify-between border-b border-[#E1E3E1] px-5 py-4">
          <div className="flex min-w-0 items-center gap-2.5">
            <UserPlus className="h-5 w-5 shrink-0 text-[#0B57D0]" />
            <h3 className="truncate text-[15px] font-semibold text-[#1F1F1F]">
              Udostępnij „{file.name}”
            </h3>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="rounded-full p-1.5 text-[#444746] transition-colors hover:bg-[#F0F4F9] disabled:opacity-50"
            aria-label="Zamknij okno"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 p-5">
          <div>
            <label className="block text-xs font-medium text-[#444746]" htmlFor="share-email">
              Adres e-mail osoby
            </label>
            <input
              id="share-email"
              type="email"
              autoFocus
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="np. znajomy@gmail.com"
              className="mt-1.5 w-full rounded-lg border border-[#C4C7C5] bg-white px-3 py-2 text-[16px] sm:text-sm text-[#1F1F1F] placeholder-[#747775] focus:border-[#0B57D0] focus:outline-none"
            />
            <p className="mt-1.5 text-[11px] text-[#5F6368]">
              Nada uprawnienia na Dysku Google i doda element do zakładki „Udostępnione mnie” u
              odbiorcy.
            </p>
          </div>

          <div>
            <label className="block text-xs font-medium text-[#444746]" htmlFor="share-role">
              Uprawnienia
            </label>
            <select
              id="share-role"
              value={role}
              onChange={(e) => setRole(e.target.value === 'writer' ? 'writer' : 'reader')}
              className="mt-1.5 w-full rounded-lg border border-[#C4C7C5] bg-white px-3 py-2 text-[16px] sm:text-sm text-[#1F1F1F] focus:border-[#0B57D0] focus:outline-none"
            >
              <option value="reader">Przeglądający (podgląd i pobieranie)</option>
              <option value="writer">Edytor (pełny dostęp)</option>
            </select>
          </div>

          {onShareAnyoneLink && (
            <div className="rounded-xl border border-[#E1E3E1] bg-[#F8FAFD] p-3">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-xs font-medium text-[#1F1F1F]">Udostępnianie linkiem</p>
                  <p className="text-[11px] text-[#5F6368]">
                    Każda osoba posiadająca link otworzy element na Dysku Google.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void onShareAnyoneLink(role)}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-[#0B57D0] bg-white px-3 py-1.5 text-[11px] font-medium text-[#0B57D0] hover:bg-[#E8F0FE] disabled:opacity-50"
                >
                  <Link2 className="h-3.5 w-3.5" />
                  Włącz i kopiuj link
                </button>
              </div>
            </div>
          )}

          {error && <p className="text-xs text-[#D93025]">{error}</p>}

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#E1E3E1] pt-3.5">
            <button
              type="button"
              disabled={busy}
              onClick={onCopyLink}
              className="inline-flex items-center gap-1.5 rounded-full border border-[#C4C7C5] bg-white px-3.5 py-2 text-xs font-medium text-[#0B57D0] hover:bg-[#F0F4F9]"
            >
              <Link2 className="h-3.5 w-3.5" />
              Kopiuj link
            </button>

            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={onClose}
                className="rounded-full px-4 py-2 text-xs font-medium text-[#0B57D0] hover:bg-[#EDF2FA]"
              >
                Anuluj
              </button>
              <button
                type="submit"
                disabled={busy}
                className="inline-flex items-center gap-2 rounded-full bg-[#0B57D0] px-5 py-2 text-xs font-medium text-white hover:bg-[#0842A0] disabled:opacity-60"
              >
                {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Udostępnij
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}

interface FileInfoModalProps {
  file: DriveFile;
  accountOptions?: FolderAccountOption[];
  currentAccountId?: string;
  folderPathDisplay?: string | null;
  folderPathLoading?: boolean;
  isSplitFolder?: boolean;
  splitAccountLabels?: string[];
  fileStorageAccountLabel?: string;
  isConfiguredRoot?: boolean;
  isVirtualCollectionItem?: boolean;
  transferBusy?: boolean;
  transferError?: string | null;
  onChangeFolderAccount?: (
    targetAccountId: string,
    options: { permanentDeleteSource: boolean }
  ) => Promise<void>;
  onClose: () => void;
}

export function FileInfoModal({
  file,
  accountOptions,
  currentAccountId,
  folderPathDisplay,
  folderPathLoading = false,
  isSplitFolder = false,
  splitAccountLabels,
  fileStorageAccountLabel,
  isConfiguredRoot = false,
  isVirtualCollectionItem = false,
  transferBusy = false,
  transferError = null,
  onChangeFolderAccount,
  onClose,
}: FileInfoModalProps) {
  const [copiedId, setCopiedId] = useState(false);
  const { Icon, colorClass, label } = getFileIconMeta(
    file.mimeType,
    file.name,
    file.shortcutDetails
  );
  const folder = isFolder(file.mimeType, file.shortcutDetails);
  const owner =
    file.owners?.[0]?.displayName ||
    file.owners?.[0]?.emailAddress ||
    file.sourceAccountEmail ||
    '—';
  const driveLink = getSafeDriveExternalUrl(file.webViewLink, file.id, folder);

  const [selectedAccountId, setSelectedAccountId] = useState<string>(() => {
    const initialOther = accountOptions?.find((opt) => opt.id !== currentAccountId);
    return currentAccountId || initialOther?.id || accountOptions?.[0]?.id || '';
  });
  const [permanentDeleteSource, setPermanentDeleteSource] = useState(false);

  useEffect(() => {
    setSelectedAccountId((prev) => {
      if (prev && accountOptions?.some((opt) => opt.id === prev)) return prev;
      return currentAccountId || accountOptions?.[0]?.id || '';
    });
  }, [currentAccountId, accountOptions, file.id]);

  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !transferBusy) onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [onClose, transferBusy]);

  const handleCopyId = async () => {
    try {
      await navigator.clipboard.writeText(file.id);
      setCopiedId(true);
      setTimeout(() => setCopiedId(false), 1800);
    } catch {
      // Clipboard blocked
    }
  };

  const isExternalCollectionOnly =
    file.storageOrigin === 'external' || file.id.startsWith('ext-');
  const isDriveCopyCollectionItem =
    file.storageOrigin === 'drive-copy' ||
    (isVirtualCollectionItem && !isExternalCollectionOnly);

  const canSwitchFolderAccount =
    folder &&
    !isConfiguredRoot &&
    !isVirtualCollectionItem &&
    !isExternalCollectionOnly &&
    Boolean(onChangeFolderAccount) &&
    Array.isArray(accountOptions) &&
    accountOptions.length > 1;

  const selectedAccount = accountOptions?.find((opt) => opt.id === selectedAccountId);
  const isSameSingleAccount = Boolean(
    !isSplitFolder && currentAccountId && selectedAccountId === currentAccountId
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/45 p-0 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] backdrop-blur-xs sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
    >
      <div className="max-h-[92dvh] w-full max-w-md overflow-y-auto rounded-t-3xl border border-[#E1E3E1] bg-white shadow-2xl sm:rounded-2xl">
        <div className="flex justify-center pt-2.5 sm:hidden" aria-hidden="true">
          <div className="h-1 w-10 rounded-full bg-[#C4C7C5]" />
        </div>
        <div className="flex items-center justify-between border-b border-[#E1E3E1] px-5 py-3.5 sm:py-4">
          <div className="flex min-w-0 items-center gap-2.5">
            <Info className="h-5 w-5 shrink-0 text-[#0B57D0]" />
            <h3 className="truncate text-[15px] font-semibold text-[#1F1F1F]">
              Informacje o {folder ? 'folderze' : 'pliku'}
            </h3>
          </div>
          <button
            type="button"
            disabled={transferBusy}
            onClick={onClose}
            className="flex h-10 w-10 items-center justify-center rounded-full text-[#444746] hover:bg-[#F0F4F9] disabled:opacity-45"
            aria-label="Zamknij okno"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 p-5">
          <div className="flex items-center gap-3 rounded-xl border border-[#E1E3E1] bg-[#F8FAFD] p-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-[#E1E3E1] bg-white">
              <Icon
                className={`h-5 w-5 ${folder ? 'fill-[#444746] text-[#444746]' : colorClass}`}
              />
            </div>
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold text-[#1F1F1F]">{file.name}</p>
              <p className="text-xs text-[#5F6368]">{label}</p>
            </div>
          </div>

          <dl className="space-y-2.5 text-xs">
            <div className="flex items-center justify-between gap-4 border-b border-[#F0F4F9] pb-2">
              <dt className="text-[#5F6368]">Rozmiar</dt>
              <dd className="font-mono font-medium text-[#1F1F1F] tabular-nums">
                {folder ? 'Folder' : formatBytes(file.size)}
              </dd>
            </div>
            {(isExternalCollectionOnly || isDriveCopyCollectionItem) && (
              <div className="flex items-start justify-between gap-4 border-b border-[#F0F4F9] pb-2">
                <dt className="shrink-0 text-[#5F6368]">Przechowywanie</dt>
                <dd className="min-w-0 text-right font-medium text-[#0B57D0]">
                  {isExternalCollectionOnly
                    ? 'Wyłącznie w folderze z kodem (brak na Dysku Google)'
                    : 'Zduplikowana kopia w wydzielonym folderze z kodem'}
                </dd>
              </div>
            )}
            {folder && !isVirtualCollectionItem && !isExternalCollectionOnly && (
              <div className="flex items-start justify-between gap-4 border-b border-[#F0F4F9] pb-2">
                <dt className="shrink-0 text-[#5F6368]">Ścieżka</dt>
                <dd className="min-w-0 text-right font-mono text-[11px] font-medium text-[#1F1F1F] break-all">
                  {folderPathLoading ? (
                    <span className="inline-flex items-center gap-1.5 text-[#5F6368]">
                      <Loader2 className="h-3 w-3 animate-spin" />
                      Sprawdzanie...
                    </span>
                  ) : (
                    folderPathDisplay || `/${file.name}`
                  )}
                </dd>
              </div>
            )}
            <div className="flex items-center justify-between gap-4 border-b border-[#F0F4F9] pb-2">
              <dt className="text-[#5F6368]">Zmodyfikowano</dt>
              <dd className="font-medium text-[#1F1F1F] tabular-nums">
                {formatDate(file.modifiedTime)}
              </dd>
            </div>
            {!isExternalCollectionOnly && (
              <div className="flex items-center justify-between gap-4 border-b border-[#F0F4F9] pb-2">
                <dt className="text-[#5F6368]">Konto</dt>
                <dd className="truncate font-medium text-[#1F1F1F]">
                  {folder && isSplitFolder && splitAccountLabels && splitAccountLabels.length > 1
                    ? splitAccountLabels.join(' · ')
                    : fileStorageAccountLabel ||
                      file.sourceAccountEmail ||
                      file.sourceAccountName ||
                      'Dysk'}
                </dd>
              </div>
            )}
            {splitAccountLabels && splitAccountLabels.length > 1 && !isExternalCollectionOnly && (
              <div className="flex items-start justify-between gap-4 border-b border-[#F0F4F9] pb-2">
                <dt className="shrink-0 text-[#5F6368]">Podział (Split)</dt>
                <dd className="min-w-0 text-right font-medium text-[#0B57D0]">
                  {folder ? (
                    <span>
                      Folder rozdzielony na {splitAccountLabels.length} kont:{' '}
                      <span className="text-[#1F1F1F]">{splitAccountLabels.join(', ')}</span>
                    </span>
                  ) : (
                    <span>
                      Plik na koncie:{' '}
                      <span className="text-[#1F1F1F]">
                        {fileStorageAccountLabel ||
                          file.sourceAccountEmail ||
                          file.sourceAccountName ||
                          'Dysk'}
                      </span>
                      <span className="mt-0.5 block text-[11px] text-[#5F6368]">
                        Folder współdzielony (Split): {splitAccountLabels.join(', ')}
                      </span>
                    </span>
                  )}
                </dd>
              </div>
            )}
            {!isExternalCollectionOnly && (
              <div className="flex items-center justify-between gap-4 border-b border-[#F0F4F9] pb-2">
                <dt className="text-[#5F6368]">Właściciel</dt>
                <dd className="truncate font-medium text-[#1F1F1F]">{owner}</dd>
              </div>
            )}
            {file.sharedByEmail && (
              <div className="flex items-center justify-between gap-4 border-b border-[#F0F4F9] pb-2">
                <dt className="text-[#5F6368]">Udostępnione przez</dt>
                <dd className="truncate font-medium text-[#0B57D0]">{file.sharedByEmail}</dd>
              </div>
            )}
            <div className="flex items-center justify-between gap-2 pb-1">
              <dt className="shrink-0 text-[#5F6368]">ID elementu</dt>
              <dd className="flex min-w-0 items-center gap-1.5">
                <code className="truncate font-mono text-[11px] text-[#444746]">{file.id}</code>
                <button
                  type="button"
                  onClick={() => void handleCopyId()}
                  className="rounded-full p-1 text-[#444746] hover:bg-[#F0F4F9]"
                  title="Kopiuj ID"
                >
                  {copiedId ? (
                    <Check className="h-3.5 w-3.5 text-[#188038]" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                </button>
              </dd>
            </div>
          </dl>

          {folder && isConfiguredRoot && (
            <p className="border-t border-[#E1E3E1] pt-3 text-xs text-[#5F6368]">
              To główny folder konta skonfigurowany w Ustawieniach — nie można przenieść samego
              katalogu głównego na inne konto.
            </p>
          )}

          {canSwitchFolderAccount && accountOptions && onChangeFolderAccount && (
            <div className="space-y-3 border-t border-[#E1E3E1] pt-4">
              <div>
                <label
                  htmlFor="folder-info-target-account"
                  className="block text-xs font-semibold text-[#1F1F1F]"
                >
                  Zmień konto przechowywania
                </label>
                <p className="mt-0.5 text-[11px] text-[#5F6368]">
                  Przeniesie folder i całą zawartość na wybrane konto z zachowaniem ścieżki{' '}
                  <span className="font-mono text-[#1F1F1F]">
                    {folderPathDisplay || `/${file.name}`}
                  </span>{' '}
                  oraz usunie go z obecnego konta.
                </p>
                <select
                  id="folder-info-target-account"
                  disabled={transferBusy}
                  value={selectedAccountId}
                  onChange={(e) => setSelectedAccountId(e.target.value)}
                  className="mt-2 w-full rounded-lg border border-[#C4C7C5] bg-white px-3 py-2 text-[16px] text-[#1F1F1F] focus:border-[#0B57D0] focus:outline-none disabled:opacity-60 sm:text-xs"
                >
                  {accountOptions.map((opt) => {
                    const mailOrName = opt.email?.trim() || opt.name;
                    const freeLabel =
                      typeof opt.freeBytes === 'number'
                        ? ` — wolne: ${formatFreeGbLabel(opt.freeBytes)}`
                        : '';
                    const isCurr = Boolean(currentAccountId && opt.id === currentAccountId);
                    return (
                      <option key={opt.id} value={opt.id}>
                        {mailOrName}
                        {freeLabel}
                        {isCurr ? ' (obecne)' : ''}
                      </option>
                    );
                  })}
                </select>
              </div>

              <label className="flex cursor-pointer items-start gap-2 text-[11px] text-[#444746]">
                <input
                  type="checkbox"
                  disabled={transferBusy}
                  checked={permanentDeleteSource}
                  onChange={(e) => setPermanentDeleteSource(e.target.checked)}
                  className="mt-0.5 h-3.5 w-3.5 rounded border-[#747775] text-[#0B57D0] focus:ring-[#0B57D0]"
                />
                <span>
                  Usuń trwale z konta źródłowego po skopiowaniu (zwalnia miejsce od razu zamiast
                  przenoszenia do Kosza)
                </span>
              </label>

              {transferError && (
                <div className="flex items-start gap-2 rounded-xl border border-[#F4C7C3] bg-[#FCE8E6] p-2.5 text-xs text-[#B3261E]">
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#D93025]" />
                  <span>{transferError}</span>
                </div>
              )}

              <button
                type="button"
                disabled={transferBusy || !selectedAccountId || isSameSingleAccount}
                onClick={() =>
                  void onChangeFolderAccount(selectedAccountId, { permanentDeleteSource })
                }
                className="inline-flex min-h-[44px] sm:min-h-0 w-full items-center justify-center gap-2 rounded-full bg-[#0B57D0] px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-[#0842A0] disabled:cursor-not-allowed disabled:opacity-50"
              >
                {transferBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {transferBusy
                  ? 'Przenoszenie folderu...'
                  : isSameSingleAccount
                  ? 'Folder jest już na tym koncie'
                  : `Przenieś na: ${selectedAccount?.email?.trim() || selectedAccount?.name || 'wybrane konto'}`}
              </button>
            </div>
          )}

          <div className="flex items-center justify-between gap-2 border-t border-[#E1E3E1] pt-3.5">
            {!isExternalCollectionOnly ? (
              <a
                href={driveLink}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-[44px] sm:min-h-0 items-center gap-1.5 rounded-full border border-[#C4C7C5] bg-white px-3.5 py-2 text-xs font-medium text-[#1F1F1F] hover:bg-[#F0F4F9]"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                Otwórz na Dysku Google
              </a>
            ) : (
              <span className="text-[11px] text-[#5F6368]">Dostępne tylko przez kod</span>
            )}
            <button
              type="button"
              disabled={transferBusy}
              onClick={onClose}
              className="min-h-[44px] sm:min-h-0 rounded-full bg-[#EDF2FA] px-5 py-2 text-xs font-medium text-[#0B57D0] hover:bg-[#D3E3FD] disabled:opacity-50"
            >
              Zamknij
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

interface DriveOAuthConnectModalProps {
  accountName: string;
  accountEmail?: string;
  actionSummary: string;
  fallbackConnectedEmail?: string | null;
  busy: boolean;
  error: string | null;
  errorCode?: string | null;
  onConnectAccount: () => Promise<void>;
  onUseFallback?: () => void;
  onClose: () => void;
}

export function DriveOAuthConnectModal({
  accountName,
  accountEmail,
  actionSummary,
  fallbackConnectedEmail,
  busy,
  error,
  errorCode,
  onConnectAccount,
  onUseFallback,
  onClose,
}: DriveOAuthConnectModalProps) {
  const [copiedDomain, setCopiedDomain] = useState(false);
  const currentHostname = typeof window !== 'undefined' ? window.location.hostname : '';
  const isUnauthorizedDomain =
    errorCode === 'auth/unauthorized-domain' ||
    Boolean(error && error.includes('unauthorized-domain'));

  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [busy, onClose]);

  const handleCopyHostname = async () => {
    if (!currentHostname) return;
    try {
      await navigator.clipboard.writeText(currentHostname);
      setCopiedDomain(true);
      setTimeout(() => setCopiedDomain(false), 2000);
    } catch {
      // Clipboard blocked
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/45 p-0 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] backdrop-blur-xs sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
    >
      <div className="w-full max-w-md rounded-t-2xl border border-[#E1E3E1] bg-white shadow-2xl sm:rounded-2xl">
        <div className="flex items-center justify-between border-b border-[#E1E3E1] px-5 py-4">
          <div className="flex min-w-0 items-center gap-2.5">
            <HardDrive className="h-5 w-5 shrink-0 text-[#0B57D0]" />
            <h3 className="truncate text-[15px] font-semibold text-[#1F1F1F]">
              Potwierdź dostęp do Dysku Google
            </h3>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="rounded-full p-1.5 text-[#444746] hover:bg-[#F0F4F9] disabled:opacity-50"
            aria-label="Zamknij okno"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 p-5">
          <div className="rounded-xl border border-[#E1E3E1] bg-[#F8FAFD] p-3.5 text-xs">
            <p className="font-semibold text-[#1F1F1F]">{actionSummary}</p>
            <p className="mt-1 text-[#444746]">
              Konto docelowe: <span className="font-medium text-[#1F1F1F]">{accountName}</span>
              {accountEmail ? ` (${accountEmail})` : ''}
            </p>
          </div>

          <p className="text-xs leading-relaxed text-[#444746]">
            Odśwież uprawnienia Dysku Google dla swojego zalogowanego konta, aby kontynuować tę
            operację w tej karcie przeglądarki.
          </p>

          {error && (
            <div className="rounded-xl border border-[#F4C7C3] bg-[#FCE8E6] p-3 text-xs text-[#B3261E]">
              <div className="flex items-start gap-2">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#D93025]" />
                <div className="min-w-0 flex-1 space-y-2">
                  <p>{error}</p>
                  {isUnauthorizedDomain && currentHostname && (
                    <div className="rounded-lg border border-[#F4C7C3] bg-white p-2 text-[11px] text-[#444746]">
                      <p>
                        Dodaj domenę w{' '}
                        <span className="font-medium text-[#1F1F1F]">
                          Firebase Console (dysk-googl) → Authentication → Settings → Authorized domains
                        </span>
                        :
                      </p>
                      <div className="mt-1.5 flex items-center justify-between gap-2">
                        <code className="truncate font-mono text-[#0B57D0]">{currentHostname}</code>
                        <button
                          type="button"
                          onClick={() => void handleCopyHostname()}
                          className="inline-flex items-center gap-1 rounded-full border border-[#C4C7C5] bg-[#F8FAFD] px-2.5 py-0.5 text-[11px] text-[#1F1F1F] hover:bg-[#E9EEF6] shrink-0"
                        >
                          {copiedDomain ? (
                            <>
                              <Check className="h-3 w-3 text-[#188038]" />
                              Skopiowano
                            </>
                          ) : (
                            <>
                              <Copy className="h-3 w-3" />
                              Kopiuj
                            </>
                          )}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          <div className="space-y-2.5">
            <button
              type="button"
              disabled={busy}
              onClick={() => void onConnectAccount()}
              className="flex w-full items-center justify-center gap-3 rounded-full border border-[#747775] bg-white px-4 py-2.5 text-sm font-medium text-[#1F1F1F] shadow-xs transition-colors hover:bg-[#F0F4F9] disabled:opacity-60"
            >
              {busy ? (
                <Loader2 className="h-4 w-4 animate-spin text-[#0B57D0]" />
              ) : (
                <svg className="h-4 w-4 shrink-0" viewBox="0 0 48 48" aria-hidden="true">
                  <path
                    fill="#EA4335"
                    d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
                  />
                  <path
                    fill="#4285F4"
                    d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
                  />
                  <path
                    fill="#FBBC05"
                    d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
                  />
                  <path
                    fill="#34A853"
                    d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
                  />
                </svg>
              )}
              <span>
                {busy
                  ? 'Łączenie...'
                  : accountEmail
                  ? `Kontynuuj jako ${accountEmail}`
                  : 'Kontynuuj z kontem Google'}
              </span>
            </button>

            {fallbackConnectedEmail && onUseFallback && (
              <button
                type="button"
                disabled={busy}
                onClick={onUseFallback}
                className="w-full rounded-full border border-[#C4C7C5] bg-[#F8FAFD] px-4 py-2 text-xs font-medium text-[#0B57D0] transition-colors hover:bg-[#EDF2FA] disabled:opacity-50"
              >
                Kontynuuj z aktywną sesją ({fallbackConnectedEmail})
              </button>
            )}
          </div>

          <div className="flex justify-end border-t border-[#E1E3E1] pt-3">
            <button
              type="button"
              disabled={busy}
              onClick={onClose}
              className="rounded-full px-4 py-1.5 text-xs font-medium text-[#444746] hover:bg-[#F0F4F9]"
            >
              Anuluj
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
