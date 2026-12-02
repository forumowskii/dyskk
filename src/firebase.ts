import { getApps, initializeApp } from 'firebase/app';
import type { FirebaseApp } from 'firebase/app';
import {
  browserLocalPersistence,
  browserPopupRedirectResolver,
  browserSessionPersistence,
  createUserWithEmailAndPassword,
  getAuth,
  GoogleAuthProvider,
  indexedDBLocalPersistence,
  initializeAuth,
  onAuthStateChanged,
  sendPasswordResetEmail,
  setPersistence,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
} from 'firebase/auth';
import type { Auth, User } from 'firebase/auth';
import { get, getDatabase, onValue, ref, remove, set } from 'firebase/database';
import type { Database } from 'firebase/database';
import type {
  DriveAccountConfig,
  DriveFile,
  FirebaseAccessRequest,
  SavedFolderRecord,
  SharedItemRecord,
  WorkspaceSettings,
} from './types/drive';
import { handleBrowserDriveApi } from './utils/driveBrowserApi';

export const ADMIN_EMAIL = 'forumowskyyy@gmail.com';
export const DRIVE_OAUTH_SCOPES = ['https://www.googleapis.com/auth/drive'] as const;
export const API_BASE_URL_STORAGE_KEY = 'dualdrive_api_base_url';

export function isAdminEmail(email?: string | null): boolean {
  return (email || '').trim().toLowerCase() === ADMIN_EMAIL;
}

export const DEFAULT_RTDB_URL_US = 'https://dysk-googl-default-rtdb.firebaseio.com';
export const DEFAULT_RTDB_URL_EU =
  'https://dysk-googl-default-rtdb.europe-west1.firebasedatabase.app';
export const RTDB_URL_STORAGE_KEY = 'dualdrive_rtdb_url';
export const AUTH_CACHE_STORAGE_KEY = 'dualdrive_auth_cache_v1';
export const DRIVE_OAUTH_STORAGE_KEY = 'dualdrive_drive_oauth_v1';

export interface AuthUserSummary {
  uid: string;
  email: string;
  displayName: string;
  photoURL: string;
}

const baseFirebaseConfig = {
  apiKey: 'AIzaSyAoOAsHKnguafVv4SDgsGBH0DLMjBLlnsY',
  authDomain: 'dysk-googl.firebaseapp.com',
  projectId: 'dysk-googl',
  storageBucket: 'dysk-googl.firebasestorage.app',
  messagingSenderId: '707910673363',
  appId: '1:707910673363:web:391cbac53ded57f6784526',
};

export function getSavedRtdbUrl(): string {
  const fromStorage =
    typeof window !== 'undefined' ? localStorage.getItem(RTDB_URL_STORAGE_KEY)?.trim() : '';
  const fromEnv = (import.meta.env.VITE_FIREBASE_DATABASE_URL as string | undefined)?.trim();
  // Project dysk-googl RTDB lives in europe-west1; migrate stale US default automatically
  if (fromStorage && fromStorage !== DEFAULT_RTDB_URL_US) {
    return fromStorage;
  }
  return fromEnv || DEFAULT_RTDB_URL_EU;
}

let cachedApp: FirebaseApp | null = null;
let cachedAuth: Auth | null = null;
let cachedDriveOAuthApp: FirebaseApp | null = null;
let cachedDriveOAuthAuth: Auth | null = null;
let persistencePromise: Promise<void> | null = null;
const dbCache = new Map<string, Database>();

export interface DriveOAuthTokenEntry {
  accessToken: string;
  email: string;
  displayName: string;
  expiresAt: number;
}

const driveTokensByAccountId = new Map<string, DriveOAuthTokenEntry>();
const driveTokensByEmail = new Map<string, DriveOAuthTokenEntry>();
let defaultDriveToken: DriveOAuthTokenEntry | null = null;
let hydratedOAuthUid: string | null = null;
const driveTokenListeners = new Set<() => void>();

interface PersistedDriveOAuthState {
  ownerUid: string;
  defaultToken: DriveOAuthTokenEntry | null;
  byAccountId: Record<string, DriveOAuthTokenEntry>;
  byEmail: Record<string, DriveOAuthTokenEntry>;
}

function notifyDriveTokenListeners(): void {
  driveTokenListeners.forEach((listener) => {
    try {
      listener();
    } catch {
      // Ignore listener error
    }
  });
}

function isTokenValid(entry: DriveOAuthTokenEntry | null | undefined): entry is DriveOAuthTokenEntry {
  return Boolean(entry && entry.accessToken && entry.expiresAt > Date.now() + 30_000);
}

function persistDriveOAuthState(explicitUid?: string): void {
  if (typeof window === 'undefined') return;
  const uid = explicitUid || cachedAuth?.currentUser?.uid || hydratedOAuthUid || getCachedAuthUser()?.uid || '';
  if (!uid) return;

  const byAccountId: Record<string, DriveOAuthTokenEntry> = {};
  for (const [key, val] of driveTokensByAccountId.entries()) {
    if (isTokenValid(val)) {
      byAccountId[key] = val;
    } else {
      driveTokensByAccountId.delete(key);
    }
  }

  const byEmail: Record<string, DriveOAuthTokenEntry> = {};
  for (const [key, val] of driveTokensByEmail.entries()) {
    if (isTokenValid(val)) {
      byEmail[key] = val;
    } else {
      driveTokensByEmail.delete(key);
    }
  }

  if (!isTokenValid(defaultDriveToken)) {
    defaultDriveToken = null;
  }

  const payload: PersistedDriveOAuthState = {
    ownerUid: uid,
    defaultToken: defaultDriveToken,
    byAccountId,
    byEmail,
  };
  const serialized = JSON.stringify(payload);
  try {
    localStorage.setItem(DRIVE_OAUTH_STORAGE_KEY, serialized);
  } catch {
    // Ignore storage quota error
  }
  try {
    sessionStorage.setItem(DRIVE_OAUTH_STORAGE_KEY, serialized);
  } catch {
    // Ignore sessionStorage error
  }
}

function clearPersistedDriveOAuthState(): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.removeItem(DRIVE_OAUTH_STORAGE_KEY);
  } catch {
    // Ignore
  }
  try {
    sessionStorage.removeItem(DRIVE_OAUTH_STORAGE_KEY);
  } catch {
    // Ignore
  }
}

