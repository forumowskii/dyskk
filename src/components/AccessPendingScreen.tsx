import { useState } from 'react';
import {
  BellRing,
  Check,
  Copy,
  Loader2,
  LogOut,
  Mail,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import {
  ADMIN_EMAIL,
  submitAccessRequestToRtdb,
  type AuthUserSummary,
} from '../firebase';
import type { FirebaseAccessRequest } from '../types/drive';
import { AppLogo } from './AppLogo';

interface AccessPendingScreenProps {
  authUser: AuthUserSummary;
  rtdbUrl: string;
  checking: boolean;
  reason?: 'permission_denied' | 'pending_approval' | 'rejected';
  existingRequest: FirebaseAccessRequest | null;
  onRecheck: () => void;
  onLogout: () => Promise<void>;
}

export function AccessPendingScreen({
  authUser,
  rtdbUrl,
  checking,
  reason,
  existingRequest,
  onRecheck,
  onLogout,
}: AccessPendingScreenProps) {
  const [note, setNote] = useState(existingRequest?.note || '');
  const [sending, setSending] = useState(false);
  const [sentToFirebase, setSentToFirebase] = useState(
    existingRequest?.status === 'pending'
  );
  const [fallbackNeeded, setFallbackNeeded] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [copiedInfo, setCopiedInfo] = useState(false);

  const userInitial = (authUser.displayName || authUser.email || 'U')
    .trim()
    .charAt(0)
    .toUpperCase();

  const mailtoHref = `mailto:${ADMIN_EMAIL}?subject=${encodeURIComponent(
    `Prośba o dostęp do DualDrive (${authUser.email || authUser.uid})`
  )}&body=${encodeURIComponent(
    `Cześć,\n\nProszę o dodanie mojego konta do Firebase w aplikacji DualDrive Manager:\n\nE-mail: ${
      authUser.email || '(brak)'
    }\nImię i nazwisko: ${authUser.displayName || '(brak)'}\nUID: ${authUser.uid}${
      note.trim() ? `\nWiadomość: ${note.trim()}` : ''
    }\n\nDziękuję!`
  )}`;

  const handleNotifyAdmin = async () => {
    setSending(true);
    setErrorMessage(null);
    const result = await submitAccessRequestToRtdb(rtdbUrl, authUser, note);
    setSending(false);

    if (result.savedToFirebase) {
      setSentToFirebase(true);
      setFallbackNeeded(false);
    } else if (result.permissionDenied) {
      setFallbackNeeded(true);
    } else {
      setErrorMessage(result.error || 'Nie udało się wysłać powiadomienia.');
    }
  };

  const handleCopyCredentials = async () => {
    const text = `E-mail: ${authUser.email || '(brak)'}\nUID: ${authUser.uid}`;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedInfo(true);
      setTimeout(() => setCopiedInfo(false), 2000);
    } catch {
      // Ignore clipboard failure
    }
  };

  if (checking) {
    return (
      <div className="flex min-h-[100dvh] items-center justify-center bg-[#F8FAFD] px-4 py-8">
        <div className="flex flex-col items-center gap-3 rounded-2xl border border-[#E1E3E1] bg-white px-8 py-7 text-center shadow-xs">
          <AppLogo className="h-11 w-11" />
          <Loader2 className="h-6 w-6 animate-spin text-[#0B57D0]" />
          <p className="text-sm font-medium text-[#1F1F1F]">
            Sprawdzanie uprawnień w bazie Firebase...
          </p>
        </div>
      </div>
    );
  }

  const isRejected = reason === 'rejected' || existingRequest?.status === 'rejected';

  return (
    <div className="flex min-h-[100dvh] items-center justify-center bg-[#F8FAFD] px-4 py-[max(2rem,env(safe-area-inset-top))]">
      <div className="w-full max-w-md rounded-3xl border border-[#E1E3E1] bg-white p-6 shadow-[0_2px_16px_rgba(60,64,67,0.1)] sm:p-8">
        <div className="flex flex-col items-center text-center">
          <AppLogo className="h-11 w-11" />

          <div
            className={`mt-4 flex h-12 w-12 items-center justify-center rounded-full ${
              sentToFirebase && !isRejected
                ? 'bg-[#E6F4EA] text-[#137333]'
                : 'bg-[#FCE8E6] text-[#D93025]'
            }`}
          >
            {sentToFirebase && !isRejected ? (
              <ShieldCheck className="h-6 w-6" />
            ) : (
              <ShieldAlert className="h-6 w-6" />
            )}
          </div>

          <h1 className="mt-3 text-[20px] font-semibold text-[#1F1F1F]">
            {isRejected
              ? 'Brak dostępu do aplikacji'
              : 'Konto oczekuje na zatwierdzenie'}
          </h1>

          <p className="mt-2 text-xs leading-relaxed text-[#444746]">
            {isRejected
              ? `Administrator (${ADMIN_EMAIL}) odrzucił lub cofnął dostęp dla tego konta. Możesz ponownie wysłać prośbę o dostęp.`
              : `Twoje konto nie ma jeszcze uprawnień w bazie Firebase. Dopóki administrator (${ADMIN_EMAIL}) go nie zatwierdzi, dostęp do aplikacji jest zablokowany.`}
          </p>
        </div>

        {/* Signed-in user summary card */}
        <div className="mt-5 flex items-center gap-3 rounded-2xl border border-[#E1E3E1] bg-[#F8FAFD] px-3.5 py-3">
          {authUser.photoURL ? (
            <img
              src={authUser.photoURL}
              alt={authUser.displayName || authUser.email || 'Profil'}
              referrerPolicy="no-referrer"
              className="h-10 w-10 shrink-0 rounded-full object-cover"
            />
          ) : (
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#0B57D0] text-sm font-semibold text-white">
              {userInitial}
            </span>
          )}
          <div className="min-w-0 flex-1">
            {authUser.displayName && (
              <p className="truncate text-sm font-medium text-[#1F1F1F]">
                {authUser.displayName}
              </p>
            )}
            <p className="truncate text-xs text-[#444746]">
              {authUser.email || authUser.uid}
            </p>
            <p className="mt-0.5 truncate font-mono text-[10px] text-[#5F6368]">
              UID: {authUser.uid}
            </p>
          </div>
          <button
            type="button"
            onClick={() => void handleCopyCredentials()}
            title="Kopiuj e-mail i UID"
            className="rounded-full border border-[#C4C7C5] bg-white p-2 text-[#444746] transition-colors hover:bg-[#E9EEF6]"
          >
            {copiedInfo ? (
              <Check className="h-3.5 w-3.5 text-[#137333]" />
            ) : (
              <Copy className="h-3.5 w-3.5" />
            )}
          </button>
        </div>

        {/* Optional message + Notify Admin */}
        <div className="mt-4 space-y-3">
          <input
            type="text"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={160}
            placeholder="Opcjonalna wiadomość dla administratora..."
            className="w-full rounded-xl border border-[#C4C7C5] bg-white px-3.5 py-2.5 text-[16px] sm:text-xs text-[#1F1F1F] placeholder-[#747775] focus:border-[#0B57D0] focus:outline-none"
          />

          <button
            type="button"
            disabled={sending}
            onClick={() => void handleNotifyAdmin()}
            className="flex w-full items-center justify-center gap-2 rounded-full bg-[#0B57D0] px-5 py-2.5 text-sm font-medium text-white shadow-xs transition-colors hover:bg-[#0842A0] disabled:opacity-60"
          >
            {sending ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <BellRing className="h-4 w-4" />
            )}
            {sentToFirebase ? 'Ponów powiadomienie admina' : 'Powiadom admina'}
          </button>

          {sentToFirebase && !fallbackNeeded && (
            <div className="rounded-xl border border-[#CEEAD6] bg-[#E6F4EA] px-3.5 py-2.5 text-xs text-[#137333]">
              Prośba została wysłana do administratora ({ADMIN_EMAIL}). Gdy zatwierdzi Twoje konto w
              Firebase, dostęp odblokuje się automatycznie.
            </div>
          )}

          {fallbackNeeded && (
            <div className="space-y-2 rounded-xl border border-[#F6DF9F] bg-[#FEF7E0] px-3.5 py-3 text-xs text-[#7A5100]">
              <p className="leading-relaxed">
                Reguły Firebase blokują obecnie automatyczny zapis prośby dla nowych kont. Wyślij
                swój adres e-mail i UID bezpośrednio do administratora ({ADMIN_EMAIL}):
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <a
                  href={mailtoHref}
                  className="inline-flex items-center gap-1.5 rounded-full bg-[#0B57D0] px-3.5 py-1.5 text-[11px] font-medium text-white hover:bg-[#0842A0]"
                >
                  <Mail className="h-3.5 w-3.5" />
                  Wyślij e-mail do admina
                </a>
                <button
                  type="button"
                  onClick={() => void handleCopyCredentials()}
                  className="inline-flex items-center gap-1.5 rounded-full border border-[#C4C7C5] bg-white px-3 py-1.5 text-[11px] font-medium text-[#1F1F1F] hover:bg-[#F0F4F9]"
                >
                  {copiedInfo ? <Check className="h-3 w-3 text-[#137333]" /> : <Copy className="h-3 w-3" />}
                  {copiedInfo ? 'Skopiowano' : 'Kopiuj dane'}
                </button>
              </div>
            </div>
          )}

          {errorMessage && (
            <div className="rounded-xl border border-[#F4C7C3] bg-[#FCE8E6] px-3.5 py-2.5 text-xs text-[#D93025]">
              {errorMessage}
            </div>
          )}
        </div>

        {/* Footer Actions */}
        <div className="mt-5 flex items-center justify-between gap-2 border-t border-[#E1E3E1] pt-4">
          <button
            type="button"
            onClick={onRecheck}
            className="inline-flex items-center gap-1.5 rounded-full border border-[#C4C7C5] bg-white px-4 py-2 text-xs font-medium text-[#1F1F1F] transition-colors hover:bg-[#F0F4F9]"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Sprawdź ponownie
          </button>

          <button
            type="button"
            onClick={() => void onLogout()}
            className="inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-xs font-medium text-[#D93025] transition-colors hover:bg-[#FCE8E6]"
          >
            <LogOut className="h-3.5 w-3.5" />
            Wyloguj się
          </button>
        </div>
      </div>
    </div>
  );
}
