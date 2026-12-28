import { Account, ReceiptBill, Transaction } from '../types';
import { createSampleReceipt } from '../services/offlineFinanceService';

function dayOffset(daysAgo: number): string {
  const date = new Date();
  date.setDate(Math.max(1, date.getDate() - daysAgo));
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function transaction(
  id: string,
  merchant: string,
  amount: number,
  daysAgo: number,
  category: Transaction['category'],
  isWasteful = false,
  wastefulReason = '',
): Transaction {
  return {
    id,
    merchant,
    amount,
    date: dayOffset(daysAgo),
    type: 'Debit',
    category,
    source: 'SMS',
    accountId: 'demo-hdfc-account',
    tags: [],
    isWasteful,
    wastefulReason,
    notes: '',
  };
}

function sampleBill(
  merchant: string,
  date: string,
  items: ReceiptBill['items'],
): ReceiptBill {
  const foodSubtotal = items
    .filter((item) => item.group === 'Food')
    .reduce((sum, item) => sum + item.amount, 0);
  const nonFoodSubtotal = items
    .filter((item) => item.group === 'Non-Food / Other')
    .reduce((sum, item) => sum + item.amount, 0);
  return {
    id: `receipt-${merchant.toLowerCase().replace(/[^a-z]+/g, '-')}`,
    merchant,
    date,
    accountId: 'demo-hdfc-account',
    items,
    foodSubtotal,
    nonFoodSubtotal,
    total: foodSubtotal + nonFoodSubtotal,
    source: 'Bill Scan',
  };
}

export function createDemoData(): { accounts: Account[]; transactions: Transaction[]; receipts: ReceiptBill[] } {
  const accounts: Account[] = [{
    id: 'demo-hdfc-account',
    name: 'HDFC Savings (Demo)',
    group: 'Bank Accounts',
    openingBalance: 35000,
    balancePayable: 0,
    creditLimit: 0,
    institution: 'HDFC',
    accountHint: '1042',
    icon: 'bank-outline',
    color: '#4267A9',
    isDefault: false,
  }];
  const transactions: Transaction[] = [
    transaction('demo-01', 'Swiggy late-night order', 684, 1, 'Food & Dining', true, 'A late-night delivery; planning meals ahead can reduce delivery costs.'),
    transaction('demo-02', 'DMart groceries', 2460, 2, 'Groceries'),
    transaction('demo-03', 'Uber India', 328, 3, 'Transport'),
    transaction('demo-04', 'Myntra impulse purchase', 1899, 4, 'Shopping', true, 'Discretionary fashion purchase; consider a 24-hour pause before buying.'),
    transaction('demo-05', 'BESCOM electricity bill', 1740, 5, 'Bills & Utilities'),
    transaction('demo-06', 'Zomato dinner', 925, 6, 'Food & Dining', true, 'Frequent food delivery can cost more than a planned meal.'),
    transaction('demo-07', 'Metro card recharge', 500, 7, 'Transport'),
    transaction('demo-08', 'BigBasket essentials', 1385, 8, 'Groceries'),
    transaction('demo-09', 'Netflix subscription', 649, 9, 'Entertainment', true, 'Review recurring subscriptions and keep only those you actively use.'),
    transaction('demo-10', 'Amazon household order', 1249, 10, 'Shopping'),
    transaction('demo-11', 'House rent transfer', 18000, 11, 'Bills & Utilities'),
    transaction('demo-12', 'Local pharmacy', 560, 12, 'Other'),
  ];

  const cafe = createSampleReceipt('demo-hdfc-account');
  cafe.id = 'receipt-corner-cafe';
  cafe.date = dayOffset(2);
  const market = sampleBill('Green Basket Market', dayOffset(6), [
    { name: 'Seasonal vegetables', amount: 360, group: 'Food', isWasteful: false, wastefulReason: '' },
    { name: 'Rice and lentils', amount: 620, group: 'Food', isWasteful: false, wastefulReason: '' },
    { name: 'Milk and yogurt', amount: 310, group: 'Food', isWasteful: false, wastefulReason: '' },
    { name: 'Dish soap', amount: 180, group: 'Non-Food / Other', isWasteful: false, wastefulReason: '' },
    { name: 'Impulse chocolate multipack', amount: 270, group: 'Food', isWasteful: true, wastefulReason: 'An unplanned treat; compare it with your grocery budget.' },
  ]);
  const receipts = [cafe, market];
  transactions.push(
    transaction('demo-bill-01', cafe.merchant, cafe.total, 2, 'Food & Dining', true, 'This receipt includes premium cafe items flagged for review.'),
    transaction('demo-bill-02', market.merchant, market.total, 6, 'Groceries'),
  );
  return { accounts, transactions, receipts };
}
