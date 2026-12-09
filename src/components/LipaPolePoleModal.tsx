import React, { useMemo, useState } from 'react';
import { X, ShieldCheck, Calendar } from 'lucide-react';
import { toast } from 'sonner';
import { computeInstallmentPlan, formatKsh } from '../lib/money';
import { createMarketplaceOrder } from '../lib/malipoEngine';
import type { InstallmentFrequency, Product, UserProfile, Wallet } from '../types/malipo';

interface Props {
  product: Product | null;
  profile: UserProfile | null;
  wallet: Wallet | null;
  initialMode?: 'LIPA_POLE_POLE' | 'BUY_NOW';
  onClose: () => void;
  onSuccess: (orderCode: string) => void;
  onRequireAuth: () => void;
}

export const LipaPolePoleModal: React.FC<Props> = ({
  product,
  profile,
  wallet,
  initialMode = 'LIPA_POLE_POLE',
  onClose,
  onSuccess,
  onRequireAuth,
}) => {
  const minDeposit = useMemo(() => {
    if (!product) return 0;
    const pct = product.minDepositPercent || 20;
    return Math.round((product.priceKsh * pct) / 100);
  }, [product]);

  const [mode, setMode] = useState<'LIPA_POLE_POLE' | 'BUY_NOW'>(initialMode);
  const [depositKsh, setDepositKsh] = useState<number>(minDeposit || 20000);
  const [installmentKsh, setInstallmentKsh] = useState<number>(10000);
  const [frequency, setFrequency] = useState<InstallmentFrequency>('weekly');
  const [submitting, setSubmitting] = useState(false);

  if (!product) return null;

  const effectiveDeposit = mode === 'BUY_NOW' ? product.priceKsh : Math.max(minDeposit, Math.min(product.priceKsh, depositKsh));
  const plan = computeInstallmentPlan(product.priceKsh, effectiveDeposit, installmentKsh, frequency);
  const availableWallet = wallet?.availableKsh || 0;
  const hasEnough = availableWallet >= effectiveDeposit;

  const handleConfirm = async () => {
    if (!profile) {
      onRequireAuth();
      return;
    }
    if (!hasEnough) {
      toast.error(`Need ${formatKsh(effectiveDeposit)} in your KSH wallet. Fund your wallet via FloatLink on the Escrow page.`);
      return;
    }
    setSubmitting(true);
    try {
      const res = await createMarketplaceOrder({
        buyerUid: profile.uid,
        buyerName: profile.fullName,
        product,
        purchaseMode: mode,
        initialDepositKsh: effectiveDeposit,
        installmentAmountKsh: installmentKsh,
        frequency,
      });
      toast.success(`Order ${res.orderCode} created · ${formatKsh(effectiveDeposit)} locked in Marketplace Escrow`);
      onSuccess(res.orderCode);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to create order');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
      <div className="bg-white border border-slate-200 rounded-xl max-w-2xl w-full p-6 sm:p-8 relative my-8">
        <button
          type="button"
          onClick={onClose}
          aria-label="Close installment configurator"
          className="absolute top-4 right-4 p-2 text-slate-400 hover:text-slate-700 rounded-lg"
        >
          <X className="w-5 h-5" />
        </button>

        <div className="flex items-center gap-2 text-xs font-medium text-emerald-700">
          <ShieldCheck className="w-4 h-4" />
          <span>Escrow-Protected Purchase</span>
        </div>
        <h2 className="mt-1 text-2xl font-semibold text-slate-900">{product.name}</h2>
        <p className="text-sm text-slate-500">
          {product.shopName} · {product.county}, {product.town}
        </p>

        <div className="mt-5 flex items-center gap-1 p-1 bg-slate-100 rounded-lg w-fit">
          <button
            type="button"
            onClick={() => setMode('LIPA_POLE_POLE')}
            className={`px-4 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
              mode === 'LIPA_POLE_POLE' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Lipa Pole Pole (Installments)
          </button>
          <button
            type="button"
            onClick={() => setMode('BUY_NOW')}
            className={`px-4 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
              mode === 'BUY_NOW' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Buy Now (100% Escrow)
          </button>
        </div>

        {mode === 'LIPA_POLE_POLE' && (
          <div className="mt-5 grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Initial Deposit (Min {formatKsh(minDeposit)})
              </label>
              <input
                type="number"
                min={minDeposit}
                max={product.priceKsh}
                step={500}
                value={effectiveDeposit}
                onChange={(e) => setDepositKsh(Number(e.target.value))}
                className="w-full px-3 py-2 text-sm font-mono-num border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-600"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Installment Amount (KSH)
              </label>
              <input
                type="number"
                min={500}
                max={product.priceKsh}
                step={500}
                value={installmentKsh}
                onChange={(e) => setInstallmentKsh(Number(e.target.value))}
                className="w-full px-3 py-2 text-sm font-mono-num border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-600"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Frequency</label>
              <select
                value={frequency}
                onChange={(e) => setFrequency(e.target.value as InstallmentFrequency)}
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-emerald-600"
              >
                <option value="daily">Daily</option>
                <option value="weekly">Weekly</option>
                <option value="biweekly">Biweekly</option>
                <option value="monthly">Monthly</option>
                <option value="custom">Custom Schedule</option>
              </select>
            </div>
          </div>
        )}

        <div className="mt-6 border border-slate-200 rounded-xl p-5 bg-slate-50/70 space-y-3">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-sm">
            <div>
              <p className="text-xs text-slate-500">Product Price</p>
              <p className="font-mono-num font-semibold text-slate-900">{formatKsh(plan.totalPriceKsh)}</p>
            </div>
            <div>
              <p className="text-xs text-slate-500">Initial Escrow Lock</p>
              <p className="font-mono-num font-semibold text-emerald-700">{formatKsh(plan.initialDepositKsh)}</p>
            </div>
            <div>
              <p className="text-xs text-slate-500">Remaining Balance</p>
              <p className="font-mono-num font-semibold text-slate-900">{formatKsh(plan.remainingBalanceKsh)}</p>
            </div>
            <div>
              <p className="text-xs text-slate-500">Installments Left</p>
              <p className="font-mono-num font-semibold text-slate-900">
                {plan.numberOfInstallments} ({plan.paymentPercentage}% paid)
              </p>
            </div>
          </div>

          <div className="w-full bg-slate-200 h-2 rounded-full overflow-hidden">
            <div
              className="bg-emerald-600 h-full transition-all"
              style={{ width: `${plan.paymentPercentage}%` }}
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 pt-1">
            <span className="inline-flex items-center gap-1.5">
              <Calendar className="w-3.5 h-3.5 text-slate-500" />
              Next payment: {plan.nextPaymentDate}
            </span>
            <span>
              Available Wallet:{' '}
              <strong className={`font-mono-num ${hasEnough ? 'text-slate-900' : 'text-red-600'}`}>
                {formatKsh(availableWallet)}
              </strong>
            </span>
          </div>
        </div>

        <p className="mt-4 text-xs text-slate-500 leading-relaxed">
          Funds move from your KSH wallet into Malipo Marketplace Escrow. The seller cannot withdraw escrowed funds until 100% is paid, payment is approved, goods are delivered, and you confirm receipt (1% marketplace fee goes to Treasury on release).
        </p>

        <div className="mt-6 flex items-center justify-end gap-3">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-sm font-medium text-slate-700 border border-slate-200 rounded-lg hover:bg-slate-50"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={submitting}
            onClick={handleConfirm}
            className="px-5 py-2 text-sm font-medium text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 transition-colors disabled:opacity-60"
          >
            {submitting
              ? 'Locking Escrow...'
              : profile
                ? `Lock ${formatKsh(effectiveDeposit)} in Escrow`
                : 'Sign In to Purchase'}
          </button>
        </div>
      </div>
    </div>
  );
};
