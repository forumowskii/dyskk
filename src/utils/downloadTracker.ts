import { useEffect, useState } from 'react';
import type { TransferProgressItem } from '../types/drive';
import { formatBytes } from './formatters';

type DownloadListener = (items: TransferProgressItem[]) => void;

const downloadTasks = new Map<string, TransferProgressItem>();
const listeners = new Set<DownloadListener>();

function snapshot(): TransferProgressItem[] {
  return Array.from(downloadTasks.values());
}

function notify() {
  const list = snapshot();
  for (const listener of listeners) {
    listener(list);
  }
}

export function subscribeDownloadProgress(listener: DownloadListener): () => void {
  listeners.add(listener);
  listener(snapshot());
  return () => {
    listeners.delete(listener);
  };
}

export function useDownloadProgressItems(): TransferProgressItem[] {
  const [items, setItems] = useState<TransferProgressItem[]>(snapshot);
  useEffect(() => subscribeDownloadProgress(setItems), []);
  return items;
}

export function startDownloadTask(opts: {
  fileName: string;
  targetLabel?: string;
  message?: string;
  progress?: number;
}): string {
  const id = `dl-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  downloadTasks.set(id, {
    id,
    fileName: opts.fileName || 'plik',
    mode: 'download',
    targetLabel: opts.targetLabel || 'Pobieranie pliku',
    progress: typeof opts.progress === 'number' ? opts.progress : -1,
    status: 'active',
    message: opts.message || 'Rozpoczynanie pobierania...',
  });
  notify();
  return id;
}

export function updateDownloadTask(
  id: string,
  patch: Partial<Pick<TransferProgressItem, 'progress' | 'message' | 'targetLabel' | 'fileName'>>
): void {
  const existing = downloadTasks.get(id);
  if (!existing || existing.status !== 'active') return;
  downloadTasks.set(id, { ...existing, ...patch });
  notify();
}

export function completeDownloadTask(id: string, message = 'Pobrano plik'): void {
  const existing = downloadTasks.get(id);
  if (!existing) return;
  downloadTasks.set(id, {
    ...existing,
    progress: 100,
    status: 'completed',
    message,
  });
  notify();
  window.setTimeout(() => {
    const curr = downloadTasks.get(id);
    if (curr && curr.status === 'completed') {
      downloadTasks.delete(id);
      notify();
    }
  }, 2200);
}

export function failDownloadTask(id: string, message: string): void {
  const existing = downloadTasks.get(id);
  if (!existing) return;
  downloadTasks.set(id, {
    ...existing,
    status: 'error',
    message,
  });
  notify();
}

export function dismissDownloadTask(id: string): void {
  if (downloadTasks.delete(id)) {
    notify();
  }
}

export async function readResponseBlobWithStreamProgress(
  res: Response,
  onProgress?: (info: { loaded: number; total: number; pct: number }) => void
): Promise<Blob> {
  const totalHeader = res.headers.get('content-length');
  const parsedTotal = totalHeader ? Number(totalHeader) : 0;
  const total = Number.isFinite(parsedTotal) && parsedTotal > 0 ? parsedTotal : 0;

  if (!onProgress || !res.body) {
    const blob = await res.blob();
    if (onProgress) {
      onProgress({ loaded: blob.size, total: total || blob.size, pct: 100 });
    }
    return blob;
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let loaded = 0;
  let lastEmitAt = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(new Uint8Array(value));
      loaded += value.byteLength;
      const now = Date.now();
      if (now - lastEmitAt >= 90) {
        lastEmitAt = now;
        const pct = total > 0 ? Math.min(99, Math.round((loaded / total) * 100)) : -1;
        onProgress({ loaded, total, pct });
      }
    }
  }

  onProgress({ loaded, total: total || loaded, pct: 100 });
  const contentType = res.headers.get('content-type') || 'application/octet-stream';
  return new Blob(chunks, { type: contentType });
}

export function formatDownloadByteProgress(loaded: number, total: number, verb = 'Pobieranie'): string {
  if (total > 0) {
    return `${verb} · ${formatBytes(loaded)} / ${formatBytes(total)}`;
  }
  if (loaded > 0) {
    return `${verb} · ${formatBytes(loaded)}...`;
  }
  return `${verb}...`;
}
