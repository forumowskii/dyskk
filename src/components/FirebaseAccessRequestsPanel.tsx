import { useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Loader2,
  ShieldCheck,
  Trash2,
  UserCheck,
  UserPlus,
  UserX,
  X,
} from 'lucide-react';
import {
  ADMIN_EMAIL,
  approveAccessRequestInRtdb,
  approveUidManuallyInRtdb,
  rejectOrRevokeAccessInRtdb,
} from '../firebase';
import type { FirebaseAccessRequest } from '../types/drive';

const RECOMMENDED_RTDB_RULES = `{
  "rules": {
    "dualdrive": {
      "approvedUsers": {
        ".read": "auth != null && auth.token.email === '${ADMIN_EMAIL}'",
        ".write": "auth != null && auth.token.email === '${ADMIN_EMAIL}'",
        "$uid": {
          ".read": "auth != null && auth.uid === $uid"
        }
      },
      "accessRequests": {
        ".read": "auth != null && auth.token.email === '${ADMIN_EMAIL}'",
        ".write": "auth != null && auth.token.email === '${ADMIN_EMAIL}'",
        "$uid": {
          ".read": "auth != null && auth.uid === $uid",
          ".write": "auth != null && auth.uid === $uid && (!newData.exists() || (newData.hasChildren(['uid', 'email', 'status', 'requestedAt']) && newData.child('uid').val() === $uid && newData.child('status').val() === 'pending'))"
        }
      },
      "users": {
        "$uid": {
          ".read": "auth != null && auth.uid === $uid && (auth.token.email === '${ADMIN_EMAIL}' || root.child('dualdrive/approvedUsers/' + auth.uid).val() === true)",
          ".write": "auth != null && auth.uid === $uid && (auth.token.email === '${ADMIN_EMAIL}' || root.child('dualdrive/approvedUsers/' + auth.uid).val() === true)"
        }
      },
      "sharesByRecipient": {
        "$recipientKey": {
          ".read": "auth != null && (auth.token.email === '${ADMIN_EMAIL}' || root.child('dualdrive/approvedUsers/' + auth.uid).val() === true)",
          ".write": "auth != null && (auth.token.email === '${ADMIN_EMAIL}' || root.child('dualdrive/approvedUsers/' + auth.uid).val() === true)"
        }
      },
      "sharesByOwner": {
        "$uid": {
          ".read": "auth != null && auth.uid === $uid",
          ".write": "auth != null && auth.uid === $uid && (auth.token.email === '${ADMIN_EMAIL}' || root.child('dualdrive/approvedUsers/' + auth.uid).val() === true)"
        }
      }
    }
  }
}`;

interface FirebaseAccessRequestsPanelProps {
  rtdbUrl: string;
  requests: FirebaseAccessRequest[];
  approvedUids: Set<string>;
  error?: string | null;
}

