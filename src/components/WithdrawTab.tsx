import React, { useState } from 'react';
import {
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Eye,
  EyeOff,
  ShieldCheck,
  Wallet,
  XCircle,
} from 'lucide-react';
import type { AppConfig, UserProfile, WithdrawalRecord } from '../types';

interface WithdrawTabProps {
  user: UserProfile;
  config: AppConfig;
  withdrawals: WithdrawalRecord[];
  onWithdraw: () => Promise<void>;
  onToast: (msg: string, tone?: 'success' | 'error') => void;
}

export const WithdrawTab: React.FC<WithdrawTabProps> = ({
  user,
  config,
  withdrawals,
  onWithdraw,
  onToast,
}) => {
  const [submitting, setSubmitting] = useState(false);
  const [revealedIds, setRevealedIds] = useState<Set<number>>(new Set());
  const [copiedId, setCopiedId] = useState<number | null>(null);

  const withdrawAmt = config.withdraw_amount || 10;
  const unitValue = Math.max(1, config.net_rc_value || withdrawAmt);
  const availableSlots = Math.max(0, Math.floor(config.total_funds / unitValue));
  const canWithdraw =
    !config.maintenance_mode &&
    (!config.device_verify_enabled || user.device_verified) &&
    user.balance >= withdrawAmt &&
    config.total_funds >= unitValue;

  const handleWithdraw = async () => {
    setSubmitting(true);
    try {
      await onWithdraw();
    } finally {
      setSubmitting(false);
    }
  };

  const toggleReveal = (id: number) => {
    setRevealedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleCopy = async (id: number, code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      setCopiedId(id);
      onToast('Redeem code copied!');
      setTimeout(() => setCopiedId(null), 1800);
    } catch {
      onToast('Could not copy code', 'error');
    }
  };

  return (
    <div className="space-y-5 animate-rise">
      {/* Live Funds Pool + ₹10 Withdrawal Calculation */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="app-card p-5 space-y-4 bg-gradient-to-br from-emerald-50/90 via-white to-teal-50/50">
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wider text-emerald-700">
                Request Payout
              </p>
              <h2 className="mt-1 font-mono text-3xl font-bold text-slate-900 tabular-nums">
                ₹{withdrawAmt}
              </h2>
              <p className="text-xs text-slate-600 mt-0.5">
                Google Play Redeem Code
              </p>
            </div>
            <div className="text-right">
              <p className="text-[11px] font-medium text-slate-500">Your Balance</p>
              <p className="font-mono text-lg font-bold text-slate-900 tabular-nums">₹{user.balance}</p>
            </div>
          </div>

          <div className="rounded-xl border border-emerald-200/80 bg-white p-3.5 space-y-2 text-xs">
            <div className="flex justify-between">
              <span className="text-slate-600">Withdrawal amount</span>
              <span className="font-mono font-semibold text-slate-900 tabular-nums">₹{withdrawAmt}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-600">Balance after request</span>
              <span className="font-mono font-semibold text-slate-900 tabular-nums">
                ₹{Math.max(0, user.balance - withdrawAmt)}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-600">Delivery</span>
              <span className="font-semibold text-emerald-700">Queue review &amp; receipt</span>
            </div>
          </div>

          <button
            type="button"
            disabled={!canWithdraw || submitting}
            onClick={handleWithdraw}
            className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 text-sm font-semibold text-white shadow-sm transition hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Wallet className="h-4 w-4" />
            {submitting
              ? 'Submitting Request…'
              : config.maintenance_mode
                ? 'Withdrawals Paused'
                : user.balance < withdrawAmt
                  ? `Need ₹${withdrawAmt - user.balance} More`
                  : config.total_funds < unitValue
                    ? 'Live Funds Pool Low'
                    : `Withdraw ₹${withdrawAmt} Play Store Code`}
          </button>
        </div>

        {/* Live Funds Transparency Card */}
        <div className="app-card p-5 flex flex-col justify-between bg-gradient-to-br from-blue-600 to-indigo-700 text-white border-transparent shadow-md shadow-blue-600/15">
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wider text-blue-100">
                Live Funds Pool
              </span>
              <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-300">
                <span className="h-2 w-2 rounded-full bg-emerald-400" />
                Live
              </span>
            </div>
            <p className="font-mono text-4xl font-bold tabular-nums">
              ₹{config.total_funds.toLocaleString('en-IN')}
            </p>
            <div className="grid grid-cols-2 gap-3 pt-1">
              <div className="rounded-xl bg-white/12 p-3">
                <p className="text-[11px] text-blue-100">Per Withdrawal</p>
                <p className="font-mono text-lg font-bold tabular-nums">₹{withdrawAmt}</p>
              </div>
              <div className="rounded-xl bg-white/12 p-3">
                <p className="text-[11px] text-blue-100">Available Payouts</p>
                <p className="font-mono text-lg font-bold tabular-nums">{availableSlots}</p>
              </div>
            </div>
          </div>
          <p className="mt-4 flex items-center gap-2 text-xs text-blue-100">
            <ShieldCheck className="h-4 w-4 text-emerald-300 shrink-0" />
            Requests enter the review queue; funds deduct only on payout approval.
          </p>
        </div>
      </div>

      {/* Withdrawal Queue & Receipts */}
      <div className="app-card p-5 space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-bold text-slate-900">Your Withdrawals &amp; Receipts</h3>
          <span className="font-mono text-xs text-slate-500 tabular-nums">{withdrawals.length} records</span>
        </div>

        {withdrawals.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-200 py-8 text-center">
            <Wallet className="h-7 w-7 text-slate-300 mx-auto" />
            <p className="mt-2 text-sm font-semibold text-slate-700">No withdrawals yet</p>
            <p className="text-xs text-slate-500 mt-0.5">
              Reach ₹{withdrawAmt} to submit your first Play Store redeem request.
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {withdrawals.map((w) => {
              const isApproved = w.status === 'approved' || w.status === 'completed';
              const isRejected = w.status === 'rejected';
              const isPending = !isApproved && !isRejected;
              const revealed = revealedIds.has(w.id);

              return (
                <div
                  key={w.id}
                  className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 space-y-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                      <span
                        className={`flex h-8 w-8 items-center justify-center rounded-lg ${
                          isApproved
                            ? 'bg-emerald-100 text-emerald-700'
                            : isRejected
                              ? 'bg-rose-100 text-rose-700'
                              : 'bg-amber-100 text-amber-700'
                        }`}
                      >
                        {isApproved ? (
                          <CheckCircle2 className="h-4 w-4" />
                        ) : isRejected ? (
                          <XCircle className="h-4 w-4" />
                        ) : (
                          <Clock className="h-4 w-4" />
                        )}
                      </span>
                      <div>
                        <p className="text-sm font-bold text-slate-900 font-mono tabular-nums">
                          ₹{w.gross_amount} Play Store Code
                        </p>
                        <p className="text-xs text-slate-500">
                          {new Date(w.created_at).toLocaleString('en-IN', {
                            dateStyle: 'medium',
                            timeStyle: 'short',
                          })}
                        </p>
                      </div>
                    </div>
                    <span
                      className={`text-xs font-bold uppercase tracking-wide ${
                        isApproved
                          ? 'text-emerald-700'
                          : isRejected
                            ? 'text-rose-600'
                            : 'text-amber-700'
                      }`}
                    >
                      {isApproved ? 'Approved' : isRejected ? 'Refunded' : 'Pending Review'}
                    </span>
                  </div>

                  {isApproved && (
                    <div className="rounded-lg border border-emerald-200 bg-white p-3 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
                        <span>Receipt #{w.id}</span>
                        <span className="font-mono tabular-nums">
                          RC Value: ₹{w.net_rc_value}
                          {w.fee_amount > 0 ? ` • Fee: ₹${w.fee_amount}` : ''}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <code className="font-mono text-sm font-bold text-slate-900 tracking-wide">
                          {revealed ? w.rc_code : w.masked_code}
                        </code>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => toggleReveal(w.id)}
                            className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-slate-200 px-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                          >
                            {revealed ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                            {revealed ? 'Hide' : 'Reveal'}
                          </button>
                          <button
                            type="button"
                            onClick={() => handleCopy(w.id, w.rc_code)}
                            className="inline-flex min-h-[36px] items-center gap-1 rounded-lg bg-emerald-600 px-2.5 text-xs font-semibold text-white hover:bg-emerald-700"
                          >
                            {copiedId === w.id ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                            {copiedId === w.id ? 'Copied' : 'Copy'}
                          </button>
                        </div>
                      </div>
                    </div>
                  )}

                  {isPending && (
                    <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200/80 rounded-lg px-3 py-2">
                      Your request is in the payout queue. Once approved, your redeem code receipt will appear here and in your bot chat.
                    </p>
                  )}

                  {isRejected && (
                    <p className="text-xs text-rose-700 bg-rose-50 border border-rose-200/80 rounded-lg px-3 py-2">
                      This request was returned and ₹{w.gross_amount} has been refunded to your wallet balance.
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
