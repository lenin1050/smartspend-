import { PermissionsAndroid, Platform } from 'react-native';
import { NativeSmsMessage, SmsPermissionState } from './smsSyncTypes';

declare const require: (moduleName: string) => unknown;

interface SmsReader {
  list(
    filter: string,
    onError: (error: unknown) => void,
    onSuccess: (count: number, messages: string) => void,
  ): void;
}

interface NativeSmsModules {
  reader: SmsReader;
}

let cachedModules: NativeSmsModules | null | undefined;

function objectRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null
    ? value as Record<string, unknown>
    : null;
}

function loadNativeSmsModules(): NativeSmsModules | null {
  if (Platform.OS !== 'android') return null;
  if (cachedModules !== undefined) return cachedModules;

  try {
    const readerRecord = objectRecord(require('react-native-get-sms-android'));
    if (typeof readerRecord?.list !== 'function') {
      cachedModules = null;
      return cachedModules;
    }

    cachedModules = {
      reader: { list: readerRecord.list as SmsReader['list'] },
    };
    return cachedModules;
  } catch {
    cachedModules = null;
    return null;
  }
}

export function isNativeSmsAvailable(): boolean {
  return loadNativeSmsModules() !== null;
}

export async function requestSmsPermissions(): Promise<SmsPermissionState> {
  if (!loadNativeSmsModules()) {
    return {
      available: false,
      readGranted: false,
      message: 'SMS native modules are unavailable in Expo Go. Use an Android development build or paste messages manually.',
    };
  }

  let readGranted = false;
  try {
    const readPermission = PermissionsAndroid.PERMISSIONS.READ_SMS;
    readGranted = await PermissionsAndroid.check(readPermission);

    if (!readGranted) {
      readGranted = (await PermissionsAndroid.request(readPermission, {
        title: 'Allow SmartSpendAI to read bank SMS?',
        message: 'SmartSpendAI scans recent inbox messages for bank and UPI transaction alerts so you can track expenses automatically.',
        buttonPositive: 'Allow',
        buttonNegative: 'Not now',
      })) === PermissionsAndroid.RESULTS.GRANTED;
    }
  } catch (error) {
    return {
      available: true,
      readGranted,
      message: `SMS permission request failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }

  return {
    available: true,
    readGranted,
    message: readGranted
      ? 'Inbox SMS access is enabled.'
      : 'Inbox access was not granted. You can still paste bank SMS messages manually.',
  };
}

export async function fetchRecentInboxSms(limit: number): Promise<NativeSmsMessage[]> {
  const modules = loadNativeSmsModules();
  if (!modules) throw new Error('SMS native modules are unavailable.');

  const messages = await new Promise<unknown[]>((resolve, reject) => {
    try {
      modules.reader.list(
        JSON.stringify({ box: 'inbox', indexFrom: 0, maxCount: limit, sortOrder: 'date DESC' }),
        (error) => reject(new Error(String(error))),
        (_count, result) => {
          try {
            const parsed: unknown = JSON.parse(result);
            if (!Array.isArray(parsed)) throw new Error('The inbox returned an invalid SMS list.');
            resolve(parsed);
          } catch (error) {
            reject(error);
          }
        },
      );
    } catch (error) {
      reject(error);
    }
  });

  return messages
    .map((value): NativeSmsMessage | null => {
      const message = objectRecord(value);
      if (!message || typeof message.body !== 'string' || !message.body.trim()) return null;
      const timestamp = Number(message.date ?? message.timestamp);
      const idValue = message._id ?? message.id;
      return {
        id: idValue === undefined || idValue === null ? undefined : String(idValue),
        address: typeof message.address === 'string' ? message.address : '',
        body: message.body,
        timestamp: Number.isFinite(timestamp) ? timestamp : 0,
      };
    })
    .filter((message): message is NativeSmsMessage => message !== null)
    .sort((left, right) => right.timestamp - left.timestamp)
    .slice(0, Math.max(0, limit));
}
