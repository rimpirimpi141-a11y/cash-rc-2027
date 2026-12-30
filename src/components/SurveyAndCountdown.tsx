import React, { useEffect, useState } from 'react';
import {
  ArrowRight,
  CalendarClock,
  CheckCircle2,
  Gift,
  ShieldCheck,
  Sparkles,
  Ticket,
  Users,
  Wallet,
} from 'lucide-react';
import type { AppConfig, AppTab, BonusStatus, SurveyData, UserProfile } from '../types';

interface SurveyAndCountdownProps {
  user: UserProfile;
  config: AppConfig;
  bonus: BonusStatus | null;
  survey: SurveyData | null;
  onSubmitSurvey: (answers: { q1: string; q2: string; q3: string; q4: string; q5: string }) => Promise<void>;
  onNavigate: (tab: AppTab) => void;
}

const QUESTIONS: Array<{ key: 'q1' | 'q2' | 'q3' | 'q4' | 'q5'; title: string; options: string[] }> = [
  {
    key: 'q1',
    title: 'Your biggest goal for 2027?',
    options: ['Level up gaming', 'Build daily income', 'Learn new skills', 'Travel & fun'],
  },
  {
    key: 'q2',
    title: 'Favorite reward type?',
    options: ['Play Store Codes', 'Daily Bonus drops', 'Gift Code events', 'Referral rewards'],
  },
  {
    key: 'q3',
    title: 'How often do you check rewards?',
    options: ['Every morning', 'Twice a day', 'Evenings only', 'Weekends'],
  },
  {
    key: 'q4',
    title: 'How many friends will you invite?',
    options: ['1–3 friends', '4–10 friends', '10+ squad', 'Just exploring'],
  },
  {
    key: 'q5',
    title: 'Ready for the 2027 launch drops?',
    options: ['All in!', 'Ready to claim', 'Saving up first', 'Let’s go!'],
  },
];

function getCountdownTo2027() {
  const target = new Date('2027-01-01T00:00:00').getTime();
  const diff = Math.max(0, target - Date.now());
  const days = Math.floor(diff / 86400000);
  const hours = Math.floor((diff % 86400000) / 3600000);
  const mins = Math.floor((diff % 3600000) / 60000);
  const secs = Math.floor((diff % 60000) / 1000);
  return { days, hours, mins, secs, reached: diff === 0 };
}

