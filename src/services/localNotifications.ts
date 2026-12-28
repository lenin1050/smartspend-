import * as Notifications from 'expo-notifications';
import { AndroidImportance, IosAuthorizationStatus } from 'expo-notifications';
import { Platform } from 'react-native';
import type { AppData } from '../types';

const CHANNEL_ID = 'trackyo-reminders';
const APP_NOTIFICATION_DATA = 'trackyoLocalNotification';

interface DesiredNotification {
  key: string;
  title: string;
  body: string;
  trigger: Notifications.NotificationTriggerInput;
}

interface NotificationSyncResult {
  monthlyReminderNotificationMonth: string;
  budgetWarningNotificationKeys: string[];
}

function monthKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}

function previousMonthKey(date: Date): string {
  return monthKey(new Date(date.getFullYear(), date.getMonth() - 1, 1));
}

function parseReminderTime(value: string): { hour: number; minute: number } {
  const [hour, minute] = value.split(':').map(Number);
  return { hour, minute };
}

function dateAtTime(day: string, hour: number, minute: number): Date | null {
  const match = day.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), hour, minute, 0, 0);
  return Number.isNaN(date.getTime()) ? null : date;
}

function notificationDate(date: Date): Notifications.DateTriggerInput {
  return {
    type: Notifications.SchedulableTriggerInputTypes.DATE,
    date,
    channelId: CHANNEL_ID,
  };
}

async function ensureChannel(): Promise<void> {
  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync(CHANNEL_ID, {
      name: 'Trackyo reminders',
      importance: AndroidImportance.DEFAULT,
      vibrationPattern: [0, 180],
      lightColor: '#DC2626',
    });
  }
}

export async function requestLocalNotificationPermission(): Promise<boolean> {
  if (Platform.OS === 'web') return false;
  await ensureChannel();
  const current = await Notifications.getPermissionsAsync();
  if (current.granted || current.ios?.status === IosAuthorizationStatus.PROVISIONAL) return true;
  const requested = await Notifications.requestPermissionsAsync();
  return requested.granted || requested.ios?.status === IosAuthorizationStatus.PROVISIONAL;
}

