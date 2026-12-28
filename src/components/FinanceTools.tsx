import { MaterialCommunityIcons } from '@expo/vector-icons';
import * as Crypto from 'expo-crypto';
import * as DocumentPicker from 'expo-document-picker';
import * as MailComposer from 'expo-mail-composer';
import * as Sharing from 'expo-sharing';
import React, { useMemo, useState } from 'react';
import { Linking, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View } from 'react-native';
import Svg, { Circle } from 'react-native-svg';
import { useAppData } from '../context/AppDataContext';
import {
  addMonths,
  categoryFromMerchantRules,
  createEmptyAppData,
  findDuplicateTransaction,
  getAccountBalance,
  getDefaultAccountId,
  getNetWorth,
  nextRecurringDate,
  normalizeAppData,
} from '../services/financeData';
import { formatInr } from '../services/offlineFinanceService';
import { scoreRecentDuplicate } from '../services/duplicateEntry';
import { parseTransactionTags, splitTransactionAmounts } from '../services/transactionEntries';
import { getSmartFinancialInsights } from '../services/smartInsights';
import { buildMonthlyExpenseReport, getPreviousMonth, monthlyExpenseReportToCsv } from '../services/monthlyReport';
import { requestLocalNotificationPermission } from '../services/localNotifications';
import {
  AUTO_FILL_CONFIDENCE,
  createEmptyOfflineLearningWeights,
  getOfflineActionableInsights,
  getOfflineTransactionSuggestions,
  getPreferredFundingAccount,
  offlineInsightSummaryLines,
  recordOfflineLearningForTransactions,
  SUGGESTION_CONFIDENCE,
} from '../services/offlineMlEngine';
import { useTheme } from '../theme/ThemeProvider';
import type { ThemePalette } from '../theme/palette';
import {
  Account,
  AccountGroup,
  AppData,
  BudgetCap,
  CategoryKind,
  CustomCategory,
  INCOME_CATEGORIES,
  RecurringBill,
  Transaction,
  TransactionType,
  CATEGORIES,
} from '../types';

export type FinanceToolScreen = 'more' | 'accounts' | 'transactions' | 'stats' | 'budgets' | 'settings';
export type FinanceToolTarget = Exclude<FinanceToolScreen, 'more'>;

const GROUPS: AccountGroup[] = ['Cash', 'Bank Accounts', 'Cards', 'UPI / Wallets'];
const CHART_COLORS = ['#DC2626', '#EF4444', '#E4A747', '#5D7EBC', '#BA6C8A', '#619B9E', '#9477B5', '#C97943'];
const CATEGORY_ICONS = ['tag-outline', 'heart-outline', 'briefcase-outline', 'home-outline', 'school-outline', 'medical-bag', 'airplane', 'shopping-outline'];
const TODAY_DATE = new Date();
const TODAY = `${TODAY_DATE.getFullYear()}-${String(TODAY_DATE.getMonth() + 1).padStart(2, '0')}-${String(TODAY_DATE.getDate()).padStart(2, '0')}`;
const MONTH = TODAY.slice(0, 7);

function makeId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function money(value: string): number {
  return Number(value.replace(/,/g, '').trim());
}

function monthLabel(value: string): string {
  const [year, month] = value.split('-').map(Number);
  return new Date(year, month - 1, 1).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });
}

function validDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T12:00:00`);
  return !Number.isNaN(date.getTime())
    && date.getFullYear() === Number(value.slice(0, 4))
    && date.getMonth() === Number(value.slice(5, 7)) - 1
    && date.getDate() === Number(value.slice(8, 10));
}

function csvCell(value: string | number): string {
  return `"${String(value).replace(/"/g, '""')}"`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function FinanceTools({
  screen,
  onNavigate,
  onLoadDemo,
  onClearAll,
}: {
  screen: FinanceToolScreen;
  onNavigate: (target: FinanceToolTarget) => void;
  onLoadDemo: () => void;
  onClearAll: () => void;
}): React.JSX.Element {
  const { mode, colors, setMode } = useTheme();
  const { width } = useWindowDimensions();
  const stackReportRecipient = width < 380;
  const styles = useFinanceStyles(colors);
  const { data, updateData, lockApp, notificationMessage } = useAppData();
  const [notice, setNotice] = useState('');
  const [accountName, setAccountName] = useState('');
  const [accountGroup, setAccountGroup] = useState<AccountGroup>('Bank Accounts');
  const [accountBalance, setAccountBalance] = useState('');
  const [cardPayable, setCardPayable] = useState('');
  const [creditLimit, setCreditLimit] = useState('');
  const [institution, setInstitution] = useState('');
  const [accountHint, setAccountHint] = useState('');
  const [editingAccountId, setEditingAccountId] = useState('');
  const [showAccountForm, setShowAccountForm] = useState(false);
  const [showAccountTransfer, setShowAccountTransfer] = useState(false);
  const [showSavingsGoals, setShowSavingsGoals] = useState(false);
  const [fromAccountSelection, setFromAccountSelection] = useState('');
  const [toAccountId, setToAccountId] = useState('');
  const [transferAmount, setTransferAmount] = useState('');
  const [transferDate, setTransferDate] = useState(TODAY);
  const [transferNotes, setTransferNotes] = useState('');
  const [goalTitle, setGoalTitle] = useState('');
  const [goalTargetAmount, setGoalTargetAmount] = useState('');
  const [goalInitialSavedAmount, setGoalInitialSavedAmount] = useState('');
  const [goalContributions, setGoalContributions] = useState<Record<string, string>>({});
  const [viewMode, setViewMode] = useState<'Daily' | 'Calendar' | 'Monthly'>('Daily');
  const [selectedDate, setSelectedDate] = useState(TODAY);
  const [selectedMonth, setSelectedMonth] = useState(MONTH);
  const [reportMonth, setReportMonth] = useState(getPreviousMonth(MONTH));
  const [reportAttachCsv, setReportAttachCsv] = useState(false);
  const [reportNotice, setReportNotice] = useState('');
  const [showMonthlyReport, setShowMonthlyReport] = useState(false);
  const [showSmartInsights, setShowSmartInsights] = useState(false);
  const [statsType, setStatsType] = useState<'Income' | 'Expense'>('Expense');
  const [statsCategory, setStatsCategory] = useState('');
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('All');
  const [accountFilter, setAccountFilter] = useState('All');
  const [transactionTypeFilter, setTransactionTypeFilter] = useState<'All' | TransactionType>('All');
  const [transactionDateRange, setTransactionDateRange] = useState<'Today' | 'This Week' | 'This Month' | 'All'>('All');
  const [showTransactionFilters, setShowTransactionFilters] = useState(false);
  const [showQuickEntry, setShowQuickEntry] = useState(false);
  const [quickTitle, setQuickTitle] = useState('');
  const [quickAmount, setQuickAmount] = useState('');
  const [quickType, setQuickType] = useState<TransactionType>('Debit');
  const [quickTags, setQuickTags] = useState<string[]>([]);
  const [quickTagDraft, setQuickTagDraft] = useState('');
  const [showQuickTags, setShowQuickTags] = useState(false);
  const [quickSplitEnabled, setQuickSplitEnabled] = useState(false);
  const [quickSplits, setQuickSplits] = useState<{ id: string; category: string; amount: string }[]>([]);
  const [quickCategory, setQuickCategory] = useState<string>(CATEGORIES[0]);
  const [quickCategoryExplicit, setQuickCategoryExplicit] = useState(false);
  const [quickAccountSelection, setQuickAccountSelection] = useState('');
  const [quickAccountExplicit, setQuickAccountExplicit] = useState(false);
  const [pendingDuplicate, setPendingDuplicate] = useState<{ transactions: Transaction[]; reason: string } | null>(null);
  const [budgetCategory, setBudgetCategory] = useState('All categories');
  const [budgetAmount, setBudgetAmount] = useState('');
  const [categoryName, setCategoryName] = useState('');
  const [categoryKind, setCategoryKind] = useState<CategoryKind>('Expense');
  const [categoryIcon, setCategoryIcon] = useState('tag-outline');
  const [categoryColor, setCategoryColor] = useState(CHART_COLORS[1]);
  const [editingCategoryId, setEditingCategoryId] = useState('');
  const [tagDraft, setTagDraft] = useState('');
  const [ruleMerchant, setRuleMerchant] = useState('');
  const [ruleCategory, setRuleCategory] = useState<string>(CATEGORIES[0]);
  const [recurringTitle, setRecurringTitle] = useState('');
  const [recurringAmount, setRecurringAmount] = useState('');
  const [recurringCadence, setRecurringCadence] = useState<'Weekly' | 'Monthly'>('Monthly');
  const [recurringCategory, setRecurringCategory] = useState('Bills & Utilities');
  const [recurringAccountSelection, setRecurringAccountSelection] = useState('');
  const [recurringTags, setRecurringTags] = useState<string[]>([]);
  const [passcodeDraft, setPasscodeDraft] = useState('');
  const [passcodeConfirm, setPasscodeConfirm] = useState('');
  const [resetArmed, setResetArmed] = useState(false);
  const [reminderTimeDraft, setReminderTimeDraft] = useState(data.settings.dailyReminderTime);

  const categories = useMemo(
    () => [...CATEGORIES, ...data.customCategories.filter((item) => item.type === 'Expense').map((item) => item.name)],
    [data.customCategories],
  );
  const allCategories = useMemo(
    () => [...categories, ...INCOME_CATEGORIES, ...data.customCategories.filter((item) => item.type === 'Income').map((item) => item.name)],
    [categories, data.customCategories],
  );
  const quickCategories = useMemo(
    () => quickType === 'Debit'
      ? categories
      : [...INCOME_CATEGORIES, ...data.customCategories.filter((item) => item.type === 'Income').map((item) => item.name)],
    [categories, data.customCategories, quickType],
  );
  const fromAccountId = data.accounts.some((account) => account.id === fromAccountSelection)
    ? fromAccountSelection
    : getDefaultAccountId(data);
  const quickAccount = data.accounts.some((account) => account.id === quickAccountSelection)
    ? quickAccountSelection
    : getDefaultAccountId(data);
  const quickMlHints = getOfflineTransactionSuggestions(
    quickTitle,
    data.accounts,
    data.offlineLearning,
    { amount: money(quickAmount) || undefined, hour: new Date(`${selectedDate}T12:00:00`).getHours() },
  );
  const effectiveQuickCategory = quickType === 'Debit'
    && !quickCategoryExplicit
    && quickMlHints.category.confidence >= AUTO_FILL_CONFIDENCE
    && quickCategories.includes(quickMlHints.category.value)
    ? quickMlHints.category.value
    : quickCategory;
  const effectiveQuickAccount = !quickAccountExplicit
    && quickMlHints.account.confidence >= AUTO_FILL_CONFIDENCE
    && data.accounts.some((account) => account.id === quickMlHints.account.value)
    ? quickMlHints.account.value
    : quickAccount;
  const preferredFundingAccount = getPreferredFundingAccount(data.accounts, data.transactions, data.offlineLearning);
  const recurringAccount = data.accounts.some((account) => account.id === recurringAccountSelection)
    ? recurringAccountSelection
    : getDefaultAccountId(data);
  const netWorth = useMemo(() => getNetWorth(data), [data]);
  const monthTransactions = useMemo(
    () => data.transactions.filter((transaction) => transaction.date.slice(0, 7) === selectedMonth),
    [data.transactions, selectedMonth],
  );
  const monthlyReport = useMemo(
    () => {
      const [year, month] = reportMonth.split('-').map(Number);
      const reportInsights = getOfflineActionableInsights(
        data.transactions,
        data.budgets,
        data.recurringBills,
        data.savingsGoals,
        new Date(year, month, 0),
      );
      return buildMonthlyExpenseReport(
        reportMonth,
        data.transactions,
        data.budgets,
        data.savingsGoals,
        offlineInsightSummaryLines(reportInsights),
      );
    },
    [reportMonth, data.transactions, data.budgets, data.recurringBills, data.savingsGoals],
  );
  const localActionableInsights = useMemo(
    () => getOfflineActionableInsights(data.transactions, data.budgets, data.recurringBills, data.savingsGoals),
    [data.transactions, data.budgets, data.recurringBills, data.savingsGoals],
  );

  function patchData(patch: Partial<AppData>): void {
    updateData((current) => ({ ...current, ...patch }));
  }

  function resetLearnedHints(): void {
    patchData({ offlineLearning: createEmptyOfflineLearningWeights() });
    setNotice('Learned hints reset on this device. Your transaction history is unchanged.');
  }

  async function toggleNotifications(): Promise<void> {
    if (data.settings.notificationsEnabled) {
      patchData({ settings: { ...data.settings, notificationsEnabled: false } });
      setNotice('Local notifications turned off.');
      return;
    }
    if (Platform.OS === 'web') {
      setNotice('Local notifications are available in the Android and iOS app, not Web preview.');
      return;
    }
    try {
      const granted = await requestLocalNotificationPermission();
      if (!granted) {
        setNotice('Notification permission was not granted. You can enable it later in device settings.');
        return;
      }
      patchData({ settings: { ...data.settings, notificationsEnabled: true } });
      setNotice('Local reminders enabled on this device.');
    } catch (error) {
      setNotice(`Could not request notification permission: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  function saveReminderTime(): void {
    if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(reminderTimeDraft)) {
      setReminderTimeDraft(data.settings.dailyReminderTime);
      setNotice('Enter a valid reminder time in 24-hour HH:mm format.');
      return;
    }
    patchData({ settings: { ...data.settings, dailyReminderTime: reminderTimeDraft } });
    setNotice('Reminder time saved on this device.');
  }

  function addOrEditAccount(): void {
    const name = accountName.trim();
    const balance = money(accountBalance || '0');
    const payable = money(cardPayable || '0');
    const limit = money(creditLimit || '0');
    if (!name || !Number.isFinite(balance) || balance < 0 || !Number.isFinite(payable) || payable < 0 || !Number.isFinite(limit) || limit < 0) {
      setNotice('Enter an account name and valid non-negative balance amounts.');
      return;
    }
    const id = editingAccountId || makeId('account');
    const account: Account = {
      id,
      name,
      group: accountGroup,
      openingBalance: accountGroup === 'Cards' ? 0 : balance,
      balancePayable: accountGroup === 'Cards' ? payable : 0,
      creditLimit: accountGroup === 'Cards' ? limit : 0,
      institution: institution.trim(),
      accountHint: accountHint.replace(/\D/g, '').slice(-6),
      icon: accountGroup === 'Cards' ? 'credit-card-outline' : accountGroup === 'Cash' ? 'cash' : 'bank-outline',
      color: CHART_COLORS[data.accounts.length % CHART_COLORS.length],
      isDefault: false,
    };
    updateData((current) => ({
      ...current,
      accounts: editingAccountId
        ? current.accounts.map((item) => item.id === id ? { ...item, ...account, isDefault: item.isDefault } : item)
        : [...current.accounts, account],
    }));
    setAccountName('');
    setAccountBalance('');
    setCardPayable('');
    setCreditLimit('');
    setInstitution('');
    setAccountHint('');
    setEditingAccountId('');
    setShowAccountForm(false);
    setNotice(editingAccountId ? 'Account updated.' : 'Account added.');
  }

  function editAccount(account: Account): void {
    setShowAccountForm(true);
    setEditingAccountId(account.id);
    setAccountName(account.name);
    setAccountGroup(account.group);
    setAccountBalance(String(account.openingBalance));
    setCardPayable(String(account.balancePayable));
    setCreditLimit(String(account.creditLimit));
    setInstitution(account.institution);
    setAccountHint(account.accountHint);
  }

  function makeDefaultAccount(accountId: string): void {
    patchData({
      accounts: data.accounts.map((account) => ({ ...account, isDefault: account.id === accountId })),
      settings: { ...data.settings, defaultAccountId: accountId },
    });
    setNotice('Default account updated.');
  }

  function transferBetweenAccounts(): void {
    const amount = money(transferAmount);
    if (!fromAccountId || !toAccountId || fromAccountId === toAccountId || !Number.isFinite(amount) || amount <= 0 || !validDate(transferDate)) {
      setNotice('Choose two different accounts and enter a valid amount and date.');
      return;
    }
    const source = data.accounts.find((account) => account.id === fromAccountId);
    const destination = data.accounts.find((account) => account.id === toAccountId);
    if (!source || !destination || source.group === 'Cards') {
      setNotice('A card cannot be used as the source of a transfer. Record card purchases as expenses.');
      return;
    }
    const available = getAccountBalance(source, data);
    if (available < amount) {
      setNotice(`Transfer exceeds the available balance in ${source.name} (${formatInr(Math.max(0, available))}).`);
      return;
    }
    patchData({
      transfers: [{
        id: makeId('transfer'),
        fromAccountId,
        toAccountId,
        amount,
        date: transferDate,
        notes: transferNotes.trim(),
      }, ...data.transfers],
    });
    setTransferAmount('');
    setTransferNotes('');
    setNotice('Transfer recorded between accounts.');
  }

  function createSavingsGoal(): void {
    const title = goalTitle.trim();
    const targetAmount = money(goalTargetAmount);
    const savedAmount = goalInitialSavedAmount.trim() ? money(goalInitialSavedAmount) : 0;
    if (!title || !Number.isFinite(targetAmount) || targetAmount <= 0 || !Number.isFinite(savedAmount) || savedAmount < 0) {
      setNotice('Enter a goal name, a target above ₹0, and a valid saved amount.');
      return;
    }
    if (data.savingsGoals.some((goal) => goal.title.toLowerCase() === title.toLowerCase())) {
      setNotice('A savings goal with this name already exists.');
      return;
    }
    patchData({
      savingsGoals: [{
        id: makeId('goal'),
        title,
        targetAmount,
        savedAmount,
        createdAt: new Date().toISOString(),
      }, ...data.savingsGoals],
    });
    setGoalTitle('');
    setGoalTargetAmount('');
    setGoalInitialSavedAmount('');
    setNotice('Savings goal created and saved on this device.');
  }

  function contributeToSavingsGoal(goalId: string, amount: number): void {
    if (!Number.isFinite(amount) || amount <= 0) {
      setNotice('Enter a contribution above ₹0.');
      return;
    }
    const goal = data.savingsGoals.find((item) => item.id === goalId);
    if (!goal) return;
    updateData((current) => ({
      ...current,
      savingsGoals: current.savingsGoals.map((item) => item.id === goalId
        ? { ...item, savedAmount: Math.round((item.savedAmount + amount) * 100) / 100 }
        : item),
    }));
    setGoalContributions((current) => ({ ...current, [goalId]: '' }));
    setNotice(`${formatInr(amount)} added to ${goal.title}. Account balances and spending totals are unchanged.`);
  }

  function createQuickTransaction(): void {
    const amount = money(quickAmount);
    const title = quickTitle.trim();
    if (!title || !Number.isFinite(amount) || amount <= 0 || !validDate(selectedDate)) {
      setNotice('Enter a title, an amount above ₹0, and a valid date.');
      return;
    }
    const splitAmounts = quickSplitEnabled && quickType === 'Debit'
      ? splitTransactionAmounts(amount, quickSplits)
      : null;
    if (quickSplitEnabled && quickType === 'Debit' && !splitAmounts) {
      setNotice('Split portions must each be above ₹0 and add up to the total amount.');
      return;
    }
    const matchedCategory = categoryFromMerchantRules(title, data.merchantRules) ?? effectiveQuickCategory;
    const tags = parseTransactionTags(quickTags, quickTagDraft);
    const common = {
      merchant: title,
      date: selectedDate,
      type: quickType,
      source: 'Manual' as const,
      accountId: effectiveQuickAccount || getDefaultAccountId(data),
      tags,
      isWasteful: false,
      wastefulReason: '',
      notes: '',
    };
    const transactions: Transaction[] = splitAmounts
      ? quickSplits.map((portion, index) => ({
        id: makeId('transaction'),
        ...common,
        amount: splitAmounts[index],
        category: portion.category,
      }))
      : [{
        id: makeId('transaction'),
        ...common,
        amount,
        category: matchedCategory,
      }];
    const accountNames = Object.fromEntries(data.accounts.map((account) => [account.id, account.name]));
    const duplicateMatch = transactions
      .map((transaction) => scoreRecentDuplicate(data.transactions, transaction, accountNames))
      .find((match) => match !== undefined);
    if (duplicateMatch) {
      setPendingDuplicate({ transactions, reason: duplicateMatch.reason });
      return;
    }
    for (const transaction of transactions) {
      if (findDuplicateTransaction(data.transactions, transaction)) {
        setNotice('A matching transaction already exists for this account, date, and amount.');
        return;
      }
    }
    patchData({
      transactions: [...transactions, ...data.transactions],
      customTags: [...new Set([...data.customTags, ...tags])],
      offlineLearning: recordOfflineLearningForTransactions(data.offlineLearning, transactions),
    });
    setQuickTitle('');
    setQuickAmount('');
    setQuickTags([]);
    setQuickCategoryExplicit(false);
    setQuickAccountExplicit(false);
    setQuickTagDraft('');
    setShowQuickTags(false);
    setQuickSplitEnabled(false);
    setQuickSplits([]);
    setShowQuickEntry(false);
    setNotice(`${transactions.length > 1 ? `Expense split into ${transactions.length} categories` : 'Transaction'} added.`);
  }

  function confirmDuplicateTransaction(): void {
    if (!pendingDuplicate) return;
    patchData({
      transactions: [...pendingDuplicate.transactions, ...data.transactions],
      customTags: [...new Set([...data.customTags, ...pendingDuplicate.transactions.flatMap((transaction) => transaction.tags)])],
      offlineLearning: recordOfflineLearningForTransactions(data.offlineLearning, pendingDuplicate.transactions),
    });
    const savedCount = pendingDuplicate.transactions.length;
    setPendingDuplicate(null);
    setQuickTitle('');
    setQuickAmount('');
    setQuickTags([]);
    setQuickCategoryExplicit(false);
    setQuickAccountExplicit(false);
    setQuickTagDraft('');
    setShowQuickTags(false);
    setQuickSplitEnabled(false);
    setQuickSplits([]);
    setShowQuickEntry(false);
    setNotice(`${savedCount > 1 ? `Split expense (${savedCount} portions) added` : 'Transaction added'} anyway.`);
  }

  function resetTransactionFilters(): void {
    setSearch('');
    setCategoryFilter('All');
    setAccountFilter('All');
    setTransactionTypeFilter('All');
    setTransactionDateRange('All');
  }

  function toggleTransactionFlag(transactionId: string, field: 'isStarred' | 'isRecurring'): void {
    updateData((current) => {
      const currentTransaction = current.transactions.find((transaction) => transaction.id === transactionId);
      if (!currentTransaction) return current;
      if (field === 'isStarred') {
        return {
          ...current,
          transactions: current.transactions.map((transaction) => transaction.id === transactionId
            ? { ...transaction, isStarred: !transaction.isStarred }
            : transaction),
        };
      }

      const enabled = !currentTransaction.isRecurring;
      if (!enabled) {
        return {
          ...current,
          transactions: current.transactions.map((transaction) => transaction.id === transactionId
            ? { ...transaction, isRecurring: false, recurringBillId: undefined }
            : transaction),
          recurringBills: current.recurringBills.filter((bill) => bill.id !== currentTransaction.recurringBillId),
        };
      }
      const bill: RecurringBill = {
        id: makeId('recurring'),
        title: currentTransaction.merchant,
        amount: currentTransaction.amount,
        category: currentTransaction.category,
        accountId: currentTransaction.accountId,
        cadence: 'Monthly',
        nextDueDate: nextRecurringDate(TODAY, 'Monthly'),
        tags: currentTransaction.tags,
        isActive: true,
      };
      return {
        ...current,
        transactions: current.transactions.map((transaction) => transaction.id === transactionId
          ? { ...transaction, isRecurring: true, recurringBillId: bill.id }
          : transaction),
        recurringBills: [bill, ...current.recurringBills],
      };
    });
  }

  function addBudget(): void {
    const amount = money(budgetAmount);
    if (!Number.isFinite(amount) || amount <= 0) {
      setNotice('Enter a budget cap greater than ₹0.');
      return;
    }
    const category = budgetCategory === 'All categories' ? null : budgetCategory;
    const existing = data.budgets.find((budget) => budget.month === selectedMonth && budget.category === category);
    const budget: BudgetCap = { id: existing?.id ?? makeId('budget'), month: selectedMonth, category, amount };
    patchData({ budgets: [...data.budgets.filter((item) => item.id !== budget.id), budget] });
    setBudgetAmount('');
    setNotice('Monthly budget cap saved.');
  }

  function saveCustomCategory(): void {
    const name = categoryName.trim();
    if (!name || allCategories.some((item) => item.toLowerCase() === name.toLowerCase() && !data.customCategories.some((category) => category.id === editingCategoryId && category.name === item))) {
      setNotice('Enter a unique category name.');
      return;
    }
    const current = data.customCategories.find((category) => category.id === editingCategoryId);
    const category: CustomCategory = {
      id: current?.id ?? makeId('category'),
      name,
      type: categoryKind,
      icon: categoryIcon,
      color: categoryColor,
    };
    updateData((currentData) => ({
      ...currentData,
      customCategories: [...currentData.customCategories.filter((item) => item.id !== category.id), category],
      transactions: current && current.name !== name
        ? currentData.transactions.map((transaction) => transaction.category === current.name ? { ...transaction, category: name } : transaction)
        : currentData.transactions,
      budgets: current && current.name !== name
        ? currentData.budgets.map((budget) => budget.category === current.name ? { ...budget, category: name } : budget)
        : currentData.budgets,
      merchantRules: current && current.name !== name
        ? currentData.merchantRules.map((rule) => rule.category === current.name ? { ...rule, category: name } : rule)
        : currentData.merchantRules,
      recurringBills: current && current.name !== name
        ? currentData.recurringBills.map((bill) => bill.category === current.name ? { ...bill, category: name } : bill)
        : currentData.recurringBills,
    }));
    setCategoryName('');
    setEditingCategoryId('');
    setCategoryIcon('tag-outline');
    setCategoryColor(CHART_COLORS[1]);
    setNotice('Custom category saved.');
  }

  function addTag(): void {
    const tag = tagDraft.trim().replace(/^#/, '');
    if (!tag) return;
    patchData({ customTags: [...new Set([...data.customTags, tag])] });
    setTagDraft('');
  }

  function addMerchantRule(): void {
    const merchant = ruleMerchant.trim();
    if (!merchant) {
      setNotice('Enter a merchant name or matching text.');
      return;
    }
    patchData({
      merchantRules: [{ id: makeId('merchant-rule'), merchant, category: ruleCategory }, ...data.merchantRules],
    });
    setRuleMerchant('');
    setNotice(`Future SMS and manual entries matching ${merchant} will use ${ruleCategory}.`);
  }

  function addRecurringBill(): void {
    const amount = money(recurringAmount);
    if (!recurringTitle.trim() || !Number.isFinite(amount) || amount <= 0) {
      setNotice('Enter a recurring bill title and a valid amount.');
      return;
    }
    const bill: RecurringBill = {
      id: makeId('recurring'),
      title: recurringTitle.trim(),
      amount,
      category: recurringCategory,
      accountId: recurringAccount || getDefaultAccountId(data),
      cadence: recurringCadence,
      nextDueDate: nextRecurringDate(TODAY, recurringCadence),
      tags: recurringTags,
      isActive: true,
    };
    patchData({ recurringBills: [bill, ...data.recurringBills] });
    setRecurringTitle('');
    setRecurringAmount('');
    setRecurringTags([]);
    setNotice('Recurring bill saved. Add it to the ledger when it is paid.');
  }

  function addRecurringToLedger(bill: RecurringBill): void {
    const transaction: Transaction = {
      id: makeId('transaction'),
      merchant: bill.title,
      amount: bill.amount,
      date: TODAY,
      type: 'Debit',
      category: bill.category,
      source: 'Manual',
      accountId: bill.accountId,
      tags: bill.tags,
      isWasteful: false,
      wastefulReason: '',
      notes: 'Added from recurring bill',
      isRecurring: true,
      recurringBillId: bill.id,
    };
    if (findDuplicateTransaction(data.transactions, transaction)) {
      setNotice(`${bill.title} is already in today's ledger.`);
      return;
    }
    updateData((current) => ({
      ...current,
      transactions: [transaction, ...current.transactions],
      offlineLearning: recordOfflineLearningForTransactions(current.offlineLearning, [transaction]),
      recurringBills: current.recurringBills.map((item) => item.id === bill.id
        ? { ...item, nextDueDate: nextRecurringDate(TODAY, item.cadence) }
        : item),
    }));
    setNotice(`${bill.title} added to today's ledger.`);
  }

  async function exportData(format: 'json' | 'csv'): Promise<void> {
    try {
      const content = format === 'json'
        ? JSON.stringify({ format: 'SmartSpendAI', version: 1, createdAt: new Date().toISOString(), data }, null, 2)
        : [
          ['Date', 'Merchant', 'Amount INR', 'Type', 'Category', 'Account', 'Source', 'Tags', 'Wasteful', 'Notes'].map(csvCell).join(','),
          ...data.transactions.map((transaction) => [
            transaction.date,
            transaction.merchant,
            transaction.amount,
            transaction.type,
            transaction.category,
            data.accounts.find((account) => account.id === transaction.accountId)?.name ?? 'Unknown',
            transaction.source,
            transaction.tags.join('; '),
            transaction.isWasteful ? 'Yes' : 'No',
            transaction.notes,
          ].map(csvCell).join(',')),
        ].join('\r\n');
      const fileName = `smartspendai-${TODAY}.${format}`;
      if (Platform.OS === 'web') {
        const blob = new Blob([content], { type: format === 'json' ? 'application/json' : 'text/csv;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = fileName;
        anchor.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      } else {
        const { File, Paths } = await import('expo-file-system');
        const file = new File(Paths.cache, fileName);
        file.create({ overwrite: true });
        await file.write(content);
        if (!await Sharing.isAvailableAsync()) throw new Error('The system share sheet is not available on this device.');
        await Sharing.shareAsync(file.uri, { mimeType: format === 'json' ? 'application/json' : 'text/csv' });
      }
      setNotice(`${format.toUpperCase()} export is ready.`);
    } catch (error) {
      setNotice(`Export failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async function importData(): Promise<void> {
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: ['application/json', 'text/json'],
        copyToCacheDirectory: true,
      });
      if (result.canceled) return;
      const asset = result.assets[0];
      let content: string;
      if (Platform.OS === 'web' && asset.file) {
        content = await asset.file.text();
      } else {
        const { File } = await import('expo-file-system');
        content = await new File(asset.uri).text();
      }
      const decoded: unknown = JSON.parse(content);
      if (!isRecord(decoded) || decoded.format !== 'SmartSpendAI' || decoded.version !== 1 || !isRecord(decoded.data)) {
        throw new Error('This is not a supported Trackyo JSON backup.');
      }
      const backupData = decoded.data;
      const requiredArrays = ['transactions', 'receipts', 'chatHistory', 'accounts', 'transfers', 'budgets', 'customCategories', 'customTags', 'merchantRules', 'recurringBills'];
      if (requiredArrays.some((key) => !Array.isArray(backupData[key])) || !isRecord(backupData.settings)) {
        throw new Error('The backup is incomplete or has an unsupported structure.');
      }
      const restored = normalizeAppData(backupData);
      patchData(restored);
      if (restored.settings.passcodeEnabled) lockApp();
      setNotice(`Restored ${restored.transactions.length} transactions from the selected backup.`);
    } catch (error) {
      setNotice(`Import failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async function setPasscode(): Promise<void> {
    if (!/^\d{4,8}$/.test(passcodeDraft) || passcodeDraft !== passcodeConfirm) {
      setNotice('Enter a matching passcode with 4 to 8 digits.');
      return;
    }
    try {
      const salt = Array.from(Crypto.getRandomBytes(16), (byte) => byte.toString(16).padStart(2, '0')).join('');
      const passcodeHash = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, `${salt}:${passcodeDraft}`);
      patchData({
        settings: { ...data.settings, passcodeEnabled: true, passcodeSalt: salt, passcodeHash },
      });
      setPasscodeDraft('');
      setPasscodeConfirm('');
      lockApp();
      setNotice('Passcode lock enabled. Enter your passcode to continue.');
    } catch (error) {
      setNotice(`Could not enable passcode lock: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async function disablePasscode(): Promise<void> {
    patchData({
      settings: { ...data.settings, passcodeEnabled: false, passcodeSalt: '', passcodeHash: '' },
    });
    setNotice('Passcode lock disabled.');
  }

  function resetAllData(): void {
    if (!resetArmed) {
      setResetArmed(true);
      setNotice('Tap “Reset all local data” again within 5 seconds to confirm.');
      setTimeout(() => setResetArmed(false), 5000);
      return;
    }
    patchData(createEmptyAppData());
    setResetArmed(false);
    setNotice('All Trackyo data has been reset on this device.');
  }

  function renderLocalStorageCard(showBackupActions: boolean): React.JSX.Element {
    return (
      <View style={styles.card}>
        <Heading
          title="100% Stored Locally on Your Device"
          subtitle="Zero Server Sync. Your finance data stays on this device."
        />
        {showBackupActions ? (
          <>
            <View style={styles.actionRow}>
              <Action label="Export JSON" onPress={() => { void exportData('json'); }} />
              <Action label="Export CSV" onPress={() => { void exportData('csv'); }} />
            </View>
            <Action label="Import JSON backup" onPress={() => { void importData(); }} />
          </>
        ) : (
          <Text style={styles.muted}>Use the backup tools below to export or restore data locally when you choose.</Text>
        )}
      </View>
    );
  }

  function renderMore(): React.JSX.Element {
    const destinations: { key: FinanceToolTarget; label: string; caption: string; icon: keyof typeof MaterialCommunityIcons.glyphMap }[] = [
      { key: 'accounts', label: 'Accounts & wallets', caption: 'Balances, cards, and transfers', icon: 'wallet-outline' },
      { key: 'transactions', label: 'Transactions', caption: 'Daily, calendar, and monthly views', icon: 'format-list-bulleted' },
      { key: 'stats', label: 'Stats', caption: 'Income, expenses, and category shares', icon: 'chart-donut' },
      { key: 'budgets', label: 'Budgets & rules', caption: 'Caps, categories, recurring bills', icon: 'wallet-plus-outline' },
      { key: 'settings', label: 'Settings & backup', caption: 'Export, restore, privacy, and reminders', icon: 'cog-outline' },
    ];
    return (
      <>
        {renderLocalStorageCard(true)}
        <View style={styles.card}>
          <Heading title="Review mode" subtitle="Load sample activity or clear this device’s local finance data." />
          <Action label="Load Demo Data (Review Mode)" onPress={onLoadDemo} />
          <Action label="Clear All" onPress={onClearAll} danger />
        </View>
        <View style={styles.card}>
          {destinations.map((destination) => (
            <Pressable key={destination.key} onPress={() => onNavigate(destination.key)} style={styles.destinationRow}>
              <View style={styles.iconBox}><MaterialCommunityIcons name={destination.icon} size={21} color={colors.green} /></View>
              <View style={styles.grow}><Text style={styles.title}>{destination.label}</Text><Text style={styles.muted}>{destination.caption}</Text></View>
              <MaterialCommunityIcons name="chevron-right" size={22} color={colors.muted} />
            </Pressable>
          ))}
        </View>
      </>
    );
  }

  function renderAccounts(): React.JSX.Element {
    const spendableAccounts = data.accounts.filter((account) => account.group !== 'Cards');
    const transferDestinations = data.accounts.filter((account) => account.id !== fromAccountId);
    const canRecordTransfer = spendableAccounts.some((account) => account.id === fromAccountId)
      && transferDestinations.some((account) => account.id === toAccountId);
    return (
      <>
        <View style={styles.card}>
          <View style={styles.headingRow}>
            <Heading title="Your accounts" subtitle="Select an account to edit or make it the default." />
          </View>
          {preferredFundingAccount.confidence >= SUGGESTION_CONFIDENCE
            && data.accounts.some((account) => account.id === preferredFundingAccount.value) ? (
            <Text style={styles.localHint}>
              Preferred funding account: {data.accounts.find((account) => account.id === preferredFundingAccount.value)?.name}
            </Text>
          ) : (
            <Text style={styles.muted}>A preferred account hint will appear as you log expenses.</Text>
          )}
          <DisclosureToggle
            title={editingAccountId ? 'Edit account' : 'Add an account'}
            subtitle="Create or update a cash, bank, card, or wallet account."
            expanded={showAccountForm}
            onPress={() => setShowAccountForm(!showAccountForm)}
          />
          {showAccountForm ? (
            <>
              <TextInput value={accountName} onChangeText={setAccountName} placeholder="Account name" style={styles.input} />
              <Chips values={GROUPS} selected={accountGroup} onSelect={setAccountGroup} />
              <View style={styles.row}>
                <TextInput value={accountGroup === 'Cards' ? cardPayable : accountBalance} onChangeText={accountGroup === 'Cards' ? setCardPayable : setAccountBalance} keyboardType="decimal-pad" placeholder={accountGroup === 'Cards' ? 'Outstanding balance (₹)' : 'Current balance (₹)'} style={[styles.input, styles.half]} />
                {accountGroup === 'Cards' ? <TextInput value={creditLimit} onChangeText={setCreditLimit} keyboardType="decimal-pad" placeholder="Credit limit (₹)" style={[styles.input, styles.half]} /> : null}
              </View>
              <View style={styles.row}>
                <TextInput value={institution} onChangeText={setInstitution} placeholder="Bank / provider (optional)" style={[styles.input, styles.half]} />
                <TextInput value={accountHint} onChangeText={setAccountHint} placeholder="Last digits (optional)" keyboardType="number-pad" style={[styles.input, styles.half]} />
              </View>
              <Action label={editingAccountId ? 'Save account' : 'Add account'} onPress={addOrEditAccount} />
            </>
          ) : null}
          {data.accounts.map((account) => {
            const balance = getAccountBalance(account, data);
            return (
              <View key={account.id} style={styles.itemRow}>
                <View style={[styles.accountIcon, { backgroundColor: account.color }]}><MaterialCommunityIcons name={account.icon as keyof typeof MaterialCommunityIcons.glyphMap} size={18} color="#fff" /></View>
                      <View style={styles.grow}><Text style={styles.title}>{account.name}</Text><Text style={styles.muted}>{account.group}{account.accountHint ? ` · ••${account.accountHint}` : ''}{account.isDefault ? ' · Default' : ''}</Text>{account.group === 'Cards' ? <Text style={styles.muted}>Balance payable / outstanding · Limit {formatInr(account.creditLimit)}</Text> : null}</View>
                      <Text style={styles.amount}>{account.group === 'Cards' && balance > 0 ? '−' : ''}{formatInr(Math.abs(balance))}</Text>
                <Pressable onPress={() => editAccount(account)} style={styles.smallButton}><Text style={styles.smallButtonText}>Edit</Text></Pressable>
                {!account.isDefault ? <Pressable onPress={() => makeDefaultAccount(account.id)} style={styles.smallButton}><Text style={styles.smallButtonText}>Default</Text></Pressable> : null}
              </View>
            );
          })}
        </View>
        <View style={styles.summaryRow}>
          <Summary label="Assets" amount={netWorth.assets} />
          <Summary label="Liabilities" amount={netWorth.liabilities} />
          <Summary label="Net worth" amount={netWorth.netWorth} />
        </View>
        <View style={styles.card}>
          <DisclosureToggle
            title="Self-transfer"
            subtitle="Move money between your accounts without affecting income or expenses."
            expanded={showAccountTransfer}
            onPress={() => setShowAccountTransfer(!showAccountTransfer)}
          />
          {showAccountTransfer ? (
            <>
          <Text style={styles.label}>FROM</Text>
          <Chips values={spendableAccounts.map((account) => account.id)} labels={spendableAccounts.map((account) => account.name)} selected={fromAccountId} onSelect={setFromAccountSelection} />
          {transferDestinations.length ? (
            <>
              <Text style={styles.label}>TO</Text>
              <Chips values={transferDestinations.map((account) => account.id)} labels={transferDestinations.map((account) => account.name)} selected={toAccountId} onSelect={setToAccountId} />
            </>
          ) : (
            <Text style={[styles.muted, styles.emptyState]}>Add another account above to enable self-transfers.</Text>
          )}
          <View style={styles.row}>
            <TextInput value={transferAmount} onChangeText={setTransferAmount} keyboardType="decimal-pad" placeholder="Amount (₹)" style={[styles.input, styles.half]} />
            <TextInput value={transferDate} onChangeText={setTransferDate} placeholder="YYYY-MM-DD" style={[styles.input, styles.half]} />
          </View>
          <TextInput value={transferNotes} onChangeText={setTransferNotes} placeholder="Notes (optional)" style={styles.input} />
          <Action label="Record transfer" onPress={transferBetweenAccounts} disabled={!canRecordTransfer} />
          {data.transfers.slice(0, 5).map((transfer) => (
            <Text key={transfer.id} style={styles.muted}>{data.accounts.find((account) => account.id === transfer.fromAccountId)?.name} → {data.accounts.find((account) => account.id === transfer.toAccountId)?.name} · {formatInr(transfer.amount)} · {transfer.date}</Text>
          ))}
          {!data.transfers.length ? <Text style={[styles.muted, styles.emptyState]}>No transfers recorded yet.</Text> : null}
            </>
          ) : null}
        </View>
        <View style={styles.card}>
          <DisclosureToggle
            title="Savings goals"
            subtitle="Track progress locally. Contributions do not change account balances, monthly income, expenses, or budgets."
            expanded={showSavingsGoals}
            onPress={() => setShowSavingsGoals(!showSavingsGoals)}
          />
          {showSavingsGoals ? (
            <>
          <Chips
            values={['Emergency Fund', 'Travel']}
            selected={goalTitle}
            onSelect={setGoalTitle}
          />
          <TextInput value={goalTitle} onChangeText={setGoalTitle} placeholder="Goal name, e.g. Home deposit" style={styles.input} />
          <View style={styles.row}>
            <TextInput
              value={goalTargetAmount}
              onChangeText={setGoalTargetAmount}
              keyboardType="decimal-pad"
              placeholder="Target amount (₹)"
              style={[styles.input, styles.half]}
            />
            <TextInput
              value={goalInitialSavedAmount}
              onChangeText={setGoalInitialSavedAmount}
              keyboardType="decimal-pad"
              placeholder="Already saved (optional)"
              style={[styles.input, styles.half]}
            />
          </View>
          <Action label="Create savings goal" onPress={createSavingsGoal} />
          {data.savingsGoals.length ? data.savingsGoals.map((goal) => {
            const progress = Math.min(100, Math.max(0, goal.savedAmount / goal.targetAmount * 100));
            const contribution = goalContributions[goal.id] ?? '';
            return (
              <View key={goal.id} style={styles.savingsGoalCard}>
                <View style={styles.savingsGoalHeader}>
                  <Text style={styles.title}>{goal.title}</Text>
                  <Text style={styles.savingsGoalPercent}>{Math.round(progress)}%</Text>
                </View>
                <View
                  accessibilityRole="progressbar"
                  accessibilityLabel={`${goal.title} savings progress`}
                  accessibilityValue={{ min: 0, max: 100, now: Math.round(progress) }}
                  style={styles.savingsGoalTrack}
                >
                  <View style={[styles.savingsGoalProgress, { width: `${progress}%` }]} />
                </View>
                <Text style={styles.muted}>{formatInr(goal.savedAmount)} saved of {formatInr(goal.targetAmount)}</Text>
                <View style={styles.savingsGoalQuickActions}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`Contribute ₹500 to ${goal.title}`}
                    onPress={() => contributeToSavingsGoal(goal.id, 500)}
                    style={styles.savingsGoalQuickButton}
                  >
                    <Text style={styles.savingsGoalQuickText}>+ ₹500</Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`Contribute ₹1,000 to ${goal.title}`}
                    onPress={() => contributeToSavingsGoal(goal.id, 1000)}
                    style={styles.savingsGoalQuickButton}
                  >
                    <Text style={styles.savingsGoalQuickText}>+ ₹1,000</Text>
                  </Pressable>
                  <TextInput
                    value={contribution}
                    onChangeText={(value) => setGoalContributions((current) => ({ ...current, [goal.id]: value }))}
                    keyboardType="decimal-pad"
                    placeholder="Other amount"
                    style={[styles.input, styles.savingsGoalAmountInput]}
                  />
                  <Action label="Add" onPress={() => contributeToSavingsGoal(goal.id, money(contribution))} />
                </View>
              </View>
            );
          }) : (
            <Text style={[styles.muted, styles.emptyState]}>No savings goals yet. Create one above to track progress toward a target.</Text>
          )}
            </>
          ) : null}
        </View>
      </>
    );
  }

  function renderTransactions(): React.JSX.Element {
    const now = new Date();
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const weekStartDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7));
    const weekStart = `${weekStartDate.getFullYear()}-${String(weekStartDate.getMonth() + 1).padStart(2, '0')}-${String(weekStartDate.getDate()).padStart(2, '0')}`;
    const filterActive = Boolean(search.trim())
      || categoryFilter !== 'All'
      || accountFilter !== 'All'
      || transactionTypeFilter !== 'All'
      || transactionDateRange !== 'All';
    const activeAdvancedFilters = Number(categoryFilter !== 'All')
      + Number(accountFilter !== 'All')
      + Number(transactionTypeFilter !== 'All')
      + Number(transactionDateRange !== 'All');
    const filtered = data.transactions.filter((transaction) => {
      const query = search.trim().toLowerCase();
      const accountName = data.accounts.find((account) => account.id === transaction.accountId)?.name ?? '';
      const matchesDateRange = transactionDateRange === 'All'
        || (transactionDateRange === 'Today' && transaction.date === today)
        || (transactionDateRange === 'This Week' && transaction.date >= weekStart && transaction.date <= today)
        || (transactionDateRange === 'This Month' && transaction.date.slice(0, 7) === today.slice(0, 7));
      return (!query || `${transaction.merchant} ${transaction.notes} ${transaction.tags.join(' ')} ${transaction.category} ${accountName}`.toLowerCase().includes(query))
        && (categoryFilter === 'All' || transaction.category === categoryFilter)
        && (accountFilter === 'All' || transaction.accountId === accountFilter)
        && (transactionTypeFilter === 'All' || transaction.type === transactionTypeFilter)
        && matchesDateRange;
    }).sort((left, right) => right.date.localeCompare(left.date));
     const filterHint = localActionableInsights.anomalies[0]
     ? {
       category: localActionableInsights.anomalies[0].transaction.category,
       message: `Unusual ${localActionableInsights.anomalies[0].transaction.category} spend detected.`,
     }
     : localActionableInsights.categoryShifts[0]
       ? {
         category: localActionableInsights.categoryShifts[0].category,
         message: `${localActionableInsights.categoryShifts[0].category} changed ${Math.round(localActionableInsights.categoryShifts[0].changePercent)}% vs last month.`,
       }
       : null;
    const dayTransactions = filtered.filter((transaction) => transaction.date === selectedDate);
    const dailyIncome = dayTransactions.filter((transaction) => transaction.type === 'Credit').reduce((sum, item) => sum + item.amount, 0);
    const dailyExpense = dayTransactions.filter((transaction) => transaction.type === 'Debit').reduce((sum, item) => sum + item.amount, 0);
    const monthDays = new Date(Number(selectedMonth.slice(0, 4)), Number(selectedMonth.slice(5, 7)), 0).getDate();
    const firstWeekday = (new Date(`${selectedMonth}-01T12:00:00`).getDay() + 6) % 7;
    const monthTotals = new Map<string, { income: number; expense: number }>();
    for (const transaction of filtered.filter((item) => item.date.slice(0, 7) === selectedMonth)) {
      const key = transaction.date.slice(8, 10);
      const totals = monthTotals.get(key) ?? { income: 0, expense: 0 };
      if (transaction.type === 'Credit') totals.income += transaction.amount;
      else totals.expense += transaction.amount;
      monthTotals.set(key, totals);
    }
    const monthlyRollup = new Map<string, { income: number; expense: number }>();
    for (const transaction of filtered) {
      const key = transaction.date.slice(0, 7);
      const totals = monthlyRollup.get(key) ?? { income: 0, expense: 0 };
      if (transaction.type === 'Credit') totals.income += transaction.amount;
      else totals.expense += transaction.amount;
      monthlyRollup.set(key, totals);
    }
    const starred = data.transactions.filter((transaction) => transaction.isStarred);
    return (
      <>
        <View style={styles.card}>
          <View style={styles.headingRow}>
            <Heading title="Transaction ledger" subtitle="Search and filter across your local activity." />
            <Pressable accessibilityLabel="Quick add transaction" onPress={() => setShowQuickEntry(!showQuickEntry)} style={styles.fab}><MaterialCommunityIcons name={showQuickEntry ? 'close' : 'plus'} size={22} color="#fff" /></Pressable>
          </View>
          <View style={styles.segmentRow}>
            {(['Daily', 'Calendar', 'Monthly'] as const).map((mode) => <Pressable key={mode} onPress={() => setViewMode(mode)} style={[styles.segment, viewMode === mode && styles.segmentActive]}><Text style={[styles.segmentText, viewMode === mode && styles.segmentTextActive]}>{mode}</Text></Pressable>)}
          </View>
          {showQuickEntry ? (
            <View style={styles.quickCard}>
              <TextInput value={quickTitle} onChangeText={setQuickTitle} placeholder="Merchant / title" style={styles.input} />
              <View style={styles.row}>
                <TextInput value={quickAmount} onChangeText={setQuickAmount} placeholder="Amount (₹)" keyboardType="decimal-pad" style={[styles.input, styles.half]} />
                <TextInput value={selectedDate} onChangeText={setSelectedDate} placeholder="YYYY-MM-DD" style={[styles.input, styles.half]} />
              </View>
              <Chips values={['Debit', 'Credit']} labels={['Expense', 'Income']} selected={quickType} onSelect={(value) => {
                const nextType = value as TransactionType;
                setQuickType(nextType);
                setQuickCategory(nextType === 'Debit' ? categories[0] : INCOME_CATEGORIES[0]);
                setQuickCategoryExplicit(false);
                if (nextType === 'Credit') {
                  setQuickSplitEnabled(false);
                  setQuickSplits([]);
                }
              }} />
              <Chips values={quickCategories} selected={effectiveQuickCategory} onSelect={(value) => { setQuickCategory(value); setQuickCategoryExplicit(true); }} />
              {quickTitle.trim()
                && quickType === 'Debit'
                && quickMlHints.category.confidence >= SUGGESTION_CONFIDENCE
                && quickMlHints.category.confidence < AUTO_FILL_CONFIDENCE
                && quickCategories.includes(quickMlHints.category.value) ? (
                <Pressable
                  accessibilityRole="button"
                  onPress={() => { setQuickCategory(quickMlHints.category.value); setQuickCategoryExplicit(true); }}
                  style={styles.localHint}
                >
                  <Text style={styles.localHintText}>
                    Suggested · {quickMlHints.category.value} · {Math.round(quickMlHints.category.confidence * 100)}% · Tap to use
                  </Text>
                </Pressable>
              ) : null}
              {quickType === 'Debit' ? (
                <>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ expanded: quickSplitEnabled }}
                    onPress={() => {
                      if (quickSplitEnabled) {
                        setQuickSplitEnabled(false);
                        setQuickSplits([]);
                      } else {
                        const secondCategory = categories.find((category) => category !== effectiveQuickCategory) ?? effectiveQuickCategory;
                        setQuickSplits([
                          { id: makeId('split'), category: effectiveQuickCategory, amount: '' },
                          { id: makeId('split'), category: secondCategory, amount: '' },
                        ]);
                        setQuickSplitEnabled(true);
                      }
                    }}
                    style={styles.action}
                  >
                    <Text style={styles.actionText}>{quickSplitEnabled ? 'Use one category' : 'Split expense across categories'}</Text>
                  </Pressable>
                  {quickSplitEnabled ? (
                    <View style={styles.quickCard}>
                      {quickSplits.map((portion, index) => (
                        <View key={portion.id} style={styles.quickSplitRow}>
                          <View style={styles.row}>
                            <Text style={styles.label}>PORTION {index + 1}</Text>
                            {quickSplits.length > 2 ? (
                              <Pressable onPress={() => setQuickSplits(quickSplits.filter((item) => item.id !== portion.id))}>
                                <Text style={styles.actionDangerText}>Remove</Text>
                              </Pressable>
                            ) : null}
                          </View>
                          <TextInput
                            value={portion.amount}
                            onChangeText={(value) => setQuickSplits(quickSplits.map((item) => item.id === portion.id ? { ...item, amount: value } : item))}
                            placeholder="Portion amount (₹)"
                            keyboardType="decimal-pad"
                            style={styles.input}
                          />
                          <Chips
                            values={categories}
                            selected={portion.category}
                            onSelect={(category) => setQuickSplits(quickSplits.map((item) => item.id === portion.id ? { ...item, category } : item))}
                          />
                        </View>
                      ))}
                      <Action
                        label="Add another portion"
                        onPress={() => setQuickSplits([...quickSplits, {
                          id: makeId('split'),
                          category: categories.find((category) => !quickSplits.some((item) => item.category === category)) ?? categories[0],
                          amount: '',
                        }])}
                      />
                    </View>
                  ) : null}
                </>
              ) : null}
              <Chips
                values={data.accounts.map((account) => account.id)}
                labels={data.accounts.map((account) => account.name)}
                selected={effectiveQuickAccount}
                onSelect={(value) => { setQuickAccountSelection(value); setQuickAccountExplicit(true); }}
              />
              {quickTitle.trim()
                && quickMlHints.account.confidence >= SUGGESTION_CONFIDENCE
                && quickMlHints.account.confidence < AUTO_FILL_CONFIDENCE
                && data.accounts.some((account) => account.id === quickMlHints.account.value) ? (
                <Pressable
                  accessibilityRole="button"
                  onPress={() => { setQuickAccountSelection(quickMlHints.account.value); setQuickAccountExplicit(true); }}
                  style={styles.localHint}
                >
                  <Text style={styles.localHintText}>
                    Suggested account · {data.accounts.find((account) => account.id === quickMlHints.account.value)?.name} · {Math.round(quickMlHints.account.confidence * 100)}% · Tap to use
                  </Text>
                </Pressable>
              ) : null}
              {quickTags.length ? <Text style={styles.muted}>Tags: {quickTags.map((tag) => `#${tag}`).join(' ')}</Text> : null}
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ expanded: showQuickTags }}
                onPress={() => setShowQuickTags(!showQuickTags)}
                style={styles.secondaryToggle}
              >
                <Text style={styles.resetFiltersText}>{showQuickTags ? 'Hide tags' : 'Add tags (optional)'}</Text>
                <MaterialCommunityIcons name={showQuickTags ? 'chevron-up' : 'chevron-down'} size={17} color={colors.redInk} />
              </Pressable>
              {showQuickTags ? (
                <>
                  {data.customTags.length ? <TagSelection tags={data.customTags} selected={quickTags} onToggle={(tag) => setQuickTags(quickTags.includes(tag) ? quickTags.filter((item) => item !== tag) : [...quickTags, tag])} /> : null}
                  <TextInput
                    value={quickTagDraft}
                    onChangeText={setQuickTagDraft}
                    placeholder="Optional tags: trip, shared"
                    style={styles.input}
                  />
                </>
              ) : null}
              <Action label={`Add ${quickType === 'Debit' ? 'expense' : 'income'}`} onPress={createQuickTransaction} />
            </View>
          ) : null}
          {pendingDuplicate ? (
            <View style={styles.duplicateWarning}>
              <Text style={styles.duplicateWarningTitle}>Possible duplicate entry</Text>
              <Text style={styles.duplicateWarningText}>
                {pendingDuplicate.transactions.length > 1
                  ? `${pendingDuplicate.transactions.length} split portions for ${pendingDuplicate.transactions[0].merchant} include an entry saved within the last 10 minutes.`
                  : `${formatInr(pendingDuplicate.transactions[0].amount)} · ${pendingDuplicate.transactions[0].merchant} · ${pendingDuplicate.transactions[0].category} was saved within the last 10 minutes.`}
              </Text>
              <Text style={styles.muted}>{pendingDuplicate.reason}</Text>
              <View style={styles.duplicateActions}>
                <Action label="Save Anyway" onPress={confirmDuplicateTransaction} />
                <Action label="Cancel" onPress={() => setPendingDuplicate(null)} />
              </View>
            </View>
          ) : null}
          <TextInput value={search} onChangeText={setSearch} placeholder="Search merchant, description, category, or account" style={styles.input} />
          {filterHint && categories.includes(filterHint.category) ? (
            <Pressable onPress={() => { setCategoryFilter(filterHint.category); setTransactionTypeFilter('Debit'); }} style={styles.localHint}>
              <Text style={styles.localHintText}>Filter hint · {filterHint.message} Tap to view.</Text>
            </Pressable>
          ) : null}
          <View style={styles.filterControls}>
            <DisclosureToggle
              title={activeAdvancedFilters ? `Filters · ${activeAdvancedFilters} active` : 'Filters'}
              expanded={showTransactionFilters}
              onPress={() => setShowTransactionFilters(!showTransactionFilters)}
            />
            {filterActive ? (
              <Pressable onPress={resetTransactionFilters} style={styles.resetFilters}>
                <MaterialCommunityIcons name="filter-remove-outline" size={16} color={colors.redInk} />
                <Text style={styles.resetFiltersText}>Reset</Text>
              </Pressable>
            ) : null}
          </View>
          {showTransactionFilters ? (
            <View style={styles.filterPanel}>
              <Text style={styles.label}>DATE RANGE</Text>
              <Chips values={['Today', 'This Week', 'This Month', 'All']} selected={transactionDateRange} onSelect={setTransactionDateRange} />
              <Text style={styles.label}>TYPE</Text>
              <Chips values={['All', 'Debit', 'Credit']} labels={['All types', 'Expense', 'Income']} selected={transactionTypeFilter} onSelect={setTransactionTypeFilter} />
              <Text style={styles.label}>CATEGORY</Text>
              <Chips values={['All', ...allCategories]} selected={categoryFilter} onSelect={setCategoryFilter} />
              <Text style={styles.label}>ACCOUNT</Text>
              <Chips values={['All', ...data.accounts.map((account) => account.id)]} labels={['All accounts', ...data.accounts.map((account) => account.name)]} selected={accountFilter} onSelect={setAccountFilter} />
            </View>
          ) : null}
          <View style={styles.monthStepper}><Pressable onPress={() => setSelectedMonth(addMonths(`${selectedMonth}-01`, -1).slice(0, 7))}><Text style={styles.stepperText}>‹ Previous</Text></Pressable><Text style={styles.title}>{monthLabel(selectedMonth)}</Text><Pressable onPress={() => setSelectedMonth(addMonths(`${selectedMonth}-01`, 1).slice(0, 7))}><Text style={styles.stepperText}>Next ›</Text></Pressable></View>
          {viewMode === 'Daily' ? (
            <>
              <TextInput value={selectedDate} onChangeText={setSelectedDate} placeholder="Choose day: YYYY-MM-DD" style={styles.input} />
              <Text style={styles.muted}>Income {formatInr(dailyIncome)} · Expenses {formatInr(dailyExpense)}</Text>
              {dayTransactions.length
                ? dayTransactions.map((transaction) => <TransactionLine key={transaction.id} transaction={transaction} data={data} onFlag={toggleTransactionFlag} />)
                : <Text style={[styles.muted, styles.emptyState]}>No transactions on this day yet.</Text>}
            </>
          ) : viewMode === 'Calendar' ? (
            <>
              <View style={styles.calendarGrid}>{['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((day, index) => <Text key={`${day}-${index}`} style={[styles.calendarCell, styles.calendarHeader]}>{day}</Text>)}{Array.from({ length: firstWeekday }, (_, index) => <View key={`empty-${index}`} style={styles.calendarCell} />)}{Array.from({ length: monthDays }, (_, index) => {
                const day = String(index + 1).padStart(2, '0');
                const totals = monthTotals.get(day) ?? { income: 0, expense: 0 };
                const date = `${selectedMonth}-${day}`;
                return <Pressable key={day} onPress={() => { setSelectedDate(date); setViewMode('Daily'); }} style={[styles.calendarCell, styles.calendarDay, selectedDate === date && styles.calendarSelected]}><Text style={styles.calendarDate}>{index + 1}</Text>{totals.income ? <Text style={styles.calendarIncome}>+{Math.round(totals.income)}</Text> : null}{totals.expense ? <Text style={styles.calendarExpense}>−{Math.round(totals.expense)}</Text> : null}</Pressable>;
              })}</View>
              <Text style={styles.muted}>Select a date to view its transactions. Amounts in cells are ₹.</Text>
            </>
          ) : (
            monthlyRollup.size
              ? [...monthlyRollup.entries()].sort((left, right) => right[0].localeCompare(left[0])).map(([month, totals]) => <View key={month} style={styles.itemRow}><View style={styles.grow}><Text style={styles.title}>{monthLabel(month)}</Text><Text style={styles.muted}>Income {formatInr(totals.income)}</Text></View><Text style={styles.amount}>Spent {formatInr(totals.expense)}</Text></View>)
              : <Text style={[styles.muted, styles.emptyState]}>No monthly activity yet.</Text>
          )}
        </View>
        <View style={styles.card}>
          <Heading title="Starred templates" subtitle="Save a frequent transaction for quick re-entry." />
          {!starred.length ? <Text style={[styles.muted, styles.emptyState]}>Tap the star on any transaction to save it as a template.</Text> : starred.map((template) => <Pressable key={template.id} onPress={() => { setQuickTitle(template.merchant); setQuickAmount(String(template.amount)); setQuickType(template.type); setQuickCategory(template.category); setQuickAccountSelection(template.accountId); setQuickTags(template.tags); setShowQuickEntry(true); }} style={styles.destinationRow}><MaterialCommunityIcons name="star" size={18} color={colors.amberInk} /><Text style={styles.title}>{template.merchant} · {formatInr(template.amount)}</Text></Pressable>)}
        </View>
      </>
    );
  }

  function reportEmailBody(): string {
    const categoryLines = monthlyReport.topCategories.length
      ? monthlyReport.topCategories.map((item, index) => `${index + 1}. ${item.category}: ${formatInr(item.amount)} (${Math.round(item.sharePercent)}%)`)
      : ['No expense categories recorded.'];
    const budgetLines = monthlyReport.budgets.length
      ? monthlyReport.budgets.map((item) => `${item.category}: ${formatInr(item.actual)} actual / ${formatInr(item.limit)} budget`)
      : ['No budgets set for this month.'];
    const goalLines = monthlyReport.savingsGoals.length
      ? monthlyReport.savingsGoals.map((item) => `${item.title}: ${formatInr(item.savedAmount)} / ${formatInr(item.targetAmount)} (${Math.round(item.progressPercent)}%)`)
      : ['No savings goals set yet.'];

    return [
      `Trackyo monthly report · ${monthLabel(reportMonth)}`,
      '',
      `Total income: ${formatInr(monthlyReport.income)}`,
      `Total expenses: ${formatInr(monthlyReport.expenses)}`,
      `Net savings: ${formatInr(monthlyReport.netSavings)}`,
      '',
      'Top spending categories',
      ...categoryLines,
      '',
      'Budget vs. actual',
      ...budgetLines,
      '',
      'Savings goals (current progress)',
      ...goalLines,
      '',
      'On-device smart summary',
      ...(monthlyReport.smartSummaryLines.length ? monthlyReport.smartSummaryLines : ['No additional local insights for this month yet.']),
      '',
      'Generated locally on your device by Trackyo. No data was sent to a Trackyo server.',
    ].join('\n');
  }

  function saveReportEmail(): boolean {
    const recipient = data.settings.monthlyReportEmail.trim();
    if (recipient && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient)) {
      setReportNotice('Enter a valid email address, or leave it blank.');
      return false;
    }
    updateData((current) => ({
      ...current,
      settings: { ...current.settings, monthlyReportEmail: recipient },
    }));
    setReportNotice(recipient ? 'Recipient saved in encrypted local settings.' : 'Recipient cleared from local settings.');
    return true;
  }

  async function sendMonthlyReport(): Promise<void> {
    const recipient = data.settings.monthlyReportEmail.trim();
    if (recipient && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient)) {
      setReportNotice('Enter a valid email address, or leave it blank.');
      return;
    }

    const csv = monthlyExpenseReportToCsv(monthlyReport);
    const subject = `Trackyo Monthly Expense Report - ${monthLabel(reportMonth)}`;
    const body = reportEmailBody();
    const mailto = `mailto:${encodeURIComponent(recipient)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;

    try {
      updateData((current) => ({
        ...current,
        settings: { ...current.settings, monthlyReportEmail: recipient },
      }));

      if (Platform.OS === 'web') {
        const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = `trackyo-monthly-report-${reportMonth}.csv`;
        anchor.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        await Linking.openURL(mailto);
        setReportNotice('CSV downloaded and your email app was opened with the report draft. Send it from your email app.');
        return;
      }

      if (await MailComposer.isAvailableAsync()) {
        let attachments: string[] | undefined;
        if (reportAttachCsv) {
          const { File, Paths } = await import('expo-file-system');
          const file = new File(Paths.cache, `trackyo-monthly-report-${reportMonth}.csv`);
          file.create({ overwrite: true });
          await file.write(csv);
          attachments = [file.uri];
        }
        await MailComposer.composeAsync({
          recipients: recipient ? [recipient] : [],
          subject,
          body,
          ...(attachments ? { attachments } : {}),
        });
        setReportNotice('Email composer closed. Confirm whether you sent it, then mark the month as sent below.');
        return;
      }

      await Linking.openURL(mailto);
      setReportNotice('Email draft opened. Your device does not report whether it was sent; mark the month as sent after sending.');
    } catch (error) {
      setReportNotice(`Could not open the email draft: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  function markMonthlyReportSent(): void {
    patchData({
      settings: { ...data.settings, monthlyReportSentMonth: reportMonth },
    });
    setReportNotice(`${monthLabel(reportMonth)} marked as sent on this device.`);
  }

  function renderStats(): React.JSX.Element {
    const insights = getSmartFinancialInsights(data.transactions, data.budgets);
    const actionableInsights = localActionableInsights;
    const actionableSummary = offlineInsightSummaryLines(actionableInsights);
    const type: TransactionType = statsType === 'Income' ? 'Credit' : 'Debit';
    const monthIncome = monthTransactions.filter((transaction) => transaction.type === 'Credit').reduce((sum, item) => sum + item.amount, 0);
    const monthExpenses = monthTransactions.filter((transaction) => transaction.type === 'Debit').reduce((sum, item) => sum + item.amount, 0);
    const totals = new Map<string, number>();
    for (const transaction of monthTransactions.filter((item) => item.type === type)) {
      totals.set(transaction.category, (totals.get(transaction.category) ?? 0) + transaction.amount);
    }
    const rows = [...totals.entries()].sort((left, right) => right[1] - left[1]);
    const total = rows.reduce((sum, [, amount]) => sum + amount, 0);
    const circumference = 2 * Math.PI * 58;
    let offset = 0;
    const chart = rows.map(([category, amount], index) => {
      const length = total ? (amount / total) * circumference : 0;
      const segment = { category, amount, length, offset, color: CHART_COLORS[index % CHART_COLORS.length] };
      offset += length;
      return segment;
    });
    const paceCopy = {
      fast: 'Spending is ahead of month progress',
      slow: 'Spending is below month progress',
      'on-track': 'On track with month progress',
      'no-budget': 'Add a budget to track your pace',
      'no-spend': 'No expenses recorded this month',
    }[insights.spendingPace];
    const paceColor = insights.spendingPace === 'fast'
      ? colors.expense
      : insights.spendingPace === 'slow' || insights.spendingPace === 'on-track'
        ? colors.income
        : colors.muted;
    const categoryChangeCopy = insights.currentTopCategory && insights.previousTopCategory
      ? insights.currentTopCategory.category === insights.previousTopCategory.category
        ? `${insights.currentTopCategory.category} remains your top category`
        : `${insights.currentTopCategory.category} replaced ${insights.previousTopCategory.category}`
      : insights.currentTopCategory
        ? `${insights.currentTopCategory.category} leads this month`
        : insights.previousTopCategory
          ? 'No category spend recorded this month'
          : 'Not enough expense history yet';
    const categorySpendDelta = insights.currentTopCategory && insights.previousMonthSpendForCurrentTop !== null
      ? insights.currentTopCategory.amount - insights.previousMonthSpendForCurrentTop
      : null;
    const categoryChangeDetail = insights.currentTopCategory && insights.previousTopCategory
      ? insights.currentTopCategory.category === insights.previousTopCategory.category
        ? categorySpendDelta === 0
          ? 'Spend is unchanged vs last month.'
          : `${categorySpendDelta !== null && categorySpendDelta > 0 ? 'Up' : 'Down'} ${formatInr(Math.abs(categorySpendDelta ?? 0))} vs last month.`
        : `Last month’s top category was ${insights.previousTopCategory.category}.`
      : insights.currentTopCategory
        ? `No ${monthLabel(insights.previousMonth)} activity to compare yet.`
        : insights.previousTopCategory
          ? `${insights.previousTopCategory.category} led ${monthLabel(insights.previousMonth)}.`
          : 'Log expenses to see how your category mix changes month to month.';
    return (
      <>
      <View style={styles.card}>
        <View style={styles.monthStepper}>
          <Pressable onPress={() => setSelectedMonth(addMonths(`${selectedMonth}-01`, -1).slice(0, 7))}><Text style={styles.stepperText}>‹ Previous</Text></Pressable>
          <Text style={styles.title}>{monthLabel(selectedMonth)}</Text>
          <Pressable onPress={() => setSelectedMonth(addMonths(`${selectedMonth}-01`, 1).slice(0, 7))}><Text style={styles.stepperText}>Next ›</Text></Pressable>
        </View>
        <View style={styles.summaryRow}>
          <Summary label="Income" amount={monthIncome} />
          <Summary label="Expenses" amount={monthExpenses} />
          <Summary label="Net savings" amount={monthIncome - monthExpenses} />
        </View>
        <View style={styles.segmentRow}>{(['Expense', 'Income'] as const).map((item) => <Pressable key={item} onPress={() => setStatsType(item)} style={[styles.segment, statsType === item && styles.segmentActive]}><Text style={[styles.segmentText, statsType === item && styles.segmentTextActive]}>{item}</Text></Pressable>)}</View>
        <View style={styles.chartWrap}>
          <Svg width={190} height={190} viewBox="0 0 140 140">
            <Circle cx="70" cy="70" r="58" fill="none" stroke={colors.divider} strokeWidth="18" />
            {chart.map((segment) => <Circle key={segment.category} cx="70" cy="70" r="58" fill="none" stroke={segment.color} strokeWidth="18" strokeDasharray={`${segment.length} ${circumference - segment.length}`} strokeDashoffset={-segment.offset} transform="rotate(-90 70 70)" />)}
          </Svg>
          <View style={styles.chartCenter}>
            <Text style={styles.muted}>{statsType}</Text>
            <Text style={styles.chartTotal}>{formatInr(total)}</Text>
          </View>
        </View>
        <Heading title="Category breakdown" subtitle={`${rows.length} categories · share of ${statsType.toLowerCase()} total`} />
        {rows.map(([category, amount], index) => <Pressable key={category} onPress={() => setStatsCategory(statsCategory === category ? '' : category)} style={[styles.itemRow, statsCategory === category && styles.selectedRow]}><View style={[styles.legendDot, { backgroundColor: CHART_COLORS[index % CHART_COLORS.length] }]} /><View style={styles.grow}><Text style={styles.title}>{category}</Text><View style={styles.progressTrack}><View style={[styles.progressFill, { width: `${total ? Math.min(100, amount / total * 100) : 0}%`, backgroundColor: CHART_COLORS[index % CHART_COLORS.length] }]} /></View></View><View><Text style={styles.amount}>{formatInr(amount)}</Text><Text style={styles.muted}>{total ? Math.round(amount / total * 100) : 0}%</Text></View></Pressable>)}
        {!rows.length ?         <Text style={[styles.muted, styles.emptyState]}>No {statsType.toLowerCase()} transactions in this month yet.</Text> : null}
        {statsCategory ? (
          <View>
            <Heading title={`${statsCategory} transactions`} subtitle="Tap a category again to close this breakdown." />
            {monthTransactions.filter((transaction) => transaction.category === statsCategory && transaction.type === type).map((transaction) => <TransactionLine key={transaction.id} transaction={transaction} data={data} onFlag={toggleTransactionFlag} />)}
          </View>
        ) : null}
      </View>
      <View style={[styles.card, styles.monthlyReportCard]}>
        <DisclosureToggle
          title="Monthly Email Report"
          subtitle="Preview and compose locally · No Trackyo server or API"
          expanded={showMonthlyReport}
          onPress={() => setShowMonthlyReport(!showMonthlyReport)}
        />
        {showMonthlyReport ? (
          <View style={styles.disclosureContent}>
            <View style={styles.monthStepper}>
              <Pressable onPress={() => setReportMonth(getPreviousMonth(reportMonth))}><Text style={styles.stepperText}>‹ Previous</Text></Pressable>
              <Text style={styles.title}>{monthLabel(reportMonth)}</Text>
              <Pressable onPress={() => setReportMonth(addMonths(`${reportMonth}-01`, 1).slice(0, 7))}><Text style={styles.stepperText}>Next ›</Text></Pressable>
            </View>
            <View style={styles.summaryRow}>
              <Summary label="Total income" amount={monthlyReport.income} />
              <Summary label="Total expenses" amount={monthlyReport.expenses} />
              <Summary label="Net savings" amount={monthlyReport.netSavings} />
            </View>
            <View style={styles.reportSection}>
              <Text style={styles.title}>Top spending categories</Text>
              {monthlyReport.topCategories.length
                ? monthlyReport.topCategories.map((item) => (
                  <View key={item.category} style={styles.reportLine}>
                    <Text style={styles.muted}>{item.category} · {Math.round(item.sharePercent)}%</Text>
                    <Text style={styles.amount}>{formatInr(item.amount)}</Text>
                  </View>
                ))
                : <Text style={styles.muted}>No expenses recorded for this month.</Text>}
            </View>
            <View style={styles.reportSection}>
              <Text style={styles.title}>Budget vs. actual</Text>
              {monthlyReport.budgets.length
                ? monthlyReport.budgets.map((item) => (
                  <View key={`${item.category}-${item.limit}`} style={styles.reportBudget}>
                    <View style={styles.reportLine}>
                      <Text style={styles.muted}>{item.category}</Text>
                      <Text style={[styles.amount, item.actual > item.limit ? styles.alertText : null]}>{formatInr(item.actual)} / {formatInr(item.limit)}</Text>
                    </View>
                    <View style={styles.progressTrack}>
                      <View style={[styles.progressFill, { width: `${Math.min(100, item.actual / item.limit * 100)}%`, backgroundColor: item.actual > item.limit ? colors.expense : colors.green }]} />
                    </View>
                  </View>
                ))
                : <Text style={styles.muted}>No budget caps set for {monthLabel(reportMonth)}.</Text>}
            </View>
            <View style={styles.reportSection}>
              <Text style={styles.title}>Savings goals · current progress</Text>
              {monthlyReport.savingsGoals.length
                ? monthlyReport.savingsGoals.map((goal) => (
                  <View key={goal.title} style={styles.reportBudget}>
                    <View style={styles.reportLine}>
                      <Text style={styles.muted}>{goal.title} · {Math.round(goal.progressPercent)}%</Text>
                      <Text style={styles.amount}>{formatInr(goal.savedAmount)} / {formatInr(goal.targetAmount)}</Text>
                    </View>
                    <View style={styles.progressTrack}>
                      <View style={[styles.progressFill, { width: `${goal.progressPercent}%` }]} />
                    </View>
                  </View>
                ))
                : <Text style={styles.muted}>Create a savings goal in Accounts to include its progress.</Text>}
            </View>
            <View style={styles.reportSection}>
              <Text style={styles.title}>On-device smart summary</Text>
              {monthlyReport.smartSummaryLines.length
                ? monthlyReport.smartSummaryLines.map((line, index) => <Text key={`${index}-${line}`} style={styles.muted}>{line}</Text>)
                : <Text style={styles.muted}>Add transaction history, budgets, or savings goals to build local insights.</Text>}
            </View>
            <Text style={styles.label}>RECIPIENT EMAIL (OPTIONAL)</Text>
            <View style={[styles.row, stackReportRecipient && styles.reportRecipientStack]}>
              <TextInput
                accessibilityLabel="Monthly report recipient email"
                value={data.settings.monthlyReportEmail}
                onChangeText={(value) => {
                  updateData((current) => ({
                    ...current,
                    settings: { ...current.settings, monthlyReportEmail: value },
                  }));
                  setReportNotice('');
                }}
                keyboardType="email-address"
                autoCapitalize="none"
                autoCorrect={false}
                placeholder="name@example.com"
                style={stackReportRecipient ? styles.input : [styles.input, styles.half]}
              />
              <Action label="Save email" onPress={saveReportEmail} />
            </View>
            {Platform.OS !== 'web' ? (
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ checked: reportAttachCsv }}
                onPress={() => setReportAttachCsv(!reportAttachCsv)}
                style={styles.reportAttachmentToggle}
              >
                <View style={[styles.checkbox, reportAttachCsv && styles.checkboxChecked]}>
                  {reportAttachCsv ? <MaterialCommunityIcons name="check" size={14} color={colors.surface} /> : null}
                </View>
                <Text style={styles.muted}>Attach a CSV copy to the email</Text>
              </Pressable>
            ) : (
              <Text style={styles.muted}>Sending on web downloads the CSV separately; mailto cannot attach files.</Text>
            )}
            <Action label="Send Monthly Report" onPress={() => { void sendMonthlyReport(); }} />
            {data.settings.monthlyReportSentMonth === reportMonth
              ? <Text style={styles.reportSentLabel}>Marked sent on this device</Text>
              : <Action label="Mark this month as sent" onPress={markMonthlyReportSent} />}
            {reportNotice ? (
              <Text accessibilityRole="alert" style={[styles.muted, reportNotice.startsWith('Enter ') || reportNotice.startsWith('Could not') ? styles.alertText : styles.reportSentLabel]}>
                {reportNotice}
              </Text>
            ) : null}
            <Text style={styles.insightFootnote}>The summary is generated from encrypted local transactions, budgets, and goals. Trackyo never sends the email or report data.</Text>
          </View>
        ) : null}
      </View>
      <View style={styles.insightsCard}>
        <DisclosureToggle
          title="Smart insights"
          subtitle={`Local analysis · ${monthLabel(insights.currentMonth)}`}
          expanded={showSmartInsights}
          onPress={() => setShowSmartInsights(!showSmartInsights)}
        />
        {showSmartInsights ? (
          <View style={styles.disclosureContent}>
            <View style={styles.insightRow}>
              <View style={styles.insightIcon}><MaterialCommunityIcons name="wallet-outline" size={17} color={colors.green} /></View>
              <View style={styles.insightCopy}>
                <Text style={styles.insightLabel}>Daily safe to spend</Text>
                <Text style={insights.dailySafeToSpend === null ? styles.insightValueMuted : styles.insightValue}>
                  {insights.dailySafeToSpend === null ? 'Set a monthly cap' : formatInr(insights.dailySafeToSpend)}
                </Text>
                <Text style={styles.insightDetail}>
                  {insights.dailySafeToSpend === null
                    ? 'Add a monthly or category budget to see a daily allowance.'
                    : `${insights.budgetScope === 'categories' ? 'Across category caps, ' : ''}${formatInr(insights.remainingBudget ?? 0)} remaining across ${insights.daysRemaining} day${insights.daysRemaining === 1 ? '' : 's'}, including today.`}
                </Text>
              </View>
            </View>
            <View style={styles.insightRow}>
              <View style={styles.insightIcon}><MaterialCommunityIcons name="speedometer" size={17} color={paceColor} /></View>
              <View style={styles.insightCopy}>
                <Text style={styles.insightLabel}>Spending pace</Text>
                <Text style={[styles.insightValue, { color: paceColor }]}>{paceCopy}</Text>
                <Text style={styles.insightDetail}>
                  {insights.monthlyBudget === null
                    ? 'Set a monthly cap to compare spend with the progress of the month.'
                    : insights.spendingPace === 'no-spend'
                      ? `Pace appears after an expense in ${insights.budgetScope === 'categories' ? 'a budgeted category' : 'this month'}.`
                      : `${formatInr(insights.budgetedSpend)} of ${formatInr(insights.monthlyBudget)} used · ${Math.round(insights.budgetSpendPercent ?? 0)}% of budget vs ${Math.round(insights.monthProgressPercent)}% of month.`}
                </Text>
              </View>
            </View>
            <View style={styles.insightRow}>
              <View style={styles.insightIcon}><MaterialCommunityIcons name="chart-timeline-variant" size={17} color={colors.green} /></View>
              <View style={styles.insightCopy}>
                <Text style={styles.insightLabel}>Top category vs last month</Text>
                <Text style={styles.insightValue}>{categoryChangeCopy}</Text>
                <Text style={styles.insightDetail}>{categoryChangeDetail}</Text>
              </View>
            </View>
            {insights.monthlyBudget === null || !insights.budgetedExpenseCount ? (
              <View style={styles.insightGuidance}>
                <MaterialCommunityIcons name="information-outline" size={16} color={colors.blueInk} />
                <Text style={styles.insightGuidanceText}>
                  {insights.monthlyBudget === null
                    ? 'Add a budget cap and track expenses to unlock a personalized daily allowance and pace.'
                    : `Track an expense${insights.budgetScope === 'categories' ? ' in a budgeted category' : ''} to compare your spending pace with the month so far.`}
                </Text>
                <Pressable onPress={() => onNavigate(insights.monthlyBudget === null ? 'budgets' : 'transactions')} style={styles.insightAction}>
                  <Text style={styles.insightActionText}>{insights.monthlyBudget === null ? 'Set budget' : 'Add expense'}</Text>
                </Pressable>
              </View>
            ) : null}
            {data.transactions.some((transaction) => transaction.type === 'Debit') ? (
              <>
                <View style={styles.insightRow}>
                  <View style={styles.insightIcon}><MaterialCommunityIcons name="chart-line" size={17} color={colors.green} /></View>
                  <View style={styles.insightCopy}>
                    <Text style={styles.insightLabel}>Month-end burn-rate estimate</Text>
                    <Text style={styles.insightValue}>{formatInr(actionableInsights.forecast.predictedMonthEnd)}</Text>
                    <Text style={styles.insightDetail}>
                      {formatInr(actionableInsights.forecast.spentToDate)} tracked over {actionableInsights.forecast.daysElapsed} of {actionableInsights.forecast.daysInMonth} days.
                    </Text>
                  </View>
                </View>
                {actionableInsights.safeDailyToMonthEnd === null ? (
                  <View style={styles.insightGuidance}>
                    <MaterialCommunityIcons name="information-outline" size={16} color={colors.blueInk} />
                    <Text style={styles.insightGuidanceText}>Set a monthly budget to calculate safe daily spend through month-end.</Text>
                    <Pressable onPress={() => onNavigate('budgets')} style={styles.insightAction}><Text style={styles.insightActionText}>Set budget</Text></Pressable>
                  </View>
                ) : (
                  <View style={styles.insightRow}>
                    <View style={styles.insightIcon}><MaterialCommunityIcons name="wallet-outline" size={17} color={colors.green} /></View>
                    <View style={styles.insightCopy}>
                      <Text style={styles.insightLabel}>Safe daily spend to month-end</Text>
                      <Text style={styles.insightValue}>{formatInr(actionableInsights.safeDailyToMonthEnd)}</Text>
                      <Text style={styles.insightDetail}>Based on the remaining budget and calendar days left in this month.</Text>
                    </View>
                  </View>
                )}
                {actionableSummary.slice(actionableInsights.safeDailyToMonthEnd === null ? 1 : 2).map((line, index) => (
                  <View key={`${index}-${line}`} style={styles.insightDetailRow}>
                    <MaterialCommunityIcons name="lightbulb-outline" size={15} color={colors.amberInk} />
                    <Text style={styles.insightDetail}>{line}</Text>
                  </View>
                ))}
              </>
            ) : (
              <View style={styles.insightGuidance}>
                <MaterialCommunityIcons name="information-outline" size={16} color={colors.blueInk} />
                <Text style={styles.insightGuidanceText}>Log a few expenses to unlock local forecasts, unusual-spend alerts, and category trends.</Text>
                <Pressable onPress={() => onNavigate('transactions')} style={styles.insightAction}><Text style={styles.insightActionText}>Add expense</Text></Pressable>
              </View>
            )}
            <Text style={styles.insightFootnote}>Calculated on this device from your saved transactions and budget caps.</Text>
          </View>
        ) : null}
      </View>
      </>
    );
  }

  function renderBudgets(): React.JSX.Element {
    const currentBudgets = data.budgets.filter((budget) => budget.month === selectedMonth);
    return (
      <>
        <View style={styles.card}>
          <Heading title="Monthly budget caps" subtitle="Track total and category limits with early overspend warnings." />
          <View style={styles.row}>
            <TextInput value={budgetAmount} onChangeText={setBudgetAmount} keyboardType="decimal-pad" placeholder="Monthly cap (₹)" style={[styles.input, styles.half]} />
            <Chips values={['All categories', ...categories]} selected={budgetCategory} onSelect={setBudgetCategory} />
          </View>
          <Action label="Save budget cap" onPress={addBudget} />
          {currentBudgets.map((budget) => {
            const spent = data.transactions.filter((transaction) => transaction.type === 'Debit' && transaction.date.slice(0, 7) === selectedMonth && (!budget.category || transaction.category === budget.category)).reduce((sum, transaction) => sum + transaction.amount, 0);
            const ratio = spent / budget.amount;
            return <View key={budget.id} style={styles.budgetRow}><View style={styles.headingRow}><Text style={styles.title}>{budget.category ?? 'All categories'}</Text><Text style={[styles.amount, ratio >= 1 ? styles.alertText : ratio >= 0.8 ? styles.warnText : null]}>{ratio >= 1 ? 'Overspent · ' : ratio >= 0.8 ? 'Near cap · ' : ''}{formatInr(spent)} / {formatInr(budget.amount)}</Text></View><View style={styles.progressTrack}><View style={[styles.progressFill, { width: `${Math.min(100, ratio * 100)}%`, backgroundColor: ratio >= 1 ? colors.expense : ratio >= 0.8 ? colors.warning : colors.green }]} /></View><Pressable onPress={() => patchData({ budgets: data.budgets.filter((item) => item.id !== budget.id) })} style={styles.textButton}><Text style={styles.textButtonText}>Remove cap</Text></Pressable></View>;
          })}
          {!currentBudgets.length ? <Text style={[styles.muted, styles.emptyState]}>No budget caps for {monthLabel(selectedMonth)} yet.</Text> : null}
          <View style={styles.monthStepper}><Pressable onPress={() => setSelectedMonth(addMonths(`${selectedMonth}-01`, -1).slice(0, 7))}><Text style={styles.stepperText}>‹ Previous month</Text></Pressable><Pressable onPress={() => setSelectedMonth(addMonths(`${selectedMonth}-01`, 1).slice(0, 7))}><Text style={styles.stepperText}>Next month ›</Text></Pressable></View>
        </View>
        <View style={styles.card}>
          <Heading title="Custom categories & tags" subtitle="Add categories for income or expenses, then organize transactions with tags." />
          <TextInput value={categoryName} onChangeText={setCategoryName} placeholder="New category name" style={styles.input} />
          <Chips values={['Expense', 'Income']} selected={categoryKind} onSelect={setCategoryKind} />
          <Text style={styles.label}>ICON</Text>
          <Chips values={CATEGORY_ICONS} selected={categoryIcon} onSelect={setCategoryIcon} />
          <Text style={styles.label}>COLOR</Text>
          <View style={styles.colorRow}>{CHART_COLORS.map((color) => <Pressable key={color} accessibilityLabel={`Choose ${color}`} onPress={() => setCategoryColor(color)} style={[styles.colorSwatch, { backgroundColor: color }, categoryColor === color && styles.colorSwatchSelected]} />)}</View>
          <Action label={editingCategoryId ? 'Update category' : 'Add category'} onPress={saveCustomCategory} />
          {data.customCategories.map((category) => <View key={category.id} style={styles.itemRow}><View style={[styles.legendDot, { backgroundColor: category.color }]} /><MaterialCommunityIcons name={category.icon as keyof typeof MaterialCommunityIcons.glyphMap} size={17} color={category.color} /><View style={styles.grow}><Text style={styles.title}>{category.name}</Text><Text style={styles.muted}>{category.type}</Text></View><Pressable onPress={() => { setEditingCategoryId(category.id); setCategoryName(category.name); setCategoryKind(category.type); setCategoryIcon(category.icon); setCategoryColor(category.color); }} style={styles.smallButton}><Text style={styles.smallButtonText}>Edit</Text></Pressable><Pressable onPress={() => patchData({ customCategories: data.customCategories.filter((item) => item.id !== category.id) })} style={styles.smallButton}><Text style={styles.smallButtonText}>Remove</Text></Pressable></View>)}
          {!data.customCategories.length ? <Text style={[styles.muted, styles.emptyState]}>Your custom categories will appear here.</Text> : null}
          <View style={styles.row}><TextInput value={tagDraft} onChangeText={setTagDraft} placeholder="Add a custom tag" style={[styles.input, styles.half]} /><Action label="Add tag" onPress={addTag} /></View>
          <View style={styles.chipRow}>{data.customTags.map((tag) => <Pressable key={tag} onPress={() => patchData({ customTags: data.customTags.filter((item) => item !== tag) })} style={styles.chip}><Text style={styles.chipText}>#{tag} ×</Text></Pressable>)}</View>
          {!data.customTags.length ? <Text style={[styles.muted, styles.emptyState]}>No custom tags yet.</Text> : null}
        </View>
        <View style={styles.card}>
          <Heading title="Recurring bills" subtitle="Tag regular payments and add them to the ledger when paid." />
          <TextInput value={recurringTitle} onChangeText={setRecurringTitle} placeholder="Bill or subscription" style={styles.input} />
          <View style={styles.row}><TextInput value={recurringAmount} onChangeText={setRecurringAmount} placeholder="Amount (₹)" keyboardType="decimal-pad" style={[styles.input, styles.half]} /><Chips values={categories} selected={recurringCategory} onSelect={setRecurringCategory} /></View>
          <Chips values={['Weekly', 'Monthly']} selected={recurringCadence} onSelect={setRecurringCadence} />
          <Chips values={data.accounts.map((account) => account.id)} labels={data.accounts.map((account) => account.name)} selected={recurringAccount} onSelect={setRecurringAccountSelection} />
          {data.customTags.length ? <TagSelection tags={data.customTags} selected={recurringTags} onToggle={(tag) => setRecurringTags(recurringTags.includes(tag) ? recurringTags.filter((item) => item !== tag) : [...recurringTags, tag])} /> : null}
          <Action label="Add recurring bill" onPress={addRecurringBill} />
          {data.recurringBills.map((bill) => <View key={bill.id} style={styles.itemRow}><View style={styles.grow}><Text style={styles.title}>{bill.title} · {formatInr(bill.amount)}</Text><Text style={styles.muted}>{bill.category} · due {bill.nextDueDate} · {bill.cadence}</Text></View><Pressable onPress={() => addRecurringToLedger(bill)} style={styles.smallButton}><Text style={styles.smallButtonText}>Mark paid</Text></Pressable><Pressable onPress={() => patchData({ recurringBills: data.recurringBills.filter((item) => item.id !== bill.id) })} style={styles.smallButton}><Text style={styles.smallButtonText}>Remove</Text></Pressable></View>)}
          {!data.recurringBills.length ? <Text style={[styles.muted, styles.emptyState]}>No recurring bills saved yet.</Text> : null}
        </View>
        <View style={styles.card}>
          <Heading title="Merchant rules" subtitle="Automatically categorize matching SMS and manual entries." />
          <TextInput value={ruleMerchant} onChangeText={setRuleMerchant} placeholder="Merchant match, e.g. Swiggy" style={styles.input} />
          <Chips values={categories} selected={ruleCategory} onSelect={setRuleCategory} />
          <Action label="Add merchant rule" onPress={addMerchantRule} />
          {data.merchantRules.map((rule) => <View key={rule.id} style={styles.itemRow}><Text style={styles.grow}>{rule.merchant} → {rule.category}</Text><Pressable onPress={() => patchData({ merchantRules: data.merchantRules.filter((item) => item.id !== rule.id) })} style={styles.smallButton}><Text style={styles.smallButtonText}>Remove</Text></Pressable></View>)}
          {!data.merchantRules.length ? <Text style={[styles.muted, styles.emptyState]}>No merchant rules saved yet.</Text> : null}
        </View>
      </>
    );
  }

  function renderSettings(): React.JSX.Element {
    const reminderOn = data.settings.dailyReminderEnabled;
    return (
      <>
        {renderLocalStorageCard(false)}
        <View style={styles.card}>
          <Heading title="Appearance" subtitle="Choose the light or dark colors used throughout Trackyo." />
          <View style={styles.segmentRow}>
            {(['light', 'dark'] as const).map((themeMode) => (
              <Pressable
                key={themeMode}
                accessibilityRole="button"
                accessibilityLabel={`Use ${themeMode} theme`}
                accessibilityState={{ selected: mode === themeMode }}
                onPress={() => setMode(themeMode)}
                style={[styles.segment, mode === themeMode && styles.segmentActive]}
              >
                <Text style={[styles.segmentText, mode === themeMode && styles.segmentTextActive]}>
                  {themeMode === 'light' ? 'Light' : 'Dark'}
                </Text>
              </Pressable>
            ))}
          </View>
          <Text style={styles.muted}>Theme preference is encrypted with your local app settings.</Text>
        </View>
        <View style={styles.card}>
          <Heading title="Backup & restore" subtitle="Export or restore a local backup. Nothing syncs to a server." />
          <View style={styles.actionRow}><Action label="Export JSON" onPress={() => { void exportData('json'); }} /><Action label="Export CSV" onPress={() => { void exportData('csv'); }} /></View>
          <Action label="Import JSON backup" onPress={() => { void importData(); }} />
          <Text style={styles.muted}>JSON restores accounts, transactions, budgets, rules, and settings. CSV contains a portable transaction ledger.</Text>
        </View>
        <View style={styles.card}>
          <Heading title="Offline learning" subtitle="Personalized merchant and account hints stay inside encrypted local app data." />
          <Text style={styles.muted}>Suggestions improve from transactions you save or confirm. Resetting hints does not remove your ledger.</Text>
          <Action label="Reset learned hints" onPress={resetLearnedHints} />
        </View>
        <View style={styles.card}>
          <Heading title="Privacy & reminders" subtitle="Optional in-app privacy lock and daily logging reminder." />
          <Pressable
            accessibilityRole="switch"
            accessibilityState={{ checked: data.settings.notificationsEnabled, disabled: Platform.OS === 'web' }}
            disabled={Platform.OS === 'web'}
            onPress={() => { void toggleNotifications(); }}
            style={styles.settingRow}
          >
            <View style={styles.grow}>
              <Text style={styles.title}>Local notifications</Text>
              <Text style={styles.muted}>Daily expense check-in, monthly report, upcoming bills, and budget warnings. No push server.</Text>
            </View>
            <Text style={styles.toggleText}>{data.settings.notificationsEnabled ? 'ON' : Platform.OS === 'web' ? 'APP ONLY' : 'OFF'}</Text>
          </Pressable>
          <Text style={styles.label}>REMINDER TIME (24-HOUR)</Text>
          <TextInput
            accessibilityLabel="Local reminder time"
            value={reminderTimeDraft}
            onChangeText={setReminderTimeDraft}
            onBlur={saveReminderTime}
            placeholder="21:00"
            keyboardType="numbers-and-punctuation"
            maxLength={5}
            style={styles.input}
          />
          <Text style={styles.muted}>Used for the daily check-in and bill due reminders. Default is 21:00.</Text>
          {notificationMessage ? <Text accessibilityRole="alert" style={styles.noticeError}>{notificationMessage}</Text> : null}
          {data.settings.passcodeEnabled ? (
            <>
              <Text style={styles.muted}>Passcode lock is on. The passcode is stored as a salted hash in encrypted app data.</Text>
              <View style={styles.actionRow}><Action label="Lock app now" onPress={lockApp} /><Action label="Disable passcode" onPress={() => { void disablePasscode(); }} /></View>
            </>
          ) : (
            <>
              <TextInput value={passcodeDraft} onChangeText={setPasscodeDraft} keyboardType="number-pad" secureTextEntry placeholder="New 4–8 digit passcode" style={styles.input} />
              <TextInput value={passcodeConfirm} onChangeText={setPasscodeConfirm} keyboardType="number-pad" secureTextEntry placeholder="Confirm passcode" style={styles.input} />
              <Action label="Enable passcode lock" onPress={() => { void setPasscode(); }} />
            </>
          )}
          <Pressable onPress={() => patchData({ settings: { ...data.settings, dailyReminderEnabled: !reminderOn } })} style={styles.settingRow}><View><Text style={styles.title}>Daily logging reminder</Text><Text style={styles.muted}>Show an in-app reminder if today has no transaction.</Text></View><Text style={styles.toggleText}>{reminderOn ? 'ON' : 'OFF'}</Text></Pressable>
          {reminderOn ? <Text style={styles.muted}>The in-app daily logging banner appears when the app is opened and today has no transaction.</Text> : null}
        </View>
        <View style={styles.card}>
          <Heading title="Reset app data" subtitle="This permanently clears all local financial records, backups excluded." />
          <Action label="Reset all local data" onPress={resetAllData} danger={resetArmed} />
        </View>
      </>
    );
  }

  const title: Record<FinanceToolScreen, string> = {
    more: 'More tools',
    accounts: 'Accounts & wallets',
    transactions: 'Transactions',
    stats: 'Stats',
    budgets: 'Budgets & rules',
    settings: 'Settings',
  };
  const subtitle: Record<FinanceToolScreen, string> = {
    more: 'Manage your money from one private, on-device workspace.',
    accounts: 'Track your assets, card balances, and account transfers.',
    transactions: 'Review your ledger by day, month, or calendar.',
    stats: 'Explore income and spending across categories.',
    budgets: 'Set limits and create rules that fit your habits.',
    settings: 'Control local backups, privacy, and reminders.',
  };
  const tone = noticeTone(notice);
  const toneStyle = tone === 'error'
    ? styles.noticeError
    : tone === 'warning'
      ? styles.noticeWarning
      : styles.noticeSuccess;

  return (
    <ScrollView contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled">
      <View style={styles.pageHeading}><Text style={styles.pageTitle}>{title[screen]}</Text><Text style={styles.pageSubtitle}>{subtitle[screen]}</Text></View>
      {screen === 'more' ? renderMore()
        : screen === 'accounts' ? renderAccounts()
          : screen === 'transactions' ? renderTransactions()
            : screen === 'stats' ? renderStats()
              : screen === 'budgets' ? renderBudgets()
                : renderSettings()}
      {notice ? <Text accessibilityRole="alert" style={[styles.notice, toneStyle]}>{notice}</Text> : null}
    </ScrollView>
  );
}

function Summary({ label, amount }: { label: string; amount: number }): React.JSX.Element {
  const { colors } = useTheme();
  const styles = useFinanceStyles(colors);
  return <View style={styles.summaryCard}><Text style={styles.muted}>{label}</Text><Text numberOfLines={1} style={styles.summaryAmount}>{formatInr(amount)}</Text></View>;
}

function Heading({ title, subtitle }: { title: string; subtitle: string }): React.JSX.Element {
  const { colors } = useTheme();
  const styles = useFinanceStyles(colors);
  return <View style={styles.heading}><Text style={styles.sectionTitle}>{title}</Text><Text style={styles.muted}>{subtitle}</Text></View>;
}

function DisclosureToggle({
  title,
  subtitle,
  expanded,
  onPress,
}: {
  title: string;
  subtitle?: string;
  expanded: boolean;
  onPress: () => void;
}): React.JSX.Element {
  const { colors } = useTheme();
  const styles = useFinanceStyles(colors);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded }}
      onPress={onPress}
      style={styles.disclosureToggle}
    >
      <View style={styles.grow}>
        <Text style={styles.sectionTitle}>{title}</Text>
        {subtitle ? <Text style={styles.muted}>{subtitle}</Text> : null}
      </View>
      <MaterialCommunityIcons name={expanded ? 'chevron-up' : 'chevron-down'} size={21} color={colors.redInk} />
    </Pressable>
  );
}

