import React, { useState } from 'react';
import { Sparkles, Ticket } from 'lucide-react';
import type { AppConfig } from '../types';

interface GiftcodeTabProps {
  config: AppConfig;
  onRedeem: (code: string) => Promise<void>;
}

export const GiftcodeTab: React.FC<GiftcodeTabProps> = ({ config, onRedeem }) => {
  const [code, setCode] = useState('');
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = code.trim().toUpperCase();
    if (!clean) return;
    setLoading(true);
    try {
      await onRedeem(clean);
      setCode('');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="max-w-xl mx-auto space-y-5 animate-rise">
      <div className="app-card p-6 space-y-5 bg-gradient-to-br from-violet-50/90 via-white to-fuchsia-50/50">
        <div className="flex items-center gap-3">
          <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-violet-500 to-purple-600 text-white shadow-md shadow-violet-500/20">
            <Ticket className="h-6 w-6" />
          </span>
          <div>
            <h2 className="text-xl font-bold text-slate-900">Redeem Gift Code</h2>
            <p className="text-sm text-slate-600">
              Enter a drop code from {config.bot_handle || '@cashrc2027app'} to add instant wallet credit.
            </p>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3">
          <label htmlFor="giftcode-input" className="block text-xs font-semibold text-slate-700">
            Gift Code
          </label>
          <input
            id="giftcode-input"
            type="text"
            value={code}
            onChange={(e) => setCode(e.target.value.toUpperCase())}
            placeholder="E.g. NEWYEAR2027"
            autoComplete="off"
            className="min-h-[48px] w-full rounded-xl border border-slate-300 bg-white px-4 font-mono text-base font-semibold tracking-wider text-slate-900 placeholder:text-slate-400 focus:border-violet-500 focus:outline-none focus:ring-2 focus:ring-violet-200"
          />
          <button
            type="submit"
            disabled={loading || !code.trim()}
            className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-violet-600 px-5 text-sm font-semibold text-white shadow-sm transition hover:bg-violet-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Sparkles className="h-4 w-4" />
            {loading ? 'Checking Code…' : 'Claim Gift Code'}
          </button>
        </form>
      </div>

      <div className="app-card p-5 space-y-2.5 text-sm text-slate-600">
        <h3 className="text-sm font-bold text-slate-900">Tips for Gift Code Drops</h3>
        <div className="flex items-start gap-2.5">
          <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-violet-500" />
          <span>Each gift code can be redeemed once per verified account before claim limits fill up.</span>
        </div>
        <div className="flex items-start gap-2.5">
          <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-blue-500" />
          <span>You can also tap <strong>Gift Code</strong> directly inside the Telegram bot menu to paste a code in chat.</span>
        </div>
      </div>
    </div>
  );
};
