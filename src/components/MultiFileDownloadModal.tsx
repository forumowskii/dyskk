import { useEffect, useRef, useState } from 'react';
import {
  Check,
  Download,
  File as FileIcon,
  Loader2,
  Share2,
  Smartphone,
  X,
} from 'lucide-react';
import { formatBytes } from '../utils/formatters';
import {
  READY_DOWNLOAD_EVENT,
  canShareFilesBatch,
  isMobileDeviceBrowser,
  saveBlobOnDevice,
  type ReadyDownloadDetail,
} from '../utils/mobileDownload';

export function ReadyDownloadBanner() {
  const [items, setItems] = useState<ReadyDownloadDetail[]>([]);

  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent<ReadyDownloadDetail>).detail;
      if (!detail?.url) return;
      setItems((prev) => [detail, ...prev.filter((p) => p.url !== detail.url)].slice(0, 3));
      window.setTimeout(() => {
        setItems((prev) => prev.filter((p) => p.id !== detail.id));
      }, 60000);
    };
    window.addEventListener(READY_DOWNLOAD_EVENT, handler);
    return () => window.removeEventListener(READY_DOWNLOAD_EVENT, handler);
  }, []);

  if (items.length === 0) return null;

  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-[max(1rem,env(safe-area-inset-bottom))] z-[80] flex flex-col items-center gap-2 px-4">
      {items.map((item) => {
        const shareReady = Boolean(item.file && canShareFilesBatch([item.file]));
        return (
          <div
            key={item.id}
            className="pointer-events-auto flex w-full max-w-md flex-wrap items-center justify-between gap-2 rounded-2xl border border-[#C2E7FF] bg-white/95 px-3.5 py-2.5 shadow-xl backdrop-blur-md"
          >
            <div className="min-w-0 flex-1">
              <p className="text-[11px] font-medium text-[#5F6368]">Gotowe do zapisania</p>
              <p className="truncate text-xs font-semibold text-[#1F1F1F]">{item.filename}</p>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              {shareReady && item.file && (
                <button
                  type="button"
                  onClick={() => {
                    if (!item.file) return;
                    void navigator
                      .share({ files: [item.file] })
                      .then(() => {
                        setItems((prev) => prev.filter((p) => p.id !== item.id));
                      })
                      .catch(() => {});
                  }}
                  title="Zapisz w Zdjęciach lub Plikach"
                  className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-full border border-[#C4C7C5] bg-white px-3 text-xs font-medium text-[#1F1F1F] hover:bg-[#F0F4F9]"
                >
                  <Share2 className="h-3.5 w-3.5 text-[#0B57D0]" />
                  <span>Zdjęcia</span>
                </button>
              )}
              <a
                href={item.url}
                download={item.filename}
                onClick={() => {
                  window.setTimeout(() => {
                    setItems((prev) => prev.filter((p) => p.id !== item.id));
                  }, 1500);
                }}
                className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-full bg-[#0B57D0] px-3.5 text-xs font-medium text-white hover:bg-[#0842A0]"
              >
                <Download className="h-3.5 w-3.5" />
                <span>Zapisz</span>
              </a>
              <button
                type="button"
                onClick={() => setItems((prev) => prev.filter((p) => p.id !== item.id))}
                aria-label="Zamknij"
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-[#5F6368] hover:bg-[#F0F4F9]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
}

export interface NonZipDownloadTarget {
  id: string;
  name: string;
  size?: string;
  mimeType?: string;
  /** Safe blob loader (fetches via authorizedFetch / RTDB / same-origin fetch without navigation) */
  loadBlob: () => Promise<Blob | null>;
}

interface MultiFileDownloadModalProps {
  title?: string;
  items: NonZipDownloadTarget[];
  onClose: () => void;
}

export function MultiFileDownloadModal({
  title = 'Pobieranie plików bez ZIP',
  items,
  onClose,
}: MultiFileDownloadModalProps) {
  const isMobile = isMobileDeviceBrowser();
  const [downloadedIds, setDownloadedIds] = useState<Set<string>>(() => new Set());
  const [loadingId, setLoadingId] = useState<string | null>(null);
  const [preparedBlobUrls, setPreparedBlobUrls] = useState<Record<string, string>>({});
  const [batchRunning, setBatchRunning] = useState(false);
  const [shareBusy, setShareBusy] = useState(false);
  const [shareProgress, setShareProgress] = useState<{ done: number; total: number } | null>(null);
  const [readyShareFiles, setReadyShareFiles] = useState<File[] | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const blobUrlsRef = useRef<string[]>([]);
  const canUseShareSheet =
    typeof navigator !== 'undefined' && typeof navigator.share === 'function';

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      for (const url of blobUrlsRef.current) {
        URL.revokeObjectURL(url);
      }
      blobUrlsRef.current = [];
    };
  }, [onClose]);

  const markDownloaded = (id: string) => {
    setDownloadedIds((prev) => {
      if (prev.has(id)) return prev;
      const next = new Set(prev);
      next.add(id);
      return next;
    });
  };

  const handleRowBlobAction = async (item: NonZipDownloadTarget) => {
    if (preparedBlobUrls[item.id]) {
      markDownloaded(item.id);
      return;
    }
    setLoadingId(item.id);
    setErrorMsg(null);
    try {
      const blob = await item.loadBlob();
      if (!blob) {
        throw new Error(`Nie udało się przygotować pliku „${item.name}”.`);
      }
      const blobUrl = saveBlobOnDevice(blob, item.name);
      blobUrlsRef.current.push(blobUrl);
      setPreparedBlobUrls((prev) => ({ ...prev, [item.id]: blobUrl }));
      markDownloaded(item.id);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Błąd pobierania pliku.');
    } finally {
      setLoadingId((prev) => (prev === item.id ? null : prev));
    }
  };

  const handleDesktopSequentialDownload = async () => {
    if (batchRunning) return;
    setBatchRunning(true);
    setErrorMsg(null);
    try {
      for (let i = 0; i < items.length; i += 1) {
        const item = items[i];
        setLoadingId(item.id);
        const blob = await item.loadBlob().catch(() => null);
        if (blob) {
          const blobUrl = saveBlobOnDevice(blob, item.name);
          blobUrlsRef.current.push(blobUrl);
          setPreparedBlobUrls((prev) => ({ ...prev, [item.id]: blobUrl }));
          markDownloaded(item.id);
        }
        setLoadingId(null);
        if (i < items.length - 1) {
          await new Promise((r) => window.setTimeout(r, 380));
        }
      }
    } finally {
      setLoadingId(null);
      setBatchRunning(false);
    }
  };

  const handlePrepareShareFiles = async () => {
    if (shareBusy) return;
    setShareBusy(true);
    setErrorMsg(null);
    setReadyShareFiles(null);
    const maxBatch = Math.min(items.length, 15);
    const subset = items.slice(0, maxBatch);
    setShareProgress({ done: 0, total: subset.length });

    try {
      const collected: File[] = [];
      for (let i = 0; i < subset.length; i += 1) {
        const item = subset[i];
        const blob = await item.loadBlob().catch(() => null);
        if (blob) {
          const mime = blob.type || item.mimeType || 'application/octet-stream';
          collected.push(new File([blob], item.name, { type: mime }));
        }
        setShareProgress({ done: i + 1, total: subset.length });
      }

      if (collected.length === 0) {
        throw new Error('Nie udało się przygotować plików do zapisania.');
      }
      if (!canShareFilesBatch(collected)) {
        throw new Error(
          'Ta przeglądarka nie obsługuje grupowego zapisu przez Share Sheet. Pobierz pliki pojedynczo z listy poniżej.'
        );
      }
      setReadyShareFiles(collected);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Błąd przygotowywania plików.');
    } finally {
      setShareBusy(false);
      setShareProgress(null);
    }
  };

  const handleInvokeNativeShareSave = async () => {
    if (!readyShareFiles || readyShareFiles.length === 0) return;
    try {
      await navigator.share({ files: readyShareFiles });
      for (let i = 0; i < Math.min(items.length, readyShareFiles.length); i += 1) {
        markDownloaded(items[i].id);
      }
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return;
      setErrorMsg('Przeglądarka zablokowała zapis zbiorczy — użyj przycisków przy plikach poniżej.');
    }
  };

  return (
    <div
      className="fixed inset-0 z-[65] flex items-end justify-center bg-black/45 p-0 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] backdrop-blur-xs sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
    >
      <div className="flex max-h-[90dvh] w-full max-w-lg flex-col overflow-hidden rounded-t-3xl border border-[#E1E3E1] bg-white shadow-2xl sm:rounded-2xl">
        <div className="flex justify-center pt-2.5 sm:hidden">
          <div className="h-1 w-10 rounded-full bg-[#C4C7C5]" />
        </div>

        <div className="flex items-center justify-between gap-2 border-b border-[#E1E3E1] px-4 py-3.5 sm:px-5">
          <div className="min-w-0">
            <h3 className="truncate text-[15px] font-semibold text-[#1F1F1F]">{title}</h3>
            <p className="mt-0.5 text-[11px] text-[#5F6368] tabular-nums">
              {items.length} {items.length === 1 ? 'plik' : 'plików'} · Pobrano {downloadedIds.size}/
              {items.length}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Zamknij"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[#444746] hover:bg-[#F0F4F9] sm:h-9 sm:w-9"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-3 overflow-y-auto p-4 sm:p-5">
          <div className="rounded-xl border border-[#C2E7FF] bg-[#EDF2FA] p-3">
            {isMobile ? (
              <div className="space-y-2">
                <p className="flex items-start gap-2 text-xs leading-relaxed text-[#001D35]">
                  <Smartphone className="mt-0.5 h-4 w-4 shrink-0 text-[#0B57D0]" />
                  <span>
                    Stuknij <strong>Pobierz</strong> przy plikach poniżej lub zapisz je razem przez
                    okno udostępniania telefonu.
                  </span>
                </p>

                {canUseShareSheet && items.length <= 15 && (
                  <div className="flex flex-wrap items-center gap-2 pt-0.5">
                    {readyShareFiles ? (
                      <button
                        type="button"
                        onClick={() => void handleInvokeNativeShareSave()}
                        className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-full bg-[#188038] px-4 text-xs font-medium text-white hover:bg-[#137333]"
                      >
                        <Share2 className="h-4 w-4" />
                        <span>Zapisz teraz na telefonie ({readyShareFiles.length})</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={shareBusy}
                        onClick={() => void handlePrepareShareFiles()}
                        className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-full bg-[#0B57D0] px-4 text-xs font-medium text-white hover:bg-[#0842A0] disabled:opacity-60"
                      >
                        {shareBusy ? (
                          <>
                            <Loader2 className="h-4 w-4 animate-spin" />
                            <span>
                              Przygotowywanie{' '}
                              {shareProgress ? `${shareProgress.done}/${shareProgress.total}` : '...'}
                            </span>
                          </>
                        ) : (
                          <>
                            <Share2 className="h-4 w-4" />
                            <span>Zapisz wszystkie razem w Zdjęciach / Plikach</span>
                          </>
                        )}
                      </button>
                    )}
                  </div>
                )}
              </div>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs text-[#001D35]">
                  Pobierze każdy plik osobno (bez pakowania w .zip).
                </span>
                <button
                  type="button"
                  disabled={batchRunning}
                  onClick={() => void handleDesktopSequentialDownload()}
                  className="inline-flex h-10 items-center gap-2 rounded-full bg-[#0B57D0] px-4 text-xs font-medium text-white hover:bg-[#0842A0] disabled:opacity-60"
                >
                  {batchRunning ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Download className="h-4 w-4" />
                  )}
                  <span>{batchRunning ? 'Pobieranie...' : 'Pobierz wszystkie po kolei'}</span>
                </button>
              </div>
            )}
          </div>

          {errorMsg && (
            <div className="rounded-xl border border-[#F4C7C3] bg-[#FCE8E6] px-3.5 py-2.5 text-xs text-[#D93025]">
              {errorMsg}
            </div>
          )}

          <div className="max-h-72 divide-y divide-[#E1E3E1] overflow-y-auto rounded-xl border border-[#E1E3E1] bg-white">
            {items.map((item) => {
              const isDone = downloadedIds.has(item.id);
              const isBusy = loadingId === item.id;
              const preparedBlobUrl = preparedBlobUrls[item.id] || null;

              return (
                <div
                  key={item.id}
                  className="flex items-center justify-between gap-3 px-3.5 py-2.5"
                >
                  <div className="flex min-w-0 flex-1 items-center gap-2.5">
                    <div
                      className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${
                        isDone
                          ? 'bg-[#E6F4EA] text-[#137333]'
                          : 'bg-[#F0F4F9] text-[#444746]'
                      }`}
                    >
                      {isDone ? <Check className="h-4 w-4" /> : <FileIcon className="h-4 w-4" />}
                    </div>
                    <div className="min-w-0">
                      <p className="truncate text-[13px] font-medium text-[#1F1F1F]">
                        {item.name}
                      </p>
                      <p className="text-[11px] text-[#5F6368] tabular-nums">
                        {item.size ? formatBytes(item.size) : 'Plik'}
                        {isDone ? ' · Pobrano' : ''}
                      </p>
                    </div>
                  </div>

                  {preparedBlobUrl ? (
                    <a
                      href={preparedBlobUrl}
                      download={item.name}
                      onClick={() => markDownloaded(item.id)}
                      className="inline-flex h-11 shrink-0 items-center gap-1.5 rounded-full border border-[#C4EED0] bg-[#E6F4EA] px-3.5 text-xs font-medium text-[#137333] transition-colors sm:h-9"
                    >
                      <Download className="h-3.5 w-3.5" />
                      <span>Zapisz</span>
                    </a>
                  ) : (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleRowBlobAction(item)}
                      className="inline-flex h-11 shrink-0 items-center gap-1.5 rounded-full bg-[#0B57D0] px-3.5 text-xs font-medium text-white hover:bg-[#0842A0] disabled:opacity-60 sm:h-9"
                    >
                      {isBusy ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Download className="h-3.5 w-3.5" />
                      )}
                      <span>Pobierz</span>
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
