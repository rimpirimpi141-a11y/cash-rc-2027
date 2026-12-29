import {
  Gift,
  Home,
  Shield,
  User,
  Users,
  Wallet,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { AdminPanel } from './components/AdminPanel';
import { GiftcodeTab } from './components/GiftcodeTab';
import { ProfileTab } from './components/ProfileTab';
import { ReferTab } from './components/ReferTab';
import { StrictGate } from './components/StrictGate';
import { SurveyAndCountdown } from './components/SurveyAndCountdown';
import { WithdrawTab } from './components/WithdrawTab';
import {
  apiRequest,
  buildDeviceFingerprint,
  getTelegramInitData,
  initTelegramWebApp,
  setSessionToken,
} from './lib/api';
import type {
  AppConfig,
  AppTab,
  GateState,
  SurveyData,
  UserProfile,
  WithdrawalRecord,
} from './types';

interface AuthVerifyResponse {
  ok: boolean;
  session_token?: string;
  user: UserProfile;
  gate: GateState;
}

interface MeResponse {
  ok: boolean;
  user: UserProfile;
  config: AppConfig;
  gate: GateState;
  survey: SurveyData | null;
  withdrawals: WithdrawalRecord[];
}

export default function App() {
  const [booting, setBooting] = useState(true);
  const [gateBusy, setGateBusy] = useState(false);
  const [gateError, setGateError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<AppTab>('home');

  const [previewTgId, setPreviewTgId] = useState<number>(8838351233);
  const [user, setUser] = useState<UserProfile | null>(null);
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [gate, setGate] = useState<GateState | null>(null);
  const [survey, setSurvey] = useState<SurveyData | null>(null);
  const [withdrawals, setWithdrawals] = useState<WithdrawalRecord[]>([]);

  const isTelegramEnv = Boolean(getTelegramInitData());

  const loadFullState = useCallback(async () => {
    const me = await apiRequest<MeResponse>('/api/me');
    setUser(me.user);
    setConfig(me.config);
    setGate(me.gate);
    setSurvey(me.survey);
    setWithdrawals(me.withdrawals || []);
  }, []);

  const authenticate = useCallback(
    async (tgIdOverride?: number, withFingerprint = false) => {
      setGateError(null);
      const targetId = tgIdOverride ?? previewTgId;
      const body: Record<string, unknown> = {
        initData: getTelegramInitData() || undefined,
        previewTgId: targetId,
      };
      if (withFingerprint) {
        body.deviceFingerprint = buildDeviceFingerprint();
      }
      const auth = await apiRequest<AuthVerifyResponse>('/api/auth/verify', {
        method: 'POST',
        body: JSON.stringify(body),
      });
      if (auth.session_token) {
        setSessionToken(auth.session_token);
      }
      setUser(auth.user);
      setGate(auth.gate);
      await loadFullState();
    },
    [loadFullState, previewTgId],
  );

  useEffect(() => {
    initTelegramWebApp();
    authenticate(8838351233, false)
      .catch((err) => {
        setGateError(err instanceof Error ? err.message : 'Unable to connect');
      })
      .finally(() => setBooting(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleJoinChannel = async (chatId: string) => {
    setGateBusy(true);
    setGateError(null);
    try {
      await apiRequest('/api/channels/verify', {
        method: 'POST',
        body: JSON.stringify({ joinChatId: chatId }),
      });
      await loadFullState();
    } catch (err) {
      setGateError(err instanceof Error ? err.message : 'Channel check failed');
    } finally {
      setGateBusy(false);
    }
  };

  const handleConfirmAllChannels = async () => {
    setGateBusy(true);
    setGateError(null);
    try {
      await apiRequest('/api/channels/verify', {
        method: 'POST',
        body: JSON.stringify({ confirmAll: true }),
      });
      await loadFullState();
    } catch (err) {
      setGateError(err instanceof Error ? err.message : 'Channel check failed');
    } finally {
      setGateBusy(false);
    }
  };

  const handleVerifyDevice = async () => {
    setGateBusy(true);
    setGateError(null);
    try {
      await authenticate(previewTgId, true);
    } catch (err) {
      setGateError(err instanceof Error ? err.message : 'Device verification failed');
    } finally {
      setGateBusy(false);
    }
  };

  const handleSwitchPreviewUser = async (tgId: number) => {
    setPreviewTgId(tgId);
    setActiveTab('home');
    setGateBusy(true);
    try {
      await authenticate(tgId, false);
    } finally {
      setGateBusy(false);
    }
  };

  const handleSaveSurvey = async (data: SurveyData) => {
    await apiRequest('/api/survey', {
      method: 'POST',
      body: JSON.stringify(data),
    });
    setSurvey(data);
    setUser((prev) => (prev ? { ...prev, survey_completed: true } : prev));
  };

  if (booting) {
    return (
      <div className="min-h-screen flex items-center justify-center px-6">
        <div className="text-center space-y-3">
          <p className="font-display text-3xl font-bold rgb-text">CASH RC 2027</p>
          <p className="text-xs text-slate-400">Initializing secure session...</p>
        </div>
      </div>
    );
  }

  const gateLocked =
    !user ||
    !gate ||
    !gate.channels_passed ||
    (!gate.device_verified && (config?.device_verify_enabled ?? true));

  if (gateLocked && gate) {
    return (
      <StrictGate
        gate={gate}
        isTelegramEnv={isTelegramEnv}
        loading={gateBusy}
        error={gateError}
        onJoinChannel={handleJoinChannel}
        onConfirmAllChannels={handleConfirmAllChannels}
        onVerifyDevice={handleVerifyDevice}
        onSwitchPreviewUser={handleSwitchPreviewUser}
        currentTgId={previewTgId}
      />
    );
  }

  if (!user || !config) {
    return (
      <div className="min-h-screen flex items-center justify-center p-6 text-center">
        <div className="space-y-3 max-w-sm">
          <p className="text-lg font-semibold text-slate-100">Unable to load CASH RC 2027</p>
          <p className="text-sm text-slate-400">{gateError || 'Please reopen the Mini App from Telegram.'}</p>
        </div>
      </div>
    );
  }

  const navItems: Array<{ id: AppTab; label: string; icon: typeof Home }> = [
    { id: 'home', label: 'Home', icon: Home },
    { id: 'refer', label: 'Refer', icon: Users },
    { id: 'withdraw', label: 'Withdraw', icon: Wallet },
    { id: 'giftcode', label: 'Giftcode', icon: Gift },
    { id: 'profile', label: 'Profile', icon: User },
  ];
  if (user.is_admin) {
    navItems.push({ id: 'admin', label: 'Admin', icon: Shield });
  }

  return (
    <div className="min-h-screen flex flex-col">
      {/* Clean 3-zone Top Bar Contract */}
      <header className="sticky top-0 z-30 h-14 px-4 sm:px-6 lg:px-8 flex items-center justify-between gap-8 bg-[#06070d]/85 backdrop-blur-md border-b border-white/8">
        <button
          type="button"
          onClick={() => setActiveTab('home')}
          className="font-display text-lg font-bold tracking-tight rgb-text whitespace-nowrap shrink-0 cursor-pointer"
        >
          CASH RC 2027
        </button>

        <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-400">
          {navItems.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setActiveTab(item.id)}
              className={`whitespace-nowrap shrink-0 py-1 border-b-2 transition-colors cursor-pointer ${
                activeTab === item.id
                  ? 'text-white border-cyan-400'
                  : 'border-transparent hover:text-slate-100'
              }`}
            >
              {item.label}
            </button>
          ))}
        </nav>

        <button
          type="button"
          onClick={() => setActiveTab('withdraw')}
          className="font-mono tabular-nums px-3.5 py-1.5 min-h-[36px] rounded-lg bg-white/8 hover:bg-white/14 text-xs sm:text-sm font-semibold text-emerald-300 whitespace-nowrap shrink-0 transition-colors cursor-pointer"
        >
          ₹{user.balance}
        </button>
      </header>

      {/* Main Content Container */}
      <main className="flex-1 w-full max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 pt-6 pb-24 md:pb-12">
        {activeTab === 'home' && (
          <SurveyAndCountdown
            user={user}
            config={config}
            survey={survey}
            onSaveSurvey={handleSaveSurvey}
            onNavigate={setActiveTab}
          />
        )}

        {activeTab === 'refer' && (
          <ReferTab
            referLink={user.refer_link || `https://t.me/CashRC2027Bot?start=ref_${user.tg_id}`}
            referBonus={config.refer_bonus}
            leavePenalty={config.leave_penalty}
            leaveWindowHours={config.leave_window_hours}
          />
        )}

        {activeTab === 'withdraw' && (
          <WithdrawTab
            user={user}
            config={config}
            onWithdrawComplete={(w, newBalance) => {
              setWithdrawals((prev) => [w, ...prev]);
              setUser((prev) =>
                prev
                  ? {
                      ...prev,
                      balance: newBalance,
                      total_withdrawn: prev.total_withdrawn + w.gross_amount,
                    }
                  : prev,
              );
            }}
          />
        )}

        {activeTab === 'giftcode' && (
          <GiftcodeTab
            balance={user.balance}
            onRedeemed={(newBalance, reward) => {
              setUser((prev) =>
                prev
                  ? { ...prev, balance: newBalance, total_earned: prev.total_earned + reward }
                  : prev,
              );
            }}
          />
        )}

        {activeTab === 'profile' && (
          <ProfileTab user={user} withdrawals={withdrawals} survey={survey} />
        )}

        {activeTab === 'admin' && user.is_admin && <AdminPanel />}
      </main>

      {/* Ergonomic Mobile Bottom Navigation Bar */}
      <nav className="md:hidden fixed bottom-0 left-0 right-0 z-40 bg-[#06070d]/92 backdrop-blur-md border-t border-white/10 pb-safe">
        <div
          className={`grid items-center h-16 ${
            navItems.length === 6 ? 'grid-cols-6' : 'grid-cols-5'
          }`}
        >
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`flex flex-col items-center justify-center min-h-[48px] transition-colors cursor-pointer ${
                  active ? 'text-cyan-300' : 'text-slate-500 hover:text-slate-300'
                }`}
              >
                <Icon className="w-5 h-5" />
                <span className="text-[10px] font-medium mt-1 whitespace-nowrap">
                  {item.label}
                </span>
              </button>
            );
          })}
        </div>
      </nav>
    </div>
  );
}
