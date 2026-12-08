import { useEffect, useState } from 'react';
import {
  Check,
  Copy,
  FolderHeart,
  FolderPlus,
  KeyRound,
  Link2,
  Loader2,
  RefreshCw,
  Share2,
  X,
} from 'lucide-react';
import type { DriveFile, SharedCollection } from '../types/drive';
import { formatShareCode, generateShareCode, normalizeShareCode } from '../firebase';

export function buildPublicSharedUrl(code?: string): string {
  if (typeof window === 'undefined') {
    return code ? `/shared?code=${encodeURIComponent(code)}` : '/shared';
  }
  const baseUrl = `${window.location.origin}/shared`;
  return code ? `${baseUrl}?code=${encodeURIComponent(formatShareCode(code))}` : baseUrl;
}

interface SharedCollectionFormModalProps {
  mode: 'create' | 'edit';
  initialCollection?: SharedCollection;
  preselectedItems?: DriveFile[];
  busy?: boolean;
  onConfirm: (payload: { name: string; description: string; code: string }) => Promise<void>;
  onClose: () => void;
}

export function SharedCollectionFormModal({
  mode,
  initialCollection,
  preselectedItems = [],
  busy = false,
  onConfirm,
  onClose,
}: SharedCollectionFormModalProps) {
  const [name, setName] = useState(initialCollection?.name || '');
  const [description, setDescription] = useState(initialCollection?.description || '');
  const [code, setCode] = useState(() =>
    initialCollection?.code ? formatShareCode(initialCollection.code) : generateShareCode()
  );
  const [copiedField, setCopiedField] = useState<'code' | 'link' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const canNativeShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [busy, onClose]);

  const handleCopy = async (kind: 'code' | 'link') => {
    const text = kind === 'code' ? formatShareCode(code) : buildPublicSharedUrl(code);
    try {
      await navigator.clipboard?.writeText(text);
      setCopiedField(kind);
      window.setTimeout(() => {
        setCopiedField((prev) => (prev === kind ? null : prev));
      }, 1800);
    } catch {
      // Ignore clipboard failure
    }
  };

  const handleNativeShare = async () => {
    if (!canNativeShare) return;
    const formattedCode = formatShareCode(code);
    const shareUrl = buildPublicSharedUrl(code);
    try {
      await navigator.share({
        title: name.trim() || 'DualDrive · Udostępniony folder',
        text: `Kod dostępu do folderu: ${formattedCode}`,
        url: shareUrl,
      });
    } catch {
      // User dismissed share sheet
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = name.trim();
    const normCode = normalizeShareCode(code);
    if (!trimmedName) {
      setError('Podaj nazwę folderu udostępnianego.');
      return;
    }
    if (normCode.length < 4 || normCode.length > 24) {
      setError('Kod dostępu musi mieć od 4 do 24 znaków (litery i cyfry).');
      return;
    }
    setError(null);
    await onConfirm({
      name: trimmedName,
      description: description.trim(),
      code: formatShareCode(normCode),
    });
  };

  const formattedPreviewUrl = buildPublicSharedUrl(code);

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/45 p-0 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] backdrop-blur-xs sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
    >
      <div className="flex max-h-[92dvh] w-full max-w-lg flex-col overflow-hidden rounded-t-3xl border border-[#E1E3E1] bg-white shadow-2xl sm:rounded-2xl">
        <div className="flex justify-center pt-2.5 sm:hidden">
          <div className="h-1 w-10 rounded-full bg-[#C4C7C5]" />
        </div>
        <div className="flex items-center justify-between border-b border-[#E1E3E1] px-4 py-3.5 sm:px-5 sm:py-4">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#EDF2FA] text-[#0B57D0]">
              <FolderHeart className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <h3 className="truncate text-[15px] font-semibold text-[#1F1F1F]">
                {mode === 'create' ? 'Nowy folder z kodem dostępu' : 'Edytuj folder z kodem'}
              </h3>
              <p className="truncate text-[11px] text-[#5F6368]">
                Odbiorca otworzy go pod adresem /shared po wpisaniu kodu
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            aria-label="Zamknij"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[#444746] hover:bg-[#F0F4F9] disabled:opacity-50 sm:h-9 sm:w-9"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 overflow-y-auto p-4 sm:p-5">
          {mode === 'create' && preselectedItems.length > 0 && (
            <div className="rounded-xl border border-[#C2E7FF] bg-[#EDF2FA] px-3.5 py-2.5 text-xs text-[#001D35]">
              Wybrane elementy do zduplikowania:{' '}
              <span className="font-semibold tabular-nums">{preselectedItems.length}</span>
            </div>
          )}

          <div>
            <label
              htmlFor="shared-col-name"
              className="block text-xs font-medium text-[#444746]"
            >
              Nazwa folderu
            </label>
            <input
              id="shared-col-name"
              type="text"
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="np. Zdjęcia ze ślubu · Galeria klienta"
              className="mt-1.5 w-full rounded-xl border border-[#C4C7C5] bg-white px-3.5 py-2.5 text-[16px] text-[#1F1F1F] placeholder-[#747775] focus:border-[#0B57D0] focus:outline-none sm:text-sm"
            />
          </div>

          <div>
            <label
              htmlFor="shared-col-desc"
              className="block text-xs font-medium text-[#444746]"
            >
              Opis dla odbiorcy (opcjonalnie)
            </label>
            <input
              id="shared-col-desc"
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="np. Pełna paczka zdjęć do pobrania w formacie ZIP"
              className="mt-1.5 w-full rounded-xl border border-[#C4C7C5] bg-white px-3.5 py-2.5 text-[16px] text-[#1F1F1F] placeholder-[#747775] focus:border-[#0B57D0] focus:outline-none sm:py-2 sm:text-sm"
            />
          </div>

          <div>
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="shared-col-code"
                className="block text-xs font-medium text-[#444746]"
              >
                Kod dostępu (/shared)
              </label>
              <button
                type="button"
                onClick={() => setCode(generateShareCode())}
                className="inline-flex min-h-[36px] items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium text-[#0B57D0] hover:bg-[#EDF2FA]"
              >
                <RefreshCw className="h-3 w-3" />
                Wygeneruj nowy kod
              </button>
            </div>
            <div className="mt-1.5 flex items-center gap-2">
              <div className="relative flex-1">
                <KeyRound className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#5F6368]" />
                <input
                  id="shared-col-code"
                  type="text"
                  value={code}
                  onChange={(e) => setCode(e.target.value.toUpperCase())}
                  className="w-full rounded-xl border border-[#C4C7C5] bg-[#F8FAFD] py-2.5 pl-9 pr-3 font-mono text-[16px] font-semibold tracking-wider text-[#1F1F1F] uppercase tabular-nums focus:border-[#0B57D0] focus:bg-white focus:outline-none sm:text-sm"
                />
              </div>
              <button
                type="button"
                onClick={() => void handleCopy('code')}
                className="inline-flex h-11 shrink-0 items-center gap-1.5 rounded-xl border border-[#C4C7C5] bg-white px-3.5 text-xs font-medium text-[#1F1F1F] hover:bg-[#F0F4F9] sm:h-10 sm:px-3"
              >
                {copiedField === 'code' ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-[#188038]" />
                    Skopiowano
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5 text-[#444746]" />
                    Kopiuj kod
                  </>
                )}
              </button>
            </div>
          </div>

          <div className="rounded-xl border border-[#E1E3E1] bg-[#F8FAFD] p-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium text-[#444746]">Adres strony dla gości</span>
              <div className="flex items-center gap-2">
                {canNativeShare && (
                  <button
                    type="button"
                    onClick={() => void handleNativeShare()}
                    className="inline-flex min-h-[36px] items-center gap-1 rounded-full bg-[#EDF2FA] px-2.5 py-1 font-medium text-[#0B57D0] hover:bg-[#D3E3FD]"
                  >
                    <Share2 className="h-3.5 w-3.5" />
                    <span>Udostępnij</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void handleCopy('link')}
                  className="inline-flex min-h-[36px] items-center gap-1 font-medium text-[#0B57D0] hover:underline"
                >
                  {copiedField === 'link' ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-[#188038]" />
                      Skopiowano link
                    </>
                  ) : (
                    <>
                      <Link2 className="h-3.5 w-3.5" />
                      Kopiuj link bezpośredni
                    </>
                  )}
                </button>
              </div>
            </div>
            <p className="mt-1 truncate font-mono text-[11px] text-[#5F6368]">
              {formattedPreviewUrl}
            </p>
          </div>

          {error && <p className="text-xs font-medium text-[#D93025]">{error}</p>}

          <div className="flex items-center justify-end gap-2 border-t border-[#E1E3E1] pt-3.5">
            <button
              type="button"
              disabled={busy}
              onClick={onClose}
              className="inline-flex h-11 items-center rounded-full px-4 text-xs font-medium text-[#0B57D0] hover:bg-[#EDF2FA] disabled:opacity-50 sm:h-10"
            >
              Anuluj
            </button>
            <button
              type="submit"
              disabled={busy}
              className="inline-flex h-11 items-center gap-2 rounded-full bg-[#0B57D0] px-5 text-xs font-medium text-white hover:bg-[#0842A0] disabled:opacity-60 sm:h-10"
            >
              {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {mode === 'create' ? 'Utwórz folder z kodem' : 'Zapisz zmiany'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

interface AddToSharedCollectionModalProps {
  items: DriveFile[];
  collections: SharedCollection[];
  busy?: boolean;
  onSelectCollection: (collectionId: string) => Promise<void>;
  onCreateNewForItems: () => void;
  onClose: () => void;
}

export function AddToSharedCollectionModal({
  items,
  collections,
  busy = false,
  onSelectCollection,
  onCreateNewForItems,
  onClose,
}: AddToSharedCollectionModalProps) {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [busy, onClose]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/45 p-0 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] backdrop-blur-xs sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
    >
      <div className="flex max-h-[90dvh] w-full max-w-md flex-col overflow-hidden rounded-t-3xl border border-[#E1E3E1] bg-white shadow-2xl sm:rounded-2xl">
        <div className="flex justify-center pt-2.5 sm:hidden">
          <div className="h-1 w-10 rounded-full bg-[#C4C7C5]" />
        </div>
        <div className="flex items-center justify-between border-b border-[#E1E3E1] px-4 py-3.5 sm:px-5 sm:py-4">
          <div className="flex min-w-0 items-center gap-2.5">
            <FolderHeart className="h-5 w-5 shrink-0 text-[#0B57D0]" />
            <div className="min-w-0">
              <h3 className="truncate text-[15px] font-semibold text-[#1F1F1F]">
                Dodaj do folderu z kodem
              </h3>
              <p className="truncate text-[11px] text-[#5F6368]">
                {items.length === 1
                  ? `${items[0].name} (utworzy się kopia w folderze)`
                  : `Wybrane elementy: ${items.length} (utworzą się kopie)`}
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            aria-label="Zamknij"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[#444746] hover:bg-[#F0F4F9] disabled:opacity-50 sm:h-9 sm:w-9"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-3 overflow-y-auto p-4">
          {collections.length > 0 ? (
            <div className="max-h-72 space-y-2 overflow-y-auto pr-1">
              {collections.map((col) => (
                <button
                  key={col.id}
                  type="button"
                  disabled={busy}
                  onClick={() => void onSelectCollection(col.id)}
                  className="flex min-h-[52px] w-full items-center justify-between gap-3 rounded-xl border border-[#E1E3E1] bg-[#F8FAFD] px-3.5 py-3 text-left transition-colors hover:border-[#0B57D0] hover:bg-[#EDF2FA] disabled:opacity-50"
                >
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[13px] font-semibold text-[#1F1F1F]">
                      {col.name}
                    </p>
                    <p className="mt-0.5 text-[11px] text-[#5F6368] tabular-nums">
                      Kod: <span className="font-mono font-semibold text-[#0B57D0]">{col.code}</span>
                      {' · '}
                      {col.items.length} elem.
                    </p>
                  </div>
                  {busy ? (
                    <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[#0B57D0]" />
                  ) : (
                    <span className="shrink-0 text-xs font-medium text-[#0B57D0]">Dodaj</span>
                  )}
                </button>
              ))}
            </div>
          ) : (
            <div className="rounded-xl border border-dashed border-[#C4C7C5] bg-[#F8FAFD] p-5 text-center">
              <p className="text-xs text-[#444746]">
                Nie masz jeszcze żadnego folderu z kodem dostępu.
              </p>
            </div>
          )}

          <button
            type="button"
            disabled={busy}
            onClick={onCreateNewForItems}
            className="flex h-11 w-full items-center justify-center gap-2 rounded-full bg-[#0B57D0] px-4 text-xs font-medium text-white hover:bg-[#0842A0] disabled:opacity-60 sm:h-10"
          >
            <FolderPlus className="h-4 w-4" />
            <span>Utwórz nowy folder z kodem dla zaznaczonych</span>
          </button>
        </div>
      </div>
    </div>
  );
}
