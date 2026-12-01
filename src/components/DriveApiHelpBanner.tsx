import { AlertCircle, ExternalLink, RefreshCw } from 'lucide-react';

export const DEFAULT_DRIVE_CONSOLE_URL =
  'https://console.developers.google.com/apis/api/drive.googleapis.com/overview?project=707910673363';

export function isDriveApiDisabledError(message?: string | null): boolean {
  if (!message) return false;
  const lower = message.toLowerCase();
  return (
    lower.includes('drive.googleapis.com') ||
    lower.includes('has not been used in project') ||
    lower.includes('google drive api nie jest jeszcze włączone') ||
    lower.includes('console.developers.google.com/apis/api/drive.googleapis.com')
  );
}

export function extractDriveConsoleUrl(message?: string | null): string {
  if (!message) return DEFAULT_DRIVE_CONSOLE_URL;
  const match = message.match(
    /https:\/\/console\.(?:developers|cloud)\.google\.com\/[^\s)'"]+/i
  );
  return match?.[0] || DEFAULT_DRIVE_CONSOLE_URL;
}

interface DriveApiHelpBannerProps {
  message: string;
  onRetry?: () => void;
  retryLabel?: string;
  compact?: boolean;
}

export function DriveApiHelpBanner({
  message,
  onRetry,
  retryLabel = 'Spróbuj ponownie',
  compact = false,
}: DriveApiHelpBannerProps) {
  if (!isDriveApiDisabledError(message)) {
    return null;
  }

  const consoleUrl = extractDriveConsoleUrl(message);

  if (compact) {
    return (
      <div className="mt-2 rounded-xl border border-[#F4C7C3] bg-[#FCE8E6] p-3 text-left text-xs text-[#B3261E]">
        <div className="flex items-start gap-2">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#D93025]" />
          <div className="min-w-0 flex-1 space-y-2">
            <p className="font-semibold text-[#8C1D18]">
              Google Drive API jest wyłączone w projekcie Google Cloud (dysk-googl).
            </p>
            <p className="text-[11px] leading-relaxed text-[#5F6368]">
              Otwórz poniższy link jako właściciel projektu, kliknij{' '}
              <strong className="text-[#1F1F1F]">Włącz (Enable)</strong>, odczekaj ok. 1 minutę i
              ponów próbę.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <a
                href={consoleUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 rounded-full bg-[#0B57D0] px-3 py-1.5 text-[11px] font-medium text-white transition-colors hover:bg-[#0842A0]"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                Włącz Google Drive API w Google Cloud
              </a>
              {onRetry && (
                <button
                  type="button"
                  onClick={onRetry}
                  className="inline-flex items-center gap-1.5 rounded-full border border-[#747775] bg-white px-3 py-1.5 text-[11px] font-medium text-[#1F1F1F] hover:bg-[#F0F4F9]"
                >
                  <RefreshCw className="h-3 w-3" />
                  {retryLabel}
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-lg rounded-2xl border border-[#F4C7C3] bg-[#FCE8E6] p-5 text-left shadow-xs">
      <div className="flex items-start gap-3">
        <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-[#D93025]" />
        <div className="min-w-0 flex-1 space-y-2.5">
          <h3 className="text-sm font-semibold text-[#8C1D18]">
            Włącz Google Drive API w projekcie dysk-googl (707910673363)
          </h3>
          <p className="text-xs leading-relaxed text-[#444746]">
            Logowanie Google działa już poprawnie, ale w projekcie Google Cloud{' '}
            <code className="rounded bg-white px-1.5 py-0.5 font-mono text-[11px] text-[#1F1F1F]">
              dysk-googl
            </code>{' '}
            nie włączono jeszcze interfejsu <strong className="text-[#1F1F1F]">Google Drive API</strong>.
          </p>
          <ol className="list-decimal space-y-1 pl-4 text-xs text-[#444746]">
            <li>Kliknij przycisk poniżej, aby otworzyć Google Cloud Console.</li>
            <li>
              Kliknij <strong className="text-[#1F1F1F]">Włącz (Enable)</strong> przy Google Drive
              API.
            </li>
            <li>Odczekaj ok. 1 minutę na aktywację i kliknij „{retryLabel}”.</li>
          </ol>
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <a
              href={consoleUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-2 rounded-full bg-[#0B57D0] px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-[#0842A0]"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              Włącz Google Drive API w Google Cloud
            </a>
            {onRetry && (
              <button
                type="button"
                onClick={onRetry}
                className="inline-flex items-center gap-1.5 rounded-full border border-[#747775] bg-white px-4 py-2 text-xs font-medium text-[#1F1F1F] transition-colors hover:bg-[#F0F4F9]"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                {retryLabel}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
