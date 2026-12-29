import { Check, ChevronDown, ChevronUp, Copy, Eye, EyeOff, ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import type { SurveyData, UserProfile, WithdrawalRecord } from '../types';

interface ProfileTabProps {
  user: UserProfile;
  withdrawals: WithdrawalRecord[];
  survey: SurveyData | null;
}

export function ProfileTab({ user, withdrawals, survey }: ProfileTabProps) {
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [revealedIds, setRevealedIds] = useState<Record<number, boolean>>({});
  const [copiedId, setCopiedId] = useState<number | null>(null);

  const handleCopy = async (id: number, code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId(null), 1600);
    } catch {
      setCopiedId(null);
    }
  };

  return (
    <div className="space-y-6 animate-rise">
      <div>
        <h1 className="text-3xl font-bold tracking-tight text-slate-100">Profile</h1>
        <p className="mt-1 text-sm text-slate-400">
          Verified account summary, masked withdrawal history, and 2027 goals.
        </p>
      </div>

      {/* Account Summary */}
      <div className="rgb-frame p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-xl font-bold text-slate-100">
              {user.first_name || 'Member'}
            </h2>
            <p className="text-xs font-mono text-slate-400 mt-0.5">
              TG ID {user.tg_id}
              {user.username ? ` · @${user.username}` : ''}
              {user.is_admin ? ' · Administrator' : ''}
            </p>
          </div>
          <div className="flex items-center gap-1.5 text-xs font-medium text-emerald-400">
            <ShieldCheck className="w-4 h-4" />
            <span>{user.device_verified ? 'Device Verified' : 'Verification Pending'}</span>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 pt-4 border-t border-white/8">
          <div>
            <p className="text-xs text-slate-400">Balance</p>
            <p className="font-mono tabular-nums text-xl font-bold text-white">₹{user.balance}</p>
          </div>
          <div>
            <p className="text-xs text-slate-400">Total Earned</p>
            <p className="font-mono tabular-nums text-xl font-bold text-emerald-300">₹{user.total_earned}</p>
          </div>
          <div>
            <p className="text-xs text-slate-400">Total Withdrawn</p>
            <p className="font-mono tabular-nums text-xl font-bold text-cyan-300">₹{user.total_withdrawn}</p>
          </div>
          <div>
            <p className="text-xs text-slate-400">Referrals</p>
            <p className="font-mono tabular-nums text-xl font-bold text-fuchsia-300">{user.refer_count}</p>
          </div>
        </div>
      </div>

      {/* Masked Withdrawal History with Post-Claim Receipt Breakdown */}
      <section className="rounded-2xl bg-[#0c101b] border border-white/10 p-5 sm:p-6 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-lg font-semibold text-slate-100">Withdrawal History</h2>
          <span className="text-xs text-slate-500 font-mono tabular-nums">
            {withdrawals.length} records
          </span>
        </div>

        {withdrawals.length === 0 ? (
          <p className="text-sm text-slate-500 py-4">
            No completed withdrawals yet. Approved receipts appear here with masked references.
          </p>
        ) : (
          <div className="divide-y divide-white/8">
            {withdrawals.map((w) => {
              const isOpen = expandedId === w.id;
              const isRevealed = Boolean(revealedIds[w.id]);
              return (
                <div key={w.id} className="py-3.5 space-y-3">
                  <button
                    type="button"
                    onClick={() => setExpandedId(isOpen ? null : w.id)}
                    className="w-full flex items-center justify-between gap-3 text-left cursor-pointer min-h-[44px]"
                  >
                    <div className="min-w-0">
                      <p className="font-mono tabular-nums text-sm font-semibold text-slate-100">
                        {w.masked_code}
                        <span className="ml-2 text-xs font-sans font-normal text-emerald-400">
                          Approved
                        </span>
                      </p>
                      <p className="text-xs text-slate-400 mt-0.5">
                        {new Date(w.created_at).toLocaleString()}
                      </p>
                    </div>
                    <div className="flex items-center gap-3 shrink-0">
                      <span className="font-mono tabular-nums text-sm font-semibold text-cyan-300">
                        ₹{w.net_rc_value} code
                      </span>
                      {isOpen ? (
                        <ChevronUp className="w-4 h-4 text-slate-500" />
                      ) : (
                        <ChevronDown className="w-4 h-4 text-slate-500" />
                      )}
                    </div>
                  </button>

                  {isOpen && (
                    <div className="rounded-xl bg-black/40 border border-white/10 p-4 space-y-3">
                      <div className="grid grid-cols-3 gap-2 text-xs">
                        <div>
                          <p className="text-slate-400">Requested</p>
                          <p className="font-mono tabular-nums font-semibold text-slate-100 mt-0.5">
                            ₹{w.gross_amount}
                          </p>
                        </div>
                        <div>
                          <p className="text-slate-400">Tax / Fee</p>
                          <p className="font-mono tabular-nums font-semibold text-amber-300 mt-0.5">
                            -₹{w.fee_amount}
                          </p>
                        </div>
                        <div>
                          <p className="text-slate-400">Issued Value</p>
                          <p className="font-mono tabular-nums font-semibold text-emerald-300 mt-0.5">
                            ₹{w.net_rc_value}
                          </p>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-white/8">
                        <code className="flex-1 min-w-[140px] font-mono text-xs sm:text-sm text-emerald-300">
                          {isRevealed ? w.rc_code : w.masked_code}
                        </code>
                        <button
                          type="button"
                          onClick={() => setRevealedIds((p) => ({ ...p, [w.id]: !p[w.id] }))}
                          className="min-h-[36px] px-2.5 inline-flex items-center gap-1 rounded-lg bg-white/10 hover:bg-white/15 text-xs text-slate-200 cursor-pointer"
                        >
                          {isRevealed ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                          <span>{isRevealed ? 'Hide' : 'Reveal'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleCopy(w.id, w.rc_code)}
                          className="min-h-[36px] px-2.5 inline-flex items-center gap-1 rounded-lg bg-emerald-400 hover:bg-emerald-300 text-xs font-semibold text-slate-950 cursor-pointer"
                        >
                          {copiedId === w.id ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                          <span>{copiedId === w.id ? 'Copied' : 'Copy'}</span>
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Saved 2027 Survey */}
      {survey && (
        <section className="rounded-2xl bg-[#0c101b] border border-white/10 p-5 sm:p-6 space-y-3">
          <h2 className="text-lg font-semibold text-slate-100">Your 2027 Survey Snapshot</h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
            {[
              ['Top Goal', survey.q1],
              ['Reward Plan', survey.q2],
              ['2027 Tech Interest', survey.q3],
              ['Drop Check-In', survey.q4],
              ['2027 Motto', survey.q5],
            ].map(([label, val]) => (
              <div key={label} className="pb-2 border-b border-white/8">
                <p className="text-xs text-slate-400">{label}</p>
                <p className="text-slate-100 font-medium mt-0.5">{val || '—'}</p>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
