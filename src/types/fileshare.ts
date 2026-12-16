export type FileShareDeviceType = 'mobile' | 'tablet' | 'desktop';

export interface FileSharePeerInfo {
  id: string;
  nickname: string;
  deviceType: FileShareDeviceType;
  osLabel: string;
  browserLabel: string;
  deviceCode?: string;
  roomCode: string;
  sameAccount?: boolean;
  matchVia?: 'code' | 'wifi' | 'account';
  transport?: 'ws' | 'cloud';
  cloudRoomKey?: string;
}

export interface FileShareFileMeta {
  name: string;
  size: number;
  mimeType: string;
}

export interface FileShareOfferPayload {
  transferId: string;
  fromPeer: FileSharePeerInfo;
  files: FileShareFileMeta[];
  totalBytes: number;
  createdAt: number;
}

export interface FileShareReceivedFile {
  id: string;
  name: string;
  size: number;
  mimeType: string;
  blob: Blob;
  previewUrl?: string;
}

export type FileShareTransferStatus =
  | 'waiting-accept'
  | 'transferring'
  | 'completed'
  | 'rejected'
  | 'cancelled'
  | 'error';

export interface FileShareTransferRecord {
  transferId: string;
  direction: 'outgoing' | 'incoming';
  peerId: string;
  peerNickname: string;
  files: FileShareFileMeta[];
  totalBytes: number;
  bytesTransferred: number;
  speedBytesPerSec: number;
  status: FileShareTransferStatus;
  errorMessage?: string;
  createdAt: number;
  completedAt?: number;
  receivedFiles?: FileShareReceivedFile[];
}

export interface FileShareTextMessage {
  id: string;
  direction: 'incoming' | 'outgoing';
  peerId: string;
  peerNickname: string;
  text: string;
  createdAt: number;
}

export interface FileShareQueuedDriveItem {
  id: string;
  name: string;
  mimeType: string;
  size?: string;
  sourceAccountId?: string;
  sharedCollectionCode?: string;
  storageOrigin?: string;
}
