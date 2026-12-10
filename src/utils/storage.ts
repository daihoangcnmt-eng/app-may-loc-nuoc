export interface StorageProtectionStatus {
  supported: boolean;
  persisted: boolean;
  usageMB?: number;
  quotaMB?: number;
}

export async function requestPersistentStorage(): Promise<StorageProtectionStatus> {
  if (typeof navigator === 'undefined' || !navigator.storage) {
    return { supported: false, persisted: false };
  }

  let persisted = false;
  try {
    if (navigator.storage.persisted) {
      persisted = await navigator.storage.persisted();
    }
    if (!persisted && navigator.storage.persist) {
      persisted = await navigator.storage.persist();
    }
  } catch {
    persisted = false;
  }

  let usageMB: number | undefined;
  let quotaMB: number | undefined;
  try {
    if (navigator.storage.estimate) {
      const est = await navigator.storage.estimate();
      if (typeof est.usage === 'number') usageMB = Math.round((est.usage / (1024 * 1024)) * 100) / 100;
      if (typeof est.quota === 'number') quotaMB = Math.round(est.quota / (1024 * 1024));
    }
  } catch {
    // ignore
  }

  return { supported: true, persisted, usageMB, quotaMB };
}

export async function checkStorageProtection(): Promise<StorageProtectionStatus> {
  if (typeof navigator === 'undefined' || !navigator.storage) {
    return { supported: false, persisted: false };
  }

  let persisted = false;
  try {
    if (navigator.storage.persisted) {
      persisted = await navigator.storage.persisted();
    }
  } catch {
    persisted = false;
  }

  let usageMB: number | undefined;
  let quotaMB: number | undefined;
  try {
    if (navigator.storage.estimate) {
      const est = await navigator.storage.estimate();
      if (typeof est.usage === 'number') usageMB = Math.round((est.usage / (1024 * 1024)) * 100) / 100;
      if (typeof est.quota === 'number') quotaMB = Math.round(est.quota / (1024 * 1024));
    }
  } catch {
    // ignore
  }

  return { supported: true, persisted, usageMB, quotaMB };
}
