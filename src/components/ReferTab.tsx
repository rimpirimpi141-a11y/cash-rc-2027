import React, { useState } from 'react';
import {
  Check,
  Copy,
  Share2,
  ShieldAlert,
  Trophy,
  UserCheck,
  Users,
} from 'lucide-react';
import type { AppConfig, LeaderboardEntry, ReferralMember, UserProfile } from '../types';

interface ReferTabProps {
  user: UserProfile;
  config: AppConfig;
  referLink: string;
  referrals: ReferralMember[];
  leaderboard: LeaderboardEntry[];
  onToast: (msg: string, tone?: 'success' | 'error') => void;
}

export const ReferTab: React.FC<ReferTabProps> = ({
  user,
  config,
  referLink,
  referrals,
  leaderboard,
  onToast,
}) => {
  const [copied, setCopied] = useState(false);
  const [subView, setSubView] = useState<'invites' | 'leaderboard'>('invites');

  const safeLink = referLink || `https://t.me/CashRC2027Bot?start=ref_${user.tg_id}`;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(safeLink);
      setCopied(true);
      onToast('Referral link copied!');
      setTimeout(() => setCopied(false), 2000);
    } catch {
      onToast('Could not copy link', 'error');
    }
  };

  const handleShare = () => {
    const text = `Join CASH RC 2027 and earn ₹${config.signup_bonus} signup bonus plus daily drops and ₹${config.withdraw_amount || 10} Play Store rewards!`;
    const shareUrl = `https://t.me/share/url?url=${encodeURIComponent(safeLink)}&text=${encodeURIComponent(text)}`;
    const tg = (window as unknown as { Telegram?: { WebApp?: { openTelegramLink?: (u: string) => void } } }).Telegram?.WebApp;
    if (tg?.openTelegramLink) {
      tg.openTelegramLink(shareUrl);
    } else {
      window.open(shareUrl, '_blank', 'noopener,noreferrer');
    }
  };

  return (
    <div className="space-y-5 animate-rise">
      {/* Referral Hero Card */}
      <div className="app-card p-5 sm:p-6 bg-gradient-to-br from-blue-50/90 via-white to-indigo-50/70 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <p className="text-xs font-semibold uppercase tracking-wider text-blue-700">
              Refer &amp; Earn
            </p>
            <h2 className="text-2xl font-bold text-slate-900">
              Earn <span className="text-blue-600 font-mono tabular-nums">₹{config.refer_bonus}</span> per friend
            </h2>
            <p className="text-sm text-slate-600 max-w-md">
              Share your personal link. Your reward unlocks automatically once your friend joins required channels and verifies their device.
            </p>
          </div>
          <div className="rounded-xl border border-blue-200 bg-white px-4 py-3 text-center min-w-[112px]">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Total Refers</p>
            <p className="font-mono text-2xl font-bold text-blue-700 tabular-nums">{user.refer_count}</p>
          </div>
        </div>

        <div className="space-y-2.5">
          <label className="text-xs font-semibold text-slate-600">Your Referral Link</label>
          <div className="flex flex-col sm:flex-row gap-2.5">
            <input
              type="text"
              readOnly
              value={safeLink}
              className="min-h-[46px] flex-1 rounded-xl border border-slate-200 bg-white px-3.5 font-mono text-xs text-slate-800 focus:outline-none"
            />
            <div className="flex gap-2">
              <button
                type="button"
                onClick={handleCopy}
                className="inline-flex min-h-[46px] flex-1 sm:flex-none items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-4 text-sm font-semibold text-slate-800 transition hover:bg-slate-50"
              >
                {copied ? <Check className="h-4 w-4 text-emerald-600" /> : <Copy className="h-4 w-4" />}
                {copied ? 'Copied' : 'Copy'}
              </button>
              <button
                type="button"
                onClick={handleShare}
                className="inline-flex min-h-[46px] flex-1 sm:flex-none items-center justify-center gap-1.5 rounded-xl bg-blue-600 px-4 text-sm font-semibold text-white shadow-sm transition hover:bg-blue-700"
              >
                <Share2 className="h-4 w-4" />
                Share
              </button>
            </div>
          </div>
        </div>

        <div className="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50/80 p-3.5 text-xs text-amber-900">
          <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5 text-amber-600" />
          <span>
            <strong>Retention rule:</strong> If a referred friend leaves an official channel within{' '}
            <span className="font-mono font-semibold">{config.leave_window_hours} hours</span>, a{' '}
            <span className="font-mono font-semibold">₹{config.leave_penalty}</span> adjustment applies to keep the Live Funds pool healthy.
          </span>
        </div>
      </div>

      {/* Invites / Leaderboard Switch */}
      <div className="app-card p-5 space-y-4">
        <div className="flex items-center justify-between gap-3">
          <div className="inline-flex rounded-xl bg-slate-100 p-1">
            <button
              type="button"
              onClick={() => setSubView('invites')}
              className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-lg px-3.5 text-xs font-semibold transition ${
                subView === 'invites' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Users className="h-3.5 w-3.5" />
              My Invites ({referrals.length})
            </button>
            <button
              type="button"
              onClick={() => setSubView('leaderboard')}
              className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-lg px-3.5 text-xs font-semibold transition ${
                subView === 'leaderboard' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Trophy className="h-3.5 w-3.5" />
              Top Referrers
            </button>
          </div>
        </div>

        {subView === 'invites' ? (
          referrals.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-200 py-8 text-center">
              <Users className="h-7 w-7 text-slate-300 mx-auto" />
              <p className="mt-2 text-sm font-semibold text-slate-700">No invites yet</p>
              <p className="text-xs text-slate-500 mt-0.5">Share your link above to earn ₹{config.refer_bonus} per verified friend.</p>
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {referrals.map((r) => (
                <div key={r.tg_id} className="flex items-center justify-between gap-3 py-3">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-slate-900">
                      {r.first_name || r.username || `User ${String(r.tg_id).slice(-4)}`}
                    </p>
                    <p className="text-xs text-slate-500 font-mono">
                      {r.username ? `@${r.username}` : `ID ${r.tg_id}`}
                    </p>
                  </div>
                  <span
                    className={`inline-flex items-center gap-1 text-xs font-semibold ${
                      r.device_verified ? 'text-emerald-600' : 'text-amber-600'
                    }`}
                  >
                    <UserCheck className="h-3.5 w-3.5" />
                    {r.device_verified ? 'Verified' : 'Pending'}
                  </span>
                </div>
              ))}
            </div>
          )
        ) : (
          <div className="divide-y divide-slate-100">
            {leaderboard.map((entry, idx) => (
              <div key={entry.tg_id} className="flex items-center justify-between gap-3 py-3">
                <div className="flex items-center gap-3 min-w-0">
                  <span
                    className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full font-mono text-xs font-bold ${
                      idx === 0
                        ? 'bg-amber-100 text-amber-800'
                        : idx === 1
                          ? 'bg-slate-200 text-slate-700'
                          : idx === 2
                            ? 'bg-orange-100 text-orange-800'
                            : 'bg-slate-100 text-slate-500'
                    }`}
                  >
                    {idx + 1}
                  </span>
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-slate-900">
                      {entry.first_name || entry.username || `User ${String(entry.tg_id).slice(-4)}`}
                    </p>
                    <p className="text-xs text-slate-500 font-mono">₹{entry.total_earned} earned</p>
                  </div>
                </div>
                <span className="font-mono text-sm font-bold text-blue-700 tabular-nums">
                  {entry.refer_count} refers
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