export function restoreDriveOAuthTokensForUid(uid: string): boolean {
  if (!uid || typeof window === 'undefined') return false;
  if (hydratedOAuthUid === uid && getAllConnectedDriveOAuthTokens().length > 0) {
    return true;
  }

  let raw = '';
  try {
    raw = localStorage.getItem(DRIVE_OAUTH_STORAGE_KEY) || '';
  } catch {
    raw = '';
  }
  if (!raw) {
    try {
      raw = sessionStorage.getItem(DRIVE_OAUTH_STORAGE_KEY) || '';
    } catch {
      raw = '';
    }
  }
  if (!raw) {
    hydratedOAuthUid = uid;
    return false;
  }

  try {
    const parsed = JSON.parse(raw) as Partial<PersistedDriveOAuthState>;
    if (!parsed || parsed.ownerUid !== uid) {
      if (parsed?.ownerUid && parsed.ownerUid !== uid) {
        clearPersistedDriveOAuthState();
      }
      hydratedOAuthUid = uid;
      return false;
    }

    let restoredAny = false;
    if (isTokenValid(parsed.defaultToken)) {
      defaultDriveToken = parsed.defaultToken;
      restoredAny = true;
    }
    if (parsed.byAccountId && typeof parsed.byAccountId === 'object') {
      for (const [accId, entry] of Object.entries(parsed.byAccountId)) {
        if (accId && isTokenValid(entry)) {
          driveTokensByAccountId.set(accId, entry);
          restoredAny = true;
        }
      }
    }
    if (parsed.byEmail && typeof parsed.byEmail === 'object') {
      for (const [emailKey, entry] of Object.entries(parsed.byEmail)) {
        if (emailKey && isTokenValid(entry)) {
          driveTokensByEmail.set(emailKey.toLowerCase(), entry);
          restoredAny = true;
        }
      }
    }
    hydratedOAuthUid = uid;
    if (restoredAny) {
      persistDriveOAuthState(uid);
      notifyDriveTokenListeners();
    }
    return restoredAny;
  } catch {
    hydratedOAuthUid = uid;
    return false;
  }
}

export function clearAllDriveOAuthTokens(clearStorage = true): void {
  driveTokensByAccountId.clear();
  driveTokensByEmail.clear();
  defaultDriveToken = null;
  hydratedOAuthUid = null;
  if (clearStorage) {
    clearPersistedDriveOAuthState();
  }
  notifyDriveTokenListeners();
}

export function subscribeDriveOAuthTokens(listener: () => void): () => void {
  driveTokenListeners.add(listener);
  return () => {
    driveTokenListeners.delete(listener);
  };
}

let googleSignInBarrier: Promise<void> | null = null;

function buildDriveTokenEntry(
  accessToken: string,
  email: string,
  displayName: string
): DriveOAuthTokenEntry {
  return {
    accessToken,
    email: email.trim(),
    displayName,
    expiresAt: Date.now() + 50 * 60 * 1000,
  };
}

