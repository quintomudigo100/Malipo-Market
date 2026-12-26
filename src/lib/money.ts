import Decimal from 'decimal.js';
import type { InstallmentFrequency } from '../types/malipo';

Decimal.set({ precision: 20, rounding: Decimal.ROUND_HALF_UP });

export const PLATFORM_CAP_KSH = new Decimal('1000000000000'); // KSH 1 Trillion
export const ADMIN_CAP_FUND_MAX_KSH = 2_000_000; // KSH 2,000,000 per transaction limit
export const MARKETPLACE_FEE_RATE = new Decimal('0.01'); // 1%
export const PROVIDER_REG_FEE_KSH = new Decimal('5000');
export const PROVIDER_INIT_COLLATERAL_KSH = new Decimal('5000');
export const PROVIDER_TOTAL_ENTRY_KSH = PROVIDER_REG_FEE_KSH.plus(PROVIDER_INIT_COLLATERAL_KSH);

export function toDecimal(value: number | string | Decimal): Decimal {
  return new Decimal(value || 0);
}

export function toNumber(d: Decimal): number {
  return Number(d.toFixed(2));
}

export function formatKsh(value: number | string | Decimal): string {
  const num = toDecimal(value).toNumber();
  return `KSH ${num.toLocaleString('en-KE', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  })}`;
}

export function computeMarketplaceSettlement(grossKsh: number) {
  const gross = toDecimal(grossKsh);
  const fee = gross.times(MARKETPLACE_FEE_RATE).toDecimalPlaces(2);
  const sellerNet = gross.minus(fee).toDecimalPlaces(2);
  return {
    grossKsh: toNumber(gross),
    feeKsh: toNumber(fee),
    sellerNetKsh: toNumber(sellerNet),
  };
}

export function computeInstallmentPlan(
  priceKsh: number,
  initialDepositKsh: number,
  installmentAmountKsh: number,
  frequency: InstallmentFrequency
) {
  const price = toDecimal(priceKsh);
  const deposit = Decimal.min(price, Decimal.max(0, toDecimal(initialDepositKsh)));
  const remaining = price.minus(deposit);
  const perInstallment = Decimal.max(100, toDecimal(installmentAmountKsh));
  const numInstallments = remaining.gt(0) ? Math.ceil(remaining.div(perInstallment).toNumber()) : 0;
  const pct = price.gt(0) ? deposit.div(price).times(100).toDecimalPlaces(1) : new Decimal(100);

  const daysMap: Record<InstallmentFrequency, number> = {
    daily: 1,
    weekly: 7,
    biweekly: 14,
    monthly: 30,
    custom: 10,
  };
  const nextDate = new Date(Date.now() + daysMap[frequency] * 86400_000).toISOString().slice(0, 10);

  return {
    totalPriceKsh: toNumber(price),
    initialDepositKsh: toNumber(deposit),
    remainingBalanceKsh: toNumber(remaining),
    installmentAmountKsh: toNumber(perInstallment),
    numberOfInstallments: numInstallments,
    paymentPercentage: pct.toNumber(),
    nextPaymentDate: nextDate,
  };
}

export function computeStandardTopUp(desiredCollateralKsh: number) {
  const total = toDecimal(desiredCollateralKsh);
  const providerPays = total.times('0.9').toDecimalPlaces(2);
  const platformContributes = total.minus(providerPays).toDecimalPlaces(2);
  return {
    totalCollateralKsh: toNumber(total),
    providerPaidKsh: toNumber(providerPays),
    platformContributionKsh: toNumber(platformContributes),
  };
}

export function computeDiscountedCollateral(desiredCollateralKsh: number) {
  const total = toDecimal(desiredCollateralKsh);
  const providerPays = total.times('0.9').toDecimalPlaces(2);
  return {
    totalCollateralKsh: toNumber(total),
    providerPaidKsh: toNumber(providerPays),
    platformContributionKsh: 0,
  };
}

export function computeFundNetKsh(grossKsh: number, ratePercent: number, type: 'DEPOSIT' | 'WITHDRAWAL') {
  const gross = toDecimal(grossKsh);
  const fee = gross.times(toDecimal(ratePercent).div(100)).toDecimalPlaces(2);
  const net = type === 'DEPOSIT' ? gross.minus(fee) : gross.minus(fee);
  return {
    grossKsh: toNumber(gross),
    feeKsh: toNumber(fee),
    netKsh: toNumber(Decimal.max(0, net)),
  };
}

export function maskFloatlinkAccount(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length <= 4) return 'FL-****';
  return `${trimmed.slice(0, 4)}••••${trimmed.slice(-3)}`;
}

export function generateMalipoCode(prefix: 'TX-MALIPO' | 'ORD-ML' | 'ESC-ML' | 'USR-ML' | 'WLT-ML' | 'DSP-ML'): string {
  const stamp = Date.now().toString().slice(-6);
  const rand = Math.floor(100 + Math.random() * 900);
  return `${prefix}-${stamp}${rand}`;
}
