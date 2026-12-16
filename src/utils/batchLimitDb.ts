import { db } from '../db/database';
import {
  buildUpdatedDeviceBatchCountRow,
  computeDailyBatchSendStatus,
  getDailyBatchCountRowId,
  getTodayDateISOVN,
  type DailyBatchSendStatus,
} from './batchLimitEngine';
import { getLocalDeviceId } from './uuid';

export async function getTodayBatchSendStatusFromDb(
  limit?: number,
  dateISOOverride?: string
): Promise<DailyBatchSendStatus> {
  const dateISO = dateISOOverride || getTodayDateISOVN();
  const rows = await db.dailyBatchSendCounts.where('dateISO').equals(dateISO).toArray();
  return computeDailyBatchSendStatus({ counts: rows, dateISO, limit });
}

export async function recordBatchMessageSentInDb(
  limit?: number,
  dateISOOverride?: string
): Promise<DailyBatchSendStatus> {
  const dateISO = dateISOOverride || getTodayDateISOVN();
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
  return getTodayBatchSendStatusFromDb(limit, dateISO);
}

export interface SendWithinLimitResult {
  allowed: boolean;
  status: DailyBatchSendStatus;
  message?: string;
}

/**
 * Hàm DÙNG CHUNG duy nhất cho mọi nút gửi / chép tin nhắn khách (Chặng 7B.4 – B4).
 * Áp dụng đúng quy tắc 6B.1:
 * - Chặn cứng khi `usedToday >= limit` (chung cả 2 máy theo ngày VN UTC+7).
 * - Khi được phép: cộng đúng +1 vào bộ đếm hôm nay (trừ khi caller truyền `skipIncrement: true`
 *   để tránh đếm 2 lần trong cùng 1 phiên gửi cho cùng 1 khách).
 */
export async function trySendWithinLimit(options?: {
  limit?: number;
  dateISO?: string;
  skipIncrement?: boolean;
}): Promise<SendWithinLimitResult> {
  let effLimit = options?.limit;
  if (typeof effLimit !== 'number' || effLimit <= 0) {
    const settings = await db.settings.get('main');
    effLimit = settings?.dailyBatchMessageLimit;
  }
  const dateISO = options?.dateISO || getTodayDateISOVN();
  const current = await getTodayBatchSendStatusFromDb(effLimit, dateISO);

  if (current.isLimitReached && !options?.skipIncrement) {
    return {
      allowed: false,
      status: current,
      message: `Đã đạt giới hạn gửi tin hôm nay (${current.usedToday}/${current.limit} tin trên cả 2 máy). Dừng tại đây để bảo vệ tài khoản Zalo!`,
    };
  }

  if (options?.skipIncrement) {
    return { allowed: true, status: current };
  }

  const next = await recordBatchMessageSentInDb(effLimit, dateISO);
  return { allowed: true, status: next };
}
