import type { BudgetCap, SavingsGoal, Transaction } from '../types';

export interface MonthlyReportCategory {
  category: string;
  amount: number;
  sharePercent: number;
}

export interface MonthlyReportBudget {
  category: string;
  limit: number;
  actual: number;
}

export interface MonthlyReportGoal {
  title: string;
  targetAmount: number;
  savedAmount: number;
  progressPercent: number;
}

export interface MonthlyExpenseReport {
  month: string;
  income: number;
  expenses: number;
  netSavings: number;
  topCategories: MonthlyReportCategory[];
  budgets: MonthlyReportBudget[];
  savingsGoals: MonthlyReportGoal[];
  smartSummaryLines: string[];
}

export function getPreviousMonth(month: string): string {
  const [year, monthNumber] = month.split('-').map(Number);
  const previous = new Date(year, monthNumber - 2, 1);
  return `${previous.getFullYear()}-${String(previous.getMonth() + 1).padStart(2, '0')}`;
}

export function buildMonthlyExpenseReport(
  month: string,
  transactions: Transaction[],
  budgets: BudgetCap[],
  savingsGoals: SavingsGoal[],
  smartSummaryLines: string[] = [],
): MonthlyExpenseReport {
  if (!/^\d{4}-\d{2}$/.test(month) || Number(month.slice(5, 7)) < 1 || Number(month.slice(5, 7)) > 12) {
    throw new Error('Choose a valid report month.');
  }

  const monthlyTransactions = transactions.filter((transaction) => transaction.date.slice(0, 7) === month);
  const income = monthlyTransactions
    .filter((transaction) => transaction.type === 'Credit')
    .reduce((sum, transaction) => sum + transaction.amount, 0);
  const expenses = monthlyTransactions
    .filter((transaction) => transaction.type === 'Debit')
    .reduce((sum, transaction) => sum + transaction.amount, 0);
  const categoryTotals = new Map<string, number>();
  for (const transaction of monthlyTransactions) {
    if (transaction.type === 'Debit') {
      categoryTotals.set(transaction.category, (categoryTotals.get(transaction.category) ?? 0) + transaction.amount);
    }
  }

  const topCategories = [...categoryTotals.entries()]
    .map(([category, amount]) => ({
      category,
      amount,
      sharePercent: expenses ? amount / expenses * 100 : 0,
    }))
    .sort((left, right) => right.amount - left.amount || left.category.localeCompare(right.category))
    .slice(0, 5);

  const monthlyBudgets = budgets.filter((budget) => budget.month === month);
  const budgetRows = monthlyBudgets.map((budget) => ({
    category: budget.category ?? 'All categories',
    limit: budget.amount,
    actual: monthlyTransactions
      .filter((transaction) => transaction.type === 'Debit' && (!budget.category || transaction.category === budget.category))
      .reduce((sum, transaction) => sum + transaction.amount, 0),
  }));

  return {
    month,
    income,
    expenses,
    netSavings: income - expenses,
    topCategories,
    budgets: budgetRows,
    savingsGoals: savingsGoals.map((goal) => ({
      title: goal.title,
      targetAmount: goal.targetAmount,
      savedAmount: goal.savedAmount,
      progressPercent: Math.min(100, Math.max(0, goal.savedAmount / goal.targetAmount * 100)),
    })),
    smartSummaryLines: [...smartSummaryLines],
  };
}

function csvCell(value: string | number): string {
  return `"${String(value).replace(/"/g, '""')}"`;
}

export function monthlyExpenseReportToCsv(report: MonthlyExpenseReport): string {
  const rows: (string | number)[][] = [
    ['Section', 'Name', 'Amount INR', 'Target INR', 'Percent'],
    ['Summary', 'Total income', report.income, '', ''],
    ['Summary', 'Total expenses', report.expenses, '', ''],
    ['Summary', 'Net savings', report.netSavings, '', ''],
  ];
  rows.push(...report.topCategories.map((item) => ['Top category', item.category, item.amount, '', item.sharePercent.toFixed(1)]));
  rows.push(...report.budgets.map((item) => ['Budget vs actual', item.category, item.actual, item.limit, '']));
  rows.push(...report.savingsGoals.map((item) => ['Savings goal', item.title, item.savedAmount, item.targetAmount, item.progressPercent.toFixed(1)]));
  rows.push(...report.smartSummaryLines.map((line) => ['Local insight', line, '', '', '']));
  return rows.map((row) => row.map(csvCell).join(',')).join('\r\n');
}
