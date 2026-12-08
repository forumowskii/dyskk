export const READY_DOWNLOAD_EVENT = 'dualdrive:ready-download';

export interface ReadyDownloadDetail {
  id: string;
  url: string;
  filename: string;
}

export function isIOSBrowser(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent.toLowerCase();
  return (
    /iphone|ipad|ipod/.test(ua) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  );
}

export function isAndroidBrowser(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /android/i.test(navigator.userAgent);
}

export function isMobileDeviceBrowser(): boolean {
  return isIOSBrowser() || isAndroidBrowser();
}

export function notifyReadyDownload(url: string, filename: string): void {
  if (typeof window === 'undefined') return;
  const detail: ReadyDownloadDetail = {
    id: `dl-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    url,
    filename,
  };
  window.dispatchEvent(new CustomEvent<ReadyDownloadDetail>(READY_DOWNLOAD_EVENT, { detail }));
}

/**
 * Triggers a native browser download synchronously inside a user tap/click handler.
 * Preserves iOS Safari & Android Chrome transient user activation and avoids RAM buffering.
 */
export function triggerSyncUrlDownload(url: string, filename?: string): void {
  if (typeof document === 'undefined' || !url) return;
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.setAttribute('download', filename || '');
  anchor.rel = 'noopener';
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  window.setTimeout(() => {
    anchor.remove();
  }, 4000);
}

/**
 * Triggers a server URL download (with Content-Disposition: attachment) after an async step.
 * Uses location.assign on mobile so iOS Safari/Chrome and Android Chrome invoke native Download UI,
 * and also emits a clickable fallback prompt on mobile in case strict WebView blocks auto-start.
 */
export function triggerServerUrlDownloadAfterAsync(url: string, filename: string): void {
  if (typeof window === 'undefined' || !url) return;
  if (isMobileDeviceBrowser()) {
    notifyReadyDownload(url, filename);
    try {
      window.location.assign(url);
    } catch {
      triggerSyncUrlDownload(url, filename);
    }
    return;
  }
  triggerSyncUrlDownload(url, filename);
}

/**
 * Saves an in-memory Blob on the user's device and keeps the ObjectURL alive long enough
 * for Android DownloadManager and iOS fallback taps.
 */
export function saveBlobOnDevice(blob: Blob, filename: string): string {
  const blobUrl = URL.createObjectURL(blob);
  triggerSyncUrlDownload(blobUrl, filename);
  if (isMobileDeviceBrowser()) {
    notifyReadyDownload(blobUrl, filename);
  }
  window.setTimeout(() => {
    URL.revokeObjectURL(blobUrl);
  }, 180_000);
  return blobUrl;
}

export function canShareFilesBatch(files: File[]): boolean {
  if (typeof navigator === 'undefined' || files.length === 0) return false;
  if (typeof navigator.share !== 'function') return false;
  if (typeof navigator.canShare !== 'function') return false;
  try {
    return navigator.canShare({ files });
  } catch {
    return false;
  }
}
