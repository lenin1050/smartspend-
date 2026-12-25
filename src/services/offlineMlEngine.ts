import modelData from '../data/nbModelWeights.json';
import {
  Account,
  BudgetCap,
  Category,
  LearnedHintWeights,
  OfflineLearningWeights,
  RecurringBill,
  SavingsGoal,
  Transaction,
} from '../types';

interface NaiveBayesModel {
  classes: string[];
  vocabulary: Record<string, number>;
  idf: number[];
  classLogProb: number[][];
  classLogPrior: number[];
  trainingExamples: number;
}

export interface ExpensePrediction {
  label: string;
  appCategory: Category;
  confidence: number;
  probabilities: { label: string; confidence: number }[];
}

export interface SpendingForecast {
  month: string;
  spentToDate: number;
  predictedMonthEnd: number;
  daysElapsed: number;
  daysInMonth: number;
}

export interface SpendingAnomaly {
  transaction: Transaction;
  zScore: number;
  average: number;
  standardDeviation: number;
  median: number;
  mad: number;
}

export interface ConfidenceValue<T> {
  value: T;
  confidence: number;
  reasons: string[];
}

export interface OfflineHintContext {
  amount?: number;
  hour?: number;
}

export interface OfflineTransactionSuggestions {
  category: ConfidenceValue<string>;
  account: ConfidenceValue<string>;
}

export interface CategoryShift {
  category: string;
  currentAmount: number;
  previousAmount: number;
  changePercent: number;
}

export interface BudgetRecommendation {
  category: string;
  suggestedCap: number;
  monthsObserved: number;
}

export interface RecurringBillAlert {
  billId: string;
  title: string;
  message: string;
}

export interface SavingsGoalEta {
  goalId: string;
  title: string;
  monthsRemaining: number;
  projectedDate: string;
}

export interface OfflineActionableInsights {
  forecast: SpendingForecast;
  safeDailyToMonthEnd: number | null;
  categoryShifts: CategoryShift[];
  anomalies: SpendingAnomaly[];
  budgetRecommendations: BudgetRecommendation[];
  recurringAlerts: RecurringBillAlert[];
  splitPatterns: { merchant: string; splitDays: number }[];
  goalEtas: SavingsGoalEta[];
}

export interface ParsedReceiptText {
  merchant: string;
  date: string;
  total: number;
  items: { name: string; amount: number; group: 'Food' | 'Non-Food / Other' }[];
  merchantResult: ConfidenceValue<string>;
  dateResult: ConfidenceValue<string>;
  totalResult: ConfidenceValue<number>;
  confidence: number;
  reasons: string[];
}

const model = modelData as NaiveBayesModel;
export const AUTO_FILL_CONFIDENCE = 0.82;
export const SUGGESTION_CONFIDENCE = 0.58;
const MAX_WEIGHT_KEYS = 160;
const MAX_WEIGHT_VALUE = 20;
const TOKEN_STOP_WORDS = new Set([
  'a', 'an', 'and', 'at', 'by', 'for', 'from', 'has', 'in', 'of', 'on', 'paid', 'payment',
  'purchase', 'received', 'sent', 'the', 'to', 'via', 'with', 'bank', 'transaction',
  'debit', 'debited', 'credit', 'credited', 'upi', 'imps', 'neft', 'rtgs', 'pos', 'txn',
]);
const MODEL_TO_APP_CATEGORY: Record<string, Category> = {
  Food: 'Food & Dining',
  Travel: 'Transport',
  Bills: 'Bills & Utilities',
  Shopping: 'Shopping',
  Health: 'Other',
  Entertainment: 'Entertainment',
  Transfer: 'Other',
  Other: 'Other',
};
const GROCERY_PATTERN = /\b(?:grocery|groceries|supermarket|vegetables|fruits|bigbasket|zepto|blinkit|dmart|kirana|milk|rice|dal|fresh basket)\b/i;
const HOUSEHOLD_GOODS_PATTERN = /\b(?:reusable|travel mug|coffee cup|tumbler|utensils?|cookware|kitchenware)\b/i;
const CURRENCY_AMOUNT = /(?:₹\s*|(?:\bINR\b|\bRs\.?)\s*)([\d,]+(?:\.\d{1,2})?)|([\d,]+(?:\.\d{1,2})?)\s*(?:\bINR\b|\bRs\.?)/i;
const BARE_RECEIPT_AMOUNT = /(?:^|\s)([\d,]+\.\d{2})\s*$/;
const SKIP_RECEIPT_LINE = /\b(?:subtotal|sub total|grand total|total amount|net amount|amount due|amount payable|balance due|tax|gst|cgst|sgst|invoice|receipt|cashier|change|tendered|discount|round off)\b/i;

