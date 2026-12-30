import React, { useState } from 'react';
import {
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Eye,
  EyeOff,
  ShieldCheck,
  User,
  XCircle,
} from 'lucide-react';
import type { AppConfig, SurveyData, UserProfile, WithdrawalRecord } from '../types';

interface ProfileTabProps {
  user: UserProfile;
  config: AppConfig;
  survey: SurveyData | null;
  withdrawals: WithdrawalRecord[];
  onToast: (msg: string, tone?: 'success' | 'error') => void;
}

export const ProfileTab: React.FC<ProfileTabProps> = ({
  user,
  config,
  survey,
  withdrawals,
  onToast,
}) => {
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [copiedId, setCopiedId] = useState<number | null>(null);

  const handleCopy = async (id: number, code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      setCopiedId(id);
      onToast('Code copied!');
      setTimeout(() => setCopiedId(null), 1800);
    } catch {
      onToast('Could not copy code', 'error');
    }
  };

  return (
    <div className="space-y-5 animate-rise">
      {/* Identity Card */}
      <div className="app-card p-5 sm:p-6 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-4 min-w-0">
          <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-emerald-500 to-blue-600 text-white font-display text-xl font-bold shadow-sm">
            {(user.first_name || user.username || 'U').slice(0, 1).toUpperCase()}
          </div>
          <div className="min-w-0">
            <h2 className="truncate text-xl font-bold text-slate-900">
              {user.first_name || user.username || 'Member'}
            </h2>
            <p className="text-xs text-slate-500 font-mono truncate">
              {user.username ? `@${user.username} • ` : ''}ID {user.tg_id}
            </p>
          </div>
        </div>
        <span
          className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold ${
            !config.device_verify_enabled || user.device_verified
              ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
              : 'bg-amber-50 text-amber-700 border border-amber-200'
          }`}
        >
          <ShieldCheck className="h-3.5 w-3.5" />
          {!config.device_verify_enabled || user.device_verified ? 'Device Verified' : 'Verification Pending'}
        </span>
      </div>

      {/* Lifetime Stats */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        {[
          { label: 'Balance', value: `₹${user.balance}`, color: 'text-emerald-700' },
          { label: 'Total Earned', value: `₹${user.total_earned}`, color: 'text-slate-900' },
          { label: 'Withdrawn', value: `₹${user.total_withdrawn}`, color: 'text-blue-700' },
          { label: 'Referrals', value: String(user.refer_count), color: 'text-violet-700' },
        ].map((stat) => (
          <div key={stat.label} className="app-card p-4">
            <p className="text-xs font-medium text-slate-500">{stat.label}</p>
            <p className={`mt-1 font-mono text-2xl font-bold tabular-nums ${stat.color}`}>
              {stat.value}
            </p>
          </div>
        ))}
      </div>

      {user.pending_penalty > 0 && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900">
          Pending channel-leave adjustment: <strong className="font-mono">₹{user.pending_penalty}</strong>. Future bonus or referral credits automatically settle this first.
        </div>
      )}

      {/* Withdrawal History */}
      <div className="app-card p-5 space-y-4">
        <div className="flex items-center gap-2">
          <User className="h-4 w-4 text-blue-600" />
          <h3 className="text-base font-bold text-slate-900">Withdrawal History</h3>
        </div>

        {withdrawals.length === 0 ? (
          <p className="text-sm text-slate-500 py-4 text-center">No payout records yet.</p>
        ) : (
          <div className="divide-y divide-slate-100">
            {withdrawals.map((w) => {
              const isApproved = w.status === 'approved' || w.status === 'completed';
              const isRejected = w.status === 'rejected';
              const open = expandedId === w.id;
              return (
                <div key={w.id} className="py-3 space-y-2.5">
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5 min-w-0">
                      {isApproved ? (
                        <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
                      ) : isRejected ? (
                        <XCircle className="h-4 w-4 shrink-0 text-rose-600" />
                      ) : (
                        <Clock className="h-4 w-4 shrink-0 text-amber-600" />
                      )}
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-slate-900 font-mono tabular-nums">
                          ₹{w.gross_amount} — {isApproved ? w.masked_code : isRejected ? 'Refunded' : 'Pending Review'}
                        </p>
                        <p className="text-xs text-slate-500">
                          {new Date(w.created_at).toLocaleDateString('en-IN', { dateStyle: 'medium' })}
                        </p>
                      </div>
                    </div>
                    {isApproved && (
                      <button
                        type="button"
                        onClick={() => setExpandedId(open ? null : w.id)}
                        className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-slate-200 px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                      >
                        {open ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                        {open ? 'Hide' : 'Receipt'}
                      </button>
                    )}
                  </div>

                  {isApproved && open && (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-200 bg-emerald-50/60 px-3 py-2.5">
                      <code className="font-mono text-sm font-bold text-slate-900">{w.rc_code}</code>
                      <button
                        type="button"
                        onClick={() => handleCopy(w.id, w.rc_code)}
                        className="inline-flex min-h-[34px] items-center gap-1 rounded-lg bg-emerald-600 px-3 text-xs font-semibold text-white hover:bg-emerald-700"
                      >
                        {copiedId === w.id ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                        {copiedId === w.id ? 'Copied' : 'Copy'}
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* 2027 Survey Snapshot */}
      {survey && (
        <div className="app-card p-5 space-y-3">
          <h3 className="text-base font-bold text-slate-900">Your 2027 Check-In Snapshot</h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
            {[
              { label: '2027 Goal', value: survey.q1 },
              { label: 'Favorite Reward', value: survey.q2 },
              { label: 'Check-In Routine', value: survey.q3 },
              { label: 'Invite Target', value: survey.q4 },
              { label: 'Launch Readiness', value: survey.q5 },
            ]
              .filter((x) => x.value)
              .map((item) => (
                <div key={item.label} className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5">
                  <p className="text-slate-500">{item.label}</p>
                  <p className="font-semibold text-slate-900 mt-0.5">{item.value}</p>
                </div>
              ))}
          </div>
        </div>
      )}
    </div>
  );
};
