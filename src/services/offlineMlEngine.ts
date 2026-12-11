import modelData from '../data/nbModelWeights.json';
import { Category, Transaction } from '../types';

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
  probabilities: Array<{ label: string; confidence: number }>;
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
}

export interface ParsedReceiptText {
  merchant: string;
  date: string;
  total: number;
  items: Array<{ name: string; amount: number; group: 'Food' | 'Non-Food / Other' }>;
}

const model = modelData as NaiveBayesModel;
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

function tokenize(text: string): string[] {
  return text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').match(/[a-z0-9]+/g) ?? [];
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

export function parseReceiptOcrText(text: string): ParsedReceiptText {
  const lines = text.split(/\r?\n/).map((line) => line.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const merchant = lines.find((line) =>
    !receiptAmount(line) &&
    !/\b(?:invoice|receipt|tax invoice|date|gstin|phone|cashier|bill no)\b/i.test(line) &&
    !parseDate(line),
  )?.slice(0, 80) ?? 'Scanned receipt';
  const date = parseDate(text) ?? localDateString(new Date());

  let total = 0;
  for (const line of lines) {
    if (!/\b(?:grand total|total amount|net amount|amount due|amount payable|balance due|total)\b/i.test(line)) continue;
    const match = receiptAmount(line);
    if (match) total = match.value;
  }

  const items = lines.flatMap((line) => {
    if (SKIP_RECEIPT_LINE.test(line) || parseDate(line)) return [];
    const match = receiptAmount(line);
    if (!match) return [];
    const name = line
      .replace(match.text, ' ')
      .replace(/^\s*[\d.)-]+\s*/, '')
      .replace(/\s{2,}/g, ' ')
      .replace(/[|:]+$/, '')
      .trim();
    if (!name || name.length < 2 || !Number.isFinite(match.value) || match.value <= 0) return [];
    const category = predictExpenseCategory(name).appCategory;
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
  return { merchant, date, total, items };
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

  const cumulative: number[] = [];
  let runningTotal = 0;
  for (const amount of daily) {
    runningTotal += amount;
    cumulative.push(runningTotal);
  }
  const meanX = (daysElapsed + 1) / 2;
  const meanY = cumulative.reduce((sum, value) => sum + value, 0) / daysElapsed;
  let covariance = 0;
  let variance = 0;
  for (let index = 0; index < daysElapsed; index += 1) {
    const centeredX = index + 1 - meanX;
    covariance += centeredX * (cumulative[index] - meanY);
    variance += centeredX * centeredX;
  }
  const slope = variance ? covariance / variance : 0;
  const intercept = meanY - slope * meanX;
  const predictedMonthEnd = Math.max(spentToDate, intercept + slope * daysInMonth);
  return { month, spentToDate, predictedMonthEnd, daysElapsed, daysInMonth };
}

export function detectSpendingAnomalies(transactions: Transaction[], threshold = 2): SpendingAnomaly[] {
  const debits = transactions.filter((transaction) => transaction.type === 'Debit' && transaction.amount > 0);
  if (debits.length < 3) return [];
  const mean = debits.reduce((sum, transaction) => sum + transaction.amount, 0) / debits.length;
  const variance = debits.reduce((sum, transaction) => sum + (transaction.amount - mean) ** 2, 0) / debits.length;
  const standardDeviation = Math.sqrt(variance);
  if (!standardDeviation) return [];
  return debits
    .map((transaction) => ({
      transaction,
      zScore: (transaction.amount - mean) / standardDeviation,
      average: mean,
      standardDeviation,
    }))
    .filter((anomaly) => anomaly.zScore > threshold)
    .sort((left, right) => right.zScore - left.zScore);
}
