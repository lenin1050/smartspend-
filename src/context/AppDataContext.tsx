import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Platform } from 'react-native';
import { AppData, OfflineParsedTransactionSuggestion, Transaction } from '../types';
import { EMPTY_APP_DATA, loadAppData, saveAppData } from '../services/storage';
import { createSmsTransaction, parseSmsMessages } from '../services/offlineFinanceService';
import { syncLocalNotifications } from '../services/localNotifications';
import { accountForSms, categoryFromMerchantRules, findDuplicateTransaction } from '../services/financeData';
import { fetchRecentInboxSms, requestSmsPermissions } from '../services/androidSms';
import { getPrimarySmsDeduplicationKey, getSmsDeduplicationKeys, isBankTransactionSms, NativeSmsMessage } from '../services/smsSyncTypes';
import {
  AUTO_FILL_CONFIDENCE,
  recordOfflineLearning,
  recordOfflineLearningForTransactions,
  SUGGESTION_CONFIDENCE,
} from '../services/offlineMlEngine';

const SMS_INBOX_FETCH_LIMIT = 200;

type SmsMessageTone = 'success' | 'warning' | 'error';

interface AppDataContextValue {
  data: AppData;
  hydrated: boolean;
  passcodeUnlocked: boolean;
  unlockApp: () => void;
  lockApp: () => void;
  storageMessage: string;
  notificationMessage: string;
  updateData: (updater: (current: AppData) => AppData) => void;
  smsSyncing: boolean;
  smsMessage: string;
  smsMessageTone: SmsMessageTone;
  smsSuggestions: OfflineParsedTransactionSuggestion[];
  acceptSmsSuggestion: (transactionId: string) => void;
  dismissSmsSuggestion: (transactionId: string) => void;
  syncInboxSms: () => Promise<void>;
}

const AppDataContext = createContext<AppDataContextValue | null>(null);

