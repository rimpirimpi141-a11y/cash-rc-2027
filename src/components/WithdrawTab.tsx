import { Check, CheckCircle2, Copy, Eye, EyeOff, Wallet } from 'lucide-react';
import { useState } from 'react';
import { apiRequest } from '../lib/api';
import type { AppConfig, UserProfile, WithdrawalRecord } from '../types';

interface WithdrawTabProps {
  user: UserProfile;
  config: AppConfig;
  onWithdrawComplete: (w: WithdrawalRecord, newBalance: number) => void;
}

export function WithdrawTab({ user, config, onWithdrawComplete }: WithdrawTabProps) {
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<WithdrawalRecord | null>(null);
  const [showFullCode, setShowFullCode] = useState(false);
  const [copied, setCopied] = useState(false);

  const canWithdraw =
    !config.maintenance_mode && user.device_verified && user.balance >= config.min_withdraw;

  const progressPct = Math.min(100, Math.round((user.balance / Math.max(1, config.min_withdraw)) * 100));

  const handleRequestWithdrawal = async () => {
    setError(null);
    setSubmitting(true);
    try {
      const res = await apiRequest<{ ok: boolean; withdrawal: WithdrawalRecord; newBalance: number }>(
        '/api/withdraw',
        { method: 'POST' },
      );
      setReceipt(res.withdrawal);
      setShowFullCode(false);
      onWithdrawComplete(res.withdrawal, res.newBalance);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Withdrawal failed');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCopyCode = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className="space-y-6 animate-rise">
      <div>
        <h1 className="text-3xl font-bold tracking-tight text-slate-100">Withdraw</h1>
        <p className="mt-1 text-sm text-slate-400">
          Redeem your verified vault balance for a Google Play Store code once you reach ₹{config.min_withdraw}.
        </p>
      </div>

      {/* Pre-claim card: STRICTLY hides fee/tax breakdown prior to withdrawal */}
      {!receipt ? (
        <div className="rgb-frame p-6 sm:p-8 space-y-6">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <p className="text-xs text-slate-400">Available Vault Balance</p>
              <p className="mt-1 font-mono tabular-nums text-4xl sm:text-5xl font-bold text-white">
                ₹{user.balance}
              </p>
            </div>
            <div className="text-left sm:text-right">
              <p className="text-xs text-slate-400">Minimum Withdrawal</p>
              <p className="mt-1 font-mono tabular-nums text-2xl font-semibold text-cyan-300">
                ₹{config.min_withdraw}
              </p>
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>Eligibility progress</span>
              <span className="font-mono tabular-nums">{progressPct}%</span>
            </div>
            <div className="h-2.5 w-full rounded-full bg-white/10 overflow-hidden">
              <div
                className="h-full rgb-line transition-all duration-300"
                style={{ width: `${progressPct}%` }}
              />
            </div>
          </div>

          {user.pending_penalty > 0 && (
            <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-400/30 text-xs text-amber-200 leading-relaxed">
              Pending retention adjustment of ₹{user.pending_penalty} will auto-settle on your next credit.
            </div>
          )}

          {error && (
            <div className="p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-200">
              {error}
            </div>
          )}

          <button
            type="button"
            disabled={!canWithdraw || submitting}
            onClick={handleRequestWithdrawal}
            className="w-full min-h-[50px] inline-flex items-center justify-center gap-2 px-5 py-3 rounded-xl bg-gradient-to-r from-emerald-400 via-cyan-400 to-emerald-300 text-slate-950 text-sm font-bold hover:brightness-110 disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer"
          >
            <Wallet className="w-4 h-4" />
            <span>
              {submitting
                ? 'Processing Withdrawal...'
                : config.maintenance_mode
                  ? 'Withdrawals Paused for Maintenance'
                  : canWithdraw
                    ? `Request ₹${config.min_withdraw} Play Store Code`
                    : `Need ₹${Math.max(0, config.min_withdraw - user.balance)} more to withdraw`}
            </span>
          </button>

          <p className="text-xs text-slate-500 text-center">
            Codes are delivered instantly inside your receipt and saved to Profile history.
          </p>
        </div>
      ) : (
        /* Post-claim Receipt: Breakdown revealed ONLY AFTER withdrawal is placed */
        <div className="rgb-frame p-6 sm:p-8 space-y-6">
          <div className="flex items-center gap-3">
            <CheckCircle2 className="w-7 h-7 text-emerald-400 shrink-0" />
            <div>
              <h2 className="text-xl font-bold text-slate-100">Withdrawal Approved</h2>
              <p className="text-xs text-slate-400">
                Receipt #{receipt.id} · {new Date(receipt.created_at).toLocaleString()}
              </p>
            </div>
          </div>

          <div className="divide-y divide-white/8 border border-white/10 rounded-xl bg-black/35">
            <div className="flex items-center justify-between px-4 py-3 text-sm">
              <span className="text-slate-400">Amount Requested</span>
              <span className="font-mono tabular-nums font-semibold text-slate-100">
                ₹{receipt.gross_amount}
              </span>
            </div>
            <div className="flex items-center justify-between px-4 py-3 text-sm">
              <span className="text-slate-400">Tax / Processing Fee Deducted</span>
              <span className="font-mono tabular-nums font-semibold text-amber-300">
                -₹{receipt.fee_amount}
              </span>
            </div>
            <div className="flex items-center justify-between px-4 py-3 text-sm">
              <span className="text-slate-200 font-medium">Play Store Code Issued</span>
              <span className="font-mono tabular-nums font-bold text-emerald-300">
                ₹{receipt.net_rc_value}
              </span>
            </div>
          </div>

          <div className="space-y-2">
            <p className="text-xs text-slate-400">Your Google Play Store Redeem Code</p>
            <div className="flex flex-wrap items-center gap-2.5 p-3.5 rounded-xl bg-black/50 border border-emerald-400/30">
              <code className="flex-1 min-w-[160px] font-mono text-sm sm:text-base font-bold text-emerald-300 tracking-wider">
                {showFullCode ? receipt.rc_code : receipt.masked_code}
              </code>
              <button
                type="button"
                onClick={() => setShowFullCode((v) => !v)}
                className="min-h-[40px] px-3 inline-flex items-center gap-1.5 rounded-lg bg-white/10 hover:bg-white/15 text-xs font-medium text-slate-100 cursor-pointer"
              >
                {showFullCode ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                <span>{showFullCode ? 'Hide' : 'Reveal'}</span>
              </button>
              <button
                type="button"
                onClick={() => handleCopyCode(receipt.rc_code)}
                className="min-h-[40px] px-3 inline-flex items-center gap-1.5 rounded-lg bg-emerald-400 hover:bg-emerald-300 text-xs font-semibold text-slate-950 cursor-pointer"
              >
                {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copied ? 'Copied' : 'Copy'}</span>
              </button>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setReceipt(null)}
            className="w-full min-h-[44px] rounded-xl bg-white/8 hover:bg-white/14 text-sm font-medium text-slate-200 transition-colors cursor-pointer"
          >
            Back to Withdraw
          </button>
        </div>
      )}
    </div>
  );
}
