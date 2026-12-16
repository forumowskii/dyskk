import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  FileShareFileMeta,
  FileShareOfferPayload,
  FileSharePeerInfo,
  FileShareReceivedFile,
  FileShareTextMessage,
  FileShareTransferRecord,
} from '../types/fileshare';
import { getCurrentIdToken } from '../firebase';
import {
  base64ToUint8,
  FileShareCloudBridge,
  RTC_CONFIG,
  sendCloudSignal,
  toCloudRoomKey,
  uint8ToBase64,
  type CloudSignalPayload,
} from '../utils/fileshareCloud';
import {
  detectClientDeviceMetadata,
  generateRandomAnimalNickname,
  generateRandomRoomCode,
  normalizeRoomCode,
  sanitizeNickname,
} from '../utils/fileshareNames';
import { isMobileDeviceBrowser, saveBlobOnDevice } from '../utils/mobileDownload';

const NICKNAME_STORAGE_KEY = 'dualdrive_fileshare_nickname_v1';
const DEVICE_CODE_STORAGE_KEY = 'dualdrive_fileshare_device_code_v1';
const AUTO_ACCEPT_STORAGE_KEY = 'dualdrive_fileshare_auto_accept_v1';
const CHUNK_SIZE = 256 * 1024;
const RTC_CHUNK_SIZE = 64 * 1024;
const CLOUD_RELAY_CHUNK_SIZE = 128 * 1024;
const WINDOW_SIZE = 6;
const CLOUD_WINDOW_SIZE = 2;
const MAX_WS_BUFFERED = 4 * 1024 * 1024;
const MAX_RTC_BUFFERED = 1024 * 1024;

