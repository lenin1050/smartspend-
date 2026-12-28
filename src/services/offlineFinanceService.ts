import {
  AppData,
  Category,
  ParsedSms,
  ReceiptBill,
  ReceiptItem,
  Transaction,
  DEFAULT_ACCOUNT_ID,
  OfflineLearningWeights,
} from '../types';
import { categoryFromMerchantRules, getAccountBalance } from './financeData';
import { getPreviousMonth } from './monthlyReport';
import {
  estimateSmsConfidence,
  extractAmountConfidence,
  getOfflineActionableInsights,
  getOfflineTransactionSuggestions,
  normalizeTransactionText,
  parseReceiptOcrText,
  predictExpenseCategory,
} from './offlineMlEngine';

const SAMPLE_CAFE_NAME = 'The Corner Cafe';

function today(): string {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function isoDate(year: number, month: number, day: number): string | null {
  const date = new Date(year, month - 1, day);
  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day
  ) return null;
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function makeId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function amountFrom(text: string): number {
  const parsedAmount = extractAmountConfidence(text);
  if (parsedAmount.value > 0) return parsedAmount.value;
  const candidates = [...text.matchAll(/(?:^|\s)([\d,]+\.\d{2})(?=\s|$)/g)];
  const fallback = candidates[candidates.length - 1]?.[1];
  return fallback ? Number(fallback.replace(/,/g, '')) : 0;
}

function categoryFrom(text: string): Category {
  return predictExpenseCategory(text).appCategory;
}

function wastefulness(text: string, category: Category): { isWasteful: boolean; reason: string } {
  const value = text.toLowerCase();
  if (/swiggy|zomato|food delivery|late.?night|midnight/.test(value)) {
    return { isWasteful: true, reason: 'Food delivery can add up, especially late at night.' };
  }
  if (/impulse|flash sale|unplanned|fashion|myntra/.test(value)) {
    return { isWasteful: true, reason: 'This looks like a discretionary shopping purchase.' };
  }
  if (category === 'Entertainment' && /subscription|netflix|spotify/.test(value)) {
    return { isWasteful: true, reason: 'Review recurring entertainment subscriptions for ones you no longer use.' };
  }
  return { isWasteful: false, reason: '' };
}

function parsedSmsFallback(text: string): ParsedSms {
  const amount = amountFrom(text);
  const value = text.toLowerCase();
  const isCredit = /credited|received|deposited|refund|salary|added to|credit(?:ed)?\s+to/.test(value);
  const payeeMatch =
    text.match(/(?:at|to|towards|merchant|upi[- ]?ref(?:erence)?|purchase at)\s+([A-Za-z][A-Za-z0-9 &.'_-]{1,34})/i) ??
    text.match(/(?:vpa|from)\s+([A-Za-z][A-Za-z0-9 &.'_-]{1,34})/i);
  const merchantCandidate =
    payeeMatch?.[1]
      ?.split(/\s+(?:on|via|for|ref|txn|avl|bal)\b/i)[0]
      ?.replace(/[.,;:]+$/, '')
      .trim() ?? '';
  const merchant = merchantCandidate
    ? normalizeTransactionText(merchantCandidate, 'SMS').value.replace(/\s+/g, ' ').trim() || 'Bank transaction'
    : 'Bank transaction';
  const category = categoryFrom(merchant || text);
  const wasteful = wastefulness(`${merchant} ${text}`, category);
  let date = today();
  const namedDate = text.match(/\b(\d{1,2})[-\s]([A-Za-z]{3,})[-,\s]+(\d{2,4})\b/);
  const numericDate = text.match(/\b(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})\b/);
  if (namedDate) {
    const month = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
      .indexOf(namedDate[2].slice(0, 3).toLowerCase()) + 1;
    const year = Number(namedDate[3]) < 100 ? 2000 + Number(namedDate[3]) : Number(namedDate[3]);
    date = month > 0 ? isoDate(year, month, Number(namedDate[1])) ?? date : date;
  } else if (numericDate) {
    const parts = numericDate.slice(1).map(Number);
    const year = parts[2] < 100 ? 2000 + parts[2] : parts[2];
    date = year >= 1000 ? isoDate(year, parts[1], parts[0]) ?? date : date;
  }

  return {
    merchant: merchant || 'Bank transaction',
    amount,
    date,
    type: isCredit ? 'Credit' : 'Debit',
    category,
    isWasteful: !isCredit && wasteful.isWasteful,
    wastefulReason: !isCredit ? wasteful.reason : '',
  };
}

export async function parseSmsMessages(
  messages: string[],
  merchantRules: AppData['merchantRules'] = [],
  learnedWeights?: OfflineLearningWeights,
): Promise<ParsedSms[]> {
  return messages.map((message) => {
    const parsed = parsedSmsFallback(message);
    const category = categoryFromMerchantRules(message, merchantRules);
    const prediction = getOfflineTransactionSuggestions(
      `${parsed.merchant} ${message}`,
      [],
      learnedWeights,
      { amount: parsed.amount },
    );
    const confidence = estimateSmsConfidence(message, parsed.merchant, parsed.amount, parsed.type);
    return {
      ...parsed,
      category: category ?? (prediction.category.confidence >= 0.58 ? prediction.category.value || parsed.category : parsed.category),
      confidence: category ? 0.99 : confidence.confidence,
      reasons: category ? ['Matched a saved merchant categorization rule.'] : [...confidence.reasons, ...prediction.category.reasons],
    };
  });
}

export function createSmsTransaction(parsed: ParsedSms, accountId = DEFAULT_ACCOUNT_ID): Transaction {
  const { confidence: _confidence, reasons: _reasons, ...transactionFields } = parsed;
  return {
    id: makeId(),
    ...transactionFields,
    source: 'SMS',
    accountId,
    tags: [],
    notes: '',
  };
}

const SAMPLE_ITEMS: ReceiptItem[] = [
  { name: 'Cappuccino', amount: 240, group: 'Food', isWasteful: false, wastefulReason: '' },
  { name: 'Avocado toast', amount: 390, group: 'Food', isWasteful: true, wastefulReason: 'A premium add-on; consider a lower-cost breakfast option.' },
  { name: 'Chocolate brownie', amount: 180, group: 'Food', isWasteful: true, wastefulReason: 'An optional treat that can be reduced.' },
  { name: 'Reusable coffee cup', amount: 450, group: 'Non-Food / Other', isWasteful: true, wastefulReason: 'A discretionary purchase; check whether you already own one.' },
];

export function createSampleReceipt(accountId = DEFAULT_ACCOUNT_ID): ReceiptBill {
  const items = SAMPLE_ITEMS.map((item) => ({ ...item }));
  const foodSubtotal = items.filter((item) => item.group === 'Food').reduce((sum, item) => sum + item.amount, 0);
  const nonFoodSubtotal = items.filter((item) => item.group !== 'Food').reduce((sum, item) => sum + item.amount, 0);
  return {
    id: makeId(),
    merchant: SAMPLE_CAFE_NAME,
    date: today(),
    accountId,
    items,
    foodSubtotal,
    nonFoodSubtotal,
    total: foodSubtotal + nonFoodSubtotal,
    source: 'Bill Scan',
  };
}

export function parseReceiptText(
  receiptText: string,
  accountId = DEFAULT_ACCOUNT_ID,
  learnedWeights?: OfflineLearningWeights,
): ReceiptBill {
  const parsed = parseReceiptOcrText(receiptText, learnedWeights);
  if (!parsed.total || !parsed.items.length) {
    throw new Error('No receipt total or line items were detected. Check the pasted OCR text and try again.');
  }
  const items: ReceiptItem[] = parsed.items.map((item) => {
    const category = categoryFrom(item.name);
    const wasteful = wastefulness(item.name, category);
    return {
      ...item,
      isWasteful: wasteful.isWasteful,
      wastefulReason: wasteful.reason,
    };
  });
  const foodSubtotal = items.filter((item) => item.group === 'Food').reduce((sum, item) => sum + item.amount, 0);
  const nonFoodSubtotal = items.filter((item) => item.group !== 'Food').reduce((sum, item) => sum + item.amount, 0);
  return {
    id: makeId(),
    merchant: parsed.merchant,
    date: parsed.date,
    accountId,
    items,
    foodSubtotal,
    nonFoodSubtotal,
    total: parsed.total,
    source: 'Bill Scan',
    confidence: parsed.confidence,
    confidenceReasons: parsed.reasons,
  };
}

export function answerLocalCoachQuestion(
  question: string,
  data: AppData,
): string {
  const now = new Date();
  const todayKey = today();
  const month = todayKey.slice(0, 7);
  const monthExpenses = data.transactions.filter(
    (transaction) => transaction.type === 'Debit' && transaction.date.slice(0, 7) === month,
  );
  const insights = getOfflineActionableInsights(
    data.transactions,
    data.budgets,
    data.recurringBills,
    data.savingsGoals,
    now,
  );
  const normalizedQuestion = question.toLowerCase().replace(/[^a-z0-9 ]/g, ' ');
  const categoryTotals = new Map<string, number>();
  for (const transaction of monthExpenses) {
    categoryTotals.set(transaction.category, (categoryTotals.get(transaction.category) ?? 0) + transaction.amount);
  }
  const topCategories = [...categoryTotals.entries()].sort((left, right) => right[1] - left[1]);

  if (/top merchants?|where.*spend.*most|biggest merchants?/.test(normalizedQuestion)) {
    const merchants = new Map<string, { amount: number; categories: Map<string, number> }>();
    for (const transaction of monthExpenses) {
      const merchant = merchants.get(transaction.merchant) ?? { amount: 0, categories: new Map<string, number>() };
      merchant.amount += transaction.amount;
      merchant.categories.set(transaction.category, (merchant.categories.get(transaction.category) ?? 0) + transaction.amount);
      merchants.set(transaction.merchant, merchant);
    }
    const leaders = [...merchants.entries()].sort((left, right) => right[1].amount - left[1].amount).slice(0, 3);
    return leaders.length
      ? `Top merchants this month: ${leaders.map(([merchant, value]) => {
        const category = [...value.categories.entries()].sort((left, right) => right[1] - left[1])[0][0];
        return `${merchant} · ${formatInr(value.amount)} · ${category}`;
      }).join('\n')}`
      : 'No expenses are logged for this month yet. Add a transaction to see your top merchants.';
  }

  if (/compare.*last month|vs\.? last month|compared.*last month/.test(normalizedQuestion)) {
    const previousMonth = getPreviousMonth(month);
    const previousExpenses = data.transactions.filter(
      (transaction) => transaction.type === 'Debit' && transaction.date.slice(0, 7) === previousMonth,
    );
    const currentTotal = monthExpenses.reduce((sum, transaction) => sum + transaction.amount, 0);
    const previousTotal = previousExpenses.reduce((sum, transaction) => sum + transaction.amount, 0);
    const difference = currentTotal - previousTotal;
    const percent = previousTotal > 0 ? Math.round(Math.abs(difference) / previousTotal * 100) : null;
    const change = difference === 0
      ? 'the same as'
      : `${formatInr(Math.abs(difference))} ${difference > 0 ? 'more than' : 'less than'}`;
    const categoryShift = insights.categoryShifts[0];
    return `Expense total so far this month is ${formatInr(currentTotal)}, ${change} last month’s ${formatInr(previousTotal)}${percent === null ? '' : ` (${percent}%)`}.${categoryShift ? ` Largest category shift: ${categoryShift.category} ${categoryShift.changePercent >= 0 ? '+' : ''}${Math.round(categoryShift.changePercent)}%.` : ''}`;
  }

  if (/can i afford|afford.*\d|buy.*\d/.test(normalizedQuestion)) {
    const amountMatch = question.match(/(?:₹|rs\.?|inr)?\s*([\d,]+(?:\.\d{1,2})?)/i);
    const requestedAmount = amountMatch ? Number(amountMatch[1].replace(/,/g, '')) : NaN;
    if (Number.isFinite(requestedAmount) && requestedAmount > 0) {
      const cashAccounts = data.accounts.filter((account) => account.group !== 'Cards');
      if (!cashAccounts.length) return 'I can’t check affordability yet because no cash or bank accounts are set up. Add an account to see your tracked available balance.';
      const availableBalance = cashAccounts.reduce((sum, account) => sum + getAccountBalance(account, data), 0);
      const difference = Math.abs(availableBalance - requestedAmount);
      return availableBalance >= requestedAmount
        ? `Your tracked non-card account balances total ${formatInr(availableBalance)}. ${formatInr(requestedAmount)} is within that balance, with ${formatInr(difference)} remaining. This check excludes pending payments and upcoming needs.`
        : `Your tracked non-card account balances total ${formatInr(availableBalance)}, which is ${formatInr(difference)} short of ${formatInr(requestedAmount)}. This check excludes pending payments and upcoming needs.`;
    }
  }

  if (/upcoming bill|bills?|due date|subscription/.test(normalizedQuestion)) {
    const activeBills = data.recurringBills
      .filter((bill) => bill.isActive)
      .sort((left, right) => left.nextDueDate.localeCompare(right.nextDueDate));
    if (!activeBills.length) return 'No active recurring bills are saved. Add one under Budgets & rules to see upcoming due dates.';
    const listedBills = activeBills.slice(0, 4).map((bill) => `${bill.title}: ${formatInr(bill.amount)} · due ${bill.nextDueDate}`);
    return `Upcoming saved bills:\n${listedBills.join('\n')}${activeBills.length > listedBills.length ? `\nAnd ${activeBills.length - listedBills.length} more.` : ''}`;
  }

  if (/savings goal|goal eta|goal progress|save toward/.test(normalizedQuestion)) {
    if (!data.savingsGoals.length) return 'No savings goals are set yet. Create a goal in Accounts to track progress and estimate its completion.';
    if (!insights.goalEtas.length) {
      return 'I can’t estimate a goal date yet: recent local transactions don’t show a positive net surplus. Keep logging income and expenses, or add contributions to update goal progress.';
    }
    return `Estimated goal timelines from recent local net surplus:\n${insights.goalEtas.map((goal) => `${goal.title}: about ${goal.monthsRemaining} month${goal.monthsRemaining === 1 ? '' : 's'} (around ${goal.projectedDate}).`).join('\n')}`;
  }

  if (/how much.*spend|spend today|safe daily|daily allowance|safe to spend/.test(normalizedQuestion)) {
    if (insights.safeDailyToMonthEnd === null) {
      return 'There’s no active monthly budget to calculate a safe daily amount. Add a monthly or category cap in Budgets first.';
    }
    return `Your budget-based guide is ${formatInr(insights.safeDailyToMonthEnd)} per day through ${month}. It uses your remaining applicable budget divided by the calendar days left in the month.`;
  }

  if (/overspend|over spend|budget|cap|limit/.test(normalizedQuestion)) {
    const currentBudgets = data.budgets.filter((budget) => budget.month === month && budget.amount > 0);
    if (!currentBudgets.length) {
      return topCategories.length
        ? `No budgets are set for ${month}, so I can’t label spending as over cap. Your highest tracked categories are ${topCategories.slice(0, 3).map(([category, amount]) => `${category} (${formatInr(amount)})`).join(', ')}.`
        : 'No current-month budget or expense history is available yet. Add a budget and log expenses to see where you are nearing a limit.';
    }
    const budgetProgress = currentBudgets.map((budget) => {
      const spent = monthExpenses
        .filter((transaction) => !budget.category || transaction.category === budget.category)
        .reduce((sum, transaction) => sum + transaction.amount, 0);
      return {
        label: budget.category ?? 'All categories',
        spent,
        cap: budget.amount,
        percent: spent / budget.amount * 100,
      };
    }).sort((left, right) => right.percent - left.percent);
    const concerning = budgetProgress.filter((item) => item.percent >= 80);
    if (!concerning.length) {
      return `No current-month budget is at 80% yet. Highest progress: ${budgetProgress[0].label} at ${Math.round(budgetProgress[0].percent)}% (${formatInr(budgetProgress[0].spent)} of ${formatInr(budgetProgress[0].cap)}).`;
    }
    return `Closest or exceeded caps:\n${concerning.slice(0, 4).map((item) => `${item.label}: ${Math.round(item.percent)}% · ${formatInr(item.spent)} of ${formatInr(item.cap)}${item.percent >= 100 ? ' (over cap)' : ''}`).join('\n')}`;
  }

  if (/forecast|burn rate|month end|month-end|summary/.test(normalizedQuestion)) {
    return `For ${insights.forecast.month}, tracked expenses are ${formatInr(insights.forecast.spentToDate)}. The local burn-rate projection is ${formatInr(insights.forecast.predictedMonthEnd)} by month-end.`;
  }

  if (/anomal|unusual|spike/.test(normalizedQuestion)) {
    return insights.anomalies.length
      ? `Unusual expenses compared with their category history:\n${insights.anomalies.slice(0, 3).map((item) => `${item.transaction.merchant} · ${item.transaction.category} · ${formatInr(item.transaction.amount)} (typical median ${formatInr(item.median)}).`).join('\n')}`
      : 'No unusual spending spikes were detected against the available category history.';
  }

  if (/shift|change.*category|category.*change|compared.*last month/.test(normalizedQuestion)) {
    return insights.categoryShifts.length
      ? `Largest category changes versus last month:\n${insights.categoryShifts.map((item) => `${item.category}: ${item.changePercent >= 0 ? '+' : ''}${Math.round(item.changePercent)}% (${formatInr(item.currentAmount)} this month, ${formatInr(item.previousAmount)} last month).`).join('\n')}`
      : 'There are no category changes to report yet. Log expenses in this and the previous month to compare them.';
  }

  if (/food|dining|eat|grocer/.test(normalizedQuestion)) {
    const total = monthExpenses
      .filter((transaction) => /food|dining|grocer/i.test(transaction.category))
      .reduce((sum, transaction) => sum + transaction.amount, 0);
    return `Tracked food and grocery spending for ${month} is ${formatInr(total)} across ${monthExpenses.filter((transaction) => /food|dining|grocer/i.test(transaction.category)).length} expenses.`;
  }

  if (/wast|avoidable|avoid|cut back/.test(normalizedQuestion)) {
    const flagged = monthExpenses.filter((transaction) => transaction.isWasteful);
    const amount = flagged.reduce((sum, transaction) => sum + transaction.amount, 0);
    return flagged.length
      ? `${formatInr(amount)} is currently flagged for review across ${flagged.length} expense${flagged.length === 1 ? '' : 's'} this month. Review the wasteful badges in Transactions for the recorded reasons.`
      : 'No current-month expenses are flagged as potentially avoidable. You can mark an expense for review from Transactions.';
  }

  return 'I answer from your on-device records. Try asking about overspending, today’s safe spend, upcoming bills, savings goal ETA, category changes, unusual expenses, or a month-end summary.';
}

export function getLocalCoachHealthSummary(data: AppData): string {
  const month = today().slice(0, 7);
  const monthExpenses = data.transactions.filter(
    (transaction) => transaction.type === 'Debit' && transaction.date.slice(0, 7) === month,
  );
  const total = monthExpenses.reduce((sum, transaction) => sum + transaction.amount, 0);
  const categoryTotals = new Map<string, number>();
  monthExpenses.forEach((transaction) => categoryTotals.set(
    transaction.category,
    (categoryTotals.get(transaction.category) ?? 0) + transaction.amount,
  ));
  const topCategory = [...categoryTotals.entries()].sort((left, right) => right[1] - left[1])[0];
  const insights = getOfflineActionableInsights(
    data.transactions,
    data.budgets,
    data.recurringBills,
    data.savingsGoals,
  );
  const spendingLine = monthExpenses.length
    ? `This month: ${formatInr(total)} across ${monthExpenses.length} expense${monthExpenses.length === 1 ? '' : 's'}${topCategory ? ` · highest category ${topCategory[0]} (${formatInr(topCategory[1])})` : ''}.`
    : 'No expenses logged this month yet.';
  const budgetLine = insights.safeDailyToMonthEnd === null
    ? 'No monthly budget set · add one for a daily spend guide.'
    : `${formatInr(insights.safeDailyToMonthEnd)} safe daily spend based on your remaining budget.`;
  return `${spendingLine}\n${budgetLine}`;
}

export function formatInr(amount: number): string {
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 0,
  }).format(Number.isFinite(amount) ? amount : 0);
}

export function makeTransaction(
  input: Omit<Transaction, 'id' | 'source' | 'isWasteful' | 'wastefulReason' | 'type'> & {
    isWasteful: boolean;
    wastefulReason: string;
    source: Transaction['source'];
    type?: Transaction['type'];
  },
): Transaction {
  return { ...input, id: makeId(), type: input.type ?? 'Debit' };
}
