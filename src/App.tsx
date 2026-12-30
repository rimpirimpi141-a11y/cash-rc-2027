import React, { useCallback, useEffect, useState } from 'react';
import {
  Gift,
  Home,
  Sparkles,
  Ticket,
  User,
  Users,
  Wallet,
} from 'lucide-react';
import { BonusTab } from './components/BonusTab';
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
  BonusStatus,
  GateState,
  LeaderboardEntry,
  ReferralMember,
  SurveyData,
  UserProfile,
  WithdrawalRecord,
} from './types';

const DEFAULT_CONFIG: AppConfig = {
  signup_bonus: 3,
  refer_bonus: 4,
  bonus_amount: 1,
  bonus_cooldown_hours: 24,
  min_withdraw: 10,
  withdraw_amount: 10,
  net_rc_value: 10,
  leave_penalty: 1,
  leave_window_hours: 30,
  device_verify_enabled: true,
  total_funds: 0,
  maintenance_mode: false,
  bot_handle: '@cashrc2027app',
};

const NAV_ITEMS: Array<{ id: AppTab; label: string; icon: React.ElementType }> = [
  { id: 'home', label: 'Home', icon: Home },
  { id: 'bonus', label: 'Bonus', icon: Gift },
  { id: 'refer', label: 'Refer', icon: Users },
  { id: 'withdraw', label: 'Withdraw', icon: Wallet },
  { id: 'giftcode', label: 'Code', icon: Ticket },
  { id: 'profile', label: 'Profile', icon: User },
];

