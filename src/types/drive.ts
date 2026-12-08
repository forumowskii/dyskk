export type PaneSide = 'left' | 'right';
export type ViewMode = 'list' | 'grid';
export type WorkspaceMode = 'merged' | 'separate';

export interface WorkspaceSettings {
  workspaceMode: WorkspaceMode;
}

export interface LinkedDriveFolder {
  id: string;
  name: string;
  folderId: string;
}

export interface DriveAccountConfig {
  id: string;
  name: string;
  email: string;
  folderId: string;
  pathLabel: string;
  quotaLimitGb?: number;
  extraUsedGb?: number;
  bufferGb?: number;
  additionalFolders?: LinkedDriveFolder[];
}

export interface AccountStorageInfo {
  accountId: string;
  folderId: string;
  folderBytes?: number;
  usedBytes: number;
  bufferBytes?: number;
  limitBytes: number;
  freeBytes: number;
  fileCount: number;
  folderCount: number;
  canUpload: boolean;
  loading: boolean;
  error?: string;
}

export interface SavedFolderRecord {
  id: string;
  name: string;
  parentId: string;
  accountId: string;
  pathLabel: string;
  ownerEmail: string;
  fileCount: number;
  folderCount: number;
  totalBytes: number;
  canUpload: boolean;
  updatedAt: number;
}

export interface FolderStatsResponse {
  id: string;
  name: string;
  parentId: string;
  ownerEmail: string;
  fileCount: number;
  folderCount: number;
  totalBytes: number;
  canUpload: boolean;
  isSharedDrive: boolean;
  truncated: boolean;
}

export interface DriveOwner {
  displayName?: string;
  emailAddress?: string;
}

export interface DriveCapabilities {
  canEdit?: boolean;
  canRename?: boolean;
  canTrash?: boolean;
  canDelete?: boolean;
  canAddChildren?: boolean;
}

export interface DriveFile {
  id: string;
  name: string;
  mimeType: string;
  size?: string;
  modifiedTime?: string;
  createdTime?: string;
  parents?: string[];
  owners?: DriveOwner[];
  webViewLink?: string;
  iconLink?: string;
  thumbnailLink?: string;
  capabilities?: DriveCapabilities;
  driveId?: string;
  isSharedDrive?: boolean;
  shortcutDetails?: {
    targetId?: string;
    targetMimeType?: string;
  };
  sourceAccountId?: string;
  sourceAccountName?: string;
  sourceAccountEmail?: string;
  sharedByEmail?: string;
  sharedByName?: string;
  sharedRole?: 'reader' | 'writer';
  sharedAt?: number;
  starredAt?: number;
  splitTargets?: SplitFolderMember[];
  storageOrigin?: 'drive-copy' | 'external';
  sharedCollectionCode?: string;
}

export interface SharedItemRecord {
  id: string;
  name: string;
  mimeType: string;
  size?: string;
  modifiedTime?: string;
  webViewLink?: string;
  sourceAccountId?: string;
  sourceAccountName?: string;
  parentId?: string;
  ownerUid: string;
  sharedByEmail: string;
  sharedByName?: string;
  recipientEmail: string;
  role: 'reader' | 'writer';
  sharedAt: number;
}

export interface BreadcrumbItem {
  id: string;
  name: string;
}

export interface ServiceStatus {
  configured: boolean;
  mode?: 'server' | 'browser-oauth';
  oauthRequired?: boolean;
  clientEmail: string | null;
  projectId: string | null;
  error: string | null;
  quota: {
    limit: string | null;
    usage: string | null;
    usageInDrive: string | null;
    usageInDriveTrash: string | null;
  } | null;
  user: {
    displayName: string | null;
    emailAddress: string | null;
  } | null;
}

export interface TransferProgressItem {
  id: string;
  fileName: string;
  mode: 'upload' | 'copy' | 'move' | 'download';
  sourceLabel?: string;
  targetLabel: string;
  progress: number; // 0-100, or -1 for indeterminate streaming
  status: 'active' | 'completed' | 'error';
  message?: string;
}

export interface ToastMessage {
  id: string;
  type: 'success' | 'error' | 'info';
  title: string;
  description?: string;
}

export interface FirebaseAccessRequest {
  uid: string;
  email: string;
  displayName: string;
  photoURL: string;
  status: 'pending' | 'approved' | 'rejected';
  requestedAt: number;
  updatedAt?: number;
  note?: string;
}

export interface SharedCollectionItem {
  id: string;
  name: string;
  mimeType: string;
  size?: string;
  modifiedTime?: string;
  thumbnailLink?: string;
  webViewLink?: string;
  sourceAccountId?: string;
  sourceAccountName?: string;
  sourceAccountEmail?: string;
  shortcutDetails?: {
    targetId?: string;
    targetMimeType?: string;
  };
  addedAt: number;
  isolated?: boolean;
  storageOrigin?: 'drive-copy' | 'external';
  chunkCount?: number;
  children?: SharedCollectionItem[];
}

export interface SharedCollection {
  id: string;
  code: string;
  name: string;
  description?: string;
  ownerUid: string;
  createdAt: number;
  updatedAt: number;
  items: SharedCollectionItem[];
}

export interface PublicSharedCollection {
  id: string;
  code: string;
  name: string;
  description?: string;
  createdAt: number;
  updatedAt: number;
  items: SharedCollectionItem[];
}

export interface SplitFolderMember {
  accountId: string;
  folderId: string;
  accountName?: string;
  accountEmail?: string;
}

export interface SplitFolderGroup {
  id: string;
  name: string;
  pathLabel?: string;
  members: SplitFolderMember[];
  updatedAt: number;
}

