import { ArrowRight, CheckCircle2, Gift, Share2, Wallet } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { AppConfig, AppTab, SurveyData, UserProfile } from '../types';

interface SurveyAndCountdownProps {
  user: UserProfile;
  config: AppConfig;
  survey: SurveyData | null;
  onSaveSurvey: (data: SurveyData) => Promise<void>;
  onNavigate: (tab: AppTab) => void;
}

const SURVEY_QUESTIONS = [
  {
    key: 'q1' as const,
    question: 'What is your top personal goal for 2027?',
    options: ['Learn a new skill', 'Build income streams', 'Health & fitness', 'Travel & explore'],
  },
  {
    key: 'q2' as const,
    question: 'How do you plan to spend your Play Store rewards?',
    options: ['Games & in-app items', 'Apps & productivity', 'Movies & books', 'Save for later'],
  },
  {
    key: 'q3' as const,
    question: 'What excites you most about 2027 tech?',
    options: ['Mobile gaming', 'Creator tools', 'Smart apps', 'Digital communities'],
  },
  {
    key: 'q4' as const,
    question: 'How often will you check in for new giftcodes?',
    options: ['Every day', 'A few times a week', 'Weekends only', 'On major drops'],
  },
  {
    key: 'q5' as const,
    question: 'Pick your 2027 motto:',
    options: ['Stay consistent', 'Build something real', 'Level up daily', 'Enjoy the journey'],
  },
];

function getCountdownParts(targetMs: number) {
  const diff = Math.max(0, targetMs - Date.now());
  const days = Math.floor(diff / (1000 * 60 * 60 * 24));
  const hours = Math.floor((diff / (1000 * 60 * 60)) % 24);
  const minutes = Math.floor((diff / (1000 * 60)) % 60);
  const seconds = Math.floor((diff / 1000) % 60);
  return { days, hours, minutes, seconds, reached: diff === 0 };
}

