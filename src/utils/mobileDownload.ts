export const READY_DOWNLOAD_EVENT = 'dualdrive:ready-download';

export interface ReadyDownloadDetail {
  id: string;
  url: string;
  filename: string;
  file?: File;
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

export function notifyReadyDownload(url: string, filename: string, file?: File): void {
  if (typeof window === 'undefined') return;
  const detail: ReadyDownloadDetail = {
    id: `dl-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    url,
    filename,
    file,
  };
  window.dispatchEvent(new CustomEvent<ReadyDownloadDetail>(READY_DOWNLOAD_EVENT, { detail }));
}

/**
 * Triggers a download on a local blob: URL (never navigates to /api or external auth URLs).
 */
export function triggerSyncUrlDownload(blobOrSafeUrl: string, filename?: string): void {
  if (typeof document === 'undefined' || !blobOrSafeUrl) return;
  const anchor = document.createElement('a');
  anchor.href = blobOrSafeUrl;
  anchor.setAttribute('download', filename || 'plik');
  anchor.rel = 'noopener';
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  window.setTimeout(() => {
    anchor.remove();
  }, 4000);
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

/**
 * Saves an in-memory Blob on the user's device using a local blob: URL.
 * On mobile (iPhone / Android), also surfaces a 1-tap bottom banner with synchronous
 * <a href="blob:..." download> and native Share Sheet (Photos / Files) so the browser
 * never drops user activation and never triggers any external login redirect.
 */
export function saveBlobOnDevice(blob: Blob, filename: string): string {
  const blobUrl = URL.createObjectURL(blob);
  const safeName = filename || 'plik';
  const shareFile =
    typeof File === 'function'
      ? new File([blob], safeName, { type: blob.type || 'application/octet-stream' })
      : undefined;

  triggerSyncUrlDownload(blobUrl, safeName);

  if (isMobileDeviceBrowser()) {
    notifyReadyDownload(blobUrl, safeName, shareFile);
  }

  window.setTimeout(() => {
    URL.revokeObjectURL(blobUrl);
  }, 300_000);

  return blobUrl;
}
