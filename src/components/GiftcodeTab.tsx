import { CheckCircle2, Gift } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { apiRequest } from '../lib/api';

interface GiftcodeTabProps {
  balance: number;
  onRedeemed: (newBalance: number, reward: number) => void;
}

export function GiftcodeTab({ balance, onRedeemed }: GiftcodeTabProps) {
  const [code, setCode] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<{ reward: number; settled: number } | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccess(null);
    const cleaned = code.trim().toUpperCase();
    if (!cleaned) {
      setError('Enter a giftcode to redeem.');
      return;
    }

    setLoading(true);
    try {
      const res = await apiRequest<{ ok: boolean; reward: number; penaltySettled: number; newBalance: number }>(
        '/api/giftcode/redeem',
        {
          method: 'POST',
          body: JSON.stringify({ code: cleaned }),
        },
      );
      setSuccess({ reward: res.reward, settled: res.penaltySettled || 0 });
      setCode('');
      onRedeemed(res.newBalance, res.reward);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Giftcode could not be redeemed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="space-y-6 animate-rise">
      <div>
        <h1 className="text-3xl font-bold tracking-tight text-slate-100">Giftcode</h1>
        <p className="mt-1 text-sm text-slate-400">
          Redeem official drop codes posted in the CASH RC 2027 channels. Each code can be claimed once per account.
        </p>
      </div>

      <div className="rgb-frame p-6 sm:p-8 space-y-6 max-w-2xl">
        <div className="flex items-center justify-between gap-4 pb-4 border-b border-white/8">
          <div className="flex items-center gap-3">
            <Gift className="w-6 h-6 text-fuchsia-300" />
            <div>
              <p className="text-sm font-semibold text-slate-100">Instant Balance Credit</p>
              <p className="text-xs text-slate-400">Applied atomically to your vault</p>
            </div>
          </div>
          <div className="text-right">
            <p className="text-xs text-slate-400">Balance</p>
            <p className="font-mono tabular-nums text-xl font-bold text-white">₹{balance}</p>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-2">
            <label htmlFor="giftcode-input" className="text-xs font-medium text-slate-400">
              Promo Code
            </label>
            <input
              id="giftcode-input"
              type="text"
              value={code}
              onChange={(e) => setCode(e.target.value.toUpperCase())}
              placeholder="Enter giftcode (e.g. NEWYEAR2027)"
              autoComplete="off"
              className="w-full min-h-[48px] px-4 rounded-xl bg-black/45 border border-white/15 font-mono text-sm sm:text-base tracking-wider text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-fuchsia-400"
            />
          </div>

          {error && (
            <div className="p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-200">
              {error}
            </div>
          )}

          {success && (
            <div className="flex items-start gap-2.5 p-3.5 rounded-xl bg-emerald-500/10 border border-emerald-400/30 text-xs text-emerald-200">
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-400" />
              <div>
                <p className="font-semibold">Credited ₹{success.reward} to your vault.</p>
                {success.settled > 0 && (
                  <p className="mt-0.5 text-emerald-300/80">
                    ₹{success.settled} was applied toward your pending retention adjustment.
                  </p>
                )}
              </div>
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="w-full min-h-[48px] rounded-xl bg-gradient-to-r from-fuchsia-500 via-violet-500 to-cyan-400 text-white text-sm font-semibold hover:brightness-110 disabled:opacity-50 transition cursor-pointer"
          >
            {loading ? 'Checking Code...' : 'Redeem Giftcode'}
          </button>
        </form>
      </div>
    </div>
  );
}