export function SurveyAndCountdown({
  user,
  config,
  survey,
  onSaveSurvey,
  onNavigate,
}: SurveyAndCountdownProps) {
  const [step, setStep] = useState(0);
  const [answers, setAnswers] = useState<SurveyData>({
    q1: survey?.q1 || '',
    q2: survey?.q2 || '',
    q3: survey?.q3 || '',
    q4: survey?.q4 || '',
    q5: survey?.q5 || '',
  });
  const [saving, setSaving] = useState(false);
  const [showTransition, setShowTransition] = useState(false);
  const [displayYear, setDisplayYear] = useState(user.survey_completed ? '2027' : '2026');
  const [revisitSurvey, setRevisitSurvey] = useState(false);

  const target2027 = new Date('2027-01-01T00:00:00').getTime();
  const [countdown, setCountdown] = useState(() => getCountdownParts(target2027));

  useEffect(() => {
    const id = window.setInterval(() => setCountdown(getCountdownParts(target2027)), 1000);
    return () => window.clearInterval(id);
  }, [target2027]);

  const activeQuestion = SURVEY_QUESTIONS[step];

  const handleSelectOption = async (opt: string) => {
    const updated = { ...answers, [activeQuestion.key]: opt };
    setAnswers(updated);

    if (step < SURVEY_QUESTIONS.length - 1) {
      setStep((s) => s + 1);
      return;
    }

    setSaving(true);
    try {
      await onSaveSurvey(updated);
      setRevisitSurvey(false);
      setShowTransition(true);
      setDisplayYear('2026');
      window.setTimeout(() => setDisplayYear('2027'), 420);
      window.setTimeout(() => setShowTransition(false), 1800);
    } finally {
      setSaving(false);
    }
  };

  // Show 5-question survey on homepage until completed (or when user replays it)
  if (!user.survey_completed || revisitSurvey) {
    return (
      <div className="space-y-6 animate-rise">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="text-xs font-medium text-cyan-300 tracking-wide">
              New Year 2027 Check-In · Question {step + 1} of 5
            </p>
            <h1 className="mt-1 text-3xl sm:text-4xl font-bold tracking-tight text-slate-100">
              What will you do in 2027?
            </h1>
          </div>
          {user.survey_completed && (
            <button
              type="button"
              onClick={() => setRevisitSurvey(false)}
              className="text-xs font-medium text-slate-400 hover:text-slate-100 underline underline-offset-4 cursor-pointer"
            >
              Back to countdown
            </button>
          )}
        </div>

        {/* Progress strip */}
        <div className="grid grid-cols-5 gap-2">
          {SURVEY_QUESTIONS.map((q, idx) => (
            <button
              key={q.key}
              type="button"
              onClick={() => setStep(idx)}
              aria-label={`Go to question ${idx + 1}`}
              className={`h-1.5 rounded-full transition-colors cursor-pointer ${
                idx < step
                  ? 'bg-emerald-400'
                  : idx === step
                    ? 'rgb-line'
                    : 'bg-white/10'
              }`}
            />
          ))}
        </div>

        <div className="rgb-frame p-6 sm:p-8 space-y-6">
          <h2 className="text-xl sm:text-2xl font-semibold text-slate-100">
            {activeQuestion.question}
          </h2>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {activeQuestion.options.map((opt) => {
              const selected = answers[activeQuestion.key] === opt;
              return (
                <button
                  key={opt}
                  type="button"
                  disabled={saving}
                  onClick={() => handleSelectOption(opt)}
                  className={`group flex items-center justify-between gap-3 px-4 py-4 min-h-[56px] text-left rounded-xl border transition-all cursor-pointer ${
                    selected
                      ? 'bg-cyan-400/15 border-cyan-400/60 text-cyan-100'
                      : 'bg-white/[0.03] border-white/10 text-slate-200 hover:bg-white/[0.07] hover:border-white/25'
                  }`}
                >
                  <span className="text-sm font-medium">{opt}</span>
                  <ArrowRight className="w-4 h-4 text-slate-500 group-hover:text-cyan-300 group-hover:translate-x-0.5 transition-transform shrink-0" />
                </button>
              );
            })}
          </div>

          <div className="flex items-center justify-between pt-2">
            <button
              type="button"
              disabled={step === 0 || saving}
              onClick={() => setStep((s) => Math.max(0, s - 1))}
              className="text-xs font-medium text-slate-400 hover:text-slate-100 disabled:opacity-30 min-h-[40px] px-2 cursor-pointer"
            >
              Previous
            </button>
            <span className="text-xs text-slate-500">
              {saving ? 'Saving your 2027 plan...' : 'Select an answer to continue'}
            </span>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6 animate-rise">
      {/* 2026 -> 2027 Transition Hero & Pure Visual Live Countdown */}
      <div className="rgb-frame p-6 sm:p-10 text-center overflow-hidden">
        <div className="absolute inset-0 pointer-events-none opacity-40 rgb-ring"
          style={{
            background:
              'radial-gradient(circle at 50% 35%, rgba(34,211,238,0.18), rgba(167,139,250,0.10) 40%, transparent 70%)',
          }}
        />
        <div className="relative space-y-5">
          <div className="flex items-center justify-center gap-3 text-xs font-medium text-slate-400">
            <span>2026</span>
            <span aria-hidden="true" className="text-cyan-400">→</span>
            <span className="text-emerald-300">2027 Launch Countdown</span>
          </div>

          <div
            className={`font-display text-6xl sm:text-8xl font-bold tracking-tight rgb-text leading-none ${
              showTransition ? 'animate-flip-year' : ''
            }`}
          >
            {displayYear}
          </div>

          <p className="text-sm text-slate-400 max-w-md mx-auto">
            {countdown.reached
              ? 'Happy New Year 2027. Your rewards vault and giftcode drops are open.'
              : 'Live visual countdown to New Year 2027.'}
          </p>

          {/* Pure visual live countdown timer (no fake payout logic) */}
          <div className="grid grid-cols-4 gap-2.5 sm:gap-4 max-w-xl mx-auto pt-2">
            {[
              { label: 'Days', value: countdown.days },
              { label: 'Hours', value: countdown.hours },
              { label: 'Minutes', value: countdown.minutes },
              { label: 'Seconds', value: countdown.seconds },
            ].map((unit) => (
              <div
                key={unit.label}
                className="rounded-xl bg-black/45 border border-white/10 py-3.5 sm:py-5 px-2"
              >
                <div className="font-mono tabular-nums text-2xl sm:text-4xl font-bold text-white">
                  {String(unit.value).padStart(2, '0')}
                </div>
                <div className="text-[11px] sm:text-xs text-slate-400 mt-1">{unit.label}</div>
              </div>
            ))}
          </div>

          <div className="pt-2 flex flex-wrap items-center justify-center gap-3">
            <button
              type="button"
              onClick={() => {
                setStep(0);
                setRevisitSurvey(true);
              }}
              className="text-xs font-medium text-slate-400 hover:text-cyan-300 transition-colors cursor-pointer"
            >
              Update 2027 survey answers
            </button>
          </div>
        </div>
      </div>

      {/* Vault Summary Metrics */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <div className="rounded-2xl bg-[#0c101b] border border-white/10 p-4 sm:p-5">
          <p className="text-xs text-slate-400">Available Balance</p>
          <p className="mt-1.5 font-mono tabular-nums text-2xl sm:text-3xl font-bold text-white">
            ₹{user.balance}
          </p>
          <p className="mt-1 text-xs text-slate-500">Min payout ₹{config.min_withdraw}</p>
        </div>
        <div className="rounded-2xl bg-[#0c101b] border border-white/10 p-4 sm:p-5">
          <p className="text-xs text-slate-400">Total Earned</p>
          <p className="mt-1.5 font-mono tabular-nums text-2xl sm:text-3xl font-bold text-emerald-300">
            ₹{user.total_earned}
          </p>
          <p className="mt-1 text-xs text-slate-500">Signup ₹{config.signup_bonus} · Refer ₹{config.refer_bonus}</p>
        </div>
        <div className="rounded-2xl bg-[#0c101b] border border-white/10 p-4 sm:p-5">
          <p className="text-xs text-slate-400">Verified Referrals</p>
          <p className="mt-1.5 font-mono tabular-nums text-2xl sm:text-3xl font-bold text-cyan-300">
            {user.refer_count}
          </p>
          <p className="mt-1 text-xs text-slate-500">{config.leave_window_hours}h retention guard</p>
        </div>
        <div className="rounded-2xl bg-[#0c101b] border border-white/10 p-4 sm:p-5">
          <p className="text-xs text-slate-400">Platform Pool</p>
          <p className="mt-1.5 font-mono tabular-nums text-2xl sm:text-3xl font-bold text-fuchsia-300">
            ₹{config.total_funds.toLocaleString('en-IN')}
          </p>
          <p className="mt-1 text-xs text-slate-500 flex items-center gap-1">
            <CheckCircle2 className="w-3 h-3 text-emerald-400" />
            <span>Device verified</span>
          </p>
        </div>
      </div>

      {/* Quick Actions */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 sm:gap-4">
        <button
          type="button"
          onClick={() => onNavigate('refer')}
          className="flex items-center justify-between gap-3 p-4 rounded-2xl bg-[#0c101b] border border-white/10 hover:border-cyan-400/40 transition-colors text-left cursor-pointer"
        >
          <div className="flex items-center gap-3">
            <Share2 className="w-5 h-5 text-cyan-300 shrink-0" />
            <div>
              <p className="text-sm font-semibold text-slate-100">Invite Friends</p>
              <p className="text-xs text-slate-400">Earn ₹{config.refer_bonus} per verified join</p>
            </div>
          </div>
          <ArrowRight className="w-4 h-4 text-slate-500" />
        </button>

        <button
          type="button"
          onClick={() => onNavigate('withdraw')}
          className="flex items-center justify-between gap-3 p-4 rounded-2xl bg-[#0c101b] border border-white/10 hover:border-emerald-400/40 transition-colors text-left cursor-pointer"
        >
          <div className="flex items-center gap-3">
            <Wallet className="w-5 h-5 text-emerald-300 shrink-0" />
            <div>
              <p className="text-sm font-semibold text-slate-100">Withdraw Code</p>
              <p className="text-xs text-slate-400">Redeem from ₹{config.min_withdraw} balance</p>
            </div>
          </div>
          <ArrowRight className="w-4 h-4 text-slate-500" />
        </button>

        <button
          type="button"
          onClick={() => onNavigate('giftcode')}
          className="flex items-center justify-between gap-3 p-4 rounded-2xl bg-[#0c101b] border border-white/10 hover:border-fuchsia-400/40 transition-colors text-left cursor-pointer"
        >
          <div className="flex items-center gap-3">
            <Gift className="w-5 h-5 text-fuchsia-300 shrink-0" />
            <div>
              <p className="text-sm font-semibold text-slate-100">Redeem Giftcode</p>
              <p className="text-xs text-slate-400">Apply drop codes instantly</p>
            </div>
          </div>
          <ArrowRight className="w-4 h-4 text-slate-500" />
        </button>
      </div>
    </div>
  );
}
