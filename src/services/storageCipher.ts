import { AESEncryptionKey, AESSealedData, aesDecryptAsync, aesEncryptAsync } from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';

const KEY_NAME = 'smartspendai.storage.key.v1';
const ENCRYPTED_PREFIX = 'smartspendai.enc.v1:native:';

let keyPromise: Promise<AESEncryptionKey> | undefined;

async function getExistingKey(): Promise<AESEncryptionKey | null> {
  const encodedKey = await SecureStore.getItemAsync(KEY_NAME);
  return encodedKey ? AESEncryptionKey.import(encodedKey, 'hex') : null;
}

async function getOrCreateKey(): Promise<AESEncryptionKey> {
  if (!keyPromise) {
    keyPromise = (async () => {
      const existingKey = await getExistingKey();
      if (existingKey) return existingKey;

      const key = await AESEncryptionKey.generate();
      await SecureStore.setItemAsync(KEY_NAME, await key.encoded('hex'), {
        keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
      });
      return key;
    })();
  }

  try {
    return await keyPromise;
  } catch (error) {
    keyPromise = undefined;
    throw error;
  }
}

export async function encryptStorageData(value: string): Promise<string> {
  const key = await getOrCreateKey();
  const sealed = await aesEncryptAsync(new TextEncoder().encode(value), key);
  const encoded = await sealed.combined('base64');
  if (typeof encoded !== 'string') throw new Error('Failed to encode encrypted storage data.');
  return `${ENCRYPTED_PREFIX}${encoded}`;
}

export async function decryptStorageData(value: string): Promise<string> {
  if (!value.startsWith(ENCRYPTED_PREFIX)) throw new Error('Unsupported encrypted storage format.');

  const key = await getExistingKey();
  if (!key) throw new Error('Encrypted app data exists but its secure key is unavailable.');

  const sealed = AESSealedData.fromCombined(value.slice(ENCRYPTED_PREFIX.length));
  const plaintext = await aesDecryptAsync(sealed, key, { output: 'bytes' });
  if (typeof plaintext === 'string') throw new Error('Failed to decode encrypted storage data.');
  return new TextDecoder().decode(plaintext);
}
