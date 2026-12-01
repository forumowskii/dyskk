import { useState } from 'react';
import { Download, Share, Smartphone, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';

interface PWAInstallButtonProps {
  compact?: boolean;
}

export function PWAInstallButton({ compact = false }: PWAInstallButtonProps) {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled) {
    return null;
  }

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={() => void install()}
        title="Zainstaluj aplikację na urządzeniu"
        className={
          compact
            ? 'inline-flex h-9 items-center gap-1.5 rounded-full bg-[#C2E7FF] px-3 text-xs font-medium text-[#001D35] transition-colors hover:bg-[#B3DFFC] shrink-0'
            : 'inline-flex w-full items-center justify-center gap-2 rounded-full bg-[#C2E7FF] px-4 py-2 text-xs font-medium text-[#001D35] transition-colors hover:bg-[#B3DFFC]'
        }
      >
        <Download className="h-3.5 w-3.5 shrink-0" />
        <span className={compact ? 'hidden sm:inline' : ''}>Zainstaluj</span>
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          title="Dodaj do ekranu początkowego iPhone"
          className={
            compact
              ? 'inline-flex h-9 items-center gap-1.5 rounded-full border border-[#C4C7C5] bg-white px-2.5 text-xs font-medium text-[#1F1F1F] transition-colors hover:bg-[#E9EEF6] shrink-0'
              : 'inline-flex w-full items-center justify-center gap-2 rounded-full border border-[#C4C7C5] bg-white px-4 py-2 text-xs font-medium text-[#1F1F1F] transition-colors hover:bg-[#E9EEF6]'
          }
        >
          <Smartphone className="h-3.5 w-3.5 shrink-0 text-[#0B57D0]" />
          <span>{compact ? 'Aplikacja' : 'Dodaj na iPhone'}</span>
        </button>

        {showIOSGuide && (
          <div
            className="fixed inset-0 z-[70] flex items-end justify-center bg-black/50 p-4 pb-[max(1rem,env(safe-area-inset-bottom))] sm:items-center"
            onClick={() => setShowIOSGuide(false)}
          >
            <div
              className="w-full max-w-sm rounded-2xl border border-[#E1E3E1] bg-white p-5 shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between">
                <h3 className="text-[15px] font-semibold text-[#1F1F1F]">
                  Zainstaluj na iPhone / iPad
                </h3>
                <button
                  type="button"
                  onClick={() => setShowIOSGuide(false)}
                  aria-label="Zamknij instrukcję"
                  className="rounded-full p-1.5 text-[#444746] hover:bg-[#F0F4F9]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <ol className="mt-3 space-y-2.5 text-xs leading-relaxed text-[#444746]">
                <li className="flex items-start gap-2.5">
                  <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#C2E7FF] font-semibold text-[#001D35]">
                    1
                  </span>
                  <span>
                    Stuknij ikonę <strong className="text-[#1F1F1F]">Udostępnij</strong>{' '}
                    <Share className="inline h-3.5 w-3.5 text-[#0B57D0]" /> na dolnym pasku Safari.
                  </span>
                </li>
                <li className="flex items-start gap-2.5">
                  <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#C2E7FF] font-semibold text-[#001D35]">
                    2
                  </span>
                  <span>
                    Przewiń listę i wybierz{' '}
                    <strong className="text-[#1F1F1F]">„Dodaj do ekranu początkowego”</strong>.
                  </span>
                </li>
              </ol>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="mt-4 w-full rounded-full bg-[#0B57D0] py-2.5 text-xs font-medium text-white hover:bg-[#0842A0]"
              >
                Rozumiem
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
}