export async function connectDriveAccountOAuth(
  targetAccountId?: string,
  loginHintEmail?: string
): Promise<DriveOAuthTokenEntry> {
  const auth = getFirebaseAuth();
  if (persistencePromise) {
    await persistencePromise;
  }
  const provider = new GoogleAuthProvider();
  for (const scope of DRIVE_OAUTH_SCOPES) {
    provider.addScope(scope);
  }
  const cleanHint = (loginHintEmail || auth.currentUser?.email || '').trim();
  const customParams: Record<string, string> = {};
  if (cleanHint && cleanHint.includes('@')) {
    customParams.login_hint = cleanHint;
  } else {
    customParams.prompt = 'select_account';
  }
  provider.setCustomParameters(customParams);

  let resolveBarrier!: () => void;
  googleSignInBarrier = new Promise<void>((resolve) => {
    resolveBarrier = resolve;
  });

  try {
    const result = await signInWithPopup(auth, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    const accessToken = credential?.accessToken || '';
    if (!accessToken) {
      throw new Error('Google nie zwrócił tokenu dostępu do Dysku Google.');
    }

    const entry = buildDriveTokenEntry(
      accessToken,
      result.user.email || cleanHint || '',
      result.user.displayName || ''
    );

    if (entry.email) {
      driveTokensByEmail.set(entry.email.toLowerCase(), entry);
    }
    if (targetAccountId) {
      driveTokensByAccountId.set(targetAccountId, entry);
    }
    defaultDriveToken = entry;
    persistDriveOAuthState(auth.currentUser?.uid || result.user.uid);
    notifyDriveTokenListeners();
    return entry;
  } finally {
    resolveBarrier();
    googleSignInBarrier = null;
  }
}

export function disconnectDriveAccountOAuth(accountId?: string, accountEmail?: string): void {
  if (accountId) {
    driveTokensByAccountId.delete(accountId);
  }
  const normEmail = accountEmail?.trim().toLowerCase();
  if (normEmail) {
    driveTokensByEmail.delete(normEmail);
    if (defaultDriveToken?.email.toLowerCase() === normEmail) {
      defaultDriveToken = null;
    }
  } else if (!accountId) {
    defaultDriveToken = null;
  }
  persistDriveOAuthState();
  notifyDriveTokenListeners();
}

export function getExplicitDriveOAuthForAccount(
  accountId?: string,
  accountEmail?: string
): DriveOAuthTokenEntry | null {
  if (accountId) {
    const byId = driveTokensByAccountId.get(accountId);
    if (isTokenValid(byId)) return byId;
  }
  const normEmail = accountEmail?.trim().toLowerCase();
  if (normEmail) {
    const byEmail = driveTokensByEmail.get(normEmail);
    if (isTokenValid(byEmail)) return byEmail;
  }
  return null;
}

export function getDefaultDriveOAuthToken(): DriveOAuthTokenEntry | null {
  if (isTokenValid(defaultDriveToken)) return defaultDriveToken;
  for (const entry of driveTokensByEmail.values()) {
    if (isTokenValid(entry)) return entry;
  }
  for (const entry of driveTokensByAccountId.values()) {
    if (isTokenValid(entry)) return entry;
  }
  return null;
}

export function getDriveOAuthTokenForAccount(
  accountId?: string,
  accountEmail?: string
): DriveOAuthTokenEntry | null {
  return (
    getExplicitDriveOAuthForAccount(accountId, accountEmail) || getDefaultDriveOAuthToken()
  );
}

export function getAllConnectedDriveOAuthTokens(): DriveOAuthTokenEntry[] {
  const seenTokens = new Set<string>();
  const result: DriveOAuthTokenEntry[] = [];
  const pushValid = (entry: DriveOAuthTokenEntry | null | undefined) => {
    if (!isTokenValid(entry)) return;
    if (seenTokens.has(entry.accessToken)) return;
    seenTokens.add(entry.accessToken);
    result.push(entry);
  };
  pushValid(defaultDriveToken);
  for (const entry of driveTokensByAccountId.values()) pushValid(entry);
  for (const entry of driveTokensByEmail.values()) pushValid(entry);
  return result;
}

function getOrCreateFirebaseApp(): FirebaseApp {
  if (cachedApp) return cachedApp;
  const existing = getApps().find((a) => a.name === 'dualdrive-rtdb');
  cachedApp = existing || initializeApp(baseFirebaseConfig, 'dualdrive-rtdb');
  return cachedApp;
}

export function getFirebaseAuth(): Auth {
  if (!cachedAuth) {
    const app = getOrCreateFirebaseApp();
    try {
      cachedAuth = initializeAuth(app, {
        persistence: [
          browserLocalPersistence,
          indexedDBLocalPersistence,
          browserSessionPersistence,
        ],
        popupRedirectResolver: browserPopupRedirectResolver,
      });
    } catch {
      cachedAuth = getAuth(app);
    }
    cachedAuth.languageCode = 'pl';
    persistencePromise = setPersistence(cachedAuth, browserLocalPersistence).catch(() => {});
  }
  return cachedAuth;
}

export function getCachedAuthUser(): AuthUserSummary | null {
  try {
    const raw = localStorage.getItem(AUTH_CACHE_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<AuthUserSummary>;
    if (typeof parsed.uid === 'string' && parsed.uid) {
      return {
        uid: parsed.uid,
        email: typeof parsed.email === 'string' ? parsed.email : '',
        displayName: typeof parsed.displayName === 'string' ? parsed.displayName : '',
        photoURL: typeof parsed.photoURL === 'string' ? parsed.photoURL : '',
      };
    }
  } catch {
    // Ignore invalid cache
  }
  return null;
}

export function saveCachedAuthUser(user: User): AuthUserSummary {
  const summary: AuthUserSummary = {
    uid: user.uid,
    email: user.email || '',
    displayName: user.displayName || '',
    photoURL: user.photoURL || '',
  };
  try {
    localStorage.setItem(AUTH_CACHE_STORAGE_KEY, JSON.stringify(summary));
  } catch {
    // Ignore quota errors
  }
  return summary;
}

export function clearCachedAuthUser(): void {
  try {
    localStorage.removeItem(AUTH_CACHE_STORAGE_KEY);
  } catch {
    // Ignore
  }
}

export function subscribeAuthState(onChange: (user: User | null) => void): () => void {
  const auth = getFirebaseAuth();
  let active = true;
  const authWithReady = auth as Auth & { authStateReady?: () => Promise<void> };
  const readyPromise =
    typeof authWithReady.authStateReady === 'function'
      ? authWithReady.authStateReady().catch(() => {})
      : Promise.resolve();

  const unsub = onAuthStateChanged(auth, (user) => {
    void (async () => {
      await readyPromise;
      if (user && googleSignInBarrier) {
        await googleSignInBarrier;
      }
      if (!active) return;
      if (!user) {
        clearAllDriveOAuthTokens(true);
        onChange(null);
        return;
      }
      restoreDriveOAuthTokensForUid(user.uid);
      onChange(user);
    })();
  });
  return () => {
    active = false;
    unsub();
  };
}

export async function signInWithGoogle(): Promise<User> {
  const auth = getFirebaseAuth();
  if (persistencePromise) {
    await persistencePromise;
  }
  const provider = new GoogleAuthProvider();
  for (const scope of DRIVE_OAUTH_SCOPES) {
    provider.addScope(scope);
  }
  provider.setCustomParameters({ prompt: 'select_account' });

  let resolveBarrier!: () => void;
  googleSignInBarrier = new Promise<void>((resolve) => {
    resolveBarrier = resolve;
  });

  try {
    const cred = await signInWithPopup(auth, provider);
    const credential = GoogleAuthProvider.credentialFromResult(cred);
    if (credential?.accessToken) {
      const entry = buildDriveTokenEntry(
        credential.accessToken,
        cred.user.email || '',
        cred.user.displayName || ''
      );
      if (entry.email) {
        driveTokensByEmail.set(entry.email.toLowerCase(), entry);
      }
      defaultDriveToken = entry;
      persistDriveOAuthState(cred.user.uid);
      notifyDriveTokenListeners();
    }
    return cred.user;
  } finally {
    resolveBarrier();
    googleSignInBarrier = null;
  }
}

export async function signInWithEmail(email: string, password: string): Promise<User> {
  const auth = getFirebaseAuth();
  if (persistencePromise) {
    await persistencePromise;
  }
  const cred = await signInWithEmailAndPassword(auth, email.trim(), password);
  return cred.user;
}

export async function registerWithEmail(email: string, password: string): Promise<User> {
  const auth = getFirebaseAuth();
  if (persistencePromise) {
    await persistencePromise;
  }
  const cred = await createUserWithEmailAndPassword(auth, email.trim(), password);
  return cred.user;
}

export async function resetPasswordWithEmail(email: string): Promise<void> {
  const auth = getFirebaseAuth();
  await sendPasswordResetEmail(auth, email.trim());
}

export async function signOutFirebase(): Promise<void> {
  const auth = getFirebaseAuth();
  clearCachedAuthUser();
  clearAllDriveOAuthTokens(true);
  if (cachedDriveOAuthAuth) {
    await signOut(cachedDriveOAuthAuth).catch(() => {});
  }
  await signOut(auth);
}

export async function getCurrentIdToken(forceRefresh = false): Promise<string | null> {
  const auth = getFirebaseAuth();
  const authWithReady = auth as Auth & { authStateReady?: () => Promise<void> };
  if (!auth.currentUser && typeof authWithReady.authStateReady === 'function') {
    await authWithReady.authStateReady().catch(() => {});
  }
  const user = auth.currentUser;
  if (!user) return null;
  return user.getIdToken(forceRefresh);
}

export function getConfiguredApiBaseUrl(): string {
  const fromStorage =
    typeof window !== 'undefined' ? localStorage.getItem(API_BASE_URL_STORAGE_KEY)?.trim() : '';
  const fromEnv = (import.meta.env.VITE_API_BASE_URL as string | undefined)?.trim();
  const chosen = (fromStorage || fromEnv || '').replace(/\/+$/, '');
  return chosen;
}

let browserOnlyMode: boolean | null = null;

function isGitHubPagesHost(): boolean {
  if (typeof window === 'undefined') return false;
  return window.location.hostname.toLowerCase().endsWith('.github.io');
}

export function isBrowserOnlyDriveMode(): boolean {
  if (getConfiguredApiBaseUrl()) return false;
  if (browserOnlyMode !== null) return browserOnlyMode;
  if (isGitHubPagesHost()) {
    browserOnlyMode = true;
    return true;
  }
  return false;
}

export function resetBackendDetection(): void {
  browserOnlyMode = null;
}

function getBrowserDriveContext() {
  const user = cachedAuth?.currentUser;
  return {
    projectId: baseFirebaseConfig.projectId || 'dysk-googl',
    userEmail: user?.email || '',
    userName: user?.displayName || '',
    getTokenForAccount: getDriveOAuthTokenForAccount,
    getExplicitTokenForAccount: getExplicitDriveOAuthForAccount,
    getDefaultToken: getDefaultDriveOAuthToken,
    getAllTokens: getAllConnectedDriveOAuthTokens,
  };
}

export function resolveApiUrl(rawUrl: string): string {
  if (!rawUrl.startsWith('/api/')) return rawUrl;
  const base = getConfiguredApiBaseUrl();
  return base ? `${base}${rawUrl}` : rawUrl;
}

export async function readJsonSafe<T = Record<string, unknown>>(
  res: Response,
  fallbackError = 'Nieprawidłowa odpowiedź z serwera.'
): Promise<T> {
  const text = await res.text();
  const trimmed = text.trim();
  if (!trimmed) {
    if (!res.ok) {
      throw new Error(`${fallbackError} (HTTP ${res.status})`);
    }
    return {} as T;
  }

  try {
    return JSON.parse(trimmed) as T;
  } catch {
    const lower = trimmed.toLowerCase();
    if (lower.startsWith('<') || lower.includes('<html') || lower.includes('<!doctype')) {
      throw new Error(
        `Serwer zwrócił stronę HTML zamiast odpowiedzi JSON (HTTP ${res.status}). Odśwież stronę lub połącz główne konto Google Drive w trybie przeglądarkowym.`
      );
    }
    throw new Error(`${fallbackError} (${trimmed.slice(0, 140)})`);
  }
}

export async function authorizedFetch(
  input: RequestInfo | URL,
  init: RequestInit & { driveOAuthToken?: string | null } = {}
): Promise<Response> {
  const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
  const isApiCall = urlStr.startsWith('/api/');

  if (isApiCall && isBrowserOnlyDriveMode()) {
    return handleBrowserDriveApi(urlStr, init, getBrowserDriveContext());
  }

  const { driveOAuthToken, ...fetchInit } = init;
  const headers = new Headers(fetchInit.headers);
  headers.set('X-Requested-With', 'DualDrive');
  const token = await getCurrentIdToken();
  if (token && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  const effectiveDriveToken =
    driveOAuthToken ||
    (urlStr.startsWith('/api/drive/') ? getDefaultDriveOAuthToken()?.accessToken : null) ||
    null;
  if (effectiveDriveToken && !headers.has('X-Drive-OAuth-Token')) {
    headers.set('X-Drive-OAuth-Token', effectiveDriveToken);
  }

  const targetInput = typeof input === 'string' && isApiCall ? resolveApiUrl(input) : input;
  const apiBase = getConfiguredApiBaseUrl();

  try {
    const res = await fetch(targetInput, {
      ...fetchInit,
      headers,
      credentials: apiBase ? 'omit' : 'same-origin',
    });

    if (isApiCall && !apiBase) {
      const cType = (res.headers.get('content-type') || '').toLowerCase();
      const isHtmlResponse = cType.includes('text/html');
      const isStaticHostFallback =
        res.status === 404 ||
        res.status === 405 ||
        (isHtmlResponse && res.status < 500);
      if (isStaticHostFallback) {
        browserOnlyMode = true;
        return handleBrowserDriveApi(urlStr, init, getBrowserDriveContext());
      }
      if (isHtmlResponse && res.status >= 500) {
        return handleBrowserDriveApi(urlStr, init, getBrowserDriveContext());
      }
      if (urlStr === '/api/drive/status' && cType.includes('application/json')) {
        browserOnlyMode = false;
      }
    }

    return res;
  } catch (err) {
    if (isApiCall && !apiBase) {
      if (urlStr === '/api/drive/status' || browserOnlyMode === true) {
        browserOnlyMode = true;
        return handleBrowserDriveApi(urlStr, init, getBrowserDriveContext());
      }
    }
    throw err;
  }
}

export function translateAuthError(err: unknown): { code: string; message: string } {
  const maybe = err as { code?: string; message?: string };
  const code = maybe?.code || '';
  if (code === 'auth/popup-closed-by-user') {
    return { code, message: 'Okno logowania Google zostało zamknięte przed zakończeniem.' };
  }
  if (code === 'auth/popup-blocked') {
    return {
      code,
      message: 'Przeglądarka zablokowała okno logowania Google. Zezwól na wyskakujące okna dla tej strony.',
    };
  }
  if (code === 'auth/invalid-credential' || code === 'auth/wrong-password' || code === 'auth/user-not-found') {
    return {
      code,
      message: 'Nieprawidłowy adres e-mail lub hasło.',
    };
  }
  if (code === 'auth/email-already-in-use') {
    return {
      code,
      message: 'Konto z tym adresem e-mail już istnieje. Przełącz na zakładkę „Logowanie”.',
    };
  }
  if (code === 'auth/weak-password') {
    return {
      code,
      message: 'Hasło jest zbyt słabe — wpisz co najmniej 6 znaków.',
    };
  }
  if (code === 'auth/invalid-email') {
    return {
      code,
      message: 'Podaj prawidłowy adres e-mail.',
    };
  }
  if (code === 'auth/too-many-requests') {
    return {
      code,
      message: 'Zbyt wiele prób logowania. Odczekaj chwilę lub zresetuj hasło.',
    };
  }
  if (code === 'auth/operation-not-allowed') {
    return {
      code,
      message:
        'Ta metoda logowania nie jest jeszcze włączona w projekcie Firebase (Authentication → Sign-in method).',
    };
  }
  if (code === 'auth/unauthorized-domain') {
    return {
      code,
      message:
        'Ta domena nie znajduje się na liście autoryzowanych domen w Firebase Authentication.',
    };
  }
  if (code === 'auth/network-request-failed') {
    return {
      code,
      message: 'Błąd połączenia sieciowego podczas logowania do Firebase.',
    };
  }
  return {
    code,
    message: maybe?.message || 'Nie udało się zalogować przez Firebase Authentication.',
  };
}

export function getRealtimeDb(customUrl?: string): { db: Database; url: string } {
  const targetUrl = (customUrl ?? getSavedRtdbUrl()).trim().replace(/\/+$/, '');
  const existingDb = dbCache.get(targetUrl);
  if (existingDb) {
    return { db: existingDb, url: targetUrl };
  }

  const app = getOrCreateFirebaseApp();
  const db = getDatabase(app, targetUrl);
  dbCache.set(targetUrl, db);
  return { db, url: targetUrl };
}

function normalizeAdditionalFolders(raw: unknown) {
  if (!Array.isArray(raw)) return undefined;
  const list = raw
    .filter((f): f is Record<string, unknown> => Boolean(f && typeof f === 'object'))
    .map((f, i) => ({
      id: typeof f.id === 'string' && f.id ? f.id : `lf-${i + 1}`,
      name: typeof f.name === 'string' ? f.name : 'Folder',
      folderId: typeof f.folderId === 'string' ? f.folderId : '',
    }))
    .filter((f) => f.folderId.trim().length > 0);
  return list.length > 0 ? list : undefined;
}

function normalizeAccountsSnapshot(val: unknown): DriveAccountConfig[] {
  if (!val) return [];
  const rawList = Array.isArray(val) ? val : Object.values(val as Record<string, unknown>);
  return rawList
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((item, idx) => {
      const additionalFolders = normalizeAdditionalFolders(item.additionalFolders);
      return {
        id: typeof item.id === 'string' && item.id ? item.id : `acc-${idx + 1}`,
        name: typeof item.name === 'string' ? item.name : `Konto ${idx + 1}`,
        email: typeof item.email === 'string' ? item.email : '',
        folderId: typeof item.folderId === 'string' ? item.folderId : '',
        pathLabel: typeof item.pathLabel === 'string' ? item.pathLabel : '',
        quotaLimitGb:
          typeof item.quotaLimitGb === 'number' &&
          Number.isFinite(item.quotaLimitGb) &&
          item.quotaLimitGb > 0
            ? item.quotaLimitGb
            : 15,
        extraUsedGb:
          typeof item.extraUsedGb === 'number' &&
          Number.isFinite(item.extraUsedGb) &&
          item.extraUsedGb > 0
            ? item.extraUsedGb
            : 0,
        ...(additionalFolders ? { additionalFolders } : {}),
      };
    })
    .filter((a) => a.folderId || a.email || a.pathLabel || a.name);
}

export function subscribeAccountsFromRtdb(
  databaseUrl: string,
  uid: string,
  onData: (accounts: DriveAccountConfig[], existsInDb: boolean) => void,
  onError: (message: string) => void
): () => void {
  try {
    const { db } = getRealtimeDb(databaseUrl);
    const accountsRef = ref(db, `dualdrive/users/${uid}/accounts`);
    const unsubscribe = onValue(
      accountsRef,
      (snapshot) => {
        const exists = snapshot.exists();
        const normalized = normalizeAccountsSnapshot(snapshot.val());
        onData(normalized, exists);
      },
      (err) => {
        onError(translateRtdbError(err));
      }
    );
    return unsubscribe;
  } catch (err) {
    onError(translateRtdbError(err));
    return () => {};
  }
}

export async function saveAccountsToRtdb(
  uid: string,
  accounts: DriveAccountConfig[],
  databaseUrl?: string
): Promise<void> {
  const { db } = getRealtimeDb(databaseUrl);
  const sanitized = accounts.map((acc) => {
    const additionalFolders = Array.isArray(acc.additionalFolders)
      ? acc.additionalFolders
          .filter((f) => f && f.folderId && f.folderId.trim().length > 0)
          .map((f) => ({
            id: f.id,
            name: f.name || 'Folder',
            folderId: f.folderId.trim(),
          }))
      : [];
    return {
      id: acc.id,
      name: acc.name,
      email: acc.email || '',
      folderId: acc.folderId || '',
      pathLabel: acc.pathLabel || '',
      quotaLimitGb:
        typeof acc.quotaLimitGb === 'number' &&
        Number.isFinite(acc.quotaLimitGb) &&
        acc.quotaLimitGb > 0
          ? acc.quotaLimitGb
          : 15,
      extraUsedGb:
        typeof acc.extraUsedGb === 'number' &&
        Number.isFinite(acc.extraUsedGb) &&
        acc.extraUsedGb > 0
          ? acc.extraUsedGb
          : 0,
      ...(additionalFolders.length > 0 ? { additionalFolders } : {}),
    };
  });
  await set(ref(db, `dualdrive/users/${uid}/accounts`), sanitized);
  await set(ref(db, `dualdrive/users/${uid}/updatedAt`), Date.now());
}

export function subscribeSettingsFromRtdb(
  databaseUrl: string,
  uid: string,
  onData: (settings: WorkspaceSettings) => void
): () => void {
  try {
    const { db } = getRealtimeDb(databaseUrl);
    const settingsRef = ref(db, `dualdrive/users/${uid}/settings`);
    return onValue(
      settingsRef,
      (snapshot) => {
        if (snapshot.exists() && typeof snapshot.val() === 'object' && snapshot.val() !== null) {
          const raw = snapshot.val() as Record<string, unknown>;
          onData({
            workspaceMode: raw.workspaceMode === 'separate' ? 'separate' : 'merged',
          });
        }
      },
      () => {
        // Ignore settings sync errors
      }
    );
  } catch {
    return () => {};
  }
}

export async function saveSettingsToRtdb(
  uid: string,
  settings: WorkspaceSettings,
  databaseUrl?: string
): Promise<void> {
  const { db } = getRealtimeDb(databaseUrl);
  await set(ref(db, `dualdrive/users/${uid}/settings`), {
    workspaceMode: settings.workspaceMode,
  });
}

export function subscribeSelectionFromRtdb(
  databaseUrl: string,
  uid: string,
  onData: (selection: { leftAccountId?: string; rightAccountId?: string }) => void
): () => void {
  try {
    const { db } = getRealtimeDb(databaseUrl);
    const selectionRef = ref(db, `dualdrive/users/${uid}/selection`);
    return onValue(
      selectionRef,
      (snapshot) => {
        if (snapshot.exists() && typeof snapshot.val() === 'object') {
          onData(snapshot.val() as { leftAccountId?: string; rightAccountId?: string });
        }
      },
      () => {
        // Ignore selection sync error; accounts listener handles surface errors
      }
    );
  } catch {
    return () => {};
  }
}

export async function saveSelectionToRtdb(
  uid: string,
  leftAccountId: string,
  rightAccountId: string,
  databaseUrl?: string
): Promise<void> {
  const { db } = getRealtimeDb(databaseUrl);
  await set(ref(db, `dualdrive/users/${uid}/selection`), {
    leftAccountId,
    rightAccountId,
  });
}

function normalizeFoldersSnapshot(val: unknown): SavedFolderRecord[] {
  if (!val || typeof val !== 'object') return [];
  const entries = Object.values(val as Record<string, unknown>);
  return entries
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((item) => ({
      id: typeof item.id === 'string' ? item.id : '',
      name: typeof item.name === 'string' ? item.name : 'Folder',
      parentId: typeof item.parentId === 'string' ? item.parentId : '',
      accountId: typeof item.accountId === 'string' ? item.accountId : '',
      pathLabel: typeof item.pathLabel === 'string' ? item.pathLabel : '',
      ownerEmail: typeof item.ownerEmail === 'string' ? item.ownerEmail : '',
      fileCount: typeof item.fileCount === 'number' && Number.isFinite(item.fileCount) ? item.fileCount : 0,
      folderCount:
        typeof item.folderCount === 'number' && Number.isFinite(item.folderCount)
          ? item.folderCount
          : 0,
      totalBytes:
        typeof item.totalBytes === 'number' && Number.isFinite(item.totalBytes)
          ? item.totalBytes
          : 0,
      canUpload: typeof item.canUpload === 'boolean' ? item.canUpload : true,
      updatedAt:
        typeof item.updatedAt === 'number' && Number.isFinite(item.updatedAt)
          ? item.updatedAt
          : Date.now(),
    }))
    .filter((f) => Boolean(f.id))
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

export function subscribeFoldersFromRtdb(
  databaseUrl: string,
  uid: string,
  onData: (folders: SavedFolderRecord[]) => void,
  onError?: (message: string) => void
): () => void {
  try {
    const { db } = getRealtimeDb(databaseUrl);
    const foldersRef = ref(db, `dualdrive/users/${uid}/folders`);
    return onValue(
      foldersRef,
      (snapshot) => {
        onData(normalizeFoldersSnapshot(snapshot.val()));
      },
      (err) => {
        if (onError) onError(translateRtdbError(err));
      }
    );
  } catch (err) {
    if (onError) onError(translateRtdbError(err));
    return () => {};
  }
}

export async function upsertFolderInRtdb(
  uid: string,
  folder: SavedFolderRecord,
  databaseUrl?: string
): Promise<void> {
  const { db } = getRealtimeDb(databaseUrl);
  await set(ref(db, `dualdrive/users/${uid}/folders/${folder.id}`), {
    id: folder.id,
    name: folder.name,
    parentId: folder.parentId || '',
    accountId: folder.accountId || '',
    pathLabel: folder.pathLabel || '',
    ownerEmail: folder.ownerEmail || '',
    fileCount: folder.fileCount,
    folderCount: folder.folderCount,
    totalBytes: folder.totalBytes,
    canUpload: Boolean(folder.canUpload),
    updatedAt: folder.updatedAt || Date.now(),
  });
}

export async function removeFolderFromRtdb(
  uid: string,
  folderId: string,
  databaseUrl?: string
): Promise<void> {
  const { db } = getRealtimeDb(databaseUrl);
  await remove(ref(db, `dualdrive/users/${uid}/folders/${folderId}`));
}

export async function testRtdbConnection(
  databaseUrl: string,
  uid: string
): Promise<{ ok: boolean; error?: string }> {
  try {
    const { db } = getRealtimeDb(databaseUrl);
    const timeoutPromise = new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error('TIMEOUT')), 6000)
    );
    await Promise.race([get(ref(db, `dualdrive/users/${uid}/accounts`)), timeoutPromise]);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: translateRtdbError(err) };
  }
}

