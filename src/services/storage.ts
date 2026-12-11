import AsyncStorage from '@react-native-async-storage/async-storage';
import { AppData } from '../types';
import { decryptStorageData, encryptStorageData } from './storageCipher';
import { createEmptyAppData, normalizeAppData } from './financeData';

const STORAGE_KEY = 'smartspendai.data.v1';
const ENCRYPTED_PREFIX = 'smartspendai.enc.v1:';

export const EMPTY_APP_DATA: AppData = createEmptyAppData();

export async function loadAppData(): Promise<AppData> {
  const saved = await AsyncStorage.getItem(STORAGE_KEY);
  if (!saved) return EMPTY_APP_DATA;

  const isEncrypted = saved.startsWith(ENCRYPTED_PREFIX);
  const plaintext = isEncrypted ? await decryptStorageData(saved) : saved;
  const parsed: unknown = JSON.parse(plaintext);
  if (!parsed || typeof parsed !== 'object') return EMPTY_APP_DATA;

  const appData = normalizeAppData(parsed);
  if (!isEncrypted) await saveAppData(appData);
  return appData;
}

export async function saveAppData(data: AppData): Promise<void> {
  await AsyncStorage.setItem(STORAGE_KEY, await encryptStorageData(JSON.stringify(data)));
}
