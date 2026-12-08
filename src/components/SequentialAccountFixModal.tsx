import { ArrowRightLeft, CheckCircle2, HardDrive, Loader2, LogIn, Sparkles, X } from 'lucide-react';

export interface SequentialAccountStep {
  key: string;
  accountId?: string;
  label: string;
  email: string;
  roleLabel: string;
  connected: boolean;
}

export interface ReconcileProgressState {
  phase: 'idle' | 'scanning' | 'moving' | 'done' | 'error';
  scannedFolders: number;
  foundCount: number;
  movedCount: number;
  failedCount: number;
  skippedCount: number;
  currentLabel?: string;
  missingEmails: string[];
  message?: string;
}

interface SequentialAccountFixModalProps {
  steps: SequentialAccountStep[];
  visibleMisownedCount: number;
  connectingKey: string | null;
  connectError: string | null;
  autoRunAfterLogin: boolean;
  onToggleAutoRun: (next: boolean) => void;
  reconcileState: ReconcileProgressState;
  onLoginStep: (step: SequentialAccountStep) => void;
  onRunReconcile: () => void;
  onClose: () => void;
}

export function SequentialAccountFixModal({
  steps,
  visibleMisownedCount,
  connectingKey,
  connectError,
  autoRunAfterLogin,
  onToggleAutoRun,
  reconcileState,
  onLoginStep,
  onRunReconcile,
  onClose,
}: SequentialAccountFixModalProps) {
  const isBusy =
    Boolean(connectingKey) ||
    reconcileState.phase === 'scanning' ||
    reconcileState.phase === 'moving';

  const pendingSteps = steps.filter((s) => !s.connected);
  const nextStep = pendingSteps[0] || null;
  const connectedCount = steps.length - pendingSteps.length;

  return (
    <div
      className="fixed inset-0 z-[60] flex items-end justify-center bg-black/45 p-0 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] backdrop-blur-xs sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Zaloguj użyte konta i uporządkuj pliki"
    >
      <div className="flex max-h-[90vh] w-full max-w-lg flex-col overflow-hidden rounded-t-2xl border border-[#E1E3E1] bg-white shadow-2xl sm:rounded-2xl">
        <div className="flex items-center justify-between border-b border-[#E1E3E1] px-5 py-4">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#E8F0FE] text-[#0B57D0]">
              <ArrowRightLeft className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <h3 className="truncate text-[15px] font-semibold text-[#1F1F1F]">
                Połącz konta i przerzuć pliki na właściwe dyski
              </h3>
              <p className="text-[11px] text-[#5F6368]">
                Połączono {connectedCount} z {steps.length} użytych kont
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={isBusy}
            onClick={onClose}
            aria-label="Zamknij okno"
            className="rounded-full p-1.5 text-[#444746] hover:bg-[#F0F4F9] disabled:opacity-40"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-5">
          <p className="text-xs leading-relaxed text-[#444746]">
            Zaloguj po kolei konta użyte w folderach. Po połączeniu wszystkich kont aplikacja może
            automatycznie przeskanować foldery i przerzucić pliki zapisane na złym koncie (np. w
            pamięci głównego konta) na właściwe konto w tej samej ścieżce folderów.
          </p>

          {visibleMisownedCount > 0 && (
            <div className="rounded-xl border border-[#F6E2A5] bg-[#FEF7E0] px-3.5 py-2.5 text-xs text-[#795500]">
              W bieżącym widoku wykryto{' '}
              <strong className="font-semibold">{visibleMisownedCount}</strong>{' '}
              {visibleMisownedCount === 1
                ? 'plik zapisany na koncie innym niż docelowe'
                : 'pliki/plików zapisanych na koncie innym niż docelowe'}
              .
            </div>
          )}

          {connectError && (
            <div className="rounded-xl border border-[#F4C7C3] bg-[#FCE8E6] px-3.5 py-2.5 text-xs text-[#B3261E]">
              {connectError}
            </div>
          )}

          <div className="space-y-2">
            {steps.map((step, idx) => {
              const isConnectingThis = connectingKey === step.key;
              const isNext = nextStep?.key === step.key;
              return (
                <div
                  key={step.key}
                  className={`flex flex-wrap items-center justify-between gap-2.5 rounded-xl border px-3.5 py-2.5 transition-colors ${
                    step.connected
                      ? 'border-[#CEEAD6] bg-[#F4FBF6]'
                      : isNext
                      ? 'border-[#A8C7FA] bg-[#EDF2FA]'
                      : 'border-[#E1E3E1] bg-white'
                  }`}
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span
                      className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold ${
                        step.connected
                          ? 'bg-[#188038] text-white'
                          : isNext
                          ? 'bg-[#0B57D0] text-white'
                          : 'bg-[#F0F4F9] text-[#444746]'
                      }`}
                    >
                      {step.connected ? '✓' : idx + 1}
                    </span>
                    <div className="min-w-0">
                      <p className="truncate text-[13px] font-medium text-[#1F1F1F]">
                        {step.email || step.label}
                      </p>
                      <p className="truncate text-[11px] text-[#5F6368]">
                        {step.label && step.email ? `${step.label} · ` : ''}
                        {step.roleLabel}
                      </p>
                    </div>
                  </div>

                  {step.connected ? (
                    <span className="inline-flex items-center gap-1 rounded-full bg-white px-2.5 py-1 text-[11px] font-medium text-[#137333] ring-1 ring-[#CEEAD6]">
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      Połączono
                    </span>
                  ) : (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => onLoginStep(step)}
                      className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full px-3.5 text-xs font-medium transition-colors disabled:opacity-50 ${
                        isNext
                          ? 'bg-[#0B57D0] text-white hover:bg-[#0842A0]'
                          : 'border border-[#C4C7C5] bg-white text-[#1F1F1F] hover:bg-[#F0F4F9]'
                      }`}
                    >
                      {isConnectingThis ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <LogIn className="h-3.5 w-3.5" />
                      )}
                      <span>
                        {isConnectingThis
                          ? 'Logowanie...'
                          : step.email
                          ? `Zaloguj ${idx + 1}: ${step.email}`
                          : `Zaloguj konto #${idx + 1}`}
                      </span>
                    </button>
                  )}
                </div>
              );
            })}
          </div>

          <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-[#E1E3E1] bg-[#F8FAFD] px-3.5 py-2.5 text-xs text-[#1F1F1F]">
            <input
              type="checkbox"
              checked={autoRunAfterLogin}
              disabled={isBusy}
              onChange={(e) => onToggleAutoRun(e.target.checked)}
              className="mt-0.5 h-4 w-4 rounded border-[#C4C7C5] text-[#0B57D0] focus:ring-[#0B57D0]"
            />
            <span>
              Po zalogowaniu ostatniego brakującego konta automatycznie przerzuć pliki ze złego
              konta na właściwe (w tej samej ścieżce folderów).
            </span>
          </label>

          {reconcileState.phase !== 'idle' && (
            <div
              className={`rounded-xl border p-3.5 text-xs ${
                reconcileState.phase === 'error'
                  ? 'border-[#F4C7C3] bg-[#FCE8E6] text-[#B3261E]'
                  : reconcileState.phase === 'done'
                  ? 'border-[#CEEAD6] bg-[#F4FBF6] text-[#137333]'
                  : 'border-[#C2E7FF] bg-[#EDF2FA] text-[#001D35]'
              }`}
            >
              <div className="flex items-center gap-2 font-medium">
                {(reconcileState.phase === 'scanning' || reconcileState.phase === 'moving') && (
                  <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[#0B57D0]" />
                )}
                <span>
                  {reconcileState.phase === 'scanning'
                    ? `Skanowanie folderów (${reconcileState.scannedFolders})...`
                    : reconcileState.phase === 'moving'
                    ? `Przenoszenie na właściwe konta (${reconcileState.movedCount} / ${reconcileState.foundCount})...`
                    : reconcileState.message || 'Zakończono porządkowanie kont.'}
                </span>
              </div>
              {reconcileState.currentLabel &&
                (reconcileState.phase === 'scanning' || reconcileState.phase === 'moving') && (
                  <p className="mt-1 truncate text-[11px] opacity-85">
                    {reconcileState.currentLabel}
                  </p>
                )}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#E1E3E1] bg-[#F8FAFD] px-5 py-3.5">
          <button
            type="button"
            disabled={isBusy}
            onClick={onClose}
            className="rounded-full px-4 py-2 text-xs font-medium text-[#444746] hover:bg-[#E9EEF6] disabled:opacity-40"
          >
            Zamknij
          </button>

          <div className="flex flex-wrap items-center gap-2">
            {nextStep ? (
              <button
                type="button"
                disabled={isBusy}
                onClick={() => onLoginStep(nextStep)}
                className="inline-flex items-center gap-1.5 rounded-full bg-[#0B57D0] px-4 py-2 text-xs font-medium text-white hover:bg-[#0842A0] disabled:opacity-50"
              >
                {connectingKey === nextStep.key ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <HardDrive className="h-3.5 w-3.5" />
                )}
                <span>
                  {nextStep.email
                    ? `Zaloguj teraz: ${nextStep.email}`
                    : `Zaloguj kolejne (${nextStep.label})`}
                </span>
              </button>
            ) : null}

            <button
              type="button"
              disabled={isBusy || connectedCount === 0}
              onClick={onRunReconcile}
              className={`inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-xs font-medium transition-colors disabled:opacity-50 ${
                nextStep
                  ? 'border border-[#C4C7C5] bg-white text-[#1F1F1F] hover:bg-[#F0F4F9]'
                  : 'bg-[#0B57D0] text-white hover:bg-[#0842A0]'
              }`}
            >
              <Sparkles className="h-3.5 w-3.5" />
              <span>Przerzuć pliki na właściwe konta</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
