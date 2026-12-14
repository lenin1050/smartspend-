import type { Transaction } from '../types';

export const DUPLICATE_ENTRY_WINDOW_MS = 10 * 60 * 1000;

function transactionCreatedAt(transaction: Transaction): number | null {
  const timestamp = transaction.id.match(/(?:^|-)(\d{13})(?:-|$)/)?.[1];
  if (!timestamp) return null;

  const createdAt = Number(timestamp);
  return Number.isFinite(createdAt) ? createdAt : null;
}

function normalizeText(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ');
}

export function findRecentDuplicateEntry(
  transactions: Transaction[],
  candidate: Transaction,
  now: number = Date.now(),
): Transaction | undefined {
  const candidateMerchant = normalizeText(candidate.merchant);
  const candidateAmount = Math.round(candidate.amount * 100);

  return transactions.find((transaction) => {
    const createdAt = transactionCreatedAt(transaction);
    if (createdAt === null || createdAt > now || now - createdAt > DUPLICATE_ENTRY_WINDOW_MS) return false;
    if (
      transaction.type !== candidate.type
      || Math.round(transaction.amount * 100) !== candidateAmount
    ) return false;

    return normalizeText(transaction.merchant) === candidateMerchant
      || transaction.category === candidate.category;
  });
}