export function translateRtdbError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  const lower = msg.toLowerCase();
  if (lower.includes('permission_denied') || lower.includes('permission denied')) {
    return 'Brak uprawnień (PERMISSION_DENIED) — włącz reguły dla zalogowanego użytkownika w Firebase Console → Realtime Database → Reguły.';
  }
  if (lower === 'timeout') {
    return 'Przekroczono czas oczekiwania — sprawdź, czy Realtime Database została utworzona w regionie Europe West lub US.';
  }
  if (lower.includes('fatal') || lower.includes('database url')) {
    return 'Nieprawidłowy adres Realtime Database URL.';
  }
  return `Błąd Firebase RTDB: ${msg}`;
}

export function encodeEmailForRtdbKey(email: string): string {
  const normalized = email.trim().toLowerCase();
  if (!normalized) return '';
  try {
    const bytes = new TextEncoder().encode(normalized);
    let binary = '';
    for (const b of bytes) {
      binary += String.fromCharCode(b);
    }
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  } catch {
    return encodeURIComponent(normalized).replace(/\./g, '%2E');
  }
}

export function subscribeSharedWithMeFromRtdb(
  databaseUrl: string,
  recipientEmail: string,
  onData: (items: DriveFile[]) => void,
  onError?: (message: string) => void
): () => void {
  const recipientKey = encodeEmailForRtdbKey(recipientEmail);
  if (!recipientKey) {
    onData([]);
    return () => {};
  }
  try {
    const { db } = getRealtimeDb(databaseUrl);
    const sharedRef = ref(db, `dualdrive/sharesByRecipient/${recipientKey}`);
    return onValue(
      sharedRef,
      (snapshot) => {
        const val = snapshot.val();
        if (!val || typeof val !== 'object') {
          onData([]);
          return;
        }
        const rows = Object.values(val as Record<string, unknown>)
          .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
          .map((item): DriveFile => {
            const id = typeof item.id === 'string' ? item.id : '';
            return {
              id,
              name: typeof item.name === 'string' ? item.name : 'Plik',
              mimeType:
                typeof item.mimeType === 'string'
                  ? item.mimeType
                  : 'application/octet-stream',
              size: typeof item.size === 'string' ? item.size : undefined,
              modifiedTime:
                typeof item.modifiedTime === 'string' ? item.modifiedTime : undefined,
              webViewLink: typeof item.webViewLink === 'string' ? item.webViewLink : undefined,
              parents: typeof item.parentId === 'string' && item.parentId ? [item.parentId] : undefined,
              sourceAccountId:
                typeof item.sourceAccountId === 'string' ? item.sourceAccountId : undefined,
              sourceAccountName:
                typeof item.sourceAccountName === 'string' ? item.sourceAccountName : undefined,
              sharedByEmail:
                typeof item.sharedByEmail === 'string' ? item.sharedByEmail : undefined,
              sharedByName:
                typeof item.sharedByName === 'string' ? item.sharedByName : undefined,
              sharedRole: item.role === 'writer' ? 'writer' : 'reader',
              sharedAt:
                typeof item.sharedAt === 'number' && Number.isFinite(item.sharedAt)
                  ? item.sharedAt
                  : 0,
            };
          })
          .filter((f) => Boolean(f.id))
          .sort((a, b) => (b.sharedAt || 0) - (a.sharedAt || 0));
        onData(rows);
      },
      (err) => {
        if (onError) onError(translateRtdbError(err));
      }
    );
  } catch (err) {
    if (onError) onError(translateRtdbError(err));
    return () => {};
  }
}

