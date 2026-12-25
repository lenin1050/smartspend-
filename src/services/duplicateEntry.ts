import type { Transaction } from '../types';
import { normalizeTransactionText } from './offlineMlEngine';

export const DUPLICATE_ENTRY_WINDOW_MS = 10 * 60 * 1000;

export interface DuplicateMatch {
  transaction: Transaction;
  score: number;
  reason: string;
}

function transactionCreatedAt(transaction: Transaction): number | null {
  const timestamp = transaction.id.match(/(?:^|-)(\d{13})(?:-|$)/)?.[1];
  if (!timestamp) return null;

  const createdAt = Number(timestamp);
  return Number.isFinite(createdAt) ? createdAt : null;
}

function normalizeText(value: string): string {
  return normalizeTransactionText(value, 'duplicate matching').value.toLowerCase();
}

function merchantSimilarity(left: string, right: string): number {
  const leftTokens = new Set(normalizeText(left).match(/[a-z0-9]+/g) ?? []);
  const rightTokens = new Set(normalizeText(right).match(/[a-z0-9]+/g) ?? []);
  if (!leftTokens.size || !rightTokens.size) return 0;
  const shared = [...leftTokens].filter((token) => rightTokens.has(token)).length;
  return shared / new Set([...leftTokens, ...rightTokens]).size;
}

export function scoreRecentDuplicate(
  transactions: Transaction[],
  candidate: Transaction,
  accountNames: Record<string, string> = {},
  now: number = Date.now(),
): DuplicateMatch | undefined {
  const candidateMerchant = normalizeText(candidate.merchant);
  const candidateAmount = Math.round(candidate.amount * 100);
  let best: DuplicateMatch | undefined;

  for (const transaction of transactions) {
    const createdAt = transactionCreatedAt(transaction);
    if (createdAt === null || createdAt > now) continue;
    const age = now - createdAt;
    if (age > DUPLICATE_ENTRY_WINDOW_MS || transaction.type !== candidate.type) continue;

    const merchantScore = merchantSimilarity(transaction.merchant, candidate.merchant);
    const sameAccount = transaction.accountId === candidate.accountId;
    const amountDifference = Math.abs(Math.round(transaction.amount * 100) - candidateAmount);
    const tolerance = Math.max(100, Math.round(candidateAmount * 0.02));
    const amountScore = amountDifference === 0 ? 1 : amountDifference <= tolerance ? 0.72 : 0;
    const sameCategory = transaction.category === candidate.category;
    const recencyScore = 1 - age / DUPLICATE_ENTRY_WINDOW_MS;
    const score = merchantScore * 0.35
      + Number(sameAccount) * 0.2
      + amountScore * 0.25
      + Number(sameCategory) * 0.1
      + recencyScore * 0.1;
    const plausibleMatch = merchantScore >= 0.35 || (sameAccount && amountScore > 0 && sameCategory);
    if (!plausibleMatch || score < 0.68 || (candidateMerchant && normalizeText(transaction.merchant) === candidateMerchant && amountScore === 0)) continue;
    if (best && best.score >= score) continue;

    const amountLabel = amountDifference === 0 ? `Same ₹${candidate.amount.toLocaleString('en-IN')}` : `About ₹${candidate.amount.toLocaleString('en-IN')}`;
    const accountLabel = sameAccount
      ? accountNames[candidate.accountId] ?? 'Same account'
      : 'Different account';
    const minutes = Math.max(0, Math.round(age / 60000));
    best = {
      transaction,
      score,
      reason: `${amountLabel} · ${accountLabel} · ${minutes ? `${minutes}m ago` : 'just now'}`,
    };
  }
  return best;
}

export function findRecentDuplicateEntry(
  transactions: Transaction[],
  candidate: Transaction,
  now: number = Date.now(),
): Transaction | undefined {
  return scoreRecentDuplicate(transactions, candidate, {}, now)?.transaction;
}
