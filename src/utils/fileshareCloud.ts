import {
  onChildAdded,
  onDisconnect,
  onValue,
  ref,
  remove,
  set,
  update,
} from 'firebase/database';
import { getPublicRealtimeDb } from '../firebase';
import type { FileShareFileMeta, FileSharePeerInfo } from '../types/fileshare';

const CLOUD_ROOM_PREFIX = '__FS__';
const PEER_STALE_MS = 55_000;
const HEARTBEAT_MS = 15_000;

export const RTC_CONFIG: RTCConfiguration = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun.cloudflare.com:3478' },
  ],
};

export function toCloudRoomKey(code: string): string {
  const clean = code.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 20);
  return clean ? `${CLOUD_ROOM_PREFIX}${clean}` : '';
}

export function fromCloudRoomKey(roomKey: string): string {
  return roomKey.startsWith(CLOUD_ROOM_PREFIX)
    ? roomKey.slice(CLOUD_ROOM_PREFIX.length)
    : roomKey;
}

export function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const step = 0x2000;
  for (let i = 0; i < bytes.length; i += step) {
    const slice = bytes.subarray(i, i + step);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export function base64ToUint8(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export interface CloudSelfMeta {
  id: string;
  nickname: string;
  deviceType: FileSharePeerInfo['deviceType'];
  osLabel: string;
  browserLabel: string;
  deviceCode: string;
  roomCode: string;
}

export type CloudSignalPayload =
  | {
      type: 'text:send';
      messageId: string;
      fromPeer: FileSharePeerInfo;
      text: string;
      createdAt: number;
    }
  | {
      type: 'transfer:offer';
      transferId: string;
      fromPeer: FileSharePeerInfo;
      files: FileShareFileMeta[];
      totalBytes: number;
      createdAt: number;
    }
  | {
      type: 'transfer:accept';
      transferId: string;
      fromPeerId: string;
    }
  | {
      type: 'transfer:reject';
      transferId: string;
      reason?: string;
    }
  | {
      type: 'transfer:cancel';
      transferId: string;
      reason?: string;
    }
  | {
      type: 'transfer:complete';
      transferId: string;
    }
  | {
      type: 'transfer:chunk';
      transferId: string;
      fileIndex: number;
      seq: number;
      flags: number;
      dataB64: string;
    }
  | {
      type: 'transfer:chunk-ack';
      transferId: string;
      ackSeq: number;
    }
  | {
      type: 'rtc:offer';
      transferId: string;
      fromPeerId: string;
      sdp: RTCSessionDescriptionInit;
    }
  | {
      type: 'rtc:answer';
      transferId: string;
      fromPeerId: string;
      sdp: RTCSessionDescriptionInit;
    }
  | {
      type: 'rtc:ice';
      transferId: string;
      fromPeerId: string;
      candidate: RTCIceCandidateInit;
    };

export async function sendCloudSignal(
  roomKey: string,
  targetPeerId: string,
  payload: CloudSignalPayload
): Promise<void> {
  if (!roomKey || !targetPeerId) return;
  const db = getPublicRealtimeDb();
  const sigId = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`;
  await set(
    ref(db, `dualdrive/publicShares/${roomKey}/signals/${targetPeerId}/${sigId}`),
    payload
  );
}

interface RoomBinding {
  roomKey: string;
  unsubPeers: () => void;
  unsubSignals: () => void;
  peersMap: Map<string, FileSharePeerInfo>;
}

export class FileShareCloudBridge {
  private selfMeta: CloudSelfMeta;
  private bindings = new Map<string, RoomBinding>();
  private heartbeatId: number | null = null;
  private destroyed = false;
  private onPeersChanged: (peers: FileSharePeerInfo[]) => void;
  private onSignal: (roomKey: string, payload: CloudSignalPayload) => void;
  private onStatusChange: (ready: boolean) => void;

  constructor(
    selfMeta: CloudSelfMeta,
    callbacks: {
      onPeersChanged: (peers: FileSharePeerInfo[]) => void;
      onSignal: (roomKey: string, payload: CloudSignalPayload) => void;
      onStatusChange: (ready: boolean) => void;
    }
  ) {
    this.selfMeta = selfMeta;
    this.onPeersChanged = callbacks.onPeersChanged;
    this.onSignal = callbacks.onSignal;
    this.onStatusChange = callbacks.onStatusChange;

    this.syncRooms();
    this.heartbeatId = window.setInterval(() => {
      if (this.destroyed) return;
      for (const roomKey of this.bindings.keys()) {
        void this.writePresence(roomKey);
      }
    }, HEARTBEAT_MS);
  }

  public updateSelfMeta(next: CloudSelfMeta): void {
    this.selfMeta = next;
    this.syncRooms();
    for (const roomKey of this.bindings.keys()) {
      void this.writePresence(roomKey);
    }
  }

  private getTargetRoomKeys(): string[] {
    const keys = new Set<string>();
    const ownKey = toCloudRoomKey(this.selfMeta.deviceCode);
    if (ownKey) keys.add(ownKey);
    const joinedKey = toCloudRoomKey(this.selfMeta.roomCode);
    if (joinedKey) keys.add(joinedKey);
    return Array.from(keys);
  }

  private syncRooms(): void {
    if (this.destroyed) return;
    const desired = new Set(this.getTargetRoomKeys());

    for (const existingKey of Array.from(this.bindings.keys())) {
      if (!desired.has(existingKey)) {
        this.leaveRoom(existingKey);
      }
    }

    for (const roomKey of desired) {
      if (!this.bindings.has(roomKey)) {
        this.joinRoom(roomKey);
      }
    }
    this.emitCombinedPeers();
  }

  private async writePresence(roomKey: string): Promise<void> {
    if (this.destroyed) return;
    try {
      const db = getPublicRealtimeDb();
      const now = Date.now();
      const roomRef = ref(db, `dualdrive/publicShares/${roomKey}`);
      await update(roomRef, {
        id: roomKey,
        code: roomKey,
        name: 'fileshare',
        createdAt: now,
        updatedAt: now,
        [`peers/${this.selfMeta.id}`]: {
          ...this.selfMeta,
          lastSeen: now,
        },
      });
      this.onStatusChange(true);
    } catch {
      // Keep running even if offline temporarily
    }
  }

  private joinRoom(roomKey: string): void {
    const db = getPublicRealtimeDb();
    const binding: RoomBinding = {
      roomKey,
      unsubPeers: () => {},
      unsubSignals: () => {},
      peersMap: new Map(),
    };
    this.bindings.set(roomKey, binding);

    const selfPeerRef = ref(
      db,
      `dualdrive/publicShares/${roomKey}/peers/${this.selfMeta.id}`
    );
    const selfSignalsRef = ref(
      db,
      `dualdrive/publicShares/${roomKey}/signals/${this.selfMeta.id}`
    );

    void onDisconnect(selfPeerRef).remove().catch(() => {});
    void onDisconnect(selfSignalsRef).remove().catch(() => {});
    void this.writePresence(roomKey);

    const peersRef = ref(db, `dualdrive/publicShares/${roomKey}/peers`);
    binding.unsubPeers = onValue(
      peersRef,
      (snap) => {
        if (this.destroyed) return;
        this.onStatusChange(true);
        const raw = snap.val() as Record<string, Record<string, unknown>> | null;
        const nextMap = new Map<string, FileSharePeerInfo>();
        const now = Date.now();

        if (raw && typeof raw === 'object') {
          for (const [peerId, val] of Object.entries(raw)) {
            if (!val || typeof val !== 'object') continue;
            if (peerId === this.selfMeta.id) continue;
            const lastSeen = typeof val.lastSeen === 'number' ? val.lastSeen : 0;
            if (lastSeen && now - lastSeen > PEER_STALE_MS) {
              // Opportunistically prune dead peer records
              void remove(
                ref(db, `dualdrive/publicShares/${roomKey}/peers/${peerId}`)
              ).catch(() => {});
              continue;
            }
            const peerInfo: FileSharePeerInfo = {
              id: peerId,
              nickname: typeof val.nickname === 'string' && val.nickname ? val.nickname : 'Urządzenie',
              deviceType:
                val.deviceType === 'mobile' || val.deviceType === 'tablet' || val.deviceType === 'desktop'
                  ? val.deviceType
                  : 'desktop',
              osLabel: typeof val.osLabel === 'string' ? val.osLabel : 'System',
              browserLabel: typeof val.browserLabel === 'string' ? val.browserLabel : 'Przeglądarka',
              deviceCode: typeof val.deviceCode === 'string' ? val.deviceCode : '',
              roomCode: typeof val.roomCode === 'string' ? val.roomCode : '',
              matchVia: 'code',
              transport: 'cloud',
              cloudRoomKey: roomKey,
            };
            nextMap.set(peerId, peerInfo);
          }
        }
        binding.peersMap = nextMap;
        this.emitCombinedPeers();
      },
      () => {
        // Ignore transient RTDB read issues
      }
    );

    binding.unsubSignals = onChildAdded(
      selfSignalsRef,
      (snap) => {
        if (this.destroyed) return;
        const val = snap.val() as CloudSignalPayload | null;
        if (snap.key) {
          void remove(
            ref(
              db,
              `dualdrive/publicShares/${roomKey}/signals/${this.selfMeta.id}/${snap.key}`
            )
          ).catch(() => {});
        }
        if (val && typeof val === 'object' && typeof val.type === 'string') {
          this.onSignal(roomKey, val);
        }
      },
      () => {
        // Ignore transient listener error
      }
    );
  }

  private leaveRoom(roomKey: string): void {
    const binding = this.bindings.get(roomKey);
    if (!binding) return;
    this.bindings.delete(roomKey);
    try {
      binding.unsubPeers();
      binding.unsubSignals();
    } catch {
      // Ignore
    }
    const db = getPublicRealtimeDb();
    void remove(
      ref(db, `dualdrive/publicShares/${roomKey}/peers/${this.selfMeta.id}`)
    ).catch(() => {});
    void remove(
      ref(db, `dualdrive/publicShares/${roomKey}/signals/${this.selfMeta.id}`)
    ).catch(() => {});
    this.emitCombinedPeers();
  }

  private emitCombinedPeers(): void {
    const combined = new Map<string, FileSharePeerInfo>();
    // Prefer joined room key first so signaling targets the explicit shared room
    const orderedKeys = Array.from(this.bindings.keys()).sort((a, b) => {
      const joinedKey = toCloudRoomKey(this.selfMeta.roomCode);
      if (a === joinedKey) return -1;
      if (b === joinedKey) return 1;
      return 0;
    });
    for (const key of orderedKeys) {
      const binding = this.bindings.get(key);
      if (!binding) continue;
      for (const [peerId, info] of binding.peersMap.entries()) {
        if (!combined.has(peerId)) {
          combined.set(peerId, info);
        }
      }
    }
    this.onPeersChanged(Array.from(combined.values()));
  }

  public destroy(): void {
    this.destroyed = true;
    if (this.heartbeatId !== null) {
      window.clearInterval(this.heartbeatId);
      this.heartbeatId = null;
    }
    for (const roomKey of Array.from(this.bindings.keys())) {
      this.leaveRoom(roomKey);
    }
  }
}
