import { getApps, initializeApp } from 'firebase/app';
import type { FirebaseApp } from 'firebase/app';
import {
  browserLocalPersistence,
  browserPopupRedirectResolver,
  browserSessionPersistence,
  createUserWithEmailAndPassword,
  getAuth,
  getRedirectResult,
  GoogleAuthProvider,
  indexedDBLocalPersistence,
  initializeAuth,
  inMemoryPersistence,
  onAuthStateChanged,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  signInWithRedirect,
  signOut,
} from 'firebase/auth';
import type { Auth, User } from 'firebase/auth';
import { get, getDatabase, onValue, ref, remove, set } from 'firebase/database';
import type { Database } from 'firebase/database';
import type {
  DriveAccountConfig,
  DriveFile,
  FirebaseAccessRequest,
  PublicSharedCollection,
  SavedFolderRecord,
  SharedCollection,
  SharedCollectionItem,
  SharedItemRecord,
  SplitFolderGroup,
  SplitFolderMember,
  WorkspaceSettings,
} from './types/drive';
import { handleBrowserDriveApi } from './utils/driveBrowserApi';

export const ADMIN_EMAIL = 'forumowskyyy@gmail.com';
export const DRIVE_OAUTH_SCOPES = ['https://www.googleapis.com/auth/drive'] as const;

export function isAdminEmail(email?: string | null): boolean {
  return (email || '').trim().toLowerCase() === ADMIN_EMAIL;
}

export const DEFAULT_RTDB_URL_US = 'https://dysk-googl-default-rtdb.firebaseio.com';
export const DEFAULT_RTDB_URL_EU =
  'https://dysk-googl-default-rtdb.europe-west1.firebasedatabase.app';
export const PUBLIC_RTDB_URL =
  'https://dysk-public-default-rtdb.europe-west1.firebasedatabase.app';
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

const publicFirebaseConfig = {
  apiKey: 'AIzaSyBV33Mzjzmwi9mU1FoWnk776ZaeVp6RTkw',
  authDomain: 'dysk-public.firebaseapp.com',
  projectId: 'dysk-public',
  storageBucket: 'dysk-public.firebasestorage.app',
  messagingSenderId: '612335141357',
  appId: '1:612335141357:web:e88b1ae2b6da7110d167e4',
  measurementId: 'G-JJJQRBD0MQ',
};

export function getSavedRtdbUrl(): string {
  const fromStorage =
    typeof window !== 'undefined' ? localStorage.getItem(RTDB_URL_STORAGE_KEY)?.trim() : '';
  // Project dysk-googl RTDB lives in europe-west1; migrate stale US default automatically
  if (fromStorage && fromStorage !== DEFAULT_RTDB_URL_US) {
    return fromStorage;
  }
  return DEFAULT_RTDB_URL_EU;
}

let cachedApp: FirebaseApp | null = null;
let cachedAuth: Auth | null = null;
let cachedDriveOAuthApp: FirebaseApp | null = null;
let cachedDriveOAuthAuth: Auth | null = null;
let cachedPublicApp: FirebaseApp | null = null;
let cachedPublicDb: Database | null = null;
let publicAnalyticsInitialized = false;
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

export function invalidateDriveOAuthToken(badToken?: string | null): boolean {
  const clean = badToken?.trim();
  if (!clean) return false;
  let removed = false;
  if (defaultDriveToken?.accessToken === clean) {
    defaultDriveToken = null;
    removed = true;
  }
  for (const [key, entry] of driveTokensByAccountId.entries()) {
    if (entry.accessToken === clean) {
      driveTokensByAccountId.delete(key);
      removed = true;
    }
  }
  for (const [key, entry] of driveTokensByEmail.entries()) {
    if (entry.accessToken === clean) {
      driveTokensByEmail.delete(key);
      removed = true;
    }
  }
  if (removed) {
    persistDriveOAuthState();
    notifyDriveTokenListeners();
  }
  return removed;
}

export function pruneExpiredDriveOAuthTokens(): boolean {
  let removed = false;
  if (defaultDriveToken && !isTokenValid(defaultDriveToken)) {
    defaultDriveToken = null;
    removed = true;
  }
  for (const [key, entry] of driveTokensByAccountId.entries()) {
    if (!isTokenValid(entry)) {
      driveTokensByAccountId.delete(key);
      removed = true;
    }
  }
  for (const [key, entry] of driveTokensByEmail.entries()) {
    if (!isTokenValid(entry)) {
      driveTokensByEmail.delete(key);
      removed = true;
    }
  }
  if (removed) {
    persistDriveOAuthState();
    notifyDriveTokenListeners();
  }
  return removed;
}

export function subscribeDriveOAuthTokens(listener: () => void): () => void {
  driveTokenListeners.add(listener);
  return () => {
    driveTokenListeners.delete(listener);
  };
}

