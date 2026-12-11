import AsyncStorage from '@react-native-async-storage/async-storage';
import { AppData } from '../types';
import { decryptStorageData, encryptStorageData } from './storageCipher';

const STORAGE_KEY = 'smartspendai.data.v1';
const ENCRYPTED_PREFIX = 'smartspendai.enc.v1:';

export const EMPTY_APP_DATA: AppData = {
  transactions: [],
  receipts: [],
  chatHistory: [],
};

export async function loadAppData(): Promise<AppData> {
  const saved = await AsyncStorage.getItem(STORAGE_KEY);
  if (!saved) return EMPTY_APP_DATA;

  const isEncrypted = saved.startsWith(ENCRYPTED_PREFIX);
  const plaintext = isEncrypted ? await decryptStorageData(saved) : saved;
  const parsed: unknown = JSON.parse(plaintext);
  if (!parsed || typeof parsed !== 'object') return EMPTY_APP_DATA;

  const data = parsed as Partial<AppData>;
  const appData = {
    transactions: Array.isArray(data.transactions) ? data.transactions : [],
    receipts: Array.isArray(data.receipts) ? data.receipts : [],
    chatHistory: Array.isArray(data.chatHistory) ? data.chatHistory : [],
  };

  if (!isEncrypted) await saveAppData(appData);
  return appData;
}

export async function saveAppData(data: AppData): Promise<void> {
  await AsyncStorage.setItem(STORAGE_KEY, await encryptStorageData(JSON.stringify(data)));
}
