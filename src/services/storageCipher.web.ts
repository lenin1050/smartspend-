const DATABASE_NAME = 'smartspendai-secure-storage';
const STORE_NAME = 'keys';
const KEY_NAME = 'app-data-v1';
const ENCRYPTED_PREFIX = 'smartspendai.enc.v1:web:';

let keyPromise: Promise<CryptoKey> | undefined;

function openKeyDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE_NAME);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Unable to open encrypted storage key database.'));
  });
}

async function getOrCreateKey(): Promise<CryptoKey> {
  if (!globalThis.crypto?.subtle || !globalThis.indexedDB) {
    throw new Error('Encrypted browser storage requires Web Crypto and IndexedDB in a secure context.');
  }

  if (!keyPromise) {
    keyPromise = (async () => {
      const database = await openKeyDatabase();
      try {
        const existingKey = await new Promise<CryptoKey | undefined>((resolve, reject) => {
          const request = database.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME).get(KEY_NAME);
          request.onsuccess = () => resolve(request.result as CryptoKey | undefined);
          request.onerror = () => reject(request.error ?? new Error('Unable to read encrypted storage key.'));
        });
        if (existingKey) return existingKey;

        const generatedKey = await globalThis.crypto.subtle.generateKey(
          { name: 'AES-GCM', length: 256 },
          false,
          ['encrypt', 'decrypt'],
        );
        return await new Promise<CryptoKey>((resolve, reject) => {
          const transaction = database.transaction(STORE_NAME, 'readwrite');
          const store = transaction.objectStore(STORE_NAME);
          const request = store.get(KEY_NAME);
          let result: CryptoKey = generatedKey;

          request.onsuccess = () => {
            if (request.result) {
              result = request.result as CryptoKey;
            } else {
              store.put(generatedKey, KEY_NAME);
            }
          };
          request.onerror = () => reject(request.error ?? new Error('Unable to create encrypted storage key.'));
          transaction.oncomplete = () => resolve(result);
          transaction.onerror = () => reject(transaction.error ?? new Error('Unable to save encrypted storage key.'));
          transaction.onabort = () => reject(transaction.error ?? new Error('Encrypted storage key transaction was aborted.'));
        });
      } finally {
        database.close();
      }
    })();
  }

  try {
    return await keyPromise;
  } catch (error) {
    keyPromise = undefined;
    throw error;
  }
}

async function getExistingKey(): Promise<CryptoKey | null> {
  if (keyPromise) return keyPromise;
  if (!globalThis.crypto?.subtle || !globalThis.indexedDB) {
    throw new Error('Encrypted browser storage requires Web Crypto and IndexedDB in a secure context.');
  }

  const database = await openKeyDatabase();
  try {
    const key = await new Promise<CryptoKey | undefined>((resolve, reject) => {
      const request = database.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME).get(KEY_NAME);
      request.onsuccess = () => resolve(request.result as CryptoKey | undefined);
      request.onerror = () => reject(request.error ?? new Error('Unable to read encrypted storage key.'));
    });
    if (!key) return null;
    keyPromise = Promise.resolve(key);
    return key;
  } finally {
    database.close();
  }
}

function encodeBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

function decodeBase64(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

export async function encryptStorageData(value: string): Promise<string> {
  const key = await getOrCreateKey();
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await globalThis.crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    new TextEncoder().encode(value),
  );
  return `${ENCRYPTED_PREFIX}${JSON.stringify({
    iv: encodeBase64(iv),
    ciphertext: encodeBase64(new Uint8Array(encrypted)),
  })}`;
}

export async function decryptStorageData(value: string): Promise<string> {
  if (!value.startsWith(ENCRYPTED_PREFIX)) throw new Error('Unsupported encrypted storage format.');
  const payload: unknown = JSON.parse(value.slice(ENCRYPTED_PREFIX.length));
  if (
    !payload
    || typeof payload !== 'object'
    || !('iv' in payload)
    || !('ciphertext' in payload)
    || typeof payload.iv !== 'string'
    || typeof payload.ciphertext !== 'string'
  ) {
    throw new Error('Encrypted browser storage data is malformed.');
  }

  const key = await getExistingKey();
  if (!key) throw new Error('Encrypted app data exists but its browser key is unavailable.');
  const plaintext = await globalThis.crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: decodeBase64(payload.iv) },
    key,
    decodeBase64(payload.ciphertext),
  );
  return new TextDecoder().decode(plaintext);
}
