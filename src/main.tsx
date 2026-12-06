import { Component, type ErrorInfo, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App.tsx';
import './index.css';
import {
  clearErrorResetMarker,
  getLastErrorResetReason,
  resetSiteCookiesAndRecover,
  wasRecentlyResetByError,
} from './utils/cookieRecovery';

registerSW({ immediate: true });

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
  reloading: boolean;
}

class AppErrorBoundary extends Component<{ children: ReactNode }, ErrorBoundaryState> {
  state: ErrorBoundaryState = {
    hasError: false,
    errorMessage: getLastErrorResetReason() || '',
    reloading: false,
  };

  static getDerivedStateFromError(error: Error): Partial<ErrorBoundaryState> {
    return {
      hasError: true,
      errorMessage: error?.message || 'Wystąpił nieoczekiwany błąd aplikacji.',
    };
  }

  componentDidCatch(error: Error, _info: ErrorInfo) {
    const msg = error?.message || 'Wystąpił nieoczekiwany błąd renderowania.';
    const isChunkError =
      /chunkloaderror|loading chunk|failed to fetch dynamically imported module|unexpected token '<'/i.test(
        msg
      );
    this.setState({ reloading: false, errorMessage: msg });
    if (isChunkError && !wasRecentlyResetByError()) {
      this.setState({ reloading: true });
      void resetSiteCookiesAndRecover(msg, {
        autoReload: true,
        clearServiceWorker: true,
        preserveAuthState: true,
      });
    }
  }

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div className="flex min-h-[100dvh] items-center justify-center bg-[#F8FAFD] p-4 text-[#1F1F1F]">
        <div className="w-full max-w-md rounded-2xl border border-[#E1E3E1] bg-white p-6 text-center shadow-xl">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-[#FCE8E6] text-[#D93025]">
            <svg
              className="h-6 w-6"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={2}
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M12 9v3.75m0 3.75h.008v.008H12v-.008zm9.303 3.376c.866 1.5-.217 3.374-1.948 3.374H4.645c-1.73 0-2.813-1.874-1.948-3.374l7.355-12.742c.866-1.5 3.03-1.5 3.896 0l7.355 12.742z"
              />
            </svg>
          </div>

          <h1 className="mt-4 text-[17px] font-semibold text-[#1F1F1F]">
            {this.state.reloading
              ? 'Odświeżanie zasobów aplikacji...'
              : 'Wykryto błąd aplikacji'}
          </h1>

          <p className="mt-2 text-xs leading-relaxed text-[#444746]">
            {this.state.reloading
              ? 'Wykryto nieaktualne pliki strony. Trwa ponowne ładowanie bez wylogowywania.'
              : 'Wystąpił problem podczas renderowania widoku. Odśwież stronę lub zresetuj pamięć sesji.'}
          </p>

          {this.state.errorMessage && (
            <p className="mt-3 rounded-xl border border-[#F4C7C3] bg-[#FCE8E6]/60 px-3 py-2 text-[11px] text-[#B3261E] break-words">
              {this.state.errorMessage}
            </p>
          )}

          <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="rounded-full bg-[#0B57D0] px-5 py-2 text-xs font-medium text-white transition-colors hover:bg-[#0842A0]"
            >
              Odśwież stronę
            </button>
            <button
              type="button"
              onClick={() => {
                clearErrorResetMarker();
                void resetSiteCookiesAndRecover(this.state.errorMessage, {
                  autoReload: true,
                  clearServiceWorker: true,
                });
              }}
              className="rounded-full border border-[#C4C7C5] bg-white px-4 py-2 text-xs font-medium text-[#444746] transition-colors hover:bg-[#F0F4F9]"
            >
              Resetuj sesję i odśwież
            </button>
          </div>
        </div>
      </div>
    );
  }
}

const rootEl = document.getElementById('root');

if (typeof window !== 'undefined') {
  const handleFatalRecovery = (reason: string) => {
    const isEmptyRoot = !rootEl || rootEl.childElementCount === 0 || !rootEl.textContent?.trim();
    const isChunkError =
      /chunkloaderror|loading chunk|failed to fetch dynamically imported module/i.test(reason);
    if (isEmptyRoot && isChunkError) {
      void resetSiteCookiesAndRecover(reason, {
        autoReload: true,
        clearServiceWorker: true,
        preserveAuthState: true,
      });
    }
  };

  window.addEventListener('error', (event) => {
    const msg =
      event?.error instanceof Error
        ? event.error.message
        : typeof event?.message === 'string'
        ? event.message
        : '';
    if (msg) {
      handleFatalRecovery(msg);
    }
  });

  window.addEventListener('unhandledrejection', (event) => {
    const reason = event?.reason;
    const msg =
      reason instanceof Error
        ? reason.message
        : typeof reason === 'string'
        ? reason
        : '';
    if (msg) {
      handleFatalRecovery(msg);
    }
  });

  // White-screen watchdog: only if #root genuinely stays empty after 12s, recover caches safely
  window.setTimeout(() => {
    const isBlankScreen =
      !rootEl || (rootEl.childElementCount === 0 && !(rootEl.textContent || '').trim());
    if (isBlankScreen) {
      void resetSiteCookiesAndRecover('Wykryto pusty ekran aplikacji.', {
        autoReload: true,
        clearServiceWorker: true,
        preserveAuthState: true,
      });
    }
  }, 12000);
}

if (rootEl) {
  createRoot(rootEl).render(
    <AppErrorBoundary>
      <App />
    </AppErrorBoundary>
  );
}
