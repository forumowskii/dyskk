import { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Check,
  Copy,
  Dices,
  Download,
  File as FileIcon,
  HardDrive,
  Laptop,
  Link2,
  Loader2,
  MessageSquare,
  Pencil,
  QrCode,
  Radio,
  Send,
  Share2,
  Smartphone,
  Tablet,
  Trash2,
  Upload,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import QRCode from 'qrcode';
import { authorizedFetch } from '../firebase';
import { useFileShareSocket } from '../hooks/useFileShareSocket';
import type {
  FileShareDeviceType,
  FileSharePeerInfo,
  FileShareQueuedDriveItem,
  FileShareReceivedFile,
} from '../types/fileshare';
import {
  getPeerVisualTone,
  normalizeRoomCode,
} from '../utils/fileshareNames';
import { formatBytes } from '../utils/formatters';
import {
  canShareFilesBatch,
  isMobileDeviceBrowser,
  saveBlobOnDevice,
} from '../utils/mobileDownload';
import { fetchPublicSharedFileBlob } from '../utils/publicShareMedia';
import { AppLogo } from './AppLogo';

interface FileShareViewProps {
  authUid?: string | null;
  standalone?: boolean;
  isAuthenticated?: boolean;
  queuedDriveItems?: FileShareQueuedDriveItem[];
  onClearQueuedDriveItems?: () => void;
  onBackToDrive?: () => void;
  onToast?: (message: string) => void;
}

function DeviceGlyph({
  deviceType,
  className = 'h-5 w-5',
}: {
  deviceType: FileShareDeviceType;
  className?: string;
}) {
  if (deviceType === 'mobile') return <Smartphone className={className} />;
  if (deviceType === 'tablet') return <Tablet className={className} />;
  return <Laptop className={className} />;
}

function formatTransferSpeed(bytesPerSec: number): string {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return '0 KB/s';
  if (bytesPerSec >= 1024 * 1024) {
    return `${(bytesPerSec / (1024 * 1024)).toFixed(1)} MB/s`;
  }
  return `${Math.max(1, Math.round(bytesPerSec / 1024))} KB/s`;
}

function isLikelyUrl(text: string): boolean {
  const trimmed = text.trim();
  return /^https?:\/\/\S+$/i.test(trimmed);
}

export function FileShareView({
  authUid,
  standalone = false,
  isAuthenticated = false,
  queuedDriveItems = [],
  onClearQueuedDriveItems,
  onBackToDrive,
  onToast,
}: FileShareViewProps) {
  const {
    connectionState,
    peers,
    nickname,
    deviceCode,
    roomCode,
    autoAccept,
    pendingOffers,
    transfers,
    messages,
    updateNickname,
    randomizeNickname,
    regenerateDeviceCode,
    updateRoomCode,
    setAutoAccept,
    sendFilesToPeer,
    acceptOffer,
    rejectOffer,
    cancelTransfer,
    sendTextMessage,
    clearCompletedHistory,
  } = useFileShareSocket(authUid);

  const [editingNick, setEditingNick] = useState(false);
  const [nickDraft, setNickDraft] = useState(nickname);
  const [roomInput, setRoomInput] = useState(roomCode);

  const [qrModalOpen, setQrModalOpen] = useState(false);
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [copiedLink, setCopiedLink] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);
  const [copiedOwnCode, setCopiedOwnCode] = useState(false);
  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);

  const [dragTargetPeerId, setDragTargetPeerId] = useState<string | null>(null);
  const [textModalPeer, setTextModalPeer] = useState<FileSharePeerInfo | null>(null);
  const [textDraft, setTextDraft] = useState('');
  const [preparingDriveForPeerId, setPreparingDriveForPeerId] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const pendingTargetPeerRef = useRef<FileSharePeerInfo | null>(null);

  useEffect(() => {
    if (!editingNick) {
      setNickDraft(nickname);
    }
  }, [nickname, editingNick]);

  useEffect(() => {
    setRoomInput(roomCode);
  }, [roomCode]);

  const qrTargetCode = roomCode || deviceCode;
  const shareUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}/fileshare${qrTargetCode ? `?room=${encodeURIComponent(qrTargetCode)}` : ''}`
      : '';

  useEffect(() => {
    if (!qrModalOpen || !shareUrl) return;
    let active = true;
    void QRCode.toDataURL(shareUrl, {
      width: 260,
      margin: 2,
      color: { dark: '#1F1F1F', light: '#FFFFFF' },
    })
      .then((url) => {
        if (active) setQrDataUrl(url);
      })
      .catch(() => {
        if (active) setQrDataUrl('');
      });
    return () => {
      active = false;
    };
  }, [qrModalOpen, shareUrl]);

  const selfTone = getPeerVisualTone(nickname);

  const handleSaveNickname = () => {
    const trimmed = nickDraft.trim();
    if (trimmed && updateNickname(trimmed)) {
      setEditingNick(false);
      onToast?.(`Zmieniono nick na „${trimmed}”.`);
    } else {
      setNickDraft(nickname);
      setEditingNick(false);
    }
  };

  const handleOpenQrConnect = () => {
    setQrModalOpen(true);
  };

  const handleJoinRoomSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const normalized = normalizeRoomCode(roomInput);
    if (!normalized) {
      updateRoomCode('');
      onToast?.('Rozłączono kod — działa automatyczne wykrywanie oraz Twój własny kod.');
      return;
    }
    if (normalized === deviceCode) {
      onToast?.(
        `To jest kod tego urządzenia (${deviceCode}). Wpisz kod drugiego urządzenia albo podaj ${deviceCode} na drugim urządzeniu.`
      );
      return;
    }
    updateRoomCode(normalized);
    onToast?.(`Szukanie urządzenia po kodzie „${normalized}”...`);
  };

  const handleSendQueuedDriveItemsToPeer = async (peer: FileSharePeerInfo) => {
    if (queuedDriveItems.length === 0 || preparingDriveForPeerId) return;
    setPreparingDriveForPeerId(peer.id);
    try {
      const preparedFiles: File[] = [];
      for (const item of queuedDriveItems) {
        let blob: Blob | null = null;
        if (item.sharedCollectionCode) {
          blob = await fetchPublicSharedFileBlob(item.sharedCollectionCode, {
            id: item.id,
            mimeType: item.mimeType,
            ...(item.storageOrigin ? { storageOrigin: item.storageOrigin } : {}),
          });
        } else {
          const res = await authorizedFetch(
            `/api/drive/preview/${encodeURIComponent(item.id)}?download=1`
          );
          if (res.ok) {
            blob = await res.blob();
          }
        }
        if (blob) {
          preparedFiles.push(
            new File([blob], item.name || 'plik', {
              type: blob.type || item.mimeType || 'application/octet-stream',
            })
          );
        }
      }
      if (preparedFiles.length === 0) {
        onToast?.('Nie udało się pobrać wybranych plików z Dysku do wysłania.');
        return;
      }
      sendFilesToPeer(peer, preparedFiles);
      onClearQueuedDriveItems?.();
    } finally {
      setPreparingDriveForPeerId(null);
    }
  };

  const handlePeerPrimaryClick = (peer: FileSharePeerInfo) => {
    if (queuedDriveItems.length > 0) {
      void handleSendQueuedDriveItemsToPeer(peer);
      return;
    }
    pendingTargetPeerRef.current = peer;
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
      fileInputRef.current.click();
    }
  };

  const handleSaveAllReceivedFiles = async (files: FileShareReceivedFile[]) => {
    if (files.length === 0) return;
    if (isMobileDeviceBrowser()) {
      const shareFiles = files.map(
        (rf) => new File([rf.blob], rf.name, { type: rf.mimeType || 'application/octet-stream' })
      );
      if (canShareFilesBatch(shareFiles)) {
        try {
          await navigator.share({ files: shareFiles, title: 'Odebrane pliki z FileShare' });
          return;
        } catch (err) {
          if (err instanceof Error && err.name === 'AbortError') return;
        }
      }
    }
    files.forEach((rf, idx) => {
      window.setTimeout(() => {
        saveBlobOnDevice(rf.blob, rf.name);
      }, idx * 240);
    });
  };

  const handleCopyText = async (text: string, label: string, msgId?: string) => {
    try {
      await navigator.clipboard.writeText(text);
      if (msgId) {
        setCopiedMsgId(msgId);
        window.setTimeout(() => setCopiedMsgId((curr) => (curr === msgId ? null : curr)), 2000);
      }
      onToast?.(label);
    } catch {
      onToast?.('Nie udało się skopiować do schowka.');
    }
  };

  const hasHistory = transfers.length > 0 || messages.length > 0;

  return (
    <div
      className={
        standalone
          ? 'min-h-dvh bg-[#F8FAFD] text-[#1F1F1F]'
          : 'flex h-full min-h-0 flex-1 flex-col overflow-y-auto bg-white'
      }
    >
      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => {
          const picked = e.target.files ? Array.from(e.target.files) : [];
          e.target.value = '';
          const targetPeer = pendingTargetPeerRef.current;
          pendingTargetPeerRef.current = null;
          if (picked.length > 0 && targetPeer) {
            sendFilesToPeer(targetPeer, picked);
          }
        }}
      />

      {standalone && (
        <header className="sticky top-0 z-30 border-b border-[#E1E3E1] bg-[#F8FAFD]/95 px-4 py-3 backdrop-blur-md sm:px-6">
          <div className="mx-auto flex max-w-5xl items-center justify-between gap-4">
            <div className="flex items-center gap-2.5 min-w-0">
              <AppLogo className="h-8 w-8 shrink-0" />
              <span className="truncate text-[18px] font-semibold tracking-tight text-[#1F1F1F]">
                DualDrive FileShare
              </span>
            </div>
            <button
              type="button"
              onClick={() => {
                if (onBackToDrive) {
                  onBackToDrive();
                } else {
                  window.location.href = '/';
                }
              }}
              className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-[#747775] bg-white px-3.5 py-1.5 text-[13px] font-medium text-[#1F1F1F] transition-colors hover:bg-[#EDF2FA]"
            >
              <ArrowLeft className="h-4 w-4" />
              {isAuthenticated ? 'Wróć do Dysku' : 'Otwórz Dysk'}
            </button>
          </div>
        </header>
      )}

      <div
        className={
          standalone
            ? 'mx-auto w-full max-w-5xl px-4 py-5 pb-24 sm:px-6 sm:py-7'
            : 'mx-auto w-full max-w-5xl px-4 py-4 pb-16 sm:px-6 sm:py-5'
        }
      >
        {/* Top Identity & Network Strip */}
        <div className="rounded-2xl border border-[#E1E3E1] bg-[#F8FAFD] p-4 sm:p-5">
          <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
            {/* Self Nickname Identity */}
            <div className="flex items-start sm:items-center gap-3.5 min-w-0">
              <div
                className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl text-[15px] font-bold tracking-tight border"
                style={{
                  backgroundColor: selfTone.bg,
                  color: selfTone.text,
                  borderColor: selfTone.ring,
                }}
              >
                {selfTone.initials}
              </div>

              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-[#5F6368]">
                  <span>Twoja nazwa w sieci</span>
                  <span aria-hidden="true">·</span>
                  <span className="inline-flex items-center gap-1.5 font-medium text-[#1F1F1F]">
                    {connectionState === 'connected' ? (
                      <>
                        <span className="h-2 w-2 rounded-full bg-[#188038]" />
                        <span>Połączono</span>
                      </>
                    ) : connectionState === 'reconnecting' || connectionState === 'connecting' ? (
                      <>
                        <Loader2 className="h-3 w-3 animate-spin text-[#0B57D0]" />
                        <span>Łączenie...</span>
                      </>
                    ) : (
                      <>
                        <WifiOff className="h-3 w-3 text-[#D93025]" />
                        <span>Brak połączenia</span>
                      </>
                    )}
                  </span>
                </div>

                {editingNick ? (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      handleSaveNickname();
                    }}
                    className="mt-1.5 flex flex-wrap items-center gap-2"
                  >
                    <input
                      type="text"
                      value={nickDraft}
                      onChange={(e) => setNickDraft(e.target.value)}
                      maxLength={36}
                      autoFocus
                      placeholder="np. Flying Fish lub iPhone"
                      className="h-9 w-full max-w-[240px] rounded-lg border border-[#0B57D0] bg-white px-3 text-[14px] font-medium text-[#1F1F1F] focus:outline-none"
                    />
                    <button
                      type="submit"
                      className="inline-flex h-9 items-center gap-1 whitespace-nowrap rounded-lg bg-[#0B57D0] px-3 text-[13px] font-medium text-white hover:bg-[#0842A0]"
                    >
                      <Check className="h-4 w-4" />
                      Zapisz
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setNickDraft(nickname);
                        setEditingNick(false);
                      }}
                      className="inline-flex h-9 items-center whitespace-nowrap rounded-lg border border-[#E1E3E1] bg-white px-3 text-[13px] font-medium text-[#444746] hover:bg-[#EDF2FA]"
                    >
                      Anuluj
                    </button>
                  </form>
                ) : (
                  <div className="mt-0.5 flex flex-wrap items-center gap-2">
                    <h2 className="truncate text-[20px] font-semibold tracking-tight text-[#1F1F1F]">
                      {nickname}
                    </h2>
                    <button
                      type="button"
                      onClick={() => {
                        setNickDraft(nickname);
                        setEditingNick(true);
                      }}
                      title="Wpisz własny nick"
                      className="inline-flex h-8 items-center gap-1 whitespace-nowrap rounded-lg border border-[#E1E3E1] bg-white px-2.5 text-[12px] font-medium text-[#444746] transition-colors hover:bg-[#EDF2FA] hover:text-[#1F1F1F]"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                      Zmień nick
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const next = randomizeNickname();
                        onToast?.(`Wylosowano nick „${next}”.`);
                      }}
                      title="Wylosuj nowy nick (np. Flying Fish, Bison)"
                      className="inline-flex h-8 items-center gap-1 whitespace-nowrap rounded-lg border border-[#E1E3E1] bg-white px-2.5 text-[12px] font-medium text-[#444746] transition-colors hover:bg-[#EDF2FA] hover:text-[#1F1F1F]"
                    >
                      <Dices className="h-3.5 w-3.5 text-[#0B57D0]" />
                      Losuj
                    </button>
                  </div>
                )}
              </div>
            </div>

            {/* QR / Auto-Accept Controls */}
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleOpenQrConnect}
                className="inline-flex h-9 items-center gap-1.5 whitespace-nowrap rounded-lg bg-[#0B57D0] px-3.5 text-[13px] font-medium text-white transition-colors hover:bg-[#0842A0]"
              >
                <QrCode className="h-4 w-4" />
                Kod QR / Link
              </button>

              <label className="inline-flex h-9 cursor-pointer items-center gap-2 whitespace-nowrap rounded-lg border border-[#E1E3E1] bg-white px-3 text-[12px] font-medium text-[#444746] select-none hover:bg-[#EDF2FA]">
                <input
                  type="checkbox"
                  checked={autoAccept}
                  onChange={(e) => setAutoAccept(e.target.checked)}
                  className="h-3.5 w-3.5 rounded border-[#747775] text-[#0B57D0] focus:ring-[#0B57D0]"
                />
                Auto-odbieranie
              </label>
            </div>
          </div>

          {/* Always-visible Device Code & Pair by Code Bar */}
          <div className="mt-4 flex flex-col gap-3 border-t border-[#E1E3E1] pt-3.5 lg:flex-row lg:items-center lg:justify-between">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[12px] font-medium text-[#5F6368]">
                Kod tego urządzenia:
              </span>
              <span className="inline-flex h-9 items-center rounded-lg border border-[#C2E7FF] bg-white px-3 font-mono text-[15px] font-bold tracking-wider text-[#0B57D0] tabular-nums">
                {deviceCode}
              </span>
              <button
                type="button"
                onClick={() => {
                  void handleCopyText(deviceCode, `Skopiowano kod „${deviceCode}”.`);
                  setCopiedOwnCode(true);
                  window.setTimeout(() => setCopiedOwnCode(false), 1800);
                }}
                className="inline-flex h-9 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#E1E3E1] bg-white px-3 text-[12px] font-medium text-[#444746] hover:bg-[#EDF2FA]"
              >
                {copiedOwnCode ? (
                  <Check className="h-3.5 w-3.5 text-[#137333]" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
                {copiedOwnCode ? 'Skopiowano' : 'Kopiuj'}
              </button>
              <button
                type="button"
                onClick={() => {
                  const next = regenerateDeviceCode();
                  onToast?.(`Nowy kod tego urządzenia: „${next}”.`);
                }}
                title="Wylosuj nowy kod urządzenia"
                className="inline-flex h-9 items-center gap-1 whitespace-nowrap rounded-lg border border-[#E1E3E1] bg-white px-2.5 text-[12px] font-medium text-[#444746] hover:bg-[#EDF2FA]"
              >
                <Dices className="h-3.5 w-3.5 text-[#0B57D0]" />
                Nowy kod
              </button>
            </div>

            <form
              onSubmit={handleJoinRoomSubmit}
              className="flex flex-wrap items-center gap-2"
            >
              <label
                htmlFor="fileshare-partner-code"
                className="text-[12px] font-medium text-[#5F6368]"
              >
                Połącz po kodzie:
              </label>
              <input
                id="fileshare-partner-code"
                type="text"
                value={roomInput}
                onChange={(e) => setRoomInput(e.target.value.toUpperCase())}
                placeholder="Kod drugiego urządzenia"
                maxLength={20}
                className="h-9 w-48 rounded-lg border border-[#E1E3E1] bg-white px-3 font-mono text-[13px] uppercase text-[#1F1F1F] placeholder:font-sans placeholder:normal-case placeholder:text-[#80868B] focus:border-[#0B57D0] focus:outline-none"
              />
              <button
                type="submit"
                className="inline-flex h-9 items-center gap-1.5 whitespace-nowrap rounded-lg bg-[#0B57D0] px-3.5 text-[13px] font-medium text-white hover:bg-[#0842A0]"
              >
                <Wifi className="h-3.5 w-3.5" />
                Połącz
              </button>
              {roomCode && (
                <button
                  type="button"
                  onClick={() => {
                    updateRoomCode('');
                    setRoomInput('');
                    onToast?.('Rozłączono kod pokoju.');
                  }}
                  className="inline-flex h-9 items-center gap-1 whitespace-nowrap rounded-lg border border-[#C2E7FF] bg-[#EDF2FA] px-3 text-[12px] font-medium text-[#0B57D0] hover:bg-[#D3E3FD]"
                >
                  <X className="h-3.5 w-3.5" />
                  Rozłącz ({roomCode})
                </button>
              )}
            </form>
          </div>
        </div>

        {/* Queued Drive Items Banner */}
        {queuedDriveItems.length > 0 && (
          <div className="mt-4 flex flex-col gap-2 rounded-xl border border-[#C2E7FF] bg-[#EDF2FA] px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-2.5 min-w-0">
              <HardDrive className="h-5 w-5 shrink-0 text-[#0B57D0]" />
              <div className="min-w-0">
                <p className="truncate text-[13px] font-semibold text-[#001D35]">
                  Gotowe do wysłania z Dysku ({queuedDriveItems.length}{' '}
                  {queuedDriveItems.length === 1 ? 'plik' : 'plików'})
                </p>
                <p className="truncate text-[12px] text-[#444746]">
                  Kliknij urządzenie docelowe poniżej, aby rozpocząć wysyłanie.
                </p>
              </div>
            </div>
            {onClearQueuedDriveItems && (
              <button
                type="button"
                onClick={onClearQueuedDriveItems}
                className="inline-flex shrink-0 items-center gap-1 self-start whitespace-nowrap rounded-lg border border-[#C2E7FF] bg-white px-3 py-1.5 text-[12px] font-medium text-[#001D35] hover:bg-[#D3E3FD] sm:self-auto"
              >
                <X className="h-3.5 w-3.5" />
                Wyczyść kolejkę
              </button>
            )}
          </div>
        )}

        {/* Incoming Transfer Offers */}
        {pendingOffers.length > 0 && (
          <div className="mt-4 space-y-3">
            {pendingOffers.map((offer) => (
              <div
                key={offer.transferId}
                className="rounded-xl border border-[#0B57D0] bg-[#EDF2FA] p-4"
              >
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <p className="text-[14px] font-semibold text-[#001D35]">
                      {offer.fromPeer.nickname} chce wysłać {offer.files.length}{' '}
                      {offer.files.length === 1
                        ? 'plik'
                        : offer.files.length < 5
                        ? 'pliki'
                        : 'plików'}
                    </p>
                    <p className="mt-0.5 text-[12px] tabular-nums text-[#444746]">
                      {offer.fromPeer.osLabel} · {offer.fromPeer.browserLabel} · Łącznie{' '}
                      {formatBytes(offer.totalBytes)}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <button
                      type="button"
                      onClick={() => rejectOffer(offer.transferId)}
                      className="inline-flex h-9 items-center whitespace-nowrap rounded-lg border border-[#747775] bg-white px-4 text-[13px] font-medium text-[#1F1F1F] hover:bg-[#F0F4F9]"
                    >
                      Odrzuć
                    </button>
                    <button
                      type="button"
                      onClick={() => acceptOffer(offer.transferId)}
                      className="inline-flex h-9 items-center gap-1.5 whitespace-nowrap rounded-lg bg-[#0B57D0] px-4 text-[13px] font-medium text-white hover:bg-[#0842A0]"
                    >
                      <Download className="h-4 w-4" />
                      Odbierz
                    </button>
                  </div>
                </div>

                <div className="mt-3 max-h-36 space-y-1 overflow-y-auto border-t border-[#C2E7FF] pt-2.5 text-[12px] text-[#1F1F1F]">
                  {offer.files.map((f, idx) => (
                    <div
                      key={`${offer.transferId}-${idx}`}
                      className="flex items-center justify-between gap-3"
                    >
                      <span className="truncate">{f.name}</span>
                      <span className="shrink-0 font-mono tabular-nums text-[#444746]">
                        {formatBytes(f.size)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Discovered Peers Section */}
        <div className="mt-5">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Radio className="h-4 w-4 text-[#0B57D0]" />
              <h3 className="text-[15px] font-semibold text-[#1F1F1F]">
                Urządzenia w sieci
              </h3>
              <span className="text-[12px] tabular-nums text-[#5F6368]">
                · {peers.length}{' '}
                {peers.length === 1 ? 'aktywne' : peers.length >= 2 && peers.length <= 4 ? 'aktywne' : 'aktywnych'}
              </span>
            </div>
            <span className="text-[12px] text-[#5F6368]">
              {roomCode
                ? `Połączono z kodem ${roomCode} · działa w każdej sieci`
                : 'Działa po kodzie (dowolna sieć), Wi-Fi lub Twoim koncie'}
            </span>
          </div>

          {peers.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-[#C4C7C5] bg-[#F8FAFD] px-6 py-10 text-center">
              <div className="flex h-14 w-14 items-center justify-center rounded-full border border-[#C2E7FF] bg-[#EDF2FA] text-[#0B57D0]">
                <Radio className="h-6 w-6" />
              </div>
              <h4 className="mt-4 text-[16px] font-semibold text-[#1F1F1F]">
                {roomCode
                  ? `Szukanie urządzenia z kodem ${roomCode}...`
                  : 'Oczekiwanie na drugie urządzenie'}
              </h4>
              <p className="mt-1.5 max-w-lg text-[13px] leading-relaxed text-[#5F6368]">
                {roomCode
                  ? `Upewnij się, że na drugim urządzeniu otwarty jest FileShare i jego kod to ${roomCode} (lub oba urządzenia wpisały ten sam kod). Działa z dowolnej sieci, nie tylko Wi-Fi.`
                  : `Wpisz kod drugiego urządzenia powyżej albo na drugim urządzeniu wpisz kod ${deviceCode} — połączenie działa przez internet z dowolnej sieci, także poza Wi-Fi.`}
              </p>

              <div className="mt-4 inline-flex items-center gap-2 rounded-xl border border-[#C2E7FF] bg-white px-4 py-2">
                <span className="text-[12px] text-[#5F6368]">Twój kod:</span>
                <span className="font-mono text-[16px] font-bold tracking-wider text-[#0B57D0] tabular-nums">
                  {deviceCode}
                </span>
                <button
                  type="button"
                  onClick={() => handleCopyText(deviceCode, `Skopiowano kod „${deviceCode}”.`)}
                  className="ml-1 inline-flex h-7 items-center gap-1 rounded-md border border-[#E1E3E1] px-2 text-[12px] font-medium text-[#444746] hover:bg-[#EDF2FA]"
                >
                  <Copy className="h-3.5 w-3.5" />
                  Kopiuj
                </button>
              </div>

              <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
                <button
                  type="button"
                  onClick={handleOpenQrConnect}
                  className="inline-flex h-10 items-center gap-2 whitespace-nowrap rounded-lg bg-[#0B57D0] px-4 text-[13px] font-medium text-white hover:bg-[#0842A0]"
                >
                  <QrCode className="h-4 w-4" />
                  Pokaż kod QR dla telefonu
                </button>
                <button
                  type="button"
                  onClick={() => handleCopyText(shareUrl, 'Skopiowano link do FileShare.')}
                  className="inline-flex h-10 items-center gap-2 whitespace-nowrap rounded-lg border border-[#E1E3E1] bg-white px-4 text-[13px] font-medium text-[#1F1F1F] hover:bg-[#EDF2FA]"
                >
                  <Link2 className="h-4 w-4 text-[#444746]" />
                  Kopiuj link
                </button>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {peers.map((peer) => {
                const tone = getPeerVisualTone(peer.nickname);
                const isDragHover = dragTargetPeerId === peer.id;
                const isPreparingDrive = preparingDriveForPeerId === peer.id;

                return (
                  <div
                    key={peer.id}
                    onDragOver={(e) => {
                      e.preventDefault();
                      e.dataTransfer.dropEffect = 'copy';
                      if (dragTargetPeerId !== peer.id) setDragTargetPeerId(peer.id);
                    }}
                    onDragLeave={(e) => {
                      if (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) {
                        return;
                      }
                      if (dragTargetPeerId === peer.id) setDragTargetPeerId(null);
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      setDragTargetPeerId(null);
                      const dropped = e.dataTransfer.files ? Array.from(e.dataTransfer.files) : [];
                      if (dropped.length > 0) {
                        sendFilesToPeer(peer, dropped);
                      }
                    }}
                    className={`flex flex-col justify-between rounded-2xl border p-4 transition-colors ${
                      isDragHover
                        ? 'border-[#0B57D0] bg-[#EDF2FA] ring-2 ring-[#C2E7FF]'
                        : 'border-[#E1E3E1] bg-white hover:border-[#C2E7FF] hover:bg-[#F8FAFD]'
                    }`}
                  >
                    <div className="flex items-start gap-3">
                      <div
                        className="relative flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl border text-[14px] font-bold"
                        style={{
                          backgroundColor: tone.bg,
                          color: tone.text,
                          borderColor: tone.ring,
                        }}
                      >
                        <DeviceGlyph deviceType={peer.deviceType} className="h-5 w-5" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[15px] font-semibold text-[#1F1F1F]">
                          {peer.nickname}
                        </p>
                        <p className="mt-0.5 truncate text-[12px] text-[#5F6368]">
                          {peer.osLabel} · {peer.browserLabel}
                          {peer.matchVia === 'code'
                            ? ' · Po kodzie'
                            : peer.sameAccount
                            ? ' · Twoje konto'
                            : ' · Wi-Fi'}
                        </p>
                      </div>
                    </div>

                    <div className="mt-4 flex items-center gap-2">
                      <button
                        type="button"
                        disabled={isPreparingDrive}
                        onClick={() => handlePeerPrimaryClick(peer)}
                        className="inline-flex h-9 flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg bg-[#0B57D0] px-3 text-[13px] font-medium text-white transition-colors hover:bg-[#0842A0] disabled:opacity-60"
                      >
                        {isPreparingDrive ? (
                          <>
                            <Loader2 className="h-4 w-4 animate-spin" />
                            Przygotowywanie...
                          </>
                        ) : queuedDriveItems.length > 0 ? (
                          <>
                            <Send className="h-4 w-4" />
                            Wyślij z Dysku ({queuedDriveItems.length})
                          </>
                        ) : (
                          <>
                            <Upload className="h-4 w-4" />
                            Wyślij pliki
                          </>
                        )}
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setTextModalPeer(peer);
                          setTextDraft('');
                        }}
                        title="Wyślij wiadomość lub link"
                        className="inline-flex h-9 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-[#E1E3E1] bg-white px-3 text-[13px] font-medium text-[#444746] transition-colors hover:bg-[#EDF2FA] hover:text-[#1F1F1F]"
                      >
                        <MessageSquare className="h-4 w-4" />
                        Tekst
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Transfers & Received Messages Feed */}
        {hasHistory && (
          <div className="mt-7">
            <div className="mb-3 flex items-center justify-between gap-3">
              <h3 className="text-[15px] font-semibold text-[#1F1F1F]">
                Transfery i wiadomości
              </h3>
              <button
                type="button"
                onClick={clearCompletedHistory}
                className="inline-flex items-center gap-1 text-[12px] font-medium text-[#5F6368] hover:text-[#1F1F1F]"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Wyczyść zakończone
              </button>
            </div>

            <div className="space-y-3">
              {transfers.map((tr) => {
                const pct =
                  tr.totalBytes > 0
                    ? Math.min(100, Math.round((tr.bytesTransferred / tr.totalBytes) * 100))
                    : tr.status === 'completed'
                    ? 100
                    : 0;
                const received = tr.receivedFiles || [];

                return (
                  <div
                    key={tr.transferId}
                    className="rounded-xl border border-[#E1E3E1] bg-white p-4"
                  >
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2 text-[13px]">
                          <span className="font-semibold text-[#1F1F1F]">
                            {tr.direction === 'outgoing'
                              ? `Do: ${tr.peerNickname}`
                              : `Od: ${tr.peerNickname}`}
                          </span>
                          <span aria-hidden="true" className="text-[#9AA0A6]">
                            ·
                          </span>
                          <span className="tabular-nums text-[#5F6368]">
                            {tr.files.length}{' '}
                            {tr.files.length === 1 ? 'plik' : tr.files.length < 5 ? 'pliki' : 'plików'}{' '}
                            · {formatBytes(tr.totalBytes)}
                          </span>
                          <span aria-hidden="true" className="text-[#9AA0A6]">
                            ·
                          </span>
                          <span
                            className={`font-medium ${
                              tr.status === 'completed'
                                ? 'text-[#137333]'
                                : tr.status === 'error' ||
                                  tr.status === 'rejected' ||
                                  tr.status === 'cancelled'
                                ? 'text-[#C5221F]'
                                : 'text-[#0B57D0]'
                            }`}
                          >
                            {tr.status === 'waiting-accept'
                              ? 'Oczekuje na akceptację...'
                              : tr.status === 'transferring'
                              ? `Przesyłanie · ${pct}% · ${formatTransferSpeed(tr.speedBytesPerSec)}`
                              : tr.status === 'completed'
                              ? 'Zakończono'
                              : tr.status === 'rejected'
                              ? 'Odrzucono'
                              : tr.status === 'cancelled'
                              ? 'Anulowano'
                              : 'Błąd transferu'}
                          </span>
                        </div>
                        {tr.errorMessage && (
                          <p className="mt-1 text-[12px] text-[#C5221F]">{tr.errorMessage}</p>
                        )}
                      </div>

                      <div className="flex shrink-0 items-center gap-2">
                        {(tr.status === 'waiting-accept' || tr.status === 'transferring') && (
                          <button
                            type="button"
                            onClick={() => cancelTransfer(tr.transferId)}
                            className="inline-flex h-8 items-center whitespace-nowrap rounded-lg border border-[#E1E3E1] bg-white px-3 text-[12px] font-medium text-[#444746] hover:bg-[#FCE8E6] hover:text-[#C5221F]"
                          >
                            Anuluj
                          </button>
                        )}
                        {tr.direction === 'incoming' &&
                          tr.status === 'completed' &&
                          received.length > 1 && (
                            <button
                              type="button"
                              onClick={() => void handleSaveAllReceivedFiles(received)}
                              className="inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-lg bg-[#0B57D0] px-3 text-[12px] font-medium text-white hover:bg-[#0842A0]"
                            >
                              {isMobileDeviceBrowser() ? (
                                <>
                                  <Share2 className="h-3.5 w-3.5" />
                                  Zapisz wszystkie ({received.length})
                                </>
                              ) : (
                                <>
                                  <Download className="h-3.5 w-3.5" />
                                  Pobierz wszystkie ({received.length})
                                </>
                              )}
                            </button>
                          )}
                      </div>
                    </div>

                    {(tr.status === 'transferring' || tr.status === 'waiting-accept') && (
                      <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-[#E9EEF6]">
                        <div
                          className="h-full rounded-full bg-[#0B57D0] transition-[width] duration-150"
                          style={{ width: `${tr.status === 'waiting-accept' ? 8 : pct}%` }}
                        />
                      </div>
                    )}

                    {/* Incoming completed files */}
                    {tr.direction === 'incoming' &&
                      tr.status === 'completed' &&
                      received.length > 0 && (
                        <div className="mt-3 divide-y divide-[#F0F4F9] border-t border-[#F0F4F9] pt-2">
                          {received.map((rf) => (
                            <div
                              key={rf.id}
                              className="flex items-center justify-between gap-3 py-2"
                            >
                              <div className="flex min-w-0 items-center gap-3">
                                {rf.previewUrl ? (
                                  <img
                                    src={rf.previewUrl}
                                    alt={rf.name}
                                    referrerPolicy="no-referrer"
                                    className="h-10 w-10 shrink-0 rounded-lg border border-[#E1E3E1] object-cover"
                                  />
                                ) : (
                                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-[#F0F4F9] text-[#444746]">
                                    <FileIcon className="h-5 w-5" />
                                  </div>
                                )}
                                <div className="min-w-0">
                                  <p className="truncate text-[13px] font-medium text-[#1F1F1F]">
                                    {rf.name}
                                  </p>
                                  <p className="text-[11px] tabular-nums text-[#5F6368]">
                                    {formatBytes(rf.size)}
                                  </p>
                                </div>
                              </div>
                              <button
                                type="button"
                                onClick={() => saveBlobOnDevice(rf.blob, rf.name)}
                                className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#C2E7FF] bg-[#EDF2FA] px-3 text-[12px] font-medium text-[#0B57D0] hover:bg-[#D3E3FD]"
                              >
                                <Download className="h-3.5 w-3.5" />
                                Zapisz
                              </button>
                            </div>
                          ))}
                        </div>
                      )}

                    {/* Outgoing file summary */}
                    {tr.direction === 'outgoing' && (
                      <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-[#5F6368]">
                        {tr.files.slice(0, 4).map((f, idx) => (
                          <span key={`${tr.transferId}-out-${idx}`} className="truncate max-w-[220px]">
                            {f.name}
                            {idx < Math.min(3, tr.files.length - 1) ? ',' : ''}
                          </span>
                        ))}
                        {tr.files.length > 4 && <span>+{tr.files.length - 4} więcej</span>}
                      </div>
                    )}
                  </div>
                );
              })}

              {messages.map((m) => (
                <div
                  key={m.id}
                  className="flex flex-col gap-2 rounded-xl border border-[#E1E3E1] bg-white p-4 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 text-[12px] text-[#5F6368]">
                      <span className="font-semibold text-[#1F1F1F]">
                        {m.direction === 'incoming'
                          ? `Wiadomość od ${m.peerNickname}`
                          : `Wysłano do ${m.peerNickname}`}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="tabular-nums">
                        {new Date(m.createdAt).toLocaleTimeString('pl-PL', {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </span>
                    </div>
                    {isLikelyUrl(m.text) ? (
                      <a
                        href={m.text.trim()}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="mt-1 block break-all text-[13px] font-medium text-[#0B57D0] underline"
                      >
                        {m.text}
                      </a>
                    ) : (
                      <p className="mt-1 whitespace-pre-wrap break-words text-[13px] text-[#1F1F1F]">
                        {m.text}
                      </p>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      void handleCopyText(m.text, 'Skopiowano wiadomość do schowka.', m.id)
                    }
                    className="inline-flex h-8 shrink-0 items-center gap-1.5 self-start whitespace-nowrap rounded-lg border border-[#E1E3E1] bg-white px-3 text-[12px] font-medium text-[#444746] hover:bg-[#EDF2FA] sm:self-center"
                  >
                    {copiedMsgId === m.id ? (
                      <>
                        <Check className="h-3.5 w-3.5 text-[#137333]" />
                        Skopiowano
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" />
                        Kopiuj
                      </>
                    )}
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* QR Code Connect Modal */}
      {qrModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
          onClick={() => setQrModalOpen(false)}
        >
          <div
            className="w-full max-w-md rounded-2xl border border-[#E1E3E1] bg-white p-6 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-[18px] font-semibold text-[#1F1F1F]">
                  Połącz drugie urządzenie
                </h3>
                <p className="mt-1 text-[13px] text-[#5F6368]">
                  Zeskanuj kod QR aparatem w telefonie albo wpisz kod pokoju na drugim urządzeniu.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setQrModalOpen(false)}
                aria-label="Zamknij"
                className="flex h-8 w-8 items-center justify-center rounded-full text-[#444746] hover:bg-[#F0F4F9]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-5 flex flex-col items-center">
              {qrDataUrl ? (
                <img
                  src={qrDataUrl}
                  alt={`Kod QR połączenia ${qrTargetCode}`}
                  referrerPolicy="no-referrer"
                  className="h-56 w-56 rounded-xl border border-[#E1E3E1] bg-white p-2"
                />
              ) : (
                <div className="flex h-56 w-56 items-center justify-center rounded-xl border border-[#E1E3E1] bg-[#F8FAFD]">
                  <Loader2 className="h-6 w-6 animate-spin text-[#0B57D0]" />
                </div>
              )}

              <div className="mt-4 flex items-center gap-2">
                <span className="text-[12px] text-[#5F6368]">Kod urządzenia:</span>
                <span className="font-mono text-[18px] font-bold tracking-wider text-[#1F1F1F]">
                  {qrTargetCode}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    void handleCopyText(qrTargetCode, 'Skopiowano kod.');
                    setCopiedCode(true);
                    window.setTimeout(() => setCopiedCode(false), 1800);
                  }}
                  className="inline-flex h-7 items-center gap-1 rounded-md border border-[#E1E3E1] px-2 text-[12px] font-medium text-[#444746] hover:bg-[#EDF2FA]"
                >
                  {copiedCode ? <Check className="h-3.5 w-3.5 text-[#137333]" /> : <Copy className="h-3.5 w-3.5" />}
                  {copiedCode ? 'Skopiowano' : 'Kopiuj'}
                </button>
              </div>

              <div className="mt-4 flex w-full items-center gap-2">
                <input
                  type="text"
                  readOnly
                  value={shareUrl}
                  className="h-9 min-w-0 flex-1 rounded-lg border border-[#E1E3E1] bg-[#F8FAFD] px-3 text-[12px] text-[#444746]"
                />
                <button
                  type="button"
                  onClick={() => {
                    void handleCopyText(shareUrl, 'Skopiowano link do pokoju FileShare.');
                    setCopiedLink(true);
                    window.setTimeout(() => setCopiedLink(false), 1800);
                  }}
                  className="inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-[#0B57D0] px-3.5 text-[13px] font-medium text-white hover:bg-[#0842A0]"
                >
                  {copiedLink ? <Check className="h-4 w-4" /> : <Link2 className="h-4 w-4" />}
                  {copiedLink ? 'Skopiowano' : 'Kopiuj link'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Send Text Message Modal */}
      {textModalPeer && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
          onClick={() => setTextModalPeer(null)}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!textDraft.trim()) return;
              if (sendTextMessage(textModalPeer, textDraft)) {
                onToast?.(`Wysłano tekst do „${textModalPeer.nickname}”.`);
                setTextModalPeer(null);
                setTextDraft('');
              }
            }}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl border border-[#E1E3E1] bg-white p-6 shadow-xl"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-[17px] font-semibold text-[#1F1F1F]">
                  Wyślij tekst do {textModalPeer.nickname}
                </h3>
                <p className="mt-0.5 text-[12px] text-[#5F6368]">
                  Link, hasło lub szybka notatka trafi od razu na drugie urządzenie.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setTextModalPeer(null)}
                aria-label="Zamknij"
                className="flex h-8 w-8 items-center justify-center rounded-full text-[#444746] hover:bg-[#F0F4F9]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <textarea
              value={textDraft}
              onChange={(e) => setTextDraft(e.target.value)}
              rows={4}
              autoFocus
              placeholder="Wklej link lub wpisz wiadomość..."
              className="mt-4 w-full rounded-xl border border-[#E1E3E1] bg-[#F8FAFD] p-3 text-[13px] text-[#1F1F1F] focus:border-[#0B57D0] focus:bg-white focus:outline-none"
            />

            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setTextModalPeer(null)}
                className="inline-flex h-9 items-center rounded-lg border border-[#E1E3E1] bg-white px-4 text-[13px] font-medium text-[#444746] hover:bg-[#F0F4F9]"
              >
                Anuluj
              </button>
              <button
                type="submit"
                disabled={!textDraft.trim()}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#0B57D0] px-4 text-[13px] font-medium text-white hover:bg-[#0842A0] disabled:opacity-50"
              >
                <Send className="h-4 w-4" />
                Wyślij
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