export async function saveShareToRtdb(
  ownerUid: string,
  ownerEmail: string,
  ownerName: string,
  recipientEmail: string,
  role: 'reader' | 'writer',
  file: DriveFile,
  databaseUrl?: string
): Promise<void> {
  const cleanRecipient = recipientEmail.trim().toLowerCase();
  const recipientKey = encodeEmailForRtdbKey(cleanRecipient);
  if (!recipientKey || !file.id) {
    throw new Error('Wymagany jest prawidłowy adres e-mail odbiorcy.');
  }
  const { db } = getRealtimeDb(databaseUrl);
  const record: SharedItemRecord = {
    id: file.id,
    name: file.name,
    mimeType: file.mimeType,
    ...(file.size ? { size: file.size } : {}),
    ...(file.modifiedTime ? { modifiedTime: file.modifiedTime } : {}),
    ...(file.webViewLink ? { webViewLink: file.webViewLink } : {}),
    ...(file.sourceAccountId ? { sourceAccountId: file.sourceAccountId } : {}),
    ...(file.sourceAccountName ? { sourceAccountName: file.sourceAccountName } : {}),
    ...(file.parents?.[0] ? { parentId: file.parents[0] } : {}),
    ownerUid,
    sharedByEmail: ownerEmail,
    ...(ownerName ? { sharedByName: ownerName } : {}),
    recipientEmail: cleanRecipient,
    role,
    sharedAt: Date.now(),
  };

  await set(ref(db, `dualdrive/sharesByRecipient/${recipientKey}/${file.id}`), record);
  await set(ref(db, `dualdrive/sharesByOwner/${ownerUid}/${recipientKey}_${file.id}`), record);
}

