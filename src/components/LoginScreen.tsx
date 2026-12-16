import { useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Copy,
  Eye,
  EyeOff,
  Loader2,
  Lock,
  Mail,
  Radio,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import type { AuthUserSummary } from '../firebase';
import {
  registerWithEmail,
  resetPasswordWithEmail,
  signInWithEmail,
  signInWithGoogle,
  signInWithGoogleRedirect,
  translateAuthError,
} from '../firebase';
import { AppLogo } from './AppLogo';

interface LoginScreenProps {
  authLoading: boolean;
  cachedUser: AuthUserSummary | null;
  onAuthSuccess?: (user: User) => void;
  onOpenFileShare?: () => void;
}

export function LoginScreen({
  authLoading,
  cachedUser,
  onAuthSuccess,
  onOpenFileShare,
}: LoginScreenProps) {
  const [authTab, setAuthTab] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState(() => cachedUser?.email || '');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  const [signingInGoogle, setSigningInGoogle] = useState(false);
  const [submittingEmail, setSubmittingEmail] = useState(false);
  const [sendingReset, setSendingReset] = useState(false);
  const [resetSentMsg, setResetSentMsg] = useState<string | null>(null);
  const [errorInfo, setErrorInfo] = useState<{ code: string; message: string } | null>(null);
  const [copiedDomain, setCopiedDomain] = useState(false);

  const busy = signingInGoogle || submittingEmail || sendingReset;
  const currentHostname = typeof window !== 'undefined' ? window.location.hostname : '';

  const handleGoogleSignIn = async () => {
    setSigningInGoogle(true);
    setErrorInfo(null);
    setResetSentMsg(null);
    try {
      const user = await signInWithGoogle();
      if (user) {
        onAuthSuccess?.(user);
      }
    } catch (err) {
      setErrorInfo(translateAuthError(err));
    } finally {
      setSigningInGoogle(false);
    }
  };

  const handleGoogleRedirectSignIn = async () => {
    setSigningInGoogle(true);
    setErrorInfo(null);
    setResetSentMsg(null);
    try {
      await signInWithGoogleRedirect();
    } catch (err) {
      setErrorInfo(translateAuthError(err));
      setSigningInGoogle(false);
    }
  };

  const handleEmailSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorInfo(null);
    setResetSentMsg(null);

    const trimmedEmail = email.trim();
    if (!trimmedEmail) {
      setErrorInfo({ code: 'validation', message: 'Wpisz adres e-mail.' });
      return;
    }
    if (password.length < 6) {
      setErrorInfo({
        code: 'validation',
        message: 'Hasło musi mieć co najmniej 6 znaków.',
      });
      return;
    }

    setSubmittingEmail(true);
    try {
      const user =
        authTab === 'login'
          ? await signInWithEmail(trimmedEmail, password)
          : await registerWithEmail(trimmedEmail, password);
      if (user) {
        onAuthSuccess?.(user);
      }
    } catch (err) {
      setErrorInfo(translateAuthError(err));
    } finally {
      setSubmittingEmail(false);
    }
  };

  const handlePasswordReset = async () => {
    setErrorInfo(null);
    setResetSentMsg(null);
    const trimmedEmail = email.trim();
    if (!trimmedEmail) {
      setErrorInfo({
        code: 'validation',
        message: 'Wpisz swój adres e-mail powyżej, aby otrzymać link do resetu hasła.',
      });
      return;
    }
    setSendingReset(true);
    try {
      await resetPasswordWithEmail(trimmedEmail);
      setResetSentMsg(`Wysłano link do resetu hasła na adres ${trimmedEmail}.`);
    } catch (err) {
      setErrorInfo(translateAuthError(err));
    } finally {
      setSendingReset(false);
    }
  };

  const handleCopyHostname = async () => {
    if (!currentHostname) return;
    try {
      await navigator.clipboard.writeText(currentHostname);
      setCopiedDomain(true);
      setTimeout(() => setCopiedDomain(false), 2000);
    } catch {
      // Clipboard blocked
    }
  };

  return (
    <div className="flex min-h-[100dvh] flex-col items-center justify-center bg-[#F8FAFD] px-4 pt-[max(2.5rem,env(safe-area-inset-top))] pb-[max(2.5rem,env(safe-area-inset-bottom))] text-[#1F1F1F]">
      <div className="w-full max-w-md rounded-2xl border border-[#E1E3E1] bg-white p-6 sm:p-7 shadow-lg">
        {/* Brand Header */}
        <div className="flex items-center gap-3">
          <AppLogo className="h-9 w-9 shrink-0" />
          <div>
            <h1 className="text-[20px] font-medium tracking-tight text-[#1F1F1F]">Dysk</h1>
            <p className="text-xs text-[#5F6368]">Zaloguj się, aby zarządzać dyskami</p>
          </div>
        </div>

        <div className="my-5 border-t border-[#E1E3E1]" />

        {authLoading ? (
          <div className="flex flex-col items-center justify-center py-6 text-center">
            <Loader2 className="h-6 w-6 animate-spin text-[#0B57D0]" />
            <p className="mt-3 text-sm font-medium text-[#1F1F1F]">Logowanie...</p>
          </div>
        ) : (
          <div className="space-y-4">
            {/* Mode Switcher: Logowanie / Rejestracja */}
            <div className="grid grid-cols-2 rounded-full border border-[#E1E3E1] bg-[#F8FAFD] p-1 text-xs font-medium">
              <button
                type="button"
                onClick={() => {
                  setAuthTab('login');
                  setErrorInfo(null);
                  setResetSentMsg(null);
                }}
                className={`rounded-full py-1.5 transition-colors ${
                  authTab === 'login'
                    ? 'bg-[#C2E7FF] text-[#001D35]'
                    : 'text-[#444746] hover:text-[#1F1F1F]'
                }`}
              >
                Logowanie
              </button>
              <button
                type="button"
                onClick={() => {
                  setAuthTab('register');
                  setErrorInfo(null);
                  setResetSentMsg(null);
                }}
                className={`rounded-full py-1.5 transition-colors ${
                  authTab === 'register'
                    ? 'bg-[#C2E7FF] text-[#001D35]'
                    : 'text-[#444746] hover:text-[#1F1F1F]'
                }`}
              >
                Rejestracja
              </button>
            </div>

            {/* Email & Password Form */}
            <form onSubmit={(e) => void handleEmailSubmit(e)} className="space-y-3">
              <div>
                <label htmlFor="auth-email" className="block text-xs font-medium text-[#444746]">
                  Adres e-mail
                </label>
                <div className="relative mt-1.5">
                  <Mail className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#5F6368]" />
                  <input
                    id="auth-email"
                    type="email"
                    autoComplete="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    disabled={busy}
                    placeholder="np. twoj.email@gmail.com"
                    className="w-full rounded-xl border border-[#C4C7C5] bg-white py-2.5 pl-9 pr-3 text-[16px] sm:text-sm text-[#1F1F1F] placeholder-[#747775] focus:border-[#0B57D0] focus:outline-none disabled:opacity-60"
                  />
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between">
                  <label htmlFor="auth-password" className="block text-xs font-medium text-[#444746]">
                    Hasło
                  </label>
                  {authTab === 'login' && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handlePasswordReset()}
                      className="text-[11px] font-medium text-[#0B57D0] hover:underline disabled:opacity-50"
                    >
                      Zapomniałeś hasła?
                    </button>
                  )}
                </div>
                <div className="relative mt-1.5">
                  <Lock className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#5F6368]" />
                  <input
                    id="auth-password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete={authTab === 'login' ? 'current-password' : 'new-password'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    disabled={busy}
                    placeholder={authTab === 'register' ? 'Minimum 6 znaków' : 'Wpisz hasło'}
                    className="w-full rounded-xl border border-[#C4C7C5] bg-white py-2.5 pl-9 pr-10 text-[16px] sm:text-sm text-[#1F1F1F] placeholder-[#747775] focus:border-[#0B57D0] focus:outline-none disabled:opacity-60"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? 'Ukryj hasło' : 'Pokaż hasło'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-full p-1 text-[#5F6368] hover:bg-[#F0F4F9]"
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>

              <button
                type="submit"
                disabled={busy}
                className="flex w-full items-center justify-center gap-2 rounded-full bg-[#0B57D0] px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-[#0842A0] disabled:opacity-60"
              >
                {submittingEmail && <Loader2 className="h-4 w-4 animate-spin" />}
                <span>
                  {authTab === 'login'
                    ? submittingEmail
                      ? 'Logowanie...'
                      : 'Zaloguj się przez e-mail'
                    : submittingEmail
                    ? 'Tworzenie konta...'
                    : 'Utwórz konto'}
                </span>
              </button>
            </form>

            {/* Divider */}
            <div className="relative flex items-center py-1">
              <div className="flex-grow border-t border-[#E1E3E1]" />
              <span className="mx-3 text-[11px] uppercase tracking-wider text-[#5F6368]">lub</span>
              <div className="flex-grow border-t border-[#E1E3E1]" />
            </div>

            {/* Google Sign-In */}
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleGoogleSignIn()}
              className="flex w-full items-center justify-center gap-3 rounded-full border border-[#747775] bg-white px-4 py-2.5 text-sm font-medium text-[#1F1F1F] transition-colors hover:bg-[#F0F4F9] disabled:opacity-60"
            >
              {signingInGoogle ? (
                <Loader2 className="h-4 w-4 animate-spin text-[#444746]" />
              ) : (
                <svg className="h-4 w-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                  <path
                    fill="#4285F4"
                    d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
                  />
                  <path
                    fill="#34A853"
                    d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z"
                  />
                  <path
                    fill="#FBBC05"
                    d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z"
                  />
                  <path
                    fill="#EA4335"
                    d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z"
                  />
                </svg>
              )}
              <span>{signingInGoogle ? 'Logowanie...' : 'Zaloguj się przez Google'}</span>
            </button>

            <button
              type="button"
              disabled={busy}
              onClick={() => void handleGoogleRedirectSignIn()}
              className="w-full text-center text-[11px] font-medium text-[#0B57D0] hover:underline disabled:opacity-50 md:hidden"
            >
              Problem z oknem na telefonie? Zaloguj w tej karcie
            </button>

            {resetSentMsg && (
              <div className="flex items-start gap-2 rounded-xl border border-[#CEEAD6] bg-[#E6F4EA] p-3 text-xs text-[#137333]">
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[#188038]" />
                <span>{resetSentMsg}</span>
              </div>
            )}

            {errorInfo && (
              <div className="rounded-xl border border-[#F4C7C3] bg-[#FCE8E6] p-3.5 text-xs text-[#B3261E]">
                <div className="flex items-start gap-2">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#D93025]" />
                  <div className="min-w-0 flex-1 space-y-2">
                    <p className="font-medium">{errorInfo.message}</p>

                    {(errorInfo.code === 'auth/popup-blocked' ||
                      errorInfo.code === 'auth/popup-closed-by-user' ||
                      errorInfo.code === 'auth/cancelled-popup-request' ||
                      errorInfo.code === 'auth/operation-not-supported-in-this-environment' ||
                      errorInfo.code === 'auth/internal-error') && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleGoogleRedirectSignIn()}
                        className="inline-flex items-center justify-center rounded-full bg-[#0B57D0] px-3.5 py-1.5 text-[11px] font-medium text-white hover:bg-[#0842A0] disabled:opacity-60"
                      >
                        Zaloguj w tej karcie (tryb mobilny)
                      </button>
                    )}

                    {errorInfo.code === 'auth/unauthorized-domain' && currentHostname && (
                      <div className="rounded-lg border border-[#F4C7C3] bg-white p-2.5 text-[11px] text-[#444746]">
                        <p>
                          Dodaj tę domenę w{' '}
                          <span className="font-medium text-[#1F1F1F]">
                            Firebase Console → Authentication → Settings → Authorized domains
                          </span>
                          :
                        </p>
                        <div className="mt-1.5 flex items-center justify-between gap-2">
                          <code className="truncate font-mono text-[#0B57D0]">{currentHostname}</code>
                          <button
                            type="button"
                            onClick={() => void handleCopyHostname()}
                            className="inline-flex items-center gap-1 rounded-full border border-[#C4C7C5] bg-[#F8FAFD] px-2.5 py-0.5 text-[11px] text-[#1F1F1F] hover:bg-[#E9EEF6] shrink-0"
                          >
                            {copiedDomain ? (
                              <>
                                <Check className="h-3 w-3 text-[#188038]" />
                                Skopiowano
                              </>
                            ) : (
                              <>
                                <Copy className="h-3 w-3" />
                                Kopiuj
                              </>
                            )}
                          </button>
                        </div>
                      </div>
                    )}

                    {errorInfo.code === 'auth/operation-not-allowed' && (
                      <p className="text-[11px] text-[#444746]">
                        Włącz <strong className="text-[#1F1F1F]">E-mail i hasło</strong> oraz{' '}
                        <strong className="text-[#1F1F1F]">Google</strong> w{' '}
                        <span className="font-mono text-[#1F1F1F]">
                          Firebase Console → Authentication → Sign-in method
                        </span>
                        .
                      </p>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        <div className="mt-5 border-t border-[#E1E3E1] pt-4 text-center">
          <button
            type="button"
            onClick={() => {
              if (onOpenFileShare) {
                onOpenFileShare();
              } else if (typeof window !== 'undefined') {
                window.location.href = '/fileshare';
              }
            }}
            className="inline-flex items-center justify-center gap-2 rounded-full border border-[#C2E7FF] bg-[#EDF2FA] px-4 py-2 text-xs font-medium text-[#0B57D0] transition-colors hover:bg-[#D3E3FD]"
          >
            <Radio className="h-3.5 w-3.5" />
            Otwórz FileShare (wysyłanie po sieci)
          </button>
        </div>
      </div>
    </div>
  );
}
