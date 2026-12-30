import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowUpRight,
  CheckCircle2,
  Cpu,
  Fingerprint,
  Loader2,
  RefreshCw,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Wifi,
  XCircle,
} from 'lucide-react';
import {
  apiRequest,
  BOT_HANDLE,
  BOT_LINK,
  closeTelegramWebApp,
  collectDeviceSignals,
  computeDisplayHashPreview,
  getTelegramInitData,
  initTelegramWebApp,
} from './lib/api';
import type { DeviceGateStatus, DeviceVerifyResponse } from './types';

type GateView =
  | 'initializing'
  | 'preview_ready'
  | 'channels_missing'
  | 'already_verified'
  | 'verifying'
  | 'verified'
  | 'blocked';

type StepStatus = 'pending' | 'running' | 'done' | 'failed';

interface CheckStep {
  id: string;
  label: string;
  status: StepStatus;
}

const INITIAL_STEPS: CheckStep[] = [
  { id: 'hash', label: 'Checking hash...', status: 'pending' },
  { id: 'vpn', label: 'Checking VPN / proxy signals...', status: 'pending' },
  { id: 'emulator', label: 'Checking emulator / clone heuristics...', status: 'pending' },
  { id: 'hardware', label: 'Inspecting hardware signals...', status: 'pending' },
];

function wait(ms: number) {
  return new Promise<void>((resolve) => window.setTimeout(resolve, ms));
}

function StepIcon({ id }: { id: string }) {
  switch (id) {
    case 'hash':
      return <Fingerprint className="h-4 w-4 text-slate-500" />;
    case 'vpn':
      return <Wifi className="h-4 w-4 text-slate-500" />;
    case 'emulator':
      return <Smartphone className="h-4 w-4 text-slate-500" />;
    default:
      return <Cpu className="h-4 w-4 text-slate-500" />;
  }
}

