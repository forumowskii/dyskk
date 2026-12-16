import crypto from 'crypto';
import type { IncomingMessage, Server as HttpServer } from 'http';
import { WebSocket, WebSocketServer } from 'ws';
import type { RawData } from 'ws';

export interface VerifiedTokenUser {
  uid: string;
  email: string;
  name?: string;
}

export type FileShareDeviceType = 'mobile' | 'tablet' | 'desktop';

interface PeerPublicInfo {
  id: string;
  nickname: string;
  deviceType: FileShareDeviceType;
  osLabel: string;
  browserLabel: string;
  deviceCode: string;
  roomCode: string;
  sameAccount?: boolean;
  matchVia?: 'code' | 'wifi' | 'account';
}

interface ServerFileSharePeer {
  id: string;
  ws: WebSocket;
  ipKey: string;
  uid: string | null;
  nickname: string;
  deviceType: FileShareDeviceType;
  osLabel: string;
  browserLabel: string;
  deviceCode: string;
  roomCode: string;
  isAlive: boolean;
  connectedAt: number;
}

interface ServerFileShareTransfer {
  transferId: string;
  fromPeerId: string;
  toPeerId: string;
  status: 'pending' | 'active' | 'finishing';
  totalBytes: number;
  createdAt: number;
}

const ADJECTIVES = [
  'Flying',
  'Golden',
  'Wild',
  'Silver',
  'Swift',
  'Brave',
  'Cosmic',
  'Azure',
  'Crimson',
  'Amber',
  'Emerald',
  'Cobalt',
  'Electric',
  'Royal',
  'Noble',
  'Velvet',
  'Arctic',
  'Solar',
  'Nimble',
  'Stormy',
  'Coral',
  'Jade',
  'Lucky',
  'Silent',
];

const ANIMALS = [
  'Fish',
  'Bison',
  'Fox',
  'Falcon',
  'Otter',
  'Lynx',
  'Dolphin',
  'Panda',
  'Wolf',
  'Owl',
  'Badger',
  'Penguin',
  'Gecko',
  'Moose',
  'Stag',
  'Flamingo',
  'Hawk',
  'Orca',
  'Toucan',
  'Jaguar',
  'Koala',
  'Seal',
  'Heron',
  'Puffin',
];

const ICONIC_NAMES = [
  'Flying Fish',
  'Wild Bison',
  'Golden Bison',
  'Silver Fox',
  'Swift Falcon',
  'Brave Otter',
  'Cosmic Lynx',
  'Azure Dolphin',
  'Crimson Panda',
  'Amber Wolf',
  'Emerald Owl',
  'Arctic Penguin',
];

function sanitizeNickname(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/[\x00-\x1F\x7F<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 36);
}

function normalizeRoomCode(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 20);
}

function sanitizeClientId(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  return /^[a-zA-Z0-9_-]{8,64}$/.test(trimmed) ? trimmed : '';
}

function extractClientIpKey(req: IncomingMessage): string {
  const xff = req.headers['x-forwarded-for'];
  const firstHop = (Array.isArray(xff) ? xff[0] : xff || '').split(',')[0]?.trim();
  const raw = firstHop || req.socket.remoteAddress || 'unknown';
  const normalized = raw.replace(/^::ffff:/i, '').trim();
  if (normalized === '::1' || normalized === '127.0.0.1' || normalized === 'localhost') {
    return 'local-loopback';
  }
  return normalized || 'unknown';
}

