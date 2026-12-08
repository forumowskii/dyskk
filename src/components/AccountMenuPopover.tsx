import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, LogOut, Plus, Users, X } from 'lucide-react';
import {
  getAllConnectedDriveOAuthTokens,
  subscribeDriveOAuthTokens,
  type AuthUserSummary,
} from '../firebase';
import type { AccountStorageInfo, DriveAccountConfig } from '../types/drive';

const GIB = 1024 * 1024 * 1024;

interface AccountMenuPopoverProps {
  authUser: AuthUserSummary;
  accounts: DriveAccountConfig[];
  storageMap: Record<string, AccountStorageInfo>;
  pendingRequestsCount?: number;
  onOpenSetup: () => void;
  onOpenAddAccount?: () => void;
  onOpenStorage: () => void;
  onSelectAccount: (accountId: string) => void;
  onLogout: () => void;
}

function formatLimitGb(bytes: number): string {
  const gb = bytes / GIB;
  if (gb >= 1024) {
    const tb = gb / 1024;
    return `${Number.isInteger(tb) ? tb : tb.toFixed(1)} TB`;
  }
  const rounded = Math.round(gb * 10) / 10;
  return `${Number.isInteger(rounded) ? rounded : rounded.toFixed(1)} GB`;
}

function MulticolorCloudIcon() {
  return (
    <svg className="h-5 w-5 shrink-0" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M6.5 19h11a4.5 4.5 0 0 0 .9-8.91A6.5 6.5 0 0 0 5.6 10.4 4 4 0 0 0 6.5 19Z"
        stroke="#4285F4"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M6.5 19h5.5"
        stroke="#34A853"
        strokeWidth="2"
        strokeLinecap="round"
      />
      <path
        d="M12 19h5.5a4.5 4.5 0 0 0 3.63-1.84"
        stroke="#FBBC05"
        strokeWidth="2"
        strokeLinecap="round"
      />
      <path
        d="M5.6 10.4A6.5 6.5 0 0 1 12 5.5c1.73 0 3.3.68 4.46 1.78"
        stroke="#EA4335"
        strokeWidth="2"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function AccountMenuPopover({
  authUser,
  accounts,
  storageMap,
  pendingRequestsCount = 0,
  onOpenSetup,
  onOpenAddAccount,
  onOpenStorage,
  onSelectAccount,
  onLogout,
}: AccountMenuPopoverProps) {
  const [open, setOpen] = useState(false);
  const [accountsExpanded, setAccountsExpanded] = useState(true);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  const userInitial = (authUser.displayName || authUser.email || 'U')
    .trim()
    .charAt(0)
    .toUpperCase();

  const displayName =
    authUser.displayName?.trim() || authUser.email?.split('@')[0] || 'Użytkownik';

  const [oauthVersion, setOAuthVersion] = useState(0);

  useEffect(() => {
    return subscribeDriveOAuthTokens(() => {
      setOAuthVersion((v) => v + 1);
    });
  }, []);

  const secondaryAccounts = useMemo(() => {
    const primaryEmail = (authUser.email || '').trim().toLowerCase();
    const seenEmails = new Set<string>();
    const list: {
      id: string;
      linkedAccountId: string | null;
      label: string;
      email: string;
      initial: string;
      color: string;
    }[] = [];

    const palette = ['#A53816', '#0B57D0', '#137333', '#8430CE', '#B06000'];
    const oauthTokens = getAllConnectedDriveOAuthTokens();
    for (const tok of oauthTokens) {
      const email = (tok.email || '').trim();
      const emailLower = email.toLowerCase();
      if (!emailLower || emailLower === primaryEmail || seenEmails.has(emailLower)) {
        continue;
      }
      seenEmails.add(emailLower);
      const matchedConfig = accounts.find(
        (acc) => acc.folderId?.trim() && acc.email.trim().toLowerCase() === emailLower
      );
      const label = tok.displayName?.trim() || email.split('@')[0] || 'Konto Google';
      list.push({
        id: `oauth:${emailLower}`,
        linkedAccountId: matchedConfig?.id || null,
        label,
        email,
        initial: label.charAt(0).toUpperCase() || 'K',
        color: palette[list.length % palette.length],
      });
    }
    return list;
  }, [accounts, authUser.email, oauthVersion]);

  const storageTotals = useMemo(() => {
    let used = 0;
    let limit = 0;
    for (const acc of accounts) {
      if (!acc.folderId?.trim()) continue;
      const info = storageMap[acc.id];
      limit += info?.limitBytes ?? Math.round((acc.quotaLimitGb || 15) * GIB);
      used += info?.usedBytes ?? Math.round((acc.extraUsedGb || 0) * GIB);
    }
    const pct = limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : 0;
    return { used, limit, pct };
  }, [accounts, storageMap]);

  return (
    <div ref={containerRef} className="relative shrink-0">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        title={authUser.email || displayName}
        aria-label="Konto Google"
        aria-expanded={open}
        className={`flex h-9 w-9 sm:h-10 sm:w-10 items-center justify-center rounded-full p-0.5 transition-all ${
          open
            ? 'bg-[#C2E7FF] ring-2 ring-[#C2E7FF]'
            : 'hover:bg-[#E9EEF6]'
        }`}
      >
        {authUser.photoURL ? (
          <img
            src={authUser.photoURL}
            alt={displayName}
            referrerPolicy="no-referrer"
            className="h-8 w-8 rounded-full object-cover"
          />
        ) : (
          <span className="flex h-8 w-8 items-center justify-center rounded-full bg-[#0B57D0] text-[13px] font-semibold text-white">
            {userInitial}
          </span>
        )}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Panel konta"
          className="fixed right-3 top-[max(3.75rem,calc(env(safe-area-inset-top)+3.5rem))] z-50 w-[calc(100vw-1.5rem)] max-w-[360px] rounded-[28px] border border-[#D3DCE6] bg-[#E9EEF6] p-3 text-[#1F1F1F] shadow-[0_4px_24px_rgba(60,64,67,0.28)] sm:absolute sm:right-0 sm:top-full sm:mt-2"
        >
          {/* Top close button row */}
          <div className="mb-1.5 flex items-center justify-end">
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Zamknij panel konta"
              className="flex h-8 w-8 items-center justify-center rounded-full text-[#444746] transition-colors hover:bg-black/5"
            >
              <X className="h-5 w-5" />
            </button>
          </div>

          {/* Grouped White Stack */}
          <div className="space-y-[2px] overflow-hidden rounded-[24px]">
            {/* Primary signed-in account */}
            <div className="flex items-center gap-3.5 bg-white px-4 py-3.5">
              {authUser.photoURL ? (
                <img
                  src={authUser.photoURL}
                  alt={displayName}
                  referrerPolicy="no-referrer"
                  className="h-12 w-12 shrink-0 rounded-full object-cover"
                />
              ) : (
                <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-[#0B57D0] text-[18px] font-semibold text-white">
                  {userInitial}
                </span>
              )}

              <div className="min-w-0 flex-1">
                <p className="truncate text-[16px] font-medium leading-tight text-[#1F1F1F]">
                  {displayName}
                </p>
                {authUser.email && (
                  <p className="mt-0.5 truncate text-[13px] text-[#444746]">
                    {authUser.email}
                  </p>
                )}
              </div>

              <button
                type="button"
                onClick={() => setAccountsExpanded((prev) => !prev)}
                aria-label={accountsExpanded ? 'Zwiń konta' : 'Rozwiń konta'}
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#F0F4F9] text-[#1F1F1F] transition-colors hover:bg-[#E1E5EA]"
              >
                {accountsExpanded ? (
                  <ChevronUp className="h-4 w-4" />
                ) : (
                  <ChevronDown className="h-4 w-4" />
                )}
              </button>
            </div>

            {accountsExpanded && (
              <>
                {secondaryAccounts.map((acc) => (
                  <button
                    key={acc.id}
                    type="button"
                    onClick={() => {
                      setOpen(false);
                      if (acc.linkedAccountId) {
                        onSelectAccount(acc.linkedAccountId);
                      } else {
                        onOpenSetup();
                      }
                    }}
                    className="flex w-full items-center gap-3.5 bg-white px-4 py-3 text-left transition-colors hover:bg-[#F8FAFD]"
                  >
                    <span
                      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[13px] font-medium text-white"
                      style={{ backgroundColor: acc.color }}
                    >
                      {acc.initial}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[14px] font-medium text-[#1F1F1F]">
                        {acc.label}
                      </p>
                      {acc.email && (
                        <p className="truncate text-[12px] text-[#444746]">
                          {acc.email}
                        </p>
                      )}
                    </div>
                  </button>
                ))}

                <button
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    if (onOpenAddAccount) {
                      onOpenAddAccount();
                    } else {
                      onOpenSetup();
                    }
                  }}
                  className="flex w-full items-center gap-3.5 bg-white px-4 py-3 text-left transition-colors hover:bg-[#F8FAFD]"
                >
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#E8F0FE] text-[#0B57D0]">
                    <Plus className="h-4 w-4" />
                  </span>
                  <span className="flex-1 text-[14px] font-medium text-[#1F1F1F]">
                    Dodaj kolejne konto
                  </span>
                  {pendingRequestsCount > 0 && (
                    <span className="rounded-full bg-[#D93025] px-2 py-0.5 text-[11px] font-semibold text-white">
                      {pendingRequestsCount}
                    </span>
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    onLogout();
                  }}
                  className="flex w-full items-center gap-3.5 bg-white px-4 py-3.5 text-left transition-colors hover:bg-[#F8FAFD]"
                >
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center text-[#444746]">
                    <LogOut className="h-[18px] w-[18px]" />
                  </span>
                  <span className="text-[14px] font-medium text-[#1F1F1F]">
                    Wyloguj się
                  </span>
                </button>
              </>
            )}
          </div>

          {/* Standalone Pill Actions */}
          <div className="mt-2.5 space-y-2">
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                onOpenSetup();
              }}
              className="flex w-full items-center gap-3.5 rounded-full bg-white px-4 py-3 text-left transition-colors hover:bg-[#F8FAFD]"
            >
              <span className="flex h-6 w-6 shrink-0 items-center justify-center text-[#444746]">
                <Users className="h-5 w-5" />
              </span>
              <span className="text-[14px] font-medium text-[#1F1F1F]">
                Zarządzaj kontami i folderami
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                setOpen(false);
                onOpenStorage();
              }}
              className="flex w-full items-center gap-3.5 rounded-full bg-white px-4 py-3 text-left transition-colors hover:bg-[#F8FAFD]"
            >
              <span className="flex h-6 w-6 shrink-0 items-center justify-center">
                <MulticolorCloudIcon />
              </span>
              <span className="text-[14px] font-medium text-[#1F1F1F]">
                {storageTotals.limit > 0
                  ? `Zajęte ${storageTotals.pct}% z ${formatLimitGb(storageTotals.limit)}`
                  : 'Miejsce na dane'}
              </span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
