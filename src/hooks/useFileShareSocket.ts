import { useCallback, useEffect, useRef, useState } from 'react';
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
  detectClientDeviceMetadata,
  generateRandomAnimalNickname,
  generateRandomRoomCode,
  normalizeRoomCode,
  sanitizeNickname,
} from '../utils/fileshareNames';
import { isMobileDeviceBrowser, saveBlobOnDevice } from '../utils/mobileDownload';

const NICKNAME_STORAGE_KEY = 'dualdrive_fileshare_nickname_v1';
const AUTO_ACCEPT_STORAGE_KEY = 'dualdrive_fileshare_auto_accept_v1';
const CHUNK_SIZE = 256 * 1024;
const WINDOW_SIZE = 6;
const MAX_WS_BUFFERED = 4 * 1024 * 1024;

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
  files: File[];
  totalBytes: number;
  cancelled: boolean;
  ackSeq: number;
  wakeAck: (() => void) | null;
}

interface IncomingJob {
  transferId: string;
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
  const [connectionState, setConnectionState] = useState<FileShareConnectionState>('connecting');
  const [selfPeer, setSelfPeer] = useState<FileSharePeerInfo | null>(null);
  const [peers, setPeers] = useState<FileSharePeerInfo[]>([]);
  const [nickname, setNicknameState] = useState<string>(readInitialNickname);
  const [roomCode, setRoomCodeState] = useState<string>(readInitialRoomFromLocation);
  const [autoAccept, setAutoAcceptState] = useState<boolean>(readInitialAutoAccept);
  const [pendingOffers, setPendingOffers] = useState<FileShareOfferPayload[]>([]);
  const [transfers, setTransfers] = useState<FileShareTransferRecord[]>([]);
  const [messages, setMessages] = useState<FileShareTextMessage[]>([]);

  const wsRef = useRef<WebSocket | null>(null);
  const nicknameRef = useRef(nickname);
  nicknameRef.current = nickname;
  const roomCodeRef = useRef(roomCode);
  roomCodeRef.current = roomCode;
  const autoAcceptRef = useRef(autoAccept);
  autoAcceptRef.current = autoAccept;
  const peersRef = useRef<FileSharePeerInfo[]>(peers);
  peersRef.current = peers;

  const outgoingJobsRef = useRef<Map<string, OutgoingJob>>(new Map());
  const incomingJobsRef = useRef<Map<string, IncomingJob>>(new Map());
  const reconnectTimerRef = useRef<number | null>(null);
  const reconnectAttemptRef = useRef(0);
  const mountedRef = useRef(true);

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
      const incomingJob: IncomingJob = {
        transferId: offer.transferId,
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

      sendControl({ type: 'transfer:accept', transferId: offer.transferId });
    },
    [sendControl]
  );

  const rejectOffer = useCallback(
    (transferId: string) => {
      setPendingOffers((prev) => prev.filter((o) => o.transferId !== transferId));
      sendControl({ type: 'transfer:reject', transferId });
    },
    [sendControl]
  );

  const handleIncomingBinaryFrame = useCallback(
    (buffer: ArrayBuffer) => {
      if (buffer.byteLength < 48) return;
      const bytes = new Uint8Array(buffer);
      const transferId = new TextDecoder().decode(bytes.subarray(0, 36));
      const job = incomingJobsRef.current.get(transferId);
      if (!job) return;

      const dv = new DataView(buffer);
      const fileIndex = dv.getUint32(36, false);
      const seq = dv.getUint32(40, false);
      const flags = dv.getUint32(44, false);
      const payload = new Uint8Array(buffer, 48);

      const fileMeta = job.files[fileIndex];
      if (!fileMeta) return;

      if (payload.byteLength > 0) {
        job.chunksByFile[fileIndex].push(payload.slice());
      }
      job.bytesReceived += payload.byteLength;

      if (seq - job.lastAckSentSeq >= 2 || (flags & 1) !== 0 || (flags & 2) !== 0) {
        job.lastAckSentSeq = seq;
        sendControl({
          type: 'transfer:chunk-ack',
          transferId,
          ackSeq: seq + 1,
        });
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
        sendControl({ type: 'transfer:complete', transferId });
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
    [sendControl, updateTransferRecord]
  );

  useEffect(() => {
    mountedRef.current = true;
    let heartbeatId: number | null = null;

    const connect = () => {
      if (!mountedRef.current) return;
      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) return;

      setConnectionState(reconnectAttemptRef.current > 0 ? 'reconnecting' : 'connecting');

      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const params = new URLSearchParams();
      if (nicknameRef.current) params.set('nickname', nicknameRef.current);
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
        setConnectionState('connected');

        void getCurrentIdToken()
          .catch(() => null)
          .then((idToken) => {
            if (ws.readyState !== WebSocket.OPEN) return;
            ws.send(
              JSON.stringify({
                type: 'hello',
                nickname: nicknameRef.current,
                roomCode: roomCodeRef.current,
                idToken,
                deviceHint: detectClientDeviceMetadata(),
              })
            );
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
            setPeers(msg.peers as FileSharePeerInfo[]);
          }
          return;
        }

        if (type === 'transfer:offer') {
          const offer: FileShareOfferPayload = {
            transferId: String(msg.transferId || ''),
            fromPeer: msg.fromPeer as FileSharePeerInfo,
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
        incomingJobsRef.current.clear();

        setConnectionState('reconnecting');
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
      if (wsRef.current) {
        try {
          wsRef.current.close();
        } catch {
          // Ignore
        }
        wsRef.current = null;
      }
    };
  }, [acceptOffer, handleIncomingBinaryFrame, startOutgoingStream, updateTransferRecord]);

  // Re-sync Firebase UID if auth state changes while FileShare is open
  useEffect(() => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    void getCurrentIdToken()
      .catch(() => null)
      .then((idToken) => {
        sendControl({
          type: 'hello',
          nickname: nicknameRef.current,
          roomCode: roomCodeRef.current,
          idToken,
          deviceHint: detectClientDeviceMetadata(),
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
      sendControl({ type: 'peer:set-room', roomCode: clean });
      return clean;
    },
    [sendControl]
  );

  const createQrRoom = useCallback(() => {
    const code = roomCodeRef.current || generateRandomRoomCode();
    return updateRoomCode(code);
  }, [updateRoomCode]);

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

      outgoingJobsRef.current.set(transferId, {
        transferId,
        peerId: targetPeer.id,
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
      if (outJob) {
        outJob.cancelled = true;
        outJob.wakeAck?.();
        outgoingJobsRef.current.delete(transferId);
      }
      incomingJobsRef.current.delete(transferId);
      sendControl({ type: 'transfer:cancel', transferId });
      updateTransferRecord(transferId, (rec) => ({
        ...rec,
        status: 'cancelled',
        errorMessage: 'Anulowano przez użytkownika.',
      }));
    },
    [sendControl, updateTransferRecord]
  );

  const sendTextMessage = useCallback(
    (targetPeer: FileSharePeerInfo, text: string) => {
      const trimmed = text.trim();
      if (!trimmed) return false;
      const messageId = makeUuid36();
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
    roomCode,
    autoAccept,
    pendingOffers,
    transfers,
    messages,
    updateNickname,
    randomizeNickname,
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
