import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Archive,
  ArrowDown,
  ArrowUp,
  BookmarkCheck,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Cloud,
  Copy,
  Download,
  ExternalLink,
  Eye,
  Folder,
  FolderHeart,
  FolderInput,
  FolderOpen,
  FolderPlus,
  HardDrive,
  Info,
  KeyRound,
  LayoutGrid,
  Link2,
  Loader2,
  Maximize2,
  Menu,
  MoreVertical,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Share2,
  Star,
  Trash2,
  Upload,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import type {
  AccountStorageInfo,
  BreadcrumbItem,
  DriveAccountConfig,
  DriveFile,
  FolderStatsResponse,
  SavedFolderRecord,
  SharedCollection,
  SharedCollectionItem,
  SplitFolderGroup,
  SplitFolderMember,
  ViewMode,
} from '../types/drive';
import { authorizedFetch, isBrowserOnlyDriveMode, normalizeShareCode } from '../firebase';
import {
  downloadAuthorizedFile,
  getCachedThumbnailUrlForFile,
  hasThumbnailFailed,
  useAuthorizedMediaUrl,
} from '../utils/authorizedMedia';
import {
  extractFolderIdFromInput,
  formatBytes,
  formatDate,
  formatDualDriveZipName,
  getEffectiveDriveId,
  getEffectiveMimeType,
  getFileIconMeta,
  getSafeDriveExternalUrl,
  getSafeGoogleThumbnailUrl,
  isArchiveFile,
  isAudioFile,
  isFolder,
  isHeicFile,
  isHiddenCollectionStorageFolder,
  isPreviewableImage,
} from '../utils/formatters';
import {
  extractUploadBatchFromDataTransfer,
  extractUploadBatchFromFiles,
  getDataTransferHintLabel,
  type ExtractedUploadBatch,
} from '../utils/folderUpload';
import { prewarmHeicDecoder } from '../utils/heicDecoder';
import {
  dataUrlToBlob,
  fetchPublicSharedFileBlob,
  getCachedPublicMediaEntry,
  loadPublicMediaBlob,
} from '../utils/publicShareMedia';
import { DriveApiHelpBanner, isDriveApiDisabledError } from './DriveApiHelpBanner';
import {
  MultiFileDownloadModal,
  type NonZipDownloadTarget,
} from './MultiFileDownloadModal';
import { PWAInstallButton } from './PWAInstallButton';
import { buildPublicSharedUrl } from './SharedCollectionModal';
import { saveBlobOnDevice } from '../utils/mobileDownload';

export interface UnifiedBreadcrumb extends BreadcrumbItem {
  accountId: string;
  accountName: string;
  extraTargets?: SplitFolderMember[];
}

const GIB = 1024 * 1024 * 1024;

export type UnifiedNavTab =
  | 'home'
  | 'drive'
  | 'shared'
  | 'recent'
  | 'saved'
  | 'storage';

interface UnifiedDriveViewProps {
  serviceConfigured: boolean;
  userEmail?: string;
  needsDriveOAuth?: boolean;
  accountErrors?: Record<string, { needsOAuth?: boolean; error?: string }>;
  onConnectDriveOAuth?: (targetAccountId?: string) => void;
  viewMode: ViewMode;
  accounts: DriveAccountConfig[];
  storageMap: Record<string, AccountStorageInfo>;
  storageLoading: boolean;
  files: DriveFile[];
  sharedFiles: DriveFile[];
  starredFiles?: DriveFile[];
  sharedCollections?: SharedCollection[];
  hiddenItemIds?: Set<string>;
  splitFolders?: SplitFolderGroup[];
  activeCollectionId?: string | null;
  loading: boolean;
  error: string | null;
  breadcrumbs: UnifiedBreadcrumb[];
  savedFolders: SavedFolderRecord[];
  calculatingFolderId: string | null;
  searchQuery: string;
  activeNav: UnifiedNavTab;
  selectedAccountFilter: string;
  mobileSidebarOpen: boolean;
  onCloseMobileSidebar: () => void;
  onChangeNav: (nav: UnifiedNavTab) => void;
  onSelectCollection?: (collectionId: string | null) => void;
  onCreateSharedCollection?: (preselectedItems?: DriveFile[]) => void;
  onEditSharedCollection?: (collection: SharedCollection) => void;
  onDeleteSharedCollection?: (collection: SharedCollection) => void;
  onAddItemsToSharedCollection?: (items: DriveFile[], targetCollectionId?: string) => void;
  onRemoveItemFromSharedCollection?: (collectionId: string, itemId: string) => void;
  onUploadToSharedCollection?: (
    collectionId: string,
    input: FileList | File[] | ExtractedUploadBatch,
    targetSubfolderId?: string | null
  ) => void;
  onDownloadZipItems?: (items: DriveFile[], zipName: string) => void;
  onCopyText?: (text: string, label: string) => void;
  onSelectAccountFilter: (accountId: string) => void;
  onSearchChange: (q: string) => void;
  onSetViewMode: (mode: ViewMode) => void;
  onNavigateFolder: (folder: DriveFile) => void;
  onNavigateBreadcrumb: (index: number) => void;
  onNavigateUp: () => void;
  onRefresh: () => void;
  onRefreshStorage: () => void;
  onUpdateAccountLimits: (updatedAccounts: DriveAccountConfig[]) => void;
  onRequestUpload: (
    files: FileList | File[] | ExtractedUploadBatch,
    directFolder?: {
      id: string;
      name: string;
      accountId: string;
      splitTargets?: SplitFolderMember[];
    }
  ) => void;
  onRequestCreateFolder: () => void;
  onOpenSetupModal: () => void;
  onPreviewItem: (file: DriveFile, pool?: DriveFile[]) => void;
  onToggleStar?: (file: DriveFile) => void;
  onRenameItem: (file: DriveFile) => void;
  onDuplicateItem: (file: DriveFile) => void;
  onShareItem: (file: DriveFile) => void;
  onShowFileInfo: (file: DriveFile) => void;
  onDeleteItem: (file: DriveFile) => void;
  onBatchDeleteItems?: (files: DriveFile[]) => void;
  onTransferItems?: (files: DriveFile[], targetAccountId: string, mode: 'copy' | 'move') => void;
  onMoveItemsToFolder?: (
    files: DriveFile[],
    targetFolder: {
      folderId: string;
      folderName: string;
      accountId: string;
      mode?: 'copy' | 'move';
    }
  ) => void;
  onCopyLink?: (files: DriveFile[]) => void;
  onSaveAndCalculateFolder: (
    folderId: string,
    folderName: string,
    parentId: string,
    pathLabel: string,
    accountId: string
  ) => void;
  onFetchFolderStats?: (folderId: string, accountId?: string) => Promise<FolderStatsResponse | null>;
  onFolderPrepareProgress?: (state: { active: boolean; label?: string; message?: string }) => void;
  onOpenSavedFolder: (folder: SavedFolderRecord) => void;
  onRemoveSavedFolder: (folderId: string) => void;
}

type TypeFilter = 'all' | 'folders' | 'images' | 'pdf' | 'docs' | 'video';
type SortKey = 'name' | 'modified' | 'size' | 'account' | 'owner';

