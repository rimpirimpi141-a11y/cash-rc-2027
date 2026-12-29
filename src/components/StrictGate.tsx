import { CheckCircle2, ExternalLink, Lock, ShieldCheck, Smartphone } from 'lucide-react';
import { useState } from 'react';
import type { ForceChannel, GateState } from '../types';

interface StrictGateProps {
  gate: GateState;
  isTelegramEnv: boolean;
  loading: boolean;
  error: string | null;
  onJoinChannel: (chatId: string) => Promise<void>;
  onConfirmAllChannels: () => Promise<void>;
  onVerifyDevice: () => Promise<void>;
  onSwitchPreviewUser: (tgId: number) => Promise<void>;
  currentTgId: number;
}

export function StrictGate({
  gate,
  isTelegramEnv,
  loading,
  error,
  onJoinChannel,
  onConfirmAllChannels,
  onVerifyDevice,
  onSwitchPreviewUser,
  currentTgId,
}: StrictGateProps) {
  const [openedChannels, setOpenedChannels] = useState<Record<string, boolean>>({});
  const channelsMissing = gate.missing_channels || [];
  const stepOneDone = gate.channels_passed;
  const stepTwoDone = gate.device_verified || gate.device_verify_enabled === false;

  const handleOpenAndMark = async (ch: ForceChannel) => {
    setOpenedChannels((prev) => ({ ...prev, [ch.chat_id]: true }));
    await onJoinChannel(ch.chat_id);
  };

  return (
    <div className="min-h-screen w-full px-4 py-8 sm:px-6 lg:py-12 flex items-center justify-center">
      <div className="w-full max-w-2xl animate-rise">
        <div className="text-center mb-8">
          <div className="inline-flex items-center gap-2 text-xs font-medium text-cyan-300 tracking-wide mb-3">
            <Lock className="w-3.5 h-3.5" />
            <span>Access Verification Required</span>
          </div>
          <h1 className="text-4xl sm:text-5xl font-bold tracking-tight rgb-text">
            CASH RC 2027
          </h1>
          <p className="mt-3 text-sm sm:text-base text-slate-400 max-w-md mx-auto leading-relaxed">
            Complete channel membership and device verification to unlock your New Year 2027 rewards vault.
          </p>
        </div>

        <div className="rgb-frame p-5 sm:p-8 space-y-7">
          {/* Step 1: App Open Force Channels */}
          <section className="space-y-4">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2 className="text-lg font-semibold text-slate-100">
                  01. Required Channel Membership
                </h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  Join each active channel below, then verify membership.
                </p>
              </div>
              <span
                className={`text-xs font-medium whitespace-nowrap shrink-0 flex items-center gap-1.5 ${
                  stepOneDone ? 'text-emerald-400' : 'text-amber-300'
                }`}
              >
                {stepOneDone ? (
                  <>
                    <CheckCircle2 className="w-4 h-4" />
                    Verified
                  </>
                ) : (
                  `${channelsMissing.length} remaining`
                )}
              </span>
            </div>

            {!stepOneDone && (
              <div className="divide-y divide-white/8 border border-white/10 rounded-xl overflow-hidden bg-black/25">
                {channelsMissing.map((ch) => (
                  <div
                    key={ch.id}
                    className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5 min-h-[60px]"
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-slate-100 truncate">{ch.title}</p>
                      <p className="text-xs font-mono text-slate-400 truncate">{ch.chat_id}</p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <a
                        href={ch.invite_link}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 px-3 py-2 min-h-[40px] text-xs font-medium text-slate-200 bg-white/8 hover:bg-white/14 rounded-lg transition-colors whitespace-nowrap"
                      >
                        <span>Open</span>
                        <ExternalLink className="w-3.5 h-3.5" />
                      </a>
                      <button
                        type="button"
                        disabled={loading}
                        onClick={() => handleOpenAndMark(ch)}
                        className="px-3.5 py-2 min-h-[40px] text-xs font-semibold text-slate-950 bg-cyan-400 hover:bg-cyan-300 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
                      >
                        {openedChannels[ch.chat_id] ? 'Confirm' : 'Mark Joined'}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {!stepOneDone && channelsMissing.length > 1 && (
              <button
                type="button"
                disabled={loading}
                onClick={onConfirmAllChannels}
                className="w-full min-h-[46px] px-4 py-2.5 text-sm font-semibold text-slate-950 bg-gradient-to-r from-cyan-400 via-emerald-400 to-cyan-300 hover:brightness-110 disabled:opacity-50 rounded-xl transition cursor-pointer"
              >
                {loading ? 'Checking Membership...' : 'Verify All Joined Channels'}
              </button>
            )}
          </section>

          <div className="h-px bg-white/8" />

          {/* Step 2: Device Fingerprint Check */}
          <section className="space-y-4">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2 className="text-lg font-semibold text-slate-100">
                  02. Device Fingerprint Verification
                </h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  One verified account per device protects referral fairness and prevents duplicate claims.
                </p>
              </div>
              <span
                className={`text-xs font-medium whitespace-nowrap shrink-0 flex items-center gap-1.5 ${
                  stepTwoDone ? 'text-emerald-400' : 'text-slate-400'
                }`}
              >
                {stepTwoDone ? (
                  <>
                    <ShieldCheck className="w-4 h-4" />
                    Verified
                  </>
                ) : (
                  'Pending'
                )}
              </span>
            </div>

            {gate.device_error && (
              <div className="p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-200 leading-relaxed">
                {gate.device_error}
              </div>
            )}

            {!stepTwoDone && (
              <button
                type="button"
                disabled={loading || !stepOneDone}
                onClick={onVerifyDevice}
                className="w-full min-h-[48px] flex items-center justify-center gap-2 px-4 py-3 text-sm font-semibold text-white bg-gradient-to-r from-violet-500 via-fuchsia-500 to-rose-500 hover:brightness-110 disabled:opacity-40 disabled:cursor-not-allowed rounded-xl transition cursor-pointer"
              >
                <Smartphone className="w-4 h-4" />
                <span>
                  {loading
                    ? 'Verifying Device...'
                    : stepOneDone
                      ? 'Verify This Device & Unlock App'
                      : 'Complete Step 01 First'}
                </span>
              </button>
            )}
          </section>

          {error && (
            <div className="p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-200">
              {error}
            </div>
          )}
        </div>

        {/* Non-Telegram Preview Account Switcher (hidden automatically inside real Telegram WebApp) */}
        {!isTelegramEnv && (
          <div className="mt-5 flex flex-wrap items-center justify-center gap-2 text-xs text-slate-400">
            <span>Preview mode account:</span>
            <button
              type="button"
              onClick={() => onSwitchPreviewUser(8838351233)}
              className={`px-3 py-1.5 rounded-lg transition-colors cursor-pointer ${
                currentTgId === 8838351233
                  ? 'bg-cyan-400/20 text-cyan-200 border border-cyan-400/40'
                  : 'bg-white/5 text-slate-300 hover:bg-white/10 border border-white/10'
              }`}
            >
              Admin (8838351233)
            </button>
            <button
              type="button"
              onClick={() => onSwitchPreviewUser(901234567)}
              className={`px-3 py-1.5 rounded-lg transition-colors cursor-pointer ${
                currentTgId === 901234567
                  ? 'bg-cyan-400/20 text-cyan-200 border border-cyan-400/40'
                  : 'bg-white/5 text-slate-300 hover:bg-white/10 border border-white/10'
              }`}
            >
              New Member (901234567)
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