function detectDeviceFromUa(uaHeader: string | undefined): {
  deviceType: FileShareDeviceType;
  osLabel: string;
  browserLabel: string;
} {
  const ua = (uaHeader || '').toLowerCase();
  let deviceType: FileShareDeviceType = 'desktop';
  if (/ipad|tablet|playbook|silk/.test(ua)) {
    deviceType = 'tablet';
  } else if (/iphone|ipod|android.*mobile|windows phone|blackberry/.test(ua)) {
    deviceType = 'mobile';
  } else if (/android/.test(ua)) {
    deviceType = 'tablet';
  }

  let osLabel = 'Desktop';
  if (/iphone|ipad|ipod/.test(ua)) osLabel = 'iOS';
  else if (/android/.test(ua)) osLabel = 'Android';
  else if (/windows/.test(ua)) osLabel = 'Windows';
  else if (/mac os x|macintosh/.test(ua)) osLabel = 'macOS';
  else if (/linux|cros/.test(ua)) osLabel = /cros/.test(ua) ? 'ChromeOS' : 'Linux';

  let browserLabel = 'Przeglądarka';
  if (/edg\//.test(ua)) browserLabel = 'Edge';
  else if (/opr\/|opera/.test(ua)) browserLabel = 'Opera';
  else if (/firefox|fxios/.test(ua)) browserLabel = 'Firefox';
  else if (/crios|chrome/.test(ua)) browserLabel = 'Chrome';
  else if (/safari/.test(ua)) browserLabel = 'Safari';

  return { deviceType, osLabel, browserLabel };
}

function generateUniqueNickname(existingNames: Set<string>): string {
  if (Math.random() < 0.45) {
    const shuffled = [...ICONIC_NAMES].sort(() => Math.random() - 0.5);
    for (const item of shuffled) {
      if (!existingNames.has(item.toLowerCase())) {
        return item;
      }
    }
  }
  for (let i = 0; i < 40; i += 1) {
    const adj = ADJECTIVES[Math.floor(Math.random() * ADJECTIVES.length)];
    const animal = ANIMALS[Math.floor(Math.random() * ANIMALS.length)];
    const candidate = `${adj} ${animal}`;
    if (!existingNames.has(candidate.toLowerCase())) {
      return candidate;
    }
  }
  const adj = ADJECTIVES[Math.floor(Math.random() * ADJECTIVES.length)];
  const animal = ANIMALS[Math.floor(Math.random() * ANIMALS.length)];
  return `${adj} ${animal} ${Math.floor(10 + Math.random() * 89)}`;
}

function matchPeersReason(
  a: ServerFileSharePeer,
  b: ServerFileSharePeer
): 'code' | 'wifi' | 'account' | null {
  if (a.id === b.id) return null;
  if (a.deviceCode && b.roomCode && a.deviceCode === b.roomCode) {
    return 'code';
  }
  if (b.deviceCode && a.roomCode && b.deviceCode === a.roomCode) {
    return 'code';
  }
  if (a.roomCode && b.roomCode && a.roomCode === b.roomCode) {
    return 'code';
  }
  if (a.ipKey !== 'unknown' && a.ipKey === b.ipKey) {
    return 'wifi';
  }
  if (a.uid && b.uid && a.uid === b.uid) {
    return 'account';
  }
  return null;
}

function canPeersSeeEachOther(a: ServerFileSharePeer, b: ServerFileSharePeer): boolean {
  return matchPeersReason(a, b) !== null;
}

function toPublicPeer(target: ServerFileSharePeer, viewer?: ServerFileSharePeer): PeerPublicInfo {
  const matchVia = viewer ? matchPeersReason(viewer, target) ?? undefined : undefined;
  return {
    id: target.id,
    nickname: target.nickname,
    deviceType: target.deviceType,
    osLabel: target.osLabel,
    browserLabel: target.browserLabel,
    deviceCode: target.deviceCode,
    roomCode: target.roomCode,
    ...(viewer?.uid && target.uid && viewer.uid === target.uid ? { sameAccount: true } : {}),
    ...(matchVia ? { matchVia } : {}),
  };
}

function sendJson(ws: WebSocket, payload: Record<string, unknown>): void {
  if (ws.readyState !== WebSocket.OPEN) return;
  try {
    ws.send(JSON.stringify(payload));
  } catch {
    // Ignore transient closed-socket send errors
  }
}

export function attachFileShareWsServer(
  httpServer: HttpServer,
  options: {
    verifyIdToken: (idToken: string) => Promise<VerifiedTokenUser>;
  }
): void {
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 2 * 1024 * 1024,
  });

  const peers = new Map<string, ServerFileSharePeer>();
  const transfers = new Map<string, ServerFileShareTransfer>();

  const collectTakenNicknamesFor = (peer: ServerFileSharePeer): Set<string> => {
    const names = new Set<string>();
    for (const other of peers.values()) {
      if (canPeersSeeEachOther(peer, other)) {
        names.add(other.nickname.toLowerCase());
      }
    }
    return names;
  };

  const getVisiblePeers = (peer: ServerFileSharePeer): PeerPublicInfo[] => {
    const list: PeerPublicInfo[] = [];
    for (const other of peers.values()) {
      if (canPeersSeeEachOther(peer, other)) {
        list.push(toPublicPeer(other, peer));
      }
    }
    return list;
  };

  const broadcastSyncTo = (targetPeers: Iterable<ServerFileSharePeer>) => {
    for (const p of targetPeers) {
      sendJson(p.ws, {
        type: 'peers:sync',
        self: toPublicPeer(p),
        peers: getVisiblePeers(p),
      });
    }
  };

  const findInterestedPeersSnapshot = (peer: ServerFileSharePeer): Set<ServerFileSharePeer> => {
    const set = new Set<ServerFileSharePeer>([peer]);
    for (const other of peers.values()) {
      if (canPeersSeeEachOther(peer, other)) {
        set.add(other);
      }
    }
    return set;
  };

  httpServer.on('upgrade', (req, socket, head) => {
    try {
      const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      if (url.pathname !== '/ws/fileshare') return;
      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit('connection', ws, req);
      });
    } catch {
      // Let non-fileshare upgrades proceed untouched
    }
  });

  wss.on('connection', (ws: WebSocket, req: IncomingMessage) => {
    const ipKey = extractClientIpKey(req);
    const detected = detectDeviceFromUa(req.headers['user-agent']);

    const reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const requestedClientId = sanitizeClientId(reqUrl.searchParams.get('clientId'));
    const peerId =
      requestedClientId && !peers.has(requestedClientId)
        ? requestedClientId
        : crypto.randomUUID();
    const initialRoom = normalizeRoomCode(reqUrl.searchParams.get('room') || '');
    const initialDeviceCode = normalizeRoomCode(reqUrl.searchParams.get('deviceCode') || '');
    const initialNick = sanitizeNickname(reqUrl.searchParams.get('nickname') || '');

    const tempPeer: ServerFileSharePeer = {
      id: peerId,
      ws,
      ipKey,
      uid: null,
      nickname: initialNick || 'Flying Fish',
      deviceType: detected.deviceType,
      osLabel: detected.osLabel,
      browserLabel: detected.browserLabel,
      deviceCode: initialDeviceCode,
      roomCode: initialRoom,
      isAlive: true,
      connectedAt: Date.now(),
    };

    if (!initialNick) {
      tempPeer.nickname = generateUniqueNickname(collectTakenNicknamesFor(tempPeer));
    }

    peers.set(peerId, tempPeer);

    sendJson(ws, {
      type: 'welcome',
      self: toPublicPeer(tempPeer),
      peers: getVisiblePeers(tempPeer),
    });

    for (const other of peers.values()) {
      if (canPeersSeeEachOther(tempPeer, other)) {
        sendJson(other.ws, {
          type: 'peers:sync',
          self: toPublicPeer(other),
          peers: getVisiblePeers(other),
        });
      }
    }

    ws.on('pong', () => {
      tempPeer.isAlive = true;
    });

    ws.on('message', (data: RawData, isBinary: boolean) => {
      tempPeer.isAlive = true;

      if (isBinary) {
        const buf = Buffer.isBuffer(data)
          ? data
          : Array.isArray(data)
          ? Buffer.concat(data)
          : Buffer.from(data as ArrayBuffer);

        if (buf.length < 48) return;
        const transferId = buf.subarray(0, 36).toString('ascii');
        const transfer = transfers.get(transferId);
        if (!transfer || transfer.fromPeerId !== tempPeer.id || transfer.status !== 'active') {
          return;
        }
        const receiver = peers.get(transfer.toPeerId);
        if (!receiver || receiver.ws.readyState !== WebSocket.OPEN) {
          transfers.delete(transferId);
          sendJson(tempPeer.ws, {
            type: 'transfer:cancelled',
            transferId,
            reason: 'Urządzenie docelowe rozłączyło się.',
          });
          return;
        }

        const flags = buf.readUInt32BE(44);
        try {
          receiver.ws.send(buf, { binary: true });
        } catch {
          // Ignore send failure; close handler will clean up
        }
        if ((flags & 2) !== 0) {
          transfer.status = 'finishing';
        }
        return;
      }

      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(data.toString()) as Record<string, unknown>;
      } catch {
        return;
      }

      const type = typeof msg.type === 'string' ? msg.type : '';

      if (type === 'ping') {
        sendJson(ws, { type: 'pong', ts: msg.ts || Date.now() });
        return;
      }

      if (type === 'hello') {
        const affected = findInterestedPeersSnapshot(tempPeer);
        const nick = sanitizeNickname(msg.nickname);
        if (nick) tempPeer.nickname = nick;

        if (typeof msg.deviceCode === 'string') {
          tempPeer.deviceCode = normalizeRoomCode(msg.deviceCode);
        }

        if (typeof msg.roomCode === 'string') {
          tempPeer.roomCode = normalizeRoomCode(msg.roomCode);
        }

        const hint = msg.deviceHint as
          | { deviceType?: string; osLabel?: string; browserLabel?: string }
          | undefined;
        if (hint && typeof hint === 'object') {
          if (hint.deviceType === 'mobile' || hint.deviceType === 'tablet' || hint.deviceType === 'desktop') {
            tempPeer.deviceType = hint.deviceType;
          }
          if (typeof hint.osLabel === 'string' && hint.osLabel.trim()) {
            tempPeer.osLabel = hint.osLabel.trim().slice(0, 24);
          }
          if (typeof hint.browserLabel === 'string' && hint.browserLabel.trim()) {
            tempPeer.browserLabel = hint.browserLabel.trim().slice(0, 24);
          }
        }

        const idToken = typeof msg.idToken === 'string' ? msg.idToken.trim() : '';
        const applySync = () => {
          for (const other of findInterestedPeersSnapshot(tempPeer)) {
            affected.add(other);
          }
          broadcastSyncTo(affected);
        };

        if (idToken) {
          void options
            .verifyIdToken(idToken)
            .then((user) => {
              tempPeer.uid = user.uid;
            })
            .catch(() => {
              tempPeer.uid = null;
            })
            .finally(applySync);
        } else {
          applySync();
        }
        return;
      }

      if (type === 'auth:sync') {
        const affected = findInterestedPeersSnapshot(tempPeer);
        const idToken = typeof msg.idToken === 'string' ? msg.idToken.trim() : '';
        const applySync = () => {
          for (const other of findInterestedPeersSnapshot(tempPeer)) {
            affected.add(other);
          }
          broadcastSyncTo(affected);
        };
        if (idToken) {
          void options
            .verifyIdToken(idToken)
            .then((user) => {
              tempPeer.uid = user.uid;
            })
            .catch(() => {
              tempPeer.uid = null;
            })
            .finally(applySync);
        } else {
          tempPeer.uid = null;
          applySync();
        }
        return;
      }

      if (type === 'peer:rename') {
        const nextName = sanitizeNickname(msg.nickname);
        if (!nextName) return;
        tempPeer.nickname = nextName;
        broadcastSyncTo(findInterestedPeersSnapshot(tempPeer));
        return;
      }

      if (type === 'peer:random-name') {
        const taken = collectTakenNicknamesFor(tempPeer);
        taken.add(tempPeer.nickname.toLowerCase());
        tempPeer.nickname = generateUniqueNickname(taken);
        broadcastSyncTo(findInterestedPeersSnapshot(tempPeer));
        return;
      }

      if (type === 'peer:set-room') {
        const affected = findInterestedPeersSnapshot(tempPeer);
        if (typeof msg.deviceCode === 'string') {
          tempPeer.deviceCode = normalizeRoomCode(msg.deviceCode);
        }
        tempPeer.roomCode = normalizeRoomCode(msg.roomCode);
        for (const other of findInterestedPeersSnapshot(tempPeer)) {
          affected.add(other);
        }
        broadcastSyncTo(affected);
        return;
      }

      if (type === 'text:send') {
        const toPeerId = typeof msg.toPeerId === 'string' ? msg.toPeerId : '';
        const text = typeof msg.text === 'string' ? msg.text.slice(0, 20000) : '';
        const messageId = typeof msg.messageId === 'string' ? msg.messageId : crypto.randomUUID();
        if (!toPeerId || !text.trim()) return;
        const target = peers.get(toPeerId);
        if (!target || !canPeersSeeEachOther(tempPeer, target)) return;

        sendJson(target.ws, {
          type: 'text:receive',
          messageId,
          fromPeer: toPublicPeer(tempPeer, target),
          text,
          createdAt: Date.now(),
        });
        return;
      }

      if (type === 'transfer:offer') {
        const toPeerId = typeof msg.toPeerId === 'string' ? msg.toPeerId : '';
        const transferId = typeof msg.transferId === 'string' ? msg.transferId : '';
        const rawFiles = Array.isArray(msg.files) ? msg.files : [];
        if (!toPeerId || transferId.length !== 36 || rawFiles.length === 0) return;

        const target = peers.get(toPeerId);
        if (!target || !canPeersSeeEachOther(tempPeer, target)) {
          sendJson(tempPeer.ws, {
            type: 'transfer:rejected',
            transferId,
            reason: 'Urządzenie docelowe nie jest już dostępne.',
          });
          return;
        }

        const sanitizedFiles = rawFiles.slice(0, 500).map((f) => {
          const obj = (f || {}) as { name?: unknown; size?: unknown; mimeType?: unknown };
          return {
            name: typeof obj.name === 'string' ? obj.name.slice(0, 255) : 'plik',
            size: typeof obj.size === 'number' && Number.isFinite(obj.size) ? Math.max(0, obj.size) : 0,
            mimeType:
              typeof obj.mimeType === 'string' && obj.mimeType.trim()
                ? obj.mimeType.slice(0, 128)
                : 'application/octet-stream',
          };
        });
        const totalBytes = sanitizedFiles.reduce((acc, f) => acc + f.size, 0);

        transfers.set(transferId, {
          transferId,
          fromPeerId: tempPeer.id,
          toPeerId: target.id,
          status: 'pending',
          totalBytes,
          createdAt: Date.now(),
        });

        sendJson(target.ws, {
          type: 'transfer:offer',
          transferId,
          fromPeer: toPublicPeer(tempPeer, target),
          files: sanitizedFiles,
          totalBytes,
          createdAt: Date.now(),
        });
        return;
      }

      if (type === 'transfer:accept') {
        const transferId = typeof msg.transferId === 'string' ? msg.transferId : '';
        const transfer = transfers.get(transferId);
        if (!transfer || transfer.toPeerId !== tempPeer.id) return;
        transfer.status = 'active';
        const sender = peers.get(transfer.fromPeerId);
        if (sender) {
          sendJson(sender.ws, { type: 'transfer:accepted', transferId });
        }
        return;
      }

      if (type === 'transfer:reject') {
        const transferId = typeof msg.transferId === 'string' ? msg.transferId : '';
        const transfer = transfers.get(transferId);
        if (!transfer || transfer.toPeerId !== tempPeer.id) return;
        transfers.delete(transferId);
        const sender = peers.get(transfer.fromPeerId);
        if (sender) {
          sendJson(sender.ws, {
            type: 'transfer:rejected',
            transferId,
            reason: typeof msg.reason === 'string' ? msg.reason : 'Odbiorca odrzucił transfer.',
          });
        }
        return;
      }

      if (type === 'transfer:cancel') {
        const transferId = typeof msg.transferId === 'string' ? msg.transferId : '';
        const transfer = transfers.get(transferId);
        if (!transfer) return;
        if (transfer.fromPeerId !== tempPeer.id && transfer.toPeerId !== tempPeer.id) return;
        transfers.delete(transferId);
        const counterpartyId =
          transfer.fromPeerId === tempPeer.id ? transfer.toPeerId : transfer.fromPeerId;
        const counterparty = peers.get(counterpartyId);
        if (counterparty) {
          sendJson(counterparty.ws, {
            type: 'transfer:cancelled',
            transferId,
            reason: 'Transfer anulowany.',
          });
        }
        return;
      }

      if (type === 'transfer:chunk-ack') {
        const transferId = typeof msg.transferId === 'string' ? msg.transferId : '';
        const ackSeq = typeof msg.ackSeq === 'number' ? msg.ackSeq : 0;
        const transfer = transfers.get(transferId);
        if (!transfer || transfer.toPeerId !== tempPeer.id) return;
        const sender = peers.get(transfer.fromPeerId);
        if (sender) {
          sendJson(sender.ws, {
            type: 'transfer:chunk-ack',
            transferId,
            ackSeq,
          });
        }
        return;
      }

      if (type === 'transfer:complete') {
        const transferId = typeof msg.transferId === 'string' ? msg.transferId : '';
        const transfer = transfers.get(transferId);
        if (!transfer || transfer.toPeerId !== tempPeer.id) return;
        transfers.delete(transferId);
        const sender = peers.get(transfer.fromPeerId);
        if (sender) {
          sendJson(sender.ws, { type: 'transfer:complete', transferId });
        }
      }
    });

    const cleanupPeer = () => {
      if (!peers.has(peerId)) return;
      const visibleNeighbors = Array.from(peers.values()).filter((other) =>
        canPeersSeeEachOther(tempPeer, other)
      );
      peers.delete(peerId);

      for (const [tid, transfer] of transfers.entries()) {
        if (transfer.fromPeerId === peerId || transfer.toPeerId === peerId) {
          transfers.delete(tid);
          const counterpartyId =
            transfer.fromPeerId === peerId ? transfer.toPeerId : transfer.fromPeerId;
          const counterparty = peers.get(counterpartyId);
          if (counterparty) {
            sendJson(counterparty.ws, {
              type: 'transfer:cancelled',
              transferId: tid,
              reason: `${tempPeer.nickname} rozłączył się.`,
            });
          }
        }
      }

      broadcastSyncTo(visibleNeighbors);
    };

    ws.on('close', cleanupPeer);
    ws.on('error', cleanupPeer);
  });

  const heartbeatInterval = setInterval(() => {
    for (const peer of peers.values()) {
      if (!peer.isAlive) {
        peer.ws.terminate();
        continue;
      }
      peer.isAlive = false;
      try {
        peer.ws.ping();
      } catch {
        peer.ws.terminate();
      }
    }
  }, 25_000);

  wss.on('close', () => {
    clearInterval(heartbeatInterval);
  });
}
