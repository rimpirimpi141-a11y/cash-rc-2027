import {
  CheckCircle2,
  Megaphone,
  Plus,
  RefreshCw,
  ShieldAlert,
  Trash2,
  Users,
  XCircle,
} from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { apiRequest } from '../lib/api';
import type {
  AdminOverview,
  AdminUserItem,
  AuditLogItem,
  BroadcastJobItem,
  ForceChannel,
  GiftcodeItem,
  RcStockItem,
  SelfTestCheck,
} from '../types';

type AdminSection = 'overview' | 'channels' | 'stock' | 'giftcodes' | 'users' | 'broadcast' | 'selftest';

export function AdminPanel() {
  const [section, setSection] = useState<AdminSection>('overview');
  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const [channels, setChannels] = useState<ForceChannel[]>([]);
  const [stock, setStock] = useState<RcStockItem[]>([]);
  const [giftcodes, setGiftcodes] = useState<GiftcodeItem[]>([]);
  const [users, setUsers] = useState<AdminUserItem[]>([]);
  const [jobs, setJobs] = useState<BroadcastJobItem[]>([]);
  const [logs, setLogs] = useState<AuditLogItem[]>([]);
  const [selfTest, setSelfTest] = useState<{ ok: boolean; checks: SelfTestCheck[] } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Forms
  const [logsChannelId, setLogsChannelId] = useState('');
  const [totalFunds, setTotalFunds] = useState('0');
  const [newCh, setNewCh] = useState({ chat_id: '', title: '', invite_link: '', stage: 'app_open' as 'bot_start' | 'app_open' });
  const [bulkCodes, setBulkCodes] = useState('');
  const [giftForm, setGiftForm] = useState({ code: '', reward_amount: '5', max_claims: '25' });
  const [userQuery, setUserQuery] = useState('');
  const [broadcastHtml, setBroadcastHtml] = useState('');

  const flash = (msg: string) => {
    setNotice(msg);
    window.setTimeout(() => setNotice(null), 2600);
  };

  const loadOverview = async () => {
    const res = await apiRequest<AdminOverview & { ok: boolean }>('/api/admin/overview');
    setOverview(res);
    setLogsChannelId(res.settings.logs_channel_id || '');
    setTotalFunds(String(res.settings.total_funds || 0));
  };

  const loadChannels = async () => {
    const res = await apiRequest<{ ok: boolean; channels: ForceChannel[] }>('/api/admin/channels');
    setChannels(res.channels || []);
  };

  const loadStock = async () => {
    const res = await apiRequest<{ ok: boolean; stock: RcStockItem[] }>('/api/admin/rc-stock');
    setStock(res.stock || []);
  };

  const loadGiftcodes = async () => {
    const res = await apiRequest<{ ok: boolean; giftcodes: GiftcodeItem[] }>('/api/admin/giftcodes');
    setGiftcodes(res.giftcodes || []);
  };

  const loadUsers = async (q = '') => {
    const res = await apiRequest<{ ok: boolean; users: AdminUserItem[] }>(
      `/api/admin/users${q ? `?q=${encodeURIComponent(q)}` : ''}`,
    );
    setUsers(res.users || []);
  };

  const loadBroadcasts = async () => {
    const res = await apiRequest<{ ok: boolean; jobs: BroadcastJobItem[] }>('/api/admin/broadcast');
    setJobs(res.jobs || []);
  };

  const loadLogs = async () => {
    const res = await apiRequest<{ ok: boolean; logs: AuditLogItem[] }>('/api/admin/logs');
    setLogs(res.logs || []);
  };

  useEffect(() => {
    void loadOverview();
    void loadLogs();
  }, []);

  useEffect(() => {
    if (section === 'channels') void loadChannels();
    if (section === 'stock') void loadStock();
    if (section === 'giftcodes') void loadGiftcodes();
    if (section === 'users') void loadUsers(userQuery);
    if (section === 'broadcast') void loadBroadcasts();
    if (section === 'overview') {
      void loadOverview();
      void loadLogs();
    }
  }, [section]);

  const handleSaveSettings = async (e: FormEvent) => {
    e.preventDefault();
    await apiRequest('/api/admin/settings', {
      method: 'POST',
      body: JSON.stringify({
        logs_channel_id: logsChannelId.trim(),
        total_funds: Number(totalFunds),
      }),
    });
    await loadOverview();
    flash('Settings saved.');
  };

  const handleToggleSetting = async (key: 'device_verify_enabled' | 'maintenance_mode') => {
    if (!overview) return;
    const nextVal = !overview.settings[key];
    await apiRequest('/api/admin/settings', {
      method: 'POST',
      body: JSON.stringify({ [key]: nextVal }),
    });
    await loadOverview();
    flash(`${key === 'device_verify_enabled' ? 'Device verification' : 'Maintenance mode'} turned ${nextVal ? 'ON' : 'OFF'}.`);
  };

  const handleAddChannel = async (e: FormEvent) => {
    e.preventDefault();
    await apiRequest('/api/admin/channels', {
      method: 'POST',
      body: JSON.stringify(newCh),
    });
    setNewCh({ chat_id: '', title: '', invite_link: '', stage: 'app_open' });
    await loadChannels();
    flash('Force channel saved.');
  };

  const handleDeleteChannel = async (id: number) => {
    await apiRequest(`/api/admin/channels/${id}`, { method: 'DELETE' });
    await loadChannels();
    flash('Channel removed.');
  };

  const handleSyncChannels = async () => {
    const res = await apiRequest<{ ok: boolean; healthy: number; disabled: number }>('/api/admin/channels/sync', {
      method: 'POST',
    });
    await loadChannels();
    flash(`Sync complete: ${res.healthy} healthy, ${res.disabled} auto-removed.`);
  };

  const handleAddBulkRc = async (e: FormEvent) => {
    e.preventDefault();
    const res = await apiRequest<{ ok: boolean; inserted: number; skipped: number }>('/api/admin/rc-stock', {
      method: 'POST',
      body: JSON.stringify({ codesText: bulkCodes }),
    });
    setBulkCodes('');
    await loadStock();
    await loadOverview();
    flash(`Added ${res.inserted} redeem codes (${res.skipped} skipped).`);
  };

  const handleCreateGiftcode = async (e: FormEvent) => {
    e.preventDefault();
    await apiRequest('/api/admin/giftcodes', {
      method: 'POST',
      body: JSON.stringify({
        code: giftForm.code,
        reward_amount: Number(giftForm.reward_amount),
        max_claims: Number(giftForm.max_claims),
      }),
    });
    setGiftForm({ code: '', reward_amount: '5', max_claims: '25' });
    await loadGiftcodes();
    flash('Giftcode created.');
  };

  const handleBanToggle = async (tgId: number, currentBanned: number) => {
    await apiRequest(`/api/admin/users/${tgId}/ban`, {
      method: 'POST',
      body: JSON.stringify({ banned: currentBanned === 0 }),
    });
    await loadUsers(userQuery);
    flash(currentBanned ? `Unbanned ${tgId}.` : `Banned ${tgId}.`);
  };

  const handleUnbindDevice = async (tgId: number) => {
    await apiRequest(`/api/admin/users/${tgId}/unbind-device`, { method: 'POST' });
    await loadUsers(userQuery);
    flash(`Device unbound for ${tgId}.`);
  };

  const handleQueueBroadcast = async (e: FormEvent) => {
    e.preventDefault();
    await apiRequest('/api/admin/broadcast', {
      method: 'POST',
      body: JSON.stringify({ payload_html: broadcastHtml }),
    });
    setBroadcastHtml('');
    await loadBroadcasts();
    flash('Broadcast queued for cron dispatch.');
  };

  const handleRunBroadcastTick = async () => {
    const res = await apiRequest<{ ok: boolean; processed: number }>('/api/admin/broadcast/tick', {
      method: 'POST',
    });
    await loadBroadcasts();
    flash(`Processed ${res.processed} queued message(s).`);
  };

  const handleRunSelfTest = async () => {
    const res = await apiRequest<{ ok: boolean; checks: SelfTestCheck[] }>('/api/admin/self-test', {
      method: 'POST',
    });
    setSelfTest(res);
    flash(res.ok ? 'All self-test checks passed.' : 'Some checks need attention.');
  };

  const sections: Array<{ id: AdminSection; label: string }> = [
    { id: 'overview', label: 'Overview' },
    { id: 'channels', label: 'Channels' },
    { id: 'stock', label: 'RC Stock' },
    { id: 'giftcodes', label: 'Giftcodes' },
    { id: 'users', label: 'Users' },
    { id: 'broadcast', label: 'Broadcast' },
    { id: 'selftest', label: 'Self-Test' },
  ];

  return (
    <div className="space-y-6 animate-rise">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold tracking-tight text-slate-100">Admin Console</h1>
          <p className="mt-1 text-sm text-slate-400">
            Manage force channels, Play Store stock, giftcodes, device bindings, broadcasts, and health checks.
          </p>
        </div>
        {notice && (
          <div className="px-3.5 py-2 rounded-lg bg-emerald-500/15 border border-emerald-400/30 text-xs font-medium text-emerald-200">
            {notice}
          </div>
        )}
      </div>

      {/* Section selector */}
      <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
        {sections.map((s) => (
          <button
            key={s.id}
            type="button"
            onClick={() => setSection(s.id)}
            className={`px-3.5 py-2 min-h-[40px] rounded-xl text-xs sm:text-sm font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
              section === s.id
                ? 'bg-cyan-400 text-slate-950 font-semibold'
                : 'bg-white/6 text-slate-300 hover:bg-white/12'
            }`}
          >
            {s.label}
          </button>
        ))}
      </div>

      {/* OVERVIEW */}
      {section === 'overview' && overview && (
        <div className="space-y-6">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
            <div className="rounded-2xl bg-[#0c101b] border border-white/10 p-4">
              <p className="text-xs text-slate-400">Total Users</p>
              <p className="font-mono tabular-nums text-2xl font-bold text-white mt-1">
                {overview.metrics.total_users}
              </p>
              <p className="text-xs text-slate-500 mt-0.5">{overview.metrics.verified_users} verified</p>
            </div>
            <div className="rounded-2xl bg-[#0c101b] border border-white/10 p-4">
              <p className="text-xs text-slate-400">Unused RC Stock</p>
              <p className="font-mono tabular-nums text-2xl font-bold text-emerald-300 mt-1">
                {overview.metrics.stock_unused}
              </p>
              <p className="text-xs text-slate-500 mt-0.5">{overview.metrics.stock_claimed} claimed</p>
            </div>
            <div className="rounded-2xl bg-[#0c101b] border border-white/10 p-4">
              <p className="text-xs text-slate-400">Withdrawals</p>
              <p className="font-mono tabular-nums text-2xl font-bold text-cyan-300 mt-1">
                {overview.metrics.total_withdrawals}
              </p>
              <p className="text-xs text-slate-500 mt-0.5">₹{overview.metrics.total_gross_withdrawn} gross</p>
            </div>
            <div className="rounded-2xl bg-[#0c101b] border border-white/10 p-4">
              <p className="text-xs text-slate-400">Flagged Devices</p>
              <p className="font-mono tabular-nums text-2xl font-bold text-rose-300 mt-1">
                {overview.metrics.flagged_devices}
              </p>
              <p className="text-xs text-slate-500 mt-0.5">{overview.metrics.banned_users} banned users</p>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <form onSubmit={handleSaveSettings} className="rounded-2xl bg-[#0c101b] border border-white/10 p-5 space-y-4">
              <h2 className="text-base font-semibold text-slate-100">Core Settings</h2>
              <div className="space-y-1.5">
                <label className="text-xs text-slate-400">Logs Channel / Group ID</label>
                <input
                  type="text"
                  value={logsChannelId}
                  onChange={(e) => setLogsChannelId(e.target.value)}
                  placeholder="-1001234567890"
                  className="w-full min-h-[42px] px-3 rounded-xl bg-black/45 border border-white/12 font-mono text-sm text-slate-100 focus:outline-none focus:border-cyan-400"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-xs text-slate-400">Total Funds Pool (₹)</label>
                <input
                  type="number"
                  min={0}
                  value={totalFunds}
                  onChange={(e) => setTotalFunds(e.target.value)}
                  className="w-full min-h-[42px] px-3 rounded-xl bg-black/45 border border-white/12 font-mono text-sm text-slate-100 focus:outline-none focus:border-cyan-400"
                />
              </div>
              <button
                type="submit"
                className="min-h-[42px] px-4 rounded-xl bg-cyan-400 hover:bg-cyan-300 text-slate-950 text-sm font-semibold cursor-pointer"
              >
                Save Settings
              </button>

              <div className="pt-3 border-t border-white/8 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-sm text-slate-200">Device Fingerprint Verification</span>
                  <button
                    type="button"
                    onClick={() => handleToggleSetting('device_verify_enabled')}
                    className={`min-h-[36px] px-3.5 rounded-lg text-xs font-semibold cursor-pointer ${
                      overview.settings.device_verify_enabled
                        ? 'bg-emerald-400/20 text-emerald-300 border border-emerald-400/40'
                        : 'bg-white/10 text-slate-400'
                    }`}
                  >
                    {overview.settings.device_verify_enabled ? 'ON' : 'OFF'}
                  </button>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-sm text-slate-200">Maintenance Mode</span>
                  <button
                    type="button"
                    onClick={() => handleToggleSetting('maintenance_mode')}
                    className={`min-h-[36px] px-3.5 rounded-lg text-xs font-semibold cursor-pointer ${
                      overview.settings.maintenance_mode
                        ? 'bg-amber-400/20 text-amber-300 border border-amber-400/40'
                        : 'bg-white/10 text-slate-400'
                    }`}
                  >
                    {overview.settings.maintenance_mode ? 'ON' : 'OFF'}
                  </button>
                </div>
              </div>
            </form>

            <div className="rounded-2xl bg-[#0c101b] border border-white/10 p-5 space-y-3">
              <h2 className="text-base font-semibold text-slate-100">Recent Audit Logs</h2>
              <div className="divide-y divide-white/8 max-h-[310px] overflow-y-auto">
                {logs.slice(0, 12).map((l) => (
                  <div key={l.id} className="py-2.5 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-cyan-300">{l.event_type}</span>
                      <span className="text-slate-500 font-mono">
                        {new Date(l.created_at).toLocaleTimeString()}
                      </span>
                    </div>
                    <p className="text-slate-400 mt-0.5 truncate font-mono">
                      tg_id: {l.tg_id ?? 'system'} · {l.meta_json}
                    </p>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* FORCE CHANNELS */}
      {section === 'channels' && (
        <div className="space-y-5">
          <form onSubmit={handleAddChannel} className="rounded-2xl bg-[#0c101b] border border-white/10 p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-base font-semibold text-slate-100">Add Force Channel</h2>
              <button
                type="button"
                onClick={handleSyncChannels}
                className="min-h-[38px] px-3 inline-flex items-center gap-1.5 rounded-lg bg-white/10 hover:bg-white/15 text-xs font-medium text-slate-100 cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Sync Bot Admin Health</span>
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <input
                type="text"
                required
                placeholder="@channel or -100..."
                value={newCh.chat_id}
                onChange={(e) => setNewCh((p) => ({ ...p, chat_id: e.target.value }))}
                className="min-h-[42px] px-3 rounded-xl bg-black/45 border border-white/12 text-sm text-slate-100 font-mono"
              />
              <input
                type="text"
                required
                placeholder="Channel Title"
                value={newCh.title}
                onChange={(e) => setNewCh((p) => ({ ...p, title: e.target.value }))}
                className="min-h-[42px] px-3 rounded-xl bg-black/45 border border-white/12 text-sm text-slate-100"
              />
              <input
                type="url"
                required
                placeholder="https://t.me/..."
                value={newCh.invite_link}
                onChange={(e) => setNewCh((p) => ({ ...p, invite_link: e.target.value }))}
                className="min-h-[42px] px-3 rounded-xl bg-black/45 border border-white/12 text-sm text-slate-100"
              />
              <select
                value={newCh.stage}
                onChange={(e) => setNewCh((p) => ({ ...p, stage: e.target.value as 'bot_start' | 'app_open' }))}
                className="min-h-[42px] px-3 rounded-xl bg-black/45 border border-white/12 text-sm text-slate-100"
              >
                <option value="bot_start">bot_start</option>
                <option value="app_open">app_open</option>
              </select>
            </div>
            <button
              type="submit"
              className="min-h-[42px] px-4 inline-flex items-center gap-1.5 rounded-xl bg-cyan-400 hover:bg-cyan-300 text-slate-950 text-sm font-semibold cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>Save Channel</span>
            </button>
          </form>

          <div className="rounded-2xl bg-[#0c101b] border border-white/10 divide-y divide-white/8 overflow-hidden">
            {channels.map((ch) => (
              <div key={ch.id} className="p-4 flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-slate-100 truncate">
                    {ch.title}
                    <span className="ml-2 text-xs font-mono font-normal text-cyan-300">{ch.stage}</span>
                  </p>
                  <p className="text-xs font-mono text-slate-400 mt-0.5">
                    {ch.chat_id} · {ch.bot_is_admin ? 'Bot Admin OK' : 'Not Admin (Auto-removed)'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => handleDeleteChannel(ch.id)}
                  className="min-h-[38px] px-3 inline-flex items-center gap-1 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-xs text-rose-200 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Remove</span>
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* RC STOCK */}
      {section === 'stock' && (
        <div className="space-y-5">
          <form onSubmit={handleAddBulkRc} className="rounded-2xl bg-[#0c101b] border border-white/10 p-5 space-y-4">
            <h2 className="text-base font-semibold text-slate-100">Bulk Add Play Store Codes (₹10)</h2>
            <textarea
              rows={4}
              value={bulkCodes}
              onChange={(e) => setBulkCodes(e.target.value)}
              placeholder={'PLAY-2027-AAAA-11111\nPLAY-2027-BBBB-22222'}
              className="w-full p-3 rounded-xl bg-black/45 border border-white/12 font-mono text-xs sm:text-sm text-slate-100 focus:outline-none focus:border-emerald-400"
            />
            <button
              type="submit"
              className="min-h-[42px] px-4 rounded-xl bg-emerald-400 hover:bg-emerald-300 text-slate-950 text-sm font-semibold cursor-pointer"
            >
              Add Codes to Stock
            </button>
          </form>

          <div className="rounded-2xl bg-[#0c101b] border border-white/10 overflow-x-auto">
            <table className="w-full text-left text-xs sm:text-sm">
              <thead className="border-b border-white/8 text-slate-400">
                <tr>
                  <th className="py-3 px-4 font-medium">Code</th>
                  <th className="py-3 px-4 font-medium">Value</th>
                  <th className="py-3 px-4 font-medium">Status</th>
                  <th className="py-3 px-4 font-medium">Claimed By</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/8 font-mono tabular-nums">
                {stock.map((s) => (
                  <tr key={s.id}>
                    <td className="py-2.5 px-4 text-slate-100">{s.code}</td>
                    <td className="py-2.5 px-4 text-slate-300">₹{s.denomination}</td>
                    <td className={`py-2.5 px-4 ${s.status === 'unused' ? 'text-emerald-400' : 'text-slate-400'}`}>
                      {s.status}
                    </td>
                    <td className="py-2.5 px-4 text-slate-400">{s.claimed_by ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* GIFTCODES */}
      {section === 'giftcodes' && (
        <div className="space-y-5">
          <form onSubmit={handleCreateGiftcode} className="rounded-2xl bg-[#0c101b] border border-white/10 p-5 space-y-4">
            <h2 className="text-base font-semibold text-slate-100">Create Giftcode</h2>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <input
                type="text"
                required
                placeholder="CODE2027"
                value={giftForm.code}
                onChange={(e) => setGiftForm((p) => ({ ...p, code: e.target.value.toUpperCase() }))}
                className="min-h-[42px] px-3 rounded-xl bg-black/45 border border-white/12 font-mono text-sm text-slate-100"
              />
              <input
                type="number"
                required
                min={1}
                placeholder="Reward (₹)"
                value={giftForm.reward_amount}
                onChange={(e) => setGiftForm((p) => ({ ...p, reward_amount: e.target.value }))}
                className="min-h-[42px] px-3 rounded-xl bg-black/45 border border-white/12 font-mono text-sm text-slate-100"
              />
              <input
                type="number"
                required
                min={1}
                placeholder="Max claims"
                value={giftForm.max_claims}
                onChange={(e) => setGiftForm((p) => ({ ...p, max_claims: e.target.value }))}
                className="min-h-[42px] px-3 rounded-xl bg-black/45 border border-white/12 font-mono text-sm text-slate-100"
              />
            </div>
            <button
              type="submit"
              className="min-h-[42px] px-4 rounded-xl bg-fuchsia-500 hover:bg-fuchsia-400 text-white text-sm font-semibold cursor-pointer"
            >
              Save Giftcode
            </button>
          </form>

          <div className="rounded-2xl bg-[#0c101b] border border-white/10 divide-y divide-white/8">
            {giftcodes.map((g) => (
              <div key={g.code} className="p-4 flex items-center justify-between gap-3">
                <div>
                  <p className="font-mono text-sm font-semibold text-fuchsia-300">{g.code}</p>
                  <p className="text-xs text-slate-400 font-mono tabular-nums mt-0.5">
                    ₹{g.reward_amount} reward · {g.claimed_count}/{g.max_claims} claimed
                  </p>
                </div>
                <span className="text-xs font-medium text-emerald-400">
                  {g.is_active ? 'Active' : 'Inactive'}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* USERS */}
      {section === 'users' && (
        <div className="space-y-4">
          <div className="flex gap-2">
            <input
              type="text"
              value={userQuery}
              onChange={(e) => setUserQuery(e.target.value)}
              placeholder="Search by TG ID, name, or @username"
              className="flex-1 min-h-[44px] px-3.5 rounded-xl bg-[#0c101b] border border-white/12 text-sm text-slate-100"
            />
            <button
              type="button"
              onClick={() => loadUsers(userQuery)}
              className="min-h-[44px] px-4 rounded-xl bg-cyan-400 text-slate-950 text-sm font-semibold cursor-pointer"
            >
              Search
            </button>
          </div>

          <div className="rounded-2xl bg-[#0c101b] border border-white/10 divide-y divide-white/8">
            {users.map((u) => (
              <div key={u.tg_id} className="p-4 flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-slate-100 flex items-center gap-2">
                    <Users className="w-3.5 h-3.5 text-slate-400" />
                    <span>{u.first_name || 'Member'}</span>
                    <span className="font-mono text-xs font-normal text-slate-400">{u.tg_id}</span>
                  </p>
                  <p className="text-xs font-mono tabular-nums text-slate-400 mt-0.5">
                    ₹{u.balance} · {u.refer_count} refs · Device: {u.device_verified ? 'Verified' : 'Unbound'} · {u.is_banned ? 'Banned' : 'Active'}
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => handleUnbindDevice(u.tg_id)}
                    className="min-h-[36px] px-3 rounded-lg bg-white/10 hover:bg-white/15 text-xs text-slate-200 cursor-pointer"
                  >
                    Unbind Device
                  </button>
                  <button
                    type="button"
                    onClick={() => handleBanToggle(u.tg_id, u.is_banned)}
                    className={`min-h-[36px] px-3 rounded-lg text-xs font-semibold cursor-pointer ${
                      u.is_banned
                        ? 'bg-emerald-500/20 text-emerald-300'
                        : 'bg-rose-500/20 text-rose-200'
                    }`}
                  >
                    {u.is_banned ? 'Unban' : 'Ban'}
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* BROADCAST QUEUE */}
      {section === 'broadcast' && (
        <div className="space-y-5">
          <form onSubmit={handleQueueBroadcast} className="rounded-2xl bg-[#0c101b] border border-white/10 p-5 space-y-4">
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-base font-semibold text-slate-100 flex items-center gap-2">
                <Megaphone className="w-4 h-4 text-cyan-300" />
                <span>Queue Broadcast (Cloudflare Cron Safe)</span>
              </h2>
              <button
                type="button"
                onClick={handleRunBroadcastTick}
                className="min-h-[38px] px-3 rounded-lg bg-white/10 hover:bg-white/15 text-xs font-medium text-slate-100 cursor-pointer"
              >
                Run Batch Tick
              </button>
            </div>
            <textarea
              rows={3}
              required
              value={broadcastHtml}
              onChange={(e) => setBroadcastHtml(e.target.value)}
              placeholder="<b>Happy New Year 2027!</b> New giftcode live now."
              className="w-full p-3 rounded-xl bg-black/45 border border-white/12 font-mono text-xs sm:text-sm text-slate-100"
            />
            <button
              type="submit"
              className="min-h-[42px] px-4 rounded-xl bg-cyan-400 hover:bg-cyan-300 text-slate-950 text-sm font-semibold cursor-pointer"
            >
              Queue Broadcast Job
            </button>
          </form>

          <div className="rounded-2xl bg-[#0c101b] border border-white/10 divide-y divide-white/8">
            {jobs.map((j) => (
              <div key={j.id} className="p-4 space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-mono text-slate-200">
                    Job #{j.id} · {j.status}
                  </span>
                  <span className="font-mono tabular-nums text-cyan-300">
                    {j.sent_count}/{j.total_users} sent (failed {j.failed_count})
                  </span>
                </div>
                <p className="text-xs text-slate-400 truncate font-mono">{j.payload_html}</p>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* DEEP SELF-TEST */}
      {section === 'selftest' && (
        <div className="space-y-4">
          <div className="rounded-2xl bg-[#0c101b] border border-white/10 p-5 flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-start gap-3">
              <ShieldAlert className="w-5 h-5 text-cyan-300 mt-0.5 shrink-0" />
              <div>
                <h2 className="text-base font-semibold text-slate-100">Deep Bot Verification Suite</h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  Verifies D1 schema, economy rules, safe write rollback, RC stock, force-channel admin health, and initData HMAC-SHA256.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={handleRunSelfTest}
              className="min-h-[44px] px-4 rounded-xl bg-gradient-to-r from-cyan-400 to-emerald-400 text-slate-950 text-sm font-semibold cursor-pointer"
            >
              Run Full Bot Self-Test
            </button>
          </div>

          {selfTest && (
            <div className="rounded-2xl bg-[#0c101b] border border-white/10 divide-y divide-white/8">
              {selfTest.checks.map((c) => (
                <div key={c.name} className="p-4 flex items-start justify-between gap-3">
                  <div className="flex items-start gap-2.5">
                    {c.ok ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-400 mt-0.5 shrink-0" />
                    ) : (
                      <XCircle className="w-4 h-4 text-rose-400 mt-0.5 shrink-0" />
                    )}
                    <div>
                      <p className="text-sm font-semibold text-slate-100">{c.name}</p>
                      <p className="text-xs text-slate-400 mt-0.5">{c.detail}</p>
                    </div>
                  </div>
                  <span className="font-mono tabular-nums text-xs text-slate-500 shrink-0">
                    {c.durationMs}ms
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
