import { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2, LogOut } from 'lucide-react';
import {
  loadBiometricConfig,
  verifyBackupPin,
  verifyDeviceFaceId,
} from '../utils/biometricLock';

interface FaceIdLockScreenProps {
  uid: string;
  onUnlock: () => void;
  onLogout: () => Promise<void>;
}

export function FaceIdLockScreen({
  uid,
  onUnlock,
  onLogout,
}: FaceIdLockScreenProps) {
  const [verifying, setVerifying] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [showPinMode, setShowPinMode] = useState(false);
  const [pinInput, setPinInput] = useState('');
  const [loggingOut, setLoggingOut] = useState(false);
  const autoTriedRef = useRef(false);

  const config = loadBiometricConfig(uid);
  const hasFaceIdCredential = Boolean(config?.credentialId);
  const hasBackupPin = Boolean(config?.pinHashHex && config?.pinSaltHex);

  const handleFaceIdUnlock = useCallback(async () => {
    const latestConfig = loadBiometricConfig(uid);
    if (!latestConfig?.credentialId) {
      if (latestConfig?.pinHashHex) {
        setShowPinMode(true);
        setErrorMsg('Użyj zapasowego kodu PIN, aby odblokować.');
      } else {
        setErrorMsg('Nie skonfigurowano klucza Face ID na tym urządzeniu.');
      }
      return;
    }

    setVerifying(true);
    setErrorMsg(null);
    try {
      const ok = await verifyDeviceFaceId(latestConfig.credentialId);
      if (ok) {
        onUnlock();
      } else {
        setErrorMsg('Nie udało się potwierdzić tożsamości Face ID.');
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Błąd weryfikacji Face ID.');
    } finally {
      setVerifying(false);
    }
  }, [uid, onUnlock]);

  useEffect(() => {
    if (autoTriedRef.current) return;
    autoTriedRef.current = true;
    if (hasFaceIdCredential) {
      void handleFaceIdUnlock();
    } else if (hasBackupPin) {
      setShowPinMode(true);
    }
  }, [hasFaceIdCredential, hasBackupPin, handleFaceIdUnlock]);

  const handlePinSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pinInput.trim()) return;
    setVerifying(true);
    setErrorMsg(null);
    try {
      const valid = await verifyBackupPin(pinInput, loadBiometricConfig(uid));
      if (valid) {
        setPinInput('');
        onUnlock();
      } else {
        setErrorMsg('Nieprawidłowy kod PIN.');
      }
    } finally {
      setVerifying(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[90] flex min-h-[100dvh] flex-col justify-between bg-[#1E1F20] px-6 pt-[max(2rem,env(safe-area-inset-top))] pb-[max(2rem,env(safe-area-inset-bottom))] text-[#E3E3E3] select-none"
      role="dialog"
      aria-modal="true"
      aria-label="Ekran blokady Face ID"
    >
      {/* Top spacer for vertical optical balance matching mobile lock screen */}
      <div className="flex justify-end pt-1">
        <button
          type="button"
          disabled={loggingOut || verifying}
          onClick={() => {
            setLoggingOut(true);
            void onLogout().finally(() => setLoggingOut(false));
          }}
          className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full px-3 text-xs font-medium text-[#9AA0A6] transition-colors hover:bg-white/5 hover:text-[#E3E3E3] disabled:opacity-50"
        >
          <LogOut className="h-3.5 w-3.5" />
          <span>Wyloguj</span>
        </button>
      </div>

      {/* Center rounded tricolor Drive emblem */}
      <div className="flex flex-1 flex-col items-center justify-center -mt-12">
        <svg
          className="h-28 w-32 drop-shadow-[0_10px_28px_rgba(0,0,0,0.45)]"
          viewBox="0 0 120 106"
          fill="none"
          aria-hidden="true"
        >
          <defs>
            <linearGradient id="ddLockGreen" x1="28" y1="6" x2="72" y2="54" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#12B956" />
              <stop offset="100%" stopColor="#009E49" />
            </linearGradient>
            <linearGradient id="ddLockBlue" x1="8" y1="68" x2="58" y2="96" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#2684FC" />
              <stop offset="100%" stopColor="#5E9BFF" />
            </linearGradient>
            <linearGradient id="ddLockYellow" x1="62" y1="30" x2="110" y2="96" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#FFCA28" />
              <stop offset="100%" stopColor="#FFBA00" />
            </linearGradient>
            <linearGradient id="ddLockTealFold" x1="22" y1="54" x2="54" y2="28" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#94D2F4" />
              <stop offset="100%" stopColor="#12B956" />
            </linearGradient>
          </defs>
          {/* Green top blade */}
          <path
            d="M42.2 14.5C49.8 1.5 68.2 1.5 75.8 14.5L90.4 39.8H30.2L42.2 14.5Z"
            fill="url(#ddLockGreen)"
          />
          {/* Blue bottom-left blade */}
          <path
            d="M42.2 14.5L10.8 68.5C3.2 81.6 12.6 98 27.8 98H60.8L45.4 71.2L30.2 39.8L42.2 14.5Z"
            fill="url(#ddLockBlue)"
          />
          {/* Subtle top-left blue-green sheen matching reference */}
          <path
            d="M42.2 14.5L26.8 41.2L51.4 39.8L42.2 14.5Z"
            fill="url(#ddLockTealFold)"
            opacity="0.72"
          />
          {/* Yellow right blade */}
          <path
            d="M75.8 14.5L108.4 70.5C116 83.6 106.5 98 91.4 98H58.5L74.5 70.2L59.4 39.8L75.8 14.5Z"
            fill="url(#ddLockYellow)"
          />
          {/* Center dark negative triangle cutout */}
          <path d="M44.5 39.8H75.5L60 66.5L44.5 39.8Z" fill="#1E1F20" />
        </svg>
      </div>

      {/* Bottom Thumb Zone CTA & Brand Wordmark */}
      <div className="mx-auto flex w-full max-w-xs flex-col items-center gap-5 pb-2">
        {errorMsg && (
          <p className="w-full text-center text-xs leading-relaxed text-[#F2B8B5]" role="alert">
            {errorMsg}
          </p>
        )}

        {showPinMode && hasBackupPin && (
          <form onSubmit={(e) => void handlePinSubmit(e)} className="flex w-full items-center gap-2">
            <input
              type="password"
              inputMode="numeric"
              autoFocus
              value={pinInput}
              onChange={(e) => setPinInput(e.target.value)}
              placeholder="Wpisz kod PIN"
              aria-label="Kod PIN"
              className="min-h-[44px] flex-1 rounded-[4px] border border-[#444746] bg-[#28292B] px-3.5 text-center font-mono text-[16px] tracking-widest text-[#E3E3E3] placeholder-[#8E918F] focus:border-[#A8C7FA] focus:outline-none"
            />
            <button
              type="submit"
              disabled={verifying || !pinInput.trim()}
              className="min-h-[44px] shrink-0 rounded-[4px] bg-[#A8C7FA] px-4 text-[14px] font-medium text-[#062E6F] transition-colors hover:bg-[#93BAFA] disabled:opacity-50"
            >
              Odblokuj
            </button>
          </form>
        )}

        <button
          type="button"
          disabled={verifying}
          onClick={() => void handleFaceIdUnlock()}
          className="inline-flex min-h-[44px] min-w-[204px] items-center justify-center gap-2 rounded-[4px] bg-[#A8C7FA] px-7 py-2.5 text-[14px] font-medium tracking-wide text-[#062E6F] shadow-sm transition-all hover:bg-[#93BAFA] active:scale-[0.98] disabled:opacity-70"
        >
          {verifying && <Loader2 className="h-4 w-4 animate-spin" />}
          <span>{verifying ? 'Weryfikacja Face ID...' : 'Otwórz przez Face ID'}</span>
        </button>

        {hasBackupPin && (
          <button
            type="button"
            onClick={() => {
              setShowPinMode((v) => !v);
              setErrorMsg(null);
            }}
            className="min-h-[36px] text-xs font-medium text-[#A8C7FA] hover:underline"
          >
            {showPinMode ? 'Ukryj kod PIN' : 'Użyj zapasowego kodu PIN'}
          </button>
        )}

        <span className="pt-1 text-[28px] font-medium tracking-[-0.03em] text-[#E3E3E3]">
          Google
        </span>
      </div>
    </div>
  );
}