export const SurveyAndCountdown: React.FC<SurveyAndCountdownProps> = ({
  user,
  config,
  bonus,
  survey,
  onSubmitSurvey,
  onNavigate,
}) => {
  const [step, setStep] = useState(0);
  const [answers, setAnswers] = useState<Record<string, string>>({
    q1: survey?.q1 || '',
    q2: survey?.q2 || '',
    q3: survey?.q3 || '',
    q4: survey?.q4 || '',
    q5: survey?.q5 || '',
  });
  const [submitting, setSubmitting] = useState(false);
  const [animatingYear, setAnimatingYear] = useState(false);
  const [displayYear, setDisplayYear] = useState(user.survey_completed ? '2027' : '2026');
  const [countdown, setCountdown] = useState(getCountdownTo2027);

  useEffect(() => {
    const t = window.setInterval(() => setCountdown(getCountdownTo2027()), 1000);
    return () => window.clearInterval(t);
  }, []);

  useEffect(() => {
    if (user.survey_completed && !animatingYear) {
      setDisplayYear('2027');
    }
  }, [user.survey_completed, animatingYear]);

  const handleSelect = async (key: string, value: string) => {
    const next = { ...answers, [key]: value };
    setAnswers(next);

    if (step < QUESTIONS.length - 1) {
      setStep(step + 1);
      return;
    }

    setSubmitting(true);
    try {
      await onSubmitSurvey({
        q1: next.q1,
        q2: next.q2,
        q3: next.q3,
        q4: next.q4,
        q5: next.q5,
      });
      setAnimatingYear(true);
      setTimeout(() => setDisplayYear('2027'), 380);
      setTimeout(() => setAnimatingYear(false), 950);
    } finally {
      setSubmitting(false);
    }
  };

  const withdrawAmt = config.withdraw_amount || 10;
  const availablePayouts = Math.max(0, Math.floor(config.total_funds / Math.max(1, config.net_rc_value || withdrawAmt)));
  const progressPct = Math.min(100, Math.round((user.balance / Math.max(1, withdrawAmt)) * 100));

  return (
    <div className="space-y-5 animate-rise">
      {/* Wallet Hero + Live Funds Grid */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="app-card p-5 md:col-span-2 bg-gradient-to-br from-emerald-50/90 via-white to-blue-50/70">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-1">
              <p className="text-xs font-semibold uppercase tracking-wider text-emerald-700">
                Available Balance
              </p>
              <p className="font-mono text-4xl font-bold tracking-tight text-slate-900 tabular-nums">
                ₹{user.balance}
              </p>
              <p className="text-xs text-slate-600">
                {user.balance >= withdrawAmt
                  ? `Ready to withdraw ₹${withdrawAmt} Play Store code`
                  : `₹${Math.max(0, withdrawAmt - user.balance)} more to unlock ₹${withdrawAmt} payout`}
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('withdraw')}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-emerald-600 px-4 text-sm font-semibold text-white shadow-sm transition hover:bg-emerald-700"
            >
              <Wallet className="h-4 w-4" />
              Withdraw ₹{withdrawAmt}
            </button>
          </div>

          {/* Payout progress bar */}
          <div className="mt-5 space-y-1.5">
            <div className="flex items-center justify-between text-xs font-medium text-slate-600">
              <span>Next Payout Goal</span>
              <span className="font-mono tabular-nums text-slate-900">
                ₹{Math.min(user.balance, withdrawAmt)} / ₹{withdrawAmt} ({progressPct}%)
              </span>
            </div>
            <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-200/80">
              <div
                className="h-full rounded-full bg-gradient-to-r from-emerald-500 to-blue-500 transition-all duration-300"
                style={{ width: `${progressPct}%` }}
              />
            </div>
          </div>

          <div className="mt-4 grid grid-cols-3 gap-3 border-t border-slate-200/70 pt-4 text-center sm:text-left">
            <div>
              <p className="text-[11px] font-medium text-slate-500">Total Earned</p>
              <p className="font-mono text-base font-bold text-slate-900 tabular-nums">₹{user.total_earned}</p>
            </div>
            <div>
              <p className="text-[11px] font-medium text-slate-500">Withdrawn</p>
              <p className="font-mono text-base font-bold text-blue-700 tabular-nums">₹{user.total_withdrawn}</p>
            </div>
            <div>
              <p className="text-[11px] font-medium text-slate-500">Referrals</p>
              <p className="font-mono text-base font-bold text-violet-700 tabular-nums">{user.refer_count}</p>
            </div>
          </div>
        </div>

        {/* Live Funds Pool Card */}
        <div className="app-card p-5 flex flex-col justify-between bg-gradient-to-br from-blue-600 to-indigo-700 text-white border-transparent shadow-md shadow-blue-600/15">
          <div className="space-y-1">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wider text-blue-100">
                Live Funds Pool
              </span>
              <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-300">
                <span className="h-2 w-2 rounded-full bg-emerald-400" />
                Live
              </span>
            </div>
            <p className="font-mono text-3xl font-bold tabular-nums pt-1">
              ₹{config.total_funds.toLocaleString('en-IN')}
            </p>
            <p className="text-xs text-blue-100">
              {availablePayouts} payouts of ₹{withdrawAmt} available now
            </p>
          </div>
          <div className="mt-4 flex items-center justify-between rounded-xl bg-white/12 px-3 py-2.5 text-xs">
            <span className="inline-flex items-center gap-1.5 text-blue-50">
              <ShieldCheck className="h-3.5 w-3.5 text-emerald-300" />
              Admin-verified pool
            </span>
            <button
              type="button"
              onClick={() => onNavigate('withdraw')}
              className="font-semibold text-white underline-offset-2 hover:underline"
            >
              Details
            </button>
          </div>
        </div>
      </div>

      {/* Quick Actions */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <button
          type="button"
          onClick={() => onNavigate('bonus')}
          className="app-card p-4 text-left transition hover:border-amber-300 hover:shadow-md min-h-[84px]"
        >
          <div className="flex items-center justify-between">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-amber-100 text-amber-700">
              <Gift className="h-5 w-5" />
            </span>
            {bonus?.canClaim && (
              <span className="text-[11px] font-bold text-emerald-600">Ready</span>
            )}
          </div>
          <p className="mt-2.5 text-sm font-semibold text-slate-900">Daily Bonus</p>
          <p className="text-xs text-slate-500 font-mono tabular-nums">+₹{config.bonus_amount} / {config.bonus_cooldown_hours}h</p>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('refer')}
          className="app-card p-4 text-left transition hover:border-blue-300 hover:shadow-md min-h-[84px]"
        >
          <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-blue-100 text-blue-700">
            <Users className="h-5 w-5" />
          </span>
          <p className="mt-2.5 text-sm font-semibold text-slate-900">Invite Friends</p>
          <p className="text-xs text-slate-500 font-mono tabular-nums">+₹{config.refer_bonus} per refer</p>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('giftcode')}
          className="app-card p-4 text-left transition hover:border-violet-300 hover:shadow-md min-h-[84px]"
        >
          <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-violet-100 text-violet-700">
            <Ticket className="h-5 w-5" />
          </span>
          <p className="mt-2.5 text-sm font-semibold text-slate-900">Gift Code</p>
          <p className="text-xs text-slate-500">Redeem drops</p>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('withdraw')}
          className="app-card p-4 text-left transition hover:border-emerald-300 hover:shadow-md min-h-[84px]"
        >
          <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-100 text-emerald-700">
            <Wallet className="h-5 w-5" />
          </span>
          <p className="mt-2.5 text-sm font-semibold text-slate-900">Withdraw</p>
          <p className="text-xs text-slate-500 font-mono tabular-nums">₹{withdrawAmt} RC code</p>
        </button>
      </div>

      {/* 5-Question 2027 Survey OR Countdown */}
      {!user.survey_completed || animatingYear ? (
        <div className="app-card p-5 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-violet-100 text-violet-700">
                <Sparkles className="h-5 w-5" />
              </span>
              <div>
                <h2 className="text-base font-bold text-slate-900">Quick 2027 Check-In</h2>
                <p className="text-xs text-slate-500">Answer 5 quick questions to unlock the 2027 countdown</p>
              </div>
            </div>
            <span className="font-mono text-xs font-bold text-violet-700 tabular-nums">
              {Math.min(step + 1, QUESTIONS.length)}/{QUESTIONS.length}
            </span>
          </div>

          <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
            <div
              className="h-full rounded-full bg-violet-600 transition-all duration-300"
              style={{ width: `${((step + 1) / QUESTIONS.length) * 100}%` }}
            />
          </div>

          {animatingYear ? (
            <div className="py-6 text-center space-y-1">
              <p className="text-xs font-semibold uppercase tracking-widest text-violet-600">
                Transitioning
              </p>
              <p className="font-display text-5xl font-bold brand-gradient-text animate-flip-year">
                {displayYear}
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              <p className="text-sm font-semibold text-slate-900">{QUESTIONS[step].title}</p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {QUESTIONS[step].options.map((opt) => (
                  <button
                    key={opt}
                    type="button"
                    disabled={submitting}
                    onClick={() => handleSelect(QUESTIONS[step].key, opt)}
                    className="flex min-h-[46px] items-center justify-between rounded-xl border border-slate-200 bg-slate-50 px-4 text-left text-sm font-medium text-slate-800 transition hover:border-violet-400 hover:bg-violet-50 hover:text-violet-900 disabled:opacity-50"
                  >
                    <span>{opt}</span>
                    <ArrowRight className="h-4 w-4 text-slate-400" />
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      ) : (
        <div className="app-card p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-100 text-emerald-700">
                <CalendarClock className="h-5 w-5" />
              </span>
              <div>
                <h2 className="text-base font-bold text-slate-900">New Year 2027 Countdown</h2>
                <p className="text-xs text-slate-500 flex items-center gap-1">
                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                  Check-in saved for 2027
                </p>
              </div>
            </div>
            <span className="font-display text-2xl font-bold brand-gradient-text">2027</span>
          </div>

          {countdown.reached ? (
            <div className="rounded-xl bg-emerald-50 border border-emerald-200 p-4 text-center">
              <p className="text-base font-bold text-emerald-800">Happy New Year 2027!</p>
              <p className="text-xs text-emerald-700 mt-1">All live drops and daily bonuses are active.</p>
            </div>
          ) : (
            <div className="grid grid-cols-4 gap-2.5">
              {[
                { label: 'Days', value: countdown.days },
                { label: 'Hours', value: countdown.hours },
                { label: 'Mins', value: countdown.mins },
                { label: 'Secs', value: countdown.secs },
              ].map((item) => (
                <div
                  key={item.label}
                  className="rounded-xl border border-slate-200 bg-slate-50 py-3 px-2 text-center"
                >
                  <p className="font-mono text-2xl font-bold text-slate-900 tabular-nums">
                    {String(item.value).padStart(2, '0')}
                  </p>
                  <p className="text-[11px] font-medium text-slate-500 mt-0.5">{item.label}</p>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