export async function removeShareFromRtdb(
  recipientEmail: string,
  fileId: string,
  ownerUid?: string,
  databaseUrl?: string
): Promise<void> {
  const recipientKey = encodeEmailForRtdbKey(recipientEmail);
  if (!recipientKey || !fileId) return;
  const { db } = getRealtimeDb(databaseUrl);
  await remove(ref(db, `dualdrive/sharesByRecipient/${recipientKey}/${fileId}`));
  if (ownerUid) {
    await remove(ref(db, `dualdrive/sharesByOwner/${ownerUid}/${recipientKey}_${fileId}`));
  }
}

function normalizeStarredSnapshot(val: unknown): DriveFile[] {
  if (!val || typeof val !== 'object') return [];
  return Object.values(val as Record<string, unknown>)
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((item): DriveFile => ({
      id: typeof item.id === 'string' ? item.id : '',
      name: typeof item.name === 'string' ? item.name : 'Plik',
      mimeType:
        typeof item.mimeType === 'string' ? item.mimeType : 'application/octet-stream',
      size: typeof item.size === 'string' ? item.size : undefined,
      modifiedTime: typeof item.modifiedTime === 'string' ? item.modifiedTime : undefined,
      webViewLink: typeof item.webViewLink === 'string' ? item.webViewLink : undefined,
      thumbnailLink: typeof item.thumbnailLink === 'string' ? item.thumbnailLink : undefined,
      parents: Array.isArray(item.parents)
        ? item.parents.filter((p): p is string => typeof p === 'string' && p.length > 0)
        : undefined,
      sourceAccountId:
        typeof item.sourceAccountId === 'string' ? item.sourceAccountId : undefined,
      sourceAccountName:
        typeof item.sourceAccountName === 'string' ? item.sourceAccountName : undefined,
      sourceAccountEmail:
        typeof item.sourceAccountEmail === 'string' ? item.sourceAccountEmail : undefined,
      starredAt:
        typeof item.starredAt === 'number' && Number.isFinite(item.starredAt)
          ? item.starredAt
          : 0,
    }))
    .filter((f) => Boolean(f.id))
    .sort((a, b) => (b.starredAt || 0) - (a.starredAt || 0));
}

