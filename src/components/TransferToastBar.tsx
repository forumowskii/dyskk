import { useState } from 'react';
import {
  AlertCircle,
  ArrowRightLeft,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  ExternalLink,
  Info,
  Loader2,
  UploadCloud,
  X,
} from 'lucide-react';
import type { ToastMessage, TransferProgressItem } from '../types/drive';
import { extractDriveConsoleUrl, isDriveApiDisabledError } from './DriveApiHelpBanner';

interface TransferToastBarProps {
  transfers: TransferProgressItem[];
  toasts: ToastMessage[];
  onDismissToast: (id: string) => void;
  onDismissTransfer: (id: string) => void;
}

export function TransferToastBar({
  transfers,
  toasts,
  onDismissToast,
  onDismissTransfer,
}: TransferToastBarProps) {
  const [collapsed, setCollapsed] = useState(false);

  if (transfers.length === 0 && toasts.length === 0) {
    return null;
  }

  return (
    <div
      className="fixed left-4 right-4 bottom-[max(1rem,env(safe-area-inset-bottom))] z-50 flex flex-col gap-2.5 sm:left-auto sm:right-4 sm:w-96"
      aria-live="polite"
    >
      {transfers.length > 0 && (
        <div className="overflow-hidden rounded-2xl border border-[#DADCE0] bg-white shadow-[0_6px_24px_rgba(60,64,67,0.24)]">
          {/* Google Drive-style dark floating header */}
          <div className="flex items-center justify-between gap-2 bg-[#323639] px-4 py-2.5 text-white">
            <span className="truncate text-xs font-medium">
              {transfers[0].status === 'error'
                ? 'Błąd operacji'
                : transfers[0].mode === 'upload'
                ? `Wysyłanie: ${transfers[0].fileName}`
                : transfers[0].mode === 'move'
                ? `Przenoszenie: ${transfers[0].fileName}`
                : transfers[0].mode === 'download'
                ? transfers[0].message?.toLowerCase().includes('pakowanie')
                  ? `Pakowanie: ${transfers[0].fileName}`
                  : `Pobieranie: ${transfers[0].fileName}`
                : `Kopiowanie: ${transfers[0].fileName}`}
            </span>
            <button
              type="button"
              onClick={() => setCollapsed((c) => !c)}
              className="rounded-full p-1 text-slate-200 transition-colors hover:bg-white/15"
              aria-label={collapsed ? 'Rozwiń panel postępu' : 'Zwiń panel postępu'}
            >
              {collapsed ? (
                <ChevronUp className="h-3.5 w-3.5" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5" />
              )}
            </button>
          </div>

          {!collapsed && (
            <div className="divide-y divide-[#F0F4F9]">
              {transfers.map((item) => {
                const isActive = item.status === 'active';
                const isError = item.status === 'error';
                const verb =
                  item.mode === 'upload'
                    ? `Cel: ${item.targetLabel}`
                    : item.mode === 'move'
                    ? `Przenoszenie → ${item.targetLabel}`
                    : item.mode === 'download'
                    ? item.targetLabel
                    : `Kopiowanie → ${item.targetLabel}`;

                return (
                  <div key={item.id} className="p-3.5">
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex min-w-0 items-center gap-2.5">
                        {isActive ? (
                          <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[#0B57D0]" />
                        ) : isError ? (
                          <AlertCircle className="h-4 w-4 shrink-0 text-[#D93025]" />
                        ) : item.mode === 'upload' ? (
                          <UploadCloud className="h-4 w-4 shrink-0 text-[#188038]" />
                        ) : item.mode === 'download' ? (
                          <Download className="h-4 w-4 shrink-0 text-[#188038]" />
                        ) : (
                          <ArrowRightLeft className="h-4 w-4 shrink-0 text-[#188038]" />
                        )}
                        <div className="min-w-0">
                          <p className="truncate text-xs font-semibold text-[#1F1F1F]">
                            {item.fileName}
                          </p>
                          <p className="truncate text-xs text-[#444746]">
                            {item.message || verb}
                            {isActive && item.progress >= 0 && (
                              <span className="ml-1.5 font-mono tabular-nums font-medium text-[#0B57D0]">
                                {item.progress}%
                              </span>
                            )}
                          </p>
                        </div>
                      </div>
                      {!isActive && (
                        <button
                          type="button"
                          onClick={() => onDismissTransfer(item.id)}
                          className="rounded-full p-1 text-[#444746] transition-colors hover:bg-[#F0F4F9]"
                          aria-label="Zamknij pasek transferu"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>

                    {isActive && (
                      <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-[#E1E3E1]">
                        {item.progress >= 0 ? (
                          <div
                            className="h-full bg-[#0B57D0] transition-[width] duration-150"
                            style={{ width: `${Math.min(100, Math.max(4, item.progress))}%` }}
                          />
                        ) : (
                          <div className="h-full w-1/2 animate-pulse rounded-full bg-[#0B57D0]" />
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {toasts.map((toast) => (
        <div
          key={toast.id}
          className={`flex items-start justify-between gap-3 rounded-2xl border p-3.5 shadow-[0_4px_16px_rgba(60,64,67,0.2)] ${
            toast.type === 'error'
              ? 'border-[#F4C7C3] bg-[#FCE8E6]'
              : toast.type === 'success'
              ? 'border-[#CEEAD6] bg-[#E6F4EA]'
              : 'border-[#E1E3E1] bg-white'
          }`}
        >
          <div className="flex min-w-0 items-start gap-2.5">
            {toast.type === 'error' ? (
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#D93025]" />
            ) : toast.type === 'success' ? (
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[#188038]" />
            ) : (
              <Info className="mt-0.5 h-4 w-4 shrink-0 text-[#0B57D0]" />
            )}
            <div className="min-w-0">
              <p className="text-xs font-semibold text-[#1F1F1F]">{toast.title}</p>
              {toast.description && (
                <p className="mt-0.5 break-words text-xs text-[#444746]">{toast.description}</p>
              )}
              {toast.type === 'error' && isDriveApiDisabledError(toast.description) && (
                <a
                  href={extractDriveConsoleUrl(toast.description)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mt-2 inline-flex items-center gap-1.5 rounded-full bg-[#0B57D0] px-3 py-1 text-[11px] font-medium text-white hover:bg-[#0842A0]"
                >
                  <ExternalLink className="h-3 w-3" />
                  Włącz Google Drive API
                </a>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={() => onDismissToast(toast.id)}
            className="rounded-full p-1 text-[#444746] transition-colors hover:bg-black/5"
            aria-label="Zamknij powiadomienie"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      ))}
    </div>
  );
}