export function normalizeTransactionText(text: string, source = 'transaction'): ConfidenceValue<string> {
  const original = text.trim();
  let value = original
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\b[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\b/gi, ' ')
    .replace(/\b(?:txn|transaction|ref(?:erence)?|rrn|utr|auth(?:orization)?|trace|order|id)\s*(?:no\.?|number|id|#|:)?\s*[A-Z0-9][A-Z0-9/-]{4,}\b/gi, ' ')
    .replace(/\b(?:a\/c|account|card)\s*(?:no\.?|ending)?\s*[x*]*\d{3,}\b/gi, ' ')
    .replace(/\b[\w.-]+@(?:ok\w+|ybl|ibl|axl|paytm|upi)\b/gi, ' ')
    .replace(/\b(?:UPI|IMPS|NEFT|RTGS|POS|ECS|NACH|ATM)\s*(?:[/:#-]\s*|\s+(?:payment|transfer|txn)\b\s*)/gi, ' ')
    .replace(/\b\d{1,2}:\d{2}(?::\d{2})?\s*(?:am|pm)?\b/gi, ' ')
    .replace(/\b\d{1,2}[/-]\d{1,2}[/-]\d{2,4}\b/g, ' ')
    .replace(/\b\d{1,2}[-\s](?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*[-,\s]+\d{2,4}\b/gi, ' ')
    .replace(/(?:₹\s*|(?:\bINR\b|\bRs\.?)\s*)[\d,]+(?:\.\d{1,2})?/gi, ' ')
    .replace(/\b(?:avl|available)\s+bal(?:ance)?\b.*$/i, ' ')
    .replace(/\b(?:bal|balance)\s*(?:is|:)?\s*(?:₹|rs\.?|inr)?\s*[\d,]+(?:\.\d{1,2})?/gi, ' ')
    .replace(/[|*_~]+/g, ' ')
    .replace(/[^\p{L}\p{N}'&.-]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const tokenCount = tokenizeRaw(value).length;
  const reasons = original !== value ? [`Normalized ${source} identifiers and formatting.`] : [];
  if (tokenCount < 1) reasons.push('No merchant text remained after normalization.');
  return {
    value,
    confidence: tokenCount === 0 ? 0 : tokenCount === 1 ? 0.72 : Math.min(0.96, 0.82 + Math.min(tokenCount - 2, 7) * 0.02),
    reasons,
  };
}

function tokenizeRaw(text: string): string[] {
  return text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').match(/[a-z0-9]+/g) ?? [];
}

function tokenize(text: string): string[] {
  return tokenizeRaw(normalizeTransactionText(text).value);
}

function merchantTokens(text: string): string[] {
  return [...new Set(tokenize(text).filter((token) => !TOKEN_STOP_WORDS.has(token) && token.length > 1))].slice(0, 10);
}

function merchantKey(text: string): string {
  return merchantTokens(text).join(' ').slice(0, 100);
}

function amountBucket(amount: number | undefined): string {
  if (!Number.isFinite(amount) || (amount ?? 0) <= 0) return 'unknown';
  if (amount! < 250) return 'under-250';
  if (amount! < 1000) return '250-999';
  if (amount! < 5000) return '1000-4999';
  return '5000-plus';
}

function timeBucket(hour: number | undefined): string {
  if (!Number.isFinite(hour)) return 'unknown';
  if (hour! < 6) return 'overnight';
  if (hour! < 12) return 'morning';
  if (hour! < 17) return 'afternoon';
  if (hour! < 22) return 'evening';
  return 'overnight';
}

function hourFromText(text: string): number | undefined {
  const match = text.match(/\b(\d{1,2}):\d{2}(?::\d{2})?\s*(am|pm)?\b/i);
  if (!match) return undefined;
  let hour = Number(match[1]);
  if (match[2]?.toLowerCase() === 'pm' && hour < 12) hour += 12;
  if (match[2]?.toLowerCase() === 'am' && hour === 12) hour = 0;
  return hour >= 0 && hour <= 23 ? hour : undefined;
}

function normalizeLearnedPair(value: LearnedHintWeights | undefined): LearnedHintWeights {
  return value ?? { categories: {}, accounts: {} };
}

function addWeights(
  destination: Map<string, number>,
  source: Record<string, number>,
  multiplier: number,
): void {
  for (const [key, weight] of Object.entries(source)) {
    if (Number.isFinite(weight) && weight > 0) destination.set(key, (destination.get(key) ?? 0) + weight * multiplier);
  }
}

function readLearnedWeights(
  text: string,
  weights: OfflineLearningWeights | undefined,
  context: OfflineHintContext,
): { categories: Map<string, number>; accounts: Map<string, number>; reasons: string[] } {
  const categories = new Map<string, number>();
  const accounts = new Map<string, number>();
  const reasons: string[] = [];
  if (!weights) return { categories, accounts, reasons };
  const key = merchantKey(text);
  if (key && weights.merchantOverrides[key]) {
    const pair = normalizeLearnedPair(weights.merchantOverrides[key]);
    addWeights(categories, pair.categories, 2.4);
    addWeights(accounts, pair.accounts, 2.4);
    reasons.push('Matched a saved merchant correction.');
  }
  for (const token of merchantTokens(text)) {
    const pair = normalizeLearnedPair(weights.merchantTokens[token]);
    addWeights(categories, pair.categories, 0.9);
    addWeights(accounts, pair.accounts, 0.9);
  }
  const hour = context.hour ?? hourFromText(text) ?? new Date().getHours();
  const timePair = normalizeLearnedPair(weights.timeBuckets[timeBucket(hour)]);
  addWeights(categories, timePair.categories, 0.45);
  addWeights(accounts, timePair.accounts, 0.45);
  const amountPair = normalizeLearnedPair(weights.amountBuckets[amountBucket(context.amount)]);
  addWeights(categories, amountPair.categories, 0.55);
  addWeights(accounts, amountPair.accounts, 0.55);
  if (categories.size || accounts.size) reasons.push('Adapted from your saved local entries.');
  return { categories, accounts, reasons };
}

function rankWeights<T extends string>(
  scores: Map<string, number>,
  allowed: Set<string>,
  fallback: T | '',
  reasons: string[],
): ConfidenceValue<T | ''> {
  const ranked = [...scores.entries()]
    .filter(([key, score]) => allowed.has(key) && score > 0)
    .sort((left, right) => right[1] - left[1]);
  const total = ranked.reduce((sum, [, score]) => sum + score, 0);
  const winner = ranked[0];
  if (!winner || !total) return { value: fallback, confidence: 0, reasons: [] };
  return {
    value: winner[0] as T,
    confidence: Math.min(0.98, winner[1] / total),
    reasons,
  };
}

export function createEmptyOfflineLearningWeights(): OfflineLearningWeights {
  return { merchantTokens: {}, merchantOverrides: {}, timeBuckets: {}, amountBuckets: {} };
}

export function recordOfflineLearning(
  weights: OfflineLearningWeights | undefined,
  transaction: Pick<Transaction, 'merchant' | 'notes' | 'category' | 'accountId' | 'amount' | 'id'>,
  hour = Number.isFinite(Number(transaction.id.match(/(?:^|-)(\d{13})(?:-|$)/)?.[1]))
    ? new Date(Number(transaction.id.match(/(?:^|-)(\d{13})(?:-|$)/)?.[1])).getHours()
    : new Date().getHours(),
): OfflineLearningWeights {
  const current = weights ?? createEmptyOfflineLearningWeights();
  const normalizedMerchant = merchantKey(`${transaction.merchant} ${transaction.notes}`);
  if (!normalizedMerchant) return current;

  function learn(table: Record<string, LearnedHintWeights>, key: string, increment: number): Record<string, LearnedHintWeights> {
    if (!key || key === 'unknown') return table;
    const previous = normalizeLearnedPair(table[key]);
    const decay = (input: Record<string, number>): Record<string, number> => Object.fromEntries(
      Object.entries(input).map(([name, value]) => [name, Math.max(0, value * 0.96)]),
    );
    const categories = decay(previous.categories);
    const accounts = decay(previous.accounts);
    categories[transaction.category] = Math.min(MAX_WEIGHT_VALUE, (categories[transaction.category] ?? 0) + increment);
    accounts[transaction.accountId] = Math.min(MAX_WEIGHT_VALUE, (accounts[transaction.accountId] ?? 0) + increment);
    const keepTop = (input: Record<string, number>): Record<string, number> => Object.fromEntries(
      Object.entries(input).sort((left, right) => right[1] - left[1]).slice(0, 12),
    );
    const next = { ...table };
    delete next[key];
    next[key] = { categories: keepTop(categories), accounts: keepTop(accounts) };
    const entries = Object.entries(next).slice(-MAX_WEIGHT_KEYS);
    return Object.fromEntries(entries);
  }

  const merchantOverrides = learn(current.merchantOverrides, normalizedMerchant, 2);
  let merchantTokens = current.merchantTokens;
  for (const token of merchantTokensList(normalizedMerchant)) {
    merchantTokens = learn(merchantTokens, token, 1);
  }
  return {
    merchantOverrides,
    merchantTokens,
    timeBuckets: learn(current.timeBuckets, timeBucket(hour), 0.5),
    amountBuckets: learn(current.amountBuckets, amountBucket(transaction.amount), 0.5),
  };
}

export function recordOfflineLearningForTransactions(
  weights: OfflineLearningWeights | undefined,
  transactions: Pick<Transaction, 'merchant' | 'notes' | 'category' | 'accountId' | 'amount' | 'id'>[],
): OfflineLearningWeights {
  return transactions.reduce(
    (current, transaction) => recordOfflineLearning(current, transaction),
    weights ?? createEmptyOfflineLearningWeights(),
  );
}

function merchantTokensList(normalizedMerchant: string): string[] {
  return [...new Set(normalizedMerchant.split(' ').filter((token) => token.length > 1))].slice(0, 10);
}

export function extractAmountConfidence(text: string): ConfidenceValue<number> {
  const explicit = text.match(CURRENCY_AMOUNT);
  if (explicit) {
    const value = amountValue(explicit);
    return {
      value: Number.isFinite(value) ? value : 0,
      confidence: Number.isFinite(value) && value > 0 ? 0.98 : 0,
      reasons: ['Matched an explicit INR currency marker.'],
    };
  }
  const bare = [...text.matchAll(/(?:^|\s)([\d,]+\.\d{2})(?=\s|$)/g)].pop();
  if (bare) {
    const value = Number(bare[1].replace(/,/g, ''));
    return {
      value: Number.isFinite(value) ? value : 0,
      confidence: Number.isFinite(value) && value > 0 ? 0.68 : 0,
      reasons: ['Inferred INR from a bare decimal amount.'],
    };
  }
  return { value: 0, confidence: 0, reasons: ['No reliable amount was found.'] };
}

export function estimateSmsConfidence(
  text: string,
  merchant: string,
  amount: number,
  type: 'Debit' | 'Credit',
): ConfidenceValue<number> {
  const explicitAmount = /(?:₹|\bINR\b|\bRs\.?)/i.test(text);
  const hasMerchant = Boolean(merchant.trim()) && merchant !== 'Bank transaction';
  const hasDirection = type === 'Credit'
    ? /\b(?:credited|received|deposited|refund|salary|credit)\b/i.test(text)
    : /\b(?:debited|spent|paid|purchase|withdrawn|debit)\b/i.test(text);
  const hasDate = Boolean(parseDate(text));
  const confidence = (amount > 0 ? (explicitAmount ? 0.98 : 0.64) * 0.48 : 0)
    + (hasMerchant ? 0.9 * 0.28 : 0.4 * 0.28)
    + (hasDirection ? 0.95 * 0.14 : 0.52 * 0.14)
    + (hasDate ? 0.94 * 0.1 : 0.55 * 0.1);
  const reasons = [
    amount > 0 ? explicitAmount ? 'Amount includes an INR marker.' : 'Amount was inferred without a currency marker.' : 'No positive amount was found.',
    hasMerchant ? 'A payee or merchant was identified.' : 'Merchant identification is uncertain.',
    hasDirection ? 'Debit or credit wording was identified.' : 'Transaction direction was inferred.',
    hasDate ? 'A date was found in the message.' : 'Current date was used because the message had no date.',
  ];
  return { value: Math.max(0, Math.min(0.99, confidence)), confidence: Math.max(0, Math.min(0.99, confidence)), reasons };
}

export function getOfflineTransactionSuggestions(
  text: string,
  accounts: Account[],
  weights?: OfflineLearningWeights,
  context: OfflineHintContext = {},
): OfflineTransactionSuggestions {
  const cleaned = normalizeTransactionText(text).value;
  const base = predictExpenseCategory(cleaned);
  const learned = readLearnedWeights(text, weights, context);
  const categoryScores = new Map<string, number>();
  if (cleaned) {
    for (const probability of base.probabilities) {
      const categoryName = appCategoryFor(probability.label, cleaned);
      categoryScores.set(categoryName, (categoryScores.get(categoryName) ?? 0) + probability.confidence * 1.6);
    }
  }
  for (const [category, score] of learned.categories) {
    categoryScores.set(category, (categoryScores.get(category) ?? 0) + score);
  }
  const category = rankWeights(
    categoryScores,
    new Set([...Object.values(MODEL_TO_APP_CATEGORY), ...[...learned.categories.keys()]]),
    cleaned ? base.appCategory : '',
    learned.reasons,
  );
  const accountScores = new Map(learned.accounts);
  const rankedAccount = rankWeights(
    accountScores,
    new Set(accounts.map((item) => item.id)),
    '',
    learned.reasons,
  );
  const accountWeight = Math.max(0, ...accountScores.values());
  const account: ConfidenceValue<string> = {
    ...rankedAccount,
    confidence: accountWeight < 2 ? Math.min(0.57, rankedAccount.confidence) : rankedAccount.confidence,
  };
  return {
    category: {
      ...category,
      reasons: category.confidence ? category.reasons : [],
    },
    account: {
      ...account,
      reasons: account.confidence ? account.reasons : [],
    },
  };
}

export function getPreferredFundingAccount(
  accounts: Account[],
  transactions: Transaction[],
  weights?: OfflineLearningWeights,
): ConfidenceValue<string> {
  const scores = new Map<string, number>();
  for (const transaction of transactions) {
    if (transaction.type === 'Debit') scores.set(transaction.accountId, (scores.get(transaction.accountId) ?? 0) + 0.2);
  }
  if (weights) {
    const pairs = [
      ...Object.values(weights.merchantTokens),
      ...Object.values(weights.merchantOverrides),
      ...Object.values(weights.timeBuckets),
      ...Object.values(weights.amountBuckets),
    ];
    for (const pair of pairs) {
      for (const [accountId, score] of Object.entries(pair.accounts)) {
        scores.set(accountId, (scores.get(accountId) ?? 0) + score);
      }
    }
  }
  return rankWeights(
    scores,
    new Set(accounts.filter((account) => account.group !== 'Cards').map((account) => account.id)),
    '',
    ['Preferred from your encrypted local transaction history.'],
  );
}

function appCategoryFor(label: string, text: string): Category {
  if (HOUSEHOLD_GOODS_PATTERN.test(text)) return 'Shopping';
  if (label === 'Food' && GROCERY_PATTERN.test(text)) return 'Groceries';
  return MODEL_TO_APP_CATEGORY[label] ?? 'Other';
}

export function predictExpenseCategory(text: string): ExpensePrediction {
  const tokens = tokenize(text);
  const counts = new Map<string, number>();
  for (const token of tokens) counts.set(token, (counts.get(token) ?? 0) + 1);
  const vector = new Map<number, number>();
  for (const [token, count] of counts) {
    const index = model.vocabulary[token];
    if (index !== undefined) vector.set(index, count * model.idf[index]);
  }
  const norm = Math.sqrt([...vector.values()].reduce((sum, value) => sum + value * value, 0));
  if (norm > 0) {
    for (const [index, value] of vector) vector.set(index, value / norm);
  }

  const scores = model.classes.map((_, classIndex) => {
    let score = model.classLogPrior[classIndex];
    for (const [featureIndex, value] of vector) {
      score += value * model.classLogProb[classIndex][featureIndex];
    }
    return score;
  });
  const maxScore = Math.max(...scores);
  const exponentials = scores.map((score) => Math.exp(score - maxScore));
  const denominator = exponentials.reduce((sum, value) => sum + value, 0);
  const probabilities = model.classes
    .map((label, index) => ({ label, confidence: denominator ? exponentials[index] / denominator : 1 / model.classes.length }))
    .sort((left, right) => right.confidence - left.confidence);
  const winner = probabilities[0] ?? { label: 'Other', confidence: 1 };
  return {
    label: winner.label,
    appCategory: appCategoryFor(winner.label, text),
    confidence: winner.confidence,
    probabilities,
  };
}

function parseDate(text: string): string | null {
  const iso = text.match(/\b(20\d{2})[-/](\d{1,2})[-/](\d{1,2})\b/);
  const numeric = text.match(/\b(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})\b/);
  const named = text.match(/\b(\d{1,2})[-\s]([A-Za-z]{3,})[-,\s]+(\d{2,4})\b/);
  let year: number;
  let month: number;
  let day: number;
  if (iso) {
    year = Number(iso[1]); month = Number(iso[2]); day = Number(iso[3]);
  } else if (numeric) {
    day = Number(numeric[1]); month = Number(numeric[2]);
    year = Number(numeric[3]);
    if (year < 100) year += 2000;
  } else if (named) {
    day = Number(named[1]);
    month = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
      .indexOf(named[2].slice(0, 3).toLowerCase()) + 1;
    year = Number(named[3]);
    if (year < 100) year += 2000;
  } else {
    return null;
  }
  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return null;
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function localDateString(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function amountValue(match: RegExpMatchArray): number {
  return Number((match[1] ?? match[2] ?? '').replace(/,/g, ''));
}

function receiptAmount(line: string): { text: string; value: number } | null {
  const currencyMatch = line.match(CURRENCY_AMOUNT);
  if (currencyMatch) return { text: currencyMatch[0], value: amountValue(currencyMatch) };
  const bareMatch = line.match(BARE_RECEIPT_AMOUNT);
  if (!bareMatch) return null;
  return { text: bareMatch[1], value: Number(bareMatch[1].replace(/,/g, '')) };
}

export function parseReceiptOcrText(text: string, learnedWeights?: OfflineLearningWeights): ParsedReceiptText {
  const lines = text.split(/\r?\n/).map((line) => line.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const merchantLineRaw = lines.find((line) =>
    !receiptAmount(line) &&
    !/\b(?:invoice|receipt|tax invoice|date|gstin|phone|cashier|bill no)\b/i.test(line) &&
    !parseDate(line),
  )?.slice(0, 80);
  const normalizedMerchant = normalizeTransactionText(merchantLineRaw ?? '', 'OCR');
  const merchant = normalizedMerchant.value || 'Scanned receipt';
  const parsedDate = parseDate(text);
  const date = parsedDate ?? localDateString(new Date());

  let total = 0;
  let hasExplicitTotal = false;
  for (const line of lines) {
    if (!/\b(?:grand total|total amount|net amount|amount due|amount payable|balance due|total)\b/i.test(line)) continue;
    const match = receiptAmount(line);
    if (match) {
      total = match.value;
      hasExplicitTotal = true;
    }
  }

  const items = lines.flatMap((line) => {
    if (SKIP_RECEIPT_LINE.test(line) || parseDate(line)) return [];
    const match = receiptAmount(line);
    if (!match) return [];
    const rawName = line
      .replace(match.text, ' ')
      .replace(/^\s*[\d.)-]+\s*/, '')
      .replace(/\s{2,}/g, ' ')
      .replace(/[|:]+$/, '')
      .trim();
    const name = normalizeTransactionText(rawName, 'OCR').value;
    if (!name || name.length < 2 || !Number.isFinite(match.value) || match.value <= 0) return [];
    const learnedCategory = getOfflineTransactionSuggestions(name, [], learnedWeights, { amount: match.value }).category;
    const category = learnedCategory.confidence >= AUTO_FILL_CONFIDENCE
      && (learnedCategory.value === 'Food & Dining' || learnedCategory.value === 'Groceries')
      ? learnedCategory.value
      : predictExpenseCategory(name).appCategory;
    return [{
      name,
      amount: match.value,
      group: category === 'Food & Dining' || category === 'Groceries' ? 'Food' as const : 'Non-Food / Other' as const,
    }];
  });

  if (!total) total = items.reduce((sum, item) => sum + item.amount, 0);
  if (!items.length && total > 0) {
    const category = predictExpenseCategory(`${merchant} ${text}`).appCategory;
    items.push({
      name: 'Receipt total',
      amount: total,
      group: category === 'Food & Dining' || category === 'Groceries' ? 'Food' : 'Non-Food / Other',
    });
  }
  const merchantResult: ConfidenceValue<string> = {
    value: merchant,
    confidence: merchantLineRaw ? Math.min(0.9, normalizedMerchant.confidence) : 0.38,
    reasons: merchantLineRaw
      ? ['Merchant line detected in receipt text.', ...normalizedMerchant.reasons]
      : ['Merchant was not clearly identified.'],
  };
  const dateResult: ConfidenceValue<string> = {
    value: date,
    confidence: parsedDate ? 0.96 : 0.52,
    reasons: parsedDate ? ['Receipt date was found in the OCR text.'] : ['Current date was used because no receipt date was found.'],
  };
  const totalResult: ConfidenceValue<number> = {
    value: total,
    confidence: hasExplicitTotal ? 0.98 : total > 0 ? 0.72 : 0,
    reasons: hasExplicitTotal
      ? ['An explicit receipt total was detected.']
      : total > 0
        ? ['Total was calculated from the detected line items.']
        : ['No reliable receipt total was found.'],
  };
  const confidence = merchantResult.confidence * 0.3
    + dateResult.confidence * 0.15
    + totalResult.confidence * 0.45
    + (items.length ? 0.9 : 0) * 0.1;
  const reasons = [...merchantResult.reasons, ...dateResult.reasons, ...totalResult.reasons];
  return { merchant, date, total, items, merchantResult, dateResult, totalResult, confidence, reasons };
}

export function forecastMonthEndSpending(transactions: Transaction[], referenceDate = new Date()): SpendingForecast {
  const year = referenceDate.getFullYear();
  const monthIndex = referenceDate.getMonth();
  const daysInMonth = new Date(year, monthIndex + 1, 0).getDate();
  const daysElapsed = referenceDate.getDate();
  const month = `${year}-${String(monthIndex + 1).padStart(2, '0')}`;
  const daily = Array.from({ length: daysElapsed }, () => 0);
  for (const transaction of transactions) {
    if (transaction.type !== 'Debit' || transaction.date.slice(0, 7) !== month) continue;
    const day = Number(transaction.date.slice(8, 10));
    if (day > 0 && day <= daysElapsed && Number.isFinite(transaction.amount)) daily[day - 1] += transaction.amount;
  }

  const spentToDate = daily.reduce((sum, value) => sum + value, 0);
  if (!spentToDate) return { month, spentToDate: 0, predictedMonthEnd: 0, daysElapsed, daysInMonth };
  const trailingDays = daily.slice(-Math.min(7, daily.length));
  const activeDays = trailingDays.filter((amount) => amount > 0);
  const recentDailyBurn = activeDays.length
    ? trailingDays.reduce((sum, amount) => sum + amount, 0) / trailingDays.length
    : spentToDate / daysElapsed;
  const predictedMonthEnd = Math.max(spentToDate, spentToDate + recentDailyBurn * (daysInMonth - daysElapsed));
  return { month, spentToDate, predictedMonthEnd, daysElapsed, daysInMonth };
}

function median(values: number[]): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

export function detectSpendingAnomalies(transactions: Transaction[], threshold = 3): SpendingAnomaly[] {
  const debits = transactions
    .filter((transaction) => transaction.type === 'Debit' && transaction.amount > 0)
    .sort((left, right) => left.date.localeCompare(right.date));
  const anomalies: SpendingAnomaly[] = [];
  const categoryHistory = new Map<string, number[]>();
  for (const transaction of debits) {
    const baseline = categoryHistory.get(transaction.category) ?? [];
    if (baseline.length >= 3) {
      const center = median(baseline);
      const mad = median(baseline.map((amount) => Math.abs(amount - center)));
      const deviation = mad ? 0.6745 * (transaction.amount - center) / mad : transaction.amount > center * 1.5 ? threshold + 1 : 0;
      const average = baseline.reduce((sum, amount) => sum + amount, 0) / baseline.length;
      const variance = baseline.reduce((sum, amount) => sum + (amount - average) ** 2, 0) / baseline.length;
      const standardDeviation = Math.sqrt(variance);
      if (deviation > threshold) {
        anomalies.push({
          transaction,
          zScore: deviation,
          average,
          standardDeviation,
          median: center,
          mad,
        });
      }
    }
    baseline.push(transaction.amount);
    if (baseline.length > 12) baseline.shift();
    categoryHistory.set(transaction.category, baseline);
  }
  return anomalies.sort((left, right) => right.zScore - left.zScore);
}

function monthKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}

function categorySpendByMonth(transactions: Transaction[], month: string): Map<string, number> {
  const totals = new Map<string, number>();
  for (const transaction of transactions) {
    if (transaction.type !== 'Debit' || transaction.date.slice(0, 7) !== month) continue;
    totals.set(transaction.category, (totals.get(transaction.category) ?? 0) + transaction.amount);
  }
  return totals;
}

function normalizedDay(value: string): Date | null {
  const parsed = new Date(`${value.slice(0, 10)}T12:00:00`);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function merchantSimilarity(left: string, right: string): number {
  const leftTokens = new Set(merchantTokens(left));
  const rightTokens = new Set(merchantTokens(right));
  if (!leftTokens.size || !rightTokens.size) return 0;
  const intersection = [...leftTokens].filter((token) => rightTokens.has(token)).length;
  return intersection / new Set([...leftTokens, ...rightTokens]).size;
}

export function getOfflineActionableInsights(
  transactions: Transaction[],
  budgets: BudgetCap[],
  recurringBills: RecurringBill[],
  savingsGoals: SavingsGoal[],
  referenceDate = new Date(),
): OfflineActionableInsights {
  const forecast = forecastMonthEndSpending(transactions, referenceDate);
  const currentMonth = forecast.month;
  const previousDate = new Date(referenceDate.getFullYear(), referenceDate.getMonth() - 1, 1);
  const previousMonth = monthKey(previousDate);
  const currentCategories = categorySpendByMonth(transactions, currentMonth);
  const previousCategories = categorySpendByMonth(transactions, previousMonth);
  const categoryShifts = [...new Set([...currentCategories.keys(), ...previousCategories.keys()])]
    .map((category) => {
      const currentAmount = currentCategories.get(category) ?? 0;
      const previousAmount = previousCategories.get(category) ?? 0;
      return {
        category,
        currentAmount,
        previousAmount,
        changePercent: previousAmount ? (currentAmount - previousAmount) / previousAmount * 100 : currentAmount ? 100 : 0,
      };
    })
    .filter((shift) => shift.currentAmount !== shift.previousAmount)
    .sort((left, right) => Math.abs(right.changePercent) - Math.abs(left.changePercent))
    .slice(0, 3);

  const monthBudgets = budgets.filter((budget) => budget.month === currentMonth && budget.amount > 0);
  const overallBudget = monthBudgets.find((budget) => budget.category === null);
  const categoryBudgets = monthBudgets.filter((budget) => budget.category !== null);
  const applicableBudgets = overallBudget ? [overallBudget] : categoryBudgets;
  const budgetedSpend = transactions
    .filter((transaction) => transaction.type === 'Debit' && transaction.date.slice(0, 7) === currentMonth)
    .filter((transaction) => overallBudget || categoryBudgets.some((budget) => budget.category === transaction.category))
    .reduce((sum, transaction) => sum + transaction.amount, 0);
  const budgetTotal = applicableBudgets.reduce((sum, budget) => sum + budget.amount, 0);
  const safeDailyToMonthEnd = budgetTotal
    ? Math.max(0, budgetTotal - budgetedSpend) / Math.max(1, forecast.daysInMonth - referenceDate.getDate() + 1)
    : null;

  const budgetRecommendations: BudgetRecommendation[] = [];
  for (const category of new Set(transactions.filter((transaction) => transaction.type === 'Debit').map((item) => item.category))) {
    const monthlyAmounts: number[] = [];
    for (let offset = 1; offset <= 3; offset += 1) {
      const monthDate = new Date(referenceDate.getFullYear(), referenceDate.getMonth() - offset, 1);
      const month = monthKey(monthDate);
      const spend = transactions
        .filter((item) => item.type === 'Debit' && item.category === category && item.date.slice(0, 7) === month)
        .reduce((sum, item) => sum + item.amount, 0);
      if (spend > 0) monthlyAmounts.push(spend);
    }
    if (monthlyAmounts.length < 2) continue;
    const typicalSpend = median(monthlyAmounts);
    budgetRecommendations.push({
      category,
      suggestedCap: Math.ceil((typicalSpend * 1.1) / 100) * 100,
      monthsObserved: monthlyAmounts.length,
    });
  }
  budgetRecommendations.sort((left, right) => right.suggestedCap - left.suggestedCap);

  const recurringAlerts: RecurringBillAlert[] = [];
  const referenceDay = new Date(referenceDate.getFullYear(), referenceDate.getMonth(), referenceDate.getDate());
  for (const bill of recurringBills.filter((item) => item.isActive)) {
    const dueDate = normalizedDay(bill.nextDueDate);
    if (!dueDate) continue;
    const daysPastDue = Math.floor((referenceDay.getTime() - dueDate.getTime()) / 86400000);
    const nearDue = transactions.filter((transaction) => {
      if (transaction.type !== 'Debit' || merchantSimilarity(transaction.merchant, bill.title) < 0.5) return false;
      const transactionDay = normalizedDay(transaction.date);
      return Boolean(transactionDay && Math.abs(transactionDay.getTime() - dueDate.getTime()) <= 7 * 86400000);
    });
    if (daysPastDue >= 7 && nearDue.length === 0) {
      recurringAlerts.push({
        billId: bill.id,
        title: bill.title,
        message: `${bill.title} is at least ${daysPastDue} days past its next due date with no matching ledger entry.`,
      });
    }
    const matchingAmounts = transactions
      .filter((transaction) => transaction.type === 'Debit' && merchantSimilarity(transaction.merchant, bill.title) >= 0.5)
      .sort((left, right) => right.date.localeCompare(left.date));
    const latest = matchingAmounts[0];
    if (latest && bill.amount > 0 && latest.amount > bill.amount * 1.1) {
      const increase = Math.round((latest.amount - bill.amount) / bill.amount * 100);
      recurringAlerts.push({
        billId: bill.id,
        title: bill.title,
        message: `${bill.title} was ${increase}% higher than its saved recurring amount in the latest matching charge.`,
      });
    }
  }

  const splitGroups = new Map<string, { merchant: string; days: Map<string, Set<string>> }>();
  const cutoff = new Date(referenceDate.getTime() - 90 * 86400000);
  for (const transaction of transactions) {
    if (transaction.type !== 'Debit' || !normalizedDay(transaction.date) || normalizedDay(transaction.date)! < cutoff) continue;
    const key = merchantKey(transaction.merchant);
    if (!key) continue;
    const group = splitGroups.get(key) ?? { merchant: transaction.merchant, days: new Map<string, Set<string>>() };
    const dayCategories = group.days.get(transaction.date.slice(0, 10)) ?? new Set<string>();
    dayCategories.add(transaction.category);
    group.days.set(transaction.date.slice(0, 10), dayCategories);
    splitGroups.set(key, group);
  }
  const splitPatterns = [...splitGroups.values()]
    .map((group) => ({
      merchant: group.merchant,
      splitDays: [...group.days.values()].filter((categories) => categories.size > 1).length,
    }))
    .filter((group) => group.splitDays >= 2)
    .sort((left, right) => right.splitDays - left.splitDays)
    .slice(0, 3);

  const surplusWindowStart = new Date(referenceDate.getTime() - 90 * 86400000);
  const recentTransactions = transactions.filter((transaction) => {
    const day = normalizedDay(transaction.date);
    return day !== null && day >= surplusWindowStart && day <= referenceDay;
  });
  const recentSurplus = recentTransactions.reduce(
    (sum, transaction) => sum + (transaction.type === 'Credit' ? transaction.amount : -transaction.amount),
    0,
  );
  const monthlySurplus = recentSurplus / 3;
  const goalEtas = monthlySurplus > 0
    ? savingsGoals
      .filter((goal) => goal.targetAmount > goal.savedAmount)
      .map((goal) => {
        const monthsRemaining = Math.ceil((goal.targetAmount - goal.savedAmount) / monthlySurplus);
        const projectedDate = new Date(referenceDate.getFullYear(), referenceDate.getMonth() + monthsRemaining, referenceDate.getDate());
        return { goalId: goal.id, title: goal.title, monthsRemaining, projectedDate: localDateString(projectedDate) };
      })
    : [];

  return {
    forecast,
    safeDailyToMonthEnd,
    categoryShifts,
    anomalies: detectSpendingAnomalies(transactions),
    budgetRecommendations,
    recurringAlerts,
    splitPatterns,
    goalEtas,
  };
}

export function offlineInsightSummaryLines(insights: OfflineActionableInsights): string[] {
  const inr = (amount: number) => new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 0,
  }).format(Number.isFinite(amount) ? amount : 0);
  const lines = [
    `Month-end burn-rate estimate: ${inr(insights.forecast.predictedMonthEnd)} from ${inr(insights.forecast.spentToDate)} tracked.`,
  ];
  if (insights.safeDailyToMonthEnd !== null) lines.push(`Safe daily spend through month-end: ${inr(insights.safeDailyToMonthEnd)}.`);
  lines.push(...insights.categoryShifts.map((shift) => (
    `${shift.category} ${shift.changePercent >= 0 ? '+' : ''}${Math.round(shift.changePercent)}% vs last month (${inr(shift.currentAmount)} vs ${inr(shift.previousAmount)}).`
  )));
  lines.push(...insights.anomalies.slice(0, 3).map((anomaly) => (
    `Spend spike: ${anomaly.transaction.merchant} at ${inr(anomaly.transaction.amount)} vs ${inr(anomaly.median)} category median.`
  )));
  lines.push(...insights.budgetRecommendations.slice(0, 3).map((item) => (
    `Suggested ${item.category} cap: ${inr(item.suggestedCap)} based on ${item.monthsObserved} recent months.`
  )));
  lines.push(...insights.recurringAlerts.slice(0, 3).map((item) => item.message));
  lines.push(...insights.splitPatterns.map((item) => `Repeated split pattern: ${item.merchant} across ${item.splitDays} days.`));
  lines.push(...insights.goalEtas.slice(0, 3).map((item) => (
    `${item.title} estimated in ${item.monthsRemaining} month${item.monthsRemaining === 1 ? '' : 's'} at recent net surplus.`
  )));
  return lines;
}
