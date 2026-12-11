import AsyncStorage from '@react-native-async-storage/async-storage';
import { AppData } from '../types';

const STORAGE_KEY = 'smartspendai.data.v1';

export const EMPTY_APP_DATA: AppData = {
  transactions: [],
  receipts: [],
  chatHistory: [],
};

export async function loadAppData(): Promise<AppData> {
  const saved = await AsyncStorage.getItem(STORAGE_KEY);
  if (!saved) return EMPTY_APP_DATA;

  const parsed: unknown = JSON.parse(saved);
  if (!parsed || typeof parsed !== 'object') return EMPTY_APP_DATA;

  const data = parsed as Partial<AppData>;
  return {
    transactions: Array.isArray(data.transactions) ? data.transactions : [],
    receipts: Array.isArray(data.receipts) ? data.receipts : [],
    chatHistory: Array.isArray(data.chatHistory) ? data.chatHistory : [],
  };
}

export async function saveAppData(data: AppData): Promise<void> {
  await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(data));
}
