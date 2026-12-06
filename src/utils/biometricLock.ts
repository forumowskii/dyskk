export interface BiometricLockConfig {
  enabled: boolean;
  mobileOnly: boolean;
  credentialId?: string;
  pinSaltHex?: string;
  pinHashHex?: string;
  updatedAt: number;
}

const STORAGE_PREFIX = 'dualdrive_biometric_lock_v1_';

function getStorageKey(uid: string): string {
  return `${STORAGE_PREFIX}${uid.trim()}`;
}

export function isMobileFaceIdEnvironment(): boolean {
  if (typeof window === 'undefined') return false;
  const isNarrow = window.matchMedia?.('(max-width: 768px)')?.matches ?? window.innerWidth <= 768;
  const isCoarsePointer = window.matchMedia?.('(pointer: coarse)')?.matches ?? false;
  const isStandalone =
    window.matchMedia?.('(display-mode: standalone)')?.matches ||
    (window.navigator as { standalone?: boolean }).standalone === true;
  const isMobileUa = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent || '');
  return Boolean(isNarrow || isCoarsePointer || isStandalone || isMobileUa);
}

export async function isWebAuthnPlatformSupported(): Promise<boolean> {
  if (typeof window === 'undefined' || typeof window.PublicKeyCredential !== 'function') {
    return false;
  }
  try {
    if (typeof window.PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable === 'function') {
      return await window.PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
    }
    return true;
  } catch {
    return false;
  }
}

export function loadBiometricConfig(uid: string): BiometricLockConfig | null {
  if (!uid || typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(getStorageKey(uid));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<BiometricLockConfig>;
    if (!parsed || typeof parsed !== 'object') return null;
    return {
      enabled: Boolean(parsed.enabled),
      mobileOnly: parsed.mobileOnly !== false,
      ...(typeof parsed.credentialId === 'string' && parsed.credentialId
        ? { credentialId: parsed.credentialId }
        : {}),
      ...(typeof parsed.pinSaltHex === 'string' && parsed.pinSaltHex
        ? { pinSaltHex: parsed.pinSaltHex }
        : {}),
      ...(typeof parsed.pinHashHex === 'string' && parsed.pinHashHex
        ? { pinHashHex: parsed.pinHashHex }
        : {}),
      updatedAt:
        typeof parsed.updatedAt === 'number' && Number.isFinite(parsed.updatedAt)
          ? parsed.updatedAt
          : Date.now(),
    };
  } catch {
    return null;
  }
}

export function saveBiometricConfig(uid: string, cfg: BiometricLockConfig): void {
  if (!uid || typeof window === 'undefined') return;
  try {
    localStorage.setItem(
      getStorageKey(uid),
      JSON.stringify({
        ...cfg,
        updatedAt: Date.now(),
      })
    );
  } catch {
    // Ignore storage quota errors
  }
}

export function clearBiometricConfig(uid: string): void {
  if (!uid || typeof window === 'undefined') return;
  try {
    localStorage.removeItem(getStorageKey(uid));
  } catch {
    // Ignore
  }
}

