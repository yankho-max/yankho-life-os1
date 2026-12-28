import type { CurrencyCode, FinanceAccount, FinanceTransaction } from '../types/os.ts';

const CURRENCY_DECIMALS: Record<CurrencyCode, number> = {
  USD: 2,
  GBP: 2,
  EUR: 2,
  MWK: 2,
  ZAR: 2,
};

export const SUPPORTED_CURRENCIES: CurrencyCode[] = ['USD', 'GBP', 'EUR', 'MWK', 'ZAR'];

export function getMinorFactor(currency: CurrencyCode): number {
  return 10 ** (CURRENCY_DECIMALS[currency] ?? 2);
}

export function parseMajorToMinor(input: string, currency: CurrencyCode): number {
  const cleaned = input.replace(/[^0-9.-]/g, '').trim();
  if (!cleaned) return 0;
  const numeric = Number(cleaned);
  if (!Number.isFinite(numeric)) return 0;
  return Math.round(numeric * getMinorFactor(currency));
}

export function formatMinor(amountMinor: number, currency: CurrencyCode): string {
  const safeMinor = Number.isFinite(amountMinor) ? Math.round(amountMinor) : 0;
  const major = safeMinor / getMinorFactor(currency);
  try {
    return new Intl.NumberFormat('en-GB', {
      style: 'currency',
      currency,
      minimumFractionDigits: CURRENCY_DECIMALS[currency] ?? 2,
      maximumFractionDigits: CURRENCY_DECIMALS[currency] ?? 2,
    }).format(major);
  } catch {
    return `${currency} ${major.toFixed(2)}`;
  }
}

export function summarizeTransactionsByCurrency(
  transactions: FinanceTransaction[],
  targetCurrency: CurrencyCode,
  monthPrefix?: string
): { incomeMinor: number; expenseMinor: number; netMinor: number; count: number } {
  let incomeMinor = 0;
  let expenseMinor = 0;
  let count = 0;
  for (const tx of transactions) {
    if (tx.currency !== targetCurrency) continue;
    if (monthPrefix && !tx.occurredOn.startsWith(monthPrefix)) continue;
    count += 1;
    if (tx.txType === 'income') incomeMinor += Math.round(tx.amountMinor);
    if (tx.txType === 'expense') expenseMinor += Math.round(tx.amountMinor);
  }
  return {
    incomeMinor,
    expenseMinor,
    netMinor: incomeMinor - expenseMinor,
    count,
  };
}

export function computeNetBalanceMinor(
  accounts: FinanceAccount[],
  transactions: FinanceTransaction[],
  targetCurrency: CurrencyCode
): number {
  const opening = accounts
    .filter((a) => a.currency === targetCurrency)
    .reduce((sum, a) => sum + Math.round(a.openingBalanceMinor), 0);
  const { netMinor } = summarizeTransactionsByCurrency(transactions, targetCurrency);
  return opening + netMinor;
}
