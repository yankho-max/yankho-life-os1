import React, { useState } from 'react';
import { Download, Plus, Trash2 } from 'lucide-react';
import { currentMonthISO, exportToCSV, todayISO } from '../lib/calculations.ts';
import {
  computeNetBalanceMinor,
  formatMinor,
  parseMajorToMinor,
  summarizeTransactionsByCurrency,
  SUPPORTED_CURRENCIES,
} from '../lib/money.ts';
import { computeBudgetProgress } from '../lib/workspaceFeatures.ts';
import { useOS, type FinanceTransaction } from '../lib/store.tsx';
import type { CurrencyCode } from '../types/os.ts';
import {
  dangerBtnClass,
  EmptyState,
  inputClass,
  labelClass,
  MetricStrip,
  PageHeader,
  Panel,
  primaryBtnClass,
  secondaryBtnClass,
  SegmentedFilter,
} from '../components/ModulePrimitives.tsx';

export function FinanceModule() {
  const { data, upsertItem, deleteItem } = useOS();
  const currency = data.settings.defaultCurrency;
  const month = currentMonthISO();

  const [txFilter, setTxFilter] = useState<'all' | 'income' | 'expense' | 'transfer'>('all');
  const [txType, setTxType] = useState<FinanceTransaction['txType']>('expense');
  const [category, setCategory] = useState('Food');
  const [description, setDescription] = useState('');
  const [majorAmount, setMajorAmount] = useState('');
  const [txCurrency, setTxCurrency] = useState<CurrencyCode>(currency);
  const [occurredOn, setOccurredOn] = useState(todayISO());
  const [accountId, setAccountId] = useState('');

  const [accName, setAccName] = useState('');
  const [accBalance, setAccBalance] = useState('0');
  const [accType, setAccType] = useState<'checking' | 'savings' | 'cash' | 'mobile_money' | 'investment' | 'credit'>('checking');

  const [budgetMonth, setBudgetMonth] = useState(month);
  const [budgetCategory, setBudgetCategory] = useState('Food');
  const [budgetLimit, setBudgetLimit] = useState('');
  const [budgetCurrency, setBudgetCurrency] = useState<CurrencyCode>(currency);

  const budgetItems = computeBudgetProgress(data.budgets, data.transactions, budgetMonth);

  const netBalance = computeNetBalanceMinor(data.accounts, data.transactions, currency);
  const monthly = summarizeTransactionsByCurrency(data.transactions, currency, month);
  const filteredTx = data.transactions
    .filter((t) => (txFilter === 'all' ? true : t.txType === txFilter))
    .sort((a, b) => b.occurredOn.localeCompare(a.occurredOn));

  const handleAddTx = (e: React.FormEvent) => {
    e.preventDefault();
    const amountMinor = parseMajorToMinor(majorAmount, txCurrency);
    if (!description.trim() || amountMinor <= 0) return;
    upsertItem('transactions', {
      accountId: accountId || data.accounts[0]?.id || null,
      txType,
      category: category.trim() || 'General',
      description: description.trim(),
      amountMinor,
      currency: txCurrency,
      occurredOn: occurredOn || todayISO(),
      notes: '',
    });
    setDescription('');
    setMajorAmount('');
  };

  const handleAddAccount = (e: React.FormEvent) => {
    e.preventDefault();
    if (!accName.trim()) return;
    upsertItem('accounts', {
      name: accName.trim(),
      accountType: accType,
      currency,
      openingBalanceMinor: parseMajorToMinor(accBalance, currency),
      institution: '',
    });
    setAccName('');
    setAccBalance('0');
  };

  const handleSaveBudget = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedCategory = budgetCategory.trim();
    const limitMinor = parseMajorToMinor(budgetLimit, budgetCurrency);
    if (!trimmedCategory || limitMinor <= 0) return;

    const existing = data.budgets.find(
      (b) =>
        b.periodMonth === budgetMonth &&
        b.category.trim().toLowerCase() === trimmedCategory.toLowerCase()
    );
    upsertItem('budgets', {
      ...(existing ? { id: existing.id } : {}),
      category: trimmedCategory,
      periodMonth: budgetMonth,
      limitMinor,
      currency: budgetCurrency,
    });
    setBudgetLimit('');
  };

  const handleExportCSV = () => {
    const csv = exportToCSV(
      ['Date', 'Type', 'Category', 'Description', 'Amount Minor', 'Currency'],
      data.transactions.map((t) => [t.occurredOn, t.txType, t.category, t.description, t.amountMinor, t.currency])
    );
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `yankho-finance-${todayISO()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div>
      <PageHeader
        title="Finance"
        description="Ledger stored strictly in integer minor units with explicit ISO currency codes."
        actions={
          <button
            type="button"
            onClick={handleExportCSV}
            disabled={data.transactions.length === 0}
            className={`${secondaryBtnClass} disabled:opacity-50`}
          >
            <Download className="w-3.5 h-3.5" />
            <span>Export CSV</span>
          </button>
        }
      />

      <MetricStrip
        items={[
          { label: `Net Balance (${currency})`, value: formatMinor(netBalance, currency) },
          { label: `Income (${month})`, value: formatMinor(monthly.incomeMinor, currency), tone: 'positive' },
          { label: `Expenses (${month})`, value: formatMinor(monthly.expenseMinor, currency), tone: monthly.expenseMinor > 0 ? 'danger' : 'default' },
          {
            label: `Net Cashflow (${month})`,
            value: formatMinor(monthly.netMinor, currency),
            tone: monthly.netMinor >= 0 ? 'positive' : 'danger',
          },
        ]}
      />

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 mb-6">
        <Panel title="Record Transaction" className="lg:col-span-2">
          <form onSubmit={handleAddTx} className="grid grid-cols-1 sm:grid-cols-6 gap-3">
            <div className="sm:col-span-2">
              <label className={labelClass} htmlFor="tx-type">Type</label>
              <select
                id="tx-type"
                value={txType}
                onChange={(e) => setTxType(e.target.value as FinanceTransaction['txType'])}
                className={inputClass}
              >
                <option value="expense">Expense</option>
                <option value="income">Income</option>
                <option value="transfer">Transfer</option>
              </select>
            </div>
            <div className="sm:col-span-2">
              <label className={labelClass} htmlFor="tx-cat">Category</label>
              <input
                id="tx-cat"
                required
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                placeholder="Food, Tuition, Salary"
                className={inputClass}
              />
            </div>
            <div className="sm:col-span-2">
              <label className={labelClass} htmlFor="tx-date">Date</label>
              <input
                id="tx-date"
                type="date"
                value={occurredOn}
                onChange={(e) => setOccurredOn(e.target.value)}
                className={inputClass}
              />
            </div>
            <div className="sm:col-span-3">
              <label className={labelClass} htmlFor="tx-desc">Description</label>
              <input
                id="tx-desc"
                required
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Short description"
                className={inputClass}
              />
            </div>
            <div className="sm:col-span-2">
              <label className={labelClass} htmlFor="tx-amt">Amount ({txCurrency})</label>
              <input
                id="tx-amt"
                type="number"
                step="0.01"
                min="0.01"
                required
                value={majorAmount}
                onChange={(e) => setMajorAmount(e.target.value)}
                placeholder="0.00"
                className={`${inputClass} font-mono tabular-nums`}
              />
            </div>
            <div className="sm:col-span-1">
              <label className={labelClass} htmlFor="tx-cur">Currency</label>
              <select
                id="tx-cur"
                value={txCurrency}
                onChange={(e) => setTxCurrency(e.target.value as CurrencyCode)}
                className={inputClass}
              >
                {SUPPORTED_CURRENCIES.map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
            </div>
            {data.accounts.length > 0 && (
              <div className="sm:col-span-3">
                <label className={labelClass} htmlFor="tx-acc">Account</label>
                <select
                  id="tx-acc"
                  value={accountId || data.accounts[0]?.id || ''}
                  onChange={(e) => setAccountId(e.target.value)}
                  className={inputClass}
                >
                  {data.accounts.map((a) => (
                    <option key={a.id} value={a.id}>{a.name} ({a.currency})</option>
                  ))}
                </select>
              </div>
            )}
            <div className={`${data.accounts.length > 0 ? 'sm:col-span-3' : 'sm:col-span-6'} flex items-end justify-end`}>
              <button type="submit" className={primaryBtnClass}>
                <Plus className="w-4 h-4" />
                <span>Add Entry</span>
              </button>
            </div>
          </form>
        </Panel>

        <Panel title="Accounts">
          <form onSubmit={handleAddAccount} className="space-y-3 mb-4 pb-4 border-b border-slate-200 dark:border-slate-800">
            <input
              required
              value={accName}
              onChange={(e) => setAccName(e.target.value)}
              placeholder="Account name"
              className={inputClass}
              aria-label="Account name"
            />
            <div className="grid grid-cols-2 gap-2">
              <select
                value={accType}
                onChange={(e) => setAccType(e.target.value as typeof accType)}
                className={inputClass}
                aria-label="Account type"
              >
                <option value="checking">Checking</option>
                <option value="savings">Savings</option>
                <option value="cash">Cash</option>
                <option value="mobile_money">Mobile Money</option>
                <option value="investment">Investment</option>
                <option value="credit">Credit</option>
              </select>
              <input
                type="number"
                step="0.01"
                value={accBalance}
                onChange={(e) => setAccBalance(e.target.value)}
                placeholder="Opening balance"
                className={`${inputClass} font-mono tabular-nums`}
                aria-label="Opening balance"
              />
            </div>
            <button type="submit" className={`${secondaryBtnClass} w-full`}>
              Add Account ({currency})
            </button>
          </form>
          {data.accounts.length === 0 ? (
            <p className="text-xs text-slate-500 dark:text-slate-400">No accounts created yet.</p>
          ) : (
            <ul className="divide-y divide-slate-200 dark:divide-slate-800">
              {data.accounts.map((acc) => (
                <li key={acc.id} className="py-2 flex items-center justify-between gap-2 text-xs">
                  <div className="min-w-0">
                    <div className="font-medium text-slate-900 dark:text-slate-100 truncate">{acc.name}</div>
                    <div className="text-slate-500 dark:text-slate-400 capitalize">{acc.accountType.replace('_', ' ')}</div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="font-mono tabular-nums text-slate-700 dark:text-slate-300">
                      {formatMinor(acc.openingBalanceMinor, acc.currency)}
                    </span>
                    <button
                      type="button"
                      onClick={() => deleteItem('accounts', acc.id, acc.name)}
                      className="text-rose-600 hover:text-rose-500 p-1 cursor-pointer"
                      aria-label={`Delete ${acc.name}`}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>

      <Panel
        title="Monthly Budgets"
        subtitle="Set spending limits per category and compare live recorded expenses against each cap."
        className="mb-6"
        action={
          <input
            type="month"
            value={budgetMonth}
            onChange={(e) => setBudgetMonth(e.target.value || month)}
            aria-label="Budget month"
            className={`${inputClass} w-40 min-h-[34px] py-1 text-xs font-mono`}
          />
        }
      >
        <form onSubmit={handleSaveBudget} className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 mb-5 pb-4 border-b border-slate-200 dark:border-slate-800">
          <div className="sm:col-span-4">
            <label className={labelClass} htmlFor="budget-cat">Category</label>
            <input
              id="budget-cat"
              required
              value={budgetCategory}
              onChange={(e) => setBudgetCategory(e.target.value)}
              placeholder="Food, Transport, Tuition"
              className={inputClass}
            />
          </div>
          <div className="sm:col-span-4">
            <label className={labelClass} htmlFor="budget-limit">Monthly Limit ({budgetCurrency})</label>
            <input
              id="budget-limit"
              type="number"
              step="0.01"
              min="0.01"
              required
              value={budgetLimit}
              onChange={(e) => setBudgetLimit(e.target.value)}
              placeholder="0.00"
              className={`${inputClass} font-mono tabular-nums`}
            />
          </div>
          <div className="sm:col-span-2">
            <label className={labelClass} htmlFor="budget-cur">Currency</label>
            <select
              id="budget-cur"
              value={budgetCurrency}
              onChange={(e) => setBudgetCurrency(e.target.value as CurrencyCode)}
              className={inputClass}
            >
              {SUPPORTED_CURRENCIES.map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
          </div>
          <div className="sm:col-span-2 flex items-end">
            <button type="submit" className={`${primaryBtnClass} w-full`}>
              <Plus className="w-4 h-4" />
              <span>Save Budget</span>
            </button>
          </div>
        </form>

        {budgetItems.length === 0 ? (
          <p className="text-xs text-slate-500 dark:text-slate-400">
            No category budgets defined for {budgetMonth}. Add one above to monitor spending limits.
          </p>
        ) : (
          <ul className="divide-y divide-slate-200 dark:divide-slate-800">
            {budgetItems.map((item) => {
              const barColor =
                item.status === 'over_budget'
                  ? 'bg-rose-600'
                  : item.status === 'near_limit'
                  ? 'bg-amber-500'
                  : 'bg-emerald-600';
              const statusText =
                item.status === 'over_budget'
                  ? 'Over budget'
                  : item.status === 'near_limit'
                  ? 'Near limit'
                  : 'On track';
              return (
                <li key={item.budget.id} className="py-3 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-slate-900 dark:text-slate-100">
                        {item.budget.category}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded font-mono text-[10px] ${
                          item.status === 'over_budget'
                            ? 'bg-rose-100 dark:bg-rose-950/40 text-rose-800 dark:text-rose-300'
                            : item.status === 'near_limit'
                            ? 'bg-amber-100 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300'
                            : 'bg-emerald-100 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300'
                        }`}
                      >
                        {statusText}
                      </span>
                    </div>
                    <div className="flex items-center gap-3 font-mono tabular-nums text-slate-700 dark:text-slate-300">
                      <span>
                        {formatMinor(item.spentMinor, item.budget.currency)} /{' '}
                        {formatMinor(item.budget.limitMinor, item.budget.currency)} ({item.percentUsed}%)
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          deleteItem('budgets', item.budget.id, `${item.budget.category} (${item.budget.periodMonth})`)
                        }
                        className={dangerBtnClass}
                        aria-label={`Delete budget ${item.budget.category}`}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                  <div className="h-1.5 w-full rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                    <div
                      className={`h-full rounded-full ${barColor}`}
                      style={{ width: `${Math.min(100, item.percentUsed)}%` }}
                    />
                  </div>
                  <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                    {item.remainingMinor >= 0
                      ? `${formatMinor(item.remainingMinor, item.budget.currency)} remaining`
                      : `${formatMinor(Math.abs(item.remainingMinor), item.budget.currency)} over limit`}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Panel>

      <Panel
        title="Transaction Ledger"
        action={
          <SegmentedFilter
            value={txFilter}
            onChange={setTxFilter}
            options={[
              { value: 'all', label: 'All' },
              { value: 'income', label: 'Income' },
              { value: 'expense', label: 'Expense' },
              { value: 'transfer', label: 'Transfer' },
            ]}
          />
        }
      >
        {filteredTx.length === 0 ? (
          <EmptyState
            title="No transactions recorded"
            description="Add an income, expense, or transfer entry above to build your financial ledger."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
                  <th className="py-2.5 text-left font-medium">Date</th>
                  <th className="py-2.5 text-left font-medium">Description</th>
                  <th className="py-2.5 text-left font-medium">Category</th>
                  <th className="py-2.5 text-right font-medium">Amount</th>
                  <th className="py-2.5 text-right font-medium sr-only">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {filteredTx.map((tx) => (
                  <tr key={tx.id}>
                    <td className="py-3 pr-4 font-mono tabular-nums text-xs text-slate-500 dark:text-slate-400 whitespace-nowrap">
                      {tx.occurredOn}
                    </td>
                    <td className="py-3 pr-4 font-medium text-slate-900 dark:text-slate-100">
                      {tx.description}
                    </td>
                    <td className="py-3 pr-4 text-xs text-slate-600 dark:text-slate-400">
                      {tx.category} · {tx.txType}
                    </td>
                    <td
                      className={`py-3 pr-4 text-right font-mono tabular-nums text-xs font-medium whitespace-nowrap ${
                        tx.txType === 'income'
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : tx.txType === 'expense'
                          ? 'text-rose-700 dark:text-rose-400'
                          : 'text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      {tx.txType === 'income' ? '+' : tx.txType === 'expense' ? '-' : ''}
                      {formatMinor(tx.amountMinor, tx.currency)}
                    </td>
                    <td className="py-3 text-right">
                      <button
                        type="button"
                        onClick={() => deleteItem('transactions', tx.id, tx.description)}
                        className={dangerBtnClass}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </div>
  );
}
