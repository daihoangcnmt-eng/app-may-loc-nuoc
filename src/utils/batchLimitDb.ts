import { db } from '../db/database';
import {
  buildUpdatedDeviceBatchCountRow,
  computeDailyBatchSendStatus,
  getDailyBatchCountRowId,
  getTodayDateISOVN,
  type DailyBatchSendStatus,
} from './batchLimitEngine';
import { getLocalDeviceId } from './uuid';

export async function getTodayBatchSendStatusFromDb(limit?: number): Promise<DailyBatchSendStatus> {
  const dateISO = getTodayDateISOVN();
  const rows = await db.dailyBatchSendCounts.where('dateISO').equals(dateISO).toArray();
  return computeDailyBatchSendStatus({ counts: rows, dateISO, limit });
}

export async function recordBatchMessageSentInDb(limit?: number): Promise<DailyBatchSendStatus> {
  const dateISO = getTodayDateISOVN();
  const deviceId = getLocalDeviceId();
  const rowId = getDailyBatchCountRowId(dateISO, deviceId);
  const existing = await db.dailyBatchSendCounts.get(rowId);
  const nextRow = buildUpdatedDeviceBatchCountRow({
    existingRow: existing,
    dateISO,
    deviceId,
    delta: 1,
  });
  await db.dailyBatchSendCounts.put(nextRow);
  return getTodayBatchSendStatusFromDb(limit);
}