export function App() {
  const [view, setView] = useState<GateView>('initializing');
  const [steps, setSteps] = useState<CheckStep[]>(INITIAL_STEPS);
  const [progress, setProgress] = useState(8);
  const [maskedHash, setMaskedHash] = useState('***------');
  const [epoch, setEpoch] = useState<number>(1);
  const [firstName, setFirstName] = useState<string>('');
  const [errorMessage, setErrorMessage] = useState<string>('');
  const [blockedTitle, setBlockedTitle] = useState<string>('Verification Blocked');
  const [previewMode, setPreviewMode] = useState(false);
  const [closingHint, setClosingHint] = useState(false);

  const startedRef = useRef(false);
  const runningVerifyRef = useRef(false);
  const closeTimerRef = useRef<number | null>(null);

  const scheduleAutoClose = useCallback(() => {
    if (closeTimerRef.current !== null) window.clearTimeout(closeTimerRef.current);
    closeTimerRef.current = window.setTimeout(() => {
      const closed = closeTelegramWebApp();
      if (!closed) setClosingHint(true);
    }, 1800);
  }, []);

  const updateStep = useCallback((id: string, status: StepStatus) => {
    setSteps((prev) => prev.map((s) => (s.id === id ? { ...s, status } : s)));
  }, []);

  const runVerification = useCallback(async () => {
    if (runningVerifyRef.current) return;
    runningVerifyRef.current = true;
    setView('verifying');
    setErrorMessage('');
    setSteps(INITIAL_STEPS.map((s) => ({ ...s, status: 'pending' })));
    setProgress(12);

    const signals = collectDeviceSignals();
    const preview = await computeDisplayHashPreview(signals.fingerprint);
    setMaskedHash(preview);

    // Kick off backend verification while the 4 animated checks step through smoothly
    const verifyPromise = apiRequest<DeviceVerifyResponse>('/api/device/verify', {
      method: 'POST',
      body: JSON.stringify({
        initData: getTelegramInitData(),
        ...signals,
      }),
    }).catch(() => ({
      ok: false,
      status: 0,
      data: { ok: false, error: 'Network error while verifying device. Please retry.' } as DeviceVerifyResponse,
    }));

    updateStep('hash', 'running');
    await wait(380);
    updateStep('hash', 'done');
    setProgress(34);

    updateStep('vpn', 'running');
    await wait(420);
    updateStep('vpn', 'done');
    setProgress(58);

    updateStep('emulator', 'running');
    await wait(440);
    updateStep('emulator', signals.emulatorHint || signals.webdriver ? 'failed' : 'done');
    setProgress(80);

    updateStep('hardware', 'running');
    const result = await verifyPromise;
    await wait(320);

    if (result.data.masked_device) {
      setMaskedHash(result.data.masked_device);
    }

    if (result.ok && result.data.ok) {
      setSteps((prev) => prev.map((s) => ({ ...s, status: 'done' })));
      setProgress(100);
      if (typeof result.data.device_epoch === 'number') setEpoch(result.data.device_epoch);
      if (result.data.preview_mode) setPreviewMode(true);
      setView('verified');
      runningVerifyRef.current = false;
      scheduleAutoClose();
      return;
    }

    // Handle blocked / flagged / missing channel states cleanly
    setProgress(100);
    const status = result.data.status;
    if (status === 'channels_missing') {
      setView('channels_missing');
      setErrorMessage(
        result.data.error || `Please return to ${BOT_HANDLE} and join all required channels first.`,
      );
      runningVerifyRef.current = false;
      return;
    }

    updateStep('hardware', 'failed');
    setBlockedTitle(
      status === 'duplicate'
        ? 'Duplicate Device Detected'
        : status === 'flagged'
          ? 'Device Integrity Flagged'
          : 'Verification Failed',
    );
    setErrorMessage(
      result.data.error || 'This device could not pass security verification.',
    );
    setView('blocked');
    runningVerifyRef.current = false;
  }, [scheduleAutoClose, updateStep]);

  const checkGateStatus = useCallback(async () => {
    setView('initializing');
    setErrorMessage('');
    setClosingHint(false);

    try {
      const res = await apiRequest<DeviceGateStatus>('/api/device/status', {
        method: 'POST',
        body: JSON.stringify({ initData: getTelegramInitData() }),
      });

      if (!res.ok || !res.data.ok) {
        setBlockedTitle('Open Inside Telegram');
        setErrorMessage(
          res.data.error || `Launch this one-time verification gate from ${BOT_HANDLE} in Telegram.`,
        );
        setView('blocked');
        return;
      }

      setEpoch(res.data.device_epoch || 1);
      setFirstName(res.data.first_name || '');
      setPreviewMode(Boolean(res.data.preview_mode));

      if (!res.data.channels_passed) {
        setView('channels_missing');
        return;
      }

      if (res.data.already_verified) {
        setProgress(100);
        setView('already_verified');
        scheduleAutoClose();
        return;
      }

      if (res.data.preview_mode) {
        setView('preview_ready');
        return;
      }

      void runVerification();
    } catch {
      setBlockedTitle('Connection Unavailable');
      setErrorMessage('Could not reach the verification service. Please try again in a moment.');
      setView('blocked');
    }
  }, [runVerification, scheduleAutoClose]);

  useEffect(() => {
    if (startedRef.current) return;
    startedRef.current = true;
    initTelegramWebApp();
    void checkGateStatus();
    return () => {
      if (closeTimerRef.current !== null) window.clearTimeout(closeTimerRef.current);
    };
  }, [checkGateStatus]);

  const handleReturnToBot = () => {
    const closed = closeTelegramWebApp();
    if (!closed) {
      window.location.href = BOT_LINK;
    }
  };

  const isSuccess = view === 'verified' || view === 'already_verified';
  const isBlocked = view === 'blocked';
  const isScanning = view === 'initializing' || view === 'verifying';

  return (
    <main className="min-h-screen w-full flex flex-col items-center justify-center px-4 py-8">
      <div className="w-full max-w-[400px] gate-card p-6 sm:p-7 animate-rise">
        {/* Header */}
        <div className="text-center mb-6">
          <div className="text-xs font-semibold uppercase tracking-[0.22em] text-slate-400">
            Device Shield
          </div>
          <h1 className="font-display text-2xl font-bold tracking-tight mt-1 brand-gradient-text">
            CASH RC 2027
          </h1>
          <p className="text-xs text-slate-500 mt-1">
            One-time security verification for {BOT_HANDLE}
          </p>
        </div>

        {/* Concentric Animated Shield Ring */}
        <div className="flex justify-center my-6">
          <div className="relative h-32 w-32 flex items-center justify-center">
            {/* Soft outer pulse halo */}
            <div
              className={`absolute inset-0 rounded-full animate-pulse-halo ${
                isSuccess
                  ? 'bg-emerald-200/70'
                  : isBlocked || view === 'channels_missing'
                    ? 'bg-rose-200/70'
                    : 'bg-blue-200/70'
              }`}
            />

            {/* Outer spinning radar ring */}
            <div
              className={`absolute inset-1 rounded-full border-2 border-transparent ${
                isScanning ? 'animate-radar' : ''
              } ${
                isSuccess
                  ? 'border-t-emerald-500 border-r-emerald-300 border-b-emerald-500 border-l-emerald-300'
                  : isBlocked || view === 'channels_missing'
                    ? 'border-t-rose-500 border-r-rose-300 border-b-rose-500 border-l-rose-300'
                    : 'border-t-emerald-500 border-r-blue-500 border-b-transparent border-l-blue-300'
              }`}
            />

            {/* Inner counter-spinning dashed ring */}
            <div
              className={`absolute inset-4 rounded-full border border-dashed ${
                isScanning ? 'animate-radar-reverse' : ''
              } ${
                isSuccess
                  ? 'border-emerald-300'
                  : isBlocked || view === 'channels_missing'
                    ? 'border-rose-300'
                    : 'border-slate-300'
              }`}
            />

            {/* Center icon disc */}
            <div
              className={`relative h-16 w-16 rounded-2xl flex items-center justify-center shadow-sm border ${
                isSuccess
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-600'
                  : isBlocked || view === 'channels_missing'
                    ? 'bg-rose-50 border-rose-200 text-rose-600'
                    : 'bg-white border-slate-200 text-blue-600'
              }`}
            >
              {isSuccess ? (
                <ShieldCheck className="h-8 w-8" />
              ) : isBlocked || view === 'channels_missing' ? (
                <ShieldAlert className="h-8 w-8" />
              ) : (
                <Shield className="h-8 w-8" />
              )}
            </div>
          </div>
        </div>

        {/* Dynamic Status Body */}
        {view === 'initializing' && (
          <div className="text-center space-y-2 py-2">
            <h2 className="font-display text-lg font-semibold text-slate-900">
              Validating Telegram Session
            </h2>
            <p className="text-sm text-slate-500">
              Confirming authentication and channel membership before scanning this device.
            </p>
          </div>
        )}

        {view === 'preview_ready' && (
          <div className="space-y-4">
            <div className="text-center space-y-1.5">
              <h2 className="font-display text-lg font-semibold text-slate-900">
                Ready to Verify Device
              </h2>
              <p className="text-sm text-slate-500">
                Browser preview mode is active. Run the one-time Device Shield scan to test the gate sequence.
              </p>
            </div>
            <button
              type="button"
              onClick={() => void runVerification()}
              className="w-full py-3 px-4 rounded-xl bg-slate-900 hover:bg-slate-800 active:scale-[0.99] text-white text-sm font-semibold transition flex items-center justify-center gap-2 cursor-pointer"
            >
              <Shield className="h-4 w-4" />
              Start Device Verification
            </button>
          </div>
        )}

        {view === 'verifying' && (
          <div className="space-y-4">
            <div className="text-center">
              <h2 className="font-display text-lg font-semibold text-slate-900">
                Scanning Device{firstName ? `, ${firstName}` : ''}
              </h2>
              <div className="mt-2 inline-flex items-center gap-2 px-3 py-1 rounded-lg bg-slate-100 border border-slate-200 font-mono text-xs text-slate-600">
                <span>ID:</span>
                <span className="font-semibold text-slate-900">{maskedHash}</span>
              </div>
            </div>

            {/* Progress bar */}
            <div className="w-full h-2 rounded-full bg-slate-100 overflow-hidden border border-slate-200/80">
              <div
                className="h-full rounded-full bg-gradient-to-r from-emerald-500 to-blue-600 transition-all duration-300 ease-out"
                style={{ width: `${progress}%` }}
              />
            </div>

            {/* 4 Check Steps */}
            <ul className="space-y-2.5 pt-1">
              {steps.map((step) => (
                <li
                  key={step.id}
                  className={`flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl border text-xs transition ${
                    step.status === 'done'
                      ? 'bg-emerald-50/70 border-emerald-200/80 text-emerald-900'
                      : step.status === 'failed'
                        ? 'bg-rose-50/80 border-rose-200 text-rose-900'
                        : step.status === 'running'
                          ? 'bg-blue-50/70 border-blue-200 text-blue-900 font-medium'
                          : 'bg-slate-50/70 border-slate-200/70 text-slate-500'
                  }`}
                >
                  <span className="flex items-center gap-2.5">
                    <StepIcon id={step.id} />
                    <span>{step.label}</span>
                  </span>
                  <span className="shrink-0">
                    {step.status === 'running' && (
                      <Loader2 className="h-4 w-4 text-blue-600 animate-spin" />
                    )}
                    {step.status === 'done' && (
                      <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                    )}
                    {step.status === 'failed' && (
                      <XCircle className="h-4 w-4 text-rose-600" />
                    )}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {(view === 'verified' || view === 'already_verified') && (
          <div className="space-y-4 text-center">
            <div className="space-y-1.5">
              <h2 className="font-display text-lg font-semibold text-emerald-700">
                {view === 'already_verified'
                  ? 'Device Already Verified — Returning to Bot'
                  : 'Verified — Returning to Bot'}
              </h2>
              <p className="text-sm text-slate-500">
                {closingHint
                  ? `Tap below to return to ${BOT_HANDLE} in Telegram.`
                  : 'Syncing your access with Telegram and closing this screen automatically.'}
              </p>
            </div>

            {view === 'verified' && (
              <div className="flex items-center justify-between px-4 py-3 rounded-xl bg-slate-50 border border-slate-200 text-xs font-mono">
                <span className="text-slate-500">
                  Hash <strong className="text-slate-900">{maskedHash}</strong>
                </span>
                <span className="text-slate-500">
                  Epoch <strong className="text-emerald-700">v{epoch}</strong>
                </span>
              </div>
            )}

            <button
              type="button"
              onClick={handleReturnToBot}
              className="w-full py-3 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 active:scale-[0.99] text-white text-sm font-semibold transition flex items-center justify-center gap-2 cursor-pointer"
            >
              Return to {BOT_HANDLE}
              <ArrowUpRight className="h-4 w-4" />
            </button>
          </div>
        )}

        {view === 'channels_missing' && (
          <div className="space-y-4 text-center">
            <div className="space-y-1.5">
              <h2 className="font-display text-lg font-semibold text-slate-900">
                Return to {BOT_HANDLE}
              </h2>
              <p className="text-sm text-slate-500">
                {errorMessage ||
                  'Join all required channels inside the bot first, then reopen Device Verification.'}
              </p>
            </div>
            <div className="space-y-2">
              <button
                type="button"
                onClick={handleReturnToBot}
                className="w-full py-3 px-4 rounded-xl bg-slate-900 hover:bg-slate-800 active:scale-[0.99] text-white text-sm font-semibold transition flex items-center justify-center gap-2 cursor-pointer"
              >
                Open {BOT_HANDLE}
                <ArrowUpRight className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => void checkGateStatus()}
                className="w-full py-2.5 px-4 rounded-xl bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 text-sm font-medium transition flex items-center justify-center gap-2 cursor-pointer"
              >
                <RefreshCw className="h-4 w-4" />
                Re-check Status
              </button>
            </div>
          </div>
        )}

        {view === 'blocked' && (
          <div className="space-y-4 text-center">
            <div className="space-y-1.5">
              <h2 className="font-display text-lg font-semibold text-rose-700">
                {blockedTitle}
              </h2>
              <p className="text-sm text-slate-500">
                {errorMessage || 'Device verification could not be completed.'}
              </p>
            </div>
            {maskedHash !== '***------' && (
              <div className="inline-flex items-center gap-2 px-3 py-1 rounded-lg bg-rose-50 border border-rose-200 font-mono text-xs text-rose-700">
                <span>Ref:</span>
                <span className="font-semibold">{maskedHash}</span>
              </div>
            )}
            <button
              type="button"
              onClick={handleReturnToBot}
              className="w-full py-3 px-4 rounded-xl bg-slate-900 hover:bg-slate-800 active:scale-[0.99] text-white text-sm font-semibold transition flex items-center justify-center gap-2 cursor-pointer"
            >
              Return to {BOT_HANDLE}
              <ArrowUpRight className="h-4 w-4" />
            </button>
          </div>
        )}

        {/* Minimal footer note */}
        <p className="mt-6 pt-4 border-t border-slate-100 text-center text-[11px] text-slate-400">
          {previewMode
            ? 'Preview session active — no account balances or payouts are accessible here.'
            : 'No wallet, payout, or admin controls exist in this verification gate.'}
        </p>
      </div>
    </main>
  );
}

export default App;
