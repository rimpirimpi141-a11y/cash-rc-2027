import { Check, Copy, Share2, Trophy, Users } from 'lucide-react';
import { useEffect, useState } from 'react';
import { apiRequest } from '../lib/api';
import type { LeaderboardEntry, ReferralMember } from '../types';

interface ReferTabProps {
  referLink: string;
  referBonus: number;
  leavePenalty: number;
  leaveWindowHours: number;
}

export function ReferTab({ referLink, referBonus, leavePenalty, leaveWindowHours }: ReferTabProps) {
  const [copied, setCopied] = useState(false);
  const [referrals, setReferrals] = useState<ReferralMember[]>([]);
  const [referCount, setReferCount] = useState(0);
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    Promise.all([
      apiRequest<{ ok: boolean; refer_count: number; referrals: ReferralMember[] }>('/api/refer'),
      apiRequest<{ ok: boolean; leaderboard: LeaderboardEntry[] }>('/api/leaderboard'),
    ])
      .then(([refData, lbData]) => {
        if (!active) return;
        setReferCount(refData.refer_count || 0);
        setReferrals(refData.referrals || []);
        setLeaderboard(lbData.leaderboard || []);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(referLink);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  const shareUrl = `https://t.me/share/url?url=${encodeURIComponent(referLink)}&text=${encodeURIComponent(
    'Join CASH RC 2027 and claim New Year rewards!',
  )}`;

  return (
    <div className="space-y-6 animate-rise">
      <div>
        <h1 className="text-3xl font-bold tracking-tight text-slate-100">Refer & Earn</h1>
        <p className="mt-1 text-sm text-slate-400">
          Earn ₹{referBonus} for every friend who completes force channels and device verification.
        </p>
      </div>

      {/* Invite Card */}
      <div className="rgb-frame p-5 sm:p-6 space-y-5">
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-4 pb-4 border-b border-white/8">
          <div>
            <p className="text-xs text-slate-400">Reward per Invite</p>
            <p className="font-mono tabular-nums text-2xl font-bold text-emerald-300">₹{referBonus}</p>
          </div>
          <div>
            <p className="text-xs text-slate-400">Verified Invites</p>
            <p className="font-mono tabular-nums text-2xl font-bold text-cyan-300">{referCount}</p>
          </div>
          <div className="col-span-2 sm:col-span-1">
            <p className="text-xs text-slate-400">Retention Window</p>
            <p className="font-mono tabular-nums text-2xl font-bold text-slate-100">{leaveWindowHours}h</p>
          </div>
        </div>

        <div className="space-y-2">
          <label className="text-xs font-medium text-slate-400">Your Personal Referral Link</label>
          <div className="flex flex-col sm:flex-row gap-2.5">
            <input
              type="text"
              readOnly
              value={referLink}
              className="flex-1 min-h-[44px] px-3.5 rounded-xl bg-black/45 border border-white/10 font-mono text-xs sm:text-sm text-slate-200 focus:outline-none focus:border-cyan-400"
            />
            <button
              type="button"
              onClick={handleCopy}
              className="min-h-[44px] px-4 inline-flex items-center justify-center gap-2 rounded-xl bg-cyan-400 hover:bg-cyan-300 text-slate-950 text-sm font-semibold transition-colors whitespace-nowrap cursor-pointer"
            >
              {copied ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
              <span>{copied ? 'Copied' : 'Copy Link'}</span>
            </button>
            <a
              href={shareUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="min-h-[44px] px-4 inline-flex items-center justify-center gap-2 rounded-xl bg-white/10 hover:bg-white/15 text-slate-100 text-sm font-semibold transition-colors whitespace-nowrap"
            >
              <Share2 className="w-4 h-4" />
              <span>Share</span>
            </a>
          </div>
        </div>

        <p className="text-xs text-slate-400 leading-relaxed">
          Retention rule: if a referred user leaves a required channel within {leaveWindowHours} hours of joining, ₹{leavePenalty} is deducted from your balance (or settled automatically from future credits if balance is ₹0).
        </p>
      </div>

      {/* Two-column lists on desktop */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="rounded-2xl bg-[#0c101b] border border-white/10 p-5 space-y-4">
          <div className="flex items-center gap-2">
            <Users className="w-4 h-4 text-cyan-300" />
            <h2 className="text-base font-semibold text-slate-100">Your Referrals</h2>
          </div>

          {loading ? (
            <p className="text-sm text-slate-500 py-4">Loading referrals...</p>
          ) : referrals.length === 0 ? (
            <p className="text-sm text-slate-500 py-4">No referrals yet. Share your link to start earning.</p>
          ) : (
            <div className="divide-y divide-white/8">
              {referrals.map((r) => (
                <div key={r.tg_id} className="py-3 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-slate-100 truncate">
                      {r.first_name || `Member ${r.tg_id}`}
                    </p>
                    <p className="text-xs font-mono text-slate-500">
                      ID {r.tg_id} · {new Date(r.joined_at).toLocaleDateString()}
                    </p>
                  </div>
                  <span
                    className={`text-xs font-medium shrink-0 ${
                      r.device_verified ? 'text-emerald-400' : 'text-amber-300'
                    }`}
                  >
                    {r.device_verified ? 'Verified' : 'Pending'}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="rounded-2xl bg-[#0c101b] border border-white/10 p-5 space-y-4">
          <div className="flex items-center gap-2">
            <Trophy className="w-4 h-4 text-fuchsia-300" />
            <h2 className="text-base font-semibold text-slate-100">Top Leaderboard</h2>
          </div>

          {loading ? (
            <p className="text-sm text-slate-500 py-4">Loading leaderboard...</p>
          ) : (
            <div className="divide-y divide-white/8">
              {leaderboard.map((entry, idx) => (
                <div key={entry.tg_id} className="py-3 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="font-mono tabular-nums text-xs text-slate-500 w-5">
                      #{idx + 1}
                    </span>
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-slate-100 truncate">
                        {entry.first_name || `Member ${entry.tg_id}`}
                      </p>
                      <p className="text-xs text-slate-500 truncate">
                        {entry.username ? `@${entry.username}` : `ID ${entry.tg_id}`}
                      </p>
                    </div>
                  </div>
                  <div className="text-right font-mono tabular-nums shrink-0">
                    <p className="text-sm font-semibold text-cyan-300">{entry.refer_count} refs</p>
                    <p className="text-xs text-slate-500">₹{entry.total_earned}</p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
