import { useEffect, useState } from 'react';
import type { SyncDeviceInfo, SyncLogEntry } from '../types/models';
import type { DriveAppDataFile } from './driveClient';
import type { GoogleAuthErrorInfo } from './googleAuth';
import type {
  ClockSkewEvaluation,
  DeviceSyncSnapshot,
  InitialMergeAnalysis,
} from './syncMerge';
import { getLocalDeviceId, getLocalDeviceName } from './uuid';

export const SYNC_LOGS_KEY = 'mln_sync_logs_v1';
export const SYNC_DEVICES_KEY = 'mln_sync_devices_v1';
export const PENDING_PUSH_KEY = 'mln_sync_pending_push_v1';

export type SyncStatusKind =
  | 'disabled'
  | 'synced'
  | 'syncing'
  | 'offline_pending'
  | 'needs_reauth'
  | 'needs_app_update'
  | 'awaiting_merge_confirm'
  | 'error';

export interface PendingInitialMergePrompt {
  analysis: InitialMergeAnalysis;
  remoteSnapshots: DeviceSyncSnapshot[];
  driveFiles: DriveAppDataFile[];
}

export interface SyncEngineState {
  enabled: boolean;
  email?: string;
  deviceId: string;
  deviceName: string;
  status: SyncStatusKind;
  pendingPush: boolean;
  lastSyncedAt?: string;
  knownDevices: SyncDeviceInfo[];
  logs: SyncLogEntry[];
  lastError?: GoogleAuthErrorInfo | null;
  schemaBlockReason?: string;
  clockSkew: ClockSkewEvaluation;
  pendingInitialMerge: PendingInitialMergePrompt | null;
}

type SyncListener = (s: SyncEngineState) => void;

export function loadJsonLS<T>(key: string, fallback: T): T {
  if (typeof window === 'undefined' || !window.localStorage) return fallback;
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

export function saveJsonLS(key: string, val: unknown): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(key, JSON.stringify(val));
  } catch {
    // ignore storage quota errors for logs
  }
}

let currentState: SyncEngineState = {
  enabled: false,
  deviceId: getLocalDeviceId(),
  deviceName: getLocalDeviceName(),
  status: 'disabled',
  pendingPush: loadJsonLS<boolean>(PENDING_PUSH_KEY, false),
  knownDevices: loadJsonLS<SyncDeviceInfo[]>(SYNC_DEVICES_KEY, []),
  logs: loadJsonLS<SyncLogEntry[]>(SYNC_LOGS_KEY, []),
  lastError: null,
  clockSkew: { hasSkew: false, skewMs: 0, skewMinutes: 0 },
  pendingInitialMerge: null,
};

const listeners = new Set<SyncListener>();

export function getSyncEngineState(): SyncEngineState {
  return currentState;
}

export function emitSyncEngineState(patch: Partial<SyncEngineState>): SyncEngineState {
  currentState = { ...currentState, ...patch };
  for (const fn of listeners) fn(currentState);
  return currentState;
}

export function useSyncEngineState(): SyncEngineState {
  const [snap, setSnap] = useState<SyncEngineState>(currentState);
  useEffect(() => {
    setSnap(currentState);
    listeners.add(setSnap);
    return () => {
      listeners.delete(setSnap);
    };
  }, []);
  return snap;
}
