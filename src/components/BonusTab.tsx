import React, { useEffect, useState } from 'react';
import { CheckCircle2, Clock, Gift, ShieldCheck, Sparkles } from 'lucide-react';
import type { AppConfig, BonusStatus, UserProfile } from '../types';

interface BonusTabProps {
  user: UserProfile;
  config: AppConfig;
  bonus: BonusStatus | null;
  onClaim: () => Promise<void>;
}

function formatRemaining(ms: number): string {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  return [hrs, mins, secs].map((n) => String(n).padStart(2, '0')).join(':');
}

export const BonusTab: React.FC<BonusTabProps> = ({ user, config, bonus, onClaim }) => {
  const [claiming, setClaiming] = useState(false);
  const [now, setNow] = useState(Date.now);

  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, []);

  const nextAt = bonus?.nextAvailableAt || 0;
  const remainingMs = Math.max(0, nextAt - now);
  const canClaim = Boolean(bonus ? bonus.canClaim || remainingMs === 0 : true);
  const bonusAmount = bonus?.amount ?? config.bonus_amount;
  const cooldownHours = bonus?.cooldownHours ?? config.bonus_cooldown_hours;
  const deviceReady = !config.device_verify_enabled || user.device_verified;

  const handleClaim = async () => {
    setClaiming(true);
    try {
      await onClaim();
    } finally {
      setClaiming(false);
    }
  };

  return (
    <div className="max-w-xl mx-auto space-y-5 animate-rise">
      <div className="app-card p-6 text-center space-y-5 bg-gradient-to-br from-amber-50/90 via-white to-orange-50/60">
        <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl bg-gradient-to-br from-amber-400 to-orange-500 text-white shadow-lg shadow-amber-500/20">
          <Gift className="h-8 w-8" />
        </div>

        <div className="space-y-1">
          <p className="text-xs font-semibold uppercase tracking-wider text-amber-700">
            Daily Reward
          </p>
          <h2 className="text-3xl font-bold text-slate-900 font-mono tabular-nums">
            +₹{bonusAmount}
          </h2>
          <p className="text-sm text-slate-600">
            Claim once every <span className="font-semibold text-slate-900">{cooldownHours} hours</span> directly to your wallet balance.
          </p>
        </div>

        {canClaim ? (
          <button
            type="button"
            onClick={handleClaim}
            disabled={claiming || !deviceReady}
            className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 px-5 text-sm font-semibold text-white shadow-sm transition hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Sparkles className="h-4 w-4" />
            {claiming ? 'Claiming Bonus…' : `Claim ₹${bonusAmount} Daily Bonus`}
          </button>
        ) : (
          <div className="rounded-xl border border-amber-200 bg-white p-4 space-y-1">
            <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-700">
              <Clock className="h-3.5 w-3.5" />
              Next bonus available in
            </div>
            <p className="font-mono text-2xl font-bold text-slate-900 tabular-nums">
              {formatRemaining(remainingMs)}
            </p>
          </div>
        )}

        <div className="flex items-center justify-center gap-2 text-xs text-slate-600 pt-1">
          {deviceReady ? (
            <>
              <CheckCircle2 className="h-4 w-4 text-emerald-600" />
              <span>Device Shield verified and eligible for daily claims</span>
            </>
          ) : (
            <>
              <ShieldCheck className="h-4 w-4 text-amber-600" />
              <span>Complete Device Shield verification to unlock bonus claims</span>
            </>
          )}
        </div>
      </div>

      <div className="app-card p-5 space-y-3">
        <h3 className="text-sm font-bold text-slate-900">How Daily Bonus Works</h3>
        <div className="space-y-2.5 text-sm text-slate-600">
          <div className="flex items-start gap-2.5">
            <span className="mt-1 h-2 w-2 shrink-0 rounded-full bg-amber-500" />
            <span>Every verified account receives ₹{bonusAmount} per {cooldownHours}-hour cycle.</span>
          </div>
          <div className="flex items-start gap-2.5">
            <span className="mt-1 h-2 w-2 shrink-0 rounded-full bg-blue-500" />
            <span>Claims credit immediately and count toward your ₹{config.withdraw_amount || 10} withdrawal goal.</span>
          </div>
          <div className="flex items-start gap-2.5">
            <span className="mt-1 h-2 w-2 shrink-0 rounded-full bg-emerald-500" />
            <span>If you have a pending channel-leave adjustment, rewards settle it automatically first.</span>
          </div>
        </div>
      </div>
    </div>
  );
};