export function subscribeStarredFromRtdb(
  databaseUrl: string,
  uid: string,
  onData: (files: DriveFile[]) => void,
  onError?: (message: string) => void
): () => void {
  try {
    const { db } = getRealtimeDb(databaseUrl);
    const starredRef = ref(db, `dualdrive/users/${uid}/starred`);
    return onValue(
      starredRef,
      (snapshot) => {
        onData(normalizeStarredSnapshot(snapshot.val()));
      },
      (err) => {
        if (onError) onError(translateRtdbError(err));
      }
    );
  } catch (err) {
    if (onError) onError(translateRtdbError(err));
    return () => {};
  }
}

export async function saveStarredToRtdb(
  uid: string,
  file: DriveFile,
  databaseUrl?: string
): Promise<void> {
  if (!file.id) return;
  const { db } = getRealtimeDb(databaseUrl);
  const record = {
    id: file.id,
    name: file.name || 'Plik',
    mimeType: file.mimeType || 'application/octet-stream',
    ...(file.size ? { size: file.size } : {}),
    ...(file.modifiedTime ? { modifiedTime: file.modifiedTime } : {}),
    ...(file.webViewLink ? { webViewLink: file.webViewLink } : {}),
    ...(file.thumbnailLink ? { thumbnailLink: file.thumbnailLink } : {}),
    ...(Array.isArray(file.parents) && file.parents.length > 0 ? { parents: file.parents } : {}),
    ...(file.sourceAccountId ? { sourceAccountId: file.sourceAccountId } : {}),
    ...(file.sourceAccountName ? { sourceAccountName: file.sourceAccountName } : {}),
    ...(file.sourceAccountEmail ? { sourceAccountEmail: file.sourceAccountEmail } : {}),
    starredAt: Date.now(),
  };
  await set(ref(db, `dualdrive/users/${uid}/starred/${file.id}`), record);
}

export async function removeStarredFromRtdb(
  uid: string,
  fileId: string,
  databaseUrl?: string
): Promise<void> {
  if (!fileId) return;
  const { db } = getRealtimeDb(databaseUrl);
  await remove(ref(db, `dualdrive/users/${uid}/starred/${fileId}`));
}

export interface UserAccessEvaluation {
  status: 'checking' | 'approved' | 'denied';
  reason?: 'permission_denied' | 'pending_approval' | 'rejected';
  request: FirebaseAccessRequest | null;
}

function normalizeAccessRequest(val: unknown, fallbackUid = ''): FirebaseAccessRequest | null {
  if (!val || typeof val !== 'object') return null;
  const raw = val as Record<string, unknown>;
  const uid = typeof raw.uid === 'string' && raw.uid ? raw.uid : fallbackUid;
  const email = typeof raw.email === 'string' ? raw.email : '';
  if (!uid || !email) return null;
  const rawStatus = raw.status;
  const status: FirebaseAccessRequest['status'] =
    rawStatus === 'approved' || rawStatus === 'rejected' ? rawStatus : 'pending';
  return {
    uid,
    email,
    displayName: typeof raw.displayName === 'string' ? raw.displayName : '',
    photoURL: typeof raw.photoURL === 'string' ? raw.photoURL : '',
    status,
    requestedAt:
      typeof raw.requestedAt === 'number' && Number.isFinite(raw.requestedAt)
        ? raw.requestedAt
        : Date.now(),
    ...(typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt)
      ? { updatedAt: raw.updatedAt }
      : {}),
    ...(typeof raw.note === 'string' && raw.note ? { note: raw.note } : {}),
  };
}