function Action({ label, onPress, danger = false, disabled = false }: { label: string; onPress: () => void; danger?: boolean; disabled?: boolean }): React.JSX.Element {
  const { colors } = useTheme();
  const styles = useFinanceStyles(colors);
  return <Pressable accessibilityRole="button" disabled={disabled} onPress={onPress} style={[styles.action, danger && styles.actionDanger, disabled && styles.actionDisabled]}><Text style={[styles.actionText, danger && styles.actionDangerText]}>{label}</Text></Pressable>;
}

function Chips<T extends string>({
  values,
  selected,
  onSelect,
  labels,
}: {
  values: T[];
  selected: T;
  onSelect: (value: T) => void;
  labels?: string[];
}): React.JSX.Element {
  const { colors } = useTheme();
  const styles = useFinanceStyles(colors);
  return <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipRow}>{values.map((value, index) => <Pressable key={value} onPress={() => onSelect(value)} style={[styles.chip, selected === value && styles.chipSelected]}><Text style={[styles.chipText, selected === value && styles.chipTextSelected]}>{labels?.[index] ?? value}</Text></Pressable>)}</ScrollView>;
}

function TagSelection({
  tags,
  selected,
  onToggle,
}: {
  tags: string[];
  selected: string[];
  onToggle: (tag: string) => void;
}): React.JSX.Element {
  const { colors } = useTheme();
  const styles = useFinanceStyles(colors);
  return <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipRow}>{tags.map((tag) => {
    const active = selected.includes(tag);
    return <Pressable key={tag} onPress={() => onToggle(tag)} style={[styles.chip, active && styles.chipSelected]}><Text style={[styles.chipText, active && styles.chipTextSelected]}>#{tag}</Text></Pressable>;
  })}</ScrollView>;
}

