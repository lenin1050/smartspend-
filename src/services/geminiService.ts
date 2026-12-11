import {
  CATEGORIES,
  Category,
  ParsedSms,
  ReceiptBill,
  ReceiptItem,
  Transaction,
} from '../types';

const GEMINI_URL =
  'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-hydrogen:generateContent';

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

function validDateString(value: string): boolean {
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return Boolean(match && isoDate(Number(match[1]), Number(match[2]), Number(match[3])));
}

function makeId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function amountFrom(text: string): number {
  const matches = text.match(/(?:₹|rs\.?|inr)\s*([\d,]+(?:\.\d{1,2})?)|([\d,]+(?:\.\d{1,2})?)\s*(?:inr|rs\.?)/i);
  const value = matches?.[1] ?? matches?.[2];
  if (value) return Number(value.replace(/,/g, ''));

  const candidates = [...text.matchAll(/(?:^|\s)([\d,]+\.\d{2})(?=\s|$)/g)];
  const fallback = candidates[candidates.length - 1]?.[1];
  return fallback ? Number(fallback.replace(/,/g, '')) : 0;
}

function categoryFrom(text: string): Category {
  const value = text.toLowerCase();
  if (/swiggy|zomato|restaurant|cafe|food|pizza|burger|coffee|chai|dining|bakery|domino/.test(value)) {
    return 'Food & Dining';
  }
  if (/grocery|grocer|supermarket|vegetable|fruits|bigbasket|zepto|blinkit|dmart|milk/.test(value)) {
    return 'Groceries';
  }
  if (/uber|ola|rapido|metro|fuel|petrol|cab|transport|irctc|bus|parking/.test(value)) {
    return 'Transport';
  }
  if (/amazon|flipkart|myntra|shopping|mall|clothing|apparel|electronics|retail/.test(value)) {
    return 'Shopping';
  }
  if (/electric|electricity|power|water|gas|rent|airtel|jio|broadband|utility|bill/.test(value)) {
    return 'Bills & Utilities';
  }
  if (/movie|cinema|netflix|spotify|entertainment|concert|game/.test(value)) {
    return 'Entertainment';
  }
  return 'Other';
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
  const merchant =
    payeeMatch?.[1]
      ?.split(/\s+(?:on|via|for|ref|txn|avl|bal)\b/i)[0]
      ?.replace(/[.,;:]+$/, '')
      .trim() ?? '';
  const category = categoryFrom(`${merchant} ${text}`);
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

function extractJson<T>(text: string): T {
  const clean = text.replace(/```(?:json)?/gi, '').replace(/```/g, '').trim();
  const start = clean.indexOf('{');
  const end = clean.lastIndexOf('}');
  if (start < 0 || end < start) throw new Error('Gemini returned no JSON object');
  return JSON.parse(clean.slice(start, end + 1)) as T;
}

async function generate(prompt: string, imageBase64?: string, mimeType = 'image/jpeg'): Promise<string> {
  const apiKey = process.env.EXPO_PUBLIC_GEMINI_API_KEY?.trim();
  if (!apiKey) throw new Error('Gemini API key is not configured');

  const parts: Array<Record<string, unknown>> = [{ text: prompt }];
  if (imageBase64) {
    parts.push({ inline_data: { mime_type: mimeType, data: imageBase64 } });
  }

  const response = await fetch(`${GEMINI_URL}?key=${encodeURIComponent(apiKey)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ contents: [{ parts }] }),
  });
  if (!response.ok) throw new Error(`Gemini request failed (${response.status})`);
  const payload = (await response.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  const result = payload.candidates?.[0]?.content?.parts?.map((part) => part.text ?? '').join('\n');
  if (!result) throw new Error('Gemini returned an empty response');
  return result;
}

export async function parseSmsMessages(messages: string[]): Promise<ParsedSms[]> {
  const local = messages.map(parsedSmsFallback);
  if (!messages.length || !process.env.EXPO_PUBLIC_GEMINI_API_KEY?.trim()) return local;
  try {
    const text = await generate(
      `Parse these bank SMS messages. Return only a JSON object with an "items" array. Each item must have merchant, amount (number in INR), date (YYYY-MM-DD), type (Debit or Credit), category (one of ${CATEGORIES.join(', ')}), isWasteful (boolean), and wastefulReason (string). Be conservative about wasteful flags. Messages: ${JSON.stringify(messages)}`,
    );
    const parsed = extractJson<{ items: ParsedSms[] }>(text);
    if (!Array.isArray(parsed.items) || parsed.items.length !== messages.length) return local;
    return parsed.items.map((item, index) => {
      const fallback = local[index];
      const merged = { ...fallback, ...item };
      const amount = Number(merged.amount);
      return {
        merchant: typeof merged.merchant === 'string' && merged.merchant.trim() ? merged.merchant.trim() : fallback.merchant,
        amount: Number.isFinite(amount) && amount > 0 ? amount : fallback.amount,
        date: typeof merged.date === 'string' && validDateString(merged.date) ? merged.date : fallback.date,
        category: CATEGORIES.includes(merged.category) ? merged.category : fallback.category,
        type: merged.type === 'Credit' ? 'Credit' : 'Debit',
        isWasteful: typeof merged.isWasteful === 'boolean' ? merged.isWasteful : fallback.isWasteful,
        wastefulReason: typeof merged.wastefulReason === 'string' ? merged.wastefulReason : fallback.wastefulReason,
      };
    });
  } catch {
    return local;
  }
}

export function createSmsTransaction(parsed: ParsedSms): Transaction {
  return {
    id: makeId(),
    ...parsed,
    source: 'SMS',
    notes: '',
  };
}

const SAMPLE_ITEMS: ReceiptItem[] = [
  { name: 'Cappuccino', amount: 240, group: 'Food', isWasteful: false, wastefulReason: '' },
  { name: 'Avocado toast', amount: 390, group: 'Food', isWasteful: true, wastefulReason: 'A premium add-on; consider a lower-cost breakfast option.' },
  { name: 'Chocolate brownie', amount: 180, group: 'Food', isWasteful: true, wastefulReason: 'An optional treat that can be reduced.' },
  { name: 'Reusable coffee cup', amount: 450, group: 'Non-Food / Other', isWasteful: true, wastefulReason: 'A discretionary purchase; check whether you already own one.' },
];

export function createSampleReceipt(): ReceiptBill {
  const items = SAMPLE_ITEMS.map((item) => ({ ...item }));
  const foodSubtotal = items.filter((item) => item.group === 'Food').reduce((sum, item) => sum + item.amount, 0);
  const nonFoodSubtotal = items.filter((item) => item.group !== 'Food').reduce((sum, item) => sum + item.amount, 0);
  return {
    id: makeId(),
    merchant: SAMPLE_RECEIPT_MERCHANT,
    date: today(),
    items,
    foodSubtotal,
    nonFoodSubtotal,
    total: foodSubtotal + nonFoodSubtotal,
    source: 'Bill Scan',
  };
}

function receiptFromResult(raw: unknown): ReceiptBill {
  if (!raw || typeof raw !== 'object') throw new Error('Invalid receipt response');
  const result = raw as { merchant?: unknown; date?: unknown; items?: unknown };
  if (typeof result.merchant !== 'string' || !Array.isArray(result.items)) {
    throw new Error('Receipt response is missing items');
  }
  const items = result.items
    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
    .map((item) => {
      const name = String(item.name ?? 'Receipt item');
      const amount = Number(item.amount);
      const declaredGroup = String(item.group ?? item.category ?? '');
      const category = categoryFrom(name);
      const groupSuggestsFood = /food|drink|beverage|grocery|produce/i.test(declaredGroup) && !/non.?food|other/i.test(declaredGroup);
      const isFood = groupSuggestsFood || (
        !declaredGroup && (category === 'Food & Dining' || category === 'Groceries')
      );
      const wasteful = wastefulness(name, category);
      return {
        name,
        amount: Number.isFinite(amount) ? amount : 0,
        group: isFood ? 'Food' as const : 'Non-Food / Other' as const,
        isWasteful: typeof item.isWasteful === 'boolean' ? item.isWasteful : wasteful.isWasteful,
        wastefulReason: String(item.wastefulReason ?? wasteful.reason),
      };
    });
  if (!items.length) throw new Error('Receipt response contained no line items');
  const foodSubtotal = items.filter((item) => item.group === 'Food').reduce((sum, item) => sum + item.amount, 0);
  const nonFoodSubtotal = items.filter((item) => item.group !== 'Food').reduce((sum, item) => sum + item.amount, 0);
  return {
    id: makeId(),
    merchant: result.merchant,
    date: typeof result.date === 'string' ? result.date.slice(0, 10) : today(),
    items,
    foodSubtotal,
    nonFoodSubtotal,
    total: foodSubtotal + nonFoodSubtotal,
    source: 'Bill Scan',
  };
}

export async function scanReceiptImage(base64: string, mimeType: string): Promise<{ receipt: ReceiptBill; usedFallback: boolean }> {
  try {
    const text = await generate(
      'Read this receipt. Return only JSON with merchant, date in YYYY-MM-DD format, and items array. Each item must have name, amount in INR, group as Food or Non-Food / Other, isWasteful boolean, and wastefulReason. Include every visible line item.',
      base64,
      mimeType,
    );
    return { receipt: receiptFromResult(extractJson(text)), usedFallback: false };
  } catch {
    return { receipt: createSampleReceipt(), usedFallback: true };
  }
}

export async function answerFinanceQuestion(
  question: string,
  transactions: Transaction[],
): Promise<{ answer: string; usedFallback: boolean }> {
  const fallback = localFinanceAnswer(question, transactions);
  if (!process.env.EXPO_PUBLIC_GEMINI_API_KEY?.trim()) return { answer: fallback, usedFallback: true };
  const summary = transactions.map(({ merchant, amount, date, type, category, isWasteful }) => ({
    merchant,
    amount,
    date,
    type,
    category,
    isWasteful,
  }));
  try {
    const answer = await generate(
      `You are a practical, kind personal-finance coach. Use INR and the user's transaction data only; don't invent facts. Give concise, actionable guidance and clarify when data is incomplete. Transactions: ${JSON.stringify(summary)}. Question: ${question}`,
    );
    return { answer: answer.trim(), usedFallback: false };
  } catch {
    return { answer: fallback, usedFallback: true };
  }
}

export function localFinanceAnswer(question: string, transactions: Transaction[]): string {
  const debit = transactions.filter((item) => item.type === 'Debit');
  const spent = debit.reduce((sum, item) => sum + item.amount, 0);
  const food = debit
    .filter((item) => item.category === 'Food & Dining' || item.category === 'Groceries')
    .reduce((sum, item) => sum + item.amount, 0);
  const wasteful = debit.filter((item) => item.isWasteful);
  const wastefulTotal = wasteful.reduce((sum, item) => sum + item.amount, 0);
  const value = question.toLowerCase();

  if (/food|dining|eat|grocer/.test(value)) {
    return `You spent ${formatInr(food)} on food and groceries across ${debit.filter((item) => item.category === 'Food & Dining' || item.category === 'Groceries').length} transactions. Total tracked spending is ${formatInr(spent)}.`;
  }
  if (/wast|avoid|cut|save|20%|reduce/.test(value)) {
    const target = Math.round(spent * 0.2);
    const names = wasteful.slice(0, 3).map((item) => item.merchant).join(', ');
    return wasteful.length
      ? `${formatInr(wastefulTotal)} is flagged as potentially avoidable across ${wasteful.length} transactions${names ? ` (${names})` : ''}. A 20% reduction in tracked spending would save about ${formatInr(target)}; start by setting a weekly delivery and shopping limit.`
      : `No transactions are currently flagged as avoidable. A 20% reduction in tracked spending would save about ${formatInr(target)}; try setting weekly limits for dining and discretionary shopping.`;
  }
  if (/top|category|where.*spend|breakdown/.test(value)) {
    const totals = new Map<Category, number>();
    for (const item of debit) totals.set(item.category, (totals.get(item.category) ?? 0) + item.amount);
    const top = [...totals.entries()].sort((a, b) => b[1] - a[1])[0];
    return top
      ? `${top[0]} is your top spending category at ${formatInr(top[1])}. Total tracked spending is ${formatInr(spent)}.`
      : 'There are no tracked expenses yet. Add transactions or load the demo data to get a useful spending breakdown.';
  }
  return `Your tracked debit spending is ${formatInr(spent)} across ${debit.length} transactions. ${wasteful.length} transactions (${formatInr(wastefulTotal)}) are flagged for review. Ask about a category, savings, or your month-end summary for more detail.`;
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
