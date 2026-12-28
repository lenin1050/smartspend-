import { StatusBar } from 'expo-status-bar';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useFocusEffect, useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import * as Crypto from 'expo-crypto';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
  type ScrollViewInstance,
} from 'react-native';
import { createDemoData } from './src/data/demoData';
import { useAppData } from './src/context/AppDataContext';
import { FinanceTools, FinanceToolScreen, FinanceToolTarget } from './src/components/FinanceTools';
import {
  answerLocalCoachQuestion,
  createSmsTransaction,
  formatInr,
  makeTransaction,
  parseSmsMessages,
  parseReceiptText,
} from './src/services/offlineFinanceService';
import { accountForSms, categoryFromMerchantRules, createEmptyAppData, findDuplicateTransaction, getAccountBalance } from './src/services/financeData';
import { scoreRecentDuplicate } from './src/services/duplicateEntry';
import { getPreviousMonth } from './src/services/monthlyReport';
import { getSmartFinancialInsights } from './src/services/smartInsights';
import {
  AUTO_FILL_CONFIDENCE,
  getOfflineActionableInsights,
  getOfflineTransactionSuggestions,
  recordOfflineLearningForTransactions,
  SUGGESTION_CONFIDENCE,
} from './src/services/offlineMlEngine';
import { parseTransactionTags, splitTransactionAmounts } from './src/services/transactionEntries';
import { useTheme } from './src/theme/ThemeProvider';
import type { ThemePalette } from './src/theme/palette';
import {
  AppData,
  CATEGORIES,
  ChatMessage,
  INCOME_CATEGORIES,
  OfflineParsedTransactionSuggestion,
  ReceiptBill,
  Transaction,
  TransactionType,
} from './src/types';

type TabKey = 'dashboard' | 'sms' | 'bills' | 'coach' | FinanceToolScreen;
type TabHref = `/(tabs)/${TabKey}`;
const SAMPLE_SMS = [
  {
    label: 'HDFC · Food delivery',
    text: 'HDFC Bank: Rs.684.00 debited from A/c XX1042 on 09-Dec-2026 to SWIGGY. Avl bal Rs.24,520.',
  },
  {
    label: 'SBI · Groceries',
    text: 'SBI: Your A/c XX7312 debited by INR 2,460.00 on 08-12-2026 at DMART. UPI Ref 612345678901.',
  },
  {
    label: 'ICICI · Credit',
    text: 'ICICI Bank: INR 45,000.00 credited to account XX2381 on 10/12/2026 towards SALARY.',
  },
];

const QUICK_PROMPTS = [
  'Where am I overspending?',
  'How much can I spend today?',
  'Upcoming bills',
  'Savings goal ETA',
];

const SAMPLE_RECEIPT_OCR = `The Corner Cafe
Date: 10-Dec-2026
Cappuccino ₹240.00
Avocado toast ₹390.00
Chocolate brownie ₹180.00
Reusable coffee cup ₹450.00
Grand Total ₹1,260.00`;

const NAV_ITEMS: Array<{ key: TabKey; label: string; shortLabel: string; icon: keyof typeof MaterialCommunityIcons.glyphMap; href: TabHref }> = [
  { key: 'dashboard', label: 'Overview', shortLabel: 'Home', icon: 'view-dashboard-outline', href: '/(tabs)/dashboard' },
  { key: 'transactions', label: 'Transactions', shortLabel: 'Ledger', icon: 'format-list-bulleted', href: '/(tabs)/transactions' },
  { key: 'stats', label: 'Stats', shortLabel: 'Stats', icon: 'chart-donut', href: '/(tabs)/stats' },
  { key: 'sms', label: 'SMS Tracker', shortLabel: 'SMS', icon: 'message-text-outline', href: '/(tabs)/sms' },
  { key: 'bills', label: 'Bills & Entry', shortLabel: 'Bills', icon: 'receipt-text-outline', href: '/(tabs)/bills' },
  { key: 'coach', label: 'Smart Coach', shortLabel: 'Coach', icon: 'chart-timeline-variant', href: '/(tabs)/coach' },
  { key: 'more', label: 'More', shortLabel: 'More', icon: 'dots-horizontal-circle-outline', href: '/(tabs)/more' },
];