function makeUuid36(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (ch) => {
    const r = Math.floor(Math.random() * 16);
    const v = ch === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function readInitialNickname(): string {
  try {
    const saved = sanitizeNickname(localStorage.getItem(NICKNAME_STORAGE_KEY) || '');
    if (saved) return saved;
  } catch {
    // Ignore storage error
  }
  const generated = generateRandomAnimalNickname();
  try {
    localStorage.setItem(NICKNAME_STORAGE_KEY, generated);
  } catch {
    // Ignore
  }
  return generated;
}

function readInitialDeviceCode(): string {
  try {
    const saved = normalizeRoomCode(localStorage.getItem(DEVICE_CODE_STORAGE_KEY) || '');
    if (saved && saved.length >= 4) return saved;
  } catch {
    // Ignore storage error
  }
  const generated = generateRandomRoomCode();
  try {
    localStorage.setItem(DEVICE_CODE_STORAGE_KEY, generated);
  } catch {
    // Ignore
  }
  return generated;
}

function readInitialRoomFromLocation(): string {
  if (typeof window === 'undefined') return '';
  try {
    const searchParams = new URLSearchParams(window.location.search);
    const fromSearch = normalizeRoomCode(searchParams.get('room') || '');
    if (fromSearch) return fromSearch;
    const hash = window.location.hash || '';
    const qIdx = hash.indexOf('?');
    if (qIdx >= 0) {
      const hashParams = new URLSearchParams(hash.slice(qIdx + 1));
      return normalizeRoomCode(hashParams.get('room') || '');
    }
  } catch {
    // Ignore
  }
  return '';
}

function readInitialAutoAccept(): boolean {
  try {
    return localStorage.getItem(AUTO_ACCEPT_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

interface OutgoingJob {
  transferId: string;
  peerId: string;
  transport: 'ws' | 'cloud';
  cloudRoomKey?: string;
  files: File[];
  totalBytes: number;
  cancelled: boolean;
  ackSeq: number;
  wakeAck: (() => void) | null;
}

interface IncomingJob {
  transferId: string;
  transport: 'ws' | 'cloud';
  cloudRoomKey?: string;
  fromPeer: FileSharePeerInfo;
  files: FileShareFileMeta[];
  totalBytes: number;
  bytesReceived: number;
  chunksByFile: Uint8Array[][];
  completedFiles: FileShareReceivedFile[];
  startedAt: number;
  lastUiUpdateAt: number;
  lastAckSentSeq: number;
}

export type FileShareConnectionState = 'connecting' | 'connected' | 'reconnecting' | 'offline';

export function useFileShareSocket(authUid?: string | null) {
  const [wsState, setWsState] = useState<FileShareConnectionState>('connecting');
  const [cloudReady, setCloudReady] = useState(false);
  const [selfPeer, setSelfPeer] = useState<FileSharePeerInfo | null>(null);
  const [wsPeers, setWsPeers] = useState<FileSharePeerInfo[]>([]);
  const [cloudPeers, setCloudPeers] = useState<FileSharePeerInfo[]>([]);
  const [nickname, setNicknameState] = useState<string>(readInitialNickname);
  const [deviceCode, setDeviceCodeState] = useState<string>(readInitialDeviceCode);
  const [roomCode, setRoomCodeState] = useState<string>(readInitialRoomFromLocation);
  const [autoAccept, setAutoAcceptState] = useState<boolean>(readInitialAutoAccept);
  const [pendingOffers, setPendingOffers] = useState<FileShareOfferPayload[]>([]);
  const [transfers, setTransfers] = useState<FileShareTransferRecord[]>([]);
  const [messages, setMessages] = useState<FileShareTextMessage[]>([]);

  const clientIdRef = useRef<string>(makeUuid36());
  const wsRef = useRef<WebSocket | null>(null);
  const cloudBridgeRef = useRef<FileShareCloudBridge | null>(null);
  const nicknameRef = useRef(nickname);
  nicknameRef.current = nickname;
  const deviceCodeRef = useRef(deviceCode);
  deviceCodeRef.current = deviceCode;
  const roomCodeRef = useRef(roomCode);
  roomCodeRef.current = roomCode;
  const autoAcceptRef = useRef(autoAccept);
  autoAcceptRef.current = autoAccept;

  const outgoingJobsRef = useRef<Map<string, OutgoingJob>>(new Map());
  const incomingJobsRef = useRef<Map<string, IncomingJob>>(new Map());
  const cloudOfferRoutesRef = useRef<Map<string, { roomKey: string; peerId: string }>>(new Map());
  const rtcPeersRef = useRef<Map<string, RTCPeerConnection>>(new Map());
  const pendingIceRef = useRef<Map<string, RTCIceCandidateInit[]>>(new Map());
  const reconnectTimerRef = useRef<number | null>(null);
  const reconnectAttemptRef = useRef(0);
  const mountedRef = useRef(true);

  const peers = useMemo(() => {
    const merged = new Map<string, FileSharePeerInfo>();
    for (const p of wsPeers) {
      merged.set(p.id, { ...p, transport: 'ws' });
    }
    for (const cp of cloudPeers) {
      const existing = merged.get(cp.id);
      if (existing) {
        merged.set(cp.id, {
          ...existing,
          deviceCode: existing.deviceCode || cp.deviceCode,
          cloudRoomKey: cp.cloudRoomKey,
          matchVia: existing.matchVia || cp.matchVia || 'code',
        });
      } else {
        merged.set(cp.id, { ...cp, transport: 'cloud' });
      }
    }
    return Array.from(merged.values());
  }, [wsPeers, cloudPeers]);

  const peersRef = useRef<FileSharePeerInfo[]>(peers);
  peersRef.current = peers;

  const connectionState: FileShareConnectionState =
    wsState === 'connected' || cloudReady ? 'connected' : wsState;

  const closeRtcForTransfer = useCallback((transferId: string) => {
    const pc = rtcPeersRef.current.get(transferId);
    if (pc) {
      rtcPeersRef.current.delete(transferId);
      try {
        pc.close();
      } catch {
        // Ignore
      }
    }
    pendingIceRef.current.delete(transferId);
  }, []);

  const sendControl = useCallback((payload: Record<string, unknown>) => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    try {
      ws.send(JSON.stringify(payload));
      return true;
    } catch {
      return false;
    }
  }, []);

  const updateTransferRecord = useCallback(
    (transferId: string, updater: (prev: FileShareTransferRecord) => FileShareTransferRecord) => {
      setTransfers((prev) =>
        prev.map((item) => (item.transferId === transferId ? updater(item) : item))
      );
    },
    []
  );

  const ingestIncomingChunk = useCallback(
    (
      transferId: string,
      fileIndex: number,
      seq: number,
      flags: number,
      payload: Uint8Array
    ) => {
      const job = incomingJobsRef.current.get(transferId);
      if (!job) return;
      const fileMeta = job.files[fileIndex];
      if (!fileMeta) return;

      if (payload.byteLength > 0) {
        job.chunksByFile[fileIndex].push(payload.slice());
      }
      job.bytesReceived += payload.byteLength;

      if (seq - job.lastAckSentSeq >= 2 || (flags & 1) !== 0 || (flags & 2) !== 0) {
        job.lastAckSentSeq = seq;
        if (job.transport === 'cloud' && job.cloudRoomKey) {
          void sendCloudSignal(job.cloudRoomKey, job.fromPeer.id, {
            type: 'transfer:chunk-ack',
            transferId,
            ackSeq: seq + 1,
          }).catch(() => {});
        } else {
          sendControl({
            type: 'transfer:chunk-ack',
            transferId,
            ackSeq: seq + 1,
          });
        }
      }

      if ((flags & 1) !== 0) {
        const parts = job.chunksByFile[fileIndex];
        const blobParts: BlobPart[] = parts.map((chunk) => {
          const copy = new Uint8Array(chunk.byteLength);
          copy.set(chunk);
          return copy.buffer;
        });
        const blob = new Blob(blobParts, {
          type: fileMeta.mimeType || 'application/octet-stream',
        });
        job.chunksByFile[fileIndex] = [];

        let previewUrl: string | undefined;
        if ((fileMeta.mimeType || '').startsWith('image/')) {
          previewUrl = URL.createObjectURL(blob);
        }
        job.completedFiles.push({
          id: `${transferId}-${fileIndex}`,
          name: fileMeta.name,
          size: fileMeta.size || blob.size,
          mimeType: fileMeta.mimeType || 'application/octet-stream',
          blob,
          previewUrl,
        });
      }

      const now = Date.now();
      const isFinal = (flags & 2) !== 0;

      if (isFinal) {
        incomingJobsRef.current.delete(transferId);
        closeRtcForTransfer(transferId);
        if (job.transport === 'cloud' && job.cloudRoomKey) {
          void sendCloudSignal(job.cloudRoomKey, job.fromPeer.id, {
            type: 'transfer:complete',
            transferId,
          }).catch(() => {});
        } else {
          sendControl({ type: 'transfer:complete', transferId });
        }

        const elapsedSec = Math.max(0.05, (now - job.startedAt) / 1000);
        const speed = job.bytesReceived / elapsedSec;
        const completedFiles = job.completedFiles;

        setTransfers((prev) =>
          prev.map((rec) =>
            rec.transferId === transferId
              ? {
                  ...rec,
                  bytesTransferred: job.totalBytes || job.bytesReceived,
                  speedBytesPerSec: speed,
                  status: 'completed',
                  completedAt: now,
                  receivedFiles: completedFiles,
                }
              : rec
          )
        );

        if (completedFiles.length === 1) {
          saveBlobOnDevice(completedFiles[0].blob, completedFiles[0].name);
        } else if (completedFiles.length > 1 && !isMobileDeviceBrowser()) {
          completedFiles.forEach((f, idx) => {
            window.setTimeout(() => {
              saveBlobOnDevice(f.blob, f.name);
            }, idx * 260);
          });
        }
        return;
      }

      if (now - job.lastUiUpdateAt >= 100) {
        job.lastUiUpdateAt = now;
        const elapsedSec = Math.max(0.05, (now - job.startedAt) / 1000);
        const speed = job.bytesReceived / elapsedSec;
        const receivedSoFar = job.bytesReceived;
        updateTransferRecord(transferId, (rec) => ({
          ...rec,
          bytesTransferred: receivedSoFar,
          speedBytesPerSec: speed,
        }));
      }
    },
    [closeRtcForTransfer, sendControl, updateTransferRecord]
  );

  const handleIncomingBinaryFrame = useCallback(
    (buffer: ArrayBuffer) => {
      if (buffer.byteLength < 48) return;
      const bytes = new Uint8Array(buffer);
      const transferId = new TextDecoder().decode(bytes.subarray(0, 36));
      const dv = new DataView(buffer);
      const fileIndex = dv.getUint32(36, false);
      const seq = dv.getUint32(40, false);
      const flags = dv.getUint32(44, false);
      const payload = new Uint8Array(buffer, 48);
      ingestIncomingChunk(transferId, fileIndex, seq, flags, payload);
    },
    [ingestIncomingChunk]
  );

  const startOutgoingStream = useCallback(
    async (transferId: string) => {
      const job = outgoingJobsRef.current.get(transferId);
      const ws = wsRef.current;
      if (!job || !ws || ws.readyState !== WebSocket.OPEN) return;

      const encoder = new TextEncoder();
      const idBytes = encoder.encode(transferId);
      const startedAt = Date.now();
      let sentBytes = 0;
      let seq = 0;
      let lastUiUpdate = 0;

      updateTransferRecord(transferId, (rec) => ({
        ...rec,
        status: 'transferring',
      }));

      try {
        for (let fileIndex = 0; fileIndex < job.files.length; fileIndex += 1) {
          if (job.cancelled) return;
          const file = job.files[fileIndex];
          const isLastFile = fileIndex === job.files.length - 1;
          const totalFileBytes = file.size;

          if (totalFileBytes === 0) {
            const flags = 1 | (isLastFile ? 2 : 0);
            const frame = new Uint8Array(48);
            frame.set(idBytes.subarray(0, 36), 0);
            const dv = new DataView(frame.buffer);
            dv.setUint32(36, fileIndex, false);
            dv.setUint32(40, seq, false);
            dv.setUint32(44, flags, false);
            ws.send(frame.buffer);
            seq += 1;
            continue;
          }

          let offset = 0;
          while (offset < totalFileBytes) {
            if (job.cancelled) return;
            const currentWs = wsRef.current;
            if (!currentWs || currentWs.readyState !== WebSocket.OPEN) {
              throw new Error('Połączenie sieciowe zostało przerwane podczas wysyłania.');
            }

            while (
              !job.cancelled &&
              (seq - job.ackSeq >= WINDOW_SIZE || currentWs.bufferedAmount > MAX_WS_BUFFERED)
            ) {
              await new Promise<void>((resolve) => {
                let timerId = 0;
                const finish = () => {
                  window.clearTimeout(timerId);
                  if (job.wakeAck === finish) job.wakeAck = null;
                  resolve();
                };
                job.wakeAck = finish;
                timerId = window.setTimeout(finish, 80);
              });
            }

            if (job.cancelled) return;

            const end = Math.min(totalFileBytes, offset + CHUNK_SIZE);
            const sliceBuf = await file.slice(offset, end).arrayBuffer();
            const payload = new Uint8Array(sliceBuf);
            const isLastChunkOfFile = end >= totalFileBytes;
            const flags = (isLastChunkOfFile ? 1 : 0) | (isLastChunkOfFile && isLastFile ? 2 : 0);

            const frame = new Uint8Array(48 + payload.byteLength);
            frame.set(idBytes.subarray(0, 36), 0);
            const dv = new DataView(frame.buffer);
            dv.setUint32(36, fileIndex, false);
            dv.setUint32(40, seq, false);
            dv.setUint32(44, flags, false);
            frame.set(payload, 48);

            currentWs.send(frame.buffer);
            seq += 1;
            offset = end;
            sentBytes += payload.byteLength;

            const now = Date.now();
            if (now - lastUiUpdate >= 100 || (flags & 2) !== 0) {
              lastUiUpdate = now;
              const elapsedSec = Math.max(0.05, (now - startedAt) / 1000);
              const speed = sentBytes / elapsedSec;
              const capturedSent = sentBytes;
              updateTransferRecord(transferId, (rec) => ({
                ...rec,
                bytesTransferred: capturedSent,
                speedBytesPerSec: speed,
              }));
            }
          }
        }
      } catch (err) {
        if (!job.cancelled) {
          outgoingJobsRef.current.delete(transferId);
          updateTransferRecord(transferId, (rec) => ({
            ...rec,
            status: 'error',
            errorMessage: err instanceof Error ? err.message : 'Błąd wysyłania pliku.',
          }));
        }
      }
    },
    [updateTransferRecord]
  );

  const startCloudOutgoingStream = useCallback(
    async (transferId: string) => {
      const job = outgoingJobsRef.current.get(transferId);
      if (!job || !job.cloudRoomKey) return;
      const roomKey = job.cloudRoomKey;

      updateTransferRecord(transferId, (rec) => ({
        ...rec,
        status: 'transferring',
      }));

      // Attempt fast direct WebRTC DataChannel first (works across any Wi-Fi / 5G network)
      let openDc: RTCDataChannel | null = null;
      if (typeof RTCPeerConnection !== 'undefined') {
        try {
          const pc = new RTCPeerConnection(RTC_CONFIG);
          rtcPeersRef.current.set(transferId, pc);
          const dc = pc.createDataChannel('fileshare', { ordered: true });
          dc.binaryType = 'arraybuffer';
          dc.bufferedAmountLowThreshold = 256 * 1024;

          pc.onicecandidate = (ev) => {
            if (ev.candidate) {
              void sendCloudSignal(roomKey, job.peerId, {
                type: 'rtc:ice',
                transferId,
                fromPeerId: clientIdRef.current,
                candidate: ev.candidate.toJSON(),
              }).catch(() => {});
            }
          };

          const dcOpenPromise = new Promise<RTCDataChannel | null>((resolve) => {
            let settled = false;
            const done = (ch: RTCDataChannel | null) => {
              if (settled) return;
              settled = true;
              window.clearTimeout(timer);
              resolve(ch);
            };
            const timer = window.setTimeout(() => done(null), 3500);
            dc.onopen = () => done(dc);
            dc.onerror = () => done(null);
            pc.onconnectionstatechange = () => {
              if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
                done(null);
              }
            };
          });

          const offer = await pc.createOffer();
          await pc.setLocalDescription(offer);
          await sendCloudSignal(roomKey, job.peerId, {
            type: 'rtc:offer',
            transferId,
            fromPeerId: clientIdRef.current,
            sdp: offer,
          });

          openDc = await dcOpenPromise;
          if (!openDc) {
            closeRtcForTransfer(transferId);
          }
        } catch {
          closeRtcForTransfer(transferId);
          openDc = null;
        }
      }

      if (job.cancelled) {
        closeRtcForTransfer(transferId);
        return;
      }

      const encoder = new TextEncoder();
      const idBytes = encoder.encode(transferId);
      const startedAt = Date.now();
      let sentBytes = 0;
      let seq = 0;
      let lastUiUpdate = 0;

      try {
        if (openDc && openDc.readyState === 'open') {
          // Stream over direct WebRTC DataChannel
          for (let fileIndex = 0; fileIndex < job.files.length; fileIndex += 1) {
            if (job.cancelled) return;
            const file = job.files[fileIndex];
            const isLastFile = fileIndex === job.files.length - 1;
            const totalFileBytes = file.size;

            if (totalFileBytes === 0) {
              const flags = 1 | (isLastFile ? 2 : 0);
              const frame = new Uint8Array(48);
              frame.set(idBytes.subarray(0, 36), 0);
              const dv = new DataView(frame.buffer);
              dv.setUint32(36, fileIndex, false);
              dv.setUint32(40, seq, false);
              dv.setUint32(44, flags, false);
              openDc.send(frame.buffer);
              seq += 1;
              continue;
            }

            let offset = 0;
            while (offset < totalFileBytes) {
              if (job.cancelled) return;
              if (openDc.readyState !== 'open') {
                throw new Error('Kanał WebRTC został przerwany.');
              }

              while (!job.cancelled && openDc.bufferedAmount > MAX_RTC_BUFFERED) {
                await new Promise<void>((resolve) => {
                  const timer = window.setTimeout(resolve, 60);
                  const onLow = () => {
                    window.clearTimeout(timer);
                    openDc?.removeEventListener('bufferedamountlow', onLow);
                    resolve();
                  };
                  openDc?.addEventListener('bufferedamountlow', onLow, { once: true });
                });
              }

              if (job.cancelled) return;
              const end = Math.min(totalFileBytes, offset + RTC_CHUNK_SIZE);
              const sliceBuf = await file.slice(offset, end).arrayBuffer();
              const payload = new Uint8Array(sliceBuf);
              const isLastChunkOfFile = end >= totalFileBytes;
              const flags = (isLastChunkOfFile ? 1 : 0) | (isLastChunkOfFile && isLastFile ? 2 : 0);

              const frame = new Uint8Array(48 + payload.byteLength);
              frame.set(idBytes.subarray(0, 36), 0);
              const dv = new DataView(frame.buffer);
              dv.setUint32(36, fileIndex, false);
              dv.setUint32(40, seq, false);
              dv.setUint32(44, flags, false);
              frame.set(payload, 48);

              openDc.send(frame.buffer);
              seq += 1;
              offset = end;
              sentBytes += payload.byteLength;

              const now = Date.now();
              if (now - lastUiUpdate >= 100 || (flags & 2) !== 0) {
                lastUiUpdate = now;
                const elapsedSec = Math.max(0.05, (now - startedAt) / 1000);
                const speed = sentBytes / elapsedSec;
                const capturedSent = sentBytes;
                updateTransferRecord(transferId, (rec) => ({
                  ...rec,
                  bytesTransferred: capturedSent,
                  speedBytesPerSec: speed,
                }));
              }
            }
          }
        } else {
          // Universal Firebase RTDB Chunk Relay fallback (works behind strict carrier NATs)
          for (let fileIndex = 0; fileIndex < job.files.length; fileIndex += 1) {
            if (job.cancelled) return;
            const file = job.files[fileIndex];
            const isLastFile = fileIndex === job.files.length - 1;
            const totalFileBytes = file.size;

            if (totalFileBytes === 0) {
              const flags = 1 | (isLastFile ? 2 : 0);
              await sendCloudSignal(roomKey, job.peerId, {
                type: 'transfer:chunk',
                transferId,
                fileIndex,
                seq,
                flags,
                dataB64: '',
              });
              seq += 1;
              continue;
            }

            let offset = 0;
            while (offset < totalFileBytes) {
              if (job.cancelled) return;

              while (!job.cancelled && seq - job.ackSeq >= CLOUD_WINDOW_SIZE) {
                await new Promise<void>((resolve) => {
                  let timerId = 0;
                  const finish = () => {
                    window.clearTimeout(timerId);
                    if (job.wakeAck === finish) job.wakeAck = null;
                    resolve();
                  };
                  job.wakeAck = finish;
                  timerId = window.setTimeout(finish, 120);
                });
              }

              if (job.cancelled) return;
              const end = Math.min(totalFileBytes, offset + CLOUD_RELAY_CHUNK_SIZE);
              const sliceBuf = await file.slice(offset, end).arrayBuffer();
              const payload = new Uint8Array(sliceBuf);
              const isLastChunkOfFile = end >= totalFileBytes;
              const flags = (isLastChunkOfFile ? 1 : 0) | (isLastChunkOfFile && isLastFile ? 2 : 0);

              await sendCloudSignal(roomKey, job.peerId, {
                type: 'transfer:chunk',
                transferId,
                fileIndex,
                seq,
                flags,
                dataB64: uint8ToBase64(payload),
              });

              seq += 1;
              offset = end;
              sentBytes += payload.byteLength;

              const now = Date.now();
              if (now - lastUiUpdate >= 100 || (flags & 2) !== 0) {
                lastUiUpdate = now;
                const elapsedSec = Math.max(0.05, (now - startedAt) / 1000);
                const speed = sentBytes / elapsedSec;
                const capturedSent = sentBytes;
                updateTransferRecord(transferId, (rec) => ({
                  ...rec,
                  bytesTransferred: capturedSent,
                  speedBytesPerSec: speed,
                }));
              }
            }
          }
        }
      } catch (err) {
        closeRtcForTransfer(transferId);
        if (!job.cancelled) {
          outgoingJobsRef.current.delete(transferId);
          updateTransferRecord(transferId, (rec) => ({
            ...rec,
            status: 'error',
            errorMessage: err instanceof Error ? err.message : 'Błąd wysyłania pliku.',
          }));
        }
      }
    },
    [closeRtcForTransfer, updateTransferRecord]
  );

  const acceptOffer = useCallback(
    (transferId: string, directOffer?: FileShareOfferPayload) => {
      let matchedOffer = directOffer || null;
      setPendingOffers((prev) => {
        if (!matchedOffer) {
          matchedOffer = prev.find((o) => o.transferId === transferId) || null;
        }
        return prev.filter((o) => o.transferId !== transferId);
      });

      if (!matchedOffer) return;

      const offer = matchedOffer;
      const cloudRoute = cloudOfferRoutesRef.current.get(offer.transferId);
      const isCloud = Boolean(cloudRoute || offer.fromPeer.transport === 'cloud');
      const cloudRoomKey = cloudRoute?.roomKey || offer.fromPeer.cloudRoomKey;

      const incomingJob: IncomingJob = {
        transferId: offer.transferId,
        transport: isCloud ? 'cloud' : 'ws',
        cloudRoomKey,
        fromPeer: offer.fromPeer,
        files: offer.files,
        totalBytes: offer.totalBytes,
        bytesReceived: 0,
        chunksByFile: offer.files.map(() => []),
        completedFiles: [],
        startedAt: Date.now(),
        lastUiUpdateAt: 0,
        lastAckSentSeq: -1,
      };
      incomingJobsRef.current.set(offer.transferId, incomingJob);

      const newRecord: FileShareTransferRecord = {
        transferId: offer.transferId,
        direction: 'incoming',
        peerId: offer.fromPeer.id,
        peerNickname: offer.fromPeer.nickname,
        files: offer.files,
        totalBytes: offer.totalBytes,
        bytesTransferred: 0,
        speedBytesPerSec: 0,
        status: 'transferring',
        createdAt: offer.createdAt,
      };
      setTransfers((prev) => [
        newRecord,
        ...prev.filter((t) => t.transferId !== offer.transferId),
      ]);

      if (isCloud && cloudRoomKey) {
        void sendCloudSignal(cloudRoomKey, offer.fromPeer.id, {
          type: 'transfer:accept',
          transferId: offer.transferId,
          fromPeerId: clientIdRef.current,
        }).catch(() => {});
      } else {
        sendControl({ type: 'transfer:accept', transferId: offer.transferId });
      }
    },
    [sendControl]
  );

  const rejectOffer = useCallback(
    (transferId: string) => {
      setPendingOffers((prev) => prev.filter((o) => o.transferId !== transferId));
      const cloudRoute = cloudOfferRoutesRef.current.get(transferId);
      cloudOfferRoutesRef.current.delete(transferId);
      if (cloudRoute) {
        void sendCloudSignal(cloudRoute.roomKey, cloudRoute.peerId, {
          type: 'transfer:reject',
          transferId,
          reason: 'Odbiorca odrzucił pliki.',
        }).catch(() => {});
      } else {
        sendControl({ type: 'transfer:reject', transferId });
      }
    },
    [sendControl]
  );

  const handleCloudSignal = useCallback(
    async (roomKey: string, payload: CloudSignalPayload) => {
      if (payload.type === 'text:send') {
        if (!payload.fromPeer || !payload.text) return;
        setMessages((prev) => [
          {
            id: payload.messageId || makeUuid36(),
            direction: 'incoming',
            peerId: payload.fromPeer.id,
            peerNickname: payload.fromPeer.nickname,
            text: payload.text,
            createdAt: payload.createdAt || Date.now(),
          },
          ...prev,
        ]);
        return;
      }

      if (payload.type === 'transfer:offer') {
        if (!payload.transferId || !payload.fromPeer) return;
        const taggedPeer: FileSharePeerInfo = {
          ...payload.fromPeer,
          transport: 'cloud',
          cloudRoomKey: roomKey,
          matchVia: 'code',
        };
        cloudOfferRoutesRef.current.set(payload.transferId, {
          roomKey,
          peerId: taggedPeer.id,
        });
        const offer: FileShareOfferPayload = {
          transferId: payload.transferId,
          fromPeer: taggedPeer,
          files: payload.files || [],
          totalBytes: Number(payload.totalBytes || 0),
          createdAt: Number(payload.createdAt || Date.now()),
        };
        if (autoAcceptRef.current) {
          acceptOffer(offer.transferId, offer);
        } else {
          setPendingOffers((prev) => [
            offer,
            ...prev.filter((o) => o.transferId !== offer.transferId),
          ]);
        }
        return;
      }

      if (payload.type === 'transfer:accept') {
        if (payload.transferId) {
          void startCloudOutgoingStream(payload.transferId);
        }
        return;
      }

      if (payload.type === 'transfer:reject') {
        const tid = payload.transferId;
        const job = outgoingJobsRef.current.get(tid);
        if (job) {
          job.cancelled = true;
          job.wakeAck?.();
          outgoingJobsRef.current.delete(tid);
        }
        closeRtcForTransfer(tid);
        updateTransferRecord(tid, (rec) => ({
          ...rec,
          status: 'rejected',
          errorMessage: payload.reason || 'Odbiorca odrzucił pliki.',
        }));
        return;
      }

      if (payload.type === 'transfer:cancel') {
        const tid = payload.transferId;
        const outJob = outgoingJobsRef.current.get(tid);
        if (outJob) {
          outJob.cancelled = true;
          outJob.wakeAck?.();
          outgoingJobsRef.current.delete(tid);
        }
        incomingJobsRef.current.delete(tid);
        cloudOfferRoutesRef.current.delete(tid);
        closeRtcForTransfer(tid);
        setPendingOffers((prev) => prev.filter((o) => o.transferId !== tid));
        updateTransferRecord(tid, (rec) =>
          rec.status === 'completed'
            ? rec
            : {
                ...rec,
                status: 'cancelled',
                errorMessage: payload.reason || 'Transfer przerwany.',
              }
        );
        return;
      }

      if (payload.type === 'transfer:complete') {
        const tid = payload.transferId;
        const job = outgoingJobsRef.current.get(tid);
        closeRtcForTransfer(tid);
        if (job) {
          outgoingJobsRef.current.delete(tid);
          updateTransferRecord(tid, (rec) => ({
            ...rec,
            bytesTransferred: rec.totalBytes,
            status: 'completed',
            completedAt: Date.now(),
          }));
        }
        return;
      }

      if (payload.type === 'transfer:chunk-ack') {
        const job = outgoingJobsRef.current.get(payload.transferId);
        if (job && payload.ackSeq > job.ackSeq) {
          job.ackSeq = payload.ackSeq;
          job.wakeAck?.();
        }
        return;
      }

      if (payload.type === 'transfer:chunk') {
        const bytes = payload.dataB64 ? base64ToUint8(payload.dataB64) : new Uint8Array(0);
        ingestIncomingChunk(
          payload.transferId,
          payload.fileIndex,
          payload.seq,
          payload.flags,
          bytes
        );
        return;
      }

      if (payload.type === 'rtc:offer') {
        const tid = payload.transferId;
        if (typeof RTCPeerConnection === 'undefined') return;
        closeRtcForTransfer(tid);
        const pc = new RTCPeerConnection(RTC_CONFIG);
        rtcPeersRef.current.set(tid, pc);

        pc.onicecandidate = (ev) => {
          if (ev.candidate) {
            void sendCloudSignal(roomKey, payload.fromPeerId, {
              type: 'rtc:ice',
              transferId: tid,
              fromPeerId: clientIdRef.current,
              candidate: ev.candidate.toJSON(),
            }).catch(() => {});
          }
        };

        pc.ondatachannel = (ev) => {
          const dc = ev.channel;
          dc.binaryType = 'arraybuffer';
          dc.onmessage = (msgEv) => {
            if (msgEv.data instanceof ArrayBuffer) {
              handleIncomingBinaryFrame(msgEv.data);
            } else if (msgEv.data instanceof Blob) {
              void msgEv.data.arrayBuffer().then(handleIncomingBinaryFrame);
            }
          };
        };

        try {
          await pc.setRemoteDescription(new RTCSessionDescription(payload.sdp));
          const queuedIce = pendingIceRef.current.get(tid) || [];
          pendingIceRef.current.delete(tid);
          for (const cand of queuedIce) {
            await pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
          }
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          await sendCloudSignal(roomKey, payload.fromPeerId, {
            type: 'rtc:answer',
            transferId: tid,
            fromPeerId: clientIdRef.current,
            sdp: answer,
          });
        } catch {
          closeRtcForTransfer(tid);
        }
        return;
      }

      if (payload.type === 'rtc:answer') {
        const pc = rtcPeersRef.current.get(payload.transferId);
        if (!pc) return;
        try {
          await pc.setRemoteDescription(new RTCSessionDescription(payload.sdp));
          const queuedIce = pendingIceRef.current.get(payload.transferId) || [];
          pendingIceRef.current.delete(payload.transferId);
          for (const cand of queuedIce) {
            await pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
          }
        } catch {
          // Will gracefully fall back to RTDB relay
        }
        return;
      }

      if (payload.type === 'rtc:ice') {
        const tid = payload.transferId;
        const pc = rtcPeersRef.current.get(tid);
        if (!pc || !pc.remoteDescription) {
          const list = pendingIceRef.current.get(tid) || [];
          list.push(payload.candidate);
          pendingIceRef.current.set(tid, list);
          return;
        }
        try {
          await pc.addIceCandidate(new RTCIceCandidate(payload.candidate));
        } catch {
          // Ignore invalid candidate
        }
      }
    },
    [
      acceptOffer,
      closeRtcForTransfer,
      handleIncomingBinaryFrame,
      ingestIncomingChunk,
      startCloudOutgoingStream,
      updateTransferRecord,
    ]
  );

  // Cloud Bridge (Firebase RTDB + WebRTC) for cross-network / cross-origin code pairing
  useEffect(() => {
    const meta = detectClientDeviceMetadata();
    const bridge = new FileShareCloudBridge(
      {
        id: clientIdRef.current,
        nickname: nicknameRef.current,
        deviceType: meta.deviceType,
        osLabel: meta.osLabel,
        browserLabel: meta.browserLabel,
        deviceCode: deviceCodeRef.current,
        roomCode: roomCodeRef.current,
      },
      {
        onPeersChanged: (nextPeers) => {
          setCloudPeers(nextPeers);
        },
        onSignal: (roomKey, payload) => {
          void handleCloudSignal(roomKey, payload);
        },
        onStatusChange: (ready) => {
          setCloudReady(ready);
        },
      }
    );
    cloudBridgeRef.current = bridge;

    return () => {
      bridge.destroy();
      cloudBridgeRef.current = null;
    };
  }, [handleCloudSignal]);

  // Keep Cloud presence metadata synchronized on nickname/deviceCode/roomCode updates
  useEffect(() => {
    const meta = detectClientDeviceMetadata();
    cloudBridgeRef.current?.updateSelfMeta({
      id: clientIdRef.current,
      nickname,
      deviceType: meta.deviceType,
      osLabel: meta.osLabel,
      browserLabel: meta.browserLabel,
      deviceCode,
      roomCode,
    });
  }, [nickname, deviceCode, roomCode]);

  // WebSocket local/fast relay connection
  useEffect(() => {
    mountedRef.current = true;
    let heartbeatId: number | null = null;

    const connect = () => {
      if (!mountedRef.current) return;
      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) return;

      setWsState(reconnectAttemptRef.current > 0 ? 'reconnecting' : 'connecting');

      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const params = new URLSearchParams();
      params.set('clientId', clientIdRef.current);
      if (nicknameRef.current) params.set('nickname', nicknameRef.current);
      if (deviceCodeRef.current) params.set('deviceCode', deviceCodeRef.current);
      if (roomCodeRef.current) params.set('room', roomCodeRef.current);

      const wsUrl = `${proto}//${window.location.host}/ws/fileshare?${params.toString()}`;
      const ws = new WebSocket(wsUrl);
      ws.binaryType = 'arraybuffer';
      wsRef.current = ws;

      ws.onopen = () => {
        if (!mountedRef.current) {
          ws.close();
          return;
        }
        reconnectAttemptRef.current = 0;
        setWsState('connected');

        ws.send(
          JSON.stringify({
            type: 'hello',
            nickname: nicknameRef.current,
            deviceCode: deviceCodeRef.current,
            roomCode: roomCodeRef.current,
            deviceHint: detectClientDeviceMetadata(),
          })
        );

        void getCurrentIdToken()
          .catch(() => null)
          .then((idToken) => {
            if (idToken && ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ type: 'auth:sync', idToken }));
            }
          });

        if (heartbeatId !== null) window.clearInterval(heartbeatId);
        heartbeatId = window.setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) {
            try {
              ws.send(JSON.stringify({ type: 'ping', ts: Date.now() }));
            } catch {
              // Ignore
            }
          }
        }, 20_000);
      };

      ws.onmessage = (event) => {
        if (event.data instanceof ArrayBuffer) {
          handleIncomingBinaryFrame(event.data);
          return;
        }
        if (typeof event.data !== 'string') return;
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(event.data) as Record<string, unknown>;
        } catch {
          return;
        }

        const type = typeof msg.type === 'string' ? msg.type : '';

        if (type === 'welcome' || type === 'peers:sync') {
          if (msg.self && typeof msg.self === 'object') {
            const nextSelf = msg.self as FileSharePeerInfo;
            setSelfPeer(nextSelf);
            if (nextSelf.id) {
              clientIdRef.current = nextSelf.id;
            }
            if (nextSelf.nickname && nextSelf.nickname !== nicknameRef.current) {
              setNicknameState(nextSelf.nickname);
              try {
                localStorage.setItem(NICKNAME_STORAGE_KEY, nextSelf.nickname);
              } catch {
                // Ignore
              }
            }
          }
          if (Array.isArray(msg.peers)) {
            setWsPeers(msg.peers as FileSharePeerInfo[]);
          }
          return;
        }

        if (type === 'transfer:offer') {
          const offer: FileShareOfferPayload = {
            transferId: String(msg.transferId || ''),
            fromPeer: {
              ...(msg.fromPeer as FileSharePeerInfo),
              transport: 'ws',
            },
            files: Array.isArray(msg.files) ? (msg.files as FileShareFileMeta[]) : [],
            totalBytes: Number(msg.totalBytes || 0),
            createdAt: Number(msg.createdAt || Date.now()),
          };
          if (!offer.transferId || !offer.fromPeer) return;
          if (autoAcceptRef.current) {
            acceptOffer(offer.transferId, offer);
          } else {
            setPendingOffers((prev) => [
              offer,
              ...prev.filter((o) => o.transferId !== offer.transferId),
            ]);
          }
          return;
        }

        if (type === 'transfer:accepted') {
          const tid = String(msg.transferId || '');
          if (tid) {
            void startOutgoingStream(tid);
          }
          return;
        }

        if (type === 'transfer:chunk-ack') {
          const tid = String(msg.transferId || '');
          const ackSeq = Number(msg.ackSeq || 0);
          const job = outgoingJobsRef.current.get(tid);
          if (job && ackSeq > job.ackSeq) {
            job.ackSeq = ackSeq;
            job.wakeAck?.();
          }
          return;
        }

        if (type === 'transfer:complete') {
          const tid = String(msg.transferId || '');
          const job = outgoingJobsRef.current.get(tid);
          if (job) {
            outgoingJobsRef.current.delete(tid);
            updateTransferRecord(tid, (rec) => ({
              ...rec,
              bytesTransferred: rec.totalBytes,
              status: 'completed',
              completedAt: Date.now(),
            }));
          }
          return;
        }

        if (type === 'transfer:rejected') {
          const tid = String(msg.transferId || '');
          const job = outgoingJobsRef.current.get(tid);
          if (job) {
            job.cancelled = true;
            job.wakeAck?.();
            outgoingJobsRef.current.delete(tid);
          }
          updateTransferRecord(tid, (rec) => ({
            ...rec,
            status: 'rejected',
            errorMessage:
              typeof msg.reason === 'string' ? msg.reason : 'Odbiorca odrzucił pliki.',
          }));
          return;
        }

        if (type === 'transfer:cancelled') {
          const tid = String(msg.transferId || '');
          const outJob = outgoingJobsRef.current.get(tid);
          if (outJob) {
            outJob.cancelled = true;
            outJob.wakeAck?.();
            outgoingJobsRef.current.delete(tid);
          }
          incomingJobsRef.current.delete(tid);
          setPendingOffers((prev) => prev.filter((o) => o.transferId !== tid));
          updateTransferRecord(tid, (rec) =>
            rec.status === 'completed'
              ? rec
              : {
                  ...rec,
                  status: 'cancelled',
                  errorMessage:
                    typeof msg.reason === 'string' ? msg.reason : 'Transfer przerwany.',
                }
          );
          return;
        }

        if (type === 'text:receive') {
          const fromPeer = msg.fromPeer as FileSharePeerInfo | undefined;
          const text = typeof msg.text === 'string' ? msg.text : '';
          const id = typeof msg.messageId === 'string' ? msg.messageId : makeUuid36();
          if (!fromPeer || !text) return;
          setMessages((prev) => [
            {
              id,
              direction: 'incoming',
              peerId: fromPeer.id,
              peerNickname: fromPeer.nickname,
              text,
              createdAt: Number(msg.createdAt || Date.now()),
            },
            ...prev,
          ]);
        }
      };

      ws.onclose = () => {
        if (heartbeatId !== null) {
          window.clearInterval(heartbeatId);
          heartbeatId = null;
        }
        if (wsRef.current === ws) {
          wsRef.current = null;
        }
        if (!mountedRef.current) return;

        for (const [tid, job] of outgoingJobsRef.current.entries()) {
          if (job.transport === 'ws') {
            job.cancelled = true;
            job.wakeAck?.();
            outgoingJobsRef.current.delete(tid);
            updateTransferRecord(tid, (rec) =>
              rec.status === 'completed'
                ? rec
                : {
                    ...rec,
                    status: 'error',
                    errorMessage: 'Utracono połączenie z siecią.',
                  }
            );
          }
        }
        for (const [tid, job] of incomingJobsRef.current.entries()) {
          if (job.transport === 'ws') {
            incomingJobsRef.current.delete(tid);
          }
        }

        setWsPeers([]);
        setWsState('reconnecting');
        const delay = Math.min(6000, 900 * Math.pow(1.6, reconnectAttemptRef.current));
        reconnectAttemptRef.current += 1;
        reconnectTimerRef.current = window.setTimeout(connect, delay);
      };

      ws.onerror = () => {
        // Closed handler triggers reconnect cleanly
      };
    };

    connect();

    return () => {
      mountedRef.current = false;
      if (heartbeatId !== null) window.clearInterval(heartbeatId);
      if (reconnectTimerRef.current !== null) window.clearTimeout(reconnectTimerRef.current);
      for (const tid of Array.from(rtcPeersRef.current.keys())) {
        closeRtcForTransfer(tid);
      }
      if (wsRef.current) {
        try {
          wsRef.current.close();
        } catch {
          // Ignore
        }
        wsRef.current = null;
      }
    };
  }, [
    acceptOffer,
    closeRtcForTransfer,
    handleIncomingBinaryFrame,
    startOutgoingStream,
    updateTransferRecord,
  ]);

  // Re-sync Firebase UID if auth state changes while FileShare is open
  useEffect(() => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    void getCurrentIdToken()
      .catch(() => null)
      .then((idToken) => {
        sendControl({
          type: 'auth:sync',
          idToken,
        });
      });
  }, [authUid, sendControl]);

  const updateNickname = useCallback(
    (nextRaw: string) => {
      const clean = sanitizeNickname(nextRaw);
      if (!clean) return false;
      setNicknameState(clean);
      try {
        localStorage.setItem(NICKNAME_STORAGE_KEY, clean);
      } catch {
        // Ignore
      }
      setSelfPeer((prev) => (prev ? { ...prev, nickname: clean } : prev));
      sendControl({ type: 'peer:rename', nickname: clean });
      return true;
    },
    [sendControl]
  );

  const randomizeNickname = useCallback(() => {
    const taken = [
      nicknameRef.current,
      ...peersRef.current.map((p) => p.nickname),
    ];
    const next = generateRandomAnimalNickname(taken);
    setNicknameState(next);
    try {
      localStorage.setItem(NICKNAME_STORAGE_KEY, next);
    } catch {
      // Ignore
    }
    setSelfPeer((prev) => (prev ? { ...prev, nickname: next } : prev));
    sendControl({ type: 'peer:rename', nickname: next });
    return next;
  }, [sendControl]);

  const regenerateDeviceCode = useCallback(() => {
    const next = generateRandomRoomCode();
    setDeviceCodeState(next);
    try {
      localStorage.setItem(DEVICE_CODE_STORAGE_KEY, next);
    } catch {
      // Ignore
    }
    sendControl({
      type: 'peer:set-room',
      deviceCode: next,
      roomCode: roomCodeRef.current,
    });
    return next;
  }, [sendControl]);

  const updateRoomCode = useCallback(
    (nextRaw: string) => {
      const clean = normalizeRoomCode(nextRaw);
      setRoomCodeState(clean);
      setSelfPeer((prev) => (prev ? { ...prev, roomCode: clean } : prev));
      if (typeof window !== 'undefined') {
        const url = new URL(window.location.href);
        if (url.pathname === '/fileshare' || url.pathname.startsWith('/fileshare/')) {
          if (clean) url.searchParams.set('room', clean);
          else url.searchParams.delete('room');
          window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
        }
      }
      sendControl({
        type: 'peer:set-room',
        deviceCode: deviceCodeRef.current,
        roomCode: clean,
      });
      return clean;
    },
    [sendControl]
  );

  const createQrRoom = useCallback(() => {
    return deviceCodeRef.current;
  }, []);

  const setAutoAccept = useCallback((next: boolean) => {
    setAutoAcceptState(next);
    try {
      localStorage.setItem(AUTO_ACCEPT_STORAGE_KEY, next ? '1' : '0');
    } catch {
      // Ignore
    }
  }, []);

  const sendFilesToPeer = useCallback(
    (targetPeer: FileSharePeerInfo, files: File[]) => {
      if (!files.length) return null;
      const transferId = makeUuid36();
      const meta: FileShareFileMeta[] = files.map((f) => ({
        name: f.name || 'plik',
        size: f.size,
        mimeType: f.type || 'application/octet-stream',
      }));
      const totalBytes = meta.reduce((acc, f) => acc + f.size, 0);
      const useCloud = targetPeer.transport === 'cloud' && Boolean(targetPeer.cloudRoomKey);
      const cloudRoomKey = targetPeer.cloudRoomKey || toCloudRoomKey(roomCodeRef.current || deviceCodeRef.current);

      outgoingJobsRef.current.set(transferId, {
        transferId,
        peerId: targetPeer.id,
        transport: useCloud ? 'cloud' : 'ws',
        cloudRoomKey: useCloud ? cloudRoomKey : undefined,
        files,
        totalBytes,
        cancelled: false,
        ackSeq: 0,
        wakeAck: null,
      });

      const record: FileShareTransferRecord = {
        transferId,
        direction: 'outgoing',
        peerId: targetPeer.id,
        peerNickname: targetPeer.nickname,
        files: meta,
        totalBytes,
        bytesTransferred: 0,
        speedBytesPerSec: 0,
        status: 'waiting-accept',
        createdAt: Date.now(),
      };
      setTransfers((prev) => [record, ...prev]);

      if (useCloud) {
        const clientMeta = detectClientDeviceMetadata();
        const fromSelfPeer: FileSharePeerInfo = {
          id: clientIdRef.current,
          nickname: nicknameRef.current,
          deviceType: clientMeta.deviceType,
          osLabel: clientMeta.osLabel,
          browserLabel: clientMeta.browserLabel,
          deviceCode: deviceCodeRef.current,
          roomCode: roomCodeRef.current,
          transport: 'cloud',
          cloudRoomKey,
        };
        void sendCloudSignal(cloudRoomKey, targetPeer.id, {
          type: 'transfer:offer',
          transferId,
          fromPeer: fromSelfPeer,
          files: meta,
          totalBytes,
          createdAt: Date.now(),
        }).catch(() => {
          outgoingJobsRef.current.delete(transferId);
          updateTransferRecord(transferId, (rec) => ({
            ...rec,
            status: 'error',
            errorMessage: 'Nie udało się wysłać zaproszenia do drugiego urządzenia.',
          }));
        });
        return transferId;
      }

      const sent = sendControl({
        type: 'transfer:offer',
        transferId,
        toPeerId: targetPeer.id,
        files: meta,
        totalBytes,
      });

      if (!sent) {
        outgoingJobsRef.current.delete(transferId);
        updateTransferRecord(transferId, (rec) => ({
          ...rec,
          status: 'error',
          errorMessage: 'Brak aktywnego połączenia z serwerem FileShare.',
        }));
        return null;
      }

      return transferId;
    },
    [sendControl, updateTransferRecord]
  );

  const cancelTransfer = useCallback(
    (transferId: string) => {
      const outJob = outgoingJobsRef.current.get(transferId);
      const inJob = incomingJobsRef.current.get(transferId);
      const isCloud = outJob?.transport === 'cloud' || inJob?.transport === 'cloud';
      const cloudRoomKey = outJob?.cloudRoomKey || inJob?.cloudRoomKey;
      const targetPeerId = outJob?.peerId || inJob?.fromPeer.id;

      if (outJob) {
        outJob.cancelled = true;
        outJob.wakeAck?.();
        outgoingJobsRef.current.delete(transferId);
      }
      incomingJobsRef.current.delete(transferId);
      closeRtcForTransfer(transferId);

      if (isCloud && cloudRoomKey && targetPeerId) {
        void sendCloudSignal(cloudRoomKey, targetPeerId, {
          type: 'transfer:cancel',
          transferId,
          reason: 'Transfer anulowany.',
        }).catch(() => {});
      } else {
        sendControl({ type: 'transfer:cancel', transferId });
      }

      updateTransferRecord(transferId, (rec) => ({
        ...rec,
        status: 'cancelled',
        errorMessage: 'Anulowano przez użytkownika.',
      }));
    },
    [closeRtcForTransfer, sendControl, updateTransferRecord]
  );

  const sendTextMessage = useCallback(
    (targetPeer: FileSharePeerInfo, text: string) => {
      const trimmed = text.trim();
      if (!trimmed) return false;
      const messageId = makeUuid36();
      const useCloud = targetPeer.transport === 'cloud' && Boolean(targetPeer.cloudRoomKey);

      if (useCloud && targetPeer.cloudRoomKey) {
        const clientMeta = detectClientDeviceMetadata();
        const fromSelfPeer: FileSharePeerInfo = {
          id: clientIdRef.current,
          nickname: nicknameRef.current,
          deviceType: clientMeta.deviceType,
          osLabel: clientMeta.osLabel,
          browserLabel: clientMeta.browserLabel,
          deviceCode: deviceCodeRef.current,
          roomCode: roomCodeRef.current,
          transport: 'cloud',
          cloudRoomKey: targetPeer.cloudRoomKey,
        };
        void sendCloudSignal(targetPeer.cloudRoomKey, targetPeer.id, {
          type: 'text:send',
          messageId,
          fromPeer: fromSelfPeer,
          text: trimmed,
          createdAt: Date.now(),
        });
        setMessages((prev) => [
          {
            id: messageId,
            direction: 'outgoing',
            peerId: targetPeer.id,
            peerNickname: targetPeer.nickname,
            text: trimmed,
            createdAt: Date.now(),
          },
          ...prev,
        ]);
        return true;
      }

      const ok = sendControl({
        type: 'text:send',
        messageId,
        toPeerId: targetPeer.id,
        text: trimmed,
      });
      if (ok) {
        setMessages((prev) => [
          {
            id: messageId,
            direction: 'outgoing',
            peerId: targetPeer.id,
            peerNickname: targetPeer.nickname,
            text: trimmed,
            createdAt: Date.now(),
          },
          ...prev,
        ]);
      }
      return ok;
    },
    [sendControl]
  );

  const clearCompletedHistory = useCallback(() => {
    setTransfers((prev) => {
      for (const item of prev) {
        if (
          (item.status === 'completed' ||
            item.status === 'rejected' ||
            item.status === 'cancelled' ||
            item.status === 'error') &&
          item.receivedFiles
        ) {
          for (const rf of item.receivedFiles) {
            if (rf.previewUrl) URL.revokeObjectURL(rf.previewUrl);
          }
        }
      }
      return prev.filter(
        (item) => item.status === 'waiting-accept' || item.status === 'transferring'
      );
    });
    setMessages([]);
  }, []);

  return {
    connectionState,
    selfPeer,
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
    createQrRoom,
    setAutoAccept,
    sendFilesToPeer,
    acceptOffer,
    rejectOffer,
    cancelTransfer,
    sendTextMessage,
    clearCompletedHistory,
  };
}
