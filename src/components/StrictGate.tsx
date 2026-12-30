import React, { useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  UserCheck,
} from 'lucide-react';
import type { GateState } from '../types';

interface StrictGateProps {
  gate: GateState;
  isPreviewMode: boolean;
  previewTgId: number;
  loading: boolean;
  onJoinPreviewChannel?: (chatId: string) => Promise<void>;
  onConfirmAllPreview?: () => Promise<void>;
  onVerifyChannels: () => Promise<void>;
  onVerifyDevice: () => Promise<void>;
  onSwitchPreviewUser?: (tgId: number) => void;
}

export const StrictGate: React.FC<StrictGateProps> = ({
  gate,
  isPreviewMode,
  previewTgId,
  loading,
  onJoinPreviewChannel,
  onConfirmAllPreview,
  onVerifyChannels,
  onVerifyDevice,
  onSwitchPreviewUser,
}) => {
  const [busyId, setBusyId] = useState<string | null>(null);

  const handleJoin = async (chatId: string, inviteLink: string) => {
    setBusyId(chatId);
    try {
      if (isPreviewMode && onJoinPreviewChannel) {
        await onJoinPreviewChannel(chatId);
      } else {
        const tg = (window as unknown as { Telegram?: { WebApp?: { openTelegramLink?: (url: string) => void } } }).Telegram?.WebApp;
        if (tg?.openTelegramLink && inviteLink.startsWith('https://t.me/')) {
          tg.openTelegramLink(inviteLink);
        } else {
          window.open(inviteLink, '_blank', 'noopener,noreferrer');
        }
      }
    } finally {
      setBusyId(null);
    }
  };

  const deviceNeeded = gate.device_verify_enabled !== false && !gate.device_verified;
  const channelsNeeded = !gate.channels_passed && gate.missing_channels.length > 0;

  return (
    <div className="min-h-screen flex items-center justify-center px-4 py-10">
      <div className="w-full max-w-md space-y-5 animate-rise">
        <div className="text-center space-y-2">
          <div className="inline-flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-emerald-500 to-blue-600 text-white shadow-lg shadow-emerald-500/20 mx-auto">
            <Sparkles className="h-7 w-7" />
          </div>
          <h1 className="text-2xl font-bold tracking-tight brand-gradient-text">CASH RC 2027</h1>
          <p className="text-sm text-slate-600">
            Complete the quick access checks below to unlock your rewards wallet.
          </p>
        </div>

        <div className="app-card p-5 space-y-5">
          {/* Step 1: Required Channels */}
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <span
                  className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-bold ${
                    !channelsNeeded
                      ? 'bg-emerald-100 text-emerald-700'
                      : 'bg-blue-100 text-blue-700'
                  }`}
                >
                  {!channelsNeeded ? <CheckCircle2 className="h-4 w-4" /> : '1'}
                </span>
                <span className="font-semibold text-slate-900">Join Official Channels</span>
              </div>
              <span
                className={`text-xs font-semibold ${
                  !channelsNeeded ? 'text-emerald-600' : 'text-blue-600'
                }`}
              >
                {!channelsNeeded ? 'Verified' : `${gate.missing_channels.length} left`}
              </span>
            </div>

            {channelsNeeded && (
              <div className="space-y-2.5 pl-1">
                {gate.missing_channels.map((ch) => (
                  <div
                    key={ch.chat_id}
                    className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-sm font-semibold text-slate-900">{ch.title}</p>
                      <p className="truncate text-xs text-slate-500 font-mono">{ch.chat_id}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleJoin(ch.chat_id, ch.invite_link)}
                      disabled={busyId === ch.chat_id || loading}
                      className="inline-flex min-h-[40px] shrink-0 items-center gap-1.5 rounded-xl bg-blue-600 px-3.5 text-xs font-semibold text-white transition hover:bg-blue-700 disabled:opacity-50"
                    >
                      {isPreviewMode ? 'Join' : 'Open'}
                      <ArrowUpRight className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}

                <div className="flex gap-2 pt-1">
                  {isPreviewMode && onConfirmAllPreview && (
                    <button
                      type="button"
                      onClick={onConfirmAllPreview}
                      disabled={loading}
                      className="min-h-[44px] flex-1 rounded-xl border border-emerald-200 bg-emerald-50 px-3 text-sm font-semibold text-emerald-700 transition hover:bg-emerald-100 disabled:opacity-50"
                    >
                      Join All
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={onVerifyChannels}
                    disabled={loading}
                    className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-2 rounded-xl bg-slate-900 px-4 text-sm font-semibold text-white transition hover:bg-slate-800 disabled:opacity-50"
                  >
                    <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
                    Check Membership
                  </button>
                </div>
              </div>
            )}
          </div>

          <div className="border-t border-slate-100" />

          {/* Step 2: Device Shield */}
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <span
                  className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-bold ${
                    !deviceNeeded
                      ? 'bg-emerald-100 text-emerald-700'
                      : channelsNeeded
                        ? 'bg-slate-100 text-slate-400'
                        : 'bg-amber-100 text-amber-700'
                  }`}
                >
                  {!deviceNeeded ? <ShieldCheck className="h-4 w-4" /> : '2'}
                </span>
                <span className="font-semibold text-slate-900">Device Shield Verification</span>
              </div>
              <span
                className={`text-xs font-semibold ${
                  !deviceNeeded
                    ? 'text-emerald-600'
                    : gate.device_status === 'flagged'
                      ? 'text-rose-600'
                      : 'text-amber-600'
                }`}
              >
                {!deviceNeeded ? 'Protected' : gate.device_status === 'flagged' ? 'Flagged' : 'Required'}
              </span>
            </div>

            {deviceNeeded && (
              <div className="space-y-3">
                {gate.device_error ? (
                  <div className="flex items-start gap-2.5 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700">
                    <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                    <span>{gate.device_error}</span>
                  </div>
                ) : (
                  <p className="text-xs text-slate-600 leading-relaxed">
                    One verified device per account keeps payouts fair and protects the Live Funds pool from duplicate claims.
                  </p>
                )}
                <button
                  type="button"
                  onClick={onVerifyDevice}
                  disabled={loading || channelsNeeded}
                  className="inline-flex min-h-[46px] w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 text-sm font-semibold text-white shadow-sm transition hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <ShieldCheck className="h-4 w-4" />
                  Verify This Device
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Browser Preview Only Switcher */}
        {isPreviewMode && onSwitchPreviewUser && (
          <div className="rounded-xl border border-slate-200 bg-white/80 p-3.5 text-center space-y-2">
            <div className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500">
              <UserCheck className="h-3.5 w-3.5" />
              Preview Account
            </div>
            <div className="flex justify-center gap-2">
              {[
                { id: 8838351233, label: 'Aarav (₹14)' },
                { id: 704112890, label: 'Neha (₹7)' },
              ].map((acct) => (
                <button
                  key={acct.id}
                  type="button"
                  onClick={() => onSwitchPreviewUser(acct.id)}
                  className={`min-h-[36px] rounded-lg px-3 text-xs font-semibold transition ${
                    previewTgId === acct.id
                      ? 'bg-blue-600 text-white'
                      : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                  }`}
                >
                  {acct.label}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
