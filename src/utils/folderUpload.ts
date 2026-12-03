export interface UploadFileEntry {
  file: File;
  relativePath: string;
  overwriteFileId?: string;
}

export interface ExtractedUploadBatch {
  files: UploadFileEntry[];
  emptyFolders: string[];
  rootFolderNames: string[];
  totalBytes: number;
  trashFolderIdsBeforeCreate?: string[];
}

function normalizeRelPath(raw: string, fallbackName: string): string {
  const cleaned = raw
    .replace(/\\/g, '/')
    .split('/')
    .map((seg) => seg.trim())
    .filter((seg) => seg && seg !== '.' && seg !== '..')
    .join('/');
  return cleaned || fallbackName;
}

function finalizeBatch(
  files: UploadFileEntry[],
  emptyFolders: string[]
): ExtractedUploadBatch {
  const rootSet = new Set<string>();
  let totalBytes = 0;

  for (const item of files) {
    totalBytes += item.file.size || 0;
    const parts = item.relativePath.split('/').filter(Boolean);
    if (parts.length > 1) {
      rootSet.add(parts[0]);
    }
  }
  for (const dir of emptyFolders) {
    const first = dir.split('/').filter(Boolean)[0];
    if (first) rootSet.add(first);
  }

  return {
    files,
    emptyFolders: Array.from(new Set(emptyFolders)),
    rootFolderNames: Array.from(rootSet),
    totalBytes,
  };
}

export function extractUploadBatchFromFiles(fileList: FileList | File[]): ExtractedUploadBatch {
  const arr = Array.from(fileList);
  const files: UploadFileEntry[] = [];

  for (const file of arr) {
    const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
    files.push({
      file,
      relativePath: normalizeRelPath(rel, file.name),
    });
  }

  return finalizeBatch(files, []);
}

export function normalizeToUploadBatch(
  input: FileList | File[] | ExtractedUploadBatch
): ExtractedUploadBatch {
  if (
    input &&
    typeof input === 'object' &&
    !Array.isArray(input) &&
    'files' in input &&
    'emptyFolders' in input &&
    Array.isArray(input.files)
  ) {
    return input as ExtractedUploadBatch;
  }
  return extractUploadBatchFromFiles(input as FileList | File[]);
}

type WebkitEntry = {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  file?: (success: (file: File) => void, error?: (err: unknown) => void) => void;
  createReader?: () => {
    readEntries: (
      success: (entries: WebkitEntry[]) => void,
      error?: (err: unknown) => void
    ) => void;
  };
};

type FSHandleLike = {
  kind: 'file' | 'directory';
  name: string;
  getFile?: () => Promise<File>;
  entries?: () => AsyncIterable<[string, FSHandleLike]>;
};

async function readAllDirectoryEntries(dirEntry: WebkitEntry): Promise<WebkitEntry[]> {
  if (!dirEntry.createReader) return [];
  const reader = dirEntry.createReader();
  const all: WebkitEntry[] = [];

  while (true) {
    const chunk = await new Promise<WebkitEntry[]>((resolve) => {
      try {
        reader.readEntries(
          (entries) => resolve(entries || []),
          () => resolve([])
        );
      } catch {
        resolve([]);
      }
    });
    if (!chunk || chunk.length === 0) break;
    all.push(...chunk);
  }

  return all;
}

async function walkEntry(
  entry: WebkitEntry,
  parentPath: string,
  outFiles: UploadFileEntry[],
  outEmptyFolders: string[],
  reportScan?: () => void
): Promise<void> {
  const cleanName = (entry.name || '').trim();
  const currentPath = parentPath && cleanName ? `${parentPath}/${cleanName}` : cleanName || parentPath;

  if (entry.isFile && entry.file) {
    const file = await new Promise<File | null>((resolve) => {
      try {
        entry.file!(
          (f) => resolve(f),
          () => resolve(null)
        );
      } catch {
        resolve(null);
      }
    });
    if (file) {
      outFiles.push({
        file,
        relativePath: normalizeRelPath(currentPath, file.name),
      });
      reportScan?.();
    }
    return;
  }

  if (entry.isDirectory) {
    const children = await readAllDirectoryEntries(entry);
    if (children.length === 0) {
      if (currentPath) {
        outEmptyFolders.push(normalizeRelPath(currentPath, 'Folder'));
      }
      reportScan?.();
      return;
    }
    for (let i = 0; i < children.length; i += 32) {
      const slice = children.slice(i, i + 32);
      await Promise.all(
        slice.map((child) =>
          walkEntry(child, currentPath, outFiles, outEmptyFolders, reportScan)
        )
      );
    }
  }
}

async function walkFSHandle(
  handle: FSHandleLike,
  parentPath: string,
  outFiles: UploadFileEntry[],
  outEmptyFolders: string[],
  reportScan?: () => void
): Promise<void> {
  const cleanName = (handle.name || '').trim();
  const currentPath = parentPath && cleanName ? `${parentPath}/${cleanName}` : cleanName || parentPath;

  if (handle.kind === 'file' && typeof handle.getFile === 'function') {
    try {
      const file = await handle.getFile();
      outFiles.push({
        file,
        relativePath: normalizeRelPath(currentPath, file.name),
      });
      reportScan?.();
    } catch {
      // Ignore unreadable file
    }
    return;
  }

  if (handle.kind === 'directory' && typeof handle.entries === 'function') {
    let hasChildren = false;
    try {
      for await (const [, child] of handle.entries()) {
        hasChildren = true;
        await walkFSHandle(child, currentPath, outFiles, outEmptyFolders, reportScan);
      }
    } catch {
      // Ignore unreadable directory
    }
    if (!hasChildren && currentPath) {
      outEmptyFolders.push(normalizeRelPath(currentPath, 'Folder'));
      reportScan?.();
    }
  }
}

