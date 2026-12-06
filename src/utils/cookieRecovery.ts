const ERROR_RESET_GUARD_KEY = 'dualdrive_error_cookie_reset_at';
const ERROR_RESET_REASON_KEY = 'dualdrive_error_cookie_reset_reason';
const RESET_LOOP_WINDOW_MS = 15_000;

const SESSION_COOKIE_KEYS_TO_CLEAR = [
  'dualdrive_auth_cache_v1',
  'dualdrive_drive_oauth_v1',
];

export function clearAllBrowserCookies(): void {
  if (typeof document === 'undefined') return;
  const rawCookies = document.cookie ? document.cookie.split(';') : [];
  const hostname = typeof window !== 'undefined' ? window.location.hostname : '';
  const domainParts = hostname ? hostname.split('.') : [];
  const candidateDomains = new Set<string>(['']);
  if (hostname) {
    candidateDomains.add(hostname);
    candidateDomains.add(`.${hostname}`);
  }
  if (domainParts.length >= 2) {
    for (let i = 0; i <= domainParts.length - 2; i++) {
      const suffix = domainParts.slice(i).join('.');
      if (suffix) {
        candidateDomains.add(suffix);
        candidateDomains.add(`.${suffix}`);
      }
    }
  }

  const secureSuffix =
    typeof window !== 'undefined' && window.location.protocol === 'https:'
      ? '; Secure; SameSite=None'
      : '; SameSite=Lax';

  for (const cookie of rawCookies) {
    const eqIdx = cookie.indexOf('=');
    const name = (eqIdx >= 0 ? cookie.slice(0, eqIdx) : cookie).trim();
    if (!name) continue;
    for (const domain of candidateDomains) {
      const domainAttr = domain ? `; domain=${domain}` : '';
      document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; Max-Age=0; path=/${domainAttr}`;
      document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; Max-Age=0; path=/${domainAttr}${secureSuffix}`;
    }
  }
}

export async function clearServerCookiesAndCaches(clearServiceWorker = false): Promise<void> {
  if (typeof window === 'undefined') return;
  const tasks: Promise<unknown>[] = [];

  const isStaticGhPages = window.location.hostname.toLowerCase().endsWith('.github.io');
  if (!isStaticGhPages) {
    const apiBase = (() => {
      try {
        return (localStorage.getItem('dualdrive_api_base_url') || '').trim().replace(/\/+$/, '');
      } catch {
        return '';
      }
    })();
    const endpoint = apiBase ? `${apiBase}/api/auth/reset-cookies` : '/api/auth/reset-cookies';
    tasks.push(
      fetch(endpoint, {
        method: 'POST',
        headers: { 'X-Requested-With': 'DualDrive' },
        credentials: apiBase ? 'omit' : 'same-origin',
        keepalive: true,
      }).catch(() => {})
    );
  }

  if (clearServiceWorker) {
    if ('serviceWorker' in navigator && navigator.serviceWorker?.getRegistrations) {
      tasks.push(
        navigator.serviceWorker
          .getRegistrations()
          .then((regs) => Promise.all(regs.map((r) => r.unregister())))
          .catch(() => {})
      );
    }
    if ('caches' in window && window.caches?.keys) {
      tasks.push(
        window.caches
          .keys()
          .then((names) => Promise.all(names.map((n) => window.caches.delete(n))))
          .catch(() => {})
      );
    }
  }

  await Promise.race([
    Promise.allSettled(tasks),
    new Promise((resolve) => setTimeout(resolve, 750)),
  ]);
}

export function clearCorruptedSessionState(): void {
  clearAllBrowserCookies();
  if (typeof window === 'undefined') return;
  try {
    for (const key of SESSION_COOKIE_KEYS_TO_CLEAR) {
      localStorage.removeItem(key);
      sessionStorage.removeItem(key);
    }
  } catch {
    // Ignore storage errors
  }
}

export function getLastErrorResetReason(): string | null {
  try {
    return sessionStorage.getItem(ERROR_RESET_REASON_KEY);
  } catch {
    return null;
  }
}

export function wasRecentlyResetByError(): boolean {
  try {
    const last = Number(sessionStorage.getItem(ERROR_RESET_GUARD_KEY) || '0');
    return Boolean(last && Date.now() - last < RESET_LOOP_WINDOW_MS);
  } catch {
    return false;
  }
}

export function markErrorResetCompleted(reason?: string): void {
  try {
    sessionStorage.setItem(ERROR_RESET_GUARD_KEY, String(Date.now()));
    if (reason) {
      sessionStorage.setItem(ERROR_RESET_REASON_KEY, reason.slice(0, 300));
    }
  } catch {
    // Ignore sessionStorage errors
  }
}

export function clearErrorResetMarker(): void {
  try {
    sessionStorage.removeItem(ERROR_RESET_GUARD_KEY);
    sessionStorage.removeItem(ERROR_RESET_REASON_KEY);
  } catch {
    // Ignore
  }
}

let resetInProgress = false;

export async function resetSiteCookiesAndRecover(
  reason?: string,
  options: {
    autoReload?: boolean;
    clearServiceWorker?: boolean;
    preserveAuthState?: boolean;
  } = {}
): Promise<boolean> {
  if (resetInProgress) return false;
  resetInProgress = true;

  const {
    autoReload = true,
    clearServiceWorker = true,
    preserveAuthState = false,
  } = options;
  const recentlyReset = wasRecentlyResetByError();

  if (!preserveAuthState) {
    clearCorruptedSessionState();
  }
  markErrorResetCompleted(reason);
  await clearServerCookiesAndCaches(clearServiceWorker);

  if (autoReload && !recentlyReset && typeof window !== 'undefined') {
    const cleanSearch = (window.location.search || '')
      .replace(/[?&]_cb=\d+/g, '')
      .replace(/^&/, '?');
    const sep = cleanSearch ? '&' : '?';
    window.location.replace(
      `${window.location.pathname}${cleanSearch}${sep}_cb=${Date.now()}${window.location.hash}`
    );
    return true;
  }

  resetInProgress = false;
  return false;
}
