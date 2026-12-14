import type { BudgetCap, Transaction } from '../types';

export type SpendingPace = 'fast' | 'slow' | 'on-track' | 'no-budget' | 'no-spend';

export interface CategorySpend {
  category: string;
  amount: number;
}

export interface SmartFinancialInsights {
  currentMonth: string;
  previousMonth: string;
  daysRemaining: number;
  monthProgressPercent: number;
  monthlyBudget: number | null;
  budgetScope: 'total' | 'categories' | null;
  budgetedSpend: number;
  budgetedExpenseCount: number;
  remainingBudget: number | null;
  dailySafeToSpend: number | null;
  budgetSpendPercent: number | null;
  spendingPace: SpendingPace;
  currentTopCategory: CategorySpend | null;
  previousTopCategory: CategorySpend | null;
  previousMonthSpendForCurrentTop: number | null;
}

function monthKey(year: number, monthIndex: number): string {
  return `${year}-${String(monthIndex + 1).padStart(2, '0')}`;
}

function categoryTotals(transactions: Transaction[], month: string): Map<string, number> {
  const totals = new Map<string, number>();
  for (const transaction of transactions) {
    if (
      transaction.type !== 'Debit'
      || transaction.date.slice(0, 7) !== month
      || !Number.isFinite(transaction.amount)
      || transaction.amount <= 0
    ) continue;

    totals.set(transaction.category, (totals.get(transaction.category) ?? 0) + transaction.amount);
  }
  return totals;
}

function topCategory(totals: Map<string, number>): CategorySpend | null {
  const top = [...totals.entries()].sort((left, right) => (
    right[1] - left[1] || left[0].localeCompare(right[0])
  ))[0];
  return top ? { category: top[0], amount: top[1] } : null;
}

export function getSmartFinancialInsights(
  transactions: Transaction[],
  budgets: BudgetCap[],
  now: Date = new Date(),
): SmartFinancialInsights {
  const year = now.getFullYear();
  const monthIndex = now.getMonth();
  const currentMonth = monthKey(year, monthIndex);
  const previousDate = new Date(year, monthIndex - 1, 1);
  const previousMonth = monthKey(previousDate.getFullYear(), previousDate.getMonth());
  const daysInMonth = new Date(year, monthIndex + 1, 0).getDate();
  const daysRemaining = Math.max(1, daysInMonth - now.getDate() + 1);
  const monthProgressPercent = (now.getDate() / daysInMonth) * 100;
  const currentBudgets = budgets.filter((budget) => (
    budget.month === currentMonth && Number.isFinite(budget.amount) && budget.amount > 0
  ));
  const overallBudget = currentBudgets.find((budget) => budget.category === null);
  const categoryBudgets = currentBudgets.filter((budget) => budget.category !== null);
  const categoryCaps = new Set(categoryBudgets.flatMap((budget) => budget.category ? [budget.category] : []));
  const monthlyBudget = overallBudget
    ? overallBudget.amount
    : categoryBudgets.reduce((sum, budget) => sum + budget.amount, 0) || null;
  const currentMonthDebits = transactions.filter((transaction) => (
    transaction.type === 'Debit'
    && transaction.date.slice(0, 7) === currentMonth
    && Number.isFinite(transaction.amount)
    && transaction.amount > 0
  ));
  const budgetedTransactions = monthlyBudget === null
    ? []
    : currentMonthDebits.filter((transaction) => overallBudget || categoryCaps.has(transaction.category));
  const budgetedSpend = budgetedTransactions.reduce((sum, transaction) => sum + transaction.amount, 0);
  const remainingBudget = monthlyBudget === null ? null : Math.max(0, monthlyBudget - budgetedSpend);
  const dailySafeToSpend = remainingBudget === null ? null : remainingBudget / daysRemaining;
  const budgetSpendPercent = monthlyBudget === null ? null : (budgetedSpend / monthlyBudget) * 100;
  const currentTotals = categoryTotals(transactions, currentMonth);
  const previousTotals = categoryTotals(transactions, previousMonth);
  const currentTopCategory = topCategory(currentTotals);
  const previousTopCategory = topCategory(previousTotals);
  let spendingPace: SpendingPace = 'no-budget';
  if (monthlyBudget !== null) {
    if (budgetedTransactions.length === 0) {
      spendingPace = 'no-spend';
    } else if (budgetSpendPercent !== null && budgetSpendPercent > monthProgressPercent + 5) {
      spendingPace = 'fast';
    } else if (budgetSpendPercent !== null && budgetSpendPercent < monthProgressPercent - 5) {
      spendingPace = 'slow';
    } else {
      spendingPace = 'on-track';
    }
  }

  return {
    currentMonth,
    previousMonth,
    daysRemaining,
    monthProgressPercent,
    monthlyBudget,
    budgetScope: monthlyBudget === null ? null : overallBudget ? 'total' : 'categories',
    budgetedSpend,
    budgetedExpenseCount: budgetedTransactions.length,
    remainingBudget,
    dailySafeToSpend,
    budgetSpendPercent,
    spendingPace,
    currentTopCategory,
    previousTopCategory,
    previousMonthSpendForCurrentTop: currentTopCategory
      ? previousTotals.get(currentTopCategory.category) ?? 0
      : null,
  };
}