export async function syncLocalNotifications(data: AppData): Promise<NotificationSyncResult> {
  const result: NotificationSyncResult = {
    monthlyReminderNotificationMonth: data.settings.monthlyReminderNotificationMonth,
    budgetWarningNotificationKeys: data.settings.budgetWarningNotificationKeys,
  };
  if (Platform.OS === 'web') return result;

  await ensureChannel();
  const permissions = await Notifications.getPermissionsAsync();
  const permitted = permissions.granted
    || permissions.ios?.status === IosAuthorizationStatus.PROVISIONAL;
  const desired: DesiredNotification[] = [];
  const handledNotificationKeys = new Set<string>();

  if (data.settings.notificationsEnabled && permitted) {
    const now = new Date();
    const { hour, minute } = parseReminderTime(data.settings.dailyReminderTime);
    const todayKey = monthKey(now) + `-${String(now.getDate()).padStart(2, '0')}`;
    const hasLoggedExpenseToday = data.transactions.some(
      (transaction) => transaction.type === 'Debit' && transaction.date === todayKey,
    );
    let dailyDate = dateAtTime(todayKey, hour, minute);
    if (!dailyDate || hasLoggedExpenseToday || dailyDate.getTime() <= now.getTime()) {
      dailyDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, hour, minute, 0, 0);
    }
    desired.push({
      key: `daily:${dailyDate.toISOString()}`,
      title: 'A quick expense check-in',
      body: 'No expenses are logged for today yet. Add today’s spending when you have a moment.',
      trigger: notificationDate(dailyDate),
    });

    const thisMonth = monthKey(now);
    const lastMonth = previousMonthKey(now);
    if (
      now.getDate() <= 3
      && data.settings.monthlyReportSentMonth !== lastMonth
      && data.settings.monthlyReportReminderDismissedMonth !== thisMonth
    ) {
      const notificationKey = `monthly:${thisMonth}`;
      desired.push({
        key: notificationKey,
        title: 'Your monthly report is ready',
        body: `Review, download, or email your ${lastMonth} expense report from Stats.`,
        trigger: notificationDate(new Date(Date.now() + 1000)),
      });
      if (data.settings.monthlyReminderNotificationMonth === thisMonth) {
        handledNotificationKeys.add(notificationKey);
      } else {
        result.monthlyReminderNotificationMonth = thisMonth;
      }
    } else {
      let nextMonthStart = new Date(now.getFullYear(), now.getMonth(), 1, 9, 0, 0, 0);
      if (nextMonthStart.getTime() <= now.getTime()) nextMonthStart = new Date(now.getFullYear(), now.getMonth() + 1, 1, 9, 0, 0, 0);
      let reportMonth = previousMonthKey(nextMonthStart);
      while (data.settings.monthlyReportSentMonth === reportMonth) {
        nextMonthStart = new Date(nextMonthStart.getFullYear(), nextMonthStart.getMonth() + 1, 1, 9, 0, 0, 0);
        reportMonth = previousMonthKey(nextMonthStart);
      }
      if (data.settings.monthlyReportSentMonth !== reportMonth) {
        desired.push({
          key: `monthly:${monthKey(nextMonthStart)}`,
          title: 'Your monthly report is ready',
          body: `Review, download, or email your ${reportMonth} expense report from Stats.`,
          trigger: notificationDate(nextMonthStart),
        });
      }
    }

    for (const bill of data.recurringBills.filter((item) => item.isActive)) {
      const dueDate = dateAtTime(bill.nextDueDate, hour, minute);
      if (!dueDate || dueDate.getTime() < now.getTime() || dueDate.getTime() > now.getTime() + 7 * 86400000) continue;
      desired.push({
        key: `bill:${bill.id}:${bill.nextDueDate}:${hour}:${minute}`,
        title: 'Upcoming bill reminder',
        body: `${bill.title} is due ${bill.nextDueDate} · ${new Intl.NumberFormat('en-IN', {
          style: 'currency',
          currency: 'INR',
          maximumFractionDigits: 0,
        }).format(bill.amount)}.`,
        trigger: notificationDate(dueDate),
      });
    }

    const monthBudgets = data.budgets.filter((budget) => budget.month === thisMonth && budget.amount > 0);
    const monthlyExpenses = data.transactions.filter(
      (transaction) => transaction.type === 'Debit' && transaction.date.slice(0, 7) === thisMonth,
    );
    const budgetKeys = new Set(result.budgetWarningNotificationKeys);
    for (const budget of monthBudgets) {
      const spent = monthlyExpenses
        .filter((transaction) => !budget.category || transaction.category === budget.category)
        .reduce((sum, transaction) => sum + transaction.amount, 0);
      const warningKey = `${thisMonth}:${budget.id}`;
      if (spent < budget.amount * 0.8) continue;
      const notificationKey = `budget:${warningKey}`;
      desired.push({
        key: notificationKey,
        title: spent >= budget.amount ? 'Budget limit reached' : 'Budget getting close',
        body: `${budget.category ?? 'Monthly'} spending is ${Math.round(spent / budget.amount * 100)}% of its ${new Intl.NumberFormat('en-IN', {
          style: 'currency',
          currency: 'INR',
          maximumFractionDigits: 0,
        }).format(budget.amount)} cap.`,
        trigger: notificationDate(new Date(Date.now() + 1000)),
      });
      if (budgetKeys.has(warningKey)) {
        handledNotificationKeys.add(notificationKey);
      } else {
        budgetKeys.add(warningKey);
      }
    }
    result.budgetWarningNotificationKeys = [...budgetKeys].slice(-100);
  }

  const existing = (await Notifications.getAllScheduledNotificationsAsync())
    .filter((item) => item.content.data?.[APP_NOTIFICATION_DATA] === true);
  const desiredKeys = new Set(desired.map((item) => item.key));
  const existingKeys = new Set(existing.map((item) => String(item.content.data?.localKey ?? '')));

  await Promise.all(existing
    .filter((item) => !desiredKeys.has(String(item.content.data?.localKey ?? '')))
    .map((item) => Notifications.cancelScheduledNotificationAsync(item.identifier)));

  for (const item of desired) {
    if (existingKeys.has(item.key) || handledNotificationKeys.has(item.key)) continue;
    await Notifications.scheduleNotificationAsync({
      content: {
        title: item.title,
        body: item.body,
        data: { [APP_NOTIFICATION_DATA]: true, localKey: item.key },
      },
      trigger: item.trigger,
    });
  }
  return result;
}