export function AppDataProvider({ children }: React.PropsWithChildren): React.JSX.Element {
  const [data, setData] = useState<AppData>(EMPTY_APP_DATA);
  const [hydrated, setHydrated] = useState(false);
  const [passcodeUnlocked, setPasscodeUnlocked] = useState(false);
  const [storageAvailable, setStorageAvailable] = useState(false);
  const [storageMessage, setStorageMessage] = useState('');
  const [notificationMessage, setNotificationMessage] = useState('');
  const [smsSyncing, setSmsSyncing] = useState(false);
  const [smsMessage, setSmsMessage] = useState('');
  const [smsMessageTone, setSmsMessageTone] = useState<SmsMessageTone>('warning');
  const [smsSuggestions, setSmsSuggestions] = useState<OfflineParsedTransactionSuggestion[]>([]);
  const processedSmsKeys = useRef(new Set<string>());
  const syncInProgress = useRef(false);
  const dataRef = useRef(data);

  const updateData = useCallback((updater: (current: AppData) => AppData) => {
    setData(updater);
  }, []);

  const setSmsNotice = useCallback((message: string, tone: SmsMessageTone) => {
    setSmsMessage(message);
    setSmsMessageTone(tone);
  }, []);

  useEffect(() => {
    let active = true;
    loadAppData()
      .then((saved) => {
        if (active) {
          processedSmsKeys.current = new Set(
            saved.transactions.flatMap((transaction) => transaction.externalId ? [transaction.externalId] : []),
          );
          setPasscodeUnlocked(!saved.settings.passcodeEnabled);
          setData(saved);
          setStorageAvailable(true);
        }
      })
      .catch(() => {
        if (active) setStorageMessage('Saved data could not be loaded and was left untouched. New changes will not persist until the storage issue is resolved.');
      })
      .finally(() => {
        if (active) setHydrated(true);
      });
    return () => {
      active = false;
    };
  }, []);

  const unlockApp = useCallback(() => setPasscodeUnlocked(true), []);
  const lockApp = useCallback(() => setPasscodeUnlocked(false), []);

  useEffect(() => {
    if (!hydrated || !storageAvailable) return;
    const timer = setTimeout(() => {
      saveAppData(data)
        .then(() => setStorageMessage(''))
        .catch(() => {
          setStorageMessage('Could not save your changes to local storage. Please check available device storage.');
        });
    }, 120);
    return () => clearTimeout(timer);
  }, [data, hydrated, storageAvailable]);

  useEffect(() => {
    dataRef.current = data;
  }, [data]);

  useEffect(() => {
    if (!hydrated) return;
    let active = true;
    syncLocalNotifications(data)
      .then((result) => {
        if (!active) return;
        const keysChanged = result.budgetWarningNotificationKeys.length !== data.settings.budgetWarningNotificationKeys.length
          || result.budgetWarningNotificationKeys.some((key, index) => key !== data.settings.budgetWarningNotificationKeys[index]);
        if (
          keysChanged
          || result.monthlyReminderNotificationMonth !== data.settings.monthlyReminderNotificationMonth
        ) {
          updateData((current) => ({
            ...current,
            settings: {
              ...current.settings,
              budgetWarningNotificationKeys: result.budgetWarningNotificationKeys,
              monthlyReminderNotificationMonth: result.monthlyReminderNotificationMonth,
            },
          }));
        }
        setNotificationMessage('');
      })
      .catch((error: unknown) => {
        if (active) {
          setNotificationMessage(`Local reminders could not be scheduled: ${error instanceof Error ? error.message : String(error)}`);
        }
      });
    return () => {
      active = false;
    };
  }, [data, hydrated, updateData]);

  const trackSmsMessages = useCallback(async (messages: NativeSmsMessage[]): Promise<{ added: number; suggested: number }> => {
    const freshMessages: NativeSmsMessage[] = [];
    for (const message of messages) {
      if (!isBankTransactionSms(message.body)) continue;
      const keys = getSmsDeduplicationKeys(message);
      if (!keys.length || keys.some((key) => processedSmsKeys.current.has(key))) continue;
      keys.forEach((key) => processedSmsKeys.current.add(key));
      freshMessages.push(message);
    }

    if (!freshMessages.length) return { added: 0, suggested: 0 };
    try {
      const currentData = dataRef.current;
      const parsed = await parseSmsMessages(
        freshMessages.map((message) => message.body),
        currentData.merchantRules,
        currentData.offlineLearning,
      );
      const candidates: OfflineParsedTransactionSuggestion[] = parsed.flatMap((item, index) => item.amount > 0
        ? [{
          transaction: {
            ...createSmsTransaction(
            {
              ...item,
              category: categoryFromMerchantRules(freshMessages[index].body, currentData.merchantRules) ?? item.category,
            },
            accountForSms(currentData, freshMessages[index].body),
            ),
            externalId: getPrimarySmsDeduplicationKey(freshMessages[index]),
          },
          confidence: item.confidence ?? 0,
          reasons: item.reasons ?? [],
        }]
        : []);
      const transactions = candidates
        .filter((item) => item.confidence >= AUTO_FILL_CONFIDENCE)
        .map((item) => item.transaction);
      const suggested = candidates.filter((item) => (
        item.confidence >= SUGGESTION_CONFIDENCE
        && item.confidence < AUTO_FILL_CONFIDENCE
      ));
      if (suggested.length) setSmsSuggestions((current) => [...suggested, ...current].slice(0, 20));
      const seenIds = new Set(currentData.transactions.flatMap((transaction) => transaction.externalId ? [transaction.externalId] : []));
      const acceptedTransactions: Transaction[] = [];
      for (const transaction of transactions) {
        if (!transaction.externalId || seenIds.has(transaction.externalId)) continue;
        if (findDuplicateTransaction([...currentData.transactions, ...acceptedTransactions], transaction)) continue;
        seenIds.add(transaction.externalId);
        acceptedTransactions.push(transaction);
      }
      updateData((current) => {
        const existingIds = new Set(
          current.transactions.flatMap((transaction) => transaction.externalId ? [transaction.externalId] : []),
        );
        const newTransactions: Transaction[] = [];
        for (const transaction of acceptedTransactions) {
          if (!transaction.externalId || existingIds.has(transaction.externalId)) continue;
          if (findDuplicateTransaction([...current.transactions, ...newTransactions], transaction)) continue;
          existingIds.add(transaction.externalId);
          newTransactions.push(transaction);
        }
        if (!newTransactions.length) return current;
        const offlineLearning = recordOfflineLearningForTransactions(current.offlineLearning, newTransactions);
        return { ...current, transactions: [...newTransactions, ...current.transactions], offlineLearning };
      });
      return { added: acceptedTransactions.length, suggested: suggested.length };
    } catch (error) {
      for (const message of freshMessages) {
        getSmsDeduplicationKeys(message).forEach((key) => processedSmsKeys.current.delete(key));
      }
      throw error;
    }
  }, [updateData]);

  const acceptSmsSuggestion = useCallback((transactionId: string) => {
    const suggestion = smsSuggestions.find((item) => item.transaction.id === transactionId);
    if (!suggestion) return;
    updateData((current) => {
      if (findDuplicateTransaction(current.transactions, suggestion.transaction)) return current;
      return {
        ...current,
        transactions: [suggestion.transaction, ...current.transactions],
        offlineLearning: recordOfflineLearning(current.offlineLearning, suggestion.transaction),
      };
    });
    setSmsSuggestions((current) => current.filter((item) => item.transaction.id !== transactionId));
  }, [smsSuggestions, updateData]);

  const dismissSmsSuggestion = useCallback((transactionId: string) => {
    setSmsSuggestions((current) => current.filter((item) => item.transaction.id !== transactionId));
  }, []);

  const syncInboxSms = useCallback(async (): Promise<void> => {
    if (Platform.OS !== 'android') {
      setSmsNotice('Inbox SMS sync is Android-only. Paste bank messages here on Web or iOS.', 'warning');
      return;
    }
    if (syncInProgress.current) return;

    syncInProgress.current = true;
    setSmsSyncing(true);
    setSmsNotice('Checking SMS access and syncing recent inbox messages…', 'warning');
    try {
      const permissions = await requestSmsPermissions();
      if (!permissions.available) {
        setSmsNotice(permissions.message, 'warning');
        return;
      }

      if (!permissions.readGranted) {
        setSmsNotice(permissions.message, 'warning');
        return;
      }

      const inboxMessages = await fetchRecentInboxSms(SMS_INBOX_FETCH_LIMIT);
      const transactionMessages = inboxMessages.filter((message) => isBankTransactionSms(message.body));
      const result = await trackSmsMessages(transactionMessages);
      setSmsNotice([
        result.added ? `Added ${result.added} high-confidence transaction SMS.` : '',
        result.suggested ? `${result.suggested} medium-confidence message${result.suggested === 1 ? '' : 's'} ready for review below.` : '',
        !result.added && !result.suggested ? `No new high-confidence bank or UPI transaction SMS found in the latest ${SMS_INBOX_FETCH_LIMIT} messages.` : '',
      ].filter(Boolean).join(' '), result.added ? 'success' : 'warning');
    } catch (error) {
      setSmsNotice(
        `Could not sync inbox SMS: ${error instanceof Error ? error.message : String(error)}. You can paste messages manually.`,
        'error',
      );
    } finally {
      syncInProgress.current = false;
      setSmsSyncing(false);
    }
  }, [setSmsNotice, trackSmsMessages]);

  useEffect(() => {
    if (!hydrated || Platform.OS !== 'android') return undefined;
    const timer = setTimeout(() => { void syncInboxSms(); }, 0);
    return () => clearTimeout(timer);
  }, [hydrated, syncInboxSms]);

  const value = useMemo(
    () => ({
      data,
      hydrated,
      passcodeUnlocked,
      unlockApp,
      lockApp,
      storageMessage,
      notificationMessage,
      updateData,
      smsSyncing,
      smsMessage,
      smsMessageTone,
      smsSuggestions,
      acceptSmsSuggestion,
      dismissSmsSuggestion,
      syncInboxSms,
    }),
    [data, hydrated, passcodeUnlocked, unlockApp, lockApp, storageMessage, notificationMessage, updateData, smsSyncing, smsMessage, smsMessageTone, smsSuggestions, acceptSmsSuggestion, dismissSmsSuggestion, syncInboxSms],
  );

  return <AppDataContext.Provider value={value}>{children}</AppDataContext.Provider>;
}

export function useAppData(): AppDataContextValue {
  const context = useContext(AppDataContext);
  if (!context) throw new Error('useAppData must be used within AppDataProvider');
  return context;
}