interface AnchorRect {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

function flattenCollectionNodes(items: SharedCollectionItem[]): SharedCollectionItem[] {
  const out: SharedCollectionItem[] = [];
  const walk = (list: SharedCollectionItem[]) => {
    for (const node of list) {
      if (isFolder(node.mimeType, node.shortcutDetails)) {
        if (Array.isArray(node.children)) walk(node.children);
      } else {
        out.push(node);
      }
    }
  };
  walk(items);
  return out;
}

function findCollectionNodeById(
  items: SharedCollectionItem[],
  targetId: string
): SharedCollectionItem | null {
  for (const node of items) {
    if (node.id === targetId) return node;
    if (Array.isArray(node.children)) {
      const hit = findCollectionNodeById(node.children, targetId);
      if (hit) return hit;
    }
  }
  return null;
}

function ItemContextMenu({
  item,
  anchorRect,
  validAccounts,
  storageMap,
  savedInfo,
  folderStats,
  folderStatsLoading,
  isStarred,
  isCalculating,
  currentCrumbId,
  onClose,
  onOpenItem,
  onToggleStar,
  onTriggerUploadToFolder,
  onTriggerFolderUploadToFolder,
  onSaveAndCalculateFolder,
  onRenameItem,
  onDuplicateItem,
  onShareItem,
  onShowFileInfo,
  onCopyLink,
  onTransferItems,
  onDownloadAsZip,
  onDownloadWithoutZip,
  onAddToSharedCollection,
  onRemoveFromCollection,
  onDeleteItem,
}: {
  item: DriveFile;
  anchorRect: AnchorRect;
  validAccounts: DriveAccountConfig[];
  storageMap: Record<string, AccountStorageInfo>;
  savedInfo?: SavedFolderRecord;
  folderStats?: FolderStatsResponse | null;
  folderStatsLoading?: boolean;
  isStarred: boolean;
  isCalculating: boolean;
  currentCrumbId: string;
  onClose: () => void;
  onOpenItem: () => void;
  onToggleStar?: () => void;
  onTriggerUploadToFolder?: () => void;
  onTriggerFolderUploadToFolder?: () => void;
  onSaveAndCalculateFolder?: () => void;
  onRenameItem: () => void;
  onDuplicateItem: () => void;
  onShareItem: () => void;
  onShowFileInfo: () => void;
  onCopyLink: () => void;
  onTransferItems?: (targetAccountId: string, mode: 'copy' | 'move') => void;
  onDownloadAsZip?: () => void;
  onDownloadWithoutZip?: () => void;
  onAddToSharedCollection?: () => void;
  onRemoveFromCollection?: () => void;
  onDeleteItem: () => void;
}) {
  const [submenu, setSubmenu] = useState<'open' | 'share' | 'organize' | null>(null);
  const folder = isFolder(item.mimeType, item.shortcutDetails);
  const previewOk = !folder;
  const isExternalOnly =
    item.storageOrigin === 'external' || item.id.startsWith('ext-');
  const driveLink = getSafeDriveExternalUrl(item.webViewLink, item.id, folder);

  const vw = typeof window !== 'undefined' ? window.innerWidth : 1024;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 768;
  const menuWidth = Math.min(288, vw - 24);
  const minLeft = vw >= 768 ? 260 : 12;

  let left = anchorRect.right - menuWidth;
  if (left < minLeft) {
    left = Math.max(12, Math.min(anchorRect.left, vw - menuWidth - 12));
  }
  left = Math.max(12, Math.min(left, vw - menuWidth - 12));

  const spaceBelow = vh - anchorRect.bottom - 12;
  const spaceAbove = anchorRect.top - 12;
  const openUpward = spaceBelow < 280 && spaceAbove > spaceBelow;
  const maxHeight = Math.max(
    180,
    Math.min(Math.round(vh * 0.75), openUpward ? spaceAbove : spaceBelow)
  );

  const menuStyle: React.CSSProperties = openUpward
    ? {
        position: 'fixed',
        left,
        bottom: vh - anchorRect.top + 4,
        width: menuWidth,
        maxHeight,
        zIndex: 9999,
      }
    : {
        position: 'fixed',
        left,
        top: anchorRect.bottom + 4,
        width: menuWidth,
        maxHeight,
        zIndex: 9999,
      };

  const resolvedFolderStats = folderStats || savedInfo || null;
  const menuContent = (
    <div
      style={menuStyle}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      className="overflow-y-auto rounded-lg border border-[#E1E3E1] bg-white py-1.5 text-[13px] text-[#1F1F1F] shadow-[0_6px_24px_rgba(60,64,67,0.28)]"
    >
      {folder && (
        <div className="mx-1.5 mb-1 rounded-md border border-[#E1E3E1] bg-[#F8FAFD] px-2.5 py-1.5 text-[11px] text-[#444746]">
          {folderStatsLoading && !resolvedFolderStats ? (
            <span className="inline-flex items-center gap-1.5 text-[#5F6368]">
              <Loader2 className="h-3 w-3 animate-spin text-[#0B57D0]" />
              Liczenie plików w folderze...
            </span>
          ) : resolvedFolderStats ? (
            <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5">
              <span className="inline-flex items-center gap-1.5 font-medium text-[#1F1F1F]">
                <span>
                  Plików w folderze: {resolvedFolderStats.fileCount}
                  {'truncated' in resolvedFolderStats && resolvedFolderStats.truncated ? '+' : ''}
                  {resolvedFolderStats.folderCount > 0
                    ? ` · Podfolderów: ${resolvedFolderStats.folderCount}`
                    : ''}
                </span>
                {folderStatsLoading && (
                  <Loader2 className="h-3 w-3 animate-spin text-[#0B57D0]" />
                )}
              </span>
              <span className="font-mono text-[10px] tabular-nums text-[#5F6368]">
                {formatBytes(resolvedFolderStats.totalBytes)}
              </span>
            </div>
          ) : (
            <span className="text-[#5F6368]">Brak danych o liczbie plików</span>
          )}
          {item.splitTargets && item.splitTargets.length > 1 && (
            <p className="mt-1 truncate text-[10px] font-medium text-[#0B57D0]">
              Połączony folder Split ({item.splitTargets.length} kont):{' '}
              {item.splitTargets
                .map((t) => t.accountEmail || t.accountName || t.accountId)
                .filter(Boolean)
                .join(', ')}
            </p>
          )}
        </div>
      )}

      {/* Otwórz w */}
      <button
        type="button"
        onClick={() => setSubmenu((s) => (s === 'open' ? null : 'open'))}
        className="flex w-full items-center justify-between gap-2 px-3.5 py-2 text-left hover:bg-[#F0F4F9]"
      >
        <span className="flex items-center gap-3">
          <Maximize2 className="h-4 w-4 shrink-0 text-[#444746]" />
          <span>Otwórz w</span>
        </span>
        {submenu === 'open' ? (
          <ChevronDown className="h-4 w-4 text-[#5F6368]" />
        ) : (
          <ChevronRight className="h-4 w-4 text-[#5F6368]" />
        )}
      </button>

      {submenu === 'open' && (
        <div className="border-y border-[#E1E3E1] bg-[#F8FAFD] py-1">
          {(folder || previewOk) && (
            <button
              type="button"
              onClick={() => {
                onClose();
                onOpenItem();
              }}
              className="flex w-full items-center gap-2.5 pl-9 pr-3.5 py-1.5 text-left text-[12px] hover:bg-[#E9EEF6]"
            >
              {folder ? (
                <FolderOpen className="h-3.5 w-3.5 text-[#444746]" />
              ) : (
                <Eye className="h-3.5 w-3.5 text-[#444746]" />
              )}
              <span>{folder ? 'Otwórz w aplikacji' : 'Podgląd w aplikacji'}</span>
            </button>
          )}
          {!isExternalOnly && (
            <a
              href={driveLink}
              target="_blank"
              rel="noopener noreferrer"
              onClick={onClose}
              className="flex w-full items-center gap-2.5 pl-9 pr-3.5 py-1.5 text-left text-[12px] hover:bg-[#E9EEF6]"
            >
              <ExternalLink className="h-3.5 w-3.5 text-[#444746]" />
              <span>Dysk Google (nowa karta)</span>
            </a>
          )}
        </div>
      )}

      <div className="my-1 border-t border-[#E1E3E1]" />

      {/* Pobierz / Pobierz jako ZIP / Wyślij do folderu */}
      {!folder ? (
        <button
          type="button"
          onClick={() => {
            onClose();
            if (item.sharedCollectionCode) {
              void fetchPublicSharedFileBlob(item.sharedCollectionCode, item).then((blob) => {
                if (blob) {
                  saveBlobOnDevice(blob, item.name);
                }
              });
              return;
            }
            void downloadAuthorizedFile(
              `/api/drive/preview/${encodeURIComponent(item.id)}?download=1`,
              item.name
            );
          }}
          className="flex w-full items-center gap-3 px-3.5 py-2 text-left hover:bg-[#F0F4F9]"
        >
          <Download className="h-4 w-4 shrink-0 text-[#444746]" />
          <span>Pobierz</span>
        </button>
      ) : (
        <>
          {onDownloadWithoutZip && (
            <button
              type="button"
              onClick={() => {
                onClose();
                onDownloadWithoutZip();
              }}
              className="flex w-full items-center gap-3 px-3.5 py-2 text-left hover:bg-[#F0F4F9]"
            >
              <Download className="h-4 w-4 shrink-0 text-[#0B57D0]" />
              <span>Pobierz bez ZIP</span>
            </button>
          )}
          {onDownloadAsZip && (
            <button
              type="button"
              onClick={() => {
                onClose();
                onDownloadAsZip();
              }}
              className="flex w-full items-center gap-3 px-3.5 py-2 text-left hover:bg-[#F0F4F9]"
            >
              <Archive className="h-4 w-4 shrink-0 text-[#0B57D0]" />
              <span>Pobierz folder (.zip)</span>
            </button>
          )}
          {onTriggerUploadToFolder && (
            <button
              type="button"
              onClick={() => {
                onClose();
                onTriggerUploadToFolder();
              }}
              className="flex w-full items-center gap-3 px-3.5 py-2 text-left hover:bg-[#F0F4F9]"
            >
              <Upload className="h-4 w-4 shrink-0 text-[#444746]" />
              <span>Prześlij plik tutaj</span>
            </button>
          )}
          {onTriggerFolderUploadToFolder && (
            <button
              type="button"
              onClick={() => {
                onClose();
                onTriggerFolderUploadToFolder();
              }}
              className="flex w-full items-center gap-3 px-3.5 py-2 text-left hover:bg-[#F0F4F9]"
            >
              <FolderInput className="h-4 w-4 shrink-0 text-[#444746]" />
              <span>Prześlij folder tutaj</span>
            </button>
          )}
        </>
      )}

      {onAddToSharedCollection && (
        <button
          type="button"
          onClick={() => {
            onClose();
            onAddToSharedCollection();
          }}
          className="flex w-full items-center gap-3 px-3.5 py-2 text-left hover:bg-[#F0F4F9]"
        >
          <FolderHeart className="h-4 w-4 shrink-0 text-[#0B57D0]" />
          <span>Dodaj do folderu z kodem</span>
        </button>
      )}

      {onRemoveFromCollection && (
        <button
          type="button"
          onClick={() => {
            onClose();
            onRemoveFromCollection();
          }}
          className="flex w-full items-center gap-3 px-3.5 py-2 text-left text-[#B06000] hover:bg-[#FEF7E0]"
        >
          <X className="h-4 w-4 shrink-0" />
          <span>Usuń z folderu z kodem</span>
        </button>
      )}

      {/* Zmień nazwę */}
      <button
        type="button"
        onClick={() => {
          onClose();
          onRenameItem();
        }}
        className="flex w-full items-center justify-between gap-2 px-3.5 py-2 text-left hover:bg-[#F0F4F9]"
      >
        <span className="flex items-center gap-3">
          <Pencil className="h-4 w-4 shrink-0 text-[#444746]" />
          <span>Zmień nazwę</span>
        </span>
        <span className="hidden sm:inline text-[11px] text-[#5F6368]">Ctrl+Alt+E</span>
      </button>

      {/* Dodaj / Usuń gwiazdkę */}
      {onToggleStar && (
        <button
          type="button"
          onClick={() => {
            onClose();
            onToggleStar();
          }}
          className="flex w-full items-center gap-3 px-3.5 py-2 text-left hover:bg-[#F0F4F9]"
        >
          <Star
            className={`h-4 w-4 shrink-0 ${
              isStarred ? 'fill-[#F29900] text-[#F29900]' : 'text-[#444746]'
            }`}
          />
          <span>{isStarred ? 'Usuń z oznaczonych gwiazdką' : 'Dodaj gwiazdkę'}</span>
        </button>
      )}

      {/* Utwórz kopię */}
      {!folder && (
        <button
          type="button"
          onClick={() => {
            onClose();
            onDuplicateItem();
          }}
          className="flex w-full items-center justify-between gap-2 px-3.5 py-2 text-left hover:bg-[#F0F4F9]"
        >
          <span className="flex items-center gap-3">
            <Copy className="h-4 w-4 shrink-0 text-[#444746]" />
            <span>Utwórz kopię</span>
          </span>
          <span className="hidden sm:inline text-[10px] text-[#5F6368]">Ctrl+C, Ctrl+V</span>
        </button>
      )}

      <div className="my-1 border-t border-[#E1E3E1]" />

      {/* Udostępnij */}
      <button
        type="button"
        onClick={() => setSubmenu((s) => (s === 'share' ? null : 'share'))}
        className="flex w-full items-center justify-between gap-2 px-3.5 py-2 text-left hover:bg-[#F0F4F9]"
      >
        <span className="flex items-center gap-3">
          <UserPlus className="h-4 w-4 shrink-0 text-[#444746]" />
          <span>Udostępnij</span>
        </span>
        {submenu === 'share' ? (
          <ChevronDown className="h-4 w-4 text-[#5F6368]" />
        ) : (
          <ChevronRight className="h-4 w-4 text-[#5F6368]" />
        )}
      </button>

      {submenu === 'share' && (
        <div className="border-y border-[#E1E3E1] bg-[#F8FAFD] py-1">
          <button
            type="button"
            onClick={() => {
              onClose();
              onShareItem();
            }}
            className="flex w-full items-center gap-2.5 pl-9 pr-3.5 py-1.5 text-left text-[12px] hover:bg-[#E9EEF6]"
          >
            <UserPlus className="h-3.5 w-3.5 text-[#0B57D0]" />
            <span>Udostępnij osobie...</span>
          </button>
          <button
            type="button"
            onClick={() => {
              onClose();
              onCopyLink();
            }}
            className="flex w-full items-center gap-2.5 pl-9 pr-3.5 py-1.5 text-left text-[12px] hover:bg-[#E9EEF6]"
          >
            <Link2 className="h-3.5 w-3.5 text-[#444746]" />
            <span>Kopiuj link</span>
          </button>
        </div>
      )}

      {/* Porządkuj */}
      <button
        type="button"
        onClick={() => setSubmenu((s) => (s === 'organize' ? null : 'organize'))}
        className="flex w-full items-center justify-between gap-2 px-3.5 py-2 text-left hover:bg-[#F0F4F9]"
      >
        <span className="flex items-center gap-3">
          <FolderInput className="h-4 w-4 shrink-0 text-[#444746]" />
          <span>Porządkuj</span>
        </span>
        {submenu === 'organize' ? (
          <ChevronDown className="h-4 w-4 text-[#5F6368]" />
        ) : (
          <ChevronRight className="h-4 w-4 text-[#5F6368]" />
        )}
      </button>

      {submenu === 'organize' && (
        <div className="border-y border-[#E1E3E1] bg-[#F8FAFD] py-1">
          {folder && onSaveAndCalculateFolder && (
            <button
              type="button"
              disabled={isCalculating}
              onClick={() => {
                onClose();
                onSaveAndCalculateFolder();
              }}
              className="flex w-full items-center gap-2.5 pl-9 pr-3.5 py-1.5 text-left text-[12px] hover:bg-[#E9EEF6]"
            >
              {savedInfo ? (
                <BookmarkCheck className="h-3.5 w-3.5 text-[#0B57D0]" />
              ) : (
                <Star className="h-3.5 w-3.5 text-[#444746]" />
              )}
              <span>{savedInfo ? 'Przelicz rozmiar folderu' : 'Dodaj do oznaczonych'}</span>
            </button>
          )}
          {validAccounts.length > 0 && onTransferItems && (
            <>
              <p className="pl-9 pr-3.5 pt-1 pb-0.5 text-[10px] font-semibold uppercase tracking-wider text-[#5F6368]">
                Przenieś na konto
              </p>
              {validAccounts.map((acc) => {
                const info = storageMap[acc.id];
                const disabledSameRoot = !currentCrumbId && item.sourceAccountId === acc.id;
                const displayEmail = acc.email?.trim() || acc.name;
                return (
                  <button
                    key={`mv-${acc.id}`}
                    type="button"
                    disabled={disabledSameRoot}
                    title={acc.email ? `${displayEmail} (${acc.name})` : acc.name}
                    onClick={() => {
                      onClose();
                      onTransferItems(acc.id, 'move');
                    }}
                    className="flex w-full items-center justify-between gap-2 pl-9 pr-3.5 py-1.5 text-left text-[12px] hover:bg-[#E9EEF6] disabled:opacity-45"
                  >
                    <span className="truncate">{displayEmail}</span>
                    {info && !info.loading && (
                      <span className="font-mono text-[10px] text-[#188038] shrink-0">
                        {formatBytes(info.freeBytes)}
                      </span>
                    )}
                  </button>
                );
              })}
              <p className="pl-9 pr-3.5 pt-1.5 pb-0.5 text-[10px] font-semibold uppercase tracking-wider text-[#5F6368]">
                Skopiuj na konto
              </p>
              {validAccounts.map((acc) => {
                const info = storageMap[acc.id];
                const displayEmail = acc.email?.trim() || acc.name;
                return (
                  <button
                    key={`cp-${acc.id}`}
                    type="button"
                    title={acc.email ? `${displayEmail} (${acc.name})` : acc.name}
                    onClick={() => {
                      onClose();
                      onTransferItems(acc.id, 'copy');
                    }}
                    className="flex w-full items-center justify-between gap-2 pl-9 pr-3.5 py-1.5 text-left text-[12px] hover:bg-[#E9EEF6]"
                  >
                    <span className="truncate">{displayEmail}</span>
                    {info && !info.loading && (
                      <span className="font-mono text-[10px] text-[#188038] shrink-0">
                        {formatBytes(info.freeBytes)}
                      </span>
                    )}
                  </button>
                );
              })}
            </>
          )}
          {folder && !onSaveAndCalculateFolder && (
            <p className="pl-9 pr-3.5 py-1.5 text-[11px] text-[#5F6368]">Brak dodatkowych akcji</p>
          )}
        </div>
      )}

      {/* Informacje o pliku */}
      <button
        type="button"
        onClick={() => {
          onClose();
          onShowFileInfo();
        }}
        className="flex w-full items-center justify-between gap-2 px-3.5 py-2 text-left hover:bg-[#F0F4F9]"
      >
        <span className="flex items-center gap-3">
          <Info className="h-4 w-4 shrink-0 text-[#444746]" />
          <span>{folder ? 'Informacje o folderze' : 'Informacje o pliku'}</span>
        </span>
        <ChevronRight className="h-4 w-4 text-[#5F6368]" />
      </button>

      <div className="my-1 border-t border-[#E1E3E1]" />

      {/* Przenieś do kosza */}
      <button
        type="button"
        onClick={() => {
          onClose();
          onDeleteItem();
        }}
        className="flex w-full items-center justify-between gap-2 px-3.5 py-2 text-left text-[#D93025] hover:bg-[#FCE8E6]"
      >
        <span className="flex items-center gap-3">
          <Trash2 className="h-4 w-4 shrink-0" />
          <span>Przenieś do kosza</span>
        </span>
        <span className="hidden sm:inline text-[11px] opacity-80">Delete</span>
      </button>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(menuContent, document.body) : menuContent;
}

function UnifiedThumbnail({
  file,
}: {
  file: DriveFile;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const isExternalShared = Boolean(
    file.sharedCollectionCode && (file.storageOrigin === 'external' || file.id.startsWith('ext-'))
  );
  const [inView, setInView] = useState<boolean>(() =>
    isExternalShared ? false : Boolean(getCachedThumbnailUrlForFile(file.id))
  );

  useEffect(() => {
    if (inView) return;
    const el = containerRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') {
      setInView(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setInView(true);
          observer.disconnect();
        }
      },
      { rootMargin: '250px' }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [inView, file.id]);

  const [thumbImgFailed, setThumbImgFailed] = useState(false);
  const [directThumbFailed, setDirectThumbFailed] = useState(false);
  const [externalThumbUrl, setExternalThumbUrl] = useState<string | null>(null);
  const [externalThumbLoading, setExternalThumbLoading] = useState(false);

  const browserOnly = isBrowserOnlyDriveMode();
  const directThumbUrl =
    !isExternalShared && inView && browserOnly && !directThumbFailed
      ? getSafeGoogleThumbnailUrl(file.thumbnailLink, 480)
      : null;

  const effectiveMime = getEffectiveMimeType(file.mimeType, file.shortcutDetails);
  const heic = isHeicFile(effectiveMime, file.name);
  const skipKnownFailedThumb = heic && hasThumbnailFailed(file.id);
  const skipNonVisualThumb =
    !file.thumbnailLink &&
    (isAudioFile(effectiveMime, file.name) || isArchiveFile(effectiveMime, file.name));

  useEffect(() => {
    if (!isExternalShared || !inView || !file.sharedCollectionCode) {
      setExternalThumbUrl(null);
      setExternalThumbLoading(false);
      return;
    }
    let cancelled = false;
    let createdUrl: string | null = null;
    setExternalThumbLoading(true);
    void (async () => {
      try {
        const entry = await getCachedPublicMediaEntry(file.sharedCollectionCode!, file.id);
        const dataUrl = entry?.thumbDataUrl || entry?.mediaDataUrl;
        if (!dataUrl || !dataUrl.startsWith('data:image/')) {
          if (!cancelled) {
            setExternalThumbUrl(null);
            setExternalThumbLoading(false);
          }
          return;
        }
        const blob = dataUrlToBlob(dataUrl, effectiveMime);
        if (cancelled) return;
        createdUrl = URL.createObjectURL(blob);
        setExternalThumbUrl(createdUrl);
        setExternalThumbLoading(false);
      } catch {
        if (!cancelled) {
          setExternalThumbUrl(null);
          setExternalThumbLoading(false);
        }
      }
    })();
    return () => {
      cancelled = true;
      if (createdUrl) URL.revokeObjectURL(createdUrl);
    };
  }, [isExternalShared, inView, file.sharedCollectionCode, file.id, effectiveMime]);

  const { objectUrl, loading, error } = useAuthorizedMediaUrl(
    !isExternalShared &&
      inView &&
      !directThumbUrl &&
      !skipKnownFailedThumb &&
      !skipNonVisualThumb
      ? `/api/drive/thumbnail/${encodeURIComponent(file.id)}?size=480`
      : null,
    { fileName: file.name, mimeType: effectiveMime, heicQuality: 0.78, maxDimension: 640 }
  );

  const numericSize = Number(file.size) || 0;
  const shouldDecodeHeicFallback =
    !isExternalShared &&
    inView &&
    heic &&
    (directThumbFailed || skipKnownFailedThumb || (!directThumbUrl && (error || thumbImgFailed))) &&
    numericSize <= 25 * 1024 * 1024;

  const heicFallback = useAuthorizedMediaUrl(
    shouldDecodeHeicFallback ? `/api/drive/preview/${encodeURIComponent(file.id)}` : null,
    { fileName: file.name, mimeType: effectiveMime, heicQuality: 0.78, maxDimension: 640 }
  );

  const activeThumbUrl = isExternalShared
    ? !thumbImgFailed
      ? externalThumbUrl
      : null
    : directThumbUrl || (!thumbImgFailed && objectUrl) || heicFallback.objectUrl;
  const isWaiting = isExternalShared
    ? !inView || externalThumbLoading
    : (!inView && !skipNonVisualThumb) ||
      (!directThumbUrl && !skipNonVisualThumb && loading) ||
      (shouldDecodeHeicFallback && heicFallback.loading);

  const { Icon, colorClass, label } = getFileIconMeta(
    file.mimeType,
    file.name,
    file.shortcutDetails
  );

  return (
    <div
      ref={containerRef}
      className="group/thumb relative flex h-32 sm:h-40 w-full items-center justify-center overflow-hidden rounded-lg border border-[#E1E3E1]/60 bg-white"
    >
      {activeThumbUrl ? (
        <img
          src={activeThumbUrl}
          alt={file.name}
          loading="lazy"
          draggable={false}
          referrerPolicy={activeThumbUrl === directThumbUrl ? 'no-referrer' : undefined}
          onError={() => {
            if (directThumbUrl && activeThumbUrl === directThumbUrl && !directThumbFailed) {
              setDirectThumbFailed(true);
            } else if (objectUrl && activeThumbUrl === objectUrl && !thumbImgFailed) {
              setThumbImgFailed(true);
            }
          }}
          className="pointer-events-none h-full w-full select-none object-cover transition-transform duration-200 group-hover/thumb:scale-[1.02]"
        />
      ) : isWaiting ? (
        <div className="h-full w-full animate-pulse bg-[#E9EEF6]" />
      ) : (
        <div className="flex flex-col items-center justify-center gap-2 p-3 text-center">
          <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-[#F0F4F9]">
            <Icon className={`h-7 w-7 ${colorClass}`} />
          </div>
          <span className="text-[11px] font-medium text-[#5F6368]">{label}</span>
        </div>
      )}
    </div>
  );
}

function StorageLimitsModal({
  accounts,
  storageMap,
  onSave,
  onClose,
}: {
  accounts: DriveAccountConfig[];
  storageMap: Record<string, AccountStorageInfo>;
  onSave: (updatedAccounts: DriveAccountConfig[]) => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState<DriveAccountConfig[]>(() =>
    accounts.map((a) => ({ ...a }))
  );
  const [usedDraftText, setUsedDraftText] = useState<Record<string, string>>({});
  const [limitDraftText, setLimitDraftText] = useState<Record<string, string>>({});
  const [bufferDraftText, setBufferDraftText] = useState<Record<string, string>>({});

  const validDraft = draft.filter((a) => a.folderId.trim().length > 0);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onSave(draft);
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/45 p-0 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] backdrop-blur-xs sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
    >
      <div className="flex max-h-[90dvh] w-full max-w-xl flex-col overflow-hidden rounded-t-2xl border border-[#E1E3E1] bg-white shadow-2xl sm:rounded-2xl">
        <div className="flex items-center justify-between border-b border-[#E1E3E1] px-5 py-4">
          <div className="flex items-center gap-2.5">
            <Cloud className="h-5 w-5 text-[#0B57D0]" />
            <h3 className="text-[15px] font-semibold text-[#1F1F1F]">
              Limity i zajęte miejsce na kontach
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Zamknij"
            className="rounded-full p-1.5 text-[#444746] hover:bg-[#F0F4F9]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 p-5">
          <div className="max-h-80 space-y-3 overflow-y-auto pr-1">
            {validDraft.map((acc, idx) => {
              const info = storageMap[acc.id];
              const folderBytes = info?.folderBytes ?? 0;
              const extraBytes = Math.round((acc.extraUsedGb ?? 0) * GIB);
              const usedBytes = folderBytes + extraBytes;
              const bufferGb =
                typeof acc.bufferGb === 'number' && acc.bufferGb > 0 ? acc.bufferGb : 0;
              const bufferBytes = Math.round(bufferGb * GIB);
              const limitGb =
                typeof acc.quotaLimitGb === 'number' && acc.quotaLimitGb > 0
                  ? acc.quotaLimitGb
                  : 15;
              const limitBytes = Math.round(limitGb * GIB);
              const freeBytes = Math.max(0, limitBytes - usedBytes - bufferBytes);
              const pct =
                limitBytes > 0
                  ? Math.min(100, Math.round(((usedBytes + bufferBytes) / limitBytes) * 100))
                  : 0;
              const computedUsedStr = Number((usedBytes / GIB).toFixed(2)).toString();
              const usedFieldVal =
                usedDraftText[acc.id] !== undefined ? usedDraftText[acc.id] : computedUsedStr;

              return (
                <div
                  key={acc.id}
                  className="space-y-2.5 rounded-xl border border-[#E1E3E1] bg-[#F8FAFD] p-3.5"
                >
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="truncate font-semibold text-[#1F1F1F]">
                      #{idx + 1} · {acc.name}
                    </span>
                    <span className="font-mono text-[11px] font-semibold tabular-nums text-[#188038] shrink-0">
                      Wolne: {formatBytes(freeBytes)}
                    </span>
                  </div>

                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#E1E3E1]">
                    <div
                      className={`h-full rounded-full transition-all ${
                        pct > 90 ? 'bg-[#D93025]' : pct > 75 ? 'bg-[#F29900]' : 'bg-[#0B57D0]'
                      }`}
                      style={{ width: `${pct}%` }}
                    />
                  </div>

                  <div className="flex flex-col gap-2 pt-1">
                    <span className="font-mono text-[11px] tabular-nums text-[#444746]">
                      Zajęte: {formatBytes(usedBytes)} / {formatBytes(limitBytes)}
                      {bufferBytes > 0 ? ` · Bufor: ${formatBytes(bufferBytes)}` : ''}
                      {folderBytes > 0 ? ` (Drive: ${formatBytes(folderBytes)})` : ''}
                    </span>

                    <div className="flex flex-wrap items-center gap-2.5">
                      <label className="flex items-center gap-1.5 text-[11px] font-medium text-[#444746]">
                        <span>Zajęte (GB)</span>
                        <input
                          type="number"
                          min={0}
                          step="0.01"
                          value={usedFieldVal}
                          onChange={(e) => {
                            const raw = e.target.value;
                            setUsedDraftText((prev) => ({ ...prev, [acc.id]: raw }));
                            const parsed = Number(raw.replace(',', '.'));
                            if (Number.isFinite(parsed) && parsed >= 0) {
                              const folderGb = folderBytes / GIB;
                              const nextExtra = Math.max(
                                0,
                                Number((parsed - folderGb).toFixed(4))
                              );
                              setDraft((prev) =>
                                prev.map((item) =>
                                  item.id === acc.id ? { ...item, extraUsedGb: nextExtra } : item
                                )
                              );
                            }
                          }}
                          onBlur={() => {
                            setUsedDraftText((prev) => {
                              const copy = { ...prev };
                              delete copy[acc.id];
                              return copy;
                            });
                          }}
                          className="w-20 rounded-lg border border-[#C4C7C5] bg-white px-2 py-1 text-right font-mono text-[16px] sm:text-xs text-[#1F1F1F] tabular-nums focus:border-[#0B57D0] focus:outline-none"
                        />
                      </label>

                      <label className="flex items-center gap-1.5 text-[11px] font-medium text-[#444746]">
                        <span>Limit (GB)</span>
                        <input
                          type="number"
                          min={0.1}
                          step="0.5"
                          value={
                            limitDraftText[acc.id] !== undefined
                              ? limitDraftText[acc.id]
                              : String(limitGb)
                          }
                          onChange={(e) => {
                            const raw = e.target.value;
                            setLimitDraftText((prev) => ({ ...prev, [acc.id]: raw }));
                            const parsed = Number(raw.replace(',', '.'));
                            if (Number.isFinite(parsed) && parsed > 0) {
                              setDraft((prev) =>
                                prev.map((item) =>
                                  item.id === acc.id ? { ...item, quotaLimitGb: parsed } : item
                                )
                              );
                            }
                          }}
                          onBlur={() => {
                            setLimitDraftText((prev) => {
                              const copy = { ...prev };
                              delete copy[acc.id];
                              return copy;
                            });
                          }}
                          className="w-20 rounded-lg border border-[#C4C7C5] bg-white px-2 py-1 text-right font-mono text-[16px] sm:text-xs text-[#1F1F1F] tabular-nums focus:border-[#0B57D0] focus:outline-none"
                        />
                      </label>

                      <label className="flex items-center gap-1.5 text-[11px] font-medium text-[#444746]">
                        <span>Bufor (GB)</span>
                        <input
                          type="number"
                          min={0}
                          step="0.1"
                          value={
                            bufferDraftText[acc.id] !== undefined
                              ? bufferDraftText[acc.id]
                              : String(bufferGb)
                          }
                          onChange={(e) => {
                            const raw = e.target.value;
                            setBufferDraftText((prev) => ({ ...prev, [acc.id]: raw }));
                            if (raw.trim() === '') {
                              setDraft((prev) =>
                                prev.map((item) =>
                                  item.id === acc.id ? { ...item, bufferGb: 0 } : item
                                )
                              );
                              return;
                            }
                            const parsed = Number(raw.replace(',', '.'));
                            if (Number.isFinite(parsed) && parsed >= 0) {
                              setDraft((prev) =>
                                prev.map((item) =>
                                  item.id === acc.id ? { ...item, bufferGb: parsed } : item
                                )
                              );
                            }
                          }}
                          onBlur={() => {
                            setBufferDraftText((prev) => {
                              const copy = { ...prev };
                              delete copy[acc.id];
                              return copy;
                            });
                          }}
                          className="w-20 rounded-lg border border-[#C4C7C5] bg-white px-2 py-1 text-right font-mono text-[16px] sm:text-xs text-[#1F1F1F] tabular-nums focus:border-[#0B57D0] focus:outline-none"
                        />
                      </label>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="flex items-center justify-end gap-2 border-t border-[#E1E3E1] pt-3.5">
            <button
              type="button"
              onClick={onClose}
              className="rounded-full px-4 py-2 text-xs font-medium text-[#0B57D0] hover:bg-[#EDF2FA]"
            >
              Anuluj
            </button>
            <button
              type="submit"
              className="rounded-full bg-[#0B57D0] px-5 py-2 text-xs font-medium text-white hover:bg-[#0842A0]"
            >
              Zapisz limity
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export function UnifiedDriveView({
  serviceConfigured,
  userEmail,
  needsDriveOAuth = false,
  accountErrors = {},
  onConnectDriveOAuth,
  viewMode,
  accounts,
  storageMap,
  storageLoading,
  files,
  sharedFiles,
  starredFiles = [],
  sharedCollections = [],
  hiddenItemIds,
  splitFolders = [],
  activeCollectionId = null,
  loading,
  error,
  breadcrumbs,
  savedFolders,
  calculatingFolderId,
  searchQuery,
  activeNav,
  selectedAccountFilter,
  mobileSidebarOpen,
  onCloseMobileSidebar,
  onChangeNav,
  onSelectCollection,
  onCreateSharedCollection,
  onEditSharedCollection,
  onDeleteSharedCollection,
  onAddItemsToSharedCollection,
  onRemoveItemFromSharedCollection,
  onUploadToSharedCollection,
  onDownloadZipItems,
  onCopyText,
  onSelectAccountFilter,
  onSearchChange,
  onSetViewMode,
  onNavigateFolder,
  onNavigateBreadcrumb,
  onNavigateUp,
  onRefresh,
  onRefreshStorage,
  onUpdateAccountLimits,
  onRequestUpload,
  onRequestCreateFolder,
  onOpenSetupModal,
  onPreviewItem,
  onToggleStar,
  onRenameItem,
  onDuplicateItem,
  onShareItem,
  onShowFileInfo,
  onDeleteItem,
  onBatchDeleteItems,
  onTransferItems,
  onMoveItemsToFolder,
  onCopyLink,
  onSaveAndCalculateFolder,
  onFetchFolderStats,
  onFolderPrepareProgress,
  onOpenSavedFolder,
  onRemoveSavedFolder,
}: UnifiedDriveViewProps) {
  const [typeFilter, setTypeFilter] = useState<TypeFilter>('all');
  const [sortBy, setSortBy] = useState<SortKey>('name');
  const [sortAsc, setSortAsc] = useState<boolean>(true);
  const [newMenuOpen, setNewMenuOpen] = useState(false);
  const [fabMenuOpen, setFabMenuOpen] = useState(false);
  const [openCardMenu, setOpenCardMenu] = useState<{
    key: string;
    item: DriveFile;
    accId: string;
    anchorRect: AnchorRect;
  } | null>(null);
  const [folderStatsCache, setFolderStatsCache] = useState<Record<string, FolderStatsResponse>>({});
  const [folderStatsLoadingId, setFolderStatsLoadingId] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [selectionMenuOpen, setSelectionMenuOpen] = useState(false);
  const [selectionTransferMenu, setSelectionTransferMenu] = useState<'copy' | 'move' | null>(null);
  const [limitsModalOpen, setLimitsModalOpen] = useState(false);
  const [isDraggingOver, setIsDraggingOver] = useState(false);
  const [dragTargetFolder, setDragTargetFolder] = useState<{
    id: string;
    name: string;
    accountId: string;
  } | null>(null);
  const [draggingItemIds, setDraggingItemIds] = useState<Set<string>>(() => new Set());
  const [dragTargetAccountId, setDragTargetAccountId] = useState<string | null>(null);
  const [dragTargetCollectionId, setDragTargetCollectionId] = useState<string | null>(null);
  const [dragTargetBreadcrumbIdx, setDragTargetBreadcrumbIdx] = useState<number | null>(null);
  const [hoverNavTargetKey, setHoverNavTargetKey] = useState<string | null>(null);
  const [collectionSubfolderStack, setCollectionSubfolderStack] = useState<SharedCollectionItem[]>(
    []
  );
  const [nonZipBatch, setNonZipBatch] = useState<{
    title: string;
    items: NonZipDownloadTarget[];
  } | null>(null);
  const [stickySelectionDock, setStickySelectionDock] = useState<{
    docked: boolean;
    top: number;
    left: number;
    width: number;
  }>({ docked: false, top: 72, left: 0, width: 0 });

  const dragCounterRef = useRef(0);
  const hoverNavTimerRef = useRef<number | null>(null);
  const hoverNavTargetKeyRef = useRef<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const directUploadFolderRef = useRef<{
    id: string;
    name: string;
    accountId: string;
    splitTargets?: SplitFolderMember[];
  } | null>(null);
  const directUploadCollectionRef = useRef<string | null>(null);
  const directUploadCollectionSubfolderRef = useRef<string | null>(null);
  const selectionAnchorIdRef = useRef<string | null>(null);
  const draggingItemsRef = useRef<DriveFile[]>([]);
  const sectionRef = useRef<HTMLElement | null>(null);
  const selectionSentinelRef = useRef<HTMLDivElement | null>(null);

  // Close popover menus when clicking outside or resizing window
  useEffect(() => {
    if (!newMenuOpen && !fabMenuOpen && !openCardMenu && !selectionMenuOpen && !selectionTransferMenu) {
      return;
    }
    const handleDocClick = () => {
      setNewMenuOpen(false);
      setFabMenuOpen(false);
      setOpenCardMenu(null);
      setSelectionMenuOpen(false);
      setSelectionTransferMenu(null);
    };
    const handleResize = () => {
      setOpenCardMenu(null);
    };
    window.addEventListener('click', handleDocClick);
    window.addEventListener('resize', handleResize);
    return () => {
      window.removeEventListener('click', handleDocClick);
      window.removeEventListener('resize', handleResize);
    };
  }, [newMenuOpen, fabMenuOpen, openCardMenu, selectionMenuOpen, selectionTransferMenu]);

  // Clear selection when changing folder/tab/account filter
  useEffect(() => {
    setSelectedIds(new Set());
    selectionAnchorIdRef.current = null;
    setSelectionMenuOpen(false);
    setSelectionTransferMenu(null);
    setOpenCardMenu(null);
  }, [activeNav, selectedAccountFilter, breadcrumbs, activeCollectionId]);

  useEffect(() => {
    setCollectionSubfolderStack([]);
  }, [activeNav, activeCollectionId]);

  // Fetch folder file/subfolder counts automatically when opening 3-dots menu on a folder
  useEffect(() => {
    if (!openCardMenu || !onFetchFolderStats) {
      setFolderStatsLoadingId(null);
      return;
    }
    const targetItem = openCardMenu.item;
    if (!isFolder(targetItem.mimeType, targetItem.shortcutDetails)) {
      setFolderStatsLoadingId(null);
      return;
    }
    const effectiveId = getEffectiveDriveId(targetItem);
    const targets: SplitFolderMember[] =
      targetItem.splitTargets && targetItem.splitTargets.length > 1
        ? targetItem.splitTargets
        : [{ accountId: openCardMenu.accId, folderId: effectiveId }];

    let active = true;
    setFolderStatsLoadingId(effectiveId);
    void Promise.all(
      targets.map((t) => onFetchFolderStats(t.folderId, t.accountId || openCardMenu.accId))
    )
      .then((results) => {
        if (!active) return;
        const validResults = results.filter(
          (r): r is FolderStatsResponse => Boolean(r)
        );
        if (validResults.length === 0) return;
        const first = validResults[0];
        const combined: FolderStatsResponse =
          validResults.length === 1
            ? first
            : {
                ...first,
                fileCount: validResults.reduce((s, r) => s + (r.fileCount || 0), 0),
                folderCount: validResults.reduce((s, r) => s + (r.folderCount || 0), 0),
                totalBytes: validResults.reduce((s, r) => s + (r.totalBytes || 0), 0),
                truncated: validResults.some((r) => Boolean(r.truncated)),
              };
        setFolderStatsCache((prev) => ({ ...prev, [effectiveId]: combined }));
      })
      .finally(() => {
        if (active) {
          setFolderStatsLoadingId((prev) => (prev === effectiveId ? null : prev));
        }
      });
    return () => {
      active = false;
    };
  }, [openCardMenu, onFetchFolderStats]);

  const validAccounts = useMemo(
    () => accounts.filter((a) => a.folderId.trim().length > 0),
    [accounts]
  );

  // Total storage across all connected accounts (accounting for optional reserve buffer)
  const storageTotals = useMemo(() => {
    let used = 0;
    let buffer = 0;
    let limit = 0;
    for (const acc of validAccounts) {
      const info = storageMap[acc.id];
      const accLimit = info?.limitBytes ?? Math.round((acc.quotaLimitGb || 15) * GIB);
      const accUsed = info?.usedBytes ?? Math.round((acc.extraUsedGb || 0) * GIB);
      const accBuffer = info?.bufferBytes ?? Math.round((acc.bufferGb || 0) * GIB);
      limit += accLimit;
      used += accUsed;
      buffer += accBuffer;
    }
    const free = Math.max(0, limit - used - buffer);
    const pct = limit > 0 ? Math.min(100, Math.round(((used + buffer) / limit) * 100)) : 0;
    return { used, buffer, limit, free, pct };
  }, [validAccounts, storageMap]);

  const savedFolderMap = useMemo(
    () => new Map(savedFolders.map((f) => [f.id, f])),
    [savedFolders]
  );

  const starredIds = useMemo(() => new Set(starredFiles.map((f) => f.id)), [starredFiles]);

  const rootAccountFolders = useMemo<DriveFile[]>(() => {
    const resolveRootFolderName = (
      folderId: string,
      pathLabel: string | undefined,
      fallbackName: string
    ) => {
      const cleanPath = pathLabel?.replace(/^\//, '').trim();
      if (cleanPath) return cleanPath;
      const trimmedFallback = fallbackName.trim();
      const realSavedName = savedFolderMap.get(folderId)?.name?.trim();
      if (
        realSavedName &&
        (!trimmedFallback || /^(Konto\s+\d+|Folder)$/i.test(trimmedFallback))
      ) {
        return realSavedName;
      }
      return trimmedFallback || realSavedName || 'Folder';
    };

    const result: DriveFile[] = [];
    const seenIds = new Set<string>();
    for (const acc of validAccounts) {
      const mainId = extractFolderIdFromInput(acc.folderId) || acc.folderId.trim();
      if (mainId && !seenIds.has(mainId)) {
        seenIds.add(mainId);
        result.push({
          id: mainId,
          name: resolveRootFolderName(mainId, acc.pathLabel, acc.name),
          mimeType: 'application/vnd.google-apps.folder',
          sourceAccountId: acc.id,
          sourceAccountName: acc.name,
          sourceAccountEmail: acc.email,
        });
      }
      for (const lf of acc.additionalFolders || []) {
        const subId = extractFolderIdFromInput(lf.folderId) || lf.folderId.trim();
        if (subId && !seenIds.has(subId)) {
          seenIds.add(subId);
          result.push({
            id: subId,
            name: resolveRootFolderName(subId, undefined, lf.name || ''),
            mimeType: 'application/vnd.google-apps.folder',
            sourceAccountId: acc.id,
            sourceAccountName: acc.name,
            sourceAccountEmail: acc.email,
          });
        }
      }
    }
    return result;
  }, [validAccounts, savedFolderMap]);

  const currentCrumb = breadcrumbs[breadcrumbs.length - 1];

  const activeCollection = useMemo(() => {
    if (activeNav !== 'shared' || !activeCollectionId) return null;
    return sharedCollections.find((c) => c.id === activeCollectionId) || null;
  }, [activeNav, activeCollectionId, sharedCollections]);

  const isInsideCollection = activeNav === 'shared' && Boolean(activeCollection);

  const resolvedCollectionStack = useMemo(() => {
    if (!activeCollection || collectionSubfolderStack.length === 0) return [];
    const nextStack: SharedCollectionItem[] = [];
    let currentItems = activeCollection.items;
    for (const step of collectionSubfolderStack) {
      const found = currentItems.find((it) => it.id === step.id);
      if (!found) break;
      nextStack.push(found);
      currentItems = found.children || [];
    }
    return nextStack;
  }, [activeCollection, collectionSubfolderStack]);

  const currentCollectionFolder =
    resolvedCollectionStack.length > 0
      ? resolvedCollectionStack[resolvedCollectionStack.length - 1]
      : null;

  const activeCollectionDriveFiles = useMemo<DriveFile[]>(() => {
    if (!activeCollection) return [];
    const sourceItems = currentCollectionFolder
      ? currentCollectionFolder.children || []
      : activeCollection.items;
    return sourceItems.map((it) => ({
      id: it.id,
      name: it.name,
      mimeType: it.mimeType,
      size: it.size,
      modifiedTime: it.modifiedTime,
      thumbnailLink: it.thumbnailLink,
      webViewLink: it.webViewLink,
      sourceAccountId: it.sourceAccountId,
      sourceAccountName: it.sourceAccountName,
      sourceAccountEmail: it.sourceAccountEmail,
      shortcutDetails: it.shortcutDetails,
      ...(it.storageOrigin ? { storageOrigin: it.storageOrigin } : {}),
      sharedCollectionCode: activeCollection.code,
    }));
  }, [activeCollection, currentCollectionFolder]);

  const isSharedRoot = activeNav === 'shared' && !activeCollection && breadcrumbs.length === 0;
  const isStarredRoot = activeNav === 'saved' && breadcrumbs.length === 0;
  const isDriveRoot = activeNav === 'drive' && breadcrumbs.length === 0;

  const oauthMissingAccounts = useMemo(
    () => validAccounts.filter((acc) => Boolean(accountErrors[acc.id]?.needsOAuth)),
    [validAccounts, accountErrors]
  );

  const targetAccountIdForView =
    currentCrumb?.accountId ||
    (selectedAccountFilter !== 'all' ? selectedAccountFilter : '');
  const targetAccountError = targetAccountIdForView
    ? accountErrors[targetAccountIdForView]
    : undefined;

  const targetSplitOAuthAccount = useMemo(() => {
    if (!currentCrumb?.extraTargets?.length) return null;
    for (const t of currentCrumb.extraTargets) {
      if (t.accountId && accountErrors[t.accountId]?.needsOAuth) {
        return accounts.find((a) => a.id === t.accountId) || null;
      }
    }
    return null;
  }, [currentCrumb, accountErrors, accounts]);

  const selectedDriveAcc = useMemo(() => {
    if (targetAccountIdForView) {
      return accounts.find((a) => a.id === targetAccountIdForView) || null;
    }
    if (targetSplitOAuthAccount) return targetSplitOAuthAccount;
    if (oauthMissingAccounts.length > 0) return oauthMissingAccounts[0];
    return validAccounts[0] || null;
  }, [targetAccountIdForView, accounts, targetSplitOAuthAccount, oauthMissingAccounts, validAccounts]);

  const connectButtonAccountId = selectedDriveAcc?.id || undefined;
  const connectButtonEmail = selectedDriveAcc?.email || userEmail || '';

  const splitGroupByFolderId = useMemo(() => {
    const map = new Map<string, SplitFolderGroup>();
    for (const grp of splitFolders) {
      for (const member of grp.members || []) {
        if (member.folderId) {
          map.set(member.folderId, grp);
        }
      }
    }
    return map;
  }, [splitFolders]);

  const activeSourceFiles = useMemo(() => {
    let baseList: DriveFile[];
    if (isInsideCollection) return activeCollectionDriveFiles;
    if (isSharedRoot) baseList = sharedFiles;
    else if (isStarredRoot) baseList = starredFiles;
    else if (isDriveRoot) {
      if (searchQuery.trim()) {
        const seen = new Set(rootAccountFolders.map((f) => f.id));
        baseList = [...rootAccountFolders, ...files.filter((f) => !seen.has(f.id))];
      } else {
        baseList = rootAccountFolders;
      }
    } else {
      baseList = files;
    }

    const visibleBaseList = baseList.filter((item) => {
      if (isHiddenCollectionStorageFolder(item.name)) return false;
      if (hiddenItemIds?.has(item.id)) return false;
      if (hiddenItemIds && item.parents?.some((p) => hiddenItemIds.has(p))) return false;
      return true;
    });

    if (selectedAccountFilter !== 'all' && breadcrumbs.length === 0) {
      return visibleBaseList;
    }

    // Merge folder items that share a SplitFolderGroup so split folders appear as 1 folder
    const mergedFoldersByGroup = new Map<string, DriveFile>();
    const out: DriveFile[] = [];

    for (const item of visibleBaseList) {
      const folderItem = isFolder(item.mimeType, item.shortcutDetails);
      if (!folderItem) {
        out.push(item);
        continue;
      }
      const effId = getEffectiveDriveId(item);
      const grp = splitGroupByFolderId.get(effId);
      const existingSplitTargets = item.splitTargets || [];
      if (!grp && existingSplitTargets.length <= 1) {
        out.push(item);
        continue;
      }

      const mergeKey = grp ? `grp:${grp.id}` : `split:${existingSplitTargets.map((t) => t.folderId).sort().join(',')}`;
      const memberPool: SplitFolderMember[] = [];
      const seenMemberFolder = new Set<string>();
      const pushMember = (m: SplitFolderMember) => {
        if (!m.folderId || seenMemberFolder.has(m.folderId)) return;
        seenMemberFolder.add(m.folderId);
        memberPool.push(m);
      };
      for (const m of grp?.members || []) pushMember(m);
      for (const m of existingSplitTargets) pushMember(m);
      if (effId) {
        pushMember({
          accountId: item.sourceAccountId || '',
          folderId: effId,
          accountName: item.sourceAccountName,
          accountEmail: item.sourceAccountEmail,
        });
      }

      const existing = mergedFoldersByGroup.get(mergeKey);
      if (existing) {
        const prevTargets = existing.splitTargets || [];
        const combined = [...prevTargets];
        const prevIds = new Set(combined.map((t) => t.folderId));
        for (const m of memberPool) {
          if (!prevIds.has(m.folderId)) {
            prevIds.add(m.folderId);
            combined.push(m);
          }
        }
        existing.splitTargets = combined;
      } else {
        const mergedItem: DriveFile = {
          ...item,
          splitTargets: memberPool,
        };
        mergedFoldersByGroup.set(mergeKey, mergedItem);
        out.push(mergedItem);
      }
    }

    return out;
  }, [
    isInsideCollection,
    activeCollectionDriveFiles,
    isSharedRoot,
    isStarredRoot,
    isDriveRoot,
    sharedFiles,
    starredFiles,
    rootAccountFolders,
    files,
    hiddenItemIds,
    searchQuery,
    selectedAccountFilter,
    breadcrumbs.length,
    splitGroupByFolderId,
  ]);

  const filteredFiles = useMemo(() => {
    const queryLower = searchQuery.trim().toLowerCase();

    const list = activeSourceFiles.filter((item) => {
      if (selectedAccountFilter !== 'all' && breadcrumbs.length === 0 && !isSharedRoot) {
        const matchesAcc =
          item.sourceAccountId === selectedAccountFilter ||
          Boolean(item.splitTargets?.some((t) => t.accountId === selectedAccountFilter));
        if (!matchesAcc) return false;
      }
      if (queryLower && !item.name.toLowerCase().includes(queryLower)) {
        return false;
      }
      const effMime = getEffectiveMimeType(item.mimeType, item.shortcutDetails);
      const folder = isFolder(item.mimeType, item.shortcutDetails);
      if (activeNav === 'recent' && folder) {
        return false;
      }
      if (typeFilter === 'folders') return folder;
      if (typeFilter === 'images') {
        return isPreviewableImage(effMime, item.name) || effMime.startsWith('image/');
      }
      if (typeFilter === 'pdf') return effMime === 'application/pdf';
      if (typeFilter === 'docs') {
        return (
          effMime.includes('document') ||
          effMime.includes('spreadsheet') ||
          effMime.includes('presentation') ||
          effMime.includes('word') ||
          effMime.includes('excel')
        );
      }
      if (typeFilter === 'video') return effMime.startsWith('video/');
      return true;
    });

    const effectiveSort: SortKey = sortBy;

    return [...list].sort((a, b) => {
      const aFolder = isFolder(a.mimeType, a.shortcutDetails) ? 0 : 1;
      const bFolder = isFolder(b.mimeType, b.shortcutDetails) ? 0 : 1;
      if (aFolder !== bFolder && activeNav !== 'recent') return aFolder - bFolder;

      let cmp = 0;
      if (effectiveSort === 'modified') {
        cmp =
          new Date(a.modifiedTime || 0).getTime() - new Date(b.modifiedTime || 0).getTime();
      } else if (effectiveSort === 'size') {
        cmp = (Number(a.size) || 0) - (Number(b.size) || 0);
      } else if (effectiveSort === 'account') {
        const aAcc = (a.sourceAccountEmail || a.sourceAccountName || '').toLowerCase();
        const bAcc = (b.sourceAccountEmail || b.sourceAccountName || '').toLowerCase();
        cmp = aAcc.localeCompare(bAcc, 'pl', { sensitivity: 'base' });
        if (cmp === 0) {
          cmp = (a.name || '').localeCompare(b.name || '', 'pl', { sensitivity: 'base' });
        }
      } else if (effectiveSort === 'owner') {
        const aOwner = (
          a.owners?.[0]?.emailAddress ||
          a.owners?.[0]?.displayName ||
          a.sourceAccountEmail ||
          ''
        ).toLowerCase();
        const bOwner = (
          b.owners?.[0]?.emailAddress ||
          b.owners?.[0]?.displayName ||
          b.sourceAccountEmail ||
          ''
        ).toLowerCase();
        cmp = aOwner.localeCompare(bOwner, 'pl', { sensitivity: 'base' });
        if (cmp === 0) {
          cmp = (a.name || '').localeCompare(b.name || '', 'pl', { sensitivity: 'base' });
        }
      } else {
        cmp = (a.name || '').localeCompare(b.name || '', 'pl', { sensitivity: 'base' });
      }
      return sortAsc ? cmp : -cmp;
    });
  }, [
    activeSourceFiles,
    isSharedRoot,
    selectedAccountFilter,
    breadcrumbs.length,
    searchQuery,
    activeNav,
    typeFilter,
    sortBy,
    sortAsc,
  ]);

  const folderItems = useMemo(
    () => filteredFiles.filter((f) => isFolder(f.mimeType, f.shortcutDetails)),
    [filteredFiles]
  );
  const fileItems = useMemo(
    () => filteredFiles.filter((f) => !isFolder(f.mimeType, f.shortcutDetails)),
    [filteredFiles]
  );

  const showFullScreenOAuth = Boolean(
    filteredFiles.length === 0 &&
      !isSharedRoot &&
      !isStarredRoot &&
      !isInsideCollection &&
      activeNav !== 'storage' &&
      !(isDriveRoot && validAccounts.length > 0 && !searchQuery.trim() && selectedAccountFilter === 'all') &&
      (needsDriveOAuth ||
        Boolean(targetAccountError?.needsOAuth) ||
        (oauthMissingAccounts.length > 0 &&
          (!targetAccountIdForView || Boolean(targetAccountError?.needsOAuth))))
  );

  const effectiveError =
    error ||
    (filteredFiles.length === 0 && targetAccountError?.error && !targetAccountError?.needsOAuth
      ? targetAccountError.error
      : null);

  const visualOrderedItems = useMemo(
    () => (viewMode === 'grid' ? [...folderItems, ...fileItems] : filteredFiles),
    [viewMode, folderItems, fileItems, filteredFiles]
  );

  useEffect(() => {
    if (fileItems.some((f) => isHeicFile(getEffectiveMimeType(f.mimeType, f.shortcutDetails), f.name))) {
      prewarmHeicDecoder();
    }
  }, [fileItems]);

  const selectedItems = useMemo(
    () => filteredFiles.filter((f) => selectedIds.has(f.id)),
    [filteredFiles, selectedIds]
  );

  // Dock selection action pill bar just below top header whenever user scrolls down past Row 2
  useEffect(() => {
    if (selectedItems.length === 0 || activeNav === 'storage') {
      setStickySelectionDock((prev) => (prev.docked ? { ...prev, docked: false } : prev));
      return;
    }

    const updateDockPosition = () => {
      const sentinel = selectionSentinelRef.current;
      const sectionEl = sectionRef.current;
      if (!sentinel || !sectionEl) return;
      const headerEl = document.querySelector('header');
      const headerBottom = headerEl ? Math.round(headerEl.getBoundingClientRect().bottom) : 64;
      const sentinelRect = sentinel.getBoundingClientRect();
      const sectionRect = sectionEl.getBoundingClientRect();
      const shouldDock = sentinelRect.top < headerBottom + 6;
      const measuredLeft =
        sentinelRect.width > 0 ? Math.round(sentinelRect.left) : Math.round(sectionRect.left + 12);
      const measuredWidth =
        sentinelRect.width > 0
          ? Math.round(sentinelRect.width)
          : Math.round(sectionRect.width - 24);
      const left = Math.max(8, measuredLeft);
      const width = Math.max(240, Math.min(measuredWidth, window.innerWidth - 16));
      const top = Math.max(8, headerBottom + 6);

      setStickySelectionDock((prev) => {
        if (
          prev.docked === shouldDock &&
          Math.abs(prev.top - top) < 2 &&
          Math.abs(prev.left - left) < 2 &&
          Math.abs(prev.width - width) < 2
        ) {
          return prev;
        }
        return { docked: shouldDock, top, left, width };
      });
    };

    const rafId = window.requestAnimationFrame(updateDockPosition);
    updateDockPosition();
    window.addEventListener('scroll', updateDockPosition, { passive: true, capture: true });
    document.addEventListener('scroll', updateDockPosition, { passive: true, capture: true });
    window.addEventListener('resize', updateDockPosition, { passive: true });
    const headerEl = document.querySelector('header');
    const ro =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(updateDockPosition)
        : null;
    if (ro && sectionRef.current) ro.observe(sectionRef.current);
    if (ro && headerEl) ro.observe(headerEl);

    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('scroll', updateDockPosition, true);
      document.removeEventListener('scroll', updateDockPosition, true);
      window.removeEventListener('resize', updateDockPosition);
      ro?.disconnect();
    };
  }, [selectedItems.length, activeNav, breadcrumbs.length, draggingItemIds.size]);

  const processExternalDrop = (
    dataTransfer: DataTransfer | null | undefined,
    directFolder?: {
      id: string;
      name: string;
      accountId: string;
      splitTargets?: SplitFolderMember[];
    }
  ) => {
    const hintLabel = getDataTransferHintLabel(dataTransfer);
    onFolderPrepareProgress?.({
      active: true,
      label: hintLabel,
      message: 'Wczytywanie zawartości folderu...',
    });

    const batchPromise = extractUploadBatchFromDataTransfer(dataTransfer, (scannedCount) => {
      onFolderPrepareProgress?.({
        active: true,
        label: hintLabel,
        message:
          scannedCount > 0
            ? `Wczytywanie zawartości (${scannedCount} plików)...`
            : 'Skanowanie folderu...',
      });
    });

    void batchPromise
      .then((batch) => {
        if (batch.files.length > 0 || batch.emptyFolders.length > 0) {
          if (!directFolder) {
            onFolderPrepareProgress?.({ active: false });
          }
          onRequestUpload(batch, directFolder);
        } else {
          onFolderPrepareProgress?.({ active: false });
        }
      })
      .catch(() => {
        onFolderPrepareProgress?.({ active: false });
      });
  };

  const handleSelectItem = (e: React.MouseEvent, item: DriveFile) => {
    e.stopPropagation();
    setOpenCardMenu(null);
    setSelectionMenuOpen(false);
    setSelectionTransferMenu(null);

    if (e.shiftKey) {
      window.getSelection()?.removeAllRanges();
      const orderedIds = visualOrderedItems.map((f) => f.id);
      const targetIdx = orderedIds.indexOf(item.id);
      let anchorId = selectionAnchorIdRef.current;
      if (!anchorId || !orderedIds.includes(anchorId)) {
        anchorId = orderedIds.find((id) => selectedIds.has(id)) ?? null;
      }
      const anchorIdx = anchorId ? orderedIds.indexOf(anchorId) : -1;

      if (anchorIdx !== -1 && targetIdx !== -1) {
        const start = Math.min(anchorIdx, targetIdx);
        const end = Math.max(anchorIdx, targetIdx);
        const rangeIds = orderedIds.slice(start, end + 1);
        if (!selectionAnchorIdRef.current) {
          selectionAnchorIdRef.current = anchorId;
        }
        if (e.ctrlKey || e.metaKey) {
          setSelectedIds((prev) => {
            const next = new Set(prev);
            for (const id of rangeIds) next.add(id);
            return next;
          });
        } else {
          setSelectedIds(new Set(rangeIds));
        }
        return;
      }
    }

    if (e.ctrlKey || e.metaKey) {
      selectionAnchorIdRef.current = item.id;
      setSelectedIds((prev) => {
        const next = new Set(prev);
        if (next.has(item.id)) next.delete(item.id);
        else next.add(item.id);
        return next;
      });
    } else {
      selectionAnchorIdRef.current = item.id;
      setSelectedIds(new Set([item.id]));
    }
  };

  const handleOpenItem = (e: React.MouseEvent, item: DriveFile) => {
    e.stopPropagation();
    setOpenCardMenu(null);
    if (isFolder(item.mimeType, item.shortcutDetails)) {
      if (isInsideCollection && activeCollection) {
        const list = currentCollectionFolder
          ? currentCollectionFolder.children || []
          : activeCollection.items;
        const matched = list.find((c) => c.id === item.id);
        if (matched) {
          setCollectionSubfolderStack((prev) => [...prev, matched]);
          return;
        }
      }
      onNavigateFolder(item);
    } else {
      onPreviewItem(item, filteredFiles);
    }
  };

  const triggerSingleItemDownload = (item: DriveFile) => {
    if (item.sharedCollectionCode) {
      void fetchPublicSharedFileBlob(item.sharedCollectionCode, item).then((blob) => {
        if (blob) {
          saveBlobOnDevice(blob, item.name);
        } else {
          onCopyText?.('', `Nie udało się pobrać pliku „${item.name}”.`);
        }
      });
      return;
    }

    void downloadAuthorizedFile(
      `/api/drive/preview/${encodeURIComponent(item.id)}?download=1`,
      item.name
    );
  };

  const triggerNonZipCollectionDownload = (
    col: SharedCollection,
    nodes: SharedCollectionItem[],
    title?: string
  ) => {
    const normCode = normalizeShareCode(col.code);
    const leafFiles = flattenCollectionNodes(nodes);
    if (leafFiles.length === 0) {
      onCopyText?.('', 'Brak plików do pobrania w wybranym folderze.');
      return;
    }
    if (leafFiles.length === 1) {
      const only = leafFiles[0];
      triggerSingleItemDownload({
        id: only.id,
        name: only.name,
        mimeType: only.mimeType,
        size: only.size,
        sourceAccountId: only.sourceAccountId,
        shortcutDetails: only.shortcutDetails,
        ...(only.storageOrigin ? { storageOrigin: only.storageOrigin } : {}),
        sharedCollectionCode: col.code,
      });
      return;
    }
    const targets: NonZipDownloadTarget[] = leafFiles.map((file) => {
      const mimeType = getEffectiveMimeType(file.mimeType, file.shortcutDetails);
      return {
        id: file.id,
        name: file.name,
        size: file.size,
        mimeType,
        loadBlob: () => fetchPublicSharedFileBlob(normCode, file),
      };
    });
    setNonZipBatch({
      title: title || col.name,
      items: targets,
    });
  };

  const triggerNonZipSelectedDownload = (targetItems: DriveFile[], title?: string) => {
    if (targetItems.length === 0) return;

    if (isInsideCollection && activeCollection) {
      const matchedNodes: SharedCollectionItem[] = [];
      for (const it of targetItems) {
        const hit = findCollectionNodeById(activeCollection.items, it.id);
        if (hit) {
          matchedNodes.push(hit);
        } else {
          matchedNodes.push({
            id: it.id,
            name: it.name,
            mimeType: it.mimeType,
            size: it.size,
            sourceAccountId: it.sourceAccountId,
            shortcutDetails: it.shortcutDetails,
            storageOrigin: it.storageOrigin,
            addedAt: Date.now(),
          });
        }
      }
      triggerNonZipCollectionDownload(activeCollection, matchedNodes, title);
      return;
    }

    const leafFiles = targetItems.filter((f) => !isFolder(f.mimeType, f.shortcutDetails));
    if (leafFiles.length === 0) {
      return;
    }
    if (leafFiles.length === 1) {
      triggerSingleItemDownload(leafFiles[0]);
      return;
    }
    const targets: NonZipDownloadTarget[] = leafFiles.map((file) => {
      const mimeType = getEffectiveMimeType(file.mimeType, file.shortcutDetails);
      const colCode = file.sharedCollectionCode ? normalizeShareCode(file.sharedCollectionCode) : '';
      return {
        id: file.id,
        name: file.name,
        size: file.size,
        mimeType,
        loadBlob: colCode
          ? () => fetchPublicSharedFileBlob(colCode, file)
          : async () => {
              const res = await authorizedFetch(
                `/api/drive/preview/${encodeURIComponent(file.id)}?download=1`
              );
              return res.ok ? await res.blob() : null;
            },
      };
    });
    setNonZipBatch({
      title: title || 'Pobieranie plików bez ZIP',
      items: targets,
    });
  };

  const handleDownloadSelected = () => {
    if (selectedItems.length === 0) return;
    if (
      selectedItems.length === 1 &&
      !isFolder(selectedItems[0].mimeType, selectedItems[0].shortcutDetails)
    ) {
      triggerSingleItemDownload(selectedItems[0]);
      return;
    }
    if (onDownloadZipItems) {
      onDownloadZipItems(selectedItems, formatDualDriveZipName());
      return;
    }
    triggerNonZipSelectedDownload(selectedItems);
  };

  const handleDeleteSelected = () => {
    if (selectedItems.length === 0) return;
    if (selectedItems.length === 1) {
      onDeleteItem(selectedItems[0]);
    } else if (onBatchDeleteItems) {
      onBatchDeleteItems(selectedItems);
      setSelectedIds(new Set());
    } else {
      onDeleteItem(selectedItems[0]);
    }
  };

  const handleCopySelectedLink = () => {
    if (selectedItems.length === 0) return;
    if (onCopyLink) {
      onCopyLink(selectedItems);
    } else {
      const links = selectedItems
        .map((f) => f.webViewLink || `https://drive.google.com/file/d/${f.id}/view`)
        .join('\n');
      void navigator.clipboard?.writeText(links);
    }
  };

  useEffect(() => {
    if (selectedItems.length === 0) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable) {
        return;
      }
      if (e.key === 'Escape') {
        setSelectedIds(new Set());
        selectionAnchorIdRef.current = null;
        setSelectionMenuOpen(false);
        setSelectionTransferMenu(null);
      } else if (e.key === 'Delete') {
        e.preventDefault();
        if (selectedItems.length === 1) {
          onDeleteItem(selectedItems[0]);
        } else if (onBatchDeleteItems) {
          onBatchDeleteItems(selectedItems);
          setSelectedIds(new Set());
        } else {
          onDeleteItem(selectedItems[0]);
        }
      } else if ((e.ctrlKey || e.metaKey) && e.altKey && e.key.toLowerCase() === 'e') {
        if (selectedItems.length === 1) {
          e.preventDefault();
          onRenameItem(selectedItems[0]);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedItems, onDeleteItem, onBatchDeleteItems, onRenameItem]);

  const triggerFilePicker = (directFolder?: {
    id: string;
    name: string;
    accountId: string;
    splitTargets?: SplitFolderMember[];
  }) => {
    if (!isInsideCollection && (!serviceConfigured || validAccounts.length === 0)) {
      onOpenSetupModal();
      return;
    }
    directUploadFolderRef.current = isInsideCollection ? null : directFolder || null;
    if (!directFolder || isInsideCollection) {
      directUploadCollectionRef.current =
        isInsideCollection && activeCollection ? activeCollection.id : null;
      directUploadCollectionSubfolderRef.current =
        isInsideCollection && activeCollection
          ? directFolder?.id || currentCollectionFolder?.id || null
          : null;
    }
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
      fileInputRef.current.click();
    }
    setNewMenuOpen(false);
    setFabMenuOpen(false);
    onCloseMobileSidebar();
  };

  const triggerFolderPicker = (directFolder?: {
    id: string;
    name: string;
    accountId: string;
    splitTargets?: SplitFolderMember[];
  }) => {
    if (!isInsideCollection && (!serviceConfigured || validAccounts.length === 0)) {
      onOpenSetupModal();
      return;
    }
    directUploadFolderRef.current = isInsideCollection ? null : directFolder || null;
    if (!directFolder || isInsideCollection) {
      directUploadCollectionRef.current =
        isInsideCollection && activeCollection ? activeCollection.id : null;
      directUploadCollectionSubfolderRef.current =
        isInsideCollection && activeCollection
          ? directFolder?.id || currentCollectionFolder?.id || null
          : null;
    }
    if (folderInputRef.current) {
      folderInputRef.current.value = '';
      folderInputRef.current.click();
    }
    setNewMenuOpen(false);
    setFabMenuOpen(false);
    onCloseMobileSidebar();
  };

  const cancelDragHoverNav = (onlyIfKey?: string) => {
    if (onlyIfKey && hoverNavTargetKeyRef.current !== onlyIfKey) return;
    if (hoverNavTimerRef.current !== null) {
      window.clearTimeout(hoverNavTimerRef.current);
      hoverNavTimerRef.current = null;
    }
    if (hoverNavTargetKeyRef.current !== null) {
      hoverNavTargetKeyRef.current = null;
      setHoverNavTargetKey(null);
    }
  };

  const scheduleDragHoverNav = (key: string, delayMs: number, action: () => void) => {
    if (hoverNavTargetKeyRef.current === key) return;
    cancelDragHoverNav();
    hoverNavTargetKeyRef.current = key;
    setHoverNavTargetKey(key);
    hoverNavTimerRef.current = window.setTimeout(() => {
      hoverNavTimerRef.current = null;
      hoverNavTargetKeyRef.current = null;
      setHoverNavTargetKey(null);
      action();
    }, delayMs);
  };

  const openFolderDuringDrag = (folder: DriveFile) => {
    if (isInsideCollection && activeCollection) {
      const list = currentCollectionFolder
        ? currentCollectionFolder.children || []
        : activeCollection.items;
      const matched = list.find((c) => c.id === folder.id);
      if (matched) {
        setCollectionSubfolderStack((prev) => [...prev, matched]);
        return;
      }
    }
    onNavigateFolder(folder);
  };

  const isInternalDragActive = (e?: React.DragEvent): boolean => {
    if (draggingItemsRef.current.length > 0) return true;
    if (e?.dataTransfer?.types) {
      return Array.from(e.dataTransfer.types).includes('application/x-dualdrive-items');
    }
    return false;
  };

  const canDropInternalIntoFolder = (targetFolderId: string, isCopyMode = false): boolean => {
    const dragged = draggingItemsRef.current;
    if (dragged.length === 0) return false;
    if (dragged.some((item) => item.id === targetFolderId || getEffectiveDriveId(item) === targetFolderId)) {
      return false;
    }
    if (!isCopyMode && currentCrumb && currentCrumb.id === targetFolderId) {
      return false;
    }
    return true;
  };

  const startInternalDrag = (e: React.DragEvent, item: DriveFile) => {
    const draggedList =
      selectedIds.has(item.id) && selectedItems.length > 0 ? selectedItems : [item];
    cancelDragHoverNav();
    draggingItemsRef.current = draggedList;
    setDraggingItemIds(new Set(draggedList.map((f) => f.id)));
    e.dataTransfer.effectAllowed = 'copyMove';
    e.dataTransfer.setData(
      'application/x-dualdrive-items',
      JSON.stringify(draggedList.map((f) => f.id))
    );
    e.dataTransfer.setData('text/plain', draggedList.map((f) => f.name).join(', '));
  };

  const endInternalDrag = () => {
    cancelDragHoverNav();
    draggingItemsRef.current = [];
    setDraggingItemIds(new Set());
    setDragTargetFolder(null);
    setDragTargetAccountId(null);
    setDragTargetBreadcrumbIdx(null);
    setIsDraggingOver(false);
    dragCounterRef.current = 0;
  };

  // Ensure drag state ends cleanly even if spring-loaded navigation unmounted the original source node
  useEffect(() => {
    if (draggingItemIds.size === 0) return;
    const handleWindowDragEnd = () => {
      endInternalDrag();
    };
    const handleWindowDrop = () => {
      if (draggingItemsRef.current.length > 0) {
        endInternalDrag();
      }
    };
    const handleWindowMouseMove = (ev: MouseEvent) => {
      if (ev.buttons === 0 && draggingItemsRef.current.length > 0) {
        endInternalDrag();
      }
    };
    const handleWindowKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && draggingItemsRef.current.length > 0) {
        endInternalDrag();
      }
    };
    window.addEventListener('dragend', handleWindowDragEnd);
    window.addEventListener('drop', handleWindowDrop);
    window.addEventListener('mousemove', handleWindowMouseMove);
    window.addEventListener('keydown', handleWindowKeyDown);
    return () => {
      window.removeEventListener('dragend', handleWindowDragEnd);
      window.removeEventListener('drop', handleWindowDrop);
      window.removeEventListener('mousemove', handleWindowMouseMove);
      window.removeEventListener('keydown', handleWindowKeyDown);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draggingItemIds.size]);

  useEffect(() => {
    return () => {
      if (hoverNavTimerRef.current !== null) {
        window.clearTimeout(hoverNavTimerRef.current);
      }
    };
  }, []);

  const handleDropInternalOntoFolder = (
    folderId: string,
    folderName: string,
    accountId: string,
    mode: 'copy' | 'move' = 'move'
  ) => {
    const items = draggingItemsRef.current;
    endInternalDrag();
    if (items.length === 0) return;
    if (items.some((f) => f.id === folderId || getEffectiveDriveId(f) === folderId)) return;
    onMoveItemsToFolder?.(items, {
      folderId,
      folderName,
      accountId,
      mode,
    });
    setSelectedIds(new Set());
  };

  const handleDropInternalOntoAccount = (
    targetAcc: DriveAccountConfig,
    mode: 'copy' | 'move' = 'move'
  ) => {
    const items = draggingItemsRef.current;
    endInternalDrag();
    if (items.length === 0 || !targetAcc.folderId) return;
    onTransferItems?.(items, targetAcc.id, mode);
    setSelectedIds(new Set());
  };

  const handleDropInternalOntoCollection = (collection: SharedCollection) => {
    const items = draggingItemsRef.current;
    endInternalDrag();
    if (items.length === 0) return;
    onAddItemsToSharedCollection?.(items, collection.id);
    setSelectedIds(new Set());
  };

  const navItemClass = (isActive: boolean) =>
    `flex w-full items-center gap-3 rounded-full px-3.5 py-2 text-[14px] transition-colors ${
      isActive
        ? 'bg-[#C2E7FF] font-medium text-[#001D35]'
        : 'font-normal text-[#1F1F1F] hover:bg-[#E9EEF6]'
    }`;

  const sidebarContent = (
    <div className="flex min-h-full flex-col justify-between px-3 pb-4 pt-1 select-none">
      <div>
        {/* + Nowy elevated Google Drive button */}
        <div
          className="relative mb-4"
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            onClick={() => setNewMenuOpen((prev) => !prev)}
            className="inline-flex items-center gap-3 rounded-2xl bg-white px-5 py-3.5 text-[14px] font-medium text-[#1F1F1F] shadow-[0_1px_2px_0_rgba(60,64,67,0.3),0_1px_3px_1px_rgba(60,64,67,0.15)] transition-all hover:bg-[#EDF2FA] hover:shadow-[0_1px_3px_0_rgba(60,64,67,0.3),0_4px_8px_3px_rgba(60,64,67,0.15)]"
          >
            <Plus className="h-5 w-5 text-[#1F1F1F]" />
            <span>Nowy</span>
          </button>

          {newMenuOpen && (
            <div className="absolute left-0 top-full z-40 mt-2 w-60 rounded-lg border border-[#E1E3E1] bg-white py-2 text-[14px] text-[#1F1F1F] shadow-[0_4px_12px_rgba(60,64,67,0.22)]">
              <button
                type="button"
                onClick={() => triggerFilePicker()}
                className="flex w-full items-center gap-3 px-4 py-2.5 text-left hover:bg-[#F0F4F9]"
              >
                <Upload className="h-4 w-4 text-[#444746]" />
                <span>Prześlij plik</span>
              </button>
              <button
                type="button"
                onClick={() => triggerFolderPicker()}
                className="flex w-full items-center gap-3 px-4 py-2.5 text-left hover:bg-[#F0F4F9]"
              >
                <FolderInput className="h-4 w-4 text-[#444746]" />
                <span>Prześlij folder</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setNewMenuOpen(false);
                  onCloseMobileSidebar();
                  if (!serviceConfigured || validAccounts.length === 0) {
                    onOpenSetupModal();
                  } else {
                    onRequestCreateFolder();
                  }
                }}
                className="flex w-full items-center gap-3 px-4 py-2.5 text-left hover:bg-[#F0F4F9]"
              >
                <FolderPlus className="h-4 w-4 text-[#444746]" />
                <span>Nowy folder</span>
              </button>
              {onCreateSharedCollection && (
                <>
                  <div className="my-1 border-t border-[#E1E3E1]" />
                  <button
                    type="button"
                    onClick={() => {
                      setNewMenuOpen(false);
                      onCloseMobileSidebar();
                      onCreateSharedCollection();
                    }}
                    className="flex w-full items-center gap-3 px-4 py-2.5 text-left hover:bg-[#EDF2FA]"
                  >
                    <FolderHeart className="h-4 w-4 text-[#0B57D0]" />
                    <span className="font-medium text-[#0B57D0]">Nowy folder z kodem</span>
                  </button>
                </>
              )}
            </div>
          )}
        </div>

        {/* Google Drive Sidebar Navigation */}
        <nav className="space-y-0.5">
          <button
            type="button"
            onClick={() => {
              onChangeNav('home');
              onSelectAccountFilter('all');
              onCloseMobileSidebar();
            }}
            className={navItemClass(activeNav === 'home')}
          >
            <HardDrive className="h-[18px] w-[18px] shrink-0 text-[#444746]" />
            <span className="truncate">Strona główna</span>
          </button>

          <button
            type="button"
            onClick={() => {
              onChangeNav('drive');
              onSelectAccountFilter('all');
              onCloseMobileSidebar();
            }}
            className={navItemClass(activeNav === 'drive')}
          >
            <HardDrive className="h-[18px] w-[18px] shrink-0 text-[#444746]" />
            <span className="truncate">Mój dysk</span>
          </button>

          <div className="my-2.5" />

          <button
            type="button"
            onClick={() => {
              onChangeNav('shared');
              onSelectCollection?.(null);
              onCloseMobileSidebar();
            }}
            className={navItemClass(activeNav === 'shared' && !activeCollectionId)}
          >
            <Users className="h-[18px] w-[18px] shrink-0 text-[#444746]" />
            <span className="truncate">Udostępnione</span>
          </button>

          <button
            type="button"
            onClick={() => {
              onChangeNav('recent');
              onCloseMobileSidebar();
            }}
            className={navItemClass(activeNav === 'recent')}
          >
            <Clock className="h-[18px] w-[18px] shrink-0 text-[#444746]" />
            <span className="truncate">Ostatnie</span>
          </button>

          <button
            type="button"
            onClick={() => {
              onChangeNav('saved');
              onCloseMobileSidebar();
            }}
            className={navItemClass(activeNav === 'saved')}
          >
            <Star className="h-[18px] w-[18px] shrink-0 text-[#444746]" />
            <span className="flex-1 truncate text-left">Oznaczone gwiazdką</span>
            {starredFiles.length > 0 && (
              <span className="text-[11px] font-medium tabular-nums text-[#5F6368]">
                {starredFiles.length}
              </span>
            )}
          </button>
        </nav>

        {/* Drive Account Drop Targets & Quick Switcher */}
        {validAccounts.length > 0 && (
          <div className="mt-4 border-t border-[#E1E3E1] pt-3">
            <p className="mb-1.5 px-3.5 text-[11px] font-semibold uppercase tracking-wider text-[#5F6368]">
              {draggingItemIds.size > 0 ? 'Upuść, aby przenieść na dysk' : 'Dyski'}
            </p>
            <div className="space-y-0.5">
              {validAccounts.map((acc) => {
                const isAccDropTarget = dragTargetAccountId === acc.id;
                const info = storageMap[acc.id];
                const isSelectedAcc =
                  activeNav === 'drive' &&
                  selectedAccountFilter === acc.id &&
                  breadcrumbs.length === 0;
                return (
                  <button
                    key={acc.id}
                    type="button"
                    onClick={() => {
                      onChangeNav('drive');
                      onSelectAccountFilter(acc.id);
                      onCloseMobileSidebar();
                    }}
                    onDragOver={(e) => {
                      if (!isInternalDragActive(e)) return;
                      e.preventDefault();
                      e.stopPropagation();
                      e.dataTransfer.dropEffect = e.altKey ? 'copy' : 'move';
                      if (dragTargetAccountId !== acc.id) {
                        setDragTargetAccountId(acc.id);
                      }
                      scheduleDragHoverNav(`acc-nav-${acc.id}`, 650, () => {
                        setDragTargetAccountId(null);
                        onChangeNav('drive');
                        onSelectAccountFilter(acc.id);
                      });
                    }}
                    onDragLeave={(e) => {
                      e.stopPropagation();
                      if (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) {
                        return;
                      }
                      if (dragTargetAccountId === acc.id) {
                        setDragTargetAccountId(null);
                      }
                      cancelDragHoverNav(`acc-nav-${acc.id}`);
                    }}
                    onDrop={(e) => {
                      if (!isInternalDragActive(e)) return;
                      e.preventDefault();
                      e.stopPropagation();
                      cancelDragHoverNav();
                      handleDropInternalOntoAccount(acc, e.altKey ? 'copy' : 'move');
                    }}
                    title={acc.email ? `${acc.name} (${acc.email})` : acc.name}
                    className={`flex w-full items-center justify-between gap-2 rounded-full px-3.5 py-1.5 text-[13px] transition-colors ${
                      isAccDropTarget
                        ? 'bg-[#D3E3FD] font-medium text-[#001D35] ring-2 ring-[#0B57D0]'
                        : isSelectedAcc
                        ? 'bg-[#C2E7FF] font-medium text-[#001D35]'
                        : 'text-[#1F1F1F] hover:bg-[#E9EEF6]'
                    }`}
                  >
                    <span className="flex min-w-0 items-center gap-2.5">
                      <HardDrive className="h-4 w-4 shrink-0 text-[#444746]" />
                      <span className="truncate">{acc.email || acc.name}</span>
                    </span>
                    {info && !info.loading && (
                      <span className="shrink-0 font-mono text-[10px] text-[#188038]">
                        {formatBytes(info.freeBytes)}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Bottom Storage & Connected Accounts Section */}
      <div className="mt-8 pt-3">
        <button
          type="button"
          onClick={() => {
            onChangeNav('storage');
            onCloseMobileSidebar();
          }}
          className={navItemClass(activeNav === 'storage')}
        >
          <Cloud className="h-[18px] w-[18px] shrink-0 text-[#444746]" />
          <span className="truncate">Miejsce na dane</span>
        </button>

        {/* Storage Quota Section (exact Google Drive style) */}
        <div className="mt-2 px-3.5">
          <div className="h-1 w-full overflow-hidden rounded-full bg-[#E1E3E1]">
            <div
              className={`h-full rounded-full transition-all ${
                storageTotals.pct > 90
                  ? 'bg-[#D93025]'
                  : storageTotals.pct > 75
                  ? 'bg-[#F29900]'
                  : 'bg-[#0B57D0]'
              }`}
              style={{ width: `${storageTotals.pct}%` }}
            />
          </div>

          <p className="mt-2 text-[13px] leading-snug text-[#444746]">
            wykorzystano {formatBytes(storageTotals.used)} z{' '}
            {formatBytes(storageTotals.limit)}
          </p>
          {storageTotals.buffer > 0 && (
            <p className="mt-0.5 text-[11px] leading-snug text-[#5F6368]">
              Bufor: {formatBytes(storageTotals.buffer)} · Wolne: {formatBytes(storageTotals.free)}
            </p>
          )}
        </div>

        {/* Bottom quick status pill */}
        {validAccounts.length > 0 && (
          <div className="mt-3 px-3.5">
            <button
              type="button"
              onClick={onRefreshStorage}
              disabled={storageLoading}
              className="flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-[12px] text-[#444746] hover:bg-[#E9EEF6]"
              title="Przelicz wolne miejsce na kontach"
            >
              <span>Połączone konta ({validAccounts.length})</span>
              <RefreshCw className={`h-3.5 w-3.5 ${storageLoading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        )}

        <div className="mt-3 px-3.5">
          <PWAInstallButton />
        </div>
      </div>
    </div>
  );

  const rootTitle =
    activeNav === 'recent'
      ? 'Ostatnie'
      : activeNav === 'saved'
      ? 'Oznaczone gwiazdką'
      : activeNav === 'shared'
      ? 'Udostępnione'
      : activeNav === 'storage'
      ? 'Miejsce na dane'
      : activeNav === 'home'
      ? 'Strona główna'
      : selectedAccountFilter !== 'all'
      ? validAccounts.find((a) => a.id === selectedAccountFilter)?.email ||
        validAccounts.find((a) => a.id === selectedAccountFilter)?.name ||
        'Mój dysk'
      : 'Mój dysk';

  return (
    <div className="flex flex-1 min-h-0 bg-[#F8FAFD] px-2 pb-3 sm:px-0 sm:pr-4">
      {/* Hidden file picker */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => {
          const picked = e.target.files ? Array.from(e.target.files) : [];
          e.target.value = '';
          if (picked.length > 0) {
            const direct = directUploadFolderRef.current;
            const targetColId = directUploadCollectionRef.current;
            const targetSubfolderId = directUploadCollectionSubfolderRef.current;
            directUploadFolderRef.current = null;
            directUploadCollectionRef.current = null;
            directUploadCollectionSubfolderRef.current = null;
            const batch = extractUploadBatchFromFiles(picked);
            if (targetColId && onUploadToSharedCollection) {
              onUploadToSharedCollection(targetColId, batch, targetSubfolderId);
            } else {
              onRequestUpload(batch, direct || undefined);
            }
          }
        }}
      />

      {/* Hidden folder picker */}
      <input
        ref={folderInputRef}
        type="file"
        multiple
        {...({
          webkitdirectory: '',
          directory: '',
        } as React.InputHTMLAttributes<HTMLInputElement>)}
        className="hidden"
        onChange={(e) => {
          const picked = e.target.files ? Array.from(e.target.files) : [];
          e.target.value = '';
          if (picked.length > 0) {
            const direct = directUploadFolderRef.current;
            const targetColId = directUploadCollectionRef.current;
            const targetSubfolderId = directUploadCollectionSubfolderRef.current;
            directUploadFolderRef.current = null;
            directUploadCollectionRef.current = null;
            directUploadCollectionSubfolderRef.current = null;
            const firstPath =
              (picked[0] as File & { webkitRelativePath?: string }).webkitRelativePath || '';
            const folderHint = firstPath.split('/')[0] || 'Wczytywanie folderu...';
            onFolderPrepareProgress?.({
              active: true,
              label: folderHint,
              message: `Wczytywanie zawartości (${picked.length} plików)...`,
            });
            setTimeout(() => {
              const batch = extractUploadBatchFromFiles(picked);
              if (!direct) {
                onFolderPrepareProgress?.({ active: false });
              }
              if (targetColId && onUploadToSharedCollection) {
                onUploadToSharedCollection(targetColId, batch, targetSubfolderId);
              } else {
                onRequestUpload(batch, direct || undefined);
              }
            }, 0);
          }
        }}
      />

      {/* Desktop Left Sidebar */}
      <aside className="hidden w-64 shrink-0 bg-[#F8FAFD] md:sticky md:top-16 md:block md:h-[calc(100dvh-4.25rem)] md:overflow-y-auto">
        {sidebarContent}
      </aside>

      {/* Mobile Sidebar Drawer (respects iPhone notch & home indicator safe areas) */}
      {mobileSidebarOpen && (
        <div className="fixed inset-0 z-50 flex md:hidden">
          <div className="fixed inset-0 bg-black/40" onClick={onCloseMobileSidebar} />
          <aside className="relative z-10 flex h-full w-72 max-w-[85vw] flex-col overflow-y-auto bg-[#F8FAFD] pt-[max(0.75rem,env(safe-area-inset-top))] pb-[max(1rem,env(safe-area-inset-bottom))] pl-[env(safe-area-inset-left)] shadow-2xl">
            <div className="mb-2 flex items-center justify-between px-4">
              <span className="text-[18px] font-medium text-[#444746]">Dysk</span>
              <button
                type="button"
                onClick={onCloseMobileSidebar}
                aria-label="Zamknij menu"
                className="flex h-10 w-10 items-center justify-center rounded-full text-[#444746] hover:bg-[#E9EEF6]"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="flex-1 min-h-0">{sidebarContent}</div>
          </aside>
        </div>
      )}

      {/* Main White Workspace Card (#FFFFFF rounded-2xl) */}
      <section
        ref={sectionRef}
        onDragEnter={(e) => {
          e.preventDefault();
          if (isInternalDragActive(e)) return;
          dragCounterRef.current += 1;
          if (isInsideCollection || (serviceConfigured && validAccounts.length > 0)) {
            setIsDraggingOver(true);
          }
        }}
        onDragOver={(e) => {
          e.preventDefault();
          if (isInternalDragActive(e)) {
            e.dataTransfer.dropEffect = e.altKey ? 'copy' : 'move';
            return;
          }
          e.dataTransfer.dropEffect = 'copy';
          if (
            (isInsideCollection || (serviceConfigured && validAccounts.length > 0)) &&
            !isDraggingOver
          ) {
            setIsDraggingOver(true);
          }
        }}
        onDragLeave={(e) => {
          e.preventDefault();
          if (isInternalDragActive(e)) return;
          dragCounterRef.current = Math.max(0, dragCounterRef.current - 1);
          if (dragCounterRef.current === 0) {
            setIsDraggingOver(false);
            setDragTargetFolder(null);
          }
        }}
        onDrop={(e) => {
          e.preventDefault();
          if (isInternalDragActive(e)) {
            cancelDragHoverNav();
            if (isInsideCollection && activeCollection) {
              handleDropInternalOntoCollection(activeCollection);
              return;
            }
            const dropMode: 'copy' | 'move' = e.altKey ? 'copy' : 'move';
            if (currentCrumb) {
              const dragged = draggingItemsRef.current;
              const canDropHere = dragged.some(
                (item) =>
                  item.id !== currentCrumb.id &&
                  getEffectiveDriveId(item) !== currentCrumb.id &&
                  (dropMode === 'copy' || !item.parents?.includes(currentCrumb.id))
              );
              if (canDropHere) {
                handleDropInternalOntoFolder(
                  currentCrumb.id,
                  currentCrumb.name,
                  currentCrumb.accountId,
                  dropMode
                );
                return;
              }
            } else if (
              activeNav === 'drive' &&
              selectedAccountFilter !== 'all' &&
              breadcrumbs.length === 0
            ) {
              const rootAcc = validAccounts.find((a) => a.id === selectedAccountFilter);
              if (rootAcc?.folderId) {
                handleDropInternalOntoFolder(
                  rootAcc.folderId,
                  rootAcc.email || rootAcc.name,
                  rootAcc.id,
                  dropMode
                );
                return;
              }
            }
            endInternalDrag();
            return;
          }
          dragCounterRef.current = 0;
          setIsDraggingOver(false);
          const target = dragTargetFolder;
          setDragTargetFolder(null);
          if (isInsideCollection && activeCollection && onUploadToSharedCollection && !target) {
            const hintLabel = getDataTransferHintLabel(e.dataTransfer);
            onFolderPrepareProgress?.({
              active: true,
              label: hintLabel,
              message: 'Wczytywanie zawartości do folderu z kodem...',
            });
            void extractUploadBatchFromDataTransfer(e.dataTransfer)
              .then((batch) => {
                onFolderPrepareProgress?.({ active: false });
                if (batch.files.length > 0 || batch.emptyFolders.length > 0) {
                  onUploadToSharedCollection(
                    activeCollection.id,
                    batch,
                    currentCollectionFolder?.id || null
                  );
                }
              })
              .catch(() => {
                onFolderPrepareProgress?.({ active: false });
              });
            return;
          }
          if (!serviceConfigured || validAccounts.length === 0) return;
          processExternalDrop(e.dataTransfer, target || undefined);
        }}
        className={`relative flex min-w-0 flex-1 flex-col overflow-x-clip rounded-2xl bg-white transition-all ${
          isDraggingOver ? 'ring-2 ring-[#0B57D0]' : ''
        }`}
      >
        {/* Drag-and-drop overlay */}
        {isDraggingOver && !dragTargetFolder && draggingItemIds.size === 0 && (
          <div className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center rounded-2xl bg-[#E8F0FE]/90">
            <div className="rounded-2xl border-2 border-dashed border-[#0B57D0] bg-white px-8 py-6 text-center shadow-lg">
              <Upload className="mx-auto h-8 w-8 text-[#0B57D0]" />
              <p className="mt-2.5 text-[15px] font-medium text-[#001D35]">
                {isInsideCollection && activeCollection
                  ? `Upuść pliki lub foldery, aby przesłać je bezpośrednio do „${activeCollection.name}”`
                  : 'Upuść pliki lub foldery, aby wybrać konto docelowe i przesłać na Dysk'}
              </p>
            </div>
          </div>
        )}

        {/* Workspace Top Header (Breadcrumbs + View Mode Pill + Filters + Nazwa Sort) */}
        <div className="px-3 pt-3 pb-2 sm:px-5 sm:pt-4">
          {/* Quick cross-drive drop bar while dragging internal files/photos */}
          {draggingItemIds.size > 0 && validAccounts.length > 1 && (
            <div className="mb-2.5 flex flex-wrap items-center gap-2 rounded-xl border border-[#C2E7FF] bg-[#EDF2FA] px-3 py-2 text-xs">
              <span className="font-medium text-[#001D35]">
                Przenieś ({draggingItemIds.size}) na dysk:
              </span>
              {validAccounts.map((acc) => {
                const isTarget = dragTargetAccountId === acc.id;
                return (
                  <div
                    key={acc.id}
                      onDragOver={(e) => {
                      if (!isInternalDragActive(e)) return;
                      e.preventDefault();
                      e.stopPropagation();
                      e.dataTransfer.dropEffect = e.altKey ? 'copy' : 'move';
                      if (dragTargetAccountId !== acc.id) {
                        setDragTargetAccountId(acc.id);
                      }
                      scheduleDragHoverNav(`quick-acc-${acc.id}`, 650, () => {
                        setDragTargetAccountId(null);
                        onChangeNav('drive');
                        onSelectAccountFilter(acc.id);
                      });
                    }}
                    onDragLeave={(e) => {
                      e.stopPropagation();
                      if (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) {
                        return;
                      }
                      if (dragTargetAccountId === acc.id) {
                        setDragTargetAccountId(null);
                      }
                      cancelDragHoverNav(`quick-acc-${acc.id}`);
                    }}
                    onDrop={(e) => {
                      if (!isInternalDragActive(e)) return;
                      e.preventDefault();
                      e.stopPropagation();
                      cancelDragHoverNav();
                      handleDropInternalOntoAccount(acc, e.altKey ? 'copy' : 'move');
                    }}
                    className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 transition-colors ${
                      isTarget
                        ? 'border-[#0B57D0] bg-[#0B57D0] text-white shadow-sm'
                        : 'border-[#747775] bg-white text-[#1F1F1F]'
                    }`}
                  >
                    <HardDrive className="h-3.5 w-3.5 shrink-0" />
                    <span className="max-w-[180px] truncate font-medium">
                      {acc.email || acc.name}
                    </span>
                  </div>
                );
              })}
            </div>
          )}

          {/* Row 1: Breadcrumb Title + [ ≡ | ✓ ⊞ ] + (i) */}
          <div className="flex flex-wrap items-center justify-between gap-2 sm:gap-3">
            <nav className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto no-scrollbar sm:gap-1.5">
              {(breadcrumbs.length > 0 || isInsideCollection) && (
                <button
                  type="button"
                  onClick={() => {
                    if (isInsideCollection) {
                      if (collectionSubfolderStack.length > 0) {
                        setCollectionSubfolderStack((prev) => prev.slice(0, -1));
                      } else {
                        onSelectCollection?.(null);
                      }
                      return;
                    }
                    onNavigateUp();
                  }}
                  aria-label="Wróć wyżej"
                  className="mr-0.5 rounded-full p-1.5 text-[#444746] hover:bg-[#F0F4F9] shrink-0 sm:mr-1"
                >
                  <ArrowUp className="h-4 w-4" />
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  if (isInsideCollection) {
                    setCollectionSubfolderStack([]);
                    onSelectCollection?.(null);
                    return;
                  }
                  onNavigateBreadcrumb(-1);
                }}
                onDragOver={(e) => {
                  if ((breadcrumbs.length === 0 && !isInsideCollection) || !isInternalDragActive(e)) {
                    return;
                  }
                  e.preventDefault();
                  e.stopPropagation();
                  e.dataTransfer.dropEffect = e.altKey ? 'copy' : 'move';
                  if (dragTargetBreadcrumbIdx !== -1) {
                    setDragTargetBreadcrumbIdx(-1);
                  }
                  scheduleDragHoverNav('crumb-root', 550, () => {
                    setDragTargetBreadcrumbIdx(null);
                    if (isInsideCollection) {
                      setCollectionSubfolderStack([]);
                      onSelectCollection?.(null);
                    } else {
                      onNavigateBreadcrumb(-1);
                    }
                  });
                }}
                onDragLeave={(e) => {
                  e.stopPropagation();
                  if (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) {
                    return;
                  }
                  if (dragTargetBreadcrumbIdx === -1) {
                    setDragTargetBreadcrumbIdx(null);
                  }
                  cancelDragHoverNav('crumb-root');
                }}
                onDrop={(e) => {
                  if ((breadcrumbs.length === 0 && !isInsideCollection) || !isInternalDragActive(e)) {
                    return;
                  }
                  e.preventDefault();
                  e.stopPropagation();
                  cancelDragHoverNav();
                  if (!isInsideCollection && breadcrumbs.length > 0) {
                    const rootAcc =
                      (selectedAccountFilter !== 'all'
                        ? validAccounts.find((a) => a.id === selectedAccountFilter)
                        : null) || validAccounts.find((a) => a.id === breadcrumbs[0]?.accountId);
                    if (rootAcc?.folderId) {
                      handleDropInternalOntoFolder(
                        rootAcc.folderId,
                        rootAcc.email || rootAcc.name,
                        rootAcc.id,
                        e.altKey ? 'copy' : 'move'
                      );
                      return;
                    }
                  }
                  endInternalDrag();
                }}
                className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[18px] sm:text-[22px] leading-tight whitespace-nowrap transition-colors ${
                  dragTargetBreadcrumbIdx === -1
                    ? 'bg-[#D3E3FD] font-medium text-[#001D35] ring-2 ring-[#0B57D0]'
                    : breadcrumbs.length === 0 && !isInsideCollection
                    ? 'font-normal text-[#1F1F1F] hover:bg-[#F0F4F9]'
                    : 'font-normal text-[#444746] hover:bg-[#F0F4F9] hover:text-[#1F1F1F]'
                }`}
              >
                <span>{rootTitle}</span>
                {breadcrumbs.length === 0 && !isInsideCollection && (
                  <ChevronDown className="h-4 w-4 text-[#444746]" />
                )}
              </button>

              {isInsideCollection && activeCollection && (
                <>
                  <div className="flex items-center gap-1 shrink-0">
                    <ChevronRight className="h-4 w-4 sm:h-5 sm:w-5 text-[#444746]" />
                    <button
                      type="button"
                      onClick={() => setCollectionSubfolderStack([])}
                      onDragOver={(e) => {
                        if (resolvedCollectionStack.length === 0 || !isInternalDragActive(e)) return;
                        e.preventDefault();
                        e.stopPropagation();
                        e.dataTransfer.dropEffect = 'move';
                        if (dragTargetBreadcrumbIdx !== 1000) {
                          setDragTargetBreadcrumbIdx(1000);
                        }
                        scheduleDragHoverNav('col-crumb-root', 550, () => {
                          setDragTargetBreadcrumbIdx(null);
                          setCollectionSubfolderStack([]);
                        });
                      }}
                      onDragLeave={(e) => {
                        e.stopPropagation();
                        if (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) {
                          return;
                        }
                        if (dragTargetBreadcrumbIdx === 1000) {
                          setDragTargetBreadcrumbIdx(null);
                        }
                        cancelDragHoverNav('col-crumb-root');
                      }}
                      className={`inline-flex items-center gap-1.5 max-w-[180px] sm:max-w-[260px] truncate rounded-lg px-2 py-1 text-[18px] sm:text-[22px] leading-tight transition-colors ${
                        dragTargetBreadcrumbIdx === 1000
                          ? 'bg-[#D3E3FD] font-medium text-[#001D35] ring-2 ring-[#0B57D0]'
                          : resolvedCollectionStack.length === 0
                          ? 'font-normal text-[#1F1F1F] hover:bg-[#F0F4F9]'
                          : 'font-normal text-[#444746] hover:bg-[#F0F4F9]'
                      }`}
                    >
                      <FolderHeart className="h-5 w-5 shrink-0 text-[#0B57D0]" />
                      <span className="truncate">{activeCollection.name}</span>
                    </button>
                  </div>
                  {resolvedCollectionStack.map((sub, idx) => {
                    const isLastSub = idx === resolvedCollectionStack.length - 1;
                    const isSubCrumbTarget = dragTargetBreadcrumbIdx === 1001 + idx;
                    return (
                      <div key={`${sub.id}-${idx}`} className="flex items-center gap-1 shrink-0">
                        <ChevronRight className="h-4 w-4 sm:h-5 sm:w-5 text-[#444746]" />
                        <button
                          type="button"
                          onClick={() =>
                            setCollectionSubfolderStack((prev) => prev.slice(0, idx + 1))
                          }
                          onDragOver={(e) => {
                            if (isLastSub || !isInternalDragActive(e)) return;
                            e.preventDefault();
                            e.stopPropagation();
                            e.dataTransfer.dropEffect = 'move';
                            if (dragTargetBreadcrumbIdx !== 1001 + idx) {
                              setDragTargetBreadcrumbIdx(1001 + idx);
                            }
                            scheduleDragHoverNav(`col-crumb-${idx}-${sub.id}`, 550, () => {
                              setDragTargetBreadcrumbIdx(null);
                              setCollectionSubfolderStack((prev) => prev.slice(0, idx + 1));
                            });
                          }}
                          onDragLeave={(e) => {
                            e.stopPropagation();
                            if (
                              e.relatedTarget instanceof Node &&
                              e.currentTarget.contains(e.relatedTarget)
                            ) {
                              return;
                            }
                            if (dragTargetBreadcrumbIdx === 1001 + idx) {
                              setDragTargetBreadcrumbIdx(null);
                            }
                            cancelDragHoverNav(`col-crumb-${idx}-${sub.id}`);
                          }}
                          className={`inline-flex items-center gap-1 max-w-[160px] sm:max-w-[240px] truncate rounded-lg px-2 py-1 text-[18px] sm:text-[22px] leading-tight transition-colors ${
                            isSubCrumbTarget
                              ? 'bg-[#D3E3FD] font-medium text-[#001D35] ring-2 ring-[#0B57D0]'
                              : isLastSub
                              ? 'font-normal text-[#1F1F1F] hover:bg-[#F0F4F9]'
                              : 'font-normal text-[#444746] hover:bg-[#F0F4F9]'
                          }`}
                        >
                          <span className="truncate">{sub.name}</span>
                        </button>
                      </div>
                    );
                  })}
                </>
              )}

              {!isInsideCollection &&
                breadcrumbs.map((crumb, idx) => {
                  const isLast = idx === breadcrumbs.length - 1;
                  const isCrumbDropTarget = dragTargetBreadcrumbIdx === idx;
                  return (
                    <div key={`${crumb.id}-${idx}`} className="flex items-center gap-1 shrink-0">
                      <ChevronRight className="h-4 w-4 sm:h-5 sm:w-5 text-[#444746]" />
                      <button
                        type="button"
                        onClick={() => onNavigateBreadcrumb(idx)}
                        onDragOver={(e) => {
                          if (isLast || !isInternalDragActive(e)) return;
                          if (!canDropInternalIntoFolder(crumb.id, e.altKey)) return;
                          e.preventDefault();
                          e.stopPropagation();
                          e.dataTransfer.dropEffect = e.altKey ? 'copy' : 'move';
                          if (dragTargetBreadcrumbIdx !== idx) {
                            setDragTargetBreadcrumbIdx(idx);
                          }
                          scheduleDragHoverNav(`crumb-${idx}-${crumb.id}`, 550, () => {
                            setDragTargetBreadcrumbIdx(null);
                            onNavigateBreadcrumb(idx);
                          });
                        }}
                        onDragLeave={(e) => {
                          e.stopPropagation();
                          if (
                            e.relatedTarget instanceof Node &&
                            e.currentTarget.contains(e.relatedTarget)
                          ) {
                            return;
                          }
                          if (dragTargetBreadcrumbIdx === idx) {
                            setDragTargetBreadcrumbIdx(null);
                          }
                          cancelDragHoverNav(`crumb-${idx}-${crumb.id}`);
                        }}
                        onDrop={(e) => {
                          if (isLast || !isInternalDragActive(e)) return;
                          e.preventDefault();
                          e.stopPropagation();
                          cancelDragHoverNav();
                          handleDropInternalOntoFolder(
                            crumb.id,
                            crumb.name,
                            crumb.accountId,
                            e.altKey ? 'copy' : 'move'
                          );
                        }}
                        className={`inline-flex items-center gap-1 max-w-[160px] sm:max-w-[240px] truncate rounded-lg px-2 py-1 text-[18px] sm:text-[22px] leading-tight transition-colors ${
                          isCrumbDropTarget
                            ? 'bg-[#D3E3FD] font-medium text-[#001D35] ring-2 ring-[#0B57D0]'
                            : isLast
                            ? 'font-normal text-[#1F1F1F] hover:bg-[#F0F4F9]'
                            : 'font-normal text-[#444746] hover:bg-[#F0F4F9]'
                        }`}
                      >
                        <span className="truncate">{crumb.name}</span>
                        {isLast && <ChevronDown className="h-4 w-4 shrink-0 text-[#444746]" />}
                      </button>
                      {isLast && (
                        <Users
                          className="ml-1 hidden h-4 w-4 text-[#444746] sm:inline-block"
                          aria-hidden="true"
                        />
                      )}
                    </div>
                  );
                })}
            </nav>

            <div className="flex items-center gap-2 shrink-0">
              {/* Google Drive View Toggle Pill [ ≡ | ✓ ⊞ ] */}
              <div
                className="flex h-8 items-center overflow-hidden rounded-full border border-[#747775]"
                role="group"
                aria-label="Widok"
              >
                <button
                  type="button"
                  onClick={() => onSetViewMode('list')}
                  title="Widok listy"
                  className={`flex h-full items-center gap-1.5 px-3.5 text-xs font-medium transition-colors ${
                    viewMode === 'list'
                      ? 'bg-[#C2E7FF] text-[#001D35]'
                      : 'bg-white text-[#444746] hover:bg-[#F0F4F9]'
                  }`}
                >
                  {viewMode === 'list' && <Check className="h-3.5 w-3.5 stroke-[2.5]" />}
                  <Menu className="h-4 w-4" />
                </button>
                <div className="h-full w-px bg-[#747775]" />
                <button
                  type="button"
                  onClick={() => onSetViewMode('grid')}
                  title="Widok siatki"
                  className={`flex h-full items-center gap-1.5 px-3.5 text-xs font-medium transition-colors ${
                    viewMode === 'grid'
                      ? 'bg-[#C2E7FF] text-[#001D35]'
                      : 'bg-white text-[#444746] hover:bg-[#F0F4F9]'
                  }`}
                >
                  {viewMode === 'grid' && <Check className="h-3.5 w-3.5 stroke-[2.5]" />}
                  <LayoutGrid className="h-4 w-4" />
                </button>
              </div>

              <button
                type="button"
                onClick={() =>
                  validAccounts.length > 0 ? setLimitsModalOpen(true) : onOpenSetupModal()
                }
                title="Szczegóły miejsca na dyskach"
                aria-label="Szczegóły"
                className="flex h-8 w-8 items-center justify-center rounded-full text-[#444746] hover:bg-[#F0F4F9]"
              >
                <Info className="h-[18px] w-[18px]" />
              </button>
            </div>
          </div>

          {/* Row 2: Selection Action Pill Bar (when selected) OR Filter Pills */}
          {activeNav !== 'storage' && (
            selectedItems.length > 0 ? (
              <div ref={selectionSentinelRef} className="mt-3 min-h-[40px]">
                <div
                  onClick={(e) => e.stopPropagation()}
                  style={
                    stickySelectionDock.docked
                      ? {
                          position: 'fixed',
                          top: stickySelectionDock.top,
                          left: stickySelectionDock.left,
                          width: stickySelectionDock.width,
                          zIndex: 40,
                        }
                      : undefined
                  }
                  className={`flex h-10 w-full items-center gap-1 rounded-full px-2 no-scrollbar transition-shadow ${
                    stickySelectionDock.docked
                      ? 'border border-[#C2E7FF] bg-[#EDF2FA]/95 shadow-[0_6px_20px_rgba(11,87,208,0.18)] backdrop-blur-md'
                      : 'relative bg-[#F0F4F9]'
                  } ${
                    selectionMenuOpen || selectionTransferMenu
                      ? 'overflow-visible'
                      : 'overflow-x-auto sm:overflow-visible'
                  }`}
                >
                <button
                  type="button"
                  onClick={() => {
                    setSelectedIds(new Set());
                    selectionAnchorIdRef.current = null;
                    setSelectionMenuOpen(false);
                    setSelectionTransferMenu(null);
                  }}
                  title="Odznacz wszystko (Esc)"
                  aria-label="Odznacz wszystko"
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[#444746] transition-colors hover:bg-black/10"
                >
                  <X className="h-4 w-4" />
                </button>

                <span className="mr-1.5 sm:mr-3 shrink-0 whitespace-nowrap text-[13px] font-medium text-[#1F1F1F]">
                  wybrano {selectedItems.length}
                </span>

                {selectedItems.length === 1 && (
                  <button
                    type="button"
                    onClick={(e) => handleOpenItem(e, selectedItems[0])}
                    className="mr-1 inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-[#C2E7FF] px-2.5 text-xs font-medium text-[#001D35] sm:hidden"
                  >
                    <Eye className="h-3.5 w-3.5" />
                    {isFolder(selectedItems[0].mimeType, selectedItems[0].shortcutDetails)
                      ? 'Otwórz'
                      : 'Podgląd'}
                  </button>
                )}

                {/* Skopiuj / Oddeleguj na inne konto */}
                <div className="relative shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      setSelectionMenuOpen(false);
                      setSelectionTransferMenu((m) => (m === 'copy' ? null : 'copy'));
                    }}
                    title="Skopiuj na inne konto"
                    aria-label="Skopiuj na inne konto"
                    className={`flex h-8 w-8 items-center justify-center rounded-full text-[#444746] transition-colors hover:bg-black/10 ${
                      selectionTransferMenu === 'copy' ? 'bg-black/10 text-[#0B57D0]' : ''
                    }`}
                  >
                    <UserPlus className="h-[17px] w-[17px]" />
                  </button>
                  {selectionTransferMenu === 'copy' && (
                    <div className="absolute left-0 top-full z-50 mt-1.5 w-64 max-w-[calc(100vw-2rem)] rounded-xl border border-[#E1E3E1] bg-white py-1.5 text-[13px] text-[#1F1F1F] shadow-xl">
                      <p className="px-3.5 py-1 text-[11px] font-semibold uppercase tracking-wider text-[#5F6368]">
                        Skopiuj na konto
                      </p>
                      {validAccounts.map((acc) => {
                        const info = storageMap[acc.id];
                        const displayEmail = acc.email?.trim() || acc.name;
                        return (
                          <button
                            key={acc.id}
                            type="button"
                            title={acc.email ? `${displayEmail} (${acc.name})` : acc.name}
                            onClick={() => {
                              setSelectionTransferMenu(null);
                              onTransferItems?.(selectedItems, acc.id, 'copy');
                            }}
                            className="flex w-full items-center justify-between gap-2 px-3.5 py-2 text-left hover:bg-[#F0F4F9]"
                          >
                            <span className="truncate font-medium">{displayEmail}</span>
                            {info && !info.loading && (
                              <span className="font-mono text-[11px] text-[#188038] shrink-0">
                                {formatBytes(info.freeBytes)}
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>

                {(isInsideCollection ||
                  (!selectedItems.some((f) => isFolder(f.mimeType, f.shortcutDetails)) &&
                    selectedItems.length > 1)) && (
                  <button
                    type="button"
                    onClick={() =>
                      triggerNonZipSelectedDownload(
                        selectedItems,
                        selectedItems.length === 1
                          ? selectedItems[0].name
                          : activeCollection?.name || 'Wybrane pliki'
                      )
                    }
                    title="Pobierz pliki bez ZIP"
                    aria-label="Pobierz pliki bez ZIP"
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[#0B57D0] transition-colors hover:bg-[#D3E3FD]"
                  >
                    <Download className="h-[17px] w-[17px]" />
                  </button>
                )}

                {/* Pobierz (plik lub .zip dla wielu / folderów) */}
                <button
                  type="button"
                  onClick={handleDownloadSelected}
                  title={
                    selectedItems.length > 1 ||
                    selectedItems.some((f) => isFolder(f.mimeType, f.shortcutDetails))
                      ? 'Pobierz jako archiwum .zip'
                      : 'Pobierz'
                  }
                  aria-label="Pobierz"
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[#444746] transition-colors hover:bg-black/10"
                >
                  {selectedItems.length > 1 ||
                  selectedItems.some((f) => isFolder(f.mimeType, f.shortcutDetails)) ? (
                    <Archive className="h-[17px] w-[17px]" />
                  ) : (
                    <Download className="h-[17px] w-[17px]" />
                  )}
                </button>

                {/* Dodaj do folderu z kodem */}
                {onAddItemsToSharedCollection && (
                  <button
                    type="button"
                    onClick={() => onAddItemsToSharedCollection(selectedItems)}
                    title="Dodaj do folderu z kodem"
                    aria-label="Dodaj do folderu z kodem"
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[#0B57D0] transition-colors hover:bg-[#D3E3FD]"
                  >
                    <FolderHeart className="h-[17px] w-[17px]" />
                  </button>
                )}

                {/* Przenieś na inne konto */}
                <div className="relative shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      setSelectionMenuOpen(false);
                      setSelectionTransferMenu((m) => (m === 'move' ? null : 'move'));
                    }}
                    title="Przenieś na inne konto"
                    aria-label="Przenieś na inne konto"
                    className={`flex h-8 w-8 items-center justify-center rounded-full text-[#444746] transition-colors hover:bg-black/10 ${
                      selectionTransferMenu === 'move' ? 'bg-black/10 text-[#0B57D0]' : ''
                    }`}
                  >
                    <FolderInput className="h-[17px] w-[17px]" />
                  </button>
                  {selectionTransferMenu === 'move' && (
                    <div className="absolute right-0 sm:left-0 sm:right-auto top-full z-50 mt-1.5 w-64 max-w-[calc(100vw-2rem)] rounded-xl border border-[#E1E3E1] bg-white py-1.5 text-[13px] text-[#1F1F1F] shadow-xl">
                      <p className="px-3.5 py-1 text-[11px] font-semibold uppercase tracking-wider text-[#5F6368]">
                        Przenieś na konto
                      </p>
                      {validAccounts.map((acc) => {
                        const info = storageMap[acc.id];
                        const displayEmail = acc.email?.trim() || acc.name;
                        return (
                          <button
                            key={acc.id}
                            type="button"
                            title={acc.email ? `${displayEmail} (${acc.name})` : acc.name}
                            onClick={() => {
                              setSelectionTransferMenu(null);
                              onTransferItems?.(selectedItems, acc.id, 'move');
                              setSelectedIds(new Set());
                            }}
                            className="flex w-full items-center justify-between gap-2 px-3.5 py-2 text-left hover:bg-[#F0F4F9]"
                          >
                            <span className="truncate font-medium">{displayEmail}</span>
                            {info && !info.loading && (
                              <span className="font-mono text-[11px] text-[#188038] shrink-0">
                                {formatBytes(info.freeBytes)}
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Gwiazdka */}
                {onToggleStar && (
                  <button
                    type="button"
                    onClick={() => {
                      const allStarred = selectedItems.every((it) => starredIds.has(it.id));
                      for (const it of selectedItems) {
                        const currentlyStarred = starredIds.has(it.id);
                        if (allStarred ? currentlyStarred : !currentlyStarred) {
                          onToggleStar(it);
                        }
                      }
                    }}
                    title={
                      selectedItems.every((it) => starredIds.has(it.id))
                        ? 'Usuń gwiazdkę'
                        : 'Dodaj gwiazdkę'
                    }
                    aria-label="Gwiazdka"
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[#444746] transition-colors hover:bg-black/10"
                  >
                    <Star
                      className={`h-[17px] w-[17px] ${
                        selectedItems.every((it) => starredIds.has(it.id))
                          ? 'fill-[#F29900] text-[#F29900]'
                          : ''
                      }`}
                    />
                  </button>
                )}

                {/* Kosz */}
                <button
                  type="button"
                  onClick={handleDeleteSelected}
                  title="Przenieś do kosza"
                  aria-label="Przenieś do kosza"
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[#444746] transition-colors hover:bg-[#FCE8E6] hover:text-[#D93025]"
                >
                  <Trash2 className="h-[17px] w-[17px]" />
                </button>

                {/* Kopiuj link */}
                <button
                  type="button"
                  onClick={handleCopySelectedLink}
                  title="Kopiuj link"
                  aria-label="Kopiuj link"
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[#444746] transition-colors hover:bg-black/10"
                >
                  <Link2 className="h-[17px] w-[17px]" />
                </button>

                {/* Więcej działań (⋮) */}
                <div className="relative shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      setSelectionTransferMenu(null);
                      setSelectionMenuOpen((prev) => !prev);
                    }}
                    title="Więcej działań"
                    aria-label="Więcej działań"
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[#444746] transition-colors hover:bg-black/10"
                  >
                    <MoreVertical className="h-[17px] w-[17px]" />
                  </button>
                  {selectionMenuOpen && (
                    <div className="absolute right-0 sm:left-0 sm:right-auto top-full z-40 mt-1.5 w-60 rounded-xl border border-[#E1E3E1] bg-white py-1.5 text-[13px] text-[#1F1F1F] shadow-xl">
                      {selectedItems.length === 1 && (
                        <>
                          <button
                            type="button"
                            onClick={(e) => {
                              setSelectionMenuOpen(false);
                              handleOpenItem(e, selectedItems[0]);
                            }}
                            className="flex w-full items-center gap-2.5 px-3.5 py-2 text-left hover:bg-[#F0F4F9]"
                          >
                            <Eye className="h-4 w-4 text-[#444746]" />
                            <span>
                              {isFolder(selectedItems[0].mimeType, selectedItems[0].shortcutDetails)
                                ? 'Otwórz folder'
                                : 'Podgląd'}
                            </span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setSelectionMenuOpen(false);
                              onRenameItem(selectedItems[0]);
                            }}
                            className="flex w-full items-center gap-2.5 px-3.5 py-2 text-left hover:bg-[#F0F4F9]"
                          >
                            <Pencil className="h-4 w-4 text-[#444746]" />
                            <span>Zmień nazwę</span>
                          </button>
                          {!isFolder(selectedItems[0].mimeType, selectedItems[0].shortcutDetails) && (
                            <button
                              type="button"
                              onClick={() => {
                                setSelectionMenuOpen(false);
                                onDuplicateItem(selectedItems[0]);
                              }}
                              className="flex w-full items-center gap-2.5 px-3.5 py-2 text-left hover:bg-[#F0F4F9]"
                            >
                              <Copy className="h-4 w-4 text-[#444746]" />
                              <span>Utwórz kopię</span>
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              setSelectionMenuOpen(false);
                              onShareItem(selectedItems[0]);
                            }}
                            className="flex w-full items-center gap-2.5 px-3.5 py-2 text-left hover:bg-[#F0F4F9]"
                          >
                            <UserPlus className="h-4 w-4 text-[#444746]" />
                            <span>Udostępnij osobie...</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setSelectionMenuOpen(false);
                              onShowFileInfo(selectedItems[0]);
                            }}
                            className="flex w-full items-center gap-2.5 px-3.5 py-2 text-left hover:bg-[#F0F4F9]"
                          >
                            <Info className="h-4 w-4 text-[#444746]" />
                            <span>Informacje o pliku</span>
                          </button>
                        </>
                      )}
                      {(isInsideCollection ||
                        (!selectedItems.some((f) => isFolder(f.mimeType, f.shortcutDetails)) &&
                          selectedItems.length > 1)) && (
                        <button
                          type="button"
                          onClick={() => {
                            setSelectionMenuOpen(false);
                            triggerNonZipSelectedDownload(
                              selectedItems,
                              selectedItems.length === 1
                                ? selectedItems[0].name
                                : activeCollection?.name || 'Wybrane pliki'
                            );
                          }}
                          className="flex w-full items-center gap-2.5 px-3.5 py-2 text-left hover:bg-[#F0F4F9]"
                        >
                          <Download className="h-4 w-4 text-[#0B57D0]" />
                          <span>Pobierz pliki (bez ZIP)</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setSelectionMenuOpen(false);
                          handleDownloadSelected();
                        }}
                        className="flex w-full items-center gap-2.5 px-3.5 py-2 text-left hover:bg-[#F0F4F9]"
                      >
                        {selectedItems.length > 1 ||
                        selectedItems.some((f) => isFolder(f.mimeType, f.shortcutDetails)) ? (
                          <>
                            <Archive className="h-4 w-4 text-[#0B57D0]" />
                            <span>Pobierz jako .zip</span>
                          </>
                        ) : (
                          <>
                            <Download className="h-4 w-4 text-[#444746]" />
                            <span>Pobierz</span>
                          </>
                        )}
                      </button>
                      {onAddItemsToSharedCollection && (
                        <button
                          type="button"
                          onClick={() => {
                            setSelectionMenuOpen(false);
                            onAddItemsToSharedCollection(selectedItems);
                          }}
                          className="flex w-full items-center gap-2.5 px-3.5 py-2 text-left hover:bg-[#F0F4F9]"
                        >
                          <FolderHeart className="h-4 w-4 text-[#0B57D0]" />
                          <span>Dodaj do folderu z kodem</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setSelectionMenuOpen(false);
                          handleCopySelectedLink();
                        }}
                        className="flex w-full items-center gap-2.5 px-3.5 py-2 text-left hover:bg-[#F0F4F9]"
                      >
                        <Link2 className="h-4 w-4 text-[#444746]" />
                        <span>Kopiuj link</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setSelectionMenuOpen(false);
                          handleDeleteSelected();
                        }}
                        className="flex w-full items-center gap-2.5 px-3.5 py-2 text-left text-[#D93025] hover:bg-[#FCE8E6]"
                      >
                        <Trash2 className="h-4 w-4" />
                        <span>Przenieś do kosza</span>
                      </button>
                    </div>
                  )}
                </div>
              </div>
              </div>
            ) : (
              <div className="mt-3 flex h-10 w-full items-center gap-2 overflow-x-auto no-scrollbar">
                <div className="relative shrink-0">
                  <select
                    value={typeFilter}
                    onChange={(e) => setTypeFilter(e.target.value as TypeFilter)}
                    aria-label="Typ elementu"
                    className={`h-8 appearance-none rounded-lg border px-3 pr-7 text-[13px] font-medium transition-colors focus:outline-none cursor-pointer ${
                      typeFilter !== 'all'
                        ? 'border-[#C2E7FF] bg-[#C2E7FF] text-[#001D35]'
                        : 'border-[#747775] bg-white text-[#444746] hover:bg-[#F0F4F9]'
                    }`}
                  >
                    <option value="all">Typ elementu</option>
                    <option value="folders">Foldery</option>
                    <option value="images">Zdjęcia i obrazy</option>
                    <option value="pdf">Dokumenty PDF</option>
                    <option value="docs">Dokumenty i arkusze</option>
                    <option value="video">Filmy</option>
                  </select>
                  <ChevronDown className="pointer-events-none absolute right-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#444746]" />
                </div>

                {activeNav !== 'home' && (
                  <div className="relative shrink-0">
                    <select
                      value={selectedAccountFilter}
                      onChange={(e) => onSelectAccountFilter(e.target.value)}
                      aria-label="Konta"
                      className={`h-8 appearance-none rounded-lg border px-3 pr-7 text-[13px] font-medium transition-colors focus:outline-none cursor-pointer ${
                        selectedAccountFilter !== 'all'
                          ? 'border-[#C2E7FF] bg-[#C2E7FF] text-[#001D35]'
                          : 'border-[#747775] bg-white text-[#444746] hover:bg-[#F0F4F9]'
                      }`}
                    >
                      <option value="all">Konta ({validAccounts.length})</option>
                      {validAccounts.map((acc, idx) => (
                        <option key={acc.id} value={acc.id}>
                          #{idx + 1} {acc.email?.trim() || acc.name}
                        </option>
                      ))}
                    </select>
                    <ChevronDown className="pointer-events-none absolute right-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#444746]" />
                  </div>
                )}

                <div className="relative shrink-0">
                  <select
                    value={sortBy}
                    onChange={(e) => {
                      const nextSort = e.target.value as SortKey;
                      setSortBy(nextSort);
                      setSortAsc(nextSort !== 'modified' && nextSort !== 'size');
                    }}
                    aria-label="Tryb sortowania"
                    className={`h-8 appearance-none rounded-lg border px-3 pr-7 text-[13px] font-medium transition-colors focus:outline-none cursor-pointer ${
                      sortBy !== 'name'
                        ? 'border-[#C2E7FF] bg-[#C2E7FF] text-[#001D35]'
                        : 'border-[#747775] bg-white text-[#444746] hover:bg-[#F0F4F9]'
                    }`}
                  >
                    <option value="name">Sortuj: Nazwa</option>
                    <option value="modified">Zmodyfikowano</option>
                    <option value="size">Rozmiar pliku</option>
                    <option value="account">Konto zapisu</option>
                    <option value="owner">Właściciel pliku</option>
                  </select>
                  <ChevronDown className="pointer-events-none absolute right-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#444746]" />
                </div>

                {activeNav !== 'home' && (
                  <button
                    type="button"
                    onClick={() => triggerFilePicker()}
                    className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-[#747775] bg-white px-3 text-[13px] font-medium text-[#444746] transition-colors hover:bg-[#F0F4F9]"
                  >
                    <Upload className="h-3.5 w-3.5" />
                    <span>Prześlij pliki</span>
                  </button>
                )}
              </div>
            )
          )}

          {isInsideCollection && activeCollection && (
            <div className="mt-3 flex flex-col gap-2.5 rounded-2xl border border-[#C2E7FF] bg-[#F8FAFD] px-3.5 py-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[#444746]">
                  <span className="inline-flex items-center gap-1 font-semibold text-[#1F1F1F]">
                    <KeyRound className="h-3.5 w-3.5 text-[#0B57D0]" />
                    Kod:
                    <span className="font-mono text-[13px] tracking-wider text-[#0B57D0] tabular-nums">
                      {activeCollection.code}
                    </span>
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="tabular-nums">{activeCollection.items.length} elementów</span>
                  {activeCollection.description && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="truncate">{activeCollection.description}</span>
                    </>
                  )}
                </div>
                <p className="mt-0.5 truncate font-mono text-[11px] text-[#5F6368]">
                  {buildPublicSharedUrl(activeCollection.code)}
                </p>
              </div>
              <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5 sm:flex-wrap sm:overflow-visible sm:pb-0">
                <button
                  type="button"
                  onClick={() => {
                    const url = buildPublicSharedUrl(activeCollection.code);
                    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
                      void navigator
                        .share({
                          title: activeCollection.name,
                          text: `Folder „${activeCollection.name}” · Kod dostępu: ${activeCollection.code}`,
                          url,
                        })
                        .catch(() => {});
                    } else {
                      void navigator.clipboard?.writeText(url);
                      onCopyText?.(url, 'Skopiowano link do strony /shared');
                    }
                  }}
                  className="inline-flex h-10 sm:h-8 shrink-0 items-center gap-1.5 rounded-full bg-[#EDF2FA] px-3.5 text-xs font-medium text-[#0B57D0] hover:bg-[#D3E3FD]"
                >
                  <Share2 className="h-3.5 w-3.5" />
                  <span>Udostępnij</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard?.writeText(activeCollection.code);
                    onCopyText?.(activeCollection.code, 'Skopiowano kod dostępu');
                  }}
                  className="inline-flex h-10 sm:h-8 shrink-0 items-center gap-1.5 rounded-full border border-[#C4C7C5] bg-white px-3 text-xs font-medium text-[#1F1F1F] hover:bg-[#F0F4F9]"
                >
                  <Copy className="h-3.5 w-3.5 text-[#444746]" />
                  <span>Kopiuj kod</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const url = buildPublicSharedUrl(activeCollection.code);
                    void navigator.clipboard?.writeText(url);
                    onCopyText?.(url, 'Skopiowano link do strony /shared');
                  }}
                  className="inline-flex h-10 sm:h-8 shrink-0 items-center gap-1.5 rounded-full border border-[#C4C7C5] bg-white px-3 text-xs font-medium text-[#1F1F1F] hover:bg-[#F0F4F9]"
                >
                  <Link2 className="h-3.5 w-3.5 text-[#0B57D0]" />
                  <span>Link /shared</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    directUploadCollectionRef.current = activeCollection.id;
                    directUploadCollectionSubfolderRef.current = currentCollectionFolder?.id || null;
                    triggerFilePicker();
                  }}
                  className="inline-flex h-10 sm:h-8 shrink-0 items-center gap-1.5 rounded-full border border-[#C4C7C5] bg-white px-3 text-xs font-medium text-[#1F1F1F] hover:bg-[#F0F4F9]"
                >
                  <Upload className="h-3.5 w-3.5 text-[#444746]" />
                  <span>Prześlij pliki</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    directUploadCollectionRef.current = activeCollection.id;
                    directUploadCollectionSubfolderRef.current = currentCollectionFolder?.id || null;
                    triggerFolderPicker();
                  }}
                  className="inline-flex h-10 sm:h-8 shrink-0 items-center gap-1.5 rounded-full border border-[#C4C7C5] bg-white px-3 text-xs font-medium text-[#1F1F1F] hover:bg-[#F0F4F9]"
                >
                  <FolderInput className="h-3.5 w-3.5 text-[#444746]" />
                  <span>Prześlij folder</span>
                </button>
                {activeCollection.items.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      const scopeNodes = currentCollectionFolder
                        ? currentCollectionFolder.children || []
                        : activeCollection.items;
                      triggerNonZipCollectionDownload(
                        activeCollection,
                        scopeNodes,
                        currentCollectionFolder?.name || activeCollection.name
                      );
                    }}
                    className="inline-flex h-10 sm:h-8 shrink-0 items-center gap-1.5 rounded-full border border-[#C4C7C5] bg-white px-3 text-xs font-medium text-[#1F1F1F] hover:bg-[#F0F4F9]"
                  >
                    <Download className="h-3.5 w-3.5 text-[#0B57D0]" />
                    <span>Pobierz pliki</span>
                  </button>
                )}
                {activeCollection.items.length > 0 && onDownloadZipItems && (
                  <button
                    type="button"
                    onClick={() =>
                      onDownloadZipItems(
                        activeCollection.items.map((it) => ({
                          id: it.id,
                          name: it.name,
                          mimeType: it.mimeType,
                          sourceAccountId: it.sourceAccountId,
                          shortcutDetails: it.shortcutDetails,
                          ...(it.storageOrigin ? { storageOrigin: it.storageOrigin } : {}),
                          sharedCollectionCode: activeCollection.code,
                        })),
                        formatDualDriveZipName()
                      )
                    }
                    className="inline-flex h-10 sm:h-8 shrink-0 items-center gap-1.5 rounded-full bg-[#0B57D0] px-3.5 text-xs font-medium text-white hover:bg-[#0842A0]"
                  >
                    <Archive className="h-3.5 w-3.5" />
                    <span>ZIP całość</span>
                  </button>
                )}
                {onEditSharedCollection && (
                  <button
                    type="button"
                    onClick={() => onEditSharedCollection(activeCollection)}
                    aria-label="Edytuj kod i nazwę"
                    className="inline-flex h-10 w-10 sm:h-8 sm:w-8 shrink-0 items-center justify-center rounded-full border border-[#C4C7C5] bg-white text-[#444746] hover:bg-[#F0F4F9]"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Row 3: Sort indicator "Nazwa ↑" */}
          {activeNav !== 'storage' &&
            viewMode === 'grid' &&
            filteredFiles.length > 0 && (
              <div className="mt-3 flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setSortAsc((prev) => !prev)}
                  className="inline-flex items-center gap-2 rounded-lg px-1.5 py-1 text-[13px] font-medium text-[#444746] hover:bg-[#F0F4F9]"
                >
                  <span>
                    {sortBy === 'modified'
                      ? 'Zmodyfikowano'
                      : sortBy === 'size'
                      ? 'Rozmiar'
                      : sortBy === 'account'
                      ? 'Konto zapisu'
                      : sortBy === 'owner'
                      ? 'Właściciel'
                      : 'Nazwa'}
                  </span>
                  <span className="flex h-6 w-6 items-center justify-center rounded-full bg-[#C2E7FF] text-[#001D35]">
                    {sortAsc ? (
                      <ArrowUp className="h-3.5 w-3.5" />
                    ) : (
                      <ArrowDown className="h-3.5 w-3.5" />
                    )}
                  </span>
                </button>
              </div>
            )}
        </div>

        {/* Scrollable Content Body */}
        <div
          className="flex-1 overflow-y-auto px-5 pb-6 pt-2"
          onScroll={() => {
            if (openCardMenu) {
              setOpenCardMenu(null);
            }
          }}
          onClick={() => {
            if (selectedIds.size > 0) {
              setSelectedIds(new Set());
              selectionAnchorIdRef.current = null;
              setSelectionMenuOpen(false);
              setSelectionTransferMenu(null);
            }
          }}
        >
          {isSharedRoot && (
            <div className="mb-6 space-y-3.5 pt-1">
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#E1E3E1] bg-[#F8FAFD] px-4 py-3.5">
                <div className="min-w-0">
                  <h2 className="text-[14px] font-semibold text-[#1F1F1F]">
                    Foldery z kodem (/shared)
                  </h2>
                  <p className="mt-0.5 text-xs text-[#5F6368]">
                    Pliki z Dysku są duplikowane do folderu, a pliki z urządzenia zapisują się wyłącznie w folderze z kodem — goście otwierają je pod{' '}
                    <span className="font-mono font-medium text-[#0B57D0]">
                      {buildPublicSharedUrl()}
                    </span>
                    .
                  </p>
                </div>
                {onCreateSharedCollection && (
                  <button
                    type="button"
                    onClick={() => onCreateSharedCollection()}
                    className="inline-flex h-10 sm:h-9 w-full sm:w-auto shrink-0 items-center justify-center gap-2 rounded-full bg-[#0B57D0] px-4 text-xs font-medium text-white hover:bg-[#0842A0]"
                  >
                    <FolderPlus className="h-4 w-4" />
                    <span>Nowy folder z kodem</span>
                  </button>
                )}
              </div>

              {sharedCollections.length > 0 && (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {sharedCollections.map((col) => {
                    const totalBytes = col.items.reduce(
                      (acc, item) => acc + (Number(item.size) || 0),
                      0
                    );
                    const publicUrl = buildPublicSharedUrl(col.code);
                    const isColDropTarget = dragTargetCollectionId === col.id;
                    return (
                      <div
                        key={col.id}
                        onDragOver={(e) => {
                          const hasInternal = isInternalDragActive(e);
                          const hasExternalFiles = e.dataTransfer?.types?.includes('Files');
                          if (!hasInternal && !hasExternalFiles) return;
                          e.preventDefault();
                          e.stopPropagation();
                          e.dataTransfer.dropEffect = 'copy';
                          if (dragTargetCollectionId !== col.id) {
                            setDragTargetCollectionId(col.id);
                          }
                        }}
                        onDragLeave={(e) => {
                          e.stopPropagation();
                          if (dragTargetCollectionId === col.id) {
                            setDragTargetCollectionId(null);
                          }
                        }}
                        onDrop={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          setDragTargetCollectionId(null);
                          if (isInternalDragActive(e)) {
                            handleDropInternalOntoCollection(col);
                            return;
                          }
                          if (onUploadToSharedCollection && e.dataTransfer?.files?.length) {
                            const hintLabel = getDataTransferHintLabel(e.dataTransfer);
                            onFolderPrepareProgress?.({
                              active: true,
                              label: hintLabel,
                              message: 'Wczytywanie plików do folderu z kodem...',
                            });
                            void extractUploadBatchFromDataTransfer(e.dataTransfer)
                              .then((batch) => {
                                onFolderPrepareProgress?.({ active: false });
                                if (batch.files.length > 0 || batch.emptyFolders.length > 0) {
                                  onUploadToSharedCollection(col.id, batch);
                                }
                              })
                              .catch(() => {
                                onFolderPrepareProgress?.({ active: false });
                              });
                          }
                        }}
                        className={`flex flex-col justify-between rounded-2xl border p-4 transition-colors ${
                          isColDropTarget
                            ? 'border-[#0B57D0] bg-[#EDF2FA] ring-2 ring-[#0B57D0]'
                            : 'border-[#E1E3E1] bg-white hover:border-[#C2E7FF] hover:bg-[#F8FAFD]'
                        }`}
                      >
                        <div>
                          <div className="flex items-start justify-between gap-2">
                            <button
                              type="button"
                              onClick={() => onSelectCollection?.(col.id)}
                              className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                            >
                              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#EDF2FA] text-[#0B57D0]">
                                <FolderHeart className="h-5 w-5" />
                              </div>
                              <div className="min-w-0">
                                <p className="truncate text-[14px] font-semibold text-[#1F1F1F]">
                                  {col.name}
                                </p>
                                <p className="text-[11px] text-[#5F6368] tabular-nums">
                                  {col.items.length} elem.
                                  {totalBytes > 0 ? ` · ${formatBytes(totalBytes)}` : ''}
                                </p>
                              </div>
                            </button>
                            <div className="flex items-center gap-0.5 shrink-0">
                              {onEditSharedCollection && (
                                <button
                                  type="button"
                                  onClick={() => onEditSharedCollection(col)}
                                  aria-label="Edytuj folder z kodem"
                                  className="flex h-10 w-10 sm:h-8 sm:w-8 items-center justify-center rounded-full text-[#444746] hover:bg-[#E9EEF6]"
                                >
                                  <Pencil className="h-3.5 w-3.5" />
                                </button>
                              )}
                              {onDeleteSharedCollection && (
                                <button
                                  type="button"
                                  onClick={() => onDeleteSharedCollection(col)}
                                  aria-label="Usuń folder z kodem"
                                  className="flex h-10 w-10 sm:h-8 sm:w-8 items-center justify-center rounded-full text-[#444746] hover:bg-[#FCE8E6] hover:text-[#D93025]"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              )}
                            </div>
                          </div>

                          {col.description && (
                            <p className="mt-2 line-clamp-2 text-xs text-[#444746]">
                              {col.description}
                            </p>
                          )}

                          <div className="mt-3 flex items-center justify-between gap-2 rounded-xl border border-[#E1E3E1] bg-[#F8FAFD] px-3 py-2">
                            <span className="inline-flex items-center gap-1.5 text-xs text-[#444746]">
                              <KeyRound className="h-3.5 w-3.5 text-[#0B57D0]" />
                              <span className="font-mono font-semibold tracking-wider text-[#1F1F1F] tabular-nums">
                                {col.code}
                              </span>
                            </span>
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => {
                                  void navigator.clipboard?.writeText(col.code);
                                  onCopyText?.(col.code, 'Skopiowano kod dostępu');
                                }}
                                title="Kopiuj kod"
                                className="min-h-[36px] rounded-lg px-2.5 py-1 text-[11px] font-medium text-[#0B57D0] hover:bg-[#EDF2FA]"
                              >
                                Kod
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  void navigator.clipboard?.writeText(publicUrl);
                                  onCopyText?.(publicUrl, 'Skopiowano link /shared');
                                }}
                                title="Kopiuj link /shared"
                                className="min-h-[36px] rounded-lg px-2.5 py-1 text-[11px] font-medium text-[#0B57D0] hover:bg-[#EDF2FA]"
                              >
                                Link
                              </button>
                            </div>
                          </div>
                        </div>

                        <div className="mt-3 flex items-center justify-between gap-2 border-t border-[#E1E3E1] pt-3">
                          <button
                            type="button"
                            onClick={() => onSelectCollection?.(col.id)}
                            className="inline-flex h-10 sm:h-8 items-center gap-1.5 rounded-full bg-[#EDF2FA] px-4 text-xs font-medium text-[#0B57D0] hover:bg-[#D3E3FD]"
                          >
                            <FolderOpen className="h-3.5 w-3.5" />
                            <span>Otwórz</span>
                          </button>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => {
                                if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
                                  void navigator
                                    .share({
                                      title: col.name,
                                      text: `Folder „${col.name}” · Kod dostępu: ${col.code}`,
                                      url: publicUrl,
                                    })
                                    .catch(() => {});
                                } else {
                                  void navigator.clipboard?.writeText(publicUrl);
                                  onCopyText?.(publicUrl, 'Skopiowano link /shared');
                                }
                              }}
                              aria-label="Udostępnij folder"
                              title="Udostępnij link"
                              className="inline-flex h-10 w-10 sm:h-8 sm:w-8 items-center justify-center rounded-full border border-[#C4C7C5] bg-white text-[#0B57D0] hover:bg-[#EDF2FA]"
                            >
                              <Share2 className="h-3.5 w-3.5" />
                            </button>
                            {col.items.length > 0 && (
                              <button
                                type="button"
                                onClick={() =>
                                  triggerNonZipCollectionDownload(col, col.items, col.name)
                                }
                                title="Pobierz pliki bez ZIP"
                                className="inline-flex h-10 sm:h-8 items-center gap-1 rounded-full border border-[#C4C7C5] bg-white px-3 text-xs font-medium text-[#1F1F1F] hover:bg-[#F0F4F9]"
                              >
                                <Download className="h-3.5 w-3.5 text-[#0B57D0]" />
                                <span>Pliki</span>
                              </button>
                            )}
                            {col.items.length > 0 && onDownloadZipItems && (
                              <button
                                type="button"
                                onClick={() =>
                                  onDownloadZipItems(
                                    col.items.map((it) => ({
                                      id: it.id,
                                      name: it.name,
                                      mimeType: it.mimeType,
                                      sourceAccountId: it.sourceAccountId,
                                      shortcutDetails: it.shortcutDetails,
                                      ...(it.storageOrigin ? { storageOrigin: it.storageOrigin } : {}),
                                      sharedCollectionCode: col.code,
                                    })),
                                    formatDualDriveZipName()
                                  )
                                }
                                className="inline-flex h-10 sm:h-8 items-center gap-1.5 rounded-full border border-[#C4C7C5] bg-white px-3 text-xs font-medium text-[#1F1F1F] hover:bg-[#F0F4F9]"
                              >
                                <Archive className="h-3.5 w-3.5 text-[#444746]" />
                                <span>ZIP</span>
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {filteredFiles.length > 0 && (
                <h3 className="pt-2 text-xs font-semibold uppercase tracking-wider text-[#5F6368]">
                  Udostępnione dla Ciebie ({filteredFiles.length})
                </h3>
              )}
            </div>
          )}

          {!serviceConfigured || (validAccounts.length === 0 && !isSharedRoot && !isStarredRoot && !isInsideCollection) ? (
            <div className="flex h-full min-h-[360px] flex-col items-center justify-center p-6 text-center">
              <div className="flex h-14 w-14 items-center justify-center rounded-full bg-[#F0F4F9]">
                <HardDrive className="h-7 w-7 text-[#0B57D0]" />
              </div>
              <p className="mt-4 text-[16px] font-medium text-[#1F1F1F]">
                {!serviceConfigured
                  ? 'Konto usługi nie jest skonfigurowane'
                  : 'Brak dodanych kont Google Drive'}
              </p>
              <button
                type="button"
                onClick={onOpenSetupModal}
                className="mt-4 rounded-full bg-[#0B57D0] px-5 py-2 text-[13px] font-medium text-white hover:bg-[#0842A0]"
              >
                Skonfiguruj konta
              </button>
            </div>
          ) : showFullScreenOAuth ? (
            <div className="flex h-full min-h-[360px] flex-col items-center justify-center p-6 text-center">
              <div className="flex h-14 w-14 items-center justify-center rounded-full bg-[#E8F0FE]">
                <Cloud className="h-7 w-7 text-[#0B57D0]" />
              </div>
              <p className="mt-4 text-[16px] font-medium text-[#1F1F1F]">
                Potwierdź dostęp do Dysku Google w tej karcie
              </p>
              <p className="mt-1.5 max-w-md text-[13px] text-[#5F6368]">
                {oauthMissingAccounts.length > 1 && !targetAccountIdForView
                  ? 'Sesja dostępu do Google Drive wygasła lub nie została jeszcze połączona dla wybranych kont. Połącz je poniżej, aby wczytać pliki.'
                  : connectButtonEmail
                  ? `Konto ${connectButtonEmail} wymaga połączenia. Kliknij poniżej, aby wczytać pliki i foldery.`
                  : 'Kliknij poniżej, aby wczytać pliki z Twojego konta Google.'}
              </p>
              <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                {onConnectDriveOAuth &&
                  (oauthMissingAccounts.length > 1 && !targetAccountIdForView ? (
                    oauthMissingAccounts.map((acc) => (
                      <button
                        key={acc.id}
                        type="button"
                        onClick={() => onConnectDriveOAuth(acc.id)}
                        className="rounded-full bg-[#0B57D0] px-4 py-2 text-[13px] font-medium text-white hover:bg-[#0842A0]"
                      >
                        {acc.email?.trim()
                          ? `Połącz ${acc.email.trim()}`
                          : `Połącz ${acc.name}`}
                      </button>
                    ))
                  ) : (
                    <button
                      type="button"
                      onClick={() => onConnectDriveOAuth(connectButtonAccountId)}
                      className="rounded-full bg-[#0B57D0] px-5 py-2 text-[13px] font-medium text-white hover:bg-[#0842A0]"
                    >
                      {connectButtonEmail
                        ? `Kontynuuj jako ${connectButtonEmail}`
                        : 'Kontynuuj z kontem Google'}
                    </button>
                  ))}
              </div>
            </div>
          ) : activeNav === 'storage' ? (
            <div className="max-w-3xl space-y-4 py-2">
              <div className="flex items-center justify-between">
                <p className="text-[14px] text-[#444746]">
                  Łącznie wykorzystano{' '}
                  <strong className="font-medium text-[#1F1F1F]">
                    {formatBytes(storageTotals.used)}
                  </strong>{' '}
                  z{' '}
                  <strong className="font-medium text-[#1F1F1F]">
                    {formatBytes(storageTotals.limit)}
                  </strong>{' '}
                  ({formatBytes(storageTotals.free)} wolnego)
                </p>
                <button
                  type="button"
                  onClick={() => setLimitsModalOpen(true)}
                  className="rounded-full border border-[#747775] px-4 py-1.5 text-[13px] font-medium text-[#0B57D0] hover:bg-[#EDF2FA]"
                >
                  Zmień limity i zajęte miejsce
                </button>
              </div>
              <div className="space-y-3">
                {validAccounts.map((acc, idx) => {
                  const info = storageMap[acc.id];
                  const limitBytes =
                    info?.limitBytes ?? Math.round((acc.quotaLimitGb || 15) * GIB);
                  const usedBytes =
                    info?.usedBytes ?? Math.round((acc.extraUsedGb || 0) * GIB);
                  const bufferBytes =
                    info?.bufferBytes ?? Math.round((acc.bufferGb || 0) * GIB);
                  const freeBytes = Math.max(0, limitBytes - usedBytes - bufferBytes);
                  const pct =
                    limitBytes > 0
                      ? Math.min(100, Math.round(((usedBytes + bufferBytes) / limitBytes) * 100))
                      : 0;
                  return (
                    <div
                      key={acc.id}
                      className="rounded-xl border border-[#E1E3E1] bg-[#F8FAFD] p-4"
                    >
                      <div className="flex items-center justify-between text-[14px]">
                        <span className="font-medium text-[#1F1F1F]">
                          #{idx + 1} · {acc.name}
                          {acc.email ? (
                            <span className="ml-2 text-[12px] text-[#5F6368]">({acc.email})</span>
                          ) : null}
                        </span>
                        <span className="font-mono text-[13px] font-medium text-[#188038]">
                          Wolne: {formatBytes(freeBytes)}
                        </span>
                      </div>
                      <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-[#E1E3E1]">
                        <div
                          className={`h-full rounded-full ${
                            pct > 90
                              ? 'bg-[#D93025]'
                              : pct > 75
                              ? 'bg-[#F29900]'
                              : 'bg-[#0B57D0]'
                          }`}
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                      <p className="mt-2 text-[12px] text-[#444746]">
                        Wykorzystano {formatBytes(usedBytes)} z {formatBytes(limitBytes)}
                        {bufferBytes > 0 ? ` · Bufor: ${formatBytes(bufferBytes)}` : ''}
                      </p>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : effectiveError && !isStarredRoot && !isSharedRoot && !isInsideCollection && !(isDriveRoot && validAccounts.length > 0 && !searchQuery.trim()) ? (
            <div className="flex h-full min-h-[320px] flex-col items-center justify-center p-4 text-center">
              {isDriveApiDisabledError(effectiveError) ? (
                <DriveApiHelpBanner
                  message={effectiveError}
                  onRetry={onRefresh}
                  retryLabel="Odśwież i ponów"
                />
              ) : (
                <>
                  <p className="max-w-md break-words text-sm font-medium text-[#D93025]">{effectiveError}</p>
                  <button
                    type="button"
                    onClick={onRefresh}
                    className="mt-3 rounded-full border border-[#747775] px-4 py-1.5 text-xs font-medium text-[#1F1F1F] hover:bg-[#F0F4F9]"
                  >
                    Spróbuj ponownie
                  </button>
                </>
              )}
            </div>
          ) : loading && !isStarredRoot && !isSharedRoot && !isInsideCollection && !(isDriveRoot && validAccounts.length > 0 && !searchQuery.trim()) ? (
            <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4">
              {Array.from({ length: 8 }).map((_, i) => (
                <div
                  key={i}
                  className="h-52 animate-pulse rounded-xl bg-[#F0F4F9]"
                />
              ))}
            </div>
          ) : filteredFiles.length === 0 && !(isStarredRoot && savedFolders.length > 0) ? (
            isSharedRoot && sharedCollections.length > 0 ? (
              <div className="rounded-xl border border-dashed border-[#E1E3E1] px-4 py-6 text-center text-xs text-[#5F6368]">
                Brak dodatkowych plików udostępnionych bezpośrednio na Twój adres e-mail.
              </div>
            ) : (
            <div className="flex h-full min-h-[320px] flex-col items-center justify-center p-6 text-center">
              {isSharedRoot ? (
                <>
                  <Users className="h-10 w-10 text-[#5F6368]" />
                  <p className="mt-3 text-[15px] font-medium text-[#1F1F1F]">
                    Brak udostępnionych plików i folderów z kodem
                  </p>
                  <p className="mt-1 max-w-sm text-[13px] text-[#5F6368]">
                    Kliknij „Nowy folder z kodem” powyżej, albo poczekaj na pliki udostępnione na Twój adres e-mail.
                  </p>
                </>
              ) : isInsideCollection && activeCollection ? (
                <>
                  <FolderHeart className="h-10 w-10 text-[#0B57D0]" />
                  <p className="mt-3 text-[15px] font-medium text-[#1F1F1F]">
                    Ten folder z kodem jest pusty
                  </p>
                  <p className="mt-1 max-w-md text-[13px] text-[#5F6368]">
                    Pliki dodane z urządzenia zapiszą się wyłącznie w tym folderze (nie zajmą Dysku Google). Pliki z Dysku zostaną tu bezpiecznie zduplikowane.
                  </p>
                  <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        directUploadCollectionRef.current = activeCollection.id;
                        directUploadCollectionSubfolderRef.current =
                          currentCollectionFolder?.id || null;
                        triggerFilePicker();
                      }}
                      className="inline-flex min-h-[44px] sm:min-h-0 items-center gap-2 rounded-full bg-[#0B57D0] px-5 py-2 text-[13px] font-medium text-white hover:bg-[#0842A0]"
                    >
                      <Upload className="h-4 w-4" />
                      Prześlij zdjęcia lub pliki
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        directUploadCollectionRef.current = activeCollection.id;
                        directUploadCollectionSubfolderRef.current =
                          currentCollectionFolder?.id || null;
                        triggerFolderPicker();
                      }}
                      className="inline-flex min-h-[44px] sm:min-h-0 items-center gap-2 rounded-full border border-[#C4C7C5] bg-white px-5 py-2 text-[13px] font-medium text-[#1F1F1F] hover:bg-[#F0F4F9]"
                    >
                      <FolderInput className="h-4 w-4" />
                      Prześlij cały folder
                    </button>
                  </div>
                </>
              ) : isStarredRoot ? (
                <>
                  <Star className="h-10 w-10 text-[#F29900]" />
                  <p className="mt-3 text-[15px] font-medium text-[#1F1F1F]">
                    Brak oznaczonych gwiazdką zdjęć i plików
                  </p>
                  <p className="mt-1 max-w-sm text-[13px] text-[#5F6368]">
                    Kliknij gwiazdkę na zdjęciu, pliku lub w menu ⋮, aby dodać je do tej zakładki.
                  </p>
                </>
              ) : activeSourceFiles.length > 0 && (typeFilter !== 'all' || searchQuery.trim()) ? (
                <>
                  <Search className="h-9 w-9 text-[#5F6368]" />
                  <p className="mt-3 text-[15px] font-medium text-[#1F1F1F]">
                    Brak wyników dla wybranego filtra
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      setTypeFilter('all');
                      onSearchChange('');
                    }}
                    className="mt-3 rounded-full border border-[#C4C7C5] bg-white px-4 py-1.5 text-xs font-medium text-[#0B57D0] hover:bg-[#EDF2FA]"
                  >
                    Wyczyść filtry
                  </button>
                </>
              ) : (
                <>
                  <p className="text-[15px] font-medium text-[#1F1F1F]">Brak plików w tym widoku</p>
                  <button
                    type="button"
                    onClick={() => triggerFilePicker()}
                    className="mt-3 inline-flex items-center gap-2 rounded-full bg-[#0B57D0] px-5 py-2 text-[13px] font-medium text-white hover:bg-[#0842A0]"
                  >
                    <Upload className="h-4 w-4" />
                    Prześlij plik
                  </button>
                </>
              )}
            </div>
            )
          ) : (
            <div className="space-y-4">
              {oauthMissingAccounts.length > 0 &&
                !isSharedRoot &&
                !isStarredRoot &&
                !isInsideCollection &&
                onConnectDriveOAuth && (
                  <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-2xl border border-[#FAD2CF] bg-[#FEF7E0] px-4 py-2.5 text-xs text-[#1F1F1F]">
                    <div className="flex min-w-0 items-center gap-2">
                      <Cloud className="h-4 w-4 shrink-0 text-[#B06000]" />
                      <span className="font-medium text-[#5F4B00]">
                        {oauthMissingAccounts.length === 1
                          ? `Konto ${oauthMissingAccounts[0].email?.trim() || oauthMissingAccounts[0].name} wymaga ponownego połączenia z Dyskiem Google, aby wyświetlić jego pliki.`
                          : `Część kont (${oauthMissingAccounts.length}) wymaga ponownego połączenia z Dyskiem Google, aby wyświetlić ich pliki.`}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {oauthMissingAccounts.map((acc) => (
                        <button
                          key={acc.id}
                          type="button"
                          onClick={() => onConnectDriveOAuth(acc.id)}
                          className="rounded-full bg-[#0B57D0] px-3 py-1 text-[11px] font-medium text-white hover:bg-[#0842A0]"
                        >
                          {acc.email?.trim() ? `Połącz ${acc.email.trim()}` : `Połącz ${acc.name}`}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              {viewMode === 'grid' ? (
            <div className="space-y-6">
              {/* Foldery Grid (Google Drive #F0F4F9 pills) */}
              {folderItems.length > 0 && (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4">
                  {folderItems.map((folder) => {
                    const isDragTarget = dragTargetFolder?.id === folder.id;
                    const accId = folder.sourceAccountId || currentCrumb?.accountId || '';
                    const effectiveFolderId = getEffectiveDriveId(folder);
                    const isSelected = selectedIds.has(folder.id);
                    const isStarred = starredIds.has(folder.id);
                    const isBeingDragged = draggingItemIds.has(folder.id);

                    return (
                      <div
                        key={folder.id}
                        draggable={!isDriveRoot}
                        onDragStart={(e) => {
                          if (isDriveRoot) {
                            e.preventDefault();
                            return;
                          }
                          startInternalDrag(e, folder);
                        }}
                        onDragEnd={endInternalDrag}
                        onMouseDown={(e) => {
                          if (e.shiftKey) e.preventDefault();
                        }}
                        onClick={(e) => handleSelectItem(e, folder)}
                        onDoubleClick={(e) => handleOpenItem(e, folder)}
                        onDragOver={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          if (isInternalDragActive(e)) {
                            const isCopy = e.altKey;
                            if (!canDropInternalIntoFolder(effectiveFolderId, isCopy)) {
                              e.dataTransfer.dropEffect = 'none';
                              return;
                            }
                            e.dataTransfer.dropEffect = isCopy ? 'copy' : 'move';
                            if (dragTargetFolder?.id !== folder.id) {
                              setDragTargetFolder({
                                id: folder.id,
                                name: folder.name,
                                accountId: accId,
                              });
                            }
                            scheduleDragHoverNav(`folder-${folder.id}`, 650, () => {
                              setDragTargetFolder(null);
                              openFolderDuringDrag(folder);
                            });
                            return;
                          }
                          setIsDraggingOver(true);
                          if (dragTargetFolder?.id !== folder.id) {
                            setDragTargetFolder({
                              id: folder.id,
                              name: folder.name,
                              accountId: accId,
                            });
                          }
                        }}
                        onDragLeave={(e) => {
                          e.stopPropagation();
                          if (
                            e.relatedTarget instanceof Node &&
                            e.currentTarget.contains(e.relatedTarget)
                          ) {
                            return;
                          }
                          if (dragTargetFolder?.id === folder.id) {
                            setDragTargetFolder(null);
                          }
                          cancelDragHoverNav(`folder-${folder.id}`);
                        }}
                        onDrop={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          cancelDragHoverNav();
                          if (isInternalDragActive(e)) {
                            handleDropInternalOntoFolder(
                              effectiveFolderId,
                              folder.name,
                              accId,
                              e.altKey ? 'copy' : 'move'
                            );
                            return;
                          }
                          dragCounterRef.current = 0;
                          setIsDraggingOver(false);
                          setDragTargetFolder(null);
                          processExternalDrop(e.dataTransfer, {
                            id: effectiveFolderId,
                            name: folder.name,
                            accountId: accId,
                            ...(folder.splitTargets ? { splitTargets: folder.splitTargets } : {}),
                          });
                        }}
                        className={`group relative flex cursor-pointer select-none items-center justify-between gap-2 rounded-xl px-3.5 py-2.5 transition-colors ${
                          isBeingDragged
                            ? 'opacity-50 ring-1 ring-[#0B57D0]'
                            : isDragTarget
                            ? 'bg-[#D3E3FD] ring-2 ring-[#0B57D0]'
                            : isSelected
                            ? 'bg-[#C2E7FF] ring-2 ring-[#0B57D0]'
                            : 'bg-[#F0F4F9] hover:bg-[#E1E5EA]'
                        }`}
                        title={`${folder.name} (kliknij 2×, aby otworzyć)`}
                      >
                        <div className="flex min-w-0 flex-1 items-center gap-3 text-left">
                          <Folder
                            className={`h-5 w-5 shrink-0 ${
                              isSelected
                                ? 'fill-[#001D35] text-[#001D35]'
                                : 'fill-[#444746] text-[#444746]'
                            }`}
                          />
                          <div className="min-w-0">
                            <span
                              className={`block truncate text-[13px] font-medium ${
                                isSelected ? 'text-[#001D35]' : 'text-[#1F1F1F]'
                              }`}
                            >
                              {folder.name}
                            </span>
                            {folder.sharedByEmail ? (
                              <span className="block truncate text-[10px] text-[#0B57D0]">
                                Od: {folder.sharedByEmail}
                              </span>
                            ) : null}
                          </div>
                        </div>

                        <div
                          className="relative flex items-center gap-0.5 shrink-0"
                          onClick={(e) => e.stopPropagation()}
                          onDoubleClick={(e) => e.stopPropagation()}
                        >
                          {onToggleStar && (
                            <button
                              type="button"
                              onClick={() => onToggleStar(folder)}
                              aria-label={isStarred ? 'Usuń gwiazdkę' : 'Dodaj gwiazdkę'}
                              title={isStarred ? 'Usuń z oznaczonych gwiazdką' : 'Dodaj gwiazdkę'}
                              className={`flex h-7 w-7 items-center justify-center rounded-full transition-opacity hover:bg-black/10 ${
                                isStarred
                                  ? 'text-[#F29900] opacity-100'
                                  : 'text-[#5F6368] opacity-100 sm:opacity-0 sm:group-hover:opacity-100'
                              }`}
                            >
                              <Star className={`h-4 w-4 ${isStarred ? 'fill-[#F29900]' : ''}`} />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={(e) => {
                              const rect = e.currentTarget.getBoundingClientRect();
                              const key = `folder:${folder.id}`;
                              setOpenCardMenu((prev) =>
                                prev?.key === key
                                  ? null
                                  : {
                                      key,
                                      item: folder,
                                      accId,
                                      anchorRect: {
                                        top: rect.top,
                                        bottom: rect.bottom,
                                        left: rect.left,
                                        right: rect.right,
                                      },
                                    }
                              );
                            }}
                            aria-label="Więcej opcji"
                            className="flex h-7 w-7 items-center justify-center rounded-full text-[#444746] hover:bg-black/10"
                          >
                            <MoreVertical className="h-4 w-4" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Pliki Grid (Google Drive #F0F4F9 cards with white thumbnail frame, #C2E7FF + #0B57D0 when selected) */}
              {fileItems.length > 0 && (
                <div className="grid grid-cols-2 gap-2.5 sm:gap-3.5 md:grid-cols-3 lg:grid-cols-4">
                  {fileItems.map((item) => {
                    const { Icon, colorClass } = getFileIconMeta(
                      item.mimeType,
                      item.name,
                      item.shortcutDetails
                    );
                    const accId = item.sourceAccountId || currentCrumb?.accountId || '';
                    const isSelected = selectedIds.has(item.id);
                    const isStarred = starredIds.has(item.id);
                    const isBeingDragged = draggingItemIds.has(item.id);

                    return (
                      <div
                        key={item.id}
                        draggable
                        onDragStart={(e) => startInternalDrag(e, item)}
                        onDragEnd={endInternalDrag}
                        onMouseDown={(e) => {
                          if (e.shiftKey) e.preventDefault();
                        }}
                        onClick={(e) => handleSelectItem(e, item)}
                        onDoubleClick={(e) => handleOpenItem(e, item)}
                        title={`${item.name} (przeciągnij do folderu lub na dysk, kliknij 2×, aby otworzyć)`}
                        className={`group relative flex cursor-pointer select-none flex-col rounded-xl p-2.5 transition-colors ${
                          isBeingDragged
                            ? 'opacity-50 ring-1 ring-[#0B57D0]'
                            : isSelected
                            ? 'bg-[#C2E7FF] ring-2 ring-[#0B57D0]'
                            : 'bg-[#F0F4F9] hover:bg-[#E1E5EA]'
                        }`}
                      >
                        <div className="mb-2 flex items-center justify-between gap-1 px-1">
                          <div className="flex min-w-0 flex-1 items-center gap-2 text-left">
                            <Icon className={`h-4 w-4 shrink-0 ${colorClass}`} />
                            <div className="min-w-0 flex-1">
                              <span
                                className={`block truncate text-[13px] font-medium ${
                                  isSelected ? 'text-[#001D35]' : 'text-[#1F1F1F]'
                                }`}
                              >
                                {item.name}
                              </span>
                              {item.sharedByEmail && (
                                <span className="block truncate text-[10px] text-[#0B57D0]">
                                  Od: {item.sharedByEmail}
                                </span>
                              )}
                            </div>
                          </div>

                          <div
                            className="relative flex items-center gap-0.5 shrink-0"
                            onClick={(e) => e.stopPropagation()}
                            onDoubleClick={(e) => e.stopPropagation()}
                          >
                            {onToggleStar && (
                              <button
                                type="button"
                                onClick={() => onToggleStar(item)}
                                aria-label={isStarred ? 'Usuń gwiazdkę' : 'Dodaj gwiazdkę'}
                                title={
                                  isStarred ? 'Usuń z oznaczonych gwiazdką' : 'Dodaj gwiazdkę'
                                }
                                className={`flex h-7 w-7 items-center justify-center rounded-full transition-opacity hover:bg-black/10 ${
                                  isStarred
                                    ? 'text-[#F29900] opacity-100'
                                    : 'text-[#5F6368] opacity-100 sm:opacity-0 sm:group-hover:opacity-100'
                                }`}
                              >
                                <Star
                                  className={`h-4 w-4 ${isStarred ? 'fill-[#F29900]' : ''}`}
                                />
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={(e) => {
                                const rect = e.currentTarget.getBoundingClientRect();
                                const key = `file:${item.id}`;
                                setOpenCardMenu((prev) =>
                                  prev?.key === key
                                    ? null
                                    : {
                                        key,
                                        item,
                                        accId,
                                        anchorRect: {
                                          top: rect.top,
                                          bottom: rect.bottom,
                                          left: rect.left,
                                          right: rect.right,
                                        },
                                      }
                                );
                              }}
                              aria-label="Więcej działań"
                              className="flex h-7 w-7 items-center justify-center rounded-full text-[#444746] hover:bg-black/10"
                            >
                              <MoreVertical className="h-4 w-4" />
                            </button>
                          </div>
                        </div>

                        <UnifiedThumbnail file={item} />
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          ) : (
            /* Google Drive List View */
            <table className="w-full table-fixed border-collapse text-left text-[13px]">
              <thead className="sticky top-0 z-10 border-b border-[#E1E3E1] bg-white text-[12px] font-medium text-[#444746]">
                <tr>
                  <th className="py-2.5 pl-3 pr-2 font-medium">
                    <button
                      type="button"
                      onClick={() => {
                        if (sortBy === 'name') setSortAsc((prev) => !prev);
                        else {
                          setSortBy('name');
                          setSortAsc(true);
                        }
                      }}
                      className="inline-flex items-center gap-1.5 hover:text-[#1F1F1F]"
                    >
                      <span>Nazwa</span>
                      {sortBy === 'name' &&
                        (sortAsc ? (
                          <ArrowUp className="h-3.5 w-3.5" />
                        ) : (
                          <ArrowDown className="h-3.5 w-3.5" />
                        ))}
                    </button>
                  </th>
                  <th className="hidden w-44 px-2 py-2.5 font-medium sm:table-cell">
                    <button
                      type="button"
                      onClick={() => {
                        if (sortBy === 'account') setSortAsc((prev) => !prev);
                        else {
                          setSortBy('account');
                          setSortAsc(true);
                        }
                      }}
                      className="inline-flex items-center gap-1 hover:text-[#1F1F1F]"
                    >
                      <span>Konto</span>
                      {sortBy === 'account' &&
                        (sortAsc ? (
                          <ArrowUp className="h-3.5 w-3.5" />
                        ) : (
                          <ArrowDown className="h-3.5 w-3.5" />
                        ))}
                    </button>
                  </th>
                  <th className="hidden w-36 px-2 py-2.5 font-medium lg:table-cell">
                    <button
                      type="button"
                      onClick={() => {
                        if (sortBy === 'modified') setSortAsc((prev) => !prev);
                        else {
                          setSortBy('modified');
                          setSortAsc(false);
                        }
                      }}
                      className="inline-flex items-center gap-1 hover:text-[#1F1F1F]"
                    >
                      <span>Ostatnia modyfikacja</span>
                      {sortBy === 'modified' &&
                        (sortAsc ? (
                          <ArrowUp className="h-3.5 w-3.5" />
                        ) : (
                          <ArrowDown className="h-3.5 w-3.5" />
                        ))}
                    </button>
                  </th>
                  <th className="hidden w-24 px-2 py-2.5 text-right font-medium md:table-cell">
                    <button
                      type="button"
                      onClick={() => {
                        if (sortBy === 'size') setSortAsc((prev) => !prev);
                        else {
                          setSortBy('size');
                          setSortAsc(false);
                        }
                      }}
                      className="inline-flex items-center justify-end gap-1 hover:text-[#1F1F1F]"
                    >
                      <span>Rozmiar pliku</span>
                      {sortBy === 'size' &&
                        (sortAsc ? (
                          <ArrowUp className="h-3.5 w-3.5" />
                        ) : (
                          <ArrowDown className="h-3.5 w-3.5" />
                        ))}
                    </button>
                  </th>
                  <th className="w-36 py-2.5 pl-2 pr-3 text-right font-medium" />
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E1E3E1]">
                {filteredFiles.map((item) => {
                  const folder = isFolder(item.mimeType, item.shortcutDetails);
                  const { Icon, colorClass } = getFileIconMeta(
                    item.mimeType,
                    item.name,
                    item.shortcutDetails
                  );
                  const accId = item.sourceAccountId || currentCrumb?.accountId || '';
                  const effectiveFolderId = folder ? getEffectiveDriveId(item) : '';
                  const isSelected = selectedIds.has(item.id);
                  const isStarred = starredIds.has(item.id);
                  const isBeingDragged = draggingItemIds.has(item.id);
                  const isRowDropTarget = folder && dragTargetFolder?.id === item.id;

                  return (
                    <tr
                      key={item.id}
                      draggable={!(folder && isDriveRoot)}
                      onDragStart={(e) => {
                        if (folder && isDriveRoot) {
                          e.preventDefault();
                          return;
                        }
                        startInternalDrag(e, item);
                      }}
                      onDragEnd={endInternalDrag}
                      onDragOver={
                        folder
                          ? (e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              if (isInternalDragActive(e)) {
                                const isCopy = e.altKey;
                                if (!canDropInternalIntoFolder(effectiveFolderId, isCopy)) {
                                  e.dataTransfer.dropEffect = 'none';
                                  return;
                                }
                                e.dataTransfer.dropEffect = isCopy ? 'copy' : 'move';
                                if (dragTargetFolder?.id !== item.id) {
                                  setDragTargetFolder({
                                    id: item.id,
                                    name: item.name,
                                    accountId: accId,
                                  });
                                }
                                scheduleDragHoverNav(`folder-${item.id}`, 650, () => {
                                  setDragTargetFolder(null);
                                  openFolderDuringDrag(item);
                                });
                                return;
                              }
                              setIsDraggingOver(true);
                              if (dragTargetFolder?.id !== item.id) {
                                setDragTargetFolder({
                                  id: item.id,
                                  name: item.name,
                                  accountId: accId,
                                });
                              }
                            }
                          : undefined
                      }
                      onDragLeave={
                        folder
                          ? (e) => {
                              e.stopPropagation();
                              if (
                                e.relatedTarget instanceof Node &&
                                e.currentTarget.contains(e.relatedTarget)
                              ) {
                                return;
                              }
                              if (dragTargetFolder?.id === item.id) {
                                setDragTargetFolder(null);
                              }
                              cancelDragHoverNav(`folder-${item.id}`);
                            }
                          : undefined
                      }
                      onDrop={
                        folder
                          ? (e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              cancelDragHoverNav();
                              if (isInternalDragActive(e)) {
                                handleDropInternalOntoFolder(
                                  effectiveFolderId,
                                  item.name,
                                  accId,
                                  e.altKey ? 'copy' : 'move'
                                );
                                return;
                              }
                              dragCounterRef.current = 0;
                              setIsDraggingOver(false);
                              setDragTargetFolder(null);
                              processExternalDrop(e.dataTransfer, {
                                id: effectiveFolderId,
                                name: item.name,
                                accountId: accId,
                                ...(item.splitTargets ? { splitTargets: item.splitTargets } : {}),
                              });
                            }
                          : undefined
                      }
                      onMouseDown={(e) => {
                        if (e.shiftKey) e.preventDefault();
                      }}
                      onClick={(e) => handleSelectItem(e, item)}
                      onDoubleClick={(e) => handleOpenItem(e, item)}
                      className={`h-11 cursor-pointer select-none transition-colors ${
                        isBeingDragged
                          ? 'opacity-50'
                          : isRowDropTarget
                          ? 'bg-[#D3E3FD] ring-2 ring-inset ring-[#0B57D0]'
                          : isSelected
                          ? 'bg-[#C2E7FF] text-[#001D35]'
                          : 'hover:bg-[#F0F4F9]'
                      }`}
                    >
                      <td className="py-1.5 pl-3 pr-2">
                        <div className="flex w-full min-w-0 items-center gap-3 text-left">
                          <Icon
                            className={`h-[18px] w-[18px] shrink-0 ${
                              folder ? 'fill-[#444746] text-[#444746]' : colorClass
                            }`}
                          />
                          <div className="min-w-0">
                            <span
                              className={`block truncate font-medium ${
                                isSelected ? 'text-[#001D35]' : 'text-[#1F1F1F]'
                              }`}
                            >
                              {item.name}
                            </span>
                            {item.sharedByEmail && (
                              <span className="block truncate text-[10px] text-[#0B57D0]">
                                Od: {item.sharedByEmail}
                              </span>
                            )}
                          </div>
                        </div>
                      </td>
                      <td className="hidden truncate px-2 py-1.5 text-[#444746] sm:table-cell">
                        {(() => {
                          const targetEmail = (
                            item.sourceAccountEmail ||
                            accounts.find((a) => a.id === accId)?.email ||
                            ''
                          )
                            .trim()
                            .toLowerCase();
                          const ownerEmail = (item.owners?.[0]?.emailAddress || '').trim();
                          const ownerLower = ownerEmail.toLowerCase();
                          const hasOwnerMismatch =
                            !folder &&
                            Boolean(targetEmail) &&
                            Boolean(ownerLower) &&
                            ownerLower !== targetEmail;
                          return (
                            <div className="min-w-0">
                              <span className="block truncate">
                                {item.sharedByEmail
                                  ? item.sharedByEmail
                                  : item.sourceAccountName || currentCrumb?.accountName || 'Ja'}
                              </span>
                              {hasOwnerMismatch && (
                                <span
                                  title={`Właściciel w Google Drive: ${ownerEmail}`}
                                  className="block truncate text-[10px] font-medium text-[#B06000]"
                                >
                                  Właściciel: {ownerEmail}
                                </span>
                              )}
                            </div>
                          );
                        })()}
                      </td>
                      <td className="hidden px-2 py-1.5 text-[#444746] lg:table-cell">
                        {formatDate(item.modifiedTime)}
                      </td>
                      <td className="hidden px-2 py-1.5 text-right text-[#444746] md:table-cell">
                        {folder ? '—' : formatBytes(item.size)}
                      </td>
                      <td
                        className="py-1.5 pl-2 pr-3"
                        onClick={(e) => e.stopPropagation()}
                        onDoubleClick={(e) => e.stopPropagation()}
                      >
                        <div className="relative flex items-center justify-end gap-0.5">
                          {onToggleStar && (
                            <button
                              type="button"
                              onClick={() => onToggleStar(item)}
                              title={isStarred ? 'Usuń gwiazdkę' : 'Dodaj gwiazdkę'}
                              aria-label={isStarred ? 'Usuń gwiazdkę' : 'Dodaj gwiazdkę'}
                              className={`rounded-full p-1.5 hover:bg-black/10 ${
                                isStarred ? 'text-[#F29900]' : 'text-[#444746]'
                              }`}
                            >
                              <Star
                                className={`h-4 w-4 ${isStarred ? 'fill-[#F29900]' : ''}`}
                              />
                            </button>
                          )}
                          {!folder && (
                            <button
                              type="button"
                              onClick={() => void triggerSingleItemDownload(item)}
                              title="Pobierz"
                              className="hidden sm:inline-flex rounded-full p-1.5 text-[#444746] hover:bg-black/10"
                            >
                              <Download className="h-4 w-4" />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => onRenameItem(item)}
                            title="Zmień nazwę"
                            className="hidden sm:inline-flex rounded-full p-1.5 text-[#444746] hover:bg-black/10"
                          >
                            <Pencil className="h-4 w-4" />
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              const rect = e.currentTarget.getBoundingClientRect();
                              const key = `row:${item.id}`;
                              setOpenCardMenu((prev) =>
                                prev?.key === key
                                  ? null
                                  : {
                                      key,
                                      item,
                                      accId,
                                      anchorRect: {
                                        top: rect.top,
                                        bottom: rect.bottom,
                                        left: rect.left,
                                        right: rect.right,
                                      },
                                    }
                              );
                            }}
                            title="Więcej opcji"
                            aria-label="Więcej opcji"
                            className="rounded-full p-1.5 text-[#444746] hover:bg-black/10"
                          >
                            <MoreVertical className="h-4 w-4" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            )}
            </div>
          )}

          {/* Obliczone foldery section at bottom of Oznaczone gwiazdką */}
          {isStarredRoot && savedFolders.length > 0 && (
            <div className="mt-8 space-y-2.5">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-[#5F6368]">
                Obliczone foldery ({savedFolders.length})
              </h3>
              <div className="divide-y divide-[#E1E3E1] rounded-xl border border-[#E1E3E1]">
                {savedFolders.map((folder) => {
                  const isCalculating = calculatingFolderId === folder.id;
                  return (
                    <div
                      key={folder.id}
                      className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 text-[13px] hover:bg-[#F0F4F9]"
                    >
                      <div className="flex min-w-0 flex-1 items-center gap-3">
                        <Folder className="h-5 w-5 shrink-0 fill-[#444746] text-[#444746]" />
                        <div className="min-w-0">
                          <p className="truncate font-medium text-[#1F1F1F]">{folder.name}</p>
                          <p className="truncate text-[12px] text-[#5F6368]">
                            {formatBytes(folder.totalBytes)} · {folder.fileCount} pl. ·{' '}
                            {folder.folderCount} fold.
                          </p>
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => onOpenSavedFolder(folder)}
                          className="inline-flex items-center gap-1.5 rounded-full border border-[#C4C7C5] bg-white px-3 py-1 text-[12px] font-medium text-[#1F1F1F] hover:bg-[#E9EEF6]"
                        >
                          <FolderOpen className="h-3.5 w-3.5" />
                          Otwórz
                        </button>
                        <button
                          type="button"
                          disabled={isCalculating}
                          onClick={() =>
                            onSaveAndCalculateFolder(
                              folder.id,
                              folder.name,
                              folder.parentId,
                              folder.pathLabel,
                              folder.accountId
                            )
                          }
                          aria-label="Przelicz"
                          className="rounded-full p-1.5 text-[#444746] hover:bg-[#E1E5EA]"
                        >
                          {isCalculating ? (
                            <Loader2 className="h-4 w-4 animate-spin" />
                          ) : (
                            <RefreshCw className="h-4 w-4" />
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => onRemoveSavedFolder(folder.id)}
                          aria-label="Usuń z obliczonych"
                          className="rounded-full p-1.5 text-[#444746] hover:bg-[#FCE8E6] hover:text-[#D93025]"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {draggingItemIds.size > 0 && (
          <div className="pointer-events-none fixed bottom-[max(1rem,env(safe-area-inset-bottom))] left-1/2 z-40 max-w-[92vw] -translate-x-1/2 truncate rounded-full bg-[#001D35]/90 px-4 py-2 text-xs font-medium text-white shadow-lg backdrop-blur-xs">
            {hoverNavTargetKey
              ? `Przeciągasz (${draggingItemIds.size}) · Otwieranie docelowego miejsca...`
              : `Przeciągasz ${draggingItemIds.size} elem. · Przytrzymaj nad ścieżką lub folderem, aby wejść · Alt = kopiuj`}
          </div>
        )}
      </section>

      {/* Mobile Floating Action Button (+ Nowy) anchored above iPhone home indicator */}
      {activeNav !== 'storage' && (
        <div
          className="fixed right-4 bottom-[max(1.25rem,env(safe-area-inset-bottom))] z-30 md:hidden"
          onClick={(e) => e.stopPropagation()}
        >
          {fabMenuOpen && (
            <div className="mb-2 w-52 rounded-2xl border border-[#E1E3E1] bg-white py-2 text-[14px] text-[#1F1F1F] shadow-2xl">
              <button
                type="button"
                onClick={() => triggerFilePicker()}
                className="flex w-full items-center gap-3 px-4 py-2.5 text-left hover:bg-[#F0F4F9]"
              >
                <Upload className="h-4 w-4 text-[#444746]" />
                <span>Prześlij plik</span>
              </button>
              <button
                type="button"
                onClick={() => triggerFolderPicker()}
                className="flex w-full items-center gap-3 px-4 py-2.5 text-left hover:bg-[#F0F4F9]"
              >
                <FolderInput className="h-4 w-4 text-[#444746]" />
                <span>Prześlij folder</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setFabMenuOpen(false);
                  if (!serviceConfigured || validAccounts.length === 0) {
                    onOpenSetupModal();
                  } else {
                    onRequestCreateFolder();
                  }
                }}
                className="flex w-full items-center gap-3 px-4 py-2.5 text-left hover:bg-[#F0F4F9]"
              >
                <FolderPlus className="h-4 w-4 text-[#444746]" />
                <span>Nowy folder</span>
              </button>
              {onCreateSharedCollection && (
                <button
                  type="button"
                  onClick={() => {
                    setFabMenuOpen(false);
                    onCreateSharedCollection();
                  }}
                  className="flex w-full items-center gap-3 px-4 py-2.5 text-left hover:bg-[#EDF2FA]"
                >
                  <FolderHeart className="h-4 w-4 text-[#0B57D0]" />
                  <span className="font-medium text-[#0B57D0]">Folder z kodem</span>
                </button>
              )}
            </div>
          )}
          <button
            type="button"
            onClick={() => setFabMenuOpen((prev) => !prev)}
            aria-label="Nowy element"
            className="ml-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-[#C2E7FF] text-[#001D35] shadow-[0_4px_12px_rgba(60,64,67,0.3)] transition-transform active:scale-95"
          >
            <Plus className="h-6 w-6" />
          </button>
        </div>
      )}

      {openCardMenu && (() => {
        const effectiveMenuFolderId = getEffectiveDriveId(openCardMenu.item);
        const menuIsFolder = isFolder(openCardMenu.item.mimeType, openCardMenu.item.shortcutDetails);
        return (
        <ItemContextMenu
          item={openCardMenu.item}
          anchorRect={openCardMenu.anchorRect}
          validAccounts={validAccounts}
          storageMap={storageMap}
          savedInfo={
            menuIsFolder
              ? savedFolderMap.get(effectiveMenuFolderId) || savedFolderMap.get(openCardMenu.item.id)
              : undefined
          }
          folderStats={menuIsFolder ? folderStatsCache[effectiveMenuFolderId] || null : null}
          folderStatsLoading={menuIsFolder && folderStatsLoadingId === effectiveMenuFolderId}
          isStarred={starredIds.has(openCardMenu.item.id)}
          isCalculating={calculatingFolderId === openCardMenu.item.id}
          currentCrumbId={currentCrumb?.id || ''}
          onClose={() => setOpenCardMenu(null)}
          onOpenItem={() => {
            const target = openCardMenu.item;
            if (isFolder(target.mimeType, target.shortcutDetails)) {
              if (isInsideCollection && activeCollection) {
                const list = currentCollectionFolder
                  ? currentCollectionFolder.children || []
                  : activeCollection.items;
                const matched = list.find((c) => c.id === target.id);
                if (matched) {
                  setCollectionSubfolderStack((prev) => [...prev, matched]);
                  return;
                }
              }
              onNavigateFolder(target);
            } else {
              onPreviewItem(target, filteredFiles);
            }
          }}
          onToggleStar={onToggleStar ? () => onToggleStar(openCardMenu.item) : undefined}
          onDownloadWithoutZip={
            menuIsFolder && isInsideCollection && activeCollection
              ? () => {
                  const hit = findCollectionNodeById(
                    activeCollection.items,
                    openCardMenu.item.id
                  );
                  if (hit) {
                    triggerNonZipCollectionDownload(activeCollection, [hit], hit.name);
                  }
                }
              : undefined
          }
          onDownloadAsZip={
            menuIsFolder && onDownloadZipItems
              ? () => onDownloadZipItems([openCardMenu.item], formatDualDriveZipName())
              : undefined
          }
          onAddToSharedCollection={
            onAddItemsToSharedCollection
              ? () => onAddItemsToSharedCollection([openCardMenu.item])
              : undefined
          }
          onRemoveFromCollection={
            isInsideCollection &&
            activeCollection &&
            onRemoveItemFromSharedCollection
              ? () => onRemoveItemFromSharedCollection(activeCollection.id, openCardMenu.item.id)
              : undefined
          }
          onTriggerUploadToFolder={
            isFolder(openCardMenu.item.mimeType, openCardMenu.item.shortcutDetails)
              ? () =>
                  triggerFilePicker({
                    id: openCardMenu.item.shortcutDetails?.targetId || openCardMenu.item.id,
                    name: openCardMenu.item.name,
                    accountId: openCardMenu.accId,
                    ...(openCardMenu.item.splitTargets
                      ? { splitTargets: openCardMenu.item.splitTargets }
                      : {}),
                  })
              : undefined
          }
          onTriggerFolderUploadToFolder={
            isFolder(openCardMenu.item.mimeType, openCardMenu.item.shortcutDetails)
              ? () =>
                  triggerFolderPicker({
                    id: openCardMenu.item.shortcutDetails?.targetId || openCardMenu.item.id,
                    name: openCardMenu.item.name,
                    accountId: openCardMenu.accId,
                    ...(openCardMenu.item.splitTargets
                      ? { splitTargets: openCardMenu.item.splitTargets }
                      : {}),
                  })
              : undefined
          }
          onSaveAndCalculateFolder={
            isFolder(openCardMenu.item.mimeType, openCardMenu.item.shortcutDetails)
              ? () =>
                  onSaveAndCalculateFolder(
                    openCardMenu.item.shortcutDetails?.targetId || openCardMenu.item.id,
                    openCardMenu.item.name,
                    currentCrumb?.id || '',
                    `/${openCardMenu.item.name}`,
                    openCardMenu.accId
                  )
              : undefined
          }
          onRenameItem={() => onRenameItem(openCardMenu.item)}
          onDuplicateItem={() => onDuplicateItem(openCardMenu.item)}
          onShareItem={() => onShareItem(openCardMenu.item)}
          onShowFileInfo={() => onShowFileInfo(openCardMenu.item)}
          onCopyLink={() => {
            if (onCopyLink) onCopyLink([openCardMenu.item]);
          }}
          onTransferItems={(targetAccountId, mode) =>
            onTransferItems?.([openCardMenu.item], targetAccountId, mode)
          }
          onDeleteItem={() => onDeleteItem(openCardMenu.item)}
        />
        );
      })()}

      {limitsModalOpen && (
        <StorageLimitsModal
          accounts={accounts}
          storageMap={storageMap}
          onSave={onUpdateAccountLimits}
          onClose={() => setLimitsModalOpen(false)}
        />
      )}

      {nonZipBatch && (
        <MultiFileDownloadModal
          title={nonZipBatch.title}
          items={nonZipBatch.items}
          onClose={() => setNonZipBatch(null)}
        />
      )}
    </div>
  );
}