export function subscribeUserAccessStatus(
  databaseUrl: string,
  uid: string,
  email: string,
  onStatus: (evalResult: UserAccessEvaluation) => void
): () => void {
  if (isAdminEmail(email)) {
    onStatus({ status: 'approved', request: null });
    return () => {};
  }

  let usersState: 'loading' | 'allowed' | 'denied' = 'loading';
  let approvedState: 'loading' | 'true' | 'false' | 'unknown' = 'loading';
  let currentRequest: FirebaseAccessRequest | null = null;
  let active = true;

  const emit = () => {
    if (!active) return;
    if (usersState === 'loading' || approvedState === 'loading') {
      onStatus({ status: 'checking', request: currentRequest });
      return;
    }

    if (usersState === 'denied') {
      onStatus({
        status: 'denied',
        reason: currentRequest?.status === 'rejected' ? 'rejected' : 'permission_denied',
        request: currentRequest,
      });
      return;
    }

    if (approvedState === 'true') {
      onStatus({ status: 'approved', request: currentRequest });
      return;
    }

    if (approvedState === 'false') {
      onStatus({
        status: 'denied',
        reason: currentRequest?.status === 'rejected' ? 'rejected' : 'pending_approval',
        request: currentRequest,
      });
      return;
    }

    // approvedState === 'unknown' (legacy/custom email rules) AND usersState === 'allowed'
    onStatus({ status: 'approved', request: currentRequest });
  };

  try {
    const { db } = getRealtimeDb(databaseUrl);

    const unsubUsers = onValue(
      ref(db, `dualdrive/users/${uid}/accounts`),
      () => {
        usersState = 'allowed';
        emit();
      },
      () => {
        usersState = 'denied';
        emit();
      }
    );

    const unsubApproved = onValue(
      ref(db, `dualdrive/approvedUsers/${uid}`),
      (snap) => {
        approvedState = snap.val() === true ? 'true' : 'false';
        emit();
      },
      () => {
        approvedState = 'unknown';
        emit();
      }
    );

    const unsubReq = onValue(
      ref(db, `dualdrive/accessRequests/${uid}`),
      (snap) => {
        currentRequest = normalizeAccessRequest(snap.val(), uid);
        emit();
      },
      () => {
        // Ignore if accessRequests read is denied
      }
    );

    return () => {
      active = false;
      unsubUsers();
      unsubApproved();
      unsubReq();
    };
  } catch {
    onStatus({ status: 'denied', reason: 'permission_denied', request: null });
    return () => {};
  }
}

export async function submitAccessRequestToRtdb(
  databaseUrl: string,
  user: AuthUserSummary,
  note?: string
): Promise<{ savedToFirebase: boolean; permissionDenied: boolean; error?: string }> {
  try {
    const { db } = getRealtimeDb(databaseUrl);
    const payload: FirebaseAccessRequest = {
      uid: user.uid,
      email: user.email || '',
      displayName: user.displayName || '',
      photoURL: user.photoURL || '',
      status: 'pending',
      requestedAt: Date.now(),
      ...(note?.trim() ? { note: note.trim() } : {}),
    };
    await set(ref(db, `dualdrive/accessRequests/${user.uid}`), payload);
    return { savedToFirebase: true, permissionDenied: false };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const lower = msg.toLowerCase();
    const isPermDenied = lower.includes('permission_denied') || lower.includes('permission denied');
    return {
      savedToFirebase: false,
      permissionDenied: isPermDenied,
      error: translateRtdbError(err),
    };
  }
}

export function subscribeAccessRequestsFromRtdb(
  databaseUrl: string,
  onData: (requests: FirebaseAccessRequest[], approvedUids: Set<string>) => void,
  onError?: (message: string) => void
): () => void {
  let latestRequests: FirebaseAccessRequest[] = [];
  let latestApproved = new Set<string>();

  const emit = () => {
    onData(latestRequests, latestApproved);
  };

  try {
    const { db } = getRealtimeDb(databaseUrl);

    const unsubRequests = onValue(
      ref(db, 'dualdrive/accessRequests'),
      (snap) => {
        const val = snap.val();
        if (!val || typeof val !== 'object') {
          latestRequests = [];
        } else {
          latestRequests = Object.entries(val as Record<string, unknown>)
            .map(([key, item]) => normalizeAccessRequest(item, key))
            .filter((r): r is FirebaseAccessRequest => Boolean(r))
            .sort((a, b) => {
              if (a.status === 'pending' && b.status !== 'pending') return -1;
              if (a.status !== 'pending' && b.status === 'pending') return 1;
              return b.requestedAt - a.requestedAt;
            });
        }
        emit();
      },
      (err) => {
        if (onError) onError(translateRtdbError(err));
      }
    );

    const unsubApproved = onValue(
      ref(db, 'dualdrive/approvedUsers'),
      (snap) => {
        const val = snap.val();
        const nextSet = new Set<string>();
        if (val && typeof val === 'object') {
          for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
            if (v === true) nextSet.add(k);
          }
        }
        latestApproved = nextSet;
        emit();
      },
      () => {
        // Handled by main listener
      }
    );

    return () => {
      unsubRequests();
      unsubApproved();
    };
  } catch (err) {
    if (onError) onError(translateRtdbError(err));
    return () => {};
  }
}

export async function approveAccessRequestInRtdb(
  databaseUrl: string,
  request: FirebaseAccessRequest
): Promise<void> {
  const { db } = getRealtimeDb(databaseUrl);
  await set(ref(db, `dualdrive/approvedUsers/${request.uid}`), true);
  await set(ref(db, `dualdrive/accessRequests/${request.uid}`), {
    ...request,
    status: 'approved',
    updatedAt: Date.now(),
  });
}

export async function approveUidManuallyInRtdb(
  databaseUrl: string,
  uid: string,
  email: string,
  displayName?: string
): Promise<void> {
  const cleanUid = uid.trim();
  const cleanEmail = email.trim();
  if (!cleanUid) {
    throw new Error('Podaj UID użytkownika z Firebase Authentication.');
  }
  const { db } = getRealtimeDb(databaseUrl);
  await set(ref(db, `dualdrive/approvedUsers/${cleanUid}`), true);
  if (cleanEmail) {
    await set(ref(db, `dualdrive/accessRequests/${cleanUid}`), {
      uid: cleanUid,
      email: cleanEmail,
      displayName: displayName?.trim() || '',
      photoURL: '',
      status: 'approved',
      requestedAt: Date.now(),
      updatedAt: Date.now(),
    });
  }
}

export async function rejectOrRevokeAccessInRtdb(
  databaseUrl: string,
  request: FirebaseAccessRequest,
  removeEntry = false
): Promise<void> {
  const { db } = getRealtimeDb(databaseUrl);
  await remove(ref(db, `dualdrive/approvedUsers/${request.uid}`));
  if (removeEntry) {
    await remove(ref(db, `dualdrive/accessRequests/${request.uid}`));
  } else {
    await set(ref(db, `dualdrive/accessRequests/${request.uid}`), {
      ...request,
      status: 'rejected',
      updatedAt: Date.now(),
    });
  }
}