function TransactionLine({
  transaction,
  data,
  onFlag,
}: {
  transaction: Transaction;
  data: AppData;
  onFlag: (id: string, field: 'isStarred' | 'isRecurring') => void;
}): React.JSX.Element {
  const { colors } = useTheme();
  const styles = useFinanceStyles(colors);
  const MUTED = colors.muted;
  const account = data.accounts.find((item) => item.id === transaction.accountId)?.name ?? 'Account';
  return (
    <View style={styles.ledgerRow}>
      <View style={styles.grow}><Text style={styles.title}>{transaction.merchant}</Text><Text style={styles.muted}>{transaction.category} · {account} · {transaction.source}</Text><Text style={styles.muted}>{transaction.date}{transaction.tags.length ? ` · ${transaction.tags.map((tag) => `#${tag}`).join(' ')}` : ''}</Text></View>
      <Text numberOfLines={1} style={[styles.amount, transaction.type === 'Credit' && styles.creditText]}>{transaction.type === 'Credit' ? '+' : '−'}{formatInr(transaction.amount)}</Text>
      <Pressable accessibilityLabel={transaction.isStarred ? 'Unstar template' : 'Star template'} onPress={() => onFlag(transaction.id, 'isStarred')}><MaterialCommunityIcons name={transaction.isStarred ? 'star' : 'star-outline'} size={19} color={colors.amberInk} /></Pressable>
      <Pressable accessibilityLabel={transaction.isRecurring ? 'Remove recurring flag' : 'Mark recurring'} onPress={() => onFlag(transaction.id, 'isRecurring')}><MaterialCommunityIcons name={transaction.isRecurring ? 'repeat' : 'repeat-off'} size={19} color={MUTED} /></Pressable>
    </View>
  );
}

function noticeTone(message: string): 'error' | 'warning' | 'success' {
  if (/^(Enter |Choose |A card cannot|Transfer exceeds|Export failed|Import failed|Could not)/.test(message)) return 'error';
  if (/already|within 5 seconds/i.test(message)) return 'warning';
  return 'success';
}

function createFinanceStyles(colors: ThemePalette) {
  const GREEN = colors.green;
  const GREEN_STRONG = colors.greenStrong;
  const MUTED = colors.muted;
  const INK = colors.ink;
  const SURFACE = colors.surface;
  const SUBTLE_SURFACE = colors.subtleSurface;
  const BORDER = colors.line;
  const DIVIDER = colors.divider;
  const GREEN_SOFT = colors.greenSoft;
  const DANGER = colors.expense;
  const DANGER_SOFT = colors.expenseSoft;
  const WARNING = colors.warning;
  const WARNING_SOFT = colors.warningSoft;
  const INCOME = colors.income;
  const INCOME_SOFT = colors.incomeSoft;
  return StyleSheet.create({
  page: { paddingHorizontal: 16, paddingTop: 24, paddingBottom: 40, gap: 20, width: '100%', maxWidth: 1050, alignSelf: 'center' },
  pageHeading: { marginBottom: 2 },
  pageTitle: { color: INK, fontSize: 25, fontWeight: '800', letterSpacing: -0.5 },
  pageSubtitle: { color: MUTED, fontSize: 13, lineHeight: 20, marginTop: 5 },
  card: { backgroundColor: SURFACE, borderRadius: 18, borderWidth: 1, borderColor: BORDER, padding: 16, gap: 12, shadowColor: GREEN, shadowOpacity: 0.035, shadowRadius: 9, shadowOffset: { width: 0, height: 3 }, elevation: 1 },
  monthlyReportCard: { borderTopWidth: 3, borderTopColor: GREEN_STRONG },
  reportSection: { gap: 8, paddingTop: 10, borderTopWidth: 1, borderTopColor: DIVIDER },
  reportLine: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  reportBudget: { gap: 2 },
  reportAttachmentToggle: { flexDirection: 'row', alignItems: 'center', gap: 9, minHeight: 40, paddingHorizontal: 4 },
  reportRecipientStack: { flexDirection: 'column', alignItems: 'stretch' },
  checkbox: { width: 20, height: 20, borderRadius: 6, borderWidth: 1.5, borderColor: BORDER, alignItems: 'center', justifyContent: 'center' },
  checkboxChecked: { backgroundColor: GREEN_STRONG, borderColor: GREEN_STRONG },
  reportSentLabel: { color: colors.income, fontSize: 11, fontWeight: '800', textAlign: 'center' },
  insightsCard: { backgroundColor: SURFACE, borderRadius: 18, borderWidth: 1, borderColor: BORDER, borderTopWidth: 3, borderTopColor: GREEN_STRONG, padding: 16, gap: 11 },
  insightsHeader: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 2 },
  insightsHeaderIcon: { width: 36, height: 36, borderRadius: 12, backgroundColor: GREEN_SOFT, alignItems: 'center', justifyContent: 'center' },
  insightsLocalTag: { color: GREEN, backgroundColor: GREEN_SOFT, borderRadius: 8, paddingHorizontal: 8, paddingVertical: 5, fontSize: 8, fontWeight: '900', letterSpacing: 0.5 },
  insightRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, padding: 11, backgroundColor: SUBTLE_SURFACE, borderRadius: 13, borderWidth: 1, borderColor: BORDER },
  insightIcon: { width: 30, height: 30, borderRadius: 10, backgroundColor: SURFACE, alignItems: 'center', justifyContent: 'center' },
  insightCopy: { flex: 1, minWidth: 0, gap: 3 },
  insightLabel: { color: MUTED, fontSize: 10, fontWeight: '800', letterSpacing: 0.35 },
  insightValue: { color: INK, fontSize: 13, fontWeight: '800', fontVariant: ['tabular-nums'] },
  insightValueMuted: { color: MUTED, fontSize: 13, fontWeight: '800' },
  insightDetail: { color: MUTED, fontSize: 10, lineHeight: 15 },
  insightGuidance: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, padding: 11, backgroundColor: colors.blueSoft, borderRadius: 12 },
  insightGuidanceText: { flex: 1, minWidth: 150, color: colors.blueInk, fontSize: 10, lineHeight: 15 },
  insightAction: { minHeight: 36, justifyContent: 'center', paddingHorizontal: 7 },
  insightActionText: { color: GREEN, fontSize: 10, fontWeight: '900' },
  insightFootnote: { color: MUTED, fontSize: 9, lineHeight: 14, textAlign: 'center' },
  insightDetailRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 8, paddingVertical: 5 },
  localHint: { borderWidth: 1, borderColor: BORDER, borderRadius: 10, paddingHorizontal: 10, paddingVertical: 8, backgroundColor: GREEN_SOFT },
  localHintText: { color: GREEN, fontSize: 10, lineHeight: 15, fontWeight: '700' },
  duplicateWarning: { gap: 8, padding: 13, borderRadius: 13, borderWidth: 1, borderColor: colors.warning, backgroundColor: WARNING_SOFT },
  duplicateWarningTitle: { color: WARNING, fontSize: 12, fontWeight: '900' },
  duplicateWarningText: { color: INK, fontSize: 11, lineHeight: 16 },
  duplicateActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  disclosureToggle: { minHeight: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, paddingVertical: 4 },
  disclosureContent: { gap: 12 },
  filterControls: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  filterPanel: { gap: 10, padding: 12, backgroundColor: SUBTLE_SURFACE, borderWidth: 1, borderColor: BORDER, borderRadius: 12 },
  secondaryToggle: { minHeight: 40, flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: 6, paddingHorizontal: 9, borderWidth: 1, borderColor: BORDER, borderRadius: 10, backgroundColor: SUBTLE_SURFACE },
  savingsGoalCard: { gap: 9, padding: 13, backgroundColor: SUBTLE_SURFACE, borderWidth: 1, borderColor: BORDER, borderRadius: 14 },
  savingsGoalHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  savingsGoalPercent: { color: GREEN, fontSize: 12, fontWeight: '900', fontVariant: ['tabular-nums'] },
  savingsGoalTrack: { height: 9, borderRadius: 6, backgroundColor: DIVIDER, overflow: 'hidden' },
  savingsGoalProgress: { height: '100%', borderRadius: 6, backgroundColor: GREEN_STRONG },
  savingsGoalQuickActions: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 7 },
  savingsGoalQuickButton: { minHeight: 40, justifyContent: 'center', paddingHorizontal: 11, borderRadius: 10, borderWidth: 1, borderColor: BORDER, backgroundColor: GREEN_SOFT },
  savingsGoalQuickText: { color: GREEN, fontSize: 10, fontWeight: '800' },
  savingsGoalAmountInput: { flex: 1, minWidth: 115 },
  resetFilters: { minHeight: 38, flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: 6, paddingHorizontal: 10, borderWidth: 1, borderColor: BORDER, borderRadius: 10, backgroundColor: GREEN_SOFT },
  resetFiltersText: { color: GREEN, fontSize: 10, fontWeight: '800' },
  heading: { gap: 3, marginBottom: 2 },
  headingRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  sectionTitle: { color: INK, fontSize: 16, fontWeight: '800' },
  title: { color: INK, fontSize: 13, fontWeight: '700' },
  muted: { color: MUTED, fontSize: 11, lineHeight: 17 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  half: { flex: 1, minWidth: 120 },
  grow: { flex: 1, gap: 2 },
  input: { minHeight: 44, borderWidth: 1, borderColor: BORDER, borderRadius: 11, paddingHorizontal: 12, paddingVertical: 10, color: INK, fontSize: 13, backgroundColor: SUBTLE_SURFACE },
  label: { color: MUTED, fontSize: 10, fontWeight: '800', letterSpacing: 0.8 },
  action: { minHeight: 44, paddingHorizontal: 15, borderRadius: 11, borderWidth: 1, borderColor: BORDER, backgroundColor: SUBTLE_SURFACE, alignItems: 'center', justifyContent: 'center' },
  actionDisabled: { opacity: 0.45 },
  actionText: { color: INK, fontSize: 12, fontWeight: '800' },
  actionDanger: { backgroundColor: DANGER_SOFT },
  actionDangerText: { color: DANGER },
  actionRow: { flexDirection: 'row', gap: 9, flexWrap: 'wrap' },
  chipRow: { flexDirection: 'row', gap: 7, alignItems: 'center' },
  chip: { minHeight: 38, justifyContent: 'center', paddingHorizontal: 12, paddingVertical: 8, borderRadius: 18, borderWidth: 1, borderColor: BORDER, backgroundColor: SURFACE },
  chipSelected: { backgroundColor: GREEN_STRONG, borderColor: GREEN_STRONG },
  chipText: { color: MUTED, fontSize: 11, fontWeight: '700' },
  chipTextSelected: { color: colors.onGreen },
  colorRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 9, alignItems: 'center' },
  colorSwatch: { width: 25, height: 25, borderRadius: 13, borderWidth: 2, borderColor: SURFACE },
  colorSwatchSelected: { borderColor: INK },
  summaryRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 9 },
  summaryCard: { flex: 1, minWidth: 94, backgroundColor: SURFACE, borderRadius: 15, borderWidth: 1, borderColor: BORDER, padding: 12, gap: 6, shadowColor: GREEN, shadowOpacity: 0.03, shadowRadius: 7, shadowOffset: { width: 0, height: 2 }, elevation: 1 },
  summaryAmount: { color: INK, fontSize: 16, fontWeight: '800', fontVariant: ['tabular-nums'] },
  amount: { color: INK, fontSize: 12, fontWeight: '800', textAlign: 'right', fontVariant: ['tabular-nums'] },
  accountIcon: { width: 32, height: 32, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  itemRow: { flexDirection: 'row', alignItems: 'center', gap: 9, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: DIVIDER },
  selectedRow: { backgroundColor: GREEN_SOFT },
  smallButton: { minWidth: 40, minHeight: 40, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 8 },
  smallButtonText: { color: MUTED, fontSize: 10, fontWeight: '800' },
  notice: { borderRadius: 11, padding: 12, fontSize: 12, lineHeight: 18, borderWidth: 1 },
  noticeSuccess: { backgroundColor: INCOME_SOFT, borderColor: BORDER, color: INCOME },
  noticeWarning: { backgroundColor: WARNING_SOFT, borderColor: BORDER, color: WARNING },
  noticeError: { backgroundColor: DANGER_SOFT, borderColor: BORDER, color: DANGER },
  emptyState: { minHeight: 72, color: MUTED, backgroundColor: SUBTLE_SURFACE, borderWidth: 1, borderColor: BORDER, borderRadius: 14, paddingHorizontal: 15, paddingVertical: 16, textAlign: 'center', lineHeight: 18, overflow: 'hidden' },
  destinationRow: { minHeight: 64, flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: DIVIDER },
  iconBox: { width: 40, height: 40, borderRadius: 13, backgroundColor: SUBTLE_SURFACE, alignItems: 'center', justifyContent: 'center' },
  segmentRow: { flexDirection: 'row', backgroundColor: SUBTLE_SURFACE, padding: 4, borderRadius: 12 },
  segment: { flex: 1, minHeight: 44, paddingVertical: 9, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
  segmentActive: { backgroundColor: SURFACE, shadowColor: GREEN, shadowOpacity: 0.07, shadowRadius: 4, shadowOffset: { width: 0, height: 1 }, elevation: 1 },
  segmentText: { color: MUTED, fontSize: 11, fontWeight: '700' },
  segmentTextActive: { color: GREEN },
  fab: { width: 40, height: 40, borderRadius: 20, backgroundColor: GREEN_STRONG, alignItems: 'center', justifyContent: 'center' },
  quickCard: { backgroundColor: SUBTLE_SURFACE, borderWidth: 1, borderColor: BORDER, padding: 12, borderRadius: 13, gap: 10 },
  quickSplitRow: { gap: 8, paddingBottom: 9, borderBottomWidth: 1, borderBottomColor: DIVIDER },
  monthStepper: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 8 },
  stepperText: { color: MUTED, fontSize: 11, fontWeight: '800' },
  calendarGrid: { flexDirection: 'row', flexWrap: 'wrap' },
  calendarCell: { width: '14.2857%', minHeight: 49, padding: 3, alignItems: 'center', justifyContent: 'center' },
  calendarHeader: { minHeight: 27, color: MUTED, fontSize: 10, fontWeight: '800' },
  calendarDay: { borderWidth: 1, borderColor: BORDER, borderRadius: 8 },
  calendarSelected: { borderColor: GREEN, backgroundColor: GREEN_SOFT },
  calendarDate: { color: INK, fontSize: 10, fontWeight: '700', fontVariant: ['tabular-nums'] },
  calendarIncome: { color: colors.income, fontSize: 8, fontVariant: ['tabular-nums'] },
  calendarExpense: { color: DANGER, fontSize: 8, fontVariant: ['tabular-nums'] },
  chartWrap: { minHeight: 206, alignItems: 'center', justifyContent: 'center', position: 'relative' },
  chartCenter: { position: 'absolute', alignItems: 'center', maxWidth: 120 },
  chartTotal: { color: INK, fontSize: 13, fontWeight: '800', textAlign: 'center', fontVariant: ['tabular-nums'] },
  legendDot: { width: 11, height: 11, borderRadius: 6 },
  progressTrack: { height: 7, backgroundColor: DIVIDER, borderRadius: 5, overflow: 'hidden', marginTop: 6 },
  progressFill: { height: '100%', borderRadius: 5, backgroundColor: GREEN_STRONG },
  budgetRow: { paddingVertical: 11, borderTopWidth: 1, borderTopColor: DIVIDER, gap: 7 },
  alertText: { color: DANGER },
  warnText: { color: WARNING },
  textButton: { minHeight: 36, alignSelf: 'flex-end', justifyContent: 'center', paddingHorizontal: 8 },
  textButtonText: { color: DANGER, fontSize: 10, fontWeight: '700' },
  settingRow: { minHeight: 56, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8, paddingVertical: 11, borderTopWidth: 1, borderTopColor: DIVIDER },
  toggleText: { color: GREEN, fontSize: 12, fontWeight: '900' },
  ledgerRow: { flexDirection: 'row', alignItems: 'center', gap: 9, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: DIVIDER },
  creditText: { color: colors.income },
  });
}

const financeStylesCache = new WeakMap<ThemePalette, ReturnType<typeof createFinanceStyles>>();

function useFinanceStyles(colors: ThemePalette): ReturnType<typeof createFinanceStyles> {
  return useMemo(() => {
    const cached = financeStylesCache.get(colors);
    if (cached) return cached;
    const styles = createFinanceStyles(colors);
    financeStylesCache.set(colors, styles);
    return styles;
  }, [colors]);
}
