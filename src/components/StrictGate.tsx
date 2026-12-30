import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  Cpu,
  GlobeLock,
  Hash,
  RefreshCw,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import type { GateState } from '../types';

interface StrictGateProps {
  gate: GateState;
  isPreviewMode: boolean;
  loading: boolean;
  onJoinPreviewChannel?: (chatId: string) => Promise<void>;
  onConfirmAllPreview?: () => Promise<void>;
  onVerifyChannels: () => Promise<void>;
  onVerifyDevice: () => Promise<void>;
}

const SCAN_STEPS = [
  { id: 'hash', label: 'Checking hash...', icon: Hash },
  { id: 'vpn', label: 'Checking VPN / Proxy...', icon: GlobeLock },
  { id: 'hw', label: 'Inspecting hardware signals...', icon: Cpu },
] as const;

export const StrictGate: React.FC<StrictGateProps> = ({
  gate,
  isPreviewMode,
  loading,
  onJoinPreviewChannel,
  onConfirmAllPreview,
  onVerifyChannels,
  onVerifyDevice,
}) => {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  const [scanIndex, setScanIndex] = useState(-1);
  const [scanDone, setScanDone] = useState(false);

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

  // Trigger rich animated Device Shield radar scan cleanly once the user taps Verify Device
  const startDeviceScan = async () => {
    if (scanning || loading || channelsNeeded) return;
    setScanning(true);
    setScanDone(false);
    setScanIndex(0);

    await new Promise((r) => setTimeout(r, 650));
    setScanIndex(1);
    await new Promise((r) => setTimeout(r, 700));
    setScanIndex(2);
    await new Promise((r) => setTimeout(r, 700));

    try {
      await onVerifyDevice();
      setScanDone(true);
    } catch {
      setScanDone(false);
    } finally {
      setScanning(false);
    }
  };

  useEffect(() => {
    if (gate.device_status === 'flagged') {
      setScanning(false);
      setScanIndex(-1);
      setScanDone(false);
    }
  }, [gate.device_status]);

  const progressPct = scanDone
    ? 100
    : scanIndex === 0
      ? 33
      : scanIndex === 1
        ? 66
        : scanIndex === 2
          ? 92
          : 0;

  return (
    <div className="min-h-screen flex items-center justify-center px-4 py-10">
      <div className="w-full max-w-md space-y-5 animate-rise">
        <div className="text-center space-y-2">
          <div className="inline-flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-emerald-500 to-blue-600 text-white shadow-lg shadow-emerald-500/20 mx-auto">
            <Sparkles className="h-7 w-7" />
          </div>
          <h1 className="text-2xl font-bold tracking-tight brand-gradient-text">CASH RC 2027</h1>
          <p className="text-sm text-slate-600">
            {channelsNeeded
              ? 'Join required channels first to unlock Device Shield verification.'
              : 'Run your one-time Device Shield scan to unlock rewards & instant payouts.'}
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
                <span className="font-semibold text-slate-900">Force Channel Check</span>
              </div>
              <span
                className={`text-xs font-semibold ${
                  !channelsNeeded ? 'text-emerald-600' : 'text-blue-600'
                }`}
              >
                {!channelsNeeded ? 'Passed' : `${gate.missing_channels.length} left`}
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

          {/* Step 2: Animated Device Shield Radar Gate */}
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <span
                  className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-bold ${
                    !deviceNeeded
                      ? 'bg-emerald-100 text-emerald-700'
                      : channelsNeeded
                        ? 'bg-slate-100 text-slate-400'
                        : 'bg-blue-100 text-blue-700'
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
                      : scanning
                        ? 'text-blue-600'
                        : 'text-amber-600'
                }`}
              >
                {!deviceNeeded
                  ? 'Verified'
                  : gate.device_status === 'flagged'
                    ? 'Flagged'
                    : scanning
                      ? 'Scanning'
                      : 'Required'}
              </span>
            </div>

            {deviceNeeded && (
              <div className="space-y-4">
                {/* Spinning Ring / Radar Scanner */}
                <div className="rounded-2xl border border-slate-200/90 bg-gradient-to-br from-slate-50 via-white to-blue-50/60 p-5 flex flex-col items-center gap-4">
                  <div className="relative flex h-24 w-24 items-center justify-center">
                    {/* Outer radar sweep ring */}
                    <div
                      className={`absolute inset-0 rounded-full border-2 ${
                        gate.device_status === 'flagged'
                          ? 'border-rose-300'
                          : scanning
                            ? 'border-blue-500/20 border-t-blue-600 border-r-emerald-500 animate-spin'
                            : 'border-slate-200'
                      }`}
                    />
                    {/* Middle pulse ring */}
                    <div
                      className={`absolute inset-2.5 rounded-full border ${
                        gate.device_status === 'flagged'
                          ? 'border-rose-200 bg-rose-50/60'
                          : scanning
                            ? 'border-emerald-400/50 bg-emerald-50/50 animate-ping'
                            : 'border-slate-200/80 bg-white'
                      }`}
                      style={scanning ? { animationDuration: '1.6s' } : undefined}
                    />
                    {/* Inner core */}
                    <div
                      className={`relative z-10 flex h-14 w-14 items-center justify-center rounded-full shadow-sm ${
                        gate.device_status === 'flagged'
                          ? 'bg-rose-100 text-rose-600'
                          : scanning
                            ? 'bg-gradient-to-br from-emerald-500 to-blue-600 text-white'
                            : 'bg-slate-900 text-white'
                      }`}
                    >
                      {gate.device_status === 'flagged' ? (
                        <AlertTriangle className="h-6 w-6" />
                      ) : (
                        <ShieldCheck className="h-6 w-6" />
                      )}
                    </div>
                  </div>

                  {/* Live progress bar */}
                  <div className="w-full space-y-2.5">
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-200/80">
                      <div
                        className={`h-full rounded-full transition-all duration-500 ${
                          gate.device_status === 'flagged'
                            ? 'bg-rose-500'
                            : 'bg-gradient-to-r from-emerald-500 to-blue-600'
                        }`}
                        style={{ width: `${progressPct}%` }}
                      />
                    </div>

                    {/* Step-by-step animated checks */}
                    <div className="space-y-2">
                      {SCAN_STEPS.map((step, idx) => {
                        const Icon = step.icon;
                        const active = scanning && scanIndex === idx;
                        const done = scanDone || scanIndex > idx;
                        return (
                          <div
                            key={step.id}
                            className={`flex items-center justify-between rounded-lg px-3 py-2 text-xs transition ${
                              done
                                ? 'bg-emerald-50 text-emerald-800 border border-emerald-200/80'
                                : active
                                  ? 'bg-blue-50 text-blue-800 border border-blue-200'
                                  : 'bg-white text-slate-500 border border-slate-100'
                            }`}
                          >
                            <span className="inline-flex items-center gap-2 font-medium">
                              <Icon className="h-3.5 w-3.5 shrink-0" />
                              {step.label}
                            </span>
                            {done ? (
                              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
                            ) : active ? (
                              <RefreshCw className="h-3.5 w-3.5 text-blue-600 animate-spin shrink-0" />
                            ) : (
                              <span className="h-2 w-2 rounded-full bg-slate-300 shrink-0" />
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>

                {gate.device_error && (
                  <div className="flex items-start gap-2.5 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700">
                    <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                    <span>{gate.device_error}</span>
                  </div>
                )}

                <button
                  type="button"
                  onClick={startDeviceScan}
                  disabled={loading || scanning || channelsNeeded}
                  className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 text-sm font-semibold text-white shadow-sm transition hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {scanning ? (
                    <>
                      <RefreshCw className="h-4 w-4 animate-spin" />
                      Verifying Device...
                    </>
                  ) : (
                    <>
                      <ShieldCheck className="h-4 w-4" />
                      Start Device Shield Scan
                    </>
                  )}
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