export function getDriveTokensSignature(): string {
  const parts: string[] = [];
  if (isTokenValid(defaultDriveToken)) {
    parts.push(`def:${defaultDriveToken.email}:${defaultDriveToken.accessToken.slice(-8)}`);
  }
  const accKeys = Array.from(driveTokensByAccountId.keys()).sort();
  for (const k of accKeys) {
    const v = driveTokensByAccountId.get(k);
    if (isTokenValid(v)) {
      parts.push(`a:${k}:${v.accessToken.slice(-8)}`);
    }
  }
  const emailKeys = Array.from(driveTokensByEmail.keys()).sort();
  for (const k of emailKeys) {
    const v = driveTokensByEmail.get(k);
    if (isTokenValid(v)) {
      parts.push(`e:${k}:${v.accessToken.slice(-8)}`);
    }
  }
  return parts.join('|');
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
  const primaryAuth = getFirebaseAuth();
  const driveAuth = getDriveOAuthFirebaseAuth();
  const provider = new GoogleAuthProvider();
  for (const scope of DRIVE_OAUTH_SCOPES) {
    provider.addScope(scope);
  }
  const explicitHint = (loginHintEmail || '').trim();
  const customParams: Record<string, string> = {
    prompt: 'select_account',
  };
  if (explicitHint && explicitHint.includes('@')) {
    customParams.login_hint = explicitHint;
  }
  provider.setCustomParameters(customParams);

  let resolveBarrier!: () => void;
  googleSignInBarrier = new Promise<void>((resolve) => {
    resolveBarrier = resolve;
  });

  try {
    const result = await signInWithPopup(driveAuth, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    const accessToken = credential?.accessToken || '';
    const connectedEmail = (result.user.email || explicitHint || '').trim();

    if (!accessToken) {
      throw new Error('Google nie zwrócił tokenu dostępu do Dysku Google.');
    }

    if (
      explicitHint &&
      explicitHint.includes('@') &&
      connectedEmail &&
      connectedEmail.toLowerCase() !== explicitHint.toLowerCase()
    ) {
      await signOut(driveAuth).catch(() => {});
      throw new Error(
        `Wybrano konto „${connectedEmail}”, a to miejsce zapisu wymaga konta „${explicitHint}”. Wybierz właściwe konto Google w oknie logowania.`
      );
    }

    const entry = buildDriveTokenEntry(
      accessToken,
      connectedEmail,
      result.user.displayName || ''
    );

    if (entry.email) {
      driveTokensByEmail.set(entry.email.toLowerCase(), entry);
    }
    if (targetAccountId) {
      driveTokensByAccountId.set(targetAccountId, entry);
    }

    const primaryEmail = (primaryAuth.currentUser?.email || getCachedAuthUser()?.email || '')
      .trim()
      .toLowerCase();
    const isTargetingPrimary =
      !targetAccountId ||
      (primaryEmail && entry.email && entry.email.toLowerCase() === primaryEmail);
    if (isTargetingPrimary) {
      defaultDriveToken = entry;
    }

    const ownerUid =
      primaryAuth.currentUser?.uid ||
      hydratedOAuthUid ||
      getCachedAuthUser()?.uid ||
      result.user.uid;
    persistDriveOAuthState(ownerUid);
    notifyDriveTokenListeners();
    await signOut(driveAuth).catch(() => {});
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
  const normEmail = accountEmail?.trim().toLowerCase();
  if (accountId) {
    const byId = driveTokensByAccountId.get(accountId);
    if (
      isTokenValid(byId) &&
      (!normEmail || !byId.email || byId.email.trim().toLowerCase() === normEmail)
    ) {
      return byId;
    }
  }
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

export function getStrictDriveOAuthForAccount(
  accountId?: string,
  accountEmail?: string,
  isPrimaryAccount = false
): DriveOAuthTokenEntry | null {
  const explicit = getExplicitDriveOAuthForAccount(accountId, accountEmail);
  if (explicit) return explicit;

  const normEmail = accountEmail?.trim().toLowerCase();
  const def = getDefaultDriveOAuthToken();
  if (normEmail) {
    if (def && def.email.trim().toLowerCase() === normEmail) {
      return def;
    }
    return null;
  }

  return isPrimaryAccount ? def : null;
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

function getOrCreatePublicFirebaseApp(): FirebaseApp {
  if (cachedPublicApp) return cachedPublicApp;
  const existing = getApps().find((a) => a.name === 'dualdrive-public');
  cachedPublicApp = existing || initializeApp(publicFirebaseConfig, 'dualdrive-public');
  if (typeof window !== 'undefined' && !publicAnalyticsInitialized) {
    publicAnalyticsInitialized = true;
    void import('firebase/analytics')
      .then(async ({ getAnalytics, isSupported }) => {
        if (await isSupported()) {
          getAnalytics(cachedPublicApp!);
        }
      })
      .catch(() => {
        // Ignore analytics blocks in strict browsers or headless contexts
      });
  }
  return cachedPublicApp;
}

export function getPublicRealtimeDb(): Database {
  if (cachedPublicDb) return cachedPublicDb;
  const app = getOrCreatePublicFirebaseApp();
  cachedPublicDb = getDatabase(app, PUBLIC_RTDB_URL);
  return cachedPublicDb;
}

function getOrCreateDriveOAuthFirebaseApp(): FirebaseApp {
  if (cachedDriveOAuthApp) return cachedDriveOAuthApp;
  const existing = getApps().find((a) => a.name === 'dualdrive-drive-oauth');
  cachedDriveOAuthApp =
    existing || initializeApp(baseFirebaseConfig, 'dualdrive-drive-oauth');
  return cachedDriveOAuthApp;
}

function getDriveOAuthFirebaseAuth(): Auth {
  if (!cachedDriveOAuthAuth) {
    const driveApp = getOrCreateDriveOAuthFirebaseApp();
    try {
      cachedDriveOAuthAuth = initializeAuth(driveApp, {
        persistence: inMemoryPersistence,
        popupRedirectResolver: browserPopupRedirectResolver,
      });
    } catch {
      cachedDriveOAuthAuth = getAuth(driveApp);
    }
    cachedDriveOAuthAuth.languageCode = 'pl';
  }
  return cachedDriveOAuthAuth;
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

let redirectResultPromise: Promise<User | null> | null = null;

function isStandalonePwaMode(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const nav = window.navigator as Navigator & { standalone?: boolean };
    if (nav.standalone === true) return true;
    return Boolean(window.matchMedia?.('(display-mode: standalone)').matches);
  } catch {
    return false;
  }
}

function buildGoogleAuthProvider(): GoogleAuthProvider {
  const provider = new GoogleAuthProvider();
  for (const scope of DRIVE_OAUTH_SCOPES) {
    provider.addScope(scope);
  }
  provider.setCustomParameters({ prompt: 'select_account' });
  return provider;
}

function saveGoogleDriveCredentialForUser(
  user: User,
  accessToken: string | null | undefined
): void {
  if (!accessToken) return;
  const entry = buildDriveTokenEntry(
    accessToken,
    user.email || '',
    user.displayName || ''
  );
  if (entry.email) {
    driveTokensByEmail.set(entry.email.toLowerCase(), entry);
  }
  defaultDriveToken = entry;
  persistDriveOAuthState(user.uid);
  notifyDriveTokenListeners();
}

export function resolvePendingGoogleRedirect(): Promise<User | null> {
  if (redirectResultPromise) return redirectResultPromise;
  const auth = getFirebaseAuth();
  const timeoutPromise = new Promise<null>((resolve) => {
    if (typeof window !== 'undefined') {
      window.setTimeout(() => resolve(null), 3000);
    } else {
      resolve(null);
    }
  });
  redirectResultPromise = Promise.race([
    getRedirectResult(auth)
      .then((cred) => {
        if (!cred?.user) return null;
        const credential = GoogleAuthProvider.credentialFromResult(cred);
        saveGoogleDriveCredentialForUser(cred.user, credential?.accessToken);
        return cred.user;
      })
      .catch(() => null),
    timeoutPromise,
  ]);
  return redirectResultPromise;
}

export function subscribeAuthState(onChange: (user: User | null) => void): () => void {
  const auth = getFirebaseAuth();
  let active = true;
  let unsub: (() => void) | null = null;
  const authWithReady = auth as Auth & { authStateReady?: () => Promise<void> };
  const readyPromise =
    typeof authWithReady.authStateReady === 'function'
      ? Promise.race([
          authWithReady.authStateReady().catch(() => {}),
          new Promise<void>((resolve) => setTimeout(resolve, 2500)),
        ])
      : Promise.resolve();

  void Promise.all([readyPromise, resolvePendingGoogleRedirect()]).then(([, redirectUser]) => {
    if (!active) return;
    let initialHandled = false;
    unsub = onAuthStateChanged(auth, (user) => {
      initialHandled = true;
      void (async () => {
        if (user && googleSignInBarrier) {
          await Promise.race([
            googleSignInBarrier,
            new Promise<void>((resolve) => setTimeout(resolve, 3000)),
          ]);
        }
        if (!active) return;
        const resolvedUser = user || auth.currentUser || redirectUser;
        if (!resolvedUser) {
          clearAllDriveOAuthTokens(true);
          onChange(null);
          return;
        }
        restoreDriveOAuthTokensForUid(resolvedUser.uid);
        onChange(resolvedUser);
      })();
    });

    if (!initialHandled && redirectUser && active) {
      restoreDriveOAuthTokensForUid(redirectUser.uid);
      onChange(redirectUser);
    }
  });

  return () => {
    active = false;
    if (unsub) unsub();
  };
}

export async function signInWithGoogleRedirect(): Promise<never> {
  const auth = getFirebaseAuth();
  const provider = buildGoogleAuthProvider();
  await signInWithRedirect(auth, provider);
  return new Promise<never>(() => {});
}

export async function signInWithGoogle(): Promise<User> {
  const auth = getFirebaseAuth();
  const provider = buildGoogleAuthProvider();

  if (isStandalonePwaMode()) {
    await signInWithRedirect(auth, provider);
    return new Promise<User>(() => {});
  }

  let resolveBarrier!: () => void;
  googleSignInBarrier = new Promise<void>((resolve) => {
    resolveBarrier = resolve;
  });

  try {
    const cred = await signInWithPopup(auth, provider);
    const credential = GoogleAuthProvider.credentialFromResult(cred);
    saveGoogleDriveCredentialForUser(cred.user, credential?.accessToken);
    return cred.user;
  } catch (err) {
    const code = (err as { code?: string })?.code || '';
    if (
      code === 'auth/popup-blocked' ||
      code === 'auth/operation-not-supported-in-this-environment' ||
      code === 'auth/web-storage-unsupported'
    ) {
      resolveBarrier();
      googleSignInBarrier = null;
      await signInWithRedirect(auth, provider);
      return new Promise<User>(() => {});
    }
    throw err;
  } finally {
    resolveBarrier();
    googleSignInBarrier = null;
  }
}

export async function signInWithEmail(email: string, password: string): Promise<User> {
  const auth = getFirebaseAuth();
  const cred = await signInWithEmailAndPassword(auth, email.trim(), password);
  return cred.user;
}

export async function registerWithEmail(email: string, password: string): Promise<User> {
  const auth = getFirebaseAuth();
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

let browserOnlyMode: boolean | null = null;

function isGitHubPagesHost(): boolean {
  if (typeof window === 'undefined') return false;
  return window.location.hostname.toLowerCase().endsWith('.github.io');
}

export function isBrowserOnlyDriveMode(): boolean {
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
  const hasExplicitNullToken =
    Object.prototype.hasOwnProperty.call(init, 'driveOAuthToken') &&
    init.driveOAuthToken === null;
  const effectiveDriveToken =
    driveOAuthToken ||
    (!hasExplicitNullToken && urlStr.startsWith('/api/drive/')
      ? getDefaultDriveOAuthToken()?.accessToken
      : null) ||
    null;
  if (effectiveDriveToken && !headers.has('X-Drive-OAuth-Token')) {
    headers.set('X-Drive-OAuth-Token', effectiveDriveToken);
  }

  try {
    const res = await fetch(input, {
      ...fetchInit,
      headers,
      credentials: 'same-origin',
    });

    if (isApiCall) {
      const cType = (res.headers.get('content-type') || '').toLowerCase();
      const isHtmlResponse = cType.includes('text/html');
      const isStaticHostFallback =
        res.status === 404 ||
        res.status === 405 ||
        (isHtmlResponse && res.status < 500);
      if (isStaticHostFallback) {
        if (urlStr === '/api/drive/status') {
          browserOnlyMode = true;
        }
        return handleBrowserDriveApi(urlStr, init, getBrowserDriveContext());
      }
      if (isHtmlResponse && res.status >= 500) {
        return handleBrowserDriveApi(urlStr, init, getBrowserDriveContext());
      }
      if (cType.includes('application/json')) {
        browserOnlyMode = false;
      }
    }

    return res;
  } catch (err) {
    if (isApiCall) {
      if (browserOnlyMode === true) {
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
        bufferGb:
          typeof item.bufferGb === 'number' &&
          Number.isFinite(item.bufferGb) &&
          item.bufferGb > 0
            ? item.bufferGb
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
      bufferGb:
        typeof acc.bufferGb === 'number' &&
        Number.isFinite(acc.bufferGb) &&
        acc.bufferGb > 0
          ? acc.bufferGb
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
  databaseUrl?: string,
  preservedStarredAt?: number
): Promise<void> {
  if (!file.id) return;
  const { db } = getRealtimeDb(databaseUrl);
  const effectiveStarredAt =
    typeof preservedStarredAt === 'number' && Number.isFinite(preservedStarredAt) && preservedStarredAt > 0
      ? preservedStarredAt
      : typeof file.starredAt === 'number' && Number.isFinite(file.starredAt) && file.starredAt > 0
      ? file.starredAt
      : Date.now();
  const record = {
    id: file.id,
    name: file.name || 'Plik',
    mimeType: file.mimeType || 'application/octet-stream',
    ...(file.size ? { size: file.size } : {}),
    ...(file.modifiedTime ? { modifiedTime: file.modifiedTime } : {}),
    ...(file.webViewLink ? { webViewLink: file.webViewLink } : {}),
    ...(file.thumbnailLink ? { thumbnailLink: file.thumbnailLink } : {}),
    ...(file.shortcutDetails?.targetId ? { shortcutDetails: file.shortcutDetails } : {}),
    ...(Array.isArray(file.parents) && file.parents.length > 0 ? { parents: file.parents } : {}),
    ...(file.sourceAccountId ? { sourceAccountId: file.sourceAccountId } : {}),
    ...(file.sourceAccountName ? { sourceAccountName: file.sourceAccountName } : {}),
    ...(file.sourceAccountEmail ? { sourceAccountEmail: file.sourceAccountEmail } : {}),
    starredAt: effectiveStarredAt,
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

export async function migrateStarredFileInRtdb(
  uid: string,
  oldFileId: string,
  nextFile: DriveFile,
  databaseUrl?: string,
  preservedStarredAt?: number
): Promise<void> {
  if (!uid || !nextFile.id) return;
  await saveStarredToRtdb(uid, nextFile, databaseUrl, preservedStarredAt);
  if (oldFileId && oldFileId !== nextFile.id) {
    await removeStarredFromRtdb(uid, oldFileId, databaseUrl);
  }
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

const SHARE_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function normalizeShareCode(raw: string): string {
  return raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export function formatShareCode(raw: string): string {
  const clean = normalizeShareCode(raw);
  if (clean.length === 8) {
    return `${clean.slice(0, 4)}-${clean.slice(4)}`;
  }
  return clean;
}

export function generateShareCode(): string {
  const chars: string[] = [];
  const bytes = new Uint8Array(8);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 8; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  for (let i = 0; i < 8; i += 1) {
    chars.push(SHARE_CODE_ALPHABET[bytes[i] % SHARE_CODE_ALPHABET.length]);
  }
  return `${chars.slice(0, 4).join('')}-${chars.slice(4).join('')}`;
}

function normalizeSharedCollectionItems(raw: unknown, depth = 0): SharedCollectionItem[] {
  if (!raw || depth > 10) return [];
  const rawList = Array.isArray(raw) ? raw : Object.values(raw as Record<string, unknown>);
  const out: SharedCollectionItem[] = [];
  for (const entry of rawList) {
    if (!entry || typeof entry !== 'object') continue;
    const obj = entry as Record<string, unknown>;
    const id = typeof obj.id === 'string' ? obj.id.trim() : '';
    if (!id) continue;
    const shortcutRaw =
      obj.shortcutDetails && typeof obj.shortcutDetails === 'object'
        ? (obj.shortcutDetails as Record<string, unknown>)
        : null;
    const children = obj.children
      ? normalizeSharedCollectionItems(obj.children, depth + 1)
      : undefined;
    out.push({
      id,
      name: typeof obj.name === 'string' && obj.name ? obj.name : 'Plik',
      mimeType:
        typeof obj.mimeType === 'string' && obj.mimeType
          ? obj.mimeType
          : 'application/octet-stream',
      ...(typeof obj.size === 'string' && obj.size ? { size: obj.size } : {}),
      ...(typeof obj.modifiedTime === 'string' && obj.modifiedTime
        ? { modifiedTime: obj.modifiedTime }
        : {}),
      ...(typeof obj.thumbnailLink === 'string' && obj.thumbnailLink
        ? { thumbnailLink: obj.thumbnailLink }
        : {}),
      ...(typeof obj.webViewLink === 'string' && obj.webViewLink
        ? { webViewLink: obj.webViewLink }
        : {}),
      ...(typeof obj.sourceAccountId === 'string' && obj.sourceAccountId
        ? { sourceAccountId: obj.sourceAccountId }
        : {}),
      ...(typeof obj.sourceAccountName === 'string' && obj.sourceAccountName
        ? { sourceAccountName: obj.sourceAccountName }
        : {}),
      ...(typeof obj.sourceAccountEmail === 'string' && obj.sourceAccountEmail
        ? { sourceAccountEmail: obj.sourceAccountEmail }
        : {}),
      ...(shortcutRaw
        ? {
            shortcutDetails: {
              ...(typeof shortcutRaw.targetId === 'string'
                ? { targetId: shortcutRaw.targetId }
                : {}),
              ...(typeof shortcutRaw.targetMimeType === 'string'
                ? { targetMimeType: shortcutRaw.targetMimeType }
                : {}),
            },
          }
        : {}),
      addedAt:
        typeof obj.addedAt === 'number' && Number.isFinite(obj.addedAt)
          ? obj.addedAt
          : Date.now(),
      ...(obj.isolated === true ? { isolated: true } : {}),
      ...(obj.storageOrigin === 'drive-copy' || obj.storageOrigin === 'external'
        ? { storageOrigin: obj.storageOrigin }
        : {}),
      ...(typeof obj.chunkCount === 'number' && Number.isFinite(obj.chunkCount) && obj.chunkCount > 0
        ? { chunkCount: Math.floor(obj.chunkCount) }
        : {}),
      ...(children && children.length > 0 ? { children } : {}),
    });
  }
  return out;
}

function sanitizeItemsForRtdb(items: SharedCollectionItem[]): Record<string, unknown>[] {
  return items.map((item) => {
    const clean: Record<string, unknown> = {
      id: item.id,
      name: item.name || 'Plik',
      mimeType: item.mimeType || 'application/octet-stream',
      addedAt: item.addedAt || Date.now(),
    };
    if (item.isolated === true) clean.isolated = true;
    if (item.storageOrigin === 'drive-copy' || item.storageOrigin === 'external') {
      clean.storageOrigin = item.storageOrigin;
    }
    if (typeof item.chunkCount === 'number' && Number.isFinite(item.chunkCount) && item.chunkCount > 0) {
      clean.chunkCount = Math.floor(item.chunkCount);
    }
    if (item.size) clean.size = item.size;
    if (item.modifiedTime) clean.modifiedTime = item.modifiedTime;
    if (item.thumbnailLink) clean.thumbnailLink = item.thumbnailLink;
    if (item.webViewLink) clean.webViewLink = item.webViewLink;
    if (item.sourceAccountId) clean.sourceAccountId = item.sourceAccountId;
    if (item.sourceAccountName) clean.sourceAccountName = item.sourceAccountName;
    if (item.sourceAccountEmail) clean.sourceAccountEmail = item.sourceAccountEmail;
    if (item.shortcutDetails?.targetId || item.shortcutDetails?.targetMimeType) {
      clean.shortcutDetails = {
        ...(item.shortcutDetails.targetId ? { targetId: item.shortcutDetails.targetId } : {}),
        ...(item.shortcutDetails.targetMimeType
          ? { targetMimeType: item.shortcutDetails.targetMimeType }
          : {}),
      };
    }
    if (Array.isArray(item.children) && item.children.length > 0) {
      clean.children = sanitizeItemsForRtdb(item.children);
    }
    return clean;
  });
}

function sanitizePublicItemsForRtdb(items: SharedCollectionItem[]): Record<string, unknown>[] {
  return items.map((item) => {
    const clean: Record<string, unknown> = {
      id: item.id,
      name: item.name || 'Plik',
      mimeType: item.mimeType || 'application/octet-stream',
      addedAt: item.addedAt || Date.now(),
    };
    if (item.storageOrigin === 'drive-copy' || item.storageOrigin === 'external') {
      clean.storageOrigin = item.storageOrigin;
    }
    if (typeof item.chunkCount === 'number' && Number.isFinite(item.chunkCount) && item.chunkCount > 0) {
      clean.chunkCount = Math.floor(item.chunkCount);
    }
    if (item.size) clean.size = item.size;
    if (item.modifiedTime) clean.modifiedTime = item.modifiedTime;
    if (item.thumbnailLink) clean.thumbnailLink = item.thumbnailLink;
    if (item.shortcutDetails?.targetId || item.shortcutDetails?.targetMimeType) {
      clean.shortcutDetails = {
        ...(item.shortcutDetails.targetId ? { targetId: item.shortcutDetails.targetId } : {}),
        ...(item.shortcutDetails.targetMimeType
          ? { targetMimeType: item.shortcutDetails.targetMimeType }
          : {}),
      };
    }
    if (Array.isArray(item.children) && item.children.length > 0) {
      clean.children = sanitizePublicItemsForRtdb(item.children);
    }
    return clean;
  });
}

export function subscribeSharedCollectionsFromRtdb(
  databaseUrl: string,
  uid: string,
  onData: (collections: SharedCollection[]) => void,
  onError?: (message: string) => void
): () => void {
  try {
    const { db } = getRealtimeDb(databaseUrl);
    const colRef = ref(db, `dualdrive/users/${uid}/sharedCollections`);
    return onValue(
      colRef,
      (snapshot) => {
        const val = snapshot.val();
        if (!val || typeof val !== 'object') {
          onData([]);
          return;
        }
        const list = Object.values(val as Record<string, unknown>)
          .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
          .map((item): SharedCollection => ({
            id: typeof item.id === 'string' ? item.id : '',
            code: typeof item.code === 'string' ? formatShareCode(item.code) : '',
            name: typeof item.name === 'string' ? item.name : 'Folder udostępniony',
            ...(typeof item.description === 'string' && item.description
              ? { description: item.description }
              : {}),
            ownerUid: typeof item.ownerUid === 'string' && item.ownerUid ? item.ownerUid : uid,
            createdAt:
              typeof item.createdAt === 'number' && Number.isFinite(item.createdAt)
                ? item.createdAt
                : Date.now(),
            updatedAt:
              typeof item.updatedAt === 'number' && Number.isFinite(item.updatedAt)
                ? item.updatedAt
                : Date.now(),
            items: normalizeSharedCollectionItems(item.items),
          }))
          .filter((c) => Boolean(c.id && c.code))
          .sort((a, b) => b.updatedAt - a.updatedAt);
        onData(list);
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

export interface PublicSharedMediaEntry {
  id: string;
  name: string;
  mimeType: string;
  thumbDataUrl?: string;
  mediaDataUrl?: string;
  chunkCount?: number;
  updatedAt: number;
}

export async function publishSharedCollectionToPublicRtdb(
  collection: SharedCollection,
  previousCode?: string
): Promise<void> {
  const publicDb = getPublicRealtimeDb();
  const formattedCode = formatShareCode(collection.code);
  const normalizedCode = normalizeShareCode(formattedCode);
  if (!normalizedCode) return;

  const publicPayload = {
    id: collection.id,
    code: formattedCode,
    name: collection.name.trim() || 'Folder udostępniony',
    ...(collection.description?.trim() ? { description: collection.description.trim() } : {}),
    createdAt: collection.createdAt || Date.now(),
    updatedAt: collection.updatedAt || Date.now(),
    items: sanitizePublicItemsForRtdb(collection.items || []),
  };

  await set(ref(publicDb, `dualdrive/publicShares/${normalizedCode}`), publicPayload);

  const prevNorm = previousCode ? normalizeShareCode(previousCode) : '';
  if (prevNorm && prevNorm !== normalizedCode) {
    await remove(ref(publicDb, `dualdrive/publicShares/${prevNorm}`)).catch(() => {});
    await remove(ref(publicDb, `dualdrive/publicMedia/${prevNorm}`)).catch(() => {});
    await remove(ref(publicDb, `dualdrive/publicMediaChunks/${prevNorm}`)).catch(() => {});
  }
}

export async function saveSharedCollectionToRtdb(
  uid: string,
  collection: SharedCollection,
  databaseUrl?: string,
  previousCode?: string
): Promise<void> {
  const { db } = getRealtimeDb(databaseUrl);
  const formattedCode = formatShareCode(collection.code);
  const payload = {
    id: collection.id,
    code: formattedCode,
    name: collection.name.trim() || 'Folder udostępniony',
    ...(collection.description?.trim() ? { description: collection.description.trim() } : {}),
    ownerUid: uid,
    createdAt: collection.createdAt || Date.now(),
    updatedAt: collection.updatedAt || Date.now(),
    items: sanitizeItemsForRtdb(collection.items || []),
  };

  await set(ref(db, `dualdrive/users/${uid}/sharedCollections/${collection.id}`), payload);

  // Publish unauthenticated share metadata in dedicated dysk-public Firebase project
  await publishSharedCollectionToPublicRtdb(collection, previousCode);
}

export async function removeSharedCollectionFromRtdb(
  uid: string,
  collectionId: string,
  code?: string,
  databaseUrl?: string
): Promise<void> {
  const { db } = getRealtimeDb(databaseUrl);
  await remove(ref(db, `dualdrive/users/${uid}/sharedCollections/${collectionId}`));
  const norm = code ? normalizeShareCode(code) : '';
  if (norm) {
    const publicDb = getPublicRealtimeDb();
    await remove(ref(publicDb, `dualdrive/publicShares/${norm}`)).catch(() => {});
    await remove(ref(publicDb, `dualdrive/publicMedia/${norm}`)).catch(() => {});
    await remove(ref(publicDb, `dualdrive/publicMediaChunks/${norm}`)).catch(() => {});
  }
}

export async function getPublicSharedMediaKeys(rawCode: string): Promise<Set<string>> {
  const norm = normalizeShareCode(rawCode);
  if (!norm) return new Set();
  try {
    const resp = await fetch(
      `${PUBLIC_RTDB_URL}/dualdrive/publicMedia/${encodeURIComponent(norm)}.json?shallow=true`
    );
    if (!resp.ok) return new Set();
    const raw = (await resp.json()) as Record<string, unknown> | null;
    if (!raw || typeof raw !== 'object') return new Set();
    return new Set(Object.keys(raw));
  } catch {
    return new Set();
  }
}

export async function savePublicSharedMediaToRtdb(
  rawCode: string,
  entry: PublicSharedMediaEntry
): Promise<void> {
  const norm = normalizeShareCode(rawCode);
  if (!norm || !entry.id) return;
  const publicDb = getPublicRealtimeDb();
  await set(ref(publicDb, `dualdrive/publicMedia/${norm}/${entry.id}`), {
    id: entry.id,
    name: entry.name || 'Plik',
    mimeType: entry.mimeType || 'application/octet-stream',
    ...(entry.thumbDataUrl ? { thumbDataUrl: entry.thumbDataUrl } : {}),
    ...(entry.mediaDataUrl ? { mediaDataUrl: entry.mediaDataUrl } : {}),
    ...(typeof entry.chunkCount === 'number' && entry.chunkCount > 0
      ? { chunkCount: Math.floor(entry.chunkCount) }
      : {}),
    updatedAt: entry.updatedAt || Date.now(),
  });
}

export async function savePublicSharedMediaChunkToRtdb(
  rawCode: string,
  itemId: string,
  chunkIndex: number,
  chunkData: string
): Promise<void> {
  const norm = normalizeShareCode(rawCode);
  if (!norm || !itemId || chunkIndex < 0) return;
  const publicDb = getPublicRealtimeDb();
  await set(ref(publicDb, `dualdrive/publicMediaChunks/${norm}/${itemId}/${chunkIndex}`), chunkData);
}

export async function fetchPublicSharedMediaChunksFromRtdb(
  rawCode: string,
  itemId: string
): Promise<string[] | null> {
  const norm = normalizeShareCode(rawCode);
  if (!norm || !itemId) return null;
  try {
    const publicDb = getPublicRealtimeDb();
    const snap = await get(ref(publicDb, `dualdrive/publicMediaChunks/${norm}/${itemId}`));
    if (!snap.exists()) return null;
    const val = snap.val();
    if (Array.isArray(val)) {
      return val.filter((v): v is string => typeof v === 'string' && v.length > 0);
    }
    if (val && typeof val === 'object') {
      const entries = Object.entries(val as Record<string, unknown>)
        .map(([k, v]) => ({ idx: Number(k), val: typeof v === 'string' ? v : '' }))
        .filter((e) => Number.isFinite(e.idx) && e.val.length > 0)
        .sort((a, b) => a.idx - b.idx);
      return entries.length > 0 ? entries.map((e) => e.val) : null;
    }
    return null;
  } catch {
    return null;
  }
}

export async function removePublicSharedMediaItemFromRtdb(
  rawCode: string,
  itemId: string
): Promise<void> {
  const norm = normalizeShareCode(rawCode);
  if (!norm || !itemId) return;
  const publicDb = getPublicRealtimeDb();
  await remove(ref(publicDb, `dualdrive/publicMedia/${norm}/${itemId}`)).catch(() => {});
  await remove(ref(publicDb, `dualdrive/publicMediaChunks/${norm}/${itemId}`)).catch(() => {});
}

export async function removePublicSharedMediaTreeFromRtdb(
  rawCode: string,
  items: SharedCollectionItem[]
): Promise<void> {
  const norm = normalizeShareCode(rawCode);
  if (!norm || !Array.isArray(items) || items.length === 0) return;
  const ids: string[] = [];
  const collect = (list: SharedCollectionItem[]) => {
    for (const it of list) {
      if (it.id) ids.push(it.id);
      if (Array.isArray(it.children) && it.children.length > 0) {
        collect(it.children);
      }
    }
  };
  collect(items);
  await Promise.all(ids.map((id) => removePublicSharedMediaItemFromRtdb(norm, id)));
}

export async function fetchPublicSharedMediaItemFromRtdb(
  rawCode: string,
  itemId: string
): Promise<PublicSharedMediaEntry | null> {
  const norm = normalizeShareCode(rawCode);
  if (!norm || !itemId) return null;
  try {
    const publicDb = getPublicRealtimeDb();
    const snap = await get(ref(publicDb, `dualdrive/publicMedia/${norm}/${itemId}`));
    if (!snap.exists() || typeof snap.val() !== 'object' || !snap.val()) {
      return null;
    }
    const raw = snap.val() as Record<string, unknown>;
    return {
      id: typeof raw.id === 'string' && raw.id ? raw.id : itemId,
      name: typeof raw.name === 'string' && raw.name ? raw.name : 'Plik',
      mimeType:
        typeof raw.mimeType === 'string' && raw.mimeType
          ? raw.mimeType
          : 'application/octet-stream',
      ...(typeof raw.thumbDataUrl === 'string' && raw.thumbDataUrl
        ? { thumbDataUrl: raw.thumbDataUrl }
        : {}),
      ...(typeof raw.mediaDataUrl === 'string' && raw.mediaDataUrl
        ? { mediaDataUrl: raw.mediaDataUrl }
        : {}),
      ...(typeof raw.chunkCount === 'number' && Number.isFinite(raw.chunkCount) && raw.chunkCount > 0
        ? { chunkCount: Math.floor(raw.chunkCount) }
        : {}),
      updatedAt:
        typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt)
          ? raw.updatedAt
          : Date.now(),
    };
  } catch {
    return null;
  }
}

export async function fetchPublicSharedCollectionFromRtdb(
  rawCode: string
): Promise<PublicSharedCollection | null> {
  const norm = normalizeShareCode(rawCode);
  if (!norm) return null;
  try {
    const publicDb = getPublicRealtimeDb();
    const snap = await get(ref(publicDb, `dualdrive/publicShares/${norm}`));
    if (!snap.exists() || typeof snap.val() !== 'object' || !snap.val()) {
      return null;
    }
    const raw = snap.val() as Record<string, unknown>;
    return {
      id: typeof raw.id === 'string' ? raw.id : norm,
      code: typeof raw.code === 'string' ? formatShareCode(raw.code) : formatShareCode(norm),
      name: typeof raw.name === 'string' ? raw.name : 'Udostępniony folder',
      ...(typeof raw.description === 'string' && raw.description
        ? { description: raw.description }
        : {}),
      createdAt:
        typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt)
          ? raw.createdAt
          : Date.now(),
      updatedAt:
        typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt)
          ? raw.updatedAt
          : Date.now(),
      items: normalizeSharedCollectionItems(raw.items),
    };
  } catch {
    return null;
  }
}

export async function fetchMySharedCollectionsFromServer(): Promise<SharedCollection[]> {
  if (isBrowserOnlyDriveMode()) return [];
  try {
    const res = await authorizedFetch('/api/shared-collections/mine');
    if (!res.ok) return [];
    const data = await readJsonSafe<{ collections?: unknown[] }>(
      res,
      'Nie udało się wczytać folderów z kodem.'
    );
    if (!Array.isArray(data.collections)) return [];
    return data.collections
      .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
      .map((item): SharedCollection => ({
        id: typeof item.id === 'string' ? item.id : '',
        code: typeof item.code === 'string' ? formatShareCode(item.code) : '',
        name: typeof item.name === 'string' ? item.name : 'Folder udostępniony',
        ...(typeof item.description === 'string' && item.description
          ? { description: item.description }
          : {}),
        ownerUid: typeof item.ownerUid === 'string' ? item.ownerUid : '',
        createdAt:
          typeof item.createdAt === 'number' && Number.isFinite(item.createdAt)
            ? item.createdAt
            : Date.now(),
        updatedAt:
          typeof item.updatedAt === 'number' && Number.isFinite(item.updatedAt)
            ? item.updatedAt
            : Date.now(),
        items: normalizeSharedCollectionItems(item.items),
      }))
      .filter((c) => Boolean(c.id && c.code))
      .sort((a, b) => b.updatedAt - a.updatedAt);
  } catch {
    return [];
  }
}

export async function syncSharedCollectionsToServer(
  collections: SharedCollection[],
  accountTokens: Record<string, string>,
  options?: { forceEmpty?: boolean }
): Promise<void> {
  if (isBrowserOnlyDriveMode()) return;
  try {
    const defaultToken = getDefaultDriveOAuthToken()?.accessToken || '';
    await authorizedFetch('/api/shared-collections/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        collections,
        accountTokens,
        defaultDriveToken: defaultToken || undefined,
        ...(options?.forceEmpty ? { forceEmpty: true } : {}),
      }),
    });
  } catch {
    // Non-fatal in browser-only fallback
  }
}

function normalizeSplitFolderMembers(raw: unknown): SplitFolderMember[] {
  if (!raw) return [];
  const rawList = Array.isArray(raw) ? raw : Object.values(raw as Record<string, unknown>);
  const out: SplitFolderMember[] = [];
  const seenFolderIds = new Set<string>();
  for (const entry of rawList) {
    if (!entry || typeof entry !== 'object') continue;
    const obj = entry as Record<string, unknown>;
    const folderId = typeof obj.folderId === 'string' ? obj.folderId.trim() : '';
    if (!folderId || seenFolderIds.has(folderId)) continue;
    seenFolderIds.add(folderId);
    out.push({
      accountId: typeof obj.accountId === 'string' ? obj.accountId.trim() : '',
      folderId,
      ...(typeof obj.accountName === 'string' && obj.accountName
        ? { accountName: obj.accountName }
        : {}),
      ...(typeof obj.accountEmail === 'string' && obj.accountEmail
        ? { accountEmail: obj.accountEmail }
        : {}),
    });
  }
  return out;
}

export function subscribeSplitFoldersFromRtdb(
  databaseUrl: string,
  uid: string,
  onData: (groups: SplitFolderGroup[]) => void,
  onError?: (message: string) => void
): () => void {
  try {
    const { db } = getRealtimeDb(databaseUrl);
    const splitRef = ref(db, `dualdrive/users/${uid}/splitFolders`);
    return onValue(
      splitRef,
      (snapshot) => {
        const val = snapshot.val();
        if (!val || typeof val !== 'object') {
          onData([]);
          return;
        }
        const groups: SplitFolderGroup[] = [];
        for (const [key, entry] of Object.entries(val as Record<string, unknown>)) {
          if (!entry || typeof entry !== 'object') continue;
          const obj = entry as Record<string, unknown>;
          const id = typeof obj.id === 'string' && obj.id ? obj.id : key;
          const name = typeof obj.name === 'string' && obj.name ? obj.name : 'Folder';
          const members = normalizeSplitFolderMembers(obj.members);
          if (!id || members.length === 0) continue;
          groups.push({
            id,
            name,
            ...(typeof obj.pathLabel === 'string' && obj.pathLabel
              ? { pathLabel: obj.pathLabel }
              : {}),
            members,
            updatedAt:
              typeof obj.updatedAt === 'number' && Number.isFinite(obj.updatedAt)
                ? obj.updatedAt
                : Date.now(),
          });
        }
        groups.sort((a, b) => b.updatedAt - a.updatedAt);
        onData(groups);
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

export async function upsertSplitFolderGroupInRtdb(
  uid: string,
  group: SplitFolderGroup,
  databaseUrl?: string
): Promise<void> {
  const { db } = getRealtimeDb(databaseUrl);
  const members = normalizeSplitFolderMembers(group.members);
  if (!group.id || members.length === 0) return;
  const payload = {
    id: group.id,
    name: group.name.trim() || 'Folder',
    ...(group.pathLabel?.trim() ? { pathLabel: group.pathLabel.trim() } : {}),
    members: members.map((m) => ({
      accountId: m.accountId,
      folderId: m.folderId,
      ...(m.accountName ? { accountName: m.accountName } : {}),
      ...(m.accountEmail ? { accountEmail: m.accountEmail } : {}),
    })),
    updatedAt: group.updatedAt || Date.now(),
  };
  await set(ref(db, `dualdrive/users/${uid}/splitFolders/${group.id}`), payload);
}

export async function removeSplitFolderGroupFromRtdb(
  uid: string,
  groupId: string,
  databaseUrl?: string
): Promise<void> {
  const { db } = getRealtimeDb(databaseUrl);
  await remove(ref(db, `dualdrive/users/${uid}/splitFolders/${groupId}`));
}



