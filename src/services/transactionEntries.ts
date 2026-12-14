export interface SplitAmountDraft {
  category: string;
  amount: string;
}

export function parseTransactionTags(selected: string[], draft: string): string[] {
  const parsed = draft
    .split(',')
    .map((tag) => tag.trim().replace(/^#+/, ''))
    .filter(Boolean);
  const tags = [...selected, ...parsed];
  const seen = new Set<string>();
  return tags.filter((tag) => {
    const key = tag.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function splitTransactionAmounts(total: number, drafts: SplitAmountDraft[]): number[] | null {
  if (!Number.isFinite(total) || total <= 0 || drafts.length < 2) return null;

  const amounts = drafts.map((draft) => Number(draft.amount.replace(/,/g, '').trim()));
  if (amounts.some((amount) => !Number.isFinite(amount) || amount <= 0)) return null;

  const totalCents = Math.round(total * 100);
  if (Math.abs(total * 100 - totalCents) > 1e-7) return null;
  const splitCents = amounts.map((amount) => Math.round(amount * 100));
  if (amounts.some((amount, index) => Math.abs(amount * 100 - splitCents[index]) > 1e-7)) return null;
  if (splitCents.reduce((sum, amount) => sum + amount, 0) !== totalCents) return null;

  return splitCents.map((amount) => amount / 100);
}