function todayString(): string {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function displayDate(value: string): string {
  const date = new Date(`${value.slice(0, 10)}T12:00:00`);
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
}

function normalizeDescription(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function descriptionMatchesTransaction(description: string, transaction: Transaction): boolean {
  const normalized = normalizeDescription(description);
  if (normalized.length < 3) return false;
  const merchant = normalizeDescription(transaction.merchant);
  const notes = normalizeDescription(transaction.notes);
  const merchantMatches = merchant.length >= 3
    && (normalized === merchant || normalized.includes(merchant) || merchant.includes(normalized));
  const notesMatch = notes.length >= 3 && (normalized.includes(notes) || notes.includes(normalized));
  return merchantMatches || notesMatch;
}

function newMessage(role: ChatMessage['role'], text: string): ChatMessage {
  return {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    role,
    text,
    createdAt: new Date().toISOString(),
  };
}

export default function App({ activeTab }: { activeTab: TabKey }) {
  const { mode, colors } = useTheme();
  const COLORS = colors;
  const styles = useAppStyles(colors);
  const {
    data,
    hydrated,
    passcodeUnlocked,
    unlockApp,
    storageMessage,
    updateData: applyData,
    smsSyncing,
    smsMessage,
    smsMessageTone,
    smsSuggestions,
    acceptSmsSuggestion,
    dismissSmsSuggestion,
    syncInboxSms,
  } = useAppData();
  const router = useRouter();
  const [lockInput, setLockInput] = useState('');
  const [lockError, setLockError] = useState('');
  const [quickAddAmount, setQuickAddAmount] = useState('');
  const [quickAddType, setQuickAddType] = useState<TransactionType>('Debit');
  const [quickAddCategory, setQuickAddCategory] = useState<string>('Food & Dining');
  const [quickAddCategoryExplicit, setQuickAddCategoryExplicit] = useState(false);
  const [quickAddAccountId, setQuickAddAccountId] = useState('');
  const [quickAddAccountExplicit, setQuickAddAccountExplicit] = useState(false);
  const [quickAddNote, setQuickAddNote] = useState('');
  const [quickAddTagDraft, setQuickAddTagDraft] = useState('');
  const [quickAddTags, setQuickAddTags] = useState<string[]>([]);
  const [showQuickAddDetails, setShowQuickAddDetails] = useState(false);
  const [showQuickAddTags, setShowQuickAddTags] = useState(false);
  const [pastedSmsSuggestions, setPastedSmsSuggestions] = useState<OfflineParsedTransactionSuggestion[]>([]);
  const [dismissedDailyReminderDate, setDismissedDailyReminderDate] = useState('');
  const [quickAddFeedback, setQuickAddFeedback] = useState<{ message: string; tone: 'error' | 'success' | 'warning' } | null>(null);
  const [pendingDuplicate, setPendingDuplicate] = useState<{
    transactions: Transaction[];
    origin: 'quick-add' | 'bill-entry';
    reason: string;
  } | null>(null);
  const { width } = useWindowDimensions();
  const wide = width >= 760;
  const reportReminderCurrentMonth = todayString().slice(0, 7);
  const reportReminderPreviousMonth = getPreviousMonth(reportReminderCurrentMonth);
  const reportReminderDay = Number(todayString().slice(8, 10));
  const showMonthlyReportReminder = hydrated
    && reportReminderDay <= 3
    && data.settings.monthlyReportSentMonth !== reportReminderPreviousMonth
    && data.settings.monthlyReportReminderDismissedMonth !== reportReminderCurrentMonth;
  const showDailyReminder = hydrated
    && data.settings.dailyReminderEnabled
    && !data.transactions.some((transaction) => transaction.date === todayString())
    && dismissedDailyReminderDate !== todayString();
  const chatScrollRef = useRef<ScrollViewInstance | null>(null);

  useEffect(() => {
    if (!quickAddFeedback) return;
    const timer = setTimeout(() => setQuickAddFeedback(null), 2400);
    return () => clearTimeout(timer);
  }, [quickAddFeedback]);

  useFocusEffect(
    useCallback(() => {
      if (activeTab === 'sms') void syncInboxSms();
    }, [activeTab, syncInboxSms]),
  );

  useEffect(() => {
    if (activeTab === 'coach') {
      const timer = setTimeout(() => chatScrollRef.current?.scrollToEnd({ animated: true }), 80);
      return () => clearTimeout(timer);
    }
    return undefined;
  }, [activeTab, data.chatHistory]);

  const recentTransactions = useMemo(
    () => [...data.transactions].sort((left, right) => right.date.localeCompare(left.date)).slice(0, 5),
    [data.transactions],
  );
  const availableBalance = useMemo(
    () => data.accounts.reduce((sum, account) => account.group === 'Cards' ? sum : sum + getAccountBalance(account, data), 0),
    [data.accounts, data.transactions, data.transfers],
  );
  const dailySafeToSpend = useMemo(
    () => getSmartFinancialInsights(data.transactions, data.budgets).dailySafeToSpend,
    [data.transactions, data.budgets],
  );
  const coachInsights = useMemo(
    () => getOfflineActionableInsights(data.transactions, data.budgets, data.recurringBills, data.savingsGoals),
    [data.transactions, data.budgets, data.recurringBills, data.savingsGoals],
  );

  const quickAddCategoryOptions = useMemo(
    () => quickAddType === 'Debit'
      ? [...CATEGORIES, ...data.customCategories.filter((item) => item.type === 'Expense').map((item) => item.name)]
      : [...INCOME_CATEGORIES, ...data.customCategories.filter((item) => item.type === 'Income').map((item) => item.name)],
    [data.customCategories, quickAddType],
  );
  const quickAddHistoryMatch = useMemo(
    () => [...data.transactions]
      .filter((transaction) => transaction.type === quickAddType && descriptionMatchesTransaction(quickAddNote, transaction))
      .sort((left, right) => right.date.localeCompare(left.date))[0] ?? null,
    [data.transactions, quickAddNote, quickAddType],
  );
  const quickAddMlHints = useMemo(
    () => getOfflineTransactionSuggestions(
      quickAddNote,
      data.accounts,
      data.offlineLearning,
      { amount: Number(quickAddAmount.replace(/,/g, '')) || undefined, hour: new Date().getHours() },
    ),
    [data.accounts, data.offlineLearning, quickAddAmount, quickAddNote],
  );
  const suggestedQuickAddCategory = quickAddHistoryMatch
    && quickAddCategoryOptions.includes(quickAddHistoryMatch.category)
    ? quickAddHistoryMatch.category
    : quickAddMlHints.category.confidence >= SUGGESTION_CONFIDENCE
      && quickAddCategoryOptions.includes(quickAddMlHints.category.value)
      ? quickAddMlHints.category.value
      : '';
  const matchingQuickAddRuleCategory = categoryFromMerchantRules(quickAddNote, data.merchantRules);
  const suggestedQuickAddAccountId = quickAddHistoryMatch
    && data.accounts.some((account) => account.id === quickAddHistoryMatch.accountId)
    ? quickAddHistoryMatch.accountId
    : quickAddMlHints.account.confidence >= AUTO_FILL_CONFIDENCE
      && data.accounts.some((account) => account.id === quickAddMlHints.account.value)
      ? quickAddMlHints.account.value
      : '';
  const selectedQuickAddCategory = quickAddCategoryExplicit
    ? quickAddCategory
    : matchingQuickAddRuleCategory
      ?? (quickAddHistoryMatch && quickAddCategoryOptions.includes(quickAddHistoryMatch.category)
        ? quickAddHistoryMatch.category
        : quickAddMlHints.category.confidence >= AUTO_FILL_CONFIDENCE && quickAddCategoryOptions.includes(quickAddMlHints.category.value)
          ? quickAddMlHints.category.value
          : quickAddCategory);
  const fallbackQuickAddAccountId = data.accounts.some((account) => account.id === quickAddAccountId)
    ? quickAddAccountId
    : data.settings.defaultAccountId;
  const selectedQuickAddAccountId = !quickAddAccountExplicit && suggestedQuickAddAccountId
    ? suggestedQuickAddAccountId
    : fallbackQuickAddAccountId;
  function updateData(updater: (current: AppData) => AppData): void {
    applyData(updater);
  }

  function navigateFinanceTool(target: FinanceToolTarget): void {
    router.navigate(`/(tabs)/${target}` as TabHref);
  }

  async function attemptUnlock(): Promise<void> {
    try {
      const digest = await Crypto.digestStringAsync(
        Crypto.CryptoDigestAlgorithm.SHA256,
        `${data.settings.passcodeSalt}:${lockInput}`,
      );
      if (digest !== data.settings.passcodeHash) {
        setLockError('That passcode did not match.');
        return;
      }
      unlockApp();
      setLockInput('');
      setLockError('');
    } catch (error) {
      setLockError(`Could not verify passcode: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  function loadDemo(): void {
    const demo = createDemoData();
    updateData((current) => ({
      ...current,
      accounts: [...current.accounts, ...demo.accounts.filter((account) => !current.accounts.some((item) => item.id === account.id))],
      transactions: demo.transactions,
      receipts: demo.receipts,
    }));
  }

  function clearAll(): void {
    updateData(createEmptyAppData);
  }

  function addTransaction(transaction: Transaction, allowExistingDuplicate = false): boolean {
    const duplicate = allowExistingDuplicate ? undefined : findDuplicateTransaction(data.transactions, transaction);
    if (duplicate) {
      setBillStatus('A matching transaction already exists for this account, date, and amount.');
      return false;
    }
    updateData((current) => ({
      ...current,
      transactions: [transaction, ...current.transactions],
      customTags: [...new Set([...current.customTags, ...transaction.tags])],
      offlineLearning: recordOfflineLearningForTransactions(current.offlineLearning, [transaction]),
    }));
    return true;
  }

  function addReceipt(receipt: ReceiptBill, fallbackNotice = ''): void {
    const wastefulItems = receipt.items.filter((item) => item.isWasteful);
    const learnedCategory = getOfflineTransactionSuggestions(
      receipt.merchant,
      data.accounts,
      data.offlineLearning,
      { amount: receipt.total },
    ).category;
    const expenseCategories = [
      ...CATEGORIES,
      ...data.customCategories.filter((item) => item.type === 'Expense').map((item) => item.name),
    ];
    const category = categoryFromMerchantRules(receipt.merchant, data.merchantRules)
      ?? (learnedCategory.confidence >= AUTO_FILL_CONFIDENCE && expenseCategories.includes(learnedCategory.value)
        ? learnedCategory.value
        : undefined)
      ?? (/market|grocery|mart|basket/i.test(receipt.merchant)
      ? 'Groceries'
      : 'Food & Dining');
    const transaction = makeTransaction({
      merchant: receipt.merchant,
      amount: receipt.total,
      date: receipt.date,
      category,
      source: 'Bill Scan',
      accountId: receipt.accountId,
      tags: [],
      isWasteful: wastefulItems.length > 0,
      wastefulReason: wastefulItems.length
        ? `${wastefulItems.length} receipt item${wastefulItems.length > 1 ? 's are' : ' is'} flagged for review.`
        : '',
      notes: `${receipt.items.length} receipt line items`,
    });
    if (findDuplicateTransaction(data.transactions, transaction)) {
      setBillStatus(`${receipt.merchant} looks like a duplicate receipt entry and was not added again.`);
      return;
    }
    updateData((current) => ({
      ...current,
      receipts: [receipt, ...current.receipts],
      transactions: [transaction, ...current.transactions],
      offlineLearning: recordOfflineLearningForTransactions(current.offlineLearning, [transaction]),
    }));
    setBillStatus(fallbackNotice || `${receipt.merchant} added — ${receipt.items.length} line items categorized.`);
  }

  const [smsText, setSmsText] = useState('');
  const [smsBusy, setSmsBusy] = useState(false);
  const [smsStatus, setSmsStatus] = useState('');
  const [smsError, setSmsError] = useState('');

  async function handleSmsParse(): Promise<void> {
    const messages = smsText.split(/\n+/).map((text) => text.trim()).filter(Boolean);
    if (!messages.length) {
      setSmsError('Paste at least one bank transaction message to get started.');
      return;
    }
    setSmsBusy(true);
    setSmsError('');
    setSmsStatus('');
    try {
      const parsed = await parseSmsMessages(messages, data.merchantRules, data.offlineLearning);
      const candidates = parsed.flatMap((item, index) => item.amount > 0 && (item.confidence ?? 0) >= SUGGESTION_CONFIDENCE
        ? [{
          transaction: createSmsTransaction(item, accountForSms(data, messages[index])),
          confidence: item.confidence ?? 0,
          reasons: item.reasons ?? [],
        }]
        : []);
      const highConfidence = candidates.filter((item) => item.confidence >= AUTO_FILL_CONFIDENCE);
      const mediumConfidence = candidates.filter((item) => item.confidence < AUTO_FILL_CONFIDENCE);
      setPastedSmsSuggestions(mediumConfidence);
      const seen = [...data.transactions];
      const transactions = highConfidence.map((item) => item.transaction).filter((transaction) => {
        if (findDuplicateTransaction(seen, transaction)) return false;
        seen.push(transaction);
        return true;
      });
      if (!transactions.length) {
        if (mediumConfidence.length) {
          setSmsStatus(`${mediumConfidence.length} message${mediumConfidence.length === 1 ? '' : 's'} need review before tracking.`);
          return;
        }
        setSmsError(candidates.length
          ? 'Those transactions are already in your ledger.'
          : 'No transaction amount was found. Try a message containing an amount such as Rs. 500.00.');
        return;
      }
      updateData((current) => ({
        ...current,
        transactions: [...transactions, ...current.transactions],
        offlineLearning: recordOfflineLearningForTransactions(current.offlineLearning, transactions),
      }));
      setSmsStatus(`${transactions.length} high-confidence transaction${transactions.length === 1 ? '' : 's'} tracked locally${mediumConfidence.length ? `; ${mediumConfidence.length} suggestions need review` : ''}.`);
      setSmsText('');
    } finally {
      setSmsBusy(false);
    }
  }

  const [billStatus, setBillStatus] = useState('');
  const [receiptOcrText, setReceiptOcrText] = useState('');
  const [pendingReceipt, setPendingReceipt] = useState<ReceiptBill | null>(null);
  const [manualTitle, setManualTitle] = useState('');
  const [manualAmount, setManualAmount] = useState('');
  const [manualDate, setManualDate] = useState(todayString());
  const [manualCategory, setManualCategory] = useState<string>('Food & Dining');
  const [manualCategoryExplicit, setManualCategoryExplicit] = useState(false);
  const [manualAccountId, setManualAccountId] = useState('');
  const [manualType, setManualType] = useState<TransactionType>('Debit');
  const [manualTags, setManualTags] = useState<string[]>([]);
  const [manualTagDraft, setManualTagDraft] = useState('');
  const [showManualTags, setShowManualTags] = useState(false);
  const [manualSplitEnabled, setManualSplitEnabled] = useState(false);
  const [manualSplits, setManualSplits] = useState<Array<{ id: string; category: string; amount: string }>>([]);
  const [manualNotes, setManualNotes] = useState('');
  const [manualWasteful, setManualWasteful] = useState(false);
  const [manualError, setManualError] = useState('');
  const selectedManualAccountId = data.accounts.some((account) => account.id === manualAccountId)
    ? manualAccountId
    : data.settings.defaultAccountId;

  useEffect(() => {
    if (manualCategoryExplicit || manualType !== 'Debit' || !manualTitle.trim()) return;
    const prediction = getOfflineTransactionSuggestions(
      manualTitle,
      data.accounts,
      data.offlineLearning,
      { amount: Number(manualAmount.replace(/,/g, '')) || undefined },
    );
    const availableCategories = [
      ...CATEGORIES,
      ...data.customCategories.filter((item) => item.type === 'Expense').map((item) => item.name),
    ];
    if (prediction.category.confidence >= AUTO_FILL_CONFIDENCE && availableCategories.includes(prediction.category.value)) {
      setManualCategory(prediction.category.value);
    }
  }, [data.accounts, data.customCategories, data.offlineLearning, manualAmount, manualCategoryExplicit, manualTitle, manualType]);

  function parseReceiptInput(text = receiptOcrText): void {
    setBillStatus('');
    try {
      if (!text.trim()) {
        setBillStatus('Paste receipt OCR text to extract the merchant, date, total, and line items.');
        return;
      }
      const receipt = parseReceiptText(text, selectedManualAccountId, data.offlineLearning);
      if ((receipt.confidence ?? 0) >= AUTO_FILL_CONFIDENCE) {
        setPendingReceipt(null);
        addReceipt(receipt, 'Receipt parsed on-device. Review the extracted items before relying on them.');
        return;
      }
      if ((receipt.confidence ?? 0) >= SUGGESTION_CONFIDENCE) {
        setPendingReceipt(receipt);
        setBillStatus('Suggested receipt details are ready for review before saving.');
        return;
      }
      setPendingReceipt(null);
      setBillStatus('Receipt details were not clear enough to suggest. Try cleaner OCR text.');
    } catch (error) {
      setPendingReceipt(null);
      setBillStatus(`Could not parse receipt text: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  function handleManualTitleChange(value: string): void {
    setManualTitle(value);
  }

  function useSampleReceipt(): void {
    setReceiptOcrText(SAMPLE_RECEIPT_OCR);
    parseReceiptInput(SAMPLE_RECEIPT_OCR);
  }

  function saveManualEntry(): void {
    const amount = Number(manualAmount.replace(/,/g, ''));
    if (!manualTitle.trim()) {
      setManualError('Enter a merchant or bill title.');
      return;
    }
    if (!Number.isFinite(amount) || amount <= 0) {
      setManualError('Enter an amount greater than ₹0.');
      return;
    }
    const [year, month, day] = manualDate.split('-').map(Number);
    const parsedDate = new Date(year, month - 1, day);
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(manualDate) ||
      parsedDate.getFullYear() !== year ||
      parsedDate.getMonth() !== month - 1 ||
      parsedDate.getDate() !== day
    ) {
      setManualError('Use a date in YYYY-MM-DD format.');
      return;
    }
    const tags = parseTransactionTags(manualTags, manualTagDraft);
    const splitAmounts = manualSplitEnabled && manualType === 'Debit'
      ? splitTransactionAmounts(amount, manualSplits)
      : null;
    if (manualSplitEnabled && manualType === 'Debit' && !splitAmounts) {
      setManualError('Split portions must each be above ₹0 and add up to the total amount.');
      return;
    }
    const common = {
      merchant: manualTitle.trim(),
      date: manualDate,
      source: 'Manual' as const,
      type: manualType,
      accountId: selectedManualAccountId,
      tags,
      isWasteful: manualType === 'Debit' && manualWasteful,
      wastefulReason: manualType === 'Debit' && manualWasteful ? 'Marked as avoidable during manual entry.' : '',
      notes: manualNotes.trim(),
    };
    const transactions = splitAmounts
      ? manualSplits.map((portion, index) => makeTransaction({
        ...common,
        amount: splitAmounts[index],
        category: portion.category,
      }))
      : [makeTransaction({
        ...common,
        amount,
        category: categoryFromMerchantRules(manualTitle, data.merchantRules) ?? manualCategory,
      })];

    const accountNames = Object.fromEntries(data.accounts.map((account) => [account.id, account.name]));
    const duplicateMatch = transactions
      .map((transaction) => scoreRecentDuplicate(data.transactions, transaction, accountNames))
      .find((match) => match !== undefined);
    if (duplicateMatch) {
      setPendingDuplicate({ transactions, origin: 'bill-entry', reason: duplicateMatch.reason });
      return;
    }
    if (transactions.length === 1) {
      if (!addTransaction(transactions[0])) return;
    } else {
      for (const transaction of transactions) {
        if (findDuplicateTransaction(data.transactions, transaction)) {
          setManualError('A matching split portion already exists for this account, date, and amount.');
          return;
        }
      }
      updateData((current) => ({
        ...current,
        transactions: [...transactions, ...current.transactions],
        customTags: [...new Set([...current.customTags, ...tags])],
        offlineLearning: recordOfflineLearningForTransactions(current.offlineLearning, transactions),
      }));
    }
    setManualTitle('');
    setManualAmount('');
    setManualNotes('');
    setManualTags([]);
    setManualTagDraft('');
    setShowManualTags(false);
    setManualCategoryExplicit(false);
    setManualSplitEnabled(false);
    setManualSplits([]);
    setManualWasteful(false);
    setManualError('');
    setBillStatus(`${manualType === 'Debit' ? 'Expense' : 'Income'}${transactions.length > 1 ? ` split into ${transactions.length} categories` : ''} and saved on this device.`);
  }

  function saveQuickAdd(): void {
    const amount = Number(quickAddAmount.replace(/,/g, ''));
    if (!Number.isFinite(amount) || amount <= 0) {
      setQuickAddFeedback({ message: 'Enter an amount greater than ₹0.', tone: 'error' });
      return;
    }

    const note = quickAddNote.trim();
    const category = quickAddCategoryExplicit
      ? selectedQuickAddCategory
      : categoryFromMerchantRules(note, data.merchantRules) ?? selectedQuickAddCategory;
    const tags = parseTransactionTags(quickAddTags, quickAddTagDraft);
    const transaction = makeTransaction({
      merchant: note || selectedQuickAddCategory,
      amount,
      date: todayString(),
      category,
      source: 'Manual',
      type: quickAddType,
      accountId: selectedQuickAddAccountId,
      tags,
      isWasteful: false,
      wastefulReason: '',
      notes: note,
    });
    const duplicateMatch = scoreRecentDuplicate(
      data.transactions,
      transaction,
      Object.fromEntries(data.accounts.map((account) => [account.id, account.name])),
    );
    if (duplicateMatch) {
      setPendingDuplicate({ transactions: [transaction], origin: 'quick-add', reason: duplicateMatch.reason });
      return;
    }
    if (!addTransaction(transaction)) {
      setQuickAddFeedback({ message: 'A matching entry already exists for this account, date, and amount.', tone: 'warning' });
      return;
    }

    setQuickAddAmount('');
    setQuickAddNote('');
    setQuickAddTagDraft('');
    setQuickAddTags([]);
    setShowQuickAddTags(false);
    setShowQuickAddDetails(false);
    setQuickAddCategory(category);
    setQuickAddCategoryExplicit(false);
    setQuickAddAccountId(selectedQuickAddAccountId);
    setQuickAddAccountExplicit(false);
    setQuickAddFeedback({
      message: `${quickAddType === 'Debit' ? 'Expense' : 'Income'} saved on this device.`,
      tone: 'success',
    });
  }

  function savePendingDuplicate(): void {
    if (!pendingDuplicate) return;
    const { transactions, origin } = pendingDuplicate;
    if (transactions.length === 1) {
      if (!addTransaction(transactions[0], true)) return;
    } else {
      updateData((current) => ({
        ...current,
        transactions: [...transactions, ...current.transactions],
        customTags: [...new Set([...current.customTags, ...transactions.flatMap((transaction) => transaction.tags)])],
        offlineLearning: recordOfflineLearningForTransactions(current.offlineLearning, transactions),
      }));
    }

    if (origin === 'quick-add') {
      setQuickAddAmount('');
      setQuickAddNote('');
      setQuickAddTagDraft('');
      setQuickAddTags([]);
      setShowQuickAddTags(false);
      setShowQuickAddDetails(false);
      setQuickAddCategory(transactions[0].category);
      setQuickAddCategoryExplicit(false);
      setQuickAddAccountId(transactions[0].accountId);
      setQuickAddAccountExplicit(false);
      setQuickAddFeedback({ message: 'Entry saved anyway on this device.', tone: 'success' });
    } else {
      setManualTitle('');
      setManualAmount('');
      setManualNotes('');
      setManualTags([]);
      setManualTagDraft('');
      setShowManualTags(false);
      setManualSplitEnabled(false);
      setManualSplits([]);
      setManualWasteful(false);
      setManualError('');
      setBillStatus(`${transactions[0].type === 'Debit' ? 'Expense' : 'Income'}${transactions.length > 1 ? ` split into ${transactions.length} categories` : ''} saved anyway on this device.`);
    }
    setPendingDuplicate(null);
  }

  const [chatInput, setChatInput] = useState('');
  function sendChat(text = chatInput): void {
    const question = text.trim();
    if (!question) return;
    setChatInput('');
    const userMessage = newMessage('user', question);
    const answerMessage = newMessage('assistant', answerLocalCoachQuestion(question, data));
    updateData((current) => ({
      ...current,
      chatHistory: [...current.chatHistory, userMessage, answerMessage],
    }));
  }

  function toggleWasteful(id: string): void {
    updateData((current) => ({
      ...current,
      transactions: current.transactions.map((item) => {
        if (item.id !== id) return item;
        const isWasteful = !item.isWasteful;
        return {
          ...item,
          isWasteful,
          wastefulReason: isWasteful
            ? item.wastefulReason || 'Flagged for review. Consider whether this purchase fits your priorities.'
            : '',
        };
      }),
    }));
  }

  function renderHeader(): React.JSX.Element {
    return (
      <View style={[styles.header, wide && styles.wideHeader]}>
        <View style={styles.brandLockup}>
          <Image
            source={require('./assets/trackyo-logo.png')}
            resizeMode="contain"
            accessibilityLabel="Trackyo"
            style={styles.brandLogo}
          />
          {wide ? <Text style={styles.brandCaption}>YOUR MONEY, IN FOCUS</Text> : null}
        </View>
        <View style={styles.localBadge}>
          <View style={styles.onlineDot} />
          <Text style={styles.localBadgeText}>PRIVATE & LOCAL</Text>
        </View>
      </View>
    );
  }

  function renderPageTitle(title: string, subtitle: string): React.JSX.Element {
    return (
      <View style={styles.pageTitle}>
        <Text style={styles.pageHeading}>{title}</Text>
        <Text style={styles.pageSubtitle}>{subtitle}</Text>
      </View>
    );
  }

  function renderDashboard(): React.JSX.Element {
    const categoryUsage = new Map<string, number>();
    const accountUsage = new Map<string, number>();
    data.transactions.forEach((transaction) => {
      if (transaction.type === quickAddType) {
        categoryUsage.set(transaction.category, (categoryUsage.get(transaction.category) ?? 0) + 1);
      }
      accountUsage.set(transaction.accountId, (accountUsage.get(transaction.accountId) ?? 0) + 1);
    });
    const quickAddCategories = [...quickAddCategoryOptions].sort(
      (left, right) => (categoryUsage.get(right) ?? 0) - (categoryUsage.get(left) ?? 0)
        || quickAddCategoryOptions.indexOf(left) - quickAddCategoryOptions.indexOf(right),
    );
    const quickAddAccounts = [...data.accounts].sort(
      (left, right) => (accountUsage.get(right.id) ?? 0) - (accountUsage.get(left.id) ?? 0)
        || data.accounts.indexOf(left) - data.accounts.indexOf(right),
    );
    const commonAmounts = [100, 250, 500, 1000, 2000];
    return (
      <ScrollView contentContainerStyle={[styles.pageContent, wide && styles.widePageContent]} showsVerticalScrollIndicator={false}>
        {renderPageTitle('Your money, at a glance', 'A clearer picture of this month’s spending.')}
        <View style={[styles.heroCard, wide && styles.heroWide]}>
          <View style={styles.heroTopline}>
            <View>
              <Text style={styles.heroEyebrow}>AVAILABLE BALANCE</Text>
              <Text style={styles.heroAmount}>{formatInr(availableBalance)}</Text>
            </View>
            <View style={styles.heroIcon}><MaterialCommunityIcons name="wallet-outline" size={24} color={COLORS.lime} /></View>
          </View>
          <View style={styles.heroDivider} />
          <View style={styles.heroFoot}>
            <Text style={styles.heroFootText}>Daily safe to spend</Text>
            <Text style={styles.heroSafeAmount}>
              {dailySafeToSpend === null ? 'Set a budget to see your allowance' : formatInr(dailySafeToSpend)}
            </Text>
          </View>
        </View>

        <View style={styles.quickAddCard}>
          <View style={styles.quickAddHeader}>
            <Text style={styles.quickAddTitle}>Quick add</Text>
            <Text style={styles.quickAddSubtitle}>Log it without leaving Overview</Text>
          </View>
          <View style={styles.quickAddControls}>
            <View style={styles.quickAddAmountWrap}>
              <Text style={styles.quickAddCurrency}>₹</Text>
              <TextInput
                accessibilityLabel="Quick add amount in INR"
                value={quickAddAmount}
                onChangeText={(value) => {
                  setQuickAddAmount(value);
                  setQuickAddFeedback(null);
                }}
                placeholder="0.00"
                keyboardType="decimal-pad"
                placeholderTextColor={COLORS.placeholder}
                style={styles.quickAddAmountInput}
              />
            </View>
            <View style={styles.quickAddTypeToggle}>
              {(['Debit', 'Credit'] as const).map((type) => (
                <Pressable
                  key={type}
                  accessibilityRole="button"
                  accessibilityState={{ selected: quickAddType === type }}
                  onPress={() => {
                    setQuickAddType(type);
                    setQuickAddCategory(type === 'Debit' ? 'Food & Dining' : 'Salary');
                    setQuickAddCategoryExplicit(false);
                    setQuickAddFeedback(null);
                  }}
                  style={[styles.quickAddTypeButton, quickAddType === type && styles.quickAddTypeButtonActive]}
                >
                  <Text style={[styles.quickAddTypeText, quickAddType === type && styles.quickAddTypeTextActive]}>
                    {type === 'Debit' ? 'Expense' : 'Income'}
                  </Text>
                </Pressable>
              ))}
            </View>
            <Pressable accessibilityRole="button" onPress={saveQuickAdd} style={styles.quickAddButton}>
              <Text style={styles.quickAddButtonText}>Add</Text>
            </Pressable>
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: showQuickAddDetails }}
            onPress={() => {
              const nextExpanded = !showQuickAddDetails;
              setShowQuickAddDetails(nextExpanded);
              if (!nextExpanded) setShowQuickAddTags(false);
            }}
            style={styles.quickAddDetailsToggle}
          >
            <Text style={styles.quickAddDetailsText}>{showQuickAddDetails ? 'Hide details' : 'Add details'}</Text>
            <MaterialCommunityIcons name={showQuickAddDetails ? 'chevron-up' : 'chevron-down'} size={17} color={COLORS.redInk} />
          </Pressable>
          {showQuickAddDetails ? (
            <>
          <View style={styles.quickAddSelectorRow}>
            <Text style={styles.quickAddLabel}>AMOUNT</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.quickAddChoices}>
              {commonAmounts.map((amount) => {
                const active = Number(quickAddAmount.replace(/,/g, '')) === amount;
                return (
                  <Pressable
                    key={amount}
                    accessibilityRole="button"
                    accessibilityLabel={`Set amount to ₹${amount}`}
                    accessibilityState={{ selected: active }}
                    onPress={() => { setQuickAddAmount(String(amount)); setQuickAddFeedback(null); }}
                    style={[styles.filterChip, styles.quickAddChip, active && styles.filterChipActive]}
                  >
                    <Text style={[styles.filterText, active && styles.filterTextActive]}>₹{amount.toLocaleString('en-IN')}</Text>
                  </Pressable>
                );
              })}
            </ScrollView>
          </View>
          <View style={styles.quickAddSelectorRow}>
            <Text style={styles.quickAddLabel}>CATEGORY</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.quickAddChoices}>
              {quickAddCategories.map((category) => (
                <Pressable
                  key={category}
                  accessibilityRole="button"
                  accessibilityState={{ selected: selectedQuickAddCategory === category }}
                  onPress={() => { setQuickAddCategory(category); setQuickAddCategoryExplicit(true); }}
                  style={[styles.filterChip, styles.quickAddChip, selectedQuickAddCategory === category && styles.filterChipActive]}
                >
                  <Text style={[styles.filterText, selectedQuickAddCategory === category && styles.filterTextActive]}>{category}</Text>
                </Pressable>
              ))}
            </ScrollView>
          </View>
          <View style={styles.quickAddSelectorRow}>
            <Text style={styles.quickAddLabel}>ACCOUNT</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.quickAddChoices}>
              {quickAddAccounts.map((account) => (
                <Pressable
                  key={account.id}
                  accessibilityRole="button"
                  accessibilityState={{ selected: selectedQuickAddAccountId === account.id }}
                  onPress={() => { setQuickAddAccountId(account.id); setQuickAddAccountExplicit(true); }}
                  style={[styles.filterChip, styles.quickAddChip, selectedQuickAddAccountId === account.id && styles.filterChipActive]}
                >
                  <Text style={[styles.filterText, selectedQuickAddAccountId === account.id && styles.filterTextActive]}>{account.name}</Text>
                </Pressable>
              ))}
            </ScrollView>
          </View>
          <View style={styles.quickAddNoteWrap}>
            <TextInput
              accessibilityLabel="Quick add note (optional)"
              value={quickAddNote}
              onChangeText={setQuickAddNote}
              placeholder="Note or description (optional)"
              maxLength={80}
              placeholderTextColor={COLORS.placeholder}
              style={styles.quickAddNoteInput}
            />
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: showQuickAddTags }}
            onPress={() => setShowQuickAddTags(!showQuickAddTags)}
            style={styles.quickAddTagToggle}
          >
            <MaterialCommunityIcons name="tag-outline" size={14} color={COLORS.redInk} />
            <Text style={styles.quickAddTagToggleText}>{showQuickAddTags ? 'Hide tags' : 'Add tags (optional)'}</Text>
          </Pressable>
          {showQuickAddTags ? (
            <>
              {data.customTags.length ? (
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.quickAddChips}>
                  {data.customTags.map((tag) => {
                    const selected = quickAddTags.includes(tag);
                    return (
                      <Pressable key={tag} onPress={() => setQuickAddTags(selected ? quickAddTags.filter((item) => item !== tag) : [...quickAddTags, tag])} style={[styles.filterChip, styles.quickAddChip, selected && styles.filterChipActive]}>
                        <Text style={[styles.filterText, selected && styles.filterTextActive]}>#{tag}</Text>
                      </Pressable>
                    );
                  })}
                </ScrollView>
              ) : null}
              <View style={styles.quickAddNoteWrap}>
                <TextInput
                  accessibilityLabel="Quick add tags (optional)"
                  value={quickAddTagDraft}
                  onChangeText={setQuickAddTagDraft}
                  placeholder="Comma-separated, e.g. #trip, shared"
                  placeholderTextColor={COLORS.placeholder}
                  style={styles.quickAddNoteInput}
                />
              </View>
            </>
          ) : null}
          {quickAddHistoryMatch || (
            quickAddMlHints.category.confidence >= SUGGESTION_CONFIDENCE
            && quickAddMlHints.category.confidence < AUTO_FILL_CONFIDENCE
          ) ? (
            <View style={styles.quickAddSuggestion}>
              <Text style={styles.quickAddSuggestionText}>
                {quickAddHistoryMatch
                  ? `Past match: ${quickAddHistoryMatch.merchant}`
                  : `Suggested: ${quickAddMlHints.category.value}`}
                {quickAddHistoryMatch && suggestedQuickAddCategory ? ` · ${suggestedQuickAddCategory}` : ''}
                {quickAddHistoryMatch && suggestedQuickAddAccountId ? ` · ${data.accounts.find((account) => account.id === suggestedQuickAddAccountId)?.name ?? ''}` : ''}
              </Text>
              {quickAddMlHints.category.confidence >= SUGGESTION_CONFIDENCE
                && quickAddMlHints.category.confidence < AUTO_FILL_CONFIDENCE
                && quickAddCategoryOptions.includes(quickAddMlHints.category.value) ? (
                <Text style={styles.suggestedBadge}>Suggested</Text>
              ) : null}
              {(quickAddCategoryExplicit || quickAddAccountExplicit) && (suggestedQuickAddCategory || suggestedQuickAddAccountId)
                || quickAddMlHints.category.confidence >= SUGGESTION_CONFIDENCE
                  && quickAddMlHints.category.confidence < AUTO_FILL_CONFIDENCE ? (
                <Pressable
                  accessibilityRole="button"
                  onPress={() => {
                    if (suggestedQuickAddCategory) setQuickAddCategory(suggestedQuickAddCategory);
                    if (suggestedQuickAddAccountId) setQuickAddAccountId(suggestedQuickAddAccountId);
                    if (!suggestedQuickAddCategory) setQuickAddCategory(quickAddMlHints.category.value);
                    setQuickAddCategoryExplicit(false);
                    setQuickAddAccountExplicit(false);
                  }}
                  style={styles.quickAddSuggestionAction}
                >
                  <Text style={styles.quickAddSuggestionActionText}>Use suggestion</Text>
                </Pressable>
              ) : null}
            </View>
          ) : null}
            </>
          ) : null}
          {quickAddFeedback ? <InlineMessage message={quickAddFeedback.message} tone={quickAddFeedback.tone} /> : null}
        </View>

        <View style={[styles.card, styles.transactionsCard]}>
          <View style={styles.recentTransactionsHeader}>
            <SectionHeading title="Recent transactions" subtitle="Your latest five entries" />
            <Pressable accessibilityRole="button" onPress={() => router.navigate('/(tabs)/transactions')} style={styles.viewAllButton}>
              <Text style={styles.viewAllText}>View all</Text>
              <MaterialCommunityIcons name="arrow-right" size={16} color={COLORS.redInk} />
            </Pressable>
          </View>
          {recentTransactions.length ? recentTransactions.map((transaction) => (
            <TransactionRow key={transaction.id} transaction={transaction} onToggle={() => toggleWasteful(transaction.id)} />
          )) : (
            <EmptyHint
              title="Your spending starts here"
              body="Load review data from More, or track a bank SMS, receipt, or manual expense."
            />
          )}
        </View>
      </ScrollView>
    );
  }

  function renderSmsTracker(): React.JSX.Element {
    function acceptPastedSuggestion(suggestion: OfflineParsedTransactionSuggestion): void {
      if (addTransaction(suggestion.transaction)) {
        setPastedSmsSuggestions((current) => current.filter((item) => item.transaction.id !== suggestion.transaction.id));
        setSmsStatus(`${suggestion.transaction.merchant} added from your local suggestion.`);
      }
    }

    return (
      <ScrollView contentContainerStyle={[styles.pageContent, wide && styles.narrowPageContent]} keyboardShouldPersistTaps="handled">
        {renderPageTitle('Track from your bank SMS', 'Paste debit or credit alerts. We’ll turn them into organized transactions.')}
        <View style={styles.card}>
          <SectionHeading title="Automatic inbox sync" subtitle="On Android, import recent bank alerts from your inbox." />
          <Text style={styles.helperText}>SMS access is requested on startup and when you open this screen. Web and Expo Go keep the manual paste flow available.</Text>
          <Pressable
            disabled={smsSyncing}
            onPress={() => { void syncInboxSms(); }}
            style={[styles.primaryButton, smsSyncing && styles.buttonDisabled]}
          >
            {smsSyncing
              ? <ActivityIndicator size="small" color={COLORS.green} />
              : <MaterialCommunityIcons name="sync" size={18} color={COLORS.green} />}
            <Text style={styles.primaryButtonText}>{smsSyncing ? 'Syncing inbox…' : 'Sync Inbox SMS Now'}</Text>
          </Pressable>
          {smsMessage ? <InlineMessage message={smsMessage} tone={smsMessageTone} /> : null}
          {smsSuggestions.map((suggestion) => (
            <View key={suggestion.transaction.id} style={styles.quickAddSuggestion}>
              <Text style={styles.quickAddSuggestionText}>
                {suggestion.transaction.merchant} · {formatInr(suggestion.transaction.amount)} · {suggestion.transaction.category}
                {suggestion.reasons.length ? ` · ${suggestion.reasons[0]}` : ''}
              </Text>
              <Text style={styles.suggestedBadge}>Suggested</Text>
              <Pressable accessibilityRole="button" onPress={() => acceptSmsSuggestion(suggestion.transaction.id)} style={styles.quickAddSuggestionAction}>
                <Text style={styles.quickAddSuggestionActionText}>Track</Text>
              </Pressable>
              <Pressable accessibilityRole="button" onPress={() => dismissSmsSuggestion(suggestion.transaction.id)} style={styles.quickAddSuggestionAction}>
                <Text style={styles.quickAddSuggestionActionText}>Dismiss</Text>
              </Pressable>
            </View>
          ))}
        </View>
        <View style={styles.card}>
          <SectionHeading title="Quick-fill a sample" subtitle="Tap a message to try the parser" />
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.sampleChipRow}>
            {SAMPLE_SMS.map((sample) => (
              <Pressable key={sample.label} onPress={() => { setSmsText(sample.text); setSmsError(''); }} style={styles.sampleChip}>
                <MaterialCommunityIcons name="message-badge-outline" size={16} color={COLORS.green} />
                <Text style={styles.sampleChipText}>{sample.label}</Text>
              </Pressable>
            ))}
          </ScrollView>
          <Text style={styles.fieldLabel}>BANK MESSAGE(S)</Text>
          <TextInput
            value={smsText}
            onChangeText={(text) => { setSmsText(text); setSmsError(''); }}
            placeholder="Paste one or more bank transaction SMS messages…"
            placeholderTextColor={COLORS.placeholder}
            multiline
            textAlignVertical="top"
            style={[styles.input, styles.smsInput]}
          />
          <Text style={styles.helperText}>Add one message per line. Supports HDFC, SBI, ICICI, UPI and other common alerts.</Text>
          {smsError ? <InlineMessage message={smsError} tone="error" /> : null}
          {smsStatus ? <InlineMessage message={smsStatus} tone="success" /> : null}
          <Pressable disabled={smsBusy} onPress={() => { void handleSmsParse(); }} style={[styles.primaryButton, smsBusy && styles.buttonDisabled]}>
            {smsBusy ? <ActivityIndicator size="small" color={COLORS.green} /> : <MaterialCommunityIcons name="text-box-check-outline" size={18} color={COLORS.green} />}
            <Text style={styles.primaryButtonText}>{smsBusy ? 'Parsing messages…' : 'Parse & Track SMS'}</Text>
          </Pressable>
          {pastedSmsSuggestions.map((suggestion) => (
            <View key={suggestion.transaction.id} style={styles.quickAddSuggestion}>
              <Text style={styles.quickAddSuggestionText}>
                {suggestion.transaction.merchant} · {formatInr(suggestion.transaction.amount)} · {suggestion.transaction.category}
                {suggestion.reasons.length ? ` · ${suggestion.reasons[0]}` : ''}
              </Text>
              <Text style={styles.suggestedBadge}>Suggested</Text>
              <Pressable accessibilityRole="button" onPress={() => acceptPastedSuggestion(suggestion)} style={styles.quickAddSuggestionAction}>
                <Text style={styles.quickAddSuggestionActionText}>Track</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                onPress={() => setPastedSmsSuggestions((current) => current.filter((item) => item.transaction.id !== suggestion.transaction.id))}
                style={styles.quickAddSuggestionAction}
              >
                <Text style={styles.quickAddSuggestionActionText}>Dismiss</Text>
              </Pressable>
            </View>
          ))}
        </View>

        <View style={styles.infoCard}>
          <View style={styles.infoIcon}><MaterialCommunityIcons name="auto-fix" size={20} color={COLORS.green} /></View>
          <View style={styles.infoCopy}>
            <Text style={styles.infoTitle}>Smart parsing, even offline</Text>
            <Text style={styles.infoBody}>Amounts, payees, dates, debit or credit type, categories and spending flags are processed entirely on this device.</Text>
          </View>
        </View>

        <View style={styles.card}>
          <SectionHeading title="Recently tracked" subtitle={`${data.transactions.filter((item) => item.source === 'SMS').length} SMS transaction${data.transactions.filter((item) => item.source === 'SMS').length === 1 ? '' : 's'}`} />
          {data.transactions.filter((item) => item.source === 'SMS').slice(0, 5).map((transaction) => (
            <TransactionRow key={transaction.id} transaction={transaction} onToggle={() => toggleWasteful(transaction.id)} />
          ))}
          {!data.transactions.some((item) => item.source === 'SMS') && <EmptyHint title="No SMS transactions yet" body="Paste a message above or load review data from the Overview tab." />}
        </View>
      </ScrollView>
    );
  }

  function renderReceipt(receipt: ReceiptBill): React.JSX.Element {
    return (
      <View style={styles.receiptCard} key={receipt.id}>
        <View style={styles.receiptHeader}>
          <View style={styles.receiptIcon}><MaterialCommunityIcons name="receipt-text-check-outline" size={20} color={COLORS.green} /></View>
          <View style={styles.receiptHeading}>
            <Text style={styles.receiptMerchant}>{receipt.merchant}</Text>
            <Text style={styles.receiptDate}>{displayDate(receipt.date)} · {receipt.items.length} items</Text>
          </View>
          <Text style={styles.receiptTotal}>{formatInr(receipt.total)}</Text>
        </View>
        <View style={styles.receiptTotals}>
          <View style={styles.receiptSubtotal}><Text style={styles.receiptSubtotalLabel}>Food</Text><Text style={styles.receiptSubtotalAmount}>{formatInr(receipt.foodSubtotal)}</Text></View>
          <View style={styles.receiptSubtotal}><Text style={styles.receiptSubtotalLabel}>Non-food / other</Text><Text style={styles.receiptSubtotalAmount}>{formatInr(receipt.nonFoodSubtotal)}</Text></View>
        </View>
        {receipt.items.map((item, index) => (
          <View key={`${receipt.id}-${index}`} style={styles.receiptLine}>
            <View style={styles.receiptLineTitle}>
              <Text style={styles.receiptItemName}>{item.name}</Text>
              <Text style={styles.receiptGroup}>{item.group}</Text>
              {item.isWasteful ? <Text style={styles.receiptWarning}>{item.wastefulReason}</Text> : null}
            </View>
            <View style={styles.receiptLineAmount}>
              <Text style={styles.receiptItemAmount}>{formatInr(item.amount)}</Text>
              {item.isWasteful ? <MaterialCommunityIcons name="alert-circle" size={15} color={COLORS.redInk} /> : null}
            </View>
          </View>
        ))}
      </View>
    );
  }

  function renderBills(): React.JSX.Element {
    const manualCategories = manualType === 'Debit'
      ? [...CATEGORIES, ...data.customCategories.filter((item) => item.type === 'Expense').map((item) => item.name)]
      : [...INCOME_CATEGORIES, ...data.customCategories.filter((item) => item.type === 'Income').map((item) => item.name)];
    return (
      <ScrollView contentContainerStyle={[styles.pageContent, wide && styles.widePageContent]} keyboardShouldPersistTaps="handled">
        {renderPageTitle('Bills & manual entry', 'Parse receipt OCR text locally or add an expense in a few taps.')}
        <View style={[styles.billGrid, wide && styles.billGridWide]}>
          <View style={[styles.card, styles.scanCard, wide && styles.billColumn]}>
            <View style={styles.cardAccentIcon}><MaterialCommunityIcons name="scan-helper" size={22} color={COLORS.green} /></View>
            <SectionHeading title="Parse receipt OCR text" subtitle="Extract merchant, date, totals, and item categories entirely on-device." />
            <TextInput
              value={receiptOcrText}
              onChangeText={setReceiptOcrText}
              placeholder={'Paste OCR text from a receipt…\nExample: Coffee ₹180.00'}
              placeholderTextColor={COLORS.placeholder}
              multiline
              textAlignVertical="top"
              style={[styles.input, styles.smsInput]}
            />
            <Pressable onPress={() => parseReceiptInput()} style={styles.primaryButton}>
              <MaterialCommunityIcons name="text-box-check-outline" size={18} color={COLORS.green} />
              <Text style={styles.primaryButtonText}>Parse Receipt Text</Text>
            </Pressable>
            <Pressable onPress={useSampleReceipt} style={styles.sampleReceiptButton}>
              <MaterialCommunityIcons name="receipt-text-outline" size={17} color={COLORS.green} />
              <Text style={styles.sampleReceiptText}>Try Sample Receipt OCR</Text>
            </Pressable>
            {billStatus ? <InlineMessage message={billStatus} tone={billStatus.startsWith('Could not') || billStatus.startsWith('Paste') ? 'error' : 'success'} /> : null}
            {pendingReceipt ? (
              <View style={styles.receiptSuggestion}>
                <View style={styles.quickAddSuggestion}>
                  <Text style={styles.quickAddSuggestionText}>
                    {pendingReceipt.merchant} · {formatInr(pendingReceipt.total)} · {pendingReceipt.date}
                  </Text>
                  <Text style={styles.suggestedBadge}>Suggested</Text>
                </View>
                <Text style={styles.smallPrint}>
                  {pendingReceipt.items.length} line items · Food {formatInr(pendingReceipt.items.filter((item) => item.group === 'Food').reduce((sum, item) => sum + item.amount, 0))}
                  {' · '}Other {formatInr(pendingReceipt.items.filter((item) => item.group !== 'Food').reduce((sum, item) => sum + item.amount, 0))}
                  {pendingReceipt.confidenceReasons?.length ? ` · ${pendingReceipt.confidenceReasons[0]}` : ''}
                </Text>
                <View style={styles.receiptSuggestionActions}>
                  <Pressable accessibilityRole="button" onPress={() => setPendingReceipt(null)} style={styles.duplicateCancelButton}>
                    <Text style={styles.duplicateCancelText}>Dismiss</Text>
                  </Pressable>
                  <Pressable accessibilityRole="button" onPress={() => { addReceipt(pendingReceipt); setPendingReceipt(null); }} style={styles.duplicateSaveButton}>
                    <Text style={styles.duplicateSaveText}>Add receipt</Text>
                  </Pressable>
                </View>
              </View>
            ) : null}
            <Text style={styles.smallPrint}>No image or receipt text is sent to a server. Verify pasted OCR output and totals before saving.</Text>
          </View>

          <View style={[styles.card, styles.manualCard, wide && styles.billColumn]}>
            <View style={styles.cardAccentIcon}><MaterialCommunityIcons name="pencil-outline" size={22} color={COLORS.green} /></View>
            <SectionHeading title="Manual entry" subtitle="Add an expense or income to a specific account." />
            <Text style={styles.fieldLabel}>TITLE / MERCHANT</Text>
            <TextInput value={manualTitle} onChangeText={handleManualTitleChange} placeholder="e.g. Monthly electricity bill" placeholderTextColor={COLORS.placeholder} style={styles.input} />
            <View style={styles.formRow}>
              <View style={styles.formHalf}>
                <Text style={styles.fieldLabel}>AMOUNT (₹)</Text>
                <TextInput value={manualAmount} onChangeText={setManualAmount} placeholder="0.00" keyboardType="decimal-pad" placeholderTextColor={COLORS.placeholder} style={styles.input} />
              </View>
              <View style={styles.formHalf}>
                <Text style={styles.fieldLabel}>DATE</Text>
                <TextInput value={manualDate} onChangeText={setManualDate} placeholder="YYYY-MM-DD" placeholderTextColor={COLORS.placeholder} style={styles.input} />
              </View>
            </View>
            <Text style={styles.fieldLabel}>TYPE</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.manualCategories}>
              {(['Debit', 'Credit'] as const).map((type) => (
                <Pressable key={type} onPress={() => {
                  setManualType(type);
                  setManualCategory(type === 'Debit' ? 'Food & Dining' : 'Salary');
                  setManualCategoryExplicit(false);
                  if (type === 'Credit') {
                    setManualSplitEnabled(false);
                    setManualSplits([]);
                  }
                }} style={[styles.filterChip, manualType === type && styles.filterChipActive]}>
                  <Text style={[styles.filterText, manualType === type && styles.filterTextActive]}>{type === 'Debit' ? 'Expense' : 'Income'}</Text>
                </Pressable>
              ))}
            </ScrollView>
            {manualType === 'Debit' ? (
              <>
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ expanded: manualSplitEnabled }}
                  onPress={() => {
                    if (manualSplitEnabled) {
                      setManualSplitEnabled(false);
                      setManualSplits([]);
                    } else {
                      const secondCategory = manualCategories.find((category) => category !== manualCategory) ?? manualCategory;
                      setManualSplits([
                        { id: `${Date.now()}-1`, category: manualCategory, amount: '' },
                        { id: `${Date.now()}-2`, category: secondCategory, amount: '' },
                      ]);
                      setManualSplitEnabled(true);
                    }
                    setManualError('');
                  }}
                  style={styles.toggleRow}
                >
                  <View style={[styles.checkbox, manualSplitEnabled && styles.checkboxChecked]}>
                    {manualSplitEnabled ? <MaterialCommunityIcons name="check" size={14} color={COLORS.surface} /> : null}
                  </View>
                  <View style={styles.toggleCopy}>
                    <Text style={styles.toggleTitle}>Split expense (optional)</Text>
                    <Text style={styles.toggleDetail}>Portion amounts must match the total.</Text>
                  </View>
                </Pressable>
                {manualSplitEnabled ? (
                  <View style={styles.manualSplitList}>
                    {manualSplits.map((portion, index) => (
                      <View key={portion.id} style={styles.manualSplitRow}>
                        <View style={styles.manualSplitHeading}>
                          <Text style={styles.fieldLabel}>PORTION {index + 1}</Text>
                          {manualSplits.length > 2 ? (
                            <Pressable accessibilityRole="button" onPress={() => setManualSplits(manualSplits.filter((item) => item.id !== portion.id))}>
                              <Text style={styles.manualSplitRemove}>Remove</Text>
                            </Pressable>
                          ) : null}
                        </View>
                        <TextInput
                          value={portion.amount}
                          onChangeText={(value) => setManualSplits(manualSplits.map((item) => item.id === portion.id ? { ...item, amount: value } : item))}
                          placeholder="Portion amount (₹)"
                          keyboardType="decimal-pad"
                          placeholderTextColor={COLORS.placeholder}
                          style={styles.input}
                        />
                        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.manualCategories}>
                          {manualCategories.map((category) => (
                            <Pressable key={category} onPress={() => setManualSplits(manualSplits.map((item) => item.id === portion.id ? { ...item, category } : item))} style={[styles.filterChip, portion.category === category && styles.filterChipActive]}>
                              <Text style={[styles.filterText, portion.category === category && styles.filterTextActive]}>{category}</Text>
                            </Pressable>
                          ))}
                        </ScrollView>
                      </View>
                    ))}
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => setManualSplits([...manualSplits, {
                        id: `${Date.now()}-${manualSplits.length + 1}`,
                        category: manualCategories.find((category) => !manualSplits.some((item) => item.category === category)) ?? manualCategories[0],
                        amount: '',
                      }])}
                      style={styles.sampleReceiptButton}
                    >
                      <MaterialCommunityIcons name="plus" size={17} color={COLORS.green} />
                      <Text style={styles.sampleReceiptText}>Add another portion</Text>
                    </Pressable>
                  </View>
                ) : null}
              </>
            ) : null}
            {!manualSplitEnabled ? (
              <>
                <Text style={styles.fieldLabel}>CATEGORY</Text>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.manualCategories}>
                  {manualCategories.map((category) => (
                    <Pressable key={category} onPress={() => { setManualCategory(category); setManualCategoryExplicit(true); }} style={[styles.filterChip, manualCategory === category && styles.filterChipActive]}>
                      <Text style={[styles.filterText, manualCategory === category && styles.filterTextActive]}>{category}</Text>
                    </Pressable>
                  ))}
                </ScrollView>
                {manualTitle.trim() && (() => {
                  const hint = getOfflineTransactionSuggestions(
                    manualTitle,
                    data.accounts,
                    data.offlineLearning,
                    { amount: Number(manualAmount.replace(/,/g, '')) || undefined },
                  );
                  return hint.category.confidence >= SUGGESTION_CONFIDENCE
                    && hint.category.confidence < AUTO_FILL_CONFIDENCE
                    && manualCategories.includes(hint.category.value) ? (
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => { setManualCategory(hint.category.value); setManualCategoryExplicit(true); }}
                      style={styles.quickAddSuggestion}
                    >
                      <Text style={styles.quickAddSuggestionText}>Suggested category: {hint.category.value}</Text>
                      <Text style={styles.suggestedBadge}>Suggested</Text>
                    </Pressable>
                  ) : null;
                })()}
              </>
            ) : null}
            <Text style={styles.fieldLabel}>ACCOUNT</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.manualCategories}>
              {data.accounts.map((account) => (
                <Pressable key={account.id} onPress={() => setManualAccountId(account.id)} style={[styles.filterChip, selectedManualAccountId === account.id && styles.filterChipActive]}>
                  <Text style={[styles.filterText, selectedManualAccountId === account.id && styles.filterTextActive]}>{account.name}</Text>
                </Pressable>
              ))}
            </ScrollView>
            {manualTags.length ? <Text style={styles.smallPrint}>Tags: {manualTags.map((tag) => `#${tag}`).join(' ')}</Text> : null}
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ expanded: showManualTags }}
              onPress={() => setShowManualTags(!showManualTags)}
              style={styles.secondaryToggle}
            >
              <Text style={styles.secondaryToggleText}>{showManualTags ? 'Hide tags' : 'Add tags (optional)'}</Text>
              <MaterialCommunityIcons name={showManualTags ? 'chevron-up' : 'chevron-down'} size={17} color={COLORS.redInk} />
            </Pressable>
            {showManualTags ? (
              <>
                <TextInput
                  value={manualTagDraft}
                  onChangeText={setManualTagDraft}
                  placeholder="Comma-separated, e.g. #trip, shared"
                  placeholderTextColor={COLORS.placeholder}
                  style={styles.input}
                />
                {data.customTags.length ? (
                  <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.manualCategories}>
                    {data.customTags.map((tag) => {
                      const selected = manualTags.includes(tag);
                      return (
                        <Pressable key={tag} onPress={() => setManualTags(selected ? manualTags.filter((item) => item !== tag) : [...manualTags, tag])} style={[styles.filterChip, selected && styles.filterChipActive]}>
                          <Text style={[styles.filterText, selected && styles.filterTextActive]}>#{tag}</Text>
                        </Pressable>
                      );
                    })}
                  </ScrollView>
                ) : null}
              </>
            ) : null}
            <Text style={styles.fieldLabel}>NOTES (OPTIONAL)</Text>
            <TextInput value={manualNotes} onChangeText={setManualNotes} placeholder="Add a little context…" placeholderTextColor={COLORS.placeholder} style={styles.input} />
            {manualType === 'Debit' ? <Pressable onPress={() => setManualWasteful(!manualWasteful)} style={styles.toggleRow}>
              <View style={[styles.checkbox, manualWasteful && styles.checkboxChecked]}>
                {manualWasteful ? <MaterialCommunityIcons name="check" size={14} color={COLORS.surface} /> : null}
              </View>
              <View style={styles.toggleCopy}>
                <Text style={styles.toggleTitle}>Flag as potentially avoidable</Text>
                <Text style={styles.toggleDetail}>You can change this flag later.</Text>
              </View>
              <MaterialCommunityIcons name="alert-circle-outline" size={19} color={manualWasteful ? COLORS.redInk : COLORS.muted} />
            </Pressable> : null}
            {manualError ? <InlineMessage message={manualError} tone="error" /> : null}
            <Pressable onPress={saveManualEntry} style={styles.primaryButton}>
              <MaterialCommunityIcons name="plus" size={19} color={COLORS.green} />
              <Text style={styles.primaryButtonText}>Save {manualType === 'Debit' ? 'expense' : 'income'}</Text>
            </Pressable>
          </View>
        </View>

        <View style={styles.card}>
          <SectionHeading title="Scanned bills" subtitle={`${data.receipts.length} receipt${data.receipts.length === 1 ? '' : 's'} saved`} />
          {data.receipts.length
            ? data.receipts.map(renderReceipt)
            : <EmptyHint title="No receipts yet" body="Try the sample receipt or upload an image to see item-level categories." />}
        </View>
      </ScrollView>
    );
  }

  function renderCoach(): React.JSX.Element {
    const localDate = (value: string) => new Date(`${value}T12:00:00`).toLocaleDateString('en-IN', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    });
    const forecastMonth = new Date(`${coachInsights.forecast.month}-01T12:00:00`).toLocaleDateString('en-IN', {
      month: 'long',
      year: 'numeric',
    });
    const coachCards = [
      {
        key: 'daily',
        icon: 'wallet-outline' as const,
        title: 'Safe daily spend',
        value: coachInsights.safeDailyToMonthEnd === null ? 'Set a budget' : formatInr(coachInsights.safeDailyToMonthEnd),
        detail: coachInsights.safeDailyToMonthEnd === null
          ? 'Add a monthly or category cap to calculate an allowance.'
          : `Daily amount through ${forecastMonth}, based on remaining budget.`,
      },
      {
        key: 'forecast',
        icon: 'chart-line' as const,
        title: 'Month-end projection',
        value: formatInr(coachInsights.forecast.predictedMonthEnd),
        detail: `${formatInr(coachInsights.forecast.spentToDate)} tracked · ${coachInsights.forecast.daysElapsed}/${coachInsights.forecast.daysInMonth} days elapsed.`,
      },
      {
        key: 'shifts',
        icon: 'chart-timeline-variant' as const,
        title: 'Category shifts',
        value: coachInsights.categoryShifts.length
          ? `${coachInsights.categoryShifts[0].category} ${coachInsights.categoryShifts[0].changePercent >= 0 ? '+' : ''}${Math.round(coachInsights.categoryShifts[0].changePercent)}%`
          : 'No comparison yet',
        detail: coachInsights.categoryShifts.length
          ? coachInsights.categoryShifts.slice(1).map((shift) => `${shift.category} ${shift.changePercent >= 0 ? '+' : ''}${Math.round(shift.changePercent)}%`).join(' · ')
          : 'Log expenses across two months to see changes.',
      },
      {
        key: 'anomalies',
        icon: 'alert-circle-outline' as const,
        title: 'Unusual spend',
        value: coachInsights.anomalies.length
          ? `${coachInsights.anomalies.length} pattern${coachInsights.anomalies.length === 1 ? '' : 's'}`
          : 'No spikes found',
        detail: coachInsights.anomalies.slice(0, 2).map((item) => `${item.transaction.merchant} ${formatInr(item.transaction.amount)} vs ${formatInr(item.median)} typical`).join(' · ')
          || 'Needs enough category history for comparison.',
      },
      {
        key: 'bills',
        icon: 'calendar-clock' as const,
        title: 'Recurring bill drift',
        value: coachInsights.recurringAlerts.length
          ? `${coachInsights.recurringAlerts.length} alert${coachInsights.recurringAlerts.length === 1 ? '' : 's'}`
          : data.recurringBills.length ? 'No drift detected' : 'Add recurring bills',
        detail: coachInsights.recurringAlerts[0]?.message
          ?? (data.recurringBills.length ? 'No missed or higher-than-usual charges found.' : 'Saved recurring bills help flag missed or increased charges.'),
      },
      {
        key: 'goals',
        icon: 'flag-checkered' as const,
        title: 'Savings goal ETA',
        value: coachInsights.goalEtas.length
          ? `${coachInsights.goalEtas[0].monthsRemaining} month${coachInsights.goalEtas[0].monthsRemaining === 1 ? '' : 's'}`
          : 'Needs more history',
        detail: coachInsights.goalEtas.length
          ? `${coachInsights.goalEtas[0].title} · around ${localDate(coachInsights.goalEtas[0].projectedDate)}`
          : data.savingsGoals.length ? 'A positive recent net surplus is needed for an ETA.' : 'Add a savings goal in Accounts to track its ETA.',
      },
    ];
    return (
      <KeyboardAvoidingView style={styles.chatPage} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <View style={[styles.chatInner, wide && styles.chatInnerWide]}>
          {renderPageTitle('Smart Coach', 'On-device · Private · Based on your saved finance records.')}
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.coachInsightStrip}
            accessibilityLabel="Local financial insights"
          >
            {coachCards.map((card) => (
              <View key={card.key} style={styles.coachInsightCard}>
                <View style={styles.coachInsightHeader}>
                  <MaterialCommunityIcons name={card.icon} size={16} color={COLORS.redInk} />
                  <Text style={styles.coachInsightTitle}>{card.title}</Text>
                </View>
                <Text numberOfLines={1} style={styles.coachInsightValue}>{card.value}</Text>
                <Text numberOfLines={3} style={styles.coachInsightDetail}>{card.detail}</Text>
              </View>
            ))}
          </ScrollView>
          <View style={styles.chatCard}>
            <ScrollView
              ref={chatScrollRef}
              style={styles.chatMessages}
              contentContainerStyle={styles.chatMessageContent}
              showsVerticalScrollIndicator={false}
            >
              {data.chatHistory.length === 0 ? (
                <View style={styles.chatWelcome}>
                  <View style={styles.coachAvatar}><MaterialCommunityIcons name="chart-timeline-variant" size={24} color={COLORS.green} /></View>
                  <Text style={styles.chatWelcomeTitle}>Clear answers from your local records.</Text>
                  <Text style={styles.chatWelcomeText}>Choose a prompt or ask about budgets, spending patterns, bills, and goals.</Text>
                </View>
              ) : data.chatHistory.map((message) => (
                <View key={message.id} style={[styles.messageRow, message.role === 'user' && styles.userMessageRow]}>
                  {message.role === 'assistant' ? <View style={styles.messageAvatar}><MaterialCommunityIcons name="chart-timeline-variant" size={14} color={COLORS.green} /></View> : null}
                  <View style={[styles.messageBubble, message.role === 'user' ? styles.userBubble : styles.assistantBubble]}>
                    <Text style={[styles.messageText, message.role === 'user' && styles.userMessageText]}>{message.text}</Text>
                  </View>
                </View>
              ))}
              {!data.transactions.length ? (
                <View style={styles.chatContextNote}>
                  <MaterialCommunityIcons name="information-outline" size={15} color={COLORS.blueInk} />
                  <Text style={styles.chatContextText}>Track a few expenses for personalized answers, or load demo data from Overview.</Text>
                </View>
              ) : null}
            </ScrollView>
            <View style={styles.chatComposer}>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.promptRow}>
                {QUICK_PROMPTS.map((prompt) => (
                  <Pressable key={prompt} onPress={() => sendChat(prompt)} style={styles.promptChip}>
                    <Text style={styles.promptText}>{prompt}</Text>
                  </Pressable>
                ))}
              </ScrollView>
              <View style={styles.chatInputRow}>
                <TextInput
                  value={chatInput}
                  onChangeText={setChatInput}
                  placeholder="Ask your money question…"
                  placeholderTextColor={COLORS.placeholder}
                  multiline
                  style={styles.chatInput}
                  onSubmitEditing={() => { void sendChat(); }}
                  returnKeyType="send"
                />
                <Pressable disabled={!chatInput.trim()} onPress={() => sendChat()} style={[styles.sendButton, !chatInput.trim() && styles.sendDisabled]}>
                  <MaterialCommunityIcons name="arrow-up" size={21} color={COLORS.surface} />
                </Pressable>
              </View>
              <Text style={styles.chatDisclaimer}>Rule-based answers use only your on-device records. They are informational, not financial advice.</Text>
            </View>
          </View>
        </View>
      </KeyboardAvoidingView>
    );
  }

  const screen = activeTab === 'dashboard'
    ? renderDashboard()
    : activeTab === 'sms'
      ? renderSmsTracker()
      : activeTab === 'bills'
        ? renderBills()
        : activeTab === 'coach'
          ? renderCoach()
          : <FinanceTools screen={activeTab} onNavigate={navigateFinanceTool} onLoadDemo={loadDemo} onClearAll={clearAll} />;

  return (
    <SafeAreaView style={styles.app}>
      <StatusBar style={mode === 'dark' ? 'light' : 'dark'} />
      {renderHeader()}
      {storageMessage ? (
        <View style={styles.storageWarning}>
          <MaterialCommunityIcons name="alert-outline" size={16} color={COLORS.redInk} />
          <Text style={styles.storageWarningText}>{storageMessage}</Text>
        </View>
      ) : null}
      {activeTab === 'dashboard' && showMonthlyReportReminder ? (
        <View style={styles.monthlyReportReminderRow}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Open monthly expense email report"
            onPress={() => router.navigate('/(tabs)/stats')}
            style={styles.reminderBanner}
          >
            <MaterialCommunityIcons name="email-outline" size={16} color={COLORS.amberInk} />
            <Text style={styles.reminderBannerText}>Monthly report ready · {reportReminderPreviousMonth}</Text>
            <MaterialCommunityIcons name="arrow-right" size={16} color={COLORS.amberInk} />
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Dismiss monthly report reminder"
            onPress={() => applyData((current) => ({
              ...current,
              settings: { ...current.settings, monthlyReportReminderDismissedMonth: reportReminderCurrentMonth },
            }))}
            style={styles.reminderDismissButton}
          >
            <MaterialCommunityIcons name="close" size={17} color={COLORS.amberInk} />
          </Pressable>
        </View>
      ) : activeTab === 'dashboard' && showDailyReminder ? (
        <View style={styles.monthlyReportReminderRow}>
          <Pressable onPress={() => router.navigate('/(tabs)/transactions')} style={styles.reminderBanner}>
            <MaterialCommunityIcons name="calendar-check-outline" size={16} color={COLORS.amberInk} />
            <Text style={styles.reminderBannerText}>A gentle reminder to log today’s spending.</Text>
            <MaterialCommunityIcons name="arrow-right" size={16} color={COLORS.amberInk} />
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Dismiss daily spending reminder"
            onPress={() => setDismissedDailyReminderDate(todayString())}
            style={styles.reminderDismissButton}
          >
            <MaterialCommunityIcons name="close" size={17} color={COLORS.amberInk} />
          </Pressable>
        </View>
      ) : null}
      {!hydrated ? (
        <View style={styles.loadingScreen}>
          <ActivityIndicator size="large" color={COLORS.green} />
          <Text style={styles.loadingText}>Opening your private spending space…</Text>
        </View>
      ) : (
        <View style={styles.screenWrap}>
          {data.settings.passcodeEnabled && !passcodeUnlocked ? (
            <View style={styles.lockScreen}>
              <View style={styles.lockIcon}><MaterialCommunityIcons name="lock-outline" size={26} color={COLORS.green} /></View>
              <Text style={styles.lockTitle}>Trackyo is locked</Text>
              <Text style={styles.lockCopy}>Enter your app passcode to view your financial data.</Text>
              <TextInput value={lockInput} onChangeText={(text) => { setLockInput(text.replace(/\D/g, '').slice(0, 8)); setLockError(''); }} keyboardType="number-pad" secureTextEntry placeholder="Passcode" style={styles.lockInput} onSubmitEditing={() => { void attemptUnlock(); }} />
              {lockError ? <Text style={styles.lockError}>{lockError}</Text> : null}
              <Pressable disabled={!lockInput} onPress={() => { void attemptUnlock(); }} style={[styles.lockButton, !lockInput && styles.buttonDisabled]}><Text style={styles.lockButtonText}>Unlock</Text></Pressable>
            </View>
          ) : screen}
        </View>
      )}
      <View style={styles.navOuter}>
        <View style={[styles.bottomNav, wide && styles.bottomNavWide]}>
          {NAV_ITEMS.map((item) => {
            const selected = activeTab === item.key
              || (item.key === 'more' && !NAV_ITEMS.some((navItem) => navItem.key === activeTab));
            return (
              <Pressable key={item.key} accessibilityRole="tab" accessibilityLabel={item.label} accessibilityState={{ selected }} onPress={() => router.navigate(item.href)} style={styles.navItem}>
                <View style={[styles.navIconWrap, selected && styles.navIconSelected]}>
                  <MaterialCommunityIcons name={item.icon} size={20} color={selected ? COLORS.green : COLORS.muted} />
                </View>
                <Text numberOfLines={1} style={[styles.navLabel, selected && styles.navLabelSelected]}>{width < 360 ? item.shortLabel : item.label}</Text>
              </Pressable>
            );
          })}
        </View>
      </View>
      <Modal
        transparent
        visible={Boolean(pendingDuplicate)}
        animationType="fade"
        onRequestClose={() => setPendingDuplicate(null)}
      >
        <View style={styles.duplicateOverlay}>
          <View accessibilityViewIsModal style={styles.duplicateDialog}>
            <View style={styles.duplicateDialogIcon}>
              <MaterialCommunityIcons name="content-copy" size={20} color={COLORS.warning} />
            </View>
            <Text style={styles.duplicateDialogTitle}>Possible duplicate entry</Text>
            <Text style={styles.duplicateDialogBody}>
              {pendingDuplicate
                ? pendingDuplicate.transactions.length > 1
                  ? `${pendingDuplicate.transactions.length} split portions for ${pendingDuplicate.transactions[0].merchant} include an entry added within the last 10 minutes.`
                  : `${formatInr(pendingDuplicate.transactions[0].amount)} for ${pendingDuplicate.transactions[0].merchant} · ${pendingDuplicate.transactions[0].category} was added within the last 10 minutes.`
                : ''}
            </Text>
            <Text style={styles.duplicateDialogHint}>You can cancel, or save this entry anyway.</Text>
            {pendingDuplicate?.reason ? <Text style={styles.duplicateDialogHint}>{pendingDuplicate.reason}</Text> : null}
            <View style={styles.duplicateDialogActions}>
              <Pressable
                accessibilityRole="button"
                onPress={() => setPendingDuplicate(null)}
                style={styles.duplicateCancelButton}
              >
                <Text style={styles.duplicateCancelText}>Cancel</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                onPress={savePendingDuplicate}
                style={styles.duplicateSaveButton}
              >
                <Text style={styles.duplicateSaveText}>Save Anyway</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

function SectionHeading({ title, subtitle }: { title: string; subtitle: string }): React.JSX.Element {
  const { colors } = useTheme();
  const styles = useAppStyles(colors);
  return (
    <View style={styles.sectionHeading}>
      <Text style={styles.sectionTitle}>{title}</Text>
      <Text style={styles.sectionSubtitle}>{subtitle}</Text>
    </View>
  );
}

function EmptyHint({ title, body }: { title: string; body: string }): React.JSX.Element {
  const { colors } = useTheme();
  const COLORS = colors;
  const styles = useAppStyles(colors);
  return (
    <View style={styles.emptyHint}>
      <View style={styles.emptyIcon}><MaterialCommunityIcons name="sprout-outline" size={20} color={COLORS.blueInk} /></View>
      <Text style={styles.emptyTitle}>{title}</Text>
      <Text style={styles.emptyBody}>{body}</Text>
    </View>
  );
}

function InlineMessage({ message, tone }: { message: string; tone: 'error' | 'success' | 'warning' }): React.JSX.Element {
  const { colors } = useTheme();
  const COLORS = colors;
  const styles = useAppStyles(colors);
  const error = tone === 'error';
  const warning = tone === 'warning';
  return (
    <View style={[styles.inlineMessage, error ? styles.inlineError : warning ? styles.inlineWarning : styles.inlineSuccess]}>
      <MaterialCommunityIcons name={error ? 'alert-circle-outline' : warning ? 'information-outline' : 'check-circle-outline'} size={16} color={error ? COLORS.redInk : warning ? COLORS.amberInk : COLORS.income} />
      <Text style={[styles.inlineMessageText, error ? styles.inlineErrorText : warning ? styles.inlineWarningText : styles.inlineSuccessText]}>{message}</Text>
    </View>
  );
}

function TransactionRow({ transaction, onToggle }: { transaction: Transaction; onToggle: () => void }): React.JSX.Element {
  const { colors } = useTheme();
  const COLORS = colors;
  const styles = useAppStyles(colors);
  const sourceStyle = transaction.source === 'SMS'
    ? [styles.sourceBadge, styles.sourceSms]
    : transaction.source === 'Bill Scan'
      ? [styles.sourceBadge, styles.sourceBill]
      : [styles.sourceBadge, styles.sourceManual];
  return (
    <View style={styles.transactionRow}>
      <View style={styles.transactionIcon}>
        <MaterialCommunityIcons
          name={transaction.type === 'Credit' ? 'arrow-bottom-left' : 'arrow-top-right'}
          size={18}
          color={transaction.type === 'Credit' ? COLORS.income : COLORS.ink}
        />
      </View>
      <View style={styles.transactionMain}>
        <View style={styles.transactionTitleLine}>
          <Text style={styles.transactionMerchant} numberOfLines={1}>{transaction.merchant}</Text>
          <Text style={[styles.transactionAmount, transaction.type === 'Credit' && styles.creditAmount]}>
            {transaction.type === 'Credit' ? '+' : '−'}{formatInr(transaction.amount)}
          </Text>
        </View>
        <View style={styles.transactionMeta}>
          <Text style={styles.transactionDate}>{displayDate(transaction.date)}</Text>
          <View style={sourceStyle}><Text style={styles.sourceText}>{transaction.source}</Text></View>
          <View style={styles.categoryPill}><Text style={styles.categoryPillText}>{transaction.category}</Text></View>
        </View>
        <View style={styles.transactionBottom}>
          <Pressable onPress={onToggle} style={[styles.wasteBadge, transaction.isWasteful ? styles.wasteBadgeActive : styles.wasteBadgeInactive]}>
            <MaterialCommunityIcons name={transaction.isWasteful ? 'alert-circle' : 'check-circle-outline'} size={13} color={transaction.isWasteful ? COLORS.redInk : COLORS.income} />
            <Text style={[styles.wasteBadgeText, transaction.isWasteful ? styles.wasteBadgeActiveText : styles.wasteBadgeInactiveText]}>
              {transaction.isWasteful ? 'Wasteful' : 'Essential'}
            </Text>
          </Pressable>
          {transaction.isWasteful && transaction.wastefulReason ? <Text style={styles.wasteReason}>{transaction.wastefulReason}</Text> : null}
        </View>
        {transaction.notes ? <Text style={styles.transactionNote}>{transaction.notes}</Text> : null}
        {transaction.tags.length ? <Text style={styles.transactionNote}>{transaction.tags.map((tag) => `#${tag}`).join(' ')}</Text> : null}
      </View>
    </View>
  );
}

function createAppStyles(COLORS: ThemePalette) {
  return StyleSheet.create({
  app: { flex: 1, backgroundColor: COLORS.background },
  header: {
    minHeight: 76, paddingHorizontal: 20, paddingVertical: 9, backgroundColor: COLORS.surface,
    borderBottomWidth: 1, borderBottomColor: COLORS.line, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    shadowColor: COLORS.green, shadowOpacity: 0.025, shadowRadius: 6, shadowOffset: { width: 0, height: 2 }, elevation: 1,
  },
  wideHeader: { paddingHorizontal: 30 },
  brandLockup: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  brandLogo: { width: 49, height: 58, borderRadius: 8 },
  brandCaption: { color: COLORS.muted, fontSize: 9, fontWeight: '700', letterSpacing: 1.15 },
  localBadge: { flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: COLORS.incomeSoft, paddingHorizontal: 10, paddingVertical: 7, borderRadius: 20 },
  onlineDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: COLORS.income },
  localBadgeText: { color: COLORS.income, fontSize: 9, fontWeight: '800', letterSpacing: 0.8 },
  storageWarning: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 16, paddingVertical: 9, backgroundColor: COLORS.redSoft },
  storageWarningText: { flex: 1, color: COLORS.redInk, fontSize: 12, lineHeight: 17 },
  duplicateOverlay: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 22, backgroundColor: 'rgba(0,0,0,0.48)' },
  duplicateDialog: { width: '100%', maxWidth: 420, padding: 22, gap: 12, borderRadius: 20, borderWidth: 1, borderColor: COLORS.line, backgroundColor: COLORS.surface },
  duplicateDialogIcon: { width: 40, height: 40, borderRadius: 13, alignItems: 'center', justifyContent: 'center', backgroundColor: COLORS.warningSoft },
  duplicateDialogTitle: { color: COLORS.ink, fontSize: 18, fontWeight: '800' },
  duplicateDialogBody: { color: COLORS.secondaryInk, fontSize: 13, lineHeight: 20 },
  duplicateDialogHint: { color: COLORS.muted, fontSize: 11 },
  duplicateDialogActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 9, marginTop: 4 },
  duplicateCancelButton: { minHeight: 44, minWidth: 88, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 14, borderRadius: 11, borderWidth: 1, borderColor: COLORS.line, backgroundColor: COLORS.subtleSurface },
  duplicateCancelText: { color: COLORS.ink, fontSize: 12, fontWeight: '700' },
  duplicateSaveButton: { minHeight: 44, minWidth: 112, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 14, borderRadius: 11, backgroundColor: COLORS.greenStrong },
  duplicateSaveText: { color: COLORS.onGreen, fontSize: 12, fontWeight: '800' },
  reminderBanner: { minHeight: 38, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, paddingHorizontal: 15, backgroundColor: COLORS.warningSoft },
  reminderBannerText: { flex: 1, color: COLORS.amberInk, fontSize: 11, fontWeight: '700' },
  monthlyReportReminderRow: { flexDirection: 'row', alignItems: 'stretch', backgroundColor: COLORS.warningSoft },
  reminderDismissButton: { minWidth: 42, alignItems: 'center', justifyContent: 'center' },
  screenWrap: { flex: 1 },
  lockScreen: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 28, gap: 13 },
  lockIcon: { width: 58, height: 58, borderRadius: 19, backgroundColor: COLORS.lime, alignItems: 'center', justifyContent: 'center' },
  lockTitle: { color: COLORS.ink, fontSize: 21, fontWeight: '800' },
  lockCopy: { color: COLORS.muted, fontSize: 12, textAlign: 'center', lineHeight: 18, maxWidth: 280 },
  lockInput: { width: '100%', maxWidth: 280, minHeight: 48, borderWidth: 1, borderColor: COLORS.line, borderRadius: 12, backgroundColor: COLORS.surface, paddingHorizontal: 14, color: COLORS.ink, textAlign: 'center', letterSpacing: 4, fontSize: 18 },
  lockError: { color: COLORS.redInk, fontSize: 11 },
  lockButton: { width: '100%', maxWidth: 280, minHeight: 46, borderRadius: 12, backgroundColor: COLORS.lime, alignItems: 'center', justifyContent: 'center' },
  lockButtonText: { color: COLORS.onLime, fontSize: 13, fontWeight: '800' },
  loadingScreen: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12 },
  loadingText: { color: COLORS.muted, fontSize: 13 },
  pageContent: { paddingHorizontal: 16, paddingTop: 23, paddingBottom: 26, gap: 16 },
  widePageContent: { width: '100%', maxWidth: 1050, alignSelf: 'center', paddingHorizontal: 24, paddingTop: 28, gap: 20 },
  narrowPageContent: { width: '100%', maxWidth: 780, alignSelf: 'center', paddingHorizontal: 16, paddingTop: 24, gap: 18 },
  pageTitle: { marginBottom: 2 },
  pageHeading: { color: COLORS.ink, fontSize: 25, fontWeight: '800', letterSpacing: -0.8 },
  pageSubtitle: { color: COLORS.muted, fontSize: 13, lineHeight: 19, marginTop: 5 },
  heroCard: { backgroundColor: COLORS.heroBackground, borderWidth: 1, borderColor: COLORS.line, borderTopWidth: 3, borderTopColor: COLORS.greenStrong, borderRadius: 21, padding: 24, overflow: 'hidden' },
  heroWide: { padding: 27 },
  heroTopline: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' },
  heroEyebrow: { color: COLORS.heroMuted, fontSize: 10, fontWeight: '700', letterSpacing: 1.05 },
  heroAmount: { color: COLORS.heroAmount, fontSize: 38, fontWeight: '800', marginTop: 8, letterSpacing: -1.2, fontVariant: ['tabular-nums'] },
  heroIcon: { width: 42, height: 42, borderRadius: 14, backgroundColor: COLORS.heroIconBackground, alignItems: 'center', justifyContent: 'center' },
  heroDivider: { height: 1, backgroundColor: COLORS.heroDivider, marginVertical: 17 },
  heroFoot: { flexDirection: 'row', justifyContent: 'space-between' },
  heroFootText: { color: COLORS.heroMuted, fontSize: 11, fontWeight: '600' },
  heroSafeAmount: { color: COLORS.heroAmount, fontSize: 12, fontWeight: '800', textAlign: 'right', fontVariant: ['tabular-nums'] },
  metricGrid: { flexDirection: 'row', gap: 10 },
  metricGridWide: { gap: 13 },
  metricCard: { flex: 1, minWidth: 0, backgroundColor: COLORS.surface, borderRadius: 16, padding: 14, borderWidth: 1, borderColor: COLORS.line, shadowColor: COLORS.green, shadowOpacity: 0.035, shadowRadius: 8, shadowOffset: { width: 0, height: 3 }, elevation: 1 },
  metricIcon: { width: 30, height: 30, borderRadius: 10, alignItems: 'center', justifyContent: 'center', marginBottom: 10 },
  metricLabel: { color: COLORS.muted, fontSize: 10, lineHeight: 14, fontWeight: '600', minHeight: 27 },
  metricAmount: { color: COLORS.ink, fontSize: 14, fontWeight: '800', marginTop: 3, fontVariant: ['tabular-nums'] },
  metricDetail: { color: COLORS.muted, fontSize: 10, marginTop: 4, minHeight: 14 },
  budgetSnapshotCard: { gap: 11 },
  budgetSnapshotHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  budgetSnapshotTitle: { color: COLORS.ink, fontSize: 15, fontWeight: '800' },
  budgetSnapshotSubtitle: { color: COLORS.muted, fontSize: 10, marginTop: 3 },
  budgetSnapshotAction: { minHeight: 40, justifyContent: 'center', paddingHorizontal: 10 },
  budgetSnapshotActionText: { color: COLORS.green, fontSize: 10, fontWeight: '800' },
  budgetSnapshotRow: { gap: 6, paddingTop: 10, borderTopWidth: 1, borderTopColor: COLORS.divider },
  budgetSnapshotValues: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 10 },
  budgetSnapshotCategory: { flex: 1, color: COLORS.secondaryInk, fontSize: 11, fontWeight: '700' },
  budgetSnapshotAmount: { color: COLORS.ink, fontSize: 10, fontWeight: '700', fontVariant: ['tabular-nums'] },
  budgetSnapshotStatus: { color: COLORS.warning, fontSize: 9, fontWeight: '700' },
  budgetSnapshotOver: { color: COLORS.expense },
  budgetSnapshotEmpty: { flexDirection: 'row', alignItems: 'center', gap: 9, borderTopWidth: 1, borderTopColor: COLORS.divider, paddingTop: 10 },
  budgetSnapshotEmptyText: { flex: 1, color: COLORS.muted, fontSize: 10, lineHeight: 15 },
  quickAccessHeading: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 9 },
  quickAccessTitle: { color: COLORS.ink, fontSize: 16, fontWeight: '700' },
  quickAccessSubtitle: { color: COLORS.muted, fontSize: 9 },
  quickAccessGrid: { flexDirection: 'row', gap: 9 },
  quickAccessGridWide: { gap: 13 },
  quickAccessCard: { flex: 1, minWidth: 0, backgroundColor: COLORS.surface, borderRadius: 16, borderWidth: 1, borderColor: COLORS.line, padding: 12, shadowColor: COLORS.green, shadowOpacity: 0.035, shadowRadius: 8, shadowOffset: { width: 0, height: 3 }, elevation: 1 },
  quickAccessCardHeader: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  quickAccessIcon: { width: 30, height: 30, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  quickAccessIconGreen: { backgroundColor: COLORS.greenSoft },
  quickAccessIconBlue: { backgroundColor: COLORS.blueSoft },
  quickAccessCardTitle: { flex: 1, minWidth: 0, color: COLORS.ink, fontSize: 13, fontWeight: '700' },
  quickAccessCaption: { minHeight: 27, color: COLORS.muted, fontSize: 9, lineHeight: 13, marginTop: 6 },
  quickAccessMetricRow: { flexDirection: 'row', gap: 6, marginTop: 10 },
  quickAccessMetric: { flex: 1, minWidth: 0 },
  quickAccessMetricLabel: { color: COLORS.muted, fontSize: 8, fontWeight: '700', letterSpacing: 0.3 },
  quickAccessMetricValue: { color: COLORS.ink, fontSize: 12, fontWeight: '800', marginTop: 3, fontVariant: ['tabular-nums'] },
  quickAccessTopCategory: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 5, borderTopWidth: 1, borderTopColor: COLORS.line, marginTop: 9, paddingTop: 7 },
  quickAccessTopLabel: { color: COLORS.muted, fontSize: 8, fontWeight: '700' },
  quickAccessTopValue: { flex: 1, color: COLORS.green, fontSize: 9, fontWeight: '700', textAlign: 'right', fontVariant: ['tabular-nums'] },
  quickAddCard: { backgroundColor: COLORS.surface, borderRadius: 16, borderWidth: 1, borderColor: COLORS.line, borderTopWidth: 3, borderTopColor: COLORS.greenStrong, padding: 15, gap: 10, shadowColor: COLORS.green, shadowOpacity: 0.035, shadowRadius: 8, shadowOffset: { width: 0, height: 3 }, elevation: 1 },
  quickAddHeader: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: 8 },
  quickAddTitle: { color: COLORS.ink, fontSize: 16, fontWeight: '800' },
  quickAddSubtitle: { color: COLORS.muted, fontSize: 9 },
  quickAddControls: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  quickAddDetailsToggle: { minHeight: 36, flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: 4, paddingHorizontal: 5 },
  quickAddDetailsText: { color: COLORS.redInk, fontSize: 10, fontWeight: '700' },
  quickAddAmountWrap: { flex: 1, minWidth: 70, height: 46, borderWidth: 1, borderColor: COLORS.line, borderRadius: 10, paddingHorizontal: 10, backgroundColor: COLORS.subtleSurface, flexDirection: 'row', alignItems: 'center', gap: 5 },
  quickAddCurrency: { color: COLORS.green, fontSize: 14, fontWeight: '800' },
  quickAddAmountInput: { flex: 1, minWidth: 0, height: '100%', color: COLORS.ink, fontSize: 13, fontWeight: '700', paddingVertical: 0, fontVariant: ['tabular-nums'] },
  quickAddTypeToggle: { flexDirection: 'row', borderRadius: 10, padding: 3, backgroundColor: COLORS.subtleSurface },
  quickAddTypeButton: { minHeight: 34, justifyContent: 'center', paddingHorizontal: 6, borderRadius: 8 },
  quickAddTypeButtonActive: { backgroundColor: COLORS.greenStrong },
  quickAddTypeText: { color: COLORS.muted, fontSize: 9, fontWeight: '700' },
  quickAddTypeTextActive: { color: COLORS.onGreen },
  quickAddButton: { minWidth: 54, minHeight: 46, borderRadius: 10, paddingHorizontal: 12, backgroundColor: COLORS.lime, alignItems: 'center', justifyContent: 'center' },
  quickAddButtonText: { color: COLORS.onLime, fontSize: 11, fontWeight: '800' },
  quickAddSelectorRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  quickAddLabel: { width: 52, color: COLORS.muted, fontSize: 8, fontWeight: '800', letterSpacing: 0.4 },
  quickAddChoices: { flexDirection: 'row', gap: 5, paddingRight: 4 },
  quickAddChip: { paddingHorizontal: 9, paddingVertical: 6 },
  quickAddSuggestion: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 7, borderRadius: 10, paddingHorizontal: 10, paddingVertical: 8, backgroundColor: COLORS.greenSoft },
  quickAddSuggestionText: { flex: 1, minWidth: 150, color: COLORS.secondaryInk, fontSize: 9, lineHeight: 14 },
  suggestedBadge: { color: COLORS.green, fontSize: 8, fontWeight: '900', letterSpacing: 0.6, textTransform: 'uppercase' },
  receiptSuggestion: { gap: 8, padding: 10, borderWidth: 1, borderColor: COLORS.line, borderRadius: 12, backgroundColor: COLORS.subtleSurface },
  receiptSuggestionActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 8 },
  quickAddSuggestionAction: { minHeight: 36, justifyContent: 'center', paddingHorizontal: 8 },
  quickAddSuggestionActionText: { color: COLORS.green, fontSize: 9, fontWeight: '800' },
  quickAddNoteWrap: { minHeight: 38, borderWidth: 1, borderColor: COLORS.line, borderRadius: 10, paddingHorizontal: 10, justifyContent: 'center', backgroundColor: COLORS.subtleSurface },
  quickAddNoteInput: { minHeight: 36, color: COLORS.ink, fontSize: 10, paddingVertical: 7 },
  quickAddTagToggle: { flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: 5, minHeight: 34, paddingHorizontal: 8 },
  quickAddTagToggleText: { color: COLORS.redInk, fontSize: 10, fontWeight: '700' },
  quickAddChips: { flexDirection: 'row', gap: 6, paddingRight: 4 },
  recurringPromptRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 11, borderTopWidth: 1, borderTopColor: COLORS.divider },
  recurringPromptCopy: { flex: 1, minWidth: 0, gap: 3 },
  recurringPromptTitle: { color: COLORS.ink, fontSize: 12, fontWeight: '700' },
  recurringPromptMeta: { color: COLORS.muted, fontSize: 9 },
  recurringPromptValue: { alignItems: 'flex-end', gap: 3 },
  recurringPromptAmount: { color: COLORS.ink, fontSize: 11, fontWeight: '800', fontVariant: ['tabular-nums'] },
  recurringPromptDue: { color: COLORS.warning, fontSize: 9, fontWeight: '700' },
  recurringPromptOverdue: { color: COLORS.expense },
  twoColumnRow: { gap: 13 },
  twoColumnWide: { flexDirection: 'row', alignItems: 'stretch' },
  card: { backgroundColor: COLORS.surface, borderRadius: 18, borderWidth: 1, borderColor: COLORS.line, padding: 18, shadowColor: COLORS.green, shadowOpacity: 0.035, shadowRadius: 9, shadowOffset: { width: 0, height: 3 }, elevation: 1 },
  categoryCard: { flex: 1.2 },
  columnCard: { flex: 1, minWidth: 0 },
  reportCard: { flex: 0.8, backgroundColor: COLORS.subtleSurface, borderColor: COLORS.line, padding: 18 },
  sectionHeading: { marginBottom: 12 },
  sectionTitle: { color: COLORS.ink, fontSize: 16, fontWeight: '700' },
  sectionSubtitle: { color: COLORS.muted, fontSize: 11, lineHeight: 16, marginTop: 4 },
  categoryRow: { marginTop: 12 },
  categoryLabelRow: { flexDirection: 'row', justifyContent: 'space-between', gap: 8, marginBottom: 7 },
  categoryLabel: { flex: 1, color: COLORS.secondaryInk, fontSize: 11, fontWeight: '600' },
  categoryAmount: { color: COLORS.ink, fontSize: 11, fontWeight: '700', fontVariant: ['tabular-nums'] },
  percentText: { color: COLORS.muted, fontSize: 10, fontWeight: '500' },
  progressTrack: { height: 6, borderRadius: 8, backgroundColor: COLORS.divider, overflow: 'hidden' },
  progressFill: { height: 6, minWidth: 2, borderRadius: 8, backgroundColor: COLORS.green },
  reportIcon: { width: 38, height: 38, borderRadius: 13, backgroundColor: COLORS.surface, alignItems: 'center', justifyContent: 'center', marginBottom: 13 },
  reportKicker: { color: COLORS.green, fontWeight: '800', fontSize: 9, letterSpacing: 1 },
  reportTitle: { color: COLORS.ink, fontSize: 17, fontWeight: '800', lineHeight: 22, marginTop: 7 },
  reportCopy: { color: COLORS.muted, fontSize: 12, lineHeight: 18, marginTop: 8 },
  reportLink: { flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 15 },
  reportLinkText: { color: COLORS.green, fontWeight: '700', fontSize: 12 },
  transactionsCard: { paddingBottom: 8 },
  recentTransactionsHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  viewAllButton: { minHeight: 40, flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 6 },
  viewAllText: { color: COLORS.redInk, fontSize: 11, fontWeight: '800' },
  listHeader: { gap: 2 },
  headerButtons: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 11 },
  secondaryButton: { backgroundColor: COLORS.lime, borderRadius: 11, paddingHorizontal: 12, paddingVertical: 10, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, flex: 1 },
  secondaryButtonText: { color: COLORS.onLime, fontWeight: '800', fontSize: 11 },
  clearButton: { paddingHorizontal: 12, paddingVertical: 9, borderRadius: 10, borderWidth: 1, borderColor: COLORS.line },
  clearButtonText: { color: COLORS.muted, fontSize: 11, fontWeight: '700' },
  filterRow: { gap: 7, paddingBottom: 11, paddingRight: 4 },
  filterChip: { minHeight: 36, justifyContent: 'center', borderWidth: 1, borderColor: COLORS.line, borderRadius: 18, paddingHorizontal: 11, paddingVertical: 7, backgroundColor: COLORS.surface },
  filterChipActive: { backgroundColor: COLORS.greenStrong, borderColor: COLORS.greenStrong },
  filterText: { color: COLORS.muted, fontSize: 10, fontWeight: '600' },
  filterTextActive: { color: COLORS.onGreen },
  transactionRow: { flexDirection: 'row', gap: 10, paddingVertical: 13, borderTopWidth: 1, borderTopColor: COLORS.divider },
  transactionIcon: { width: 34, height: 34, borderRadius: 11, backgroundColor: COLORS.subtleSurface, alignItems: 'center', justifyContent: 'center' },
  transactionMain: { flex: 1, minWidth: 0 },
  transactionTitleLine: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 7 },
  transactionMerchant: { flex: 1, color: COLORS.ink, fontSize: 12, fontWeight: '700' },
  transactionAmount: { color: COLORS.ink, fontSize: 12, fontWeight: '800', fontVariant: ['tabular-nums'] },
  creditAmount: { color: COLORS.income },
  transactionMeta: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 5, marginTop: 6 },
  transactionDate: { color: COLORS.muted, fontSize: 10, marginRight: 2 },
  sourceBadge: { borderRadius: 5, paddingHorizontal: 6, paddingVertical: 3 },
  sourceSms: { backgroundColor: COLORS.blueSoft },
  sourceBill: { backgroundColor: COLORS.blueSoft },
  sourceManual: { backgroundColor: COLORS.subtleSurface },
  sourceText: { color: COLORS.blueInk, fontSize: 8, fontWeight: '800' },
  categoryPill: { backgroundColor: COLORS.subtleSurface, borderRadius: 6, paddingHorizontal: 6, paddingVertical: 3 },
  categoryPillText: { color: COLORS.muted, fontSize: 8, fontWeight: '700' },
  transactionBottom: { marginTop: 7, gap: 5 },
  wasteBadge: { alignSelf: 'flex-start', borderRadius: 7, paddingHorizontal: 7, paddingVertical: 4, flexDirection: 'row', alignItems: 'center', gap: 4 },
  wasteBadgeActive: { backgroundColor: COLORS.redSoft },
  wasteBadgeInactive: { backgroundColor: COLORS.incomeSoft },
  wasteBadgeText: { fontSize: 9, fontWeight: '800' },
  wasteBadgeActiveText: { color: COLORS.redInk },
  wasteBadgeInactiveText: { color: COLORS.income },
  wasteReason: { color: COLORS.redInk, fontSize: 10, lineHeight: 15 },
  transactionNote: { color: COLORS.muted, fontSize: 10, marginTop: 5 },
  emptyHint: { minHeight: 142, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 18, paddingVertical: 20, borderWidth: 1, borderColor: COLORS.line, borderRadius: 16, backgroundColor: COLORS.subtleSurface },
  emptyIcon: { width: 40, height: 40, borderRadius: 14, backgroundColor: COLORS.blueSoft, alignItems: 'center', justifyContent: 'center', marginBottom: 10 },
  emptyTitle: { color: COLORS.ink, fontSize: 13, fontWeight: '800', textAlign: 'center' },
  emptyBody: { color: COLORS.muted, fontSize: 11, lineHeight: 17, textAlign: 'center', maxWidth: 300, marginTop: 5 },
  privacyNote: { color: COLORS.muted, textAlign: 'center', fontSize: 10, marginTop: 1, marginBottom: 5 },
  infoCard: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, padding: 15, backgroundColor: COLORS.greenSoft, borderWidth: 1, borderColor: COLORS.line, borderRadius: 16 },
  infoIcon: { width: 34, height: 34, borderRadius: 11, backgroundColor: COLORS.surface, alignItems: 'center', justifyContent: 'center' },
  infoCopy: { flex: 1 },
  infoTitle: { color: COLORS.green, fontSize: 12, fontWeight: '800' },
  infoBody: { color: COLORS.muted, fontSize: 11, lineHeight: 16, marginTop: 4 },
  sampleChipRow: { gap: 8, paddingBottom: 14 },
  sampleChip: { borderWidth: 1, borderColor: COLORS.line, borderRadius: 12, paddingHorizontal: 11, paddingVertical: 9, flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: COLORS.subtleSurface },
  sampleChipText: { color: COLORS.green, fontSize: 10, fontWeight: '700' },
  fieldLabel: { color: COLORS.muted, fontSize: 9, fontWeight: '800', letterSpacing: 0.85, marginBottom: 7, marginTop: 4 },
  input: { minHeight: 43, borderWidth: 1, borderColor: COLORS.line, borderRadius: 11, paddingHorizontal: 12, paddingVertical: 10, color: COLORS.ink, fontSize: 12, backgroundColor: COLORS.subtleSurface },
  smsInput: { minHeight: 138, paddingTop: 12, lineHeight: 18 },
  helperText: { color: COLORS.muted, fontSize: 10, lineHeight: 15, marginTop: 7, marginBottom: 9 },
  primaryButton: { minHeight: 46, borderRadius: 12, backgroundColor: COLORS.lime, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 8, marginTop: 12 },
  primaryButtonText: { color: COLORS.onLime, fontSize: 12, fontWeight: '800' },
  buttonDisabled: { opacity: 0.65 },
  inlineMessage: { flexDirection: 'row', alignItems: 'flex-start', gap: 7, borderRadius: 10, paddingHorizontal: 10, paddingVertical: 9, marginTop: 8 },
  inlineError: { backgroundColor: COLORS.redSoft },
  inlineWarning: { backgroundColor: COLORS.warningSoft },
  inlineSuccess: { backgroundColor: COLORS.incomeSoft },
  inlineMessageText: { flex: 1, fontSize: 10, lineHeight: 15 },
  inlineErrorText: { color: COLORS.redInk },
  inlineWarningText: { color: COLORS.amberInk },
  inlineSuccessText: { color: COLORS.income },
  secondaryToggle: { minHeight: 42, flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: 7, paddingHorizontal: 10, borderWidth: 1, borderColor: COLORS.line, borderRadius: 10, backgroundColor: COLORS.subtleSurface },
  secondaryToggleText: { color: COLORS.redInk, fontSize: 11, fontWeight: '700' },
  billGrid: { gap: 13 },
  billGridWide: { flexDirection: 'row', alignItems: 'flex-start' },
  billColumn: { flex: 1, minWidth: 0 },
  scanCard: { paddingBottom: 18 },
  manualCard: { paddingBottom: 18 },
  cardAccentIcon: { width: 38, height: 38, borderRadius: 12, backgroundColor: COLORS.greenSoft, alignItems: 'center', justifyContent: 'center', marginBottom: 12 },
  sampleReceiptButton: { minHeight: 42, backgroundColor: COLORS.subtleSurface, borderWidth: 1, borderColor: COLORS.line, borderRadius: 11, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 7, marginTop: 9 },
  sampleReceiptText: { color: COLORS.secondaryInk, fontSize: 11, fontWeight: '800' },
  smallPrint: { color: COLORS.muted, fontSize: 9, lineHeight: 14, textAlign: 'center', marginTop: 9 },
  formRow: { flexDirection: 'row', gap: 9 },
  formHalf: { flex: 1 },
  manualCategories: { gap: 7, paddingBottom: 10 },
  manualSplitList: { gap: 9, padding: 11, backgroundColor: COLORS.subtleSurface, borderWidth: 1, borderColor: COLORS.line, borderRadius: 12 },
  manualSplitRow: { gap: 8, paddingBottom: 8, borderBottomWidth: 1, borderBottomColor: COLORS.line },
  manualSplitHeading: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  manualSplitRemove: { color: COLORS.redInk, fontSize: 10, fontWeight: '700', padding: 6 },
  toggleRow: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 11, backgroundColor: COLORS.subtleSurface, borderRadius: 11, marginTop: 13 },
  checkbox: { width: 20, height: 20, borderRadius: 6, borderWidth: 1.5, borderColor: COLORS.line, alignItems: 'center', justifyContent: 'center' },
  checkboxChecked: { backgroundColor: COLORS.greenStrong, borderColor: COLORS.greenStrong },
  toggleCopy: { flex: 1 },
  toggleTitle: { color: COLORS.ink, fontSize: 11, fontWeight: '700' },
  toggleDetail: { color: COLORS.muted, fontSize: 9, marginTop: 3 },
  receiptCard: { borderWidth: 1, borderColor: COLORS.line, borderRadius: 14, padding: 13, marginTop: 11 },
  receiptHeader: { flexDirection: 'row', alignItems: 'center', gap: 9 },
  receiptIcon: { width: 34, height: 34, borderRadius: 11, backgroundColor: COLORS.greenSoft, alignItems: 'center', justifyContent: 'center' },
  receiptHeading: { flex: 1 },
  receiptMerchant: { color: COLORS.ink, fontSize: 12, fontWeight: '800' },
  receiptDate: { color: COLORS.muted, fontSize: 9, marginTop: 3 },
  receiptTotal: { color: COLORS.ink, fontSize: 13, fontWeight: '800', fontVariant: ['tabular-nums'] },
  receiptTotals: { flexDirection: 'row', gap: 8, marginVertical: 11 },
  receiptSubtotal: { flex: 1, backgroundColor: COLORS.subtleSurface, borderRadius: 9, padding: 9 },
  receiptSubtotalLabel: { color: COLORS.muted, fontSize: 9 },
  receiptSubtotalAmount: { color: COLORS.ink, fontSize: 11, fontWeight: '800', marginTop: 4, fontVariant: ['tabular-nums'] },
  receiptLine: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8, paddingVertical: 9, borderTopWidth: 1, borderTopColor: COLORS.divider },
  receiptLineTitle: { flex: 1 },
  receiptItemName: { color: COLORS.ink, fontSize: 10, fontWeight: '700' },
  receiptGroup: { color: COLORS.muted, fontSize: 9, marginTop: 3 },
  receiptWarning: { color: COLORS.redInk, fontSize: 9, lineHeight: 13, marginTop: 4 },
  receiptLineAmount: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  receiptItemAmount: { color: COLORS.ink, fontSize: 10, fontWeight: '700', fontVariant: ['tabular-nums'] },
  chatPage: { flex: 1 },
  chatInner: { flex: 1, paddingHorizontal: 16, paddingTop: 22, paddingBottom: 9 },
  chatInnerWide: { width: '100%', maxWidth: 900, alignSelf: 'center', paddingHorizontal: 24, paddingTop: 25 },
  coachInsightStrip: { gap: 9, paddingBottom: 11 },
  coachInsightCard: { width: 224, minHeight: 112, padding: 11, gap: 5, borderWidth: 1, borderColor: COLORS.line, borderTopWidth: 2, borderTopColor: COLORS.greenStrong, borderRadius: 13, backgroundColor: COLORS.surface },
  coachInsightHeader: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  coachInsightTitle: { flex: 1, color: COLORS.muted, fontSize: 9, fontWeight: '800', letterSpacing: 0.3 },
  coachInsightValue: { color: COLORS.ink, fontSize: 15, fontWeight: '800', fontVariant: ['tabular-nums'] },
  coachInsightDetail: { color: COLORS.secondaryInk, fontSize: 9, lineHeight: 13 },
  chatCard: { flex: 1, minHeight: 200, backgroundColor: COLORS.surface, borderWidth: 1, borderColor: COLORS.line, borderRadius: 18, overflow: 'hidden', shadowColor: COLORS.green, shadowOpacity: 0.04, shadowRadius: 10, shadowOffset: { width: 0, height: 3 }, elevation: 1 },
  chatMessages: { flex: 1 },
  chatMessageContent: { padding: 15, gap: 12 },
  chatWelcome: { alignItems: 'center', paddingTop: 32, paddingHorizontal: 20 },
  coachAvatar: { width: 50, height: 50, borderRadius: 17, backgroundColor: COLORS.lime, alignItems: 'center', justifyContent: 'center', marginBottom: 12 },
  chatWelcomeTitle: { color: COLORS.ink, fontSize: 16, fontWeight: '800', textAlign: 'center' },
  chatWelcomeText: { color: COLORS.muted, fontSize: 11, lineHeight: 17, textAlign: 'center', maxWidth: 270, marginTop: 6 },
  messageRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 7, maxWidth: '90%' },
  userMessageRow: { alignSelf: 'flex-end', justifyContent: 'flex-end' },
  messageAvatar: { width: 24, height: 24, borderRadius: 8, backgroundColor: COLORS.lime, alignItems: 'center', justifyContent: 'center', marginBottom: 3 },
  messageBubble: { paddingHorizontal: 12, paddingVertical: 10, borderRadius: 14 },
  assistantBubble: { backgroundColor: COLORS.greenSoft, borderBottomLeftRadius: 4 },
  userBubble: { backgroundColor: COLORS.greenStrong, borderBottomRightRadius: 4 },
  messageText: { color: COLORS.ink, fontSize: 12, lineHeight: 19 },
  userMessageText: { color: COLORS.onGreen },
  typingRow: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  typingBubble: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, paddingVertical: 9, borderRadius: 13, backgroundColor: COLORS.greenSoft },
  typingText: { color: COLORS.muted, fontSize: 10 },
  chatContextNote: { flexDirection: 'row', alignItems: 'flex-start', gap: 7, backgroundColor: COLORS.blueSoft, borderRadius: 10, padding: 9, marginTop: 8 },
  chatContextText: { flex: 1, color: COLORS.blueInk, fontSize: 10, lineHeight: 15 },
  chatComposer: { borderTopWidth: 1, borderTopColor: COLORS.line, paddingHorizontal: 12, paddingVertical: 10, backgroundColor: COLORS.subtleSurface },
  promptRow: { gap: 7, paddingBottom: 10 },
  promptChip: { minHeight: 34, justifyContent: 'center', borderWidth: 1, borderColor: COLORS.line, borderRadius: 16, paddingHorizontal: 11, paddingVertical: 7, backgroundColor: COLORS.surface },
  promptText: { color: COLORS.green, fontSize: 9, fontWeight: '700' },
  chatInputRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 8, borderWidth: 1, borderColor: COLORS.line, borderRadius: 14, paddingLeft: 11, paddingRight: 5, paddingVertical: 5, backgroundColor: COLORS.surface },
  chatInput: { flex: 1, maxHeight: 82, minHeight: 38, color: COLORS.ink, fontSize: 12, lineHeight: 18, paddingTop: 8, paddingBottom: 6 },
  sendButton: { width: 38, height: 38, borderRadius: 12, backgroundColor: COLORS.greenStrong, alignItems: 'center', justifyContent: 'center' },
  sendDisabled: { opacity: 0.4 },
  chatDisclaimer: { color: COLORS.muted, textAlign: 'center', fontSize: 9, lineHeight: 13, marginTop: 8 },
  navOuter: { backgroundColor: COLORS.surface, borderTopWidth: 1, borderTopColor: COLORS.line, shadowColor: COLORS.green, shadowOpacity: 0.045, shadowRadius: 7, shadowOffset: { width: 0, height: -2 }, elevation: 4 },
  bottomNav: { height: Platform.OS === 'web' ? 66 : 67, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-around', paddingHorizontal: 5 },
  bottomNavWide: { maxWidth: 780, width: '100%', alignSelf: 'center' },
  navItem: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 2, height: '100%' },
  navIconWrap: { width: 36, height: 30, borderRadius: 11, alignItems: 'center', justifyContent: 'center' },
  navIconSelected: { backgroundColor: COLORS.greenSoft },
  navLabel: { color: COLORS.muted, fontSize: 8, fontWeight: '600' },
  navLabelSelected: { color: COLORS.green, fontWeight: '800' },
  });
}

const appStylesCache = new WeakMap<ThemePalette, ReturnType<typeof createAppStyles>>();

function useAppStyles(colors: ThemePalette): ReturnType<typeof createAppStyles> {
  return useMemo(() => {
    const cached = appStylesCache.get(colors);
    if (cached) return cached;
    const styles = createAppStyles(colors);
    appStylesCache.set(colors, styles);
    return styles;
  }, [colors]);
}
