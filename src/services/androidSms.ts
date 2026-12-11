import { NativeSmsMessage, SmsPermissionState } from './smsSyncTypes';

const unavailable: SmsPermissionState = {
  available: false,
  readGranted: false,
  message: 'Inbox SMS sync requires an Android native build. Web and Expo Go can use manual SMS paste.',
};

export function isNativeSmsAvailable(): boolean {
  return false;
}

export async function requestSmsPermissions(): Promise<SmsPermissionState> {
  return unavailable;
}

export async function fetchRecentInboxSms(_limit: number): Promise<NativeSmsMessage[]> {
  throw new Error(unavailable.message);
}