export function FirebaseAccessRequestsPanel({
  rtdbUrl,
  requests,
  approvedUids,
  error,
}: FirebaseAccessRequestsPanelProps) {
  const [busyUid, setBusyUid] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [manualUid, setManualUid] = useState('');
  const [manualEmail, setManualEmail] = useState('');
  const [manualName, setManualName] = useState('');
  const [manualBusy, setManualBusy] = useState(false);
  const [showRules, setShowRules] = useState(false);
  const [copiedRules, setCopiedRules] = useState(false);

  const pendingRequests = requests.filter(
    (r) => r.status === 'pending' && !approvedUids.has(r.uid)
  );
  const handledRequests = requests.filter(
    (r) => r.status !== 'pending' || approvedUids.has(r.uid)
  );

  const handleApprove = async (req: FirebaseAccessRequest) => {
    setBusyUid(req.uid);
    setActionError(null);
    try {
      await approveAccessRequestInRtdb(rtdbUrl, req);
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Nie udało się zatwierdzić prośby.'
      );
    } finally {
      setBusyUid(null);
    }
  };

  const handleRejectOrRevoke = async (
    req: FirebaseAccessRequest,
    removeEntry = false
  ) => {
    setBusyUid(req.uid);
    setActionError(null);
    try {
      await rejectOrRevokeAccessInRtdb(rtdbUrl, req, removeEntry);
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Nie udało się zaktualizować dostępu.'
      );
    } finally {
      setBusyUid(null);
    }
  };

  const handleManualApprove = async () => {
    setManualBusy(true);
    setActionError(null);
    try {
      await approveUidManuallyInRtdb(rtdbUrl, manualUid, manualEmail, manualName);
      setManualUid('');
      setManualEmail('');
      setManualName('');
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Nie udało się dodać użytkownika.'
      );
    } finally {
      setManualBusy(false);
    }
  };

  const handleCopyRules = async () => {
    try {
      await navigator.clipboard.writeText(RECOMMENDED_RTDB_RULES);
      setCopiedRules(true);
      setTimeout(() => setCopiedRules(false), 2000);
    } catch {
      // Clipboard blocked
    }
  };

  return (
    <div className="space-y-4">
      <div className="rounded-2xl border border-[#C2E7FF] bg-[#F8FAFD] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-[#0B57D0]" />
            <h3 className="text-sm font-semibold text-[#1F1F1F]">
              Prośby o dodanie do Firebase
            </h3>
            {pendingRequests.length > 0 && (
              <span className="rounded-full bg-[#D93025] px-2 py-0.5 text-[11px] font-semibold text-white">
                {pendingRequests.length} oczekujące
              </span>
            )}
          </div>

          <button
            type="button"
            onClick={() => setShowRules((prev) => !prev)}
            className="inline-flex items-center gap-1 rounded-full border border-[#C4C7C5] bg-white px-3 py-1 text-[11px] font-medium text-[#444746] hover:bg-[#E9EEF6]"
          >
            <span>Reguły Firebase RTDB</span>
            {showRules ? (
              <ChevronUp className="h-3.5 w-3.5" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5" />
            )}
          </button>
        </div>

        <p className="mt-1.5 text-xs text-[#444746]">
          Nowi użytkownicy po zalogowaniu nie mają dostępu do aplikacji, dopóki nie zatwierdzisz ich
          poniżej lub w regułach Firebase Realtime Database.
        </p>

        {showRules && (
          <div className="mt-3 space-y-2 rounded-xl border border-[#E1E3E1] bg-white p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-medium text-[#1F1F1F]">
                Wklej w Firebase Console → Realtime Database → Reguły:
              </span>
              <button
                type="button"
                onClick={() => void handleCopyRules()}
                className="inline-flex items-center gap-1 rounded-full bg-[#E8F0FE] px-2.5 py-1 text-[11px] font-medium text-[#0B57D0] hover:bg-[#D2E3FC]"
              >
                {copiedRules ? (
                  <Check className="h-3 w-3 text-[#137333]" />
                ) : (
                  <Copy className="h-3 w-3" />
                )}
                {copiedRules ? 'Skopiowano' : 'Kopiuj JSON'}
              </button>
            </div>
            <pre className="max-h-44 overflow-auto rounded-lg bg-[#F8FAFD] p-2.5 font-mono text-[10px] leading-relaxed text-[#1F1F1F]">
              {RECOMMENDED_RTDB_RULES}
            </pre>
          </div>
        )}

        {(error || actionError) && (
          <div className="mt-3 rounded-xl border border-[#F4C7C3] bg-[#FCE8E6] px-3 py-2 text-xs text-[#D93025]">
            {actionError || error}
          </div>
        )}

        {/* Pending requests */}
        <div className="mt-3 space-y-2">
          {pendingRequests.length === 0 ? (
            <div className="rounded-xl border border-dashed border-[#C4C7C5] bg-white px-4 py-4 text-center text-xs text-[#5F6368]">
              Brak oczekujących próśb o dostęp do Firebase.
            </div>
          ) : (
            pendingRequests.map((req) => {
              const initial = (req.displayName || req.email || 'U')
                .trim()
                .charAt(0)
                .toUpperCase();
              const isBusy = busyUid === req.uid;

              return (
                <div
                  key={req.uid}
                  className="flex flex-col gap-3 rounded-xl border border-[#C2E7FF] bg-white p-3 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    {req.photoURL ? (
                      <img
                        src={req.photoURL}
                        alt={req.displayName || req.email}
                        referrerPolicy="no-referrer"
                        className="h-9 w-9 shrink-0 rounded-full object-cover"
                      />
                    ) : (
                      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#0B57D0] text-xs font-semibold text-white">
                        {initial}
                      </span>
                    )}
                    <div className="min-w-0">
                      <p className="truncate text-xs font-semibold text-[#1F1F1F]">
                        {req.displayName || req.email}
                      </p>
                      <p className="truncate text-[11px] text-[#444746]">{req.email}</p>
                      <p className="truncate font-mono text-[10px] text-[#5F6368]">
                        UID: {req.uid}
                      </p>
                      {req.note && (
                        <p className="mt-1 rounded-md bg-[#F8FAFD] px-2 py-1 text-[11px] text-[#1F1F1F]">
                          „{req.note}”
                        </p>
                      )}
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-2">
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleRejectOrRevoke(req, false)}
                      className="inline-flex items-center gap-1 rounded-full border border-[#C4C7C5] bg-white px-3 py-1.5 text-xs font-medium text-[#D93025] hover:bg-[#FCE8E6] disabled:opacity-50"
                    >
                      <X className="h-3.5 w-3.5" />
                      Odrzuć
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleApprove(req)}
                      className="inline-flex items-center gap-1 rounded-full bg-[#137333] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[#0F5A28] disabled:opacity-50"
                    >
                      {isBusy ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <UserCheck className="h-3.5 w-3.5" />
                      )}
                      Zatwierdź
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Manual UID / Email approval */}
        <div className="mt-4 rounded-xl border border-[#E1E3E1] bg-white p-3">
          <p className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-[#1F1F1F]">
            <UserPlus className="h-3.5 w-3.5 text-[#0B57D0]" />
            Zatwierdź użytkownika ręcznie w Firebase
          </p>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-12">
            <input
              type="text"
              value={manualUid}
              onChange={(e) => setManualUid(e.target.value)}
              placeholder="UID z Firebase"
              className="rounded-lg border border-[#C4C7C5] bg-[#F8FAFD] px-2.5 py-1.5 font-mono text-[16px] sm:text-xs text-[#1F1F1F] placeholder-[#747775] focus:border-[#0B57D0] focus:outline-none sm:col-span-4"
            />
            <input
              type="email"
              value={manualEmail}
              onChange={(e) => setManualEmail(e.target.value)}
              placeholder="E-mail użytkownika"
              className="rounded-lg border border-[#C4C7C5] bg-[#F8FAFD] px-2.5 py-1.5 text-[16px] sm:text-xs text-[#1F1F1F] placeholder-[#747775] focus:border-[#0B57D0] focus:outline-none sm:col-span-4"
            />
            <input
              type="text"
              value={manualName}
              onChange={(e) => setManualName(e.target.value)}
              placeholder="Nazwa (opcjonalnie)"
              className="rounded-lg border border-[#C4C7C5] bg-[#F8FAFD] px-2.5 py-1.5 text-[16px] sm:text-xs text-[#1F1F1F] placeholder-[#747775] focus:border-[#0B57D0] focus:outline-none sm:col-span-2"
            />
            <button
              type="button"
              disabled={manualBusy || !manualUid.trim()}
              onClick={() => void handleManualApprove()}
              className="inline-flex items-center justify-center gap-1 rounded-lg bg-[#0B57D0] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#0842A0] disabled:opacity-50 sm:col-span-2"
            >
              {manualBusy ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Check className="h-3.5 w-3.5" />
              )}
              Dodaj
            </button>
          </div>
        </div>

        {/* Previously handled requests */}
        {handledRequests.length > 0 && (
          <div className="mt-3">
            <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-[#5F6368]">
              Historia uprawnień ({handledRequests.length})
            </p>
            <div className="max-h-44 divide-y divide-[#E1E3E1] overflow-y-auto rounded-xl border border-[#E1E3E1] bg-white">
              {handledRequests.map((req) => {
                const isApproved = approvedUids.has(req.uid) || req.status === 'approved';
                const isBusy = busyUid === req.uid;
                return (
                  <div
                    key={req.uid}
                    className="flex items-center justify-between gap-2 px-3 py-2 text-xs"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="truncate font-medium text-[#1F1F1F]">
                          {req.email || req.displayName || req.uid}
                        </span>
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                            isApproved
                              ? 'bg-[#E6F4EA] text-[#137333]'
                              : 'bg-[#FCE8E6] text-[#D93025]'
                          }`}
                        >
                          {isApproved ? 'Zatwierdzono' : 'Odrzucono'}
                        </span>
                      </div>
                      <p className="truncate font-mono text-[10px] text-[#5F6368]">
                        {req.uid}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      {isApproved ? (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleRejectOrRevoke(req, false)}
                          title="Cofnij dostęp"
                          className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium text-[#D93025] hover:bg-[#FCE8E6]"
                        >
                          <UserX className="h-3 w-3" />
                          Cofnij
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleApprove(req)}
                          title="Zatwierdź dostęp"
                          className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium text-[#137333] hover:bg-[#E6F4EA]"
                        >
                          <UserCheck className="h-3 w-3" />
                          Zatwierdź
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleRejectOrRevoke(req, true)}
                        title="Usuń wpis"
                        className="rounded-full p-1 text-[#5F6368] hover:bg-[#F0F4F9] hover:text-[#D93025]"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
