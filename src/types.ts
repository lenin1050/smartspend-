export const CATEGORIES = [
  'Food & Dining',
  'Groceries',
  'Transport',
  'Shopping',
  'Bills & Utilities',
  'Entertainment',
  'Other',
] as const;

export type Category = (typeof CATEGORIES)[number];
export type TransactionSource = 'SMS' | 'Bill Scan' | 'Manual';
export type TransactionType = 'Debit' | 'Credit';

export interface Transaction {
  id: string;
  merchant: string;
  amount: number;
  date: string;
  type: TransactionType;
  category: Category;
  source: TransactionSource;
  isWasteful: boolean;
  wastefulReason: string;
  notes: string;
  externalId?: string;
}

export interface ReceiptItem {
  name: string;
  amount: number;
  group: 'Food' | 'Non-Food / Other';
  isWasteful: boolean;
  wastefulReason: string;
}

export interface ReceiptBill {
  id: string;
  merchant: string;
  date: string;
  items: ReceiptItem[];
  foodSubtotal: number;
  nonFoodSubtotal: number;
  total: number;
  source: 'Bill Scan';
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  createdAt: string;
}

export interface ParsedSms {
  merchant: string;
  amount: number;
  date: string;
  type: TransactionType;
  category: Category;
  isWasteful: boolean;
  wastefulReason: string;
}

export interface AppData {
  transactions: Transaction[];
  receipts: ReceiptBill[];
  chatHistory: ChatMessage[];
}
