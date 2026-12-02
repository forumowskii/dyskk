import { useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  BookmarkCheck,
  BookmarkPlus,
  Calculator,
  ChevronDown,
  ChevronRight,
  Database,
  Download,
  Eye,
  FolderCog,
  FolderOpen,
  FolderPlus,
  HardDrive,
  Loader2,
  Pencil,
  RefreshCw,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type {
  BreadcrumbItem,
  DriveAccountConfig,
  DriveFile,
  PaneSide,
  SavedFolderRecord,
  ViewMode,
} from '../types/drive';
import { isBrowserOnlyDriveMode } from '../firebase';
import {
  downloadAuthorizedFile,
  hasThumbnailFailed,
  useAuthorizedMediaUrl,
} from '../utils/authorizedMedia';
import {
  extractFolderIdFromInput,
  formatBytes,
  formatDate,
  getFileIconMeta,
  getSafeGoogleThumbnailUrl,
  isFolder,
  isHeicFile,
  isPreviewable,
} from '../utils/formatters';

interface DrivePaneProps {
  side: PaneSide;
  viewMode: ViewMode;
  serviceConfigured: boolean;
  accounts: DriveAccountConfig[];
  selectedAccount: DriveAccountConfig | null;
  otherAccount: DriveAccountConfig | null;
  otherRootConfigured: boolean;
  breadcrumbs: BreadcrumbItem[];
  files: DriveFile[];
  savedFolders: SavedFolderRecord[];
  calculatingFolderId: string | null;
  loading: boolean;
  error: string | null;
  searchQuery: string;
  searchScope: 'folder' | 'everywhere';
  onSelectAccount: (accountId: string) => void;
  onSearchChange: (q: string) => void;
  onSearchScopeChange: (scope: 'folder' | 'everywhere') => void;
  onQuickUpdateFolderId: (accountId: string, folderId: string) => void;
  onOpenSetupModal: () => void;
  onNavigateFolder: (folder: DriveFile) => void;
  onNavigateBreadcrumb: (index: number) => void;
  onNavigateUp: () => void;
  onRefresh: () => void;
  onCreateFolder: () => void;
  onUploadFiles: (
    files: FileList | File[],
    overrideFolderId?: string,
    overrideFolderName?: string
  ) => void;
  onSaveAndCalculateFolder: (
    folderId: string,
    folderName: string,
    parentId: string,
    pathLabel: string
  ) => void;
  onOpenSavedFolder: (folder: SavedFolderRecord) => void;
  onRemoveSavedFolder: (folderId: string) => void;
  onRenameItem: (file: DriveFile) => void;
  onDeleteItem: (file: DriveFile) => void;
  onPreviewItem: (file: DriveFile) => void;
  onTransferItem: (file: DriveFile, mode: 'copy' | 'move') => void;
}

function GridThumbnail({
  file,
  previewOk,
  onClick,
}: {
  file: DriveFile;
  previewOk: boolean;
  onClick: () => void;
}) {
  const [thumbImgFailed, setThumbImgFailed] = useState(false);
  const [directThumbFailed, setDirectThumbFailed] = useState(false);

  const browserOnly = isBrowserOnlyDriveMode();
  const directThumbUrl =
    browserOnly && !directThumbFailed
      ? getSafeGoogleThumbnailUrl(file.thumbnailLink, 480)
      : null;

  const heic = isHeicFile(file.mimeType, file.name);
  const skipKnownFailedThumb = heic && hasThumbnailFailed(file.id);

  const { objectUrl, loading, error } = useAuthorizedMediaUrl(
    !directThumbUrl && !skipKnownFailedThumb
      ? `/api/drive/thumbnail/${encodeURIComponent(file.id)}?size=480`
      : null,
    { fileName: file.name, mimeType: file.mimeType, heicQuality: 0.78, maxDimension: 640 }
  );

  const numericSize = Number(file.size) || 0;
  const shouldDecodeHeicFallback =
    heic &&
    (directThumbFailed || skipKnownFailedThumb || (!directThumbUrl && (error || thumbImgFailed))) &&
    numericSize <= 25 * 1024 * 1024;
  const heicFallback = useAuthorizedMediaUrl(
    shouldDecodeHeicFallback ? `/api/drive/preview/${encodeURIComponent(file.id)}` : null,
    { fileName: file.name, mimeType: file.mimeType, heicQuality: 0.78, maxDimension: 640 }
  );
  const activeThumbUrl =
    directThumbUrl || (!thumbImgFailed && objectUrl) || heicFallback.objectUrl;
  const isWaiting =
    (!directThumbUrl && loading) || (shouldDecodeHeicFallback && heicFallback.loading);
  const { Icon, colorClass, label } = getFileIconMeta(file.mimeType, file.name);

  return (
    <button
      type="button"
      onClick={onClick}
      className="group/thumb relative flex h-36 w-full items-center justify-center overflow-hidden rounded border border-slate-800/80 bg-[#0B0F17] focus:outline-none focus-visible:ring-1 focus-visible:ring-blue-500"
      title={previewOk ? `Kliknij, aby otworzyć podgląd: ${file.name}` : file.name}
    >
      {activeThumbUrl ? (
        <img
          src={activeThumbUrl}
          alt={file.name}
          referrerPolicy={activeThumbUrl === directThumbUrl ? 'no-referrer' : undefined}
          onError={() => {
            if (directThumbUrl && activeThumbUrl === directThumbUrl && !directThumbFailed) {
              setDirectThumbFailed(true);
            } else if (objectUrl && activeThumbUrl === objectUrl && !thumbImgFailed) {
              setThumbImgFailed(true);
            }
          }}
          className="pointer-events-none h-full w-full select-none object-cover transition-transform duration-200 group-hover/thumb:scale-[1.03]"
        />
      ) : isWaiting ? (
        <div className="h-full w-full animate-pulse bg-slate-800/40" />
      ) : (
        <div className="flex flex-col items-center justify-center gap-2 p-3 text-center">
          <Icon className={`h-9 w-9 ${colorClass}`} />
          <span className="text-[11px] font-medium text-slate-400">{label}</span>
        </div>
      )}
    </button>
  );
}

export function DrivePane({
  side,
  viewMode,
  serviceConfigured,
  accounts,
  selectedAccount,
  otherAccount,
  otherRootConfigured,
  breadcrumbs,
  files,
  savedFolders,
  calculatingFolderId,
  loading,
  error,
  searchQuery,
  searchScope,
  onSelectAccount,
  onSearchChange,
  onSearchScopeChange,
  onQuickUpdateFolderId,
  onOpenSetupModal,
  onNavigateFolder,
  onNavigateBreadcrumb,
  onNavigateUp,
  onRefresh,
  onCreateFolder,
  onUploadFiles,
  onSaveAndCalculateFolder,
  onOpenSavedFolder,
  onRemoveSavedFolder,
  onRenameItem,
  onDeleteItem,
  onPreviewItem,
  onTransferItem,
}: DrivePaneProps) {
  const [editingRoot, setEditingRoot] = useState(false);
  const [rootDraft, setRootDraft] = useState(selectedAccount?.folderId || '');
  const [isDraggingOver, setIsDraggingOver] = useState(false);
  const [dragTargetFolder, setDragTargetFolder] = useState<{ id: string; name: string } | null>(
    null
  );
  const [savedDrawerOpen, setSavedDrawerOpen] = useState(false);

  const dragCounterRef = useRef(0);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const pendingUploadTargetRef = useRef<{ id: string; name: string } | null>(null);

  const rootFolderId = selectedAccount?.folderId || '';
  const currentFolder = breadcrumbs[breadcrumbs.length - 1];
  const currentFolderId = currentFolder?.id || rootFolderId;
  const currentPathLabel =
    breadcrumbs.length > 0
      ? `/${breadcrumbs.map((b) => b.name).join('/')}`
      : selectedAccount?.pathLabel || '';
  const savedFolderMap = new Map(savedFolders.map((f) => [f.id, f]));
  const currentSavedRecord = currentFolderId ? savedFolderMap.get(currentFolderId) : undefined;

  const isLeft = side === 'left';
  const accentText = isLeft ? 'text-blue-400' : 'text-emerald-400';
  const accentFocus = isLeft ? 'focus:border-blue-500' : 'focus:border-emerald-500';
  const accentButton = isLeft
    ? 'bg-blue-600 hover:bg-blue-500 text-white'
    : 'bg-emerald-600 hover:bg-emerald-500 text-white';

  const totalVisibleBytes = files.reduce((sum, f) => {
    const n = Number(f.size);
    return Number.isFinite(n) ? sum + n : sum;
  }, 0);

  const folderItems = files.filter((f) => isFolder(f.mimeType));
  const fileItems = files.filter((f) => !isFolder(f.mimeType));

  const otherAccountIndex = otherAccount
    ? accounts.findIndex((a) => a.id === otherAccount.id) + 1
    : 0;
  const otherLabel = otherAccount
    ? `#${otherAccountIndex} ${otherAccount.name}${otherAccount.email ? ` (${otherAccount.email})` : ''}`
    : isLeft
    ? 'Prawy panel'
    : 'Lewy panel';

  const triggerUploadForTarget = (folderId?: string, folderName?: string) => {
    pendingUploadTargetRef.current = folderId ? { id: folderId, name: folderName || 'Folder' } : null;
    fileInputRef.current?.click();
  };

  const handleSaveInlineRoot = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedAccount) return;
    const cleaned = extractFolderIdFromInput(rootDraft);
    onQuickUpdateFolderId(selectedAccount.id, cleaned);
    setEditingRoot(false);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    dragCounterRef.current = 0;
    setIsDraggingOver(false);
    const target = dragTargetFolder;
    setDragTargetFolder(null);
    if (!serviceConfigured) return;
    const destId = target?.id || currentFolderId;
    if (!destId) return;
    const dropped = e.dataTransfer?.files ? Array.from(e.dataTransfer.files) : [];
    if (dropped.length > 0) {
      onUploadFiles(dropped, target?.id, target?.name);
    }
  };

  return (
    <section
      onDragEnter={(e) => {
        e.preventDefault();
        dragCounterRef.current += 1;
        if (serviceConfigured && currentFolderId) {
          setIsDraggingOver(true);
        }
      }}
      onDragOver={(e) => {
        e.preventDefault();
        if (serviceConfigured && currentFolderId) {
          setIsDraggingOver(true);
        }
      }}
      onDragLeave={(e) => {
        e.preventDefault();
        dragCounterRef.current = Math.max(0, dragCounterRef.current - 1);
        if (dragCounterRef.current === 0) {
          setIsDraggingOver(false);
          setDragTargetFolder(null);
        }
      }}
      onDrop={handleDrop}
      className={`relative flex h-full min-h-[560px] flex-col overflow-hidden rounded-lg border bg-[#111827] transition-colors ${
        isDraggingOver ? 'border-blue-500 ring-1 ring-blue-500/40' : 'border-slate-800'
      }`}
    >
      {/* Hidden file input for upload (supports current folder or specific subfolder target) */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => {
          const picked = e.target.files ? Array.from(e.target.files) : [];
          e.target.value = '';
          if (picked.length > 0) {
            const target = pendingUploadTargetRef.current;
            pendingUploadTargetRef.current = null;
            onUploadFiles(picked, target?.id, target?.name);
          }
        }}
      />

      {/* Pane Header */}
      <div className="border-b border-slate-800 bg-[#141C2B] px-4 py-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          {/* Account Switcher Dropdown */}
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <HardDrive className={`h-4 w-4 shrink-0 ${accentText}`} />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-400 whitespace-nowrap shrink-0">
                  {isLeft ? 'Panel 1' : 'Panel 2'}
                </span>
                {accounts.length > 0 ? (
                  <select
                    value={selectedAccount?.id || ''}
                    onChange={(e) => onSelectAccount(e.target.value)}
                    aria-label={
                      isLeft ? 'Wybierz konto dla lewego panelu' : 'Wybierz konto dla prawego panelu'
                    }
                    className={`min-w-0 max-w-full flex-1 truncate rounded border border-slate-700/80 bg-[#0B0F17] px-2.5 py-1 text-xs font-medium text-slate-100 focus:outline-none ${accentFocus}`}
                  >
                    {accounts.map((acc, idx) => (
                      <option key={acc.id} value={acc.id}>
                        #{idx + 1} · {acc.name}
                        {acc.email ? ` (${acc.email})` : ''}
                        {acc.pathLabel ? ` — ${acc.pathLabel}` : ''}
                      </option>
                    ))}
                  </select>
                ) : (
                  <span className="text-xs text-slate-400">Brak zapisanych kont</span>
                )}
              </div>
              {selectedAccount && (selectedAccount.email || selectedAccount.pathLabel) && (
                <p className="mt-1 truncate text-[11px] text-slate-400">
                  {selectedAccount.email && <span>{selectedAccount.email}</span>}
                  {selectedAccount.email && selectedAccount.pathLabel && (
                    <span aria-hidden="true"> · </span>
                  )}
                  {selectedAccount.pathLabel && (
                    <span className="font-mono text-slate-500">{selectedAccount.pathLabel}</span>
                  )}
                </p>
              )}
            </div>
          </div>

          {/* Pane Actions */}
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => {
                if (!selectedAccount) {
                  onOpenSetupModal();
                  return;
                }
                setRootDraft(selectedAccount.folderId);
                setEditingRoot((prev) => !prev);
              }}
              title="Zmień ID folderu dla tego konta"
              className="inline-flex items-center gap-1 rounded border border-slate-700/80 bg-[#0B0F17] px-2.5 py-1.5 text-xs font-medium text-slate-300 transition-colors hover:border-slate-600 hover:text-white whitespace-nowrap shrink-0"
            >
              <FolderCog className="h-3.5 w-3.5" />
              ID folderu
            </button>

            <button
              type="button"
              disabled={!serviceConfigured || !currentFolderId || loading}
              onClick={onRefresh}
              title="Odśwież folder"
              aria-label={`Odśwież ${selectedAccount?.name || 'panel'}`}
              className="rounded border border-slate-700/80 bg-[#0B0F17] p-1.5 text-slate-300 transition-colors hover:border-slate-600 hover:text-white disabled:opacity-40"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>

            <button
              type="button"
              disabled={!serviceConfigured || !currentFolderId}
              onClick={onCreateFolder}
              className="inline-flex items-center gap-1 rounded border border-slate-700/80 bg-[#0B0F17] px-2.5 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:border-slate-600 hover:text-white disabled:opacity-40 whitespace-nowrap shrink-0"
            >
              <FolderPlus className="h-3.5 w-3.5 text-amber-400" />
              Folder
            </button>

            <button
              type="button"
              disabled={!serviceConfigured || !currentFolderId}
              onClick={() => triggerUploadForTarget()}
              className={`inline-flex items-center gap-1.5 rounded px-3 py-1.5 text-xs font-semibold transition-colors disabled:opacity-40 whitespace-nowrap shrink-0 ${accentButton}`}
            >
              <Upload className="h-3.5 w-3.5" />
              Wyślij
            </button>
          </div>
        </div>

        {/* Inline Root Folder ID Switcher */}
        {editingRoot && selectedAccount && (
          <form onSubmit={handleSaveInlineRoot} className="mt-3 flex items-center gap-2">
            <input
              type="text"
              value={rootDraft}
              onChange={(e) => setRootDraft(e.target.value)}
              placeholder={`Wklej ID folderu lub link Google Drive dla: ${selectedAccount.name}`}
              className={`min-w-0 flex-1 rounded border border-slate-700 bg-[#0B0F17] px-3 py-1.5 font-mono text-xs text-slate-100 placeholder-slate-500 focus:outline-none ${accentFocus}`}
            />
            <button
              type="submit"
              className="rounded bg-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-900 hover:bg-white whitespace-nowrap shrink-0"
            >
              Zastosuj
            </button>
            <button
              type="button"
              onClick={onOpenSetupModal}
              className="rounded border border-slate-700 px-2.5 py-1.5 text-xs text-slate-300 hover:bg-slate-800 whitespace-nowrap shrink-0"
            >
              Ustawienia
            </button>
          </form>
        )}

        {/* Breadcrumb & Search Row */}
        {rootFolderId && (
          <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            {/* Breadcrumbs */}
            <nav
              aria-label="Nawigacja folderów"
              className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto text-xs"
            >
              <button
                type="button"
                disabled={breadcrumbs.length <= 1}
                onClick={onNavigateUp}
                title="Folder nadrzędny"
                aria-label="Przejdź wyżej"
                className="mr-1 rounded border border-slate-800 bg-[#0B0F17] p-1 text-slate-400 transition-colors hover:text-slate-100 disabled:opacity-35 shrink-0"
              >
                <ArrowUp className="h-3 w-3" />
              </button>

              {breadcrumbs.map((crumb, idx) => {
                const isLast = idx === breadcrumbs.length - 1;
                return (
                  <div key={`${crumb.id}-${idx}`} className="flex items-center gap-1 shrink-0">
                    {idx > 0 && <ChevronRight className="h-3 w-3 text-slate-600" />}
                    <button
                      type="button"
                      disabled={isLast && !searchQuery}
                      onClick={() => onNavigateBreadcrumb(idx)}
                      className={`max-w-[140px] truncate rounded px-1.5 py-0.5 text-xs transition-colors ${
                        isLast
                          ? 'font-semibold text-slate-100'
                          : 'text-slate-400 hover:bg-slate-800 hover:text-slate-200'
                      }`}
                      title={crumb.name}
                    >
                      {crumb.name}
                    </button>
                  </div>
                );
              })}
            </nav>

            {/* Pane Real-Time Search Bar */}
            <div className="flex items-center gap-1 rounded-md border border-slate-800 bg-[#0B0F17] px-2.5 py-1 sm:w-64 shrink-0">
              <Search className="h-3.5 w-3.5 shrink-0 text-slate-500" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => onSearchChange(e.target.value)}
                placeholder="Szukaj w panelu..."
                className="min-w-0 flex-1 bg-transparent text-xs text-slate-100 placeholder-slate-500 focus:outline-none"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => onSearchChange('')}
                  className="rounded p-0.5 text-slate-400 hover:text-slate-200"
                  aria-label="Wyczyść wyszukiwanie"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
              <button
                type="button"
                onClick={() =>
                  onSearchScopeChange(searchScope === 'folder' ? 'everywhere' : 'folder')
                }
                title={
                  searchScope === 'folder'
                    ? 'Wyszukiwanie w bieżącym folderze (kliknij, aby szukać wszędzie)'
                    : 'Wyszukiwanie we wszystkich udostępnionych zasobach'
                }
                className="ml-1 border-l border-slate-800 pl-2 text-[11px] font-medium text-slate-400 transition-colors hover:text-slate-200 whitespace-nowrap shrink-0"
              >
                {searchScope === 'folder' ? 'Folder' : 'Wszystko'}
              </button>
            </div>
          </div>
        )}
        {/* Saved RTDB Folders Quick Bar */}
        {serviceConfigured && (
          <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/70 pt-2.5 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setSavedDrawerOpen((prev) => !prev)}
                className={`inline-flex items-center gap-1.5 rounded border px-2.5 py-1 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                  savedDrawerOpen
                    ? 'border-blue-500/60 bg-blue-600/15 text-blue-300'
                    : 'border-slate-700/80 bg-[#0B0F17] text-slate-300 hover:border-slate-600 hover:text-white'
                }`}
              >
                <Database className="h-3 w-3 text-blue-400" />
                <span>Zapisane foldery ({savedFolders.length})</span>
                {savedDrawerOpen ? (
                  <ChevronDown className="h-3 w-3" />
                ) : (
                  <ChevronRight className="h-3 w-3" />
                )}
              </button>

              {currentFolderId && (
                <button
                  type="button"
                  disabled={calculatingFolderId === currentFolderId}
                  onClick={() =>
                    onSaveAndCalculateFolder(
                      currentFolderId,
                      currentFolder?.name || selectedAccount?.name || 'Folder',
                      breadcrumbs[breadcrumbs.length - 2]?.id || '',
                      currentPathLabel
                    )
                  }
                  className="inline-flex items-center gap-1.5 rounded border border-slate-700/80 bg-[#0B0F17] px-2.5 py-1 text-[11px] font-medium text-slate-300 transition-colors hover:border-emerald-500/50 hover:text-white disabled:opacity-50 whitespace-nowrap shrink-0"
                  title="Zapisz i oblicz rozmiar folderu"
                >
                  {calculatingFolderId === currentFolderId ? (
                    <Loader2 className="h-3 w-3 animate-spin text-blue-400" />
                  ) : currentSavedRecord ? (
                    <Calculator className="h-3 w-3 text-emerald-400" />
                  ) : (
                    <BookmarkPlus className="h-3 w-3 text-emerald-400" />
                  )}
                  <span>{currentSavedRecord ? 'Przelicz folder' : 'Zapisz folder'}</span>
                </button>
              )}
            </div>

            {currentSavedRecord && (
              <span className="font-mono text-[11px] tabular-nums text-slate-400">
                {formatBytes(currentSavedRecord.totalBytes)} · {currentSavedRecord.fileCount} pl. ·{' '}
                {currentSavedRecord.folderCount} fold.
              </span>
            )}
          </div>
        )}

        {/* Collapsible Saved RTDB Folders List */}
        {savedDrawerOpen && (
          <div className="mt-2.5 max-h-52 overflow-y-auto rounded-md border border-slate-800 bg-[#0B0F17]">
            {savedFolders.length === 0 ? (
              <div className="px-3 py-2.5 text-[11px] text-slate-400">
                Brak zapisanych folderów.
              </div>
            ) : (
              <div className="divide-y divide-slate-800/80">
                {savedFolders.map((folder) => {
                  const isDragHover = dragTargetFolder?.id === folder.id;
                  const isCalculating = calculatingFolderId === folder.id;
                  return (
                    <div
                      key={folder.id}
                      onDragOver={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        setIsDraggingOver(true);
                        if (dragTargetFolder?.id !== folder.id) {
                          setDragTargetFolder({ id: folder.id, name: folder.name });
                        }
                      }}
                      onDrop={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        setIsDraggingOver(false);
                        setDragTargetFolder(null);
                        if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
                          onUploadFiles(e.dataTransfer.files, folder.id, folder.name);
                        }
                      }}
                      className={`flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs transition-colors ${
                        isDragHover ? 'bg-blue-950/40 ring-1 ring-inset ring-blue-500/50' : ''
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="truncate font-medium text-slate-100">{folder.name}</span>
                          <span
                            className={`text-[10px] font-medium ${
                              folder.canUpload ? 'text-emerald-400' : 'text-amber-400'
                            }`}
                          >
                            {folder.canUpload ? 'Można wrzucać' : 'Tylko odczyt'}
                          </span>
                        </div>
                        <p className="truncate font-mono text-[11px] tabular-nums text-slate-400">
                          {formatBytes(folder.totalBytes)} · {folder.fileCount} pl. ·{' '}
                          {folder.folderCount} fold.
                          {folder.pathLabel ? ` · ${folder.pathLabel}` : ''}
                        </p>
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => onOpenSavedFolder(folder)}
                          title="Otwórz w tym panelu"
                          className="inline-flex items-center gap-1 rounded border border-slate-700/80 px-2 py-1 text-[11px] text-slate-200 hover:bg-slate-800"
                        >
                          <FolderOpen className="h-3 w-3 text-amber-400" />
                          Otwórz
                        </button>
                        <button
                          type="button"
                          disabled={!folder.canUpload}
                          onClick={() => triggerUploadForTarget(folder.id, folder.name)}
                          title={
                            folder.canUpload
                              ? `Wyślij pliki bezpośrednio do: ${folder.name}`
                              : 'Brak uprawnień zapisu w tym folderze'
                          }
                          className="inline-flex items-center gap-1 rounded border border-slate-700/80 px-2 py-1 text-[11px] text-blue-300 hover:border-blue-500/60 hover:text-white disabled:opacity-35"
                        >
                          <Upload className="h-3 w-3" />
                          Wyślij
                        </button>
                        <button
                          type="button"
                          disabled={isCalculating}
                          onClick={() =>
                            onSaveAndCalculateFolder(
                              folder.id,
                              folder.name,
                              folder.parentId,
                              folder.pathLabel
                            )
                          }
                          title="Przelicz rozmiar i zawartość"
                          aria-label={`Przelicz ${folder.name}`}
                          className="rounded border border-slate-700/80 p-1 text-slate-300 hover:bg-slate-800 hover:text-white disabled:opacity-40"
                        >
                          {isCalculating ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <RefreshCw className="h-3 w-3" />
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => onRemoveSavedFolder(folder.id)}
                          title="Usuń z zapisanej listy RTDB (nie usuwa plików na Dysku)"
                          aria-label={`Usuń ${folder.name} z listy`}
                          className="rounded border border-slate-700/80 p-1 text-slate-400 hover:border-rose-500/40 hover:text-rose-400"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Drag & Drop Overlay (only when hovering general pane, not a specific folder card) */}
      {isDraggingOver && !dragTargetFolder && (
        <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center bg-[#0B0F17]/80">
          <div className="rounded-lg border border-dashed border-blue-400 bg-[#111827] px-6 py-4 text-center">
            <Upload className="mx-auto h-6 w-6 text-blue-400" />
            <p className="mt-2 text-sm font-semibold text-slate-100">
              Upuść pliki, aby wysłać do: {currentFolder?.name || selectedAccount?.name || 'folderu'}
            </p>
            <p className="mt-0.5 text-xs text-slate-400">
              Możesz też upuścić plik bezpośrednio na konkretny folder poniżej
            </p>
          </div>
        </div>
      )}

      {/* Main Content Body */}
      <div className="flex-1 overflow-auto">
        {!serviceConfigured ? (
          <div className="flex h-full flex-col items-center justify-center p-8 text-center">
            <HardDrive className="h-8 w-8 text-slate-600" />
            <h3 className="mt-3 text-sm font-semibold text-slate-200">
              Konto usługi nie jest połączone
            </h3>
            <p className="mt-1.5 max-w-sm text-xs text-slate-400">
              Skonfiguruj zmienną{' '}
              <span className="font-mono text-slate-300">GOOGLE_SERVICE_ACCOUNT_JSON</span> w
              sekretach serwera, a następnie dodaj konta w ustawieniach.
            </p>
            <button
              type="button"
              onClick={onOpenSetupModal}
              className="mt-4 rounded-md bg-blue-600 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-blue-500"
            >
              Otwórz ustawienia kont
            </button>
          </div>
        ) : !selectedAccount || !rootFolderId ? (
          <div className="flex h-full flex-col items-center justify-center p-8 text-center">
            <FolderCog className={`h-8 w-8 ${accentText}`} />
            <h3 className="mt-3 text-sm font-semibold text-slate-200">
              {selectedAccount
                ? `Skonfiguruj folder dla: ${selectedAccount.name}`
                : 'Brak wybranego konta Google Drive'}
            </h3>
            <p className="mt-1.5 max-w-sm text-xs text-slate-400">
              {selectedAccount
                ? 'Wklej ID folderu lub link Google Drive udostępnionego kontu usługi.'
                : 'Otwórz Ustawienia kont, aby przeskanować udostępnione foldery i zapisać pierwsze konto.'}
            </p>
            {selectedAccount ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const cleaned = extractFolderIdFromInput(rootDraft);
                  if (cleaned) onQuickUpdateFolderId(selectedAccount.id, cleaned);
                }}
                className="mt-4 flex w-full max-w-md items-center gap-2"
              >
                <input
                  type="text"
                  value={rootDraft}
                  onChange={(e) => setRootDraft(e.target.value)}
                  placeholder="ID folderu lub https://drive.google.com/drive/folders/..."
                  className="min-w-0 flex-1 rounded-md border border-slate-700 bg-[#0B0F17] px-3 py-2 font-mono text-xs text-slate-100 placeholder-slate-500 focus:border-blue-500 focus:outline-none"
                />
                <button
                  type="submit"
                  className={`rounded-md px-4 py-2 text-xs font-semibold whitespace-nowrap shrink-0 ${accentButton}`}
                >
                  Połącz
                </button>
              </form>
            ) : (
              <button
                type="button"
                onClick={onOpenSetupModal}
                className={`mt-4 rounded-md px-4 py-2 text-xs font-semibold ${accentButton}`}
              >
                Otwórz Ustawienia kont
              </button>
            )}
          </div>
        ) : error ? (
          <div className="flex h-full flex-col items-center justify-center p-8 text-center">
            <p className="text-sm font-semibold text-rose-400">
              Nie udało się wczytać zawartości folderu
            </p>
            <p className="mt-1.5 max-w-md text-xs text-slate-400">{error}</p>
            <div className="mt-4 flex items-center gap-2">
              <button
                type="button"
                onClick={onRefresh}
                className="rounded-md border border-slate-700 px-3.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800"
              >
                Spróbuj ponownie
              </button>
              <button
                type="button"
                onClick={onOpenSetupModal}
                className="rounded-md bg-slate-800 px-3.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700"
              >
                Ustawienia kont
              </button>
            </div>
          </div>
        ) : loading ? (
          viewMode === 'grid' ? (
            <div className="grid grid-cols-1 gap-3 p-4 sm:grid-cols-2 xl:grid-cols-3">
              {Array.from({ length: 6 }).map((_, i) => (
                <div
                  key={i}
                  className="h-52 animate-pulse rounded-lg border border-slate-800 bg-[#161E2E]/60"
                />
              ))}
            </div>
          ) : (
            <div className="divide-y divide-slate-800/60">
              {Array.from({ length: 7 }).map((_, i) => (
                <div key={i} className="flex h-[42px] items-center justify-between px-4">
                  <div className="flex items-center gap-3">
                    <div className="h-4 w-4 animate-pulse rounded bg-slate-800" />
                    <div className="h-3.5 w-44 animate-pulse rounded bg-slate-800" />
                  </div>
                  <div className="flex items-center gap-6">
                    <div className="h-3 w-14 animate-pulse rounded bg-slate-800" />
                    <div className="h-3 w-24 animate-pulse rounded bg-slate-800" />
                  </div>
                </div>
              ))}
            </div>
          )
        ) : files.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center p-8 text-center">
            <p className="text-sm font-medium text-slate-300">
              {searchQuery ? `Brak wyników dla „${searchQuery}”` : 'Ten folder jest pusty'}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              {searchQuery
                ? 'Wpisz inną frazę lub zmień zakres wyszukiwania.'
                : 'Przeciągnij i upuść pliki tutaj, wyślij plik lub utwórz nowy folder.'}
            </p>
            {!searchQuery && (
              <div className="mt-4 flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className={`inline-flex items-center gap-1.5 rounded-md px-3.5 py-1.5 text-xs font-semibold ${accentButton}`}
                >
                  <Upload className="h-3.5 w-3.5" />
                  Wyślij plik
                </button>
                <button
                  type="button"
                  onClick={onCreateFolder}
                  className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 px-3.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800"
                >
                  <FolderPlus className="h-3.5 w-3.5 text-amber-400" />
                  Nowy folder
                </button>
              </div>
            )}
          </div>
        ) : viewMode === 'grid' ? (
          <div className="space-y-5 p-4">
            {/* Folders Section (like Google Drive grid) */}
            {folderItems.length > 0 && (
              <div>
                <h3 className="mb-2 text-xs font-medium text-slate-400">Foldery</h3>
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 xl:grid-cols-3">
                  {folderItems.map((folderItem) => {
                    const { Icon, colorClass } = getFileIconMeta(folderItem.mimeType);
                    const savedInfo = savedFolderMap.get(folderItem.id);
                    const isCalculating = calculatingFolderId === folderItem.id;
                    const isDragTarget = dragTargetFolder?.id === folderItem.id;
                    const canUploadToFolder =
                      folderItem.capabilities?.canAddChildren ??
                      folderItem.capabilities?.canEdit ??
                      true;
                    const folderPath = `${currentPathLabel}/${folderItem.name}`.replace(/\/+/g, '/');

                    return (
                      <div
                        key={folderItem.id}
                        onDragOver={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          setIsDraggingOver(true);
                          if (dragTargetFolder?.id !== folderItem.id) {
                            setDragTargetFolder({ id: folderItem.id, name: folderItem.name });
                          }
                        }}
                        onDragLeave={(e) => {
                          if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                            setDragTargetFolder((prev) =>
                              prev?.id === folderItem.id ? null : prev
                            );
                          }
                        }}
                        onDrop={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          setIsDraggingOver(false);
                          setDragTargetFolder(null);
                          if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
                            onUploadFiles(e.dataTransfer.files, folderItem.id, folderItem.name);
                          }
                        }}
                        className={`group flex flex-col justify-between gap-1.5 rounded-lg border px-3 py-2.5 transition-colors ${
                          isDragTarget
                            ? 'border-blue-400 bg-blue-950/35 ring-1 ring-blue-500/40'
                            : 'border-slate-800 bg-[#161E2E] hover:border-slate-700 hover:bg-[#1B2437]'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <button
                            type="button"
                            onClick={() => onNavigateFolder(folderItem)}
                            className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                            title={folderItem.name}
                          >
                            <Icon className={`h-4 w-4 shrink-0 ${colorClass}`} />
                            <span className="truncate text-xs font-medium text-slate-100">
                              {folderItem.name}
                            </span>
                          </button>
                          <div className="flex items-center gap-0.5 shrink-0">
                            <button
                              type="button"
                              disabled={!canUploadToFolder}
                              onClick={() => triggerUploadForTarget(folderItem.id, folderItem.name)}
                              title={
                                canUploadToFolder
                                  ? `Wyślij pliki do: ${folderItem.name}`
                                  : 'Brak uprawnień zapisu'
                              }
                              aria-label={`Wyślij do ${folderItem.name}`}
                              className="rounded p-1 text-slate-400 transition-colors hover:bg-slate-800 hover:text-blue-300 disabled:opacity-35"
                            >
                              <Upload className="h-3 w-3" />
                            </button>
                            <button
                              type="button"
                              disabled={isCalculating}
                              onClick={() =>
                                onSaveAndCalculateFolder(
                                  folderItem.id,
                                  folderItem.name,
                                  currentFolderId,
                                  folderPath
                                )
                              }
                              title={
                                savedInfo
                                  ? 'Przelicz rozmiar i zaktualizuj w RTDB'
                                  : 'Zapisz folder w RTDB i oblicz rozmiar'
                              }
                              aria-label={`Zapisz i oblicz ${folderItem.name}`}
                              className={`rounded p-1 transition-colors hover:bg-slate-800 ${
                                savedInfo ? 'text-emerald-400' : 'text-slate-400 hover:text-white'
                              }`}
                            >
                              {isCalculating ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : savedInfo ? (
                                <BookmarkCheck className="h-3 w-3" />
                              ) : (
                                <BookmarkPlus className="h-3 w-3" />
                              )}
                            </button>
                            <button
                              type="button"
                              onClick={() => onRenameItem(folderItem)}
                              title="Zmień nazwę"
                              aria-label={`Zmień nazwę ${folderItem.name}`}
                              className="rounded p-1 text-slate-400 transition-colors hover:bg-slate-800 hover:text-slate-100"
                            >
                              <Pencil className="h-3 w-3" />
                            </button>
                            <button
                              type="button"
                              onClick={() => onDeleteItem(folderItem)}
                              title="Przenieś do kosza"
                              aria-label={`Przenieś ${folderItem.name} do kosza`}
                              className="rounded p-1 text-slate-400 transition-colors hover:bg-rose-950/60 hover:text-rose-400"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          </div>
                        </div>
                        {(isDragTarget || savedInfo) && (
                          <div className="flex items-center justify-between text-[10px] font-mono tabular-nums">
                            {isDragTarget ? (
                              <span className="text-blue-300">
                                Upuść pliki, aby wysłać do tego folderu
                              </span>
                            ) : savedInfo ? (
                              <>
                                <span className="text-slate-400">
                                  {formatBytes(savedInfo.totalBytes)} · {savedInfo.fileCount} pl.
                                  {savedInfo.folderCount > 0
                                    ? ` · ${savedInfo.folderCount} fold.`
                                    : ''}
                                </span>
                                <span
                                  className={
                                    savedInfo.canUpload ? 'text-emerald-400' : 'text-amber-400'
                                  }
                                >
                                  {savedInfo.canUpload ? 'RTDB ✓' : 'Odczyt'}
                                </span>
                              </>
                            ) : null}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Files Section with Thumbnails */}
            {fileItems.length > 0 && (
              <div>
                <h3 className="mb-2 text-xs font-medium text-slate-400">Pliki</h3>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
                  {fileItems.map((item) => {
                    const previewOk = isPreviewable(item.mimeType, item.name);
                    const { Icon, colorClass } = getFileIconMeta(item.mimeType, item.name);

                    return (
                      <div
                        key={item.id}
                        className="flex flex-col rounded-lg border border-slate-800 bg-[#161E2E] p-2.5 transition-colors hover:border-slate-700"
                      >
                        {/* Card Top Header */}
                        <div className="mb-2 flex items-center justify-between gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              if (previewOk) onPreviewItem(item);
                            }}
                            className="flex min-w-0 flex-1 items-center gap-2 text-left"
                            title={item.name}
                          >
                            <Icon className={`h-4 w-4 shrink-0 ${colorClass}`} />
                            <span className="truncate text-xs font-medium text-slate-100">
                              {item.name}
                            </span>
                          </button>

                          <div className="flex items-center gap-0.5 shrink-0">
                            {previewOk && (
                              <button
                                type="button"
                                onClick={() => onPreviewItem(item)}
                                title="Podgląd"
                                aria-label={`Podgląd ${item.name}`}
                                className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                              >
                                <Eye className="h-3 w-3" />
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() =>
                                void downloadAuthorizedFile(
                                  `/api/drive/preview/${encodeURIComponent(item.id)}?download=1`,
                                  item.name
                                )
                              }
                              title="Pobierz"
                              aria-label={`Pobierz ${item.name}`}
                              className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                            >
                              <Download className="h-3 w-3" />
                            </button>
                            <button
                              type="button"
                              onClick={() => onRenameItem(item)}
                              title="Zmień nazwę"
                              aria-label={`Zmień nazwę ${item.name}`}
                              className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                            >
                              <Pencil className="h-3 w-3" />
                            </button>
                            <button
                              type="button"
                              onClick={() => onDeleteItem(item)}
                              title="Przenieś do kosza"
                              aria-label={`Przenieś ${item.name} do kosza`}
                              className="rounded p-1 text-slate-400 hover:bg-rose-950/60 hover:text-rose-400"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          </div>
                        </div>

                        {/* Thumbnail Preview Box */}
                        <GridThumbnail
                          file={item}
                          previewOk={previewOk}
                          onClick={() => {
                            if (previewOk) {
                              onPreviewItem(item);
                            } else {
                              void downloadAuthorizedFile(
                                `/api/drive/preview/${encodeURIComponent(item.id)}?download=1`,
                                item.name
                              );
                            }
                          }}
                        />

                        {/* Card Footer: Size + Cross-Drive Transfer */}
                        <div className="mt-2.5 flex items-center justify-between gap-1.5">
                          <span className="font-mono text-[11px] tabular-nums text-slate-400">
                            {formatBytes(item.size)}
                          </span>

                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              disabled={!otherRootConfigured}
                              onClick={() => onTransferItem(item, 'copy')}
                              title={
                                otherRootConfigured
                                  ? `Kopiuj do: ${otherLabel}`
                                  : 'Skonfiguruj konto w drugim panelu'
                              }
                              className="inline-flex items-center gap-1 rounded border border-slate-700/80 bg-[#0B0F17] px-2 py-1 text-[11px] font-medium text-slate-300 transition-colors hover:border-blue-500/60 hover:text-white disabled:opacity-35 whitespace-nowrap shrink-0"
                            >
                              {isLeft ? (
                                <>
                                  <span>Kopiuj</span>
                                  <ArrowRight className="h-3 w-3 text-blue-400" />
                                </>
                              ) : (
                                <>
                                  <ArrowLeft className="h-3 w-3 text-blue-400" />
                                  <span>Kopiuj</span>
                                </>
                              )}
                            </button>

                            <button
                              type="button"
                              disabled={!otherRootConfigured}
                              onClick={() => onTransferItem(item, 'move')}
                              title={
                                otherRootConfigured
                                  ? `Przenieś do: ${otherLabel}`
                                  : 'Skonfiguruj konto w drugim panelu'
                              }
                              className="inline-flex items-center gap-1 rounded border border-slate-700/80 bg-[#0B0F17] px-2 py-1 text-[11px] font-medium text-slate-300 transition-colors hover:border-emerald-500/60 hover:text-white disabled:opacity-35 whitespace-nowrap shrink-0"
                            >
                              {isLeft ? (
                                <>
                                  <span>Przenieś</span>
                                  <ArrowRight className="h-3 w-3 text-emerald-400" />
                                </>
                              ) : (
                                <>
                                  <ArrowLeft className="h-3 w-3 text-emerald-400" />
                                  <span>Przenieś</span>
                                </>
                              )}
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        ) : (
          <table className="w-full table-fixed border-collapse text-left text-xs">
            <thead className="sticky top-0 z-10 border-b border-slate-800 bg-[#0F1522] text-[11px] font-medium text-slate-400">
              <tr>
                <th className="py-2 pl-4 pr-2 font-medium">Nazwa</th>
                <th className="hidden w-20 px-2 py-2 text-right font-medium sm:table-cell">
                  Rozmiar
                </th>
                <th className="hidden w-32 px-2 py-2 text-right font-medium xl:table-cell">
                  Zmodyfikowano
                </th>
                <th className="w-[244px] py-2 pl-2 pr-3 text-right font-medium">Akcje</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {files.map((item) => {
                const folder = isFolder(item.mimeType);
                const previewOk = !folder && isPreviewable(item.mimeType, item.name);
                const { Icon, colorClass, label } = getFileIconMeta(item.mimeType, item.name);
                const savedInfo = folder ? savedFolderMap.get(item.id) : undefined;
                const isCalculating = folder && calculatingFolderId === item.id;
                const isDragTarget = folder && dragTargetFolder?.id === item.id;
                const canUploadToFolder =
                  item.capabilities?.canAddChildren ?? item.capabilities?.canEdit ?? true;
                const folderPath = folder
                  ? `${currentPathLabel}/${item.name}`.replace(/\/+/g, '/')
                  : '';

                return (
                  <tr
                    key={item.id}
                    onDragOver={
                      folder
                        ? (e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            setIsDraggingOver(true);
                            if (dragTargetFolder?.id !== item.id) {
                              setDragTargetFolder({ id: item.id, name: item.name });
                            }
                          }
                        : undefined
                    }
                    onDragLeave={
                      folder
                        ? (e) => {
                            if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                              setDragTargetFolder((prev) => (prev?.id === item.id ? null : prev));
                            }
                          }
                        : undefined
                    }
                    onDrop={
                      folder
                        ? (e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            setIsDraggingOver(false);
                            setDragTargetFolder(null);
                            if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
                              onUploadFiles(e.dataTransfer.files, item.id, item.name);
                            }
                          }
                        : undefined
                    }
                    className={`group h-[40px] transition-colors ${
                      isDragTarget ? 'bg-blue-950/40' : 'hover:bg-[#1A2334]'
                    }`}
                  >
                    {/* Name Cell */}
                    <td className="py-1.5 pl-4 pr-2">
                      <button
                        type="button"
                        onClick={() => {
                          if (folder) {
                            onNavigateFolder(item);
                          } else if (previewOk) {
                            onPreviewItem(item);
                          }
                        }}
                        className={`flex w-full min-w-0 items-center gap-2.5 text-left ${
                          folder || previewOk ? 'cursor-pointer' : 'cursor-default'
                        }`}
                        title={`${item.name} (${label})`}
                      >
                        <Icon className={`h-4 w-4 shrink-0 ${colorClass}`} />
                        <span className="truncate font-medium text-slate-200 group-hover:text-white">
                          {item.name}
                        </span>
                      </button>
                    </td>

                    {/* Size Cell */}
                    <td className="hidden px-2 py-1.5 text-right font-mono text-[11px] tabular-nums text-slate-400 sm:table-cell">
                      {folder
                        ? savedInfo
                          ? formatBytes(savedInfo.totalBytes)
                          : '--'
                        : formatBytes(item.size)}
                    </td>

                    {/* Modified Cell */}
                    <td className="hidden px-2 py-1.5 text-right font-mono text-[11px] tabular-nums text-slate-400 xl:table-cell">
                      {formatDate(item.modifiedTime)}
                    </td>

                    {/* Actions Cell */}
                    <td className="py-1.5 pl-2 pr-3">
                      <div className="flex items-center justify-end gap-1">
                        {folder ? (
                          <>
                            <button
                              type="button"
                              disabled={!canUploadToFolder}
                              onClick={() => triggerUploadForTarget(item.id, item.name)}
                              title={
                                canUploadToFolder
                                  ? `Wyślij pliki do: ${item.name}`
                                  : 'Brak uprawnień zapisu'
                              }
                              className="inline-flex items-center gap-1 rounded border border-slate-700/80 bg-[#0B0F17] px-1.5 py-1 text-[11px] font-medium text-blue-300 transition-colors hover:border-blue-500/60 hover:text-white disabled:opacity-35 whitespace-nowrap shrink-0"
                            >
                              <Upload className="h-3 w-3" />
                              <span>Wyślij</span>
                            </button>
                            <button
                              type="button"
                              disabled={isCalculating}
                              onClick={() =>
                                onSaveAndCalculateFolder(
                                  item.id,
                                  item.name,
                                  currentFolderId,
                                  folderPath
                                )
                              }
                              title={
                                savedInfo
                                  ? 'Przelicz rozmiar i zaktualizuj w RTDB'
                                  : 'Zapisz w RTDB i oblicz rozmiar'
                              }
                              className={`inline-flex items-center gap-1 rounded border border-slate-700/80 bg-[#0B0F17] px-1.5 py-1 text-[11px] font-medium transition-colors hover:border-emerald-500/60 hover:text-white disabled:opacity-40 whitespace-nowrap shrink-0 ${
                                savedInfo ? 'text-emerald-400' : 'text-slate-300'
                              }`}
                            >
                              {isCalculating ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : savedInfo ? (
                                <BookmarkCheck className="h-3 w-3" />
                              ) : (
                                <BookmarkPlus className="h-3 w-3" />
                              )}
                              <span>{savedInfo ? 'Przelicz' : 'Zapisz'}</span>
                            </button>
                          </>
                        ) : (
                          <>
                            <button
                              type="button"
                              disabled={!otherRootConfigured}
                              onClick={() => onTransferItem(item, 'copy')}
                              title={
                                otherRootConfigured
                                  ? `Kopiuj do: ${otherLabel}`
                                  : 'Skonfiguruj konto w drugim panelu, aby kopiować'
                              }
                              className="inline-flex items-center gap-1 rounded border border-slate-700/80 bg-[#0B0F17] px-1.5 py-1 text-[11px] font-medium text-slate-300 transition-colors hover:border-blue-500/60 hover:text-white disabled:opacity-35 whitespace-nowrap shrink-0"
                            >
                              {isLeft ? (
                                <>
                                  <span>Kopiuj</span>
                                  <ArrowRight className="h-3 w-3 text-blue-400" />
                                </>
                              ) : (
                                <>
                                  <ArrowLeft className="h-3 w-3 text-blue-400" />
                                  <span>Kopiuj</span>
                                </>
                              )}
                            </button>

                            <button
                              type="button"
                              disabled={!otherRootConfigured}
                              onClick={() => onTransferItem(item, 'move')}
                              title={
                                otherRootConfigured
                                  ? `Przenieś do: ${otherLabel}`
                                  : 'Skonfiguruj konto w drugim panelu, aby przenosić'
                              }
                              className="inline-flex items-center gap-1 rounded border border-slate-700/80 bg-[#0B0F17] px-1.5 py-1 text-[11px] font-medium text-slate-300 transition-colors hover:border-emerald-500/60 hover:text-white disabled:opacity-35 whitespace-nowrap shrink-0"
                            >
                              {isLeft ? (
                                <>
                                  <span>Przenieś</span>
                                  <ArrowRight className="h-3 w-3 text-emerald-400" />
                                </>
                              ) : (
                                <>
                                  <ArrowLeft className="h-3 w-3 text-emerald-400" />
                                  <span>Przenieś</span>
                                </>
                              )}
                            </button>
                          </>
                        )}

                        {previewOk && (
                          <button
                            type="button"
                            onClick={() => onPreviewItem(item)}
                            title="Podgląd pliku"
                            aria-label={`Podgląd ${item.name}`}
                            className="rounded p-1 text-slate-400 transition-colors hover:bg-slate-800 hover:text-slate-100"
                          >
                            <Eye className="h-3.5 w-3.5" />
                          </button>
                        )}

                        {!folder && (
                          <button
                            type="button"
                            onClick={() =>
                              void downloadAuthorizedFile(
                                `/api/drive/preview/${encodeURIComponent(item.id)}?download=1`,
                                item.name
                              )
                            }
                            title="Pobierz plik"
                            aria-label={`Pobierz ${item.name}`}
                            className="rounded p-1 text-slate-400 transition-colors hover:bg-slate-800 hover:text-slate-100"
                          >
                            <Download className="h-3.5 w-3.5" />
                          </button>
                        )}

                        <button
                          type="button"
                          onClick={() => onRenameItem(item)}
                          title="Zmień nazwę"
                          aria-label={`Zmień nazwę ${item.name}`}
                          className="rounded p-1 text-slate-400 transition-colors hover:bg-slate-800 hover:text-slate-100"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </button>

                        <button
                          type="button"
                          onClick={() => onDeleteItem(item)}
                          title="Przenieś do kosza"
                          aria-label={`Przenieś ${item.name} do kosza`}
                          className="rounded p-1 text-slate-400 transition-colors hover:bg-rose-950/60 hover:text-rose-400"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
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

      {/* Pane Footer Summary */}
      <div className="flex items-center justify-between border-t border-slate-800 bg-[#0F1522] px-4 py-2 text-[11px] text-slate-400">
        <div className="flex items-center gap-2 font-mono tabular-nums">
          <span>
            {folderItems.length}{' '}
            {folderItems.length === 1
              ? 'folder'
              : folderItems.length >= 2 && folderItems.length <= 4
              ? 'foldery'
              : 'folderów'}
          </span>
          <span aria-hidden="true">·</span>
          <span>
            {fileItems.length}{' '}
            {fileItems.length === 1
              ? 'plik'
              : fileItems.length >= 2 && fileItems.length <= 4
              ? 'pliki'
              : 'plików'}
          </span>
          {totalVisibleBytes > 0 && (
            <>
              <span aria-hidden="true">·</span>
              <span>{formatBytes(totalVisibleBytes)}</span>
            </>
          )}
        </div>
        {currentFolderId && (
          <span className="hidden truncate font-mono text-[11px] text-slate-500 sm:inline">
            ID: {currentFolderId}
          </span>
        )}
      </div>
    </section>
  );
}
