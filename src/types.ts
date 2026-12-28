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
export const INCOME_CATEGORIES = ['Salary', 'Freelance', 'Investment', 'Refund', 'Other Income'] as const;
export type IncomeCategory = (typeof INCOME_CATEGORIES)[number];
export type CategoryKind = 'Income' | 'Expense';
export type TransactionSource = 'SMS' | 'Bill Scan' | 'Manual';
export type TransactionType = 'Debit' | 'Credit';
export type AccountGroup = 'Cash' | 'Bank Accounts' | 'Cards' | 'UPI / Wallets';
export type RecurrenceCadence = 'Weekly' | 'Monthly';
export type ThemeMode = 'light' | 'dark';

export const DEFAULT_ACCOUNT_ID = 'account-cash-default';

export interface Account {
  id: string;
  name: string;
  group: AccountGroup;
  openingBalance: number;
  balancePayable: number;
  creditLimit: number;
  institution: string;
  accountHint: string;
  icon: string;
  color: string;
  isDefault: boolean;
}

export interface AccountTransfer {
  id: string;
  fromAccountId: string;
  toAccountId: string;
  amount: number;
  date: string;
  notes: string;
}

export interface Transaction {
  id: string;
  merchant: string;
  amount: number;
  date: string;
  type: TransactionType;
  category: string;
  source: TransactionSource;
  accountId: string;
  tags: string[];
  isWasteful: boolean;
  wastefulReason: string;
  notes: string;
  externalId?: string;
  isStarred?: boolean;
  isRecurring?: boolean;
  recurringBillId?: string;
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
  accountId: string;
  items: ReceiptItem[];
  foodSubtotal: number;
  nonFoodSubtotal: number;
  total: number;
  source: 'Bill Scan';
  confidence?: number;
  confidenceReasons?: string[];
}

export interface OfflineParsedTransactionSuggestion {
  transaction: Transaction;
  confidence: number;
  reasons: string[];
}

export interface CustomCategory {
  id: string;
  name: string;
  type: CategoryKind;
  icon: string;
  color: string;
}

export interface BudgetCap {
  id: string;
  month: string;
  category: string | null;
  amount: number;
}

export interface SavingsGoal {
  id: string;
  title: string;
  targetAmount: number;
  savedAmount: number;
  createdAt: string;
}

export interface RecurringBill {
  id: string;
  title: string;
  amount: number;
  category: string;
  accountId: string;
  cadence: RecurrenceCadence;
  nextDueDate: string;
  tags: string[];
  isActive: boolean;
}

export interface MerchantCategoryRule {
  id: string;
  merchant: string;
  category: string;
}

export interface LearnedHintWeights {
  categories: Record<string, number>;
  accounts: Record<string, number>;
}

export interface OfflineLearningWeights {
  merchantTokens: Record<string, LearnedHintWeights>;
  merchantOverrides: Record<string, LearnedHintWeights>;
  timeBuckets: Record<string, LearnedHintWeights>;
  amountBuckets: Record<string, LearnedHintWeights>;
}

export interface AppSettings {
  defaultAccountId: string;
  dailyReminderEnabled: boolean;
  notificationsEnabled: boolean;
  dailyReminderTime: string;
  monthlyReminderNotificationMonth: string;
  budgetWarningNotificationKeys: string[];
  passcodeEnabled: boolean;
  passcodeSalt: string;
  passcodeHash: string;
  themeMode: ThemeMode;
  monthlyReportEmail: string;
  monthlyReportSentMonth: string;
  monthlyReportReminderDismissedMonth: string;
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
  category: string;
  isWasteful: boolean;
  wastefulReason: string;
  confidence?: number;
  reasons?: string[];
}

export interface AppData {
  transactions: Transaction[];
  receipts: ReceiptBill[];
  chatHistory: ChatMessage[];
  accounts: Account[];
  transfers: AccountTransfer[];
  budgets: BudgetCap[];
  savingsGoals: SavingsGoal[];
  customCategories: CustomCategory[];
  customTags: string[];
  merchantRules: MerchantCategoryRule[];
  recurringBills: RecurringBill[];
  offlineLearning: OfflineLearningWeights;
  settings: AppSettings;
}
