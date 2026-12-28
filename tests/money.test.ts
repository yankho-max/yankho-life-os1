import { describe, expect, it } from 'vitest';
import {
  computeNetBalanceMinor,
  formatMinor,
  parseMajorToMinor,
  summarizeTransactionsByCurrency,
} from '../src/lib/money.ts';
import type { FinanceAccount, FinanceTransaction } from '../src/types/os.ts';

describe('minor-unit currency utilities', () => {
  it('parses decimal major amounts safely into integer minor units', () => {
    expect(parseMajorToMinor('19.99', 'USD')).toBe(1999);
    expect(parseMajorToMinor('1250.5', 'MWK')).toBe(125050);
    expect(parseMajorToMinor('0.10', 'GBP')).toBe(10);
    expect(parseMajorToMinor('', 'USD')).toBe(0);
  });

  it('formats minor units cleanly with currency symbols', () => {
    expect(formatMinor(12345, 'USD')).toContain('123.45');
    expect(formatMinor(0, 'GBP')).toContain('0.00');
  });

  it('aggregates cashflow isolated by explicit currency', () => {
    const base = { workspaceId: 'w', accountId: null, notes: '', createdAt: '', updatedAt: '' };
    const txs: FinanceTransaction[] = [
      { ...base, id: '1', txType: 'income', category: 'Salary', description: 'Pay', amountMinor: 100000, currency: 'USD', occurredOn: '2026-12-01' },
      { ...base, id: '2', txType: 'expense', category: 'Food', description: 'Meal', amountMinor: 2550, currency: 'USD', occurredOn: '2026-12-02' },
      { ...base, id: '3', txType: 'expense', category: 'Other', description: 'GBP spend', amountMinor: 5000, currency: 'GBP', occurredOn: '2026-12-02' },
    ];
    const usdSummary = summarizeTransactionsByCurrency(txs, 'USD', '2026-12');
    expect(usdSummary.incomeMinor).toBe(100000);
    expect(usdSummary.expenseMinor).toBe(2550);
    expect(usdSummary.netMinor).toBe(97450);
    expect(usdSummary.count).toBe(2);

    const accounts: FinanceAccount[] = [
      { id: 'a1', workspaceId: 'w', name: 'Main', accountType: 'checking', currency: 'USD', openingBalanceMinor: 50000, institution: '', createdAt: '', updatedAt: '' },
    ];
    expect(computeNetBalanceMinor(accounts, txs, 'USD')).toBe(147450);
  });
});
