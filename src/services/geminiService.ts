import {
  AppData,
  BudgetCap,
  Category,
  ParsedSms,
  ReceiptBill,
  ReceiptItem,
  Transaction,
  DEFAULT_ACCOUNT_ID,
  OfflineLearningWeights,
} from '../types';
import { categoryFromMerchantRules } from './financeData';
import {
  detectSpendingAnomalies,
  estimateSmsConfidence,
  extractAmountConfidence,
  forecastMonthEndSpending,
  getOfflineTransactionSuggestions,
  normalizeTransactionText,
  parseReceiptOcrText,
  predictExpenseCategory,
} from './offlineMlEngine';

const SAMPLE_RECEIPT_MERCHANT = 'The Corner Cafe';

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
    merchant: SAMPLE_RECEIPT_MERCHANT,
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

export async function answerFinanceQuestion(
  question: string,
  transactions: Transaction[],
  budgets: BudgetCap[] = [],
): Promise<{ answer: string }> {
  return { answer: localFinanceAnswer(question, transactions, budgets) };
}

export function localFinanceAnswer(question: string, transactions: Transaction[], budgets: BudgetCap[] = []): string {
  const debit = transactions.filter((item) => item.type === 'Debit');
  const spent = debit.reduce((sum, item) => sum + item.amount, 0);
  const food = debit
    .filter((item) => item.category === 'Food & Dining' || item.category === 'Groceries')
    .reduce((sum, item) => sum + item.amount, 0);
  const wasteful = debit.filter((item) => item.isWasteful);
  const wastefulTotal = wasteful.reduce((sum, item) => sum + item.amount, 0);
  const value = question.toLowerCase();
  const todayDate = new Date();
  const todayKey = `${todayDate.getFullYear()}-${String(todayDate.getMonth() + 1).padStart(2, '0')}-${String(todayDate.getDate()).padStart(2, '0')}`;
  const todayMidnight = new Date(`${todayKey}T00:00:00`).getTime();
  const currentWeekStart = todayMidnight - 6 * 24 * 60 * 60 * 1000;
  const previousWeekStart = currentWeekStart - 7 * 24 * 60 * 60 * 1000;
  const currentWeekSpend = debit.reduce((sum, item) => {
    const time = new Date(`${item.date.slice(0, 10)}T00:00:00`).getTime();
    return time >= currentWeekStart && time <= todayMidnight ? sum + item.amount : sum;
  }, 0);
  const previousWeekSpend = debit.reduce((sum, item) => {
    const time = new Date(`${item.date.slice(0, 10)}T00:00:00`).getTime();
    return time >= previousWeekStart && time < currentWeekStart ? sum + item.amount : sum;
  }, 0);
  const monthKey = todayKey.slice(0, 7);
  const activeBudgets = budgets.filter((budget) => budget.month === monthKey);
  const forecast = forecastMonthEndSpending(transactions);
  const predictedCategories = new Map<string, number>();
  for (const transaction of debit) {
    const prediction = predictExpenseCategory(`${transaction.merchant} ${transaction.notes} ${transaction.category}`);
    predictedCategories.set(
      prediction.label,
      (predictedCategories.get(prediction.label) ?? 0) + transaction.amount * prediction.confidence,
    );
  }
  const topPredictedCategories = [...predictedCategories.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3);
  const anomalies = detectSpendingAnomalies(transactions);
  const insights = [
    `Linear-regression month-end estimate for ${forecast.month}: ${formatInr(forecast.predictedMonthEnd)} (tracked so far: ${formatInr(forecast.spentToDate)}).`,
    topPredictedCategories.length
      ? `Naive Bayes category leaders: ${topPredictedCategories.map(([category, amount]) => `${category} (${formatInr(amount)})`).join(', ')}.`
      : 'Naive Bayes category leaders: not enough debit data yet.',
    anomalies.length
      ? `Unusual high spends (Z > 2): ${anomalies.slice(0, 3).map(({ transaction, zScore }) => `${transaction.merchant} ${formatInr(transaction.amount)} (Z=${zScore.toFixed(2)})`).join('; ')}.`
      : 'Unusual high spends (Z > 2): none detected in the available debit history.',
  ].join('\n');
  let answer: string;

  if (/week|week-over-week|compare.*(week|period)/.test(value)) {
    const change = previousWeekSpend > 0
      ? `${Math.abs(Math.round(((currentWeekSpend - previousWeekSpend) / previousWeekSpend) * 100))}% ${currentWeekSpend > previousWeekSpend ? 'higher' : 'lower'}`
      : 'not comparable because there is no spending in the previous 7-day period';
    answer = `You spent ${formatInr(currentWeekSpend)} in the last 7 days and ${formatInr(previousWeekSpend)} in the 7 days before that; spending is ${change}.`;
  } else if (/budget|save.*(limit|cap)|cap/.test(value)) {
    if (!activeBudgets.length) {
      answer = 'You have no budget caps for this month yet. Add a total or category cap in Budgets & rules, then I can point out where a small reduction would help most.';
    } else {
      const progress = activeBudgets.map((budget) => {
        const spentThisBudget = debit
          .filter((item) => item.date.slice(0, 7) === monthKey && (!budget.category || item.category === budget.category))
          .reduce((sum, item) => sum + item.amount, 0);
        const label = budget.category ?? 'All categories';
        const remaining = budget.amount - spentThisBudget;
        return `${label}: ${formatInr(spentThisBudget)} of ${formatInr(budget.amount)}${remaining < 0 ? ` (${formatInr(Math.abs(remaining))} over)` : ` (${formatInr(remaining)} left)`}`;
      });
      answer = `Budget check for ${monthKey}: ${progress.join('; ')}. Focus reductions on categories closest to or above their cap.`;
    }
  } else if (/food|dining|eat|grocer/.test(value)) {
    answer = `You spent ${formatInr(food)} on food and groceries across ${debit.filter((item) => item.category === 'Food & Dining' || item.category === 'Groceries').length} transactions. Total tracked spending is ${formatInr(spent)}.`;
  } else if (/wast|avoid|cut|save|20%|reduce/.test(value)) {
    const target = Math.round(spent * 0.2);
    const names = wasteful.slice(0, 3).map((item) => item.merchant).join(', ');
    answer = wasteful.length
      ? `${formatInr(wastefulTotal)} is flagged as potentially avoidable across ${wasteful.length} transactions${names ? ` (${names})` : ''}. A 20% reduction in tracked spending would save about ${formatInr(target)}; start by setting a weekly delivery and shopping limit.`
      : `No transactions are currently flagged as avoidable. A 20% reduction in tracked spending would save about ${formatInr(target)}; try setting weekly limits for dining and discretionary shopping.`;
  } else if (/top|category|where.*spend|breakdown/.test(value)) {
    const totals = new Map<string, number>();
    for (const item of debit) totals.set(item.category, (totals.get(item.category) ?? 0) + item.amount);
    const top = [...totals.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3);
    answer = top.length
      ? `Your top spending categories are ${top.map(([category, amount]) => `${category} (${formatInr(amount)})`).join(', ')}. Total tracked spending is ${formatInr(spent)}.`
      : 'There are no tracked expenses yet. Add transactions or load the demo data to get a useful spending breakdown.';
  } else if (/month|summary|forecast|anomal|unusual|z-score/.test(value)) {
    answer = `You have tracked ${formatInr(forecast.spentToDate)} in debits this month across ${debit.length} transactions. The regression estimate is ${formatInr(forecast.predictedMonthEnd)} by month end.`;
  } else {
    answer = `Your tracked debit spending is ${formatInr(spent)} across ${debit.length} transactions. ${wasteful.length} transactions (${formatInr(wastefulTotal)}) are flagged for review. Ask about a category, savings, or your month-end summary for more detail.`;
  }
  return `${answer}\n\n${insights}`;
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