export function getDataTransferHintLabel(
  dataTransfer: DataTransfer | null | undefined
): string {
  if (!dataTransfer) return 'Wczytywanie folderu...';
  const items = dataTransfer.items ? Array.from(dataTransfer.items) : [];
  const names: string[] = [];
  for (const item of items) {
    if (item.kind !== 'file') continue;
    const maybeGetEntry = (
      item as DataTransferItem & { webkitGetAsEntry?: () => WebkitEntry | null }
    ).webkitGetAsEntry;
    const entry = typeof maybeGetEntry === 'function' ? maybeGetEntry.call(item) : null;
    if (entry?.name) {
      names.push(entry.name);
    }
  }
  if (names.length === 1) return names[0];
  if (names.length > 1) return `${names.length} elementów`;
  const files = dataTransfer.files ? Array.from(dataTransfer.files) : [];
  if (files.length === 1) return files[0].name;
  if (files.length > 1) return `${files.length} elementów`;
  return 'Wczytywanie zawartości...';
}

export async function extractUploadBatchFromDataTransfer(
  dataTransfer: DataTransfer | null | undefined,
  onProgress?: (scannedFiles: number) => void
): Promise<ExtractedUploadBatch> {
  if (!dataTransfer) {
    return finalizeBatch([], []);
  }

  // Must read items, webkit entries, handle promises, and fallback files synchronously before any await
  const items = dataTransfer.items ? Array.from(dataTransfer.items) : [];
  const entries: WebkitEntry[] = [];
  const handlePromises: Promise<FSHandleLike | null>[] = [];

  for (const item of items) {
    if (item.kind !== 'file') continue;
    const maybeGetEntry = (
      item as DataTransferItem & { webkitGetAsEntry?: () => WebkitEntry | null }
    ).webkitGetAsEntry;
    const entry = typeof maybeGetEntry === 'function' ? maybeGetEntry.call(item) : null;
    if (entry) {
      entries.push(entry);
    }

    const maybeGetHandle = (
      item as DataTransferItem & { getAsFileSystemHandle?: () => Promise<FSHandleLike | null> }
    ).getAsFileSystemHandle;
    if (typeof maybeGetHandle === 'function') {
      try {
        handlePromises.push(Promise.resolve(maybeGetHandle.call(item)).catch(() => null));
      } catch {
        // Ignore unsupported handle call
      }
    }
  }

  const fallbackFiles = dataTransfer.files ? Array.from(dataTransfer.files) : [];

  const outFiles: UploadFileEntry[] = [];
  const outEmptyFolders: string[] = [];
  let lastReportAt = 0;

  const reportFromArray = (targetArr: UploadFileEntry[]) => {
    if (!onProgress) return;
    const now = Date.now();
    if (now - lastReportAt >= 120) {
      lastReportAt = now;
      onProgress(targetArr.length);
    }
  };

  if (entries.length > 0) {
    // Start walking all top-level entries concurrently in the drop tick
    await Promise.all(
      entries.map((entry) =>
        walkEntry(entry, '', outFiles, outEmptyFolders, () => reportFromArray(outFiles))
      )
    );
    onProgress?.(outFiles.length);
  }

  // If webkitGetAsEntry yielded no files (e.g. restricted directory API in some browsers), try FileSystemHandle
  if (outFiles.length === 0 && handlePromises.length > 0) {
    const resolvedHandles = (await Promise.all(handlePromises)).filter(
      (h): h is FSHandleLike => Boolean(h)
    );
    if (resolvedHandles.length > 0) {
      const fsFiles: UploadFileEntry[] = [];
      const fsEmpty: string[] = [];
      await Promise.all(
        resolvedHandles.map((handle) =>
          walkFSHandle(handle, '', fsFiles, fsEmpty, () => reportFromArray(fsFiles))
        )
      );
      onProgress?.(fsFiles.length);
      if (fsFiles.length > 0 || (outEmptyFolders.length === 0 && fsEmpty.length > 0)) {
        return finalizeBatch(fsFiles, fsEmpty);
      }
    }
  }

  if (outFiles.length === 0 && outEmptyFolders.length === 0 && fallbackFiles.length > 0) {
    return extractUploadBatchFromFiles(fallbackFiles);
  }

  return finalizeBatch(outFiles, outEmptyFolders);
}

export function getUploadBatchSummaryLabel(batch: ExtractedUploadBatch): string {
  if (batch.files.length === 1 && batch.rootFolderNames.length === 0) {
    return batch.files[0].file.name;
  }
  if (batch.rootFolderNames.length === 1) {
    return `Folder „${batch.rootFolderNames[0]}” (${batch.files.length} plików)`;
  }
  if (batch.rootFolderNames.length > 1) {
    return `${batch.rootFolderNames.length} foldery (${batch.files.length} plików)`;
  }
  return `${batch.files.length} plików`;
}
