import {
  Account,
  AccountGroup,
  AccountTransfer,
  AppData,
  BudgetCap,
  ChatMessage,
  CustomCategory,
  DEFAULT_ACCOUNT_ID,
  MerchantCategoryRule,
  OfflineLearningWeights,
  LearnedHintWeights,
  ReceiptBill,
  RecurrenceCadence,
  RecurringBill,
  SavingsGoal,
  Transaction,
  TransactionSource,
  TransactionType,
  ThemeMode,
} from '../types';

const ACCOUNT_GROUPS: AccountGroup[] = ['Cash', 'Bank Accounts', 'Cards', 'UPI / Wallets'];
const TRANSACTION_SOURCES: TransactionSource[] = ['SMS', 'Bill Scan', 'Manual'];
const TRANSACTION_TYPES: TransactionType[] = ['Debit', 'Credit'];

export function createEmptyAppData(): AppData {
  return {
    transactions: [],
    receipts: [],
    chatHistory: [],
    accounts: [{
      id: DEFAULT_ACCOUNT_ID,
      name: 'Cash',
      group: 'Cash',
      openingBalance: 0,
      balancePayable: 0,
      creditLimit: 0,
      institution: '',
      accountHint: '',
      icon: 'cash',
      color: '#A8D76A',
      isDefault: true,
    }],
    transfers: [],
    budgets: [],
    savingsGoals: [],
    customCategories: [],
    customTags: [],
    merchantRules: [],
    recurringBills: [],
    offlineLearning: {
      merchantTokens: {},
      merchantOverrides: {},
      timeBuckets: {},
      amountBuckets: {},
    },
    settings: {
      defaultAccountId: DEFAULT_ACCOUNT_ID,
      dailyReminderEnabled: false,
      notificationsEnabled: false,
      dailyReminderTime: '21:00',
      monthlyReminderNotificationMonth: '',
      budgetWarningNotificationKeys: [],
      passcodeEnabled: false,
      passcodeSalt: '',
      passcodeHash: '',
      themeMode: 'light',
      monthlyReportEmail: '',
      monthlyReportSentMonth: '',
      monthlyReportReminderDismissedMonth: '',
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function finiteAmount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
}

function nonEmpty(value: unknown, fallback = ''): string {
  return typeof value === 'string' && value.trim() ? value.trim() : fallback;
}

function normalizeLearnedWeightTable(value: unknown): OfflineLearningWeights[keyof OfflineLearningWeights] {
  if (!isRecord(value)) return {};
  const entries = Object.entries(value).slice(-160);
  return Object.fromEntries(entries.flatMap(([key, rawWeights]) => {
    if (!isRecord(rawWeights)) return [];
    const normalizeWeights = (raw: unknown): Record<string, number> => {
      if (!isRecord(raw)) return {};
      return Object.fromEntries(Object.entries(raw)
        .filter((entry): entry is [string, number] => typeof entry[1] === 'number' && Number.isFinite(entry[1]) && entry[1] > 0)
        .slice(-12)
        .map(([name, weight]) => [name.slice(0, 80), Math.min(20, weight)]));
    };
    const weights: LearnedHintWeights = {
      categories: normalizeWeights(rawWeights.categories),
      accounts: normalizeWeights(rawWeights.accounts),
    };
    return Object.keys(weights.categories).length || Object.keys(weights.accounts).length
      ? [[key.slice(0, 100), weights]]
      : [];
  }));
}

function normalizeAccount(value: unknown): Account | null {
  if (!isRecord(value) || typeof value.id !== 'string' || typeof value.name !== 'string') return null;
  const group = ACCOUNT_GROUPS.includes(value.group as AccountGroup) ? value.group as AccountGroup : 'Cash';
  return {
    id: value.id,
    name: value.name.trim() || 'Account',
    group,
    openingBalance: finiteAmount(value.openingBalance),
    balancePayable: finiteAmount(value.balancePayable),
    creditLimit: finiteAmount(value.creditLimit),
    institution: nonEmpty(value.institution),
    accountHint: nonEmpty(value.accountHint),
    icon: nonEmpty(value.icon, group === 'Cards' ? 'credit-card-outline' : 'wallet-outline'),
    color: nonEmpty(value.color, '#A8D76A'),
    isDefault: value.isDefault === true,
  };
}

function normalizeTransaction(value: unknown, fallbackAccountId: string): Transaction | null {
  if (!isRecord(value) || typeof value.id !== 'string' || typeof value.merchant !== 'string') return null;
  if (typeof value.date !== 'string' || !Number.isFinite(Number(value.amount)) || Number(value.amount) <= 0) return null;
  const source = TRANSACTION_SOURCES.includes(value.source as TransactionSource)
    ? value.source as TransactionSource
    : 'Manual';
  return {
    id: value.id,
    merchant: value.merchant.trim() || 'Transaction',
    amount: Number(value.amount),
    date: value.date.slice(0, 10),
    type: TRANSACTION_TYPES.includes(value.type as TransactionType) ? value.type as TransactionType : 'Debit',
    category: nonEmpty(value.category, 'Other'),
    source,
    accountId: nonEmpty(value.accountId, fallbackAccountId),
    tags: Array.isArray(value.tags) ? value.tags.filter((tag): tag is string => typeof tag === 'string' && Boolean(tag.trim())) : [],
    isWasteful: value.isWasteful === true,
    wastefulReason: nonEmpty(value.wastefulReason),
    notes: nonEmpty(value.notes),
    ...(typeof value.externalId === 'string' ? { externalId: value.externalId } : {}),
    ...(value.isStarred === true ? { isStarred: true } : {}),
    ...(value.isRecurring === true ? { isRecurring: true } : {}),
    ...(typeof value.recurringBillId === 'string' ? { recurringBillId: value.recurringBillId } : {}),
  };
}

function normalizeReceipt(value: unknown, fallbackAccountId: string): ReceiptBill | null {
  if (!isRecord(value) || typeof value.id !== 'string' || typeof value.merchant !== 'string' || !Array.isArray(value.items)) return null;
  const items = value.items.filter(isRecord).flatMap((item) => {
    if (typeof item.name !== 'string' || typeof item.amount !== 'number' || !Number.isFinite(item.amount)) return [];
    return [{
      name: item.name,
      amount: item.amount,
      group: item.group === 'Food' ? 'Food' as const : 'Non-Food / Other' as const,
      isWasteful: item.isWasteful === true,
      wastefulReason: nonEmpty(item.wastefulReason),
    }];
  });
  const foodSubtotal = items.filter((item) => item.group === 'Food').reduce((sum, item) => sum + item.amount, 0);
  const nonFoodSubtotal = items.filter((item) => item.group !== 'Food').reduce((sum, item) => sum + item.amount, 0);
  return {
    id: value.id,
    merchant: value.merchant,
    date: nonEmpty(value.date, new Date().toISOString().slice(0, 10)),
    accountId: nonEmpty(value.accountId, fallbackAccountId),
    items,
    foodSubtotal: typeof value.foodSubtotal === 'number' ? value.foodSubtotal : foodSubtotal,
    nonFoodSubtotal: typeof value.nonFoodSubtotal === 'number' ? value.nonFoodSubtotal : nonFoodSubtotal,
    total: finiteAmount(value.total),
    source: 'Bill Scan',
    ...(typeof value.confidence === 'number' && Number.isFinite(value.confidence)
      ? { confidence: Math.max(0, Math.min(1, value.confidence)) }
      : {}),
    ...(Array.isArray(value.confidenceReasons)
      ? { confidenceReasons: value.confidenceReasons.filter((reason): reason is string => typeof reason === 'string').slice(0, 8) }
      : {}),
  };
}

function normalizeTransfer(value: unknown, accountIds: Set<string>): AccountTransfer | null {
  if (!isRecord(value) || typeof value.id !== 'string' || typeof value.date !== 'string') return null;
  if (
    typeof value.fromAccountId !== 'string'
    || typeof value.toAccountId !== 'string'
    || value.fromAccountId === value.toAccountId
    || !accountIds.has(value.fromAccountId)
    || !accountIds.has(value.toAccountId)
    || typeof value.amount !== 'number'
    || !Number.isFinite(value.amount)
    || value.amount <= 0
  ) return null;
  return {
    id: value.id,
    fromAccountId: value.fromAccountId,
    toAccountId: value.toAccountId,
    amount: value.amount,
    date: value.date.slice(0, 10),
    notes: nonEmpty(value.notes),
  };
}

function normalizeBudget(value: unknown): BudgetCap | null {
  if (!isRecord(value) || typeof value.id !== 'string' || typeof value.month !== 'string' || !/^\d{4}-\d{2}$/.test(value.month)) return null;
  if (typeof value.amount !== 'number' || !Number.isFinite(value.amount) || value.amount <= 0) return null;
  return {
    id: value.id,
    month: value.month,
    category: typeof value.category === 'string' && value.category ? value.category : null,
    amount: value.amount,
  };
}

function normalizeSavingsGoal(value: unknown): SavingsGoal | null {
  if (!isRecord(value) || typeof value.id !== 'string' || typeof value.title !== 'string') return null;
  if (typeof value.targetAmount !== 'number' || !Number.isFinite(value.targetAmount) || value.targetAmount <= 0) return null;
  const savedAmount = value.savedAmount === undefined ? 0 : value.savedAmount;
  if (typeof savedAmount !== 'number' || !Number.isFinite(savedAmount) || savedAmount < 0) return null;
  return {
    id: value.id,
    title: value.title.trim(),
    targetAmount: value.targetAmount,
    savedAmount,
    createdAt: nonEmpty(value.createdAt, new Date().toISOString()),
  };
}

function normalizeCustomCategory(value: unknown): CustomCategory | null {
  if (!isRecord(value) || typeof value.id !== 'string' || typeof value.name !== 'string') return null;
  if (value.type !== 'Income' && value.type !== 'Expense') return null;
  return {
    id: value.id,
    name: value.name.trim(),
    type: value.type,
    icon: nonEmpty(value.icon, 'tag-outline'),
    color: nonEmpty(value.color, '#88B850'),
  };
}

function normalizeRecurringBill(value: unknown, accountIds: Set<string>, fallbackAccountId: string): RecurringBill | null {
  if (!isRecord(value) || typeof value.id !== 'string' || typeof value.title !== 'string') return null;
  if (typeof value.amount !== 'number' || !Number.isFinite(value.amount) || value.amount <= 0) return null;
  return {
    id: value.id,
    title: value.title.trim(),
    amount: value.amount,
    category: nonEmpty(value.category, 'Bills & Utilities'),
    accountId: typeof value.accountId === 'string' && accountIds.has(value.accountId) ? value.accountId : fallbackAccountId,
    cadence: value.cadence === 'Weekly' ? 'Weekly' : 'Monthly',
    nextDueDate: nonEmpty(value.nextDueDate, new Date().toISOString().slice(0, 10)),
    tags: Array.isArray(value.tags) ? value.tags.filter((tag): tag is string => typeof tag === 'string') : [],
    isActive: value.isActive !== false,
  };
}

function normalizeChatMessage(value: unknown): ChatMessage | null {
  if (!isRecord(value) || typeof value.id !== 'string' || typeof value.text !== 'string') return null;
  if (value.role !== 'user' && value.role !== 'assistant') return null;
  return {
    id: value.id,
    role: value.role,
    text: value.text,
    createdAt: nonEmpty(value.createdAt, new Date().toISOString()),
  };
}

export function normalizeAppData(value: unknown): AppData {
  const source = isRecord(value) ? value : {};
  const rawSettings = isRecord(source.settings) ? source.settings : {};
  const accounts = Array.isArray(source.accounts)
    ? source.accounts.map(normalizeAccount).filter((account): account is Account => account !== null)
    : [];
  if (!accounts.length) accounts.push(...createEmptyAppData().accounts);

  const accountIds = new Set(accounts.map((account) => account.id));
  const storedDefault = typeof rawSettings.defaultAccountId === 'string' ? rawSettings.defaultAccountId : '';
  const defaultAccountId = accountIds.has(storedDefault)
    ? storedDefault
    : accounts.find((account) => account.isDefault)?.id ?? accounts[0].id;
  const normalizedAccounts = accounts.map((account) => ({ ...account, isDefault: account.id === defaultAccountId }));

  const customCategories = Array.isArray(source.customCategories)
    ? source.customCategories.map(normalizeCustomCategory).filter((category): category is CustomCategory => category !== null && Boolean(category.name))
    : [];
  const themeMode: ThemeMode = rawSettings.themeMode === 'dark' ? 'dark' : 'light';
  const settings = {
    defaultAccountId,
    dailyReminderEnabled: rawSettings.dailyReminderEnabled === true,
    notificationsEnabled: rawSettings.notificationsEnabled === true,
    dailyReminderTime: typeof rawSettings.dailyReminderTime === 'string'
      && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(rawSettings.dailyReminderTime)
      ? rawSettings.dailyReminderTime
      : '21:00',
    monthlyReminderNotificationMonth: typeof rawSettings.monthlyReminderNotificationMonth === 'string'
      && /^\d{4}-\d{2}$/.test(rawSettings.monthlyReminderNotificationMonth)
      ? rawSettings.monthlyReminderNotificationMonth
      : '',
    budgetWarningNotificationKeys: Array.isArray(rawSettings.budgetWarningNotificationKeys)
      ? rawSettings.budgetWarningNotificationKeys.filter((item): item is string => typeof item === 'string' && /^\d{4}-\d{2}:.+$/.test(item)).slice(-100)
      : [],
    passcodeEnabled: rawSettings.passcodeEnabled === true
      && typeof rawSettings.passcodeSalt === 'string'
      && Boolean(rawSettings.passcodeSalt)
      && typeof rawSettings.passcodeHash === 'string'
      && Boolean(rawSettings.passcodeHash),
    passcodeSalt: nonEmpty(rawSettings.passcodeSalt),
    passcodeHash: nonEmpty(rawSettings.passcodeHash),
    themeMode,
    monthlyReportEmail: typeof rawSettings.monthlyReportEmail === 'string' ? rawSettings.monthlyReportEmail.trim() : '',
    monthlyReportSentMonth: typeof rawSettings.monthlyReportSentMonth === 'string' && /^\d{4}-\d{2}$/.test(rawSettings.monthlyReportSentMonth)
      ? rawSettings.monthlyReportSentMonth
      : '',
    monthlyReportReminderDismissedMonth: typeof rawSettings.monthlyReportReminderDismissedMonth === 'string' && /^\d{4}-\d{2}$/.test(rawSettings.monthlyReportReminderDismissedMonth)
      ? rawSettings.monthlyReportReminderDismissedMonth
      : '',
  };

  return {
    transactions: Array.isArray(source.transactions)
      ? source.transactions
        .map((transaction) => normalizeTransaction(transaction, defaultAccountId))
        .filter((transaction): transaction is Transaction => transaction !== null)
        .map((transaction) => ({
          ...transaction,
          accountId: accountIds.has(transaction.accountId) ? transaction.accountId : defaultAccountId,
        }))
      : [],
    receipts: Array.isArray(source.receipts)
      ? source.receipts
        .map((receipt) => normalizeReceipt(receipt, defaultAccountId))
        .filter((receipt): receipt is ReceiptBill => receipt !== null)
        .map((receipt) => ({
          ...receipt,
          accountId: accountIds.has(receipt.accountId) ? receipt.accountId : defaultAccountId,
        }))
      : [],
    chatHistory: Array.isArray(source.chatHistory)
      ? source.chatHistory.map(normalizeChatMessage).filter((message): message is ChatMessage => message !== null)
      : [],
    accounts: normalizedAccounts,
    transfers: Array.isArray(source.transfers)
      ? source.transfers.map((transfer) => normalizeTransfer(transfer, accountIds)).filter((transfer): transfer is AccountTransfer => transfer !== null)
      : [],
    budgets: Array.isArray(source.budgets)
      ? source.budgets.map(normalizeBudget).filter((budget): budget is BudgetCap => budget !== null)
      : [],
    savingsGoals: Array.isArray(source.savingsGoals)
      ? source.savingsGoals.map(normalizeSavingsGoal).filter((goal): goal is SavingsGoal => goal !== null && Boolean(goal.title))
      : [],
    customCategories,
    customTags: Array.isArray(source.customTags)
      ? [...new Set(source.customTags.filter((tag): tag is string => typeof tag === 'string' && Boolean(tag.trim())).map((tag) => tag.trim()))]
      : [],
    merchantRules: Array.isArray(source.merchantRules)
      ? source.merchantRules.filter(isRecord).flatMap((rule) => (
        typeof rule.id === 'string' && typeof rule.merchant === 'string' && typeof rule.category === 'string'
          ? [{ id: rule.id, merchant: rule.merchant.trim(), category: rule.category }]
          : []
      ))
      : [],
    recurringBills: Array.isArray(source.recurringBills)
      ? source.recurringBills
        .map((bill) => normalizeRecurringBill(bill, accountIds, defaultAccountId))
        .filter((bill): bill is RecurringBill => bill !== null)
      : [],
    offlineLearning: {
      merchantTokens: normalizeLearnedWeightTable(isRecord(source.offlineLearning) ? source.offlineLearning.merchantTokens : undefined),
      merchantOverrides: normalizeLearnedWeightTable(isRecord(source.offlineLearning) ? source.offlineLearning.merchantOverrides : undefined),
      timeBuckets: normalizeLearnedWeightTable(isRecord(source.offlineLearning) ? source.offlineLearning.timeBuckets : undefined),
      amountBuckets: normalizeLearnedWeightTable(isRecord(source.offlineLearning) ? source.offlineLearning.amountBuckets : undefined),
    },
    settings,
  };
}

export function getDefaultAccountId(data: AppData): string {
  return data.accounts.find((account) => account.id === data.settings.defaultAccountId)?.id
    ?? data.accounts.find((account) => account.isDefault)?.id
    ?? data.accounts[0]?.id
    ?? DEFAULT_ACCOUNT_ID;
}

export function getAccountBalance(account: Account, data: AppData): number {
  const isCard = account.group === 'Cards';
  let balance = isCard ? account.balancePayable : account.openingBalance;

  for (const transaction of data.transactions) {
    if (transaction.accountId !== account.id) continue;
    if (isCard) balance += transaction.type === 'Debit' ? transaction.amount : -transaction.amount;
    else balance += transaction.type === 'Credit' ? transaction.amount : -transaction.amount;
  }
  for (const transfer of data.transfers) {
    if (transfer.fromAccountId === account.id) balance -= transfer.amount;
    if (transfer.toAccountId === account.id) balance += isCard ? -transfer.amount : transfer.amount;
  }
  return balance;
}

export function getNetWorth(data: AppData): { assets: number; liabilities: number; netWorth: number } {
  let assets = 0;
  let liabilities = 0;
  for (const account of data.accounts) {
    const balance = getAccountBalance(account, data);
    if (account.group === 'Cards') {
      if (balance >= 0) liabilities += balance;
      else assets += Math.abs(balance);
    } else if (balance >= 0) {
      assets += balance;
    } else {
      liabilities += Math.abs(balance);
    }
  }
  return { assets, liabilities, netWorth: assets - liabilities };
}

export function accountForSms(data: AppData, message: string): string {
  const normalizedMessage = message.toLowerCase();
  const hintedAccount = data.accounts.find((account) => {
    const hint = account.accountHint.replace(/\D/g, '');
    const institution = account.institution.trim().toLowerCase();
    const accountName = account.name.trim().toLowerCase();
    return (hint.length >= 4 && normalizedMessage.includes(hint))
      || (institution.length >= 3 && normalizedMessage.includes(institution))
      || (account.group !== 'Cash' && accountName.length >= 3 && normalizedMessage.includes(accountName));
  });
  return hintedAccount?.id ?? getDefaultAccountId(data);
}

export function findDuplicateTransaction(transactions: Transaction[], candidate: Transaction): Transaction | undefined {
  const merchant = candidate.merchant.trim().toLowerCase().replace(/\s+/g, ' ');
  const cents = Math.round(candidate.amount * 100);
  return transactions.find((transaction) => (
    transaction.date.slice(0, 10) === candidate.date.slice(0, 10)
    && transaction.accountId === candidate.accountId
    && Math.round(transaction.amount * 100) === cents
    && transaction.merchant.trim().toLowerCase().replace(/\s+/g, ' ') === merchant
    && transaction.type === candidate.type
  ));
}

export function categoryFromMerchantRules(text: string, rules: MerchantCategoryRule[]): string | null {
  const normalizedText = text.toLowerCase();
  const match = [...rules]
    .filter((rule) => rule.merchant.trim() && normalizedText.includes(rule.merchant.trim().toLowerCase()))
    .sort((left, right) => right.merchant.length - left.merchant.length)[0];
  return match?.category ?? null;
}

export function addMonths(date: string, months: number): string {
  const current = new Date(`${date.slice(0, 10)}T12:00:00`);
  const targetDay = current.getDate();
  current.setDate(1);
  current.setMonth(current.getMonth() + months);
  const lastDay = new Date(current.getFullYear(), current.getMonth() + 1, 0).getDate();
  current.setDate(Math.min(targetDay, lastDay));
  return `${current.getFullYear()}-${String(current.getMonth() + 1).padStart(2, '0')}-${String(current.getDate()).padStart(2, '0')}`;
}

export function nextRecurringDate(date: string, cadence: RecurrenceCadence): string {
  if (cadence === 'Weekly') {
    const next = new Date(`${date.slice(0, 10)}T12:00:00`);
    next.setDate(next.getDate() + 7);
    return `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, '0')}-${String(next.getDate()).padStart(2, '0')}`;
  }
  return addMonths(date, 1);
}