export function App() {
  const [initLoading, setInitLoading] = useState(true);
  const [actionLoading, setActionLoading] = useState(false);
  const [isPreviewMode, setIsPreviewMode] = useState(false);
  const [previewTgId] = useState(8838351233);
  const [activeTab, setActiveTab] = useState<AppTab>('home');

  const [user, setUser] = useState<UserProfile | null>(null);
  const [config, setConfig] = useState<AppConfig>(DEFAULT_CONFIG);
  const [bonus, setBonus] = useState<BonusStatus | null>(null);
  const [gate, setGate] = useState<GateState>({
    channels_passed: true,
    missing_channels: [],
    device_verify_enabled: true,
    device_verified: false,
  });
  const [survey, setSurvey] = useState<SurveyData | null>(null);
  const [withdrawals, setWithdrawals] = useState<WithdrawalRecord[]>([]);
  const [referLink, setReferLink] = useState('');
  const [referrals, setReferrals] = useState<ReferralMember[]>([]);
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [toast, setToast] = useState<{ msg: string; tone: 'success' | 'error' } | null>(null);

  const showToast = useCallback((msg: string, tone: 'success' | 'error' = 'success') => {
    setToast({ msg, tone });
    window.setTimeout(() => setToast(null), 3200);
  }, []);

  const loadWorkspace = useCallback(async () => {
    const me = await apiRequest<{
      ok: boolean;
      user: UserProfile;
      config: AppConfig;
      bonus: BonusStatus;
      gate: GateState;
      survey: SurveyData | null;
      withdrawals: WithdrawalRecord[];
    }>('/api/me');

    setUser(me.user);
    setConfig(me.config);
    setBonus(me.bonus || null);
    setGate((prev) => ({ ...prev, ...me.gate }));
    setSurvey(me.survey || null);
    setWithdrawals(me.withdrawals || []);
    if (me.user.refer_link) setReferLink(me.user.refer_link);

    const [refRes, lbRes] = await Promise.all([
      apiRequest<{ ok: boolean; refer_link: string; referrals: ReferralMember[] }>('/api/refer').catch(() => null),
      apiRequest<{ ok: boolean; leaderboard: LeaderboardEntry[] }>('/api/leaderboard').catch(() => null),
    ]);
    if (refRes?.ok) {
      setReferLink(refRes.refer_link);
      setReferrals(refRes.referrals || []);
    }
    if (lbRes?.ok) {
      setLeaderboard(lbRes.leaderboard || []);
    }
  }, []);

  const authenticate = useCallback(
    async (opts?: { withFingerprint?: boolean; overridePreviewId?: number }) => {
      const initData = getTelegramInitData();
      const preview = !initData;
      setIsPreviewMode(preview);

      const targetPreviewId = opts?.overridePreviewId ?? previewTgId;
      const payload: Record<string, unknown> = preview
        ? { previewTgId: targetPreviewId }
        : { initData };

      if (opts?.withFingerprint) {
        payload.deviceFingerprint = buildDeviceFingerprint();
      }

      const authRes = await apiRequest<{
        ok: boolean;
        session_token?: string;
        user: UserProfile;
        gate: GateState;
      }>('/api/auth/verify', {
        method: 'POST',
        body: JSON.stringify(payload),
      });

      if (authRes.session_token) {
        setSessionToken(authRes.session_token);
      }

      setUser(authRes.user);
      setGate(authRes.gate);
      if (authRes.user.refer_link) setReferLink(authRes.user.refer_link);

      await loadWorkspace();
    },
    [loadWorkspace, previewTgId],
  );

  useEffect(() => {
    initTelegramWebApp();
    (async () => {
      try {
        await authenticate({ withFingerprint: false });
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Unable to connect', 'error');
      } finally {
        setInitLoading(false);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Instant Bot <-> Mini App sync whenever the user returns to the Mini App or focuses the tab
  useEffect(() => {
    const syncNow = () => {
      if (document.visibilityState === 'visible' && !initLoading) {
        loadWorkspace().catch(() => undefined);
      }
    };
    window.addEventListener('focus', syncNow);
    document.addEventListener('visibilitychange', syncNow);
    return () => {
      window.removeEventListener('focus', syncNow);
      document.removeEventListener('visibilitychange', syncNow);
    };
  }, [initLoading, loadWorkspace]);

  const handleSelectTab = useCallback(
    (tab: AppTab) => {
      setActiveTab(tab);
      if (!initLoading) {
        loadWorkspace().catch(() => undefined);
      }
    },
    [initLoading, loadWorkspace],
  );

  const handleJoinPreviewChannel = async (chatId: string) => {
    setActionLoading(true);
    try {
      const res = await apiRequest<{ ok: boolean; passed: boolean; missing_channels: GateState['missing_channels'] }>(
        '/api/channels/verify',
        { method: 'POST', body: JSON.stringify({ joinChatId: chatId }) },
      );
      setGate((prev) => ({
        ...prev,
        channels_passed: res.passed,
        missing_channels: res.missing_channels || [],
      }));
      showToast('Channel membership recorded');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Channel update failed', 'error');
    } finally {
      setActionLoading(false);
    }
  };

  const handleConfirmAllPreview = async () => {
    setActionLoading(true);
    try {
      const res = await apiRequest<{ ok: boolean; passed: boolean; missing_channels: GateState['missing_channels'] }>(
        '/api/channels/verify',
        { method: 'POST', body: JSON.stringify({ confirmAll: true }) },
      );
      setGate((prev) => ({
        ...prev,
        channels_passed: res.passed,
        missing_channels: res.missing_channels || [],
      }));
      showToast('All required channels verified');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Verification failed', 'error');
    } finally {
      setActionLoading(false);
    }
  };

  const handleVerifyChannels = async () => {
    setActionLoading(true);
    try {
      const res = await apiRequest<{ ok: boolean; passed: boolean; missing_channels: GateState['missing_channels'] }>(
        '/api/channels/verify',
        { method: 'POST', body: JSON.stringify({}) },
      );
      setGate((prev) => ({
        ...prev,
        channels_passed: res.passed,
        missing_channels: res.missing_channels || [],
      }));
      if (res.passed) {
        showToast('Channels verified!');
        await loadWorkspace();
      } else {
        showToast(`Join remaining ${res.missing_channels.length} channel(s) first`, 'error');
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Check failed', 'error');
    } finally {
      setActionLoading(false);
    }
  };

  const handleVerifyDevice = async () => {
    setActionLoading(true);
    try {
      await authenticate({ withFingerprint: true });
      showToast('Device Shield verified!');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Device verification failed', 'error');
      throw err;
    } finally {
      setActionLoading(false);
    }
  };

  const handleClaimBonus = async () => {
    try {
      const res = await apiRequest<{ ok: boolean; reward?: number; amount?: number; error?: string }>(
        '/api/bonus/claim',
        { method: 'POST' },
      );
      const added = res.reward ?? res.amount ?? config.bonus_amount;
      showToast(`Daily bonus claimed: +₹${added}!`);
      await loadWorkspace();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Bonus claim failed', 'error');
    }
  };

  const handleSubmitSurvey = async (answers: { q1: string; q2: string; q3: string; q4: string; q5: string }) => {
    try {
      await apiRequest('/api/survey', { method: 'POST', body: JSON.stringify(answers) });
      showToast('2027 check-in saved!');
      await loadWorkspace();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not save check-in', 'error');
    }
  };

  const handleWithdraw = async () => {
    try {
      const res = await apiRequest<{ ok: boolean; withdrawal?: WithdrawalRecord; remainingFunds?: number }>(
        '/api/withdraw',
        { method: 'POST' },
      );
      showToast(`Instant ₹${res.withdrawal?.gross_amount ?? config.withdraw_amount ?? 10} code delivered!`);
      await loadWorkspace();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Withdrawal failed', 'error');
    }
  };

  const handleRedeemGiftcode = async (code: string) => {
    try {
      const res = await apiRequest<{ ok: boolean; reward?: number; amount?: number }>(
        '/api/giftcode/redeem',
        { method: 'POST', body: JSON.stringify({ code }) },
      );
      const added = res.reward ?? res.amount ?? 0;
      showToast(`Gift code redeemed: +₹${added}!`);
      await loadWorkspace();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Invalid gift code', 'error');
    }
  };

  if (initLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center px-4">
        <div className="text-center space-y-3">
          <div className="mx-auto h-12 w-12 rounded-2xl bg-gradient-to-br from-emerald-500 to-blue-600 text-white flex items-center justify-center shadow-lg shadow-emerald-500/20">
            <Sparkles className="h-6 w-6 animate-pulse" />
          </div>
          <p className="text-sm font-semibold text-slate-600">Loading CASH RC 2027…</p>
        </div>
      </div>
    );
  }

  const gateBlocked =
    !gate.channels_passed || (config.device_verify_enabled && !gate.device_verified);

  if (gateBlocked) {
    return (
      <>
        <StrictGate
          gate={gate}
          isPreviewMode={isPreviewMode}
          loading={actionLoading}
          onJoinPreviewChannel={handleJoinPreviewChannel}
          onConfirmAllPreview={handleConfirmAllPreview}
          onVerifyChannels={handleVerifyChannels}
          onVerifyDevice={handleVerifyDevice}
        />
        {toast && (
          <div className="fixed bottom-5 left-1/2 -translate-x-1/2 z-50 px-4 py-2.5 rounded-xl text-sm font-semibold shadow-lg text-white bg-slate-900">
            {toast.msg}
          </div>
        )}
      </>
    );
  }

  const currentUser = user || {
    tg_id: previewTgId,
    username: 'member',
    first_name: 'Member',
    balance: 0,
    pending_penalty: 0,
    total_earned: 0,
    total_withdrawn: 0,
    refer_count: 0,
    device_verified: true,
    survey_completed: false,
  };

  const showLiveFundsFooter = activeTab !== 'home' && activeTab !== 'withdraw';
  const unitValue = Math.max(1, config.net_rc_value || config.withdraw_amount || 10);
  const availablePayouts = Math.max(0, Math.floor(config.total_funds / unitValue));

  return (
    <div className="min-h-screen flex flex-col">
      {/* Light 3-Zone Top Bar */}
      <header className="sticky top-0 z-30 border-b border-slate-200/80 bg-white/90 backdrop-blur-md">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-4 px-4 sm:px-6">
          <button
            type="button"
            onClick={() => handleSelectTab('home')}
            className="flex items-center gap-2.5 shrink-0"
          >
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-emerald-500 to-blue-600 text-white shadow-sm">
              <Sparkles className="h-4.5 w-4.5" />
            </span>
            <span className="font-display text-lg font-bold tracking-tight brand-gradient-text">
              CASH RC 2027
            </span>
          </button>

          <nav className="hidden md:flex items-center gap-1" aria-label="Primary navigation">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleSelectTab(item.id)}
                  className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-xl px-3.5 text-sm font-semibold whitespace-nowrap transition ${
                    active
                      ? 'bg-emerald-50 text-emerald-700'
                      : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                  }`}
                >
                  <Icon className="h-4 w-4" />
                  {item.label}
                </button>
              );
            })}
          </nav>

          <button
            type="button"
            onClick={() => handleSelectTab('withdraw')}
            className="inline-flex min-h-[40px] shrink-0 items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 font-mono text-sm font-bold text-white tabular-nums shadow-sm transition hover:bg-emerald-700"
          >
            <Wallet className="h-4 w-4" />
            ₹{currentUser.balance}
          </button>
        </div>
      </header>

      {/* Main Content */}
      <main className="mx-auto w-full max-w-6xl flex-1 px-4 sm:px-6 pt-5 pb-28 md:pb-10 space-y-5">
        {activeTab === 'home' && (
          <SurveyAndCountdown
            user={currentUser}
            config={config}
            bonus={bonus}
            survey={survey}
            onSubmitSurvey={handleSubmitSurvey}
            onNavigate={handleSelectTab}
          />
        )}

        {activeTab === 'bonus' && (
          <BonusTab
            user={currentUser}
            config={config}
            bonus={bonus}
            onClaim={handleClaimBonus}
          />
        )}

        {activeTab === 'refer' && (
          <ReferTab
            user={currentUser}
            config={config}
            referLink={referLink}
            referrals={referrals}
            leaderboard={leaderboard}
            onToast={showToast}
          />
        )}

        {activeTab === 'withdraw' && (
          <WithdrawTab
            user={currentUser}
            config={config}
            withdrawals={withdrawals}
            onWithdraw={handleWithdraw}
            onToast={showToast}
          />
        )}

        {activeTab === 'giftcode' && (
          <GiftcodeTab config={config} onRedeem={handleRedeemGiftcode} />
        )}

        {activeTab === 'profile' && (
          <ProfileTab
            user={currentUser}
            config={config}
            survey={survey}
            withdrawals={withdrawals}
            onToast={showToast}
          />
        )}

        {showLiveFundsFooter && (
          <div className="app-card px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs bg-white">
            <div className="flex items-center gap-2">
              <span className="h-2 w-2 rounded-full bg-emerald-500" />
              <span className="font-semibold text-slate-700">Live Funds Pool</span>
            </div>
            <div className="flex items-center gap-3 font-mono tabular-nums">
              <span className="font-bold text-slate-900">
                ₹{config.total_funds.toLocaleString('en-IN')}
              </span>
              <span className="text-slate-500">
                {availablePayouts} × ₹{config.withdraw_amount || 10} ready
              </span>
            </div>
          </div>
        )}
      </main>

      {/* Mobile Bottom Navigation */}
      <nav
        aria-label="Mobile navigation"
        className="md:hidden fixed bottom-0 inset-x-0 z-30 border-t border-slate-200 bg-white/95 backdrop-blur-md pb-safe"
      >
        <div className="grid grid-cols-6">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleSelectTab(item.id)}
                className={`flex min-h-[56px] flex-col items-center justify-center gap-0.5 text-[11px] font-semibold transition ${
                  active ? 'text-emerald-700' : 'text-slate-500'
                }`}
              >
                <Icon className={`h-5 w-5 ${active ? 'stroke-[2.25]' : ''}`} />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>
      </nav>

      {/* Toast Notification */}
      {toast && (
        <div
          role="status"
          className={`fixed bottom-20 md:bottom-6 left-1/2 -translate-x-1/2 z-50 rounded-xl px-4 py-2.5 text-sm font-semibold text-white shadow-lg transition ${
            toast.tone === 'error' ? 'bg-rose-600' : 'bg-slate-900'
          }`}
        >
          {toast.msg}
        </div>
      )}
    </div>
  );
}

export default App;