export function shouldLockWithFaceId(uid: string): boolean {
  const cfg = loadBiometricConfig(uid);
  if (!cfg || !cfg.enabled) return false;
  if (!cfg.credentialId && !cfg.pinHashHex) return false;
  if (cfg.mobileOnly && !isMobileFaceIdEnvironment()) return false;
  return true;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlToBytes(b64u: string): Uint8Array<ArrayBuffer> {
  const padded = b64u.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((b64u.length + 3) % 4);
  const binary = atob(padded);
  const buffer = new ArrayBuffer(binary.length);
  const out = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function createSaltedPinHash(
  pin: string,
  existingSaltHex?: string
): Promise<{ pinSaltHex: string; pinHashHex: string }> {
  const cleanPin = pin.trim();
  const saltBytes = new Uint8Array(16);
  if (existingSaltHex && /^[0-9a-f]{32}$/i.test(existingSaltHex)) {
    for (let i = 0; i < 16; i += 1) {
      saltBytes[i] = parseInt(existingSaltHex.slice(i * 2, i * 2 + 2), 16);
    }
  } else {
    crypto.getRandomValues(saltBytes);
  }
  const saltHex = bytesToHex(saltBytes);
  const data = new TextEncoder().encode(`${saltHex}:${cleanPin}`);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return {
    pinSaltHex: saltHex,
    pinHashHex: bytesToHex(new Uint8Array(digest)),
  };
}

export async function verifyBackupPin(
  pin: string,
  cfg: Pick<BiometricLockConfig, 'pinSaltHex' | 'pinHashHex'> | null
): Promise<boolean> {
  if (!cfg?.pinSaltHex || !cfg?.pinHashHex) return false;
  const computed = await createSaltedPinHash(pin, cfg.pinSaltHex);
  if (computed.pinHashHex.length !== cfg.pinHashHex.length) return false;
  let diff = 0;
  for (let i = 0; i < computed.pinHashHex.length; i += 1) {
    diff |= computed.pinHashHex.charCodeAt(i) ^ cfg.pinHashHex.charCodeAt(i);
  }
  return diff === 0;
}

function translateWebAuthnError(err: unknown): string {
  const name = err && typeof err === 'object' && 'name' in err ? String((err as { name: unknown }).name) : '';
  if (name === 'NotAllowedError') {
    return 'Anulowano weryfikację Face ID / biometrii lub przekroczono limit czasu.';
  }
  if (name === 'SecurityError') {
    return 'Biometria wymaga bezpośredniego otwarcia strony HTTPS (poza osadzoną ramką).';
  }
  if (name === 'NotSupportedError' || name === 'ConstraintError') {
    return 'To urządzenie lub przeglądarka nie obsługuje wbudowanego Face ID / Touch ID.';
  }
  if (name === 'InvalidStateError') {
    return 'Klucz biometryczny jest już zarejestrowany na tym urządzeniu.';
  }
  return err instanceof Error && err.message
    ? err.message
    : 'Nie udało się zweryfikować Face ID.';
}

export async function registerDeviceFaceId(params: {
  uid: string;
  email: string;
  displayName?: string;
}): Promise<string> {
  if (typeof window === 'undefined' || typeof navigator.credentials?.create !== 'function') {
    throw new Error('Przeglądarka nie obsługuje uwierzytelniania biometrycznego WebAuthn.');
  }

  const challenge = new Uint8Array(32);
  crypto.getRandomValues(challenge);
  const userIdBytes = new TextEncoder().encode(params.uid).slice(0, 64);

  try {
    const credential = await navigator.credentials.create({
      publicKey: {
        challenge,
        rp: {
          name: 'DualDrive',
          id: window.location.hostname,
        },
        user: {
          id: userIdBytes,
          name: params.email || params.uid,
          displayName: params.displayName || params.email || 'Użytkownik DualDrive',
        },
        pubKeyCredParams: [
          { type: 'public-key', alg: -7 },
          { type: 'public-key', alg: -257 },
        ],
        authenticatorSelection: {
          authenticatorAttachment: 'platform',
          userVerification: 'required',
          residentKey: 'preferred',
        },
        timeout: 60_000,
        attestation: 'none',
      },
    });

    if (!credential || credential.type !== 'public-key') {
      throw new Error('Nie utworzono klucza biometrycznego Face ID.');
    }

    const pkCred = credential as PublicKeyCredential;
    const rawIdBytes = new Uint8Array(pkCred.rawId);
    return bytesToBase64Url(rawIdBytes);
  } catch (err) {
    throw new Error(translateWebAuthnError(err));
  }
}

export async function verifyDeviceFaceId(expectedCredentialId?: string): Promise<boolean> {
  if (typeof window === 'undefined' || typeof navigator.credentials?.get !== 'function') {
    throw new Error('Przeglądarka nie obsługuje weryfikacji Face ID.');
  }

  const challenge = new Uint8Array(32);
  crypto.getRandomValues(challenge);

  try {
    const assertion = await navigator.credentials.get({
      publicKey: {
        challenge,
        rpId: window.location.hostname,
        userVerification: 'required',
        timeout: 60_000,
        ...(expectedCredentialId
          ? {
              allowCredentials: [
                {
                  id: base64UrlToBytes(expectedCredentialId),
                  type: 'public-key',
                  transports: ['internal'],
                },
              ],
            }
          : {}),
      },
    });

    if (!assertion || assertion.type !== 'public-key') {
      return false;
    }

    if (expectedCredentialId) {
      const pkCred = assertion as PublicKeyCredential;
      const returnedId = bytesToBase64Url(new Uint8Array(pkCred.rawId));
      return returnedId === expectedCredentialId;
    }

    return true;
  } catch (err) {
    throw new Error(translateWebAuthnError(err));
  }
}
