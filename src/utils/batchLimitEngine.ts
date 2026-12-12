import type { DailyBatchSendCount } from '../types/models.ts';

export const DEFAULT_DAILY_BATCH_MESSAGE_LIMIT = 20;

/** Lấy ngày hiện tại theo múi giờ Việt Nam (UTC+7) dạng YYYY-MM-DD để 2 máy khớp đúng cùng 1 ngày */
export function getTodayDateISOVN(now = new Date()): string {
  const vnMs = now.getTime() + 7 * 60 * 60 * 1000;
  return new Date(vnMs).toISOString().slice(0, 10);
}

export function getDailyBatchCountRowId(dateISO: string, deviceId: string): string {
  return `${dateISO}__${deviceId}`;
}

export interface DailyBatchSendStatus {
  dateISO: string;
  usedToday: number;
  limit: number;
  remainingToday: number;
  isLimitReached: boolean;
  perDevice: Array<{ deviceId: string; count: number }>;
}

/**
 * Tính tổng số tin gửi hàng loạt hôm nay của CẢ 2 MÁY (hàm thuần — không bị xung đột khi đồng bộ
 * vì mỗi máy chỉ tăng đúng dòng `${dateISO}__${deviceId}` của riêng mình).
 */
export function computeDailyBatchSendStatus(params: {
  counts: DailyBatchSendCount[];
  dateISO: string;
  limit?: number;
}): DailyBatchSendStatus {
  const limit =
    typeof params.limit === 'number' && params.limit > 0
      ? Math.round(params.limit)
      : DEFAULT_DAILY_BATCH_MESSAGE_LIMIT;

  const activeToday = params.counts.filter(
    (c) => !c.deleted && c.dateISO === params.dateISO && (Number(c.count) || 0) > 0
  );

  const perDevice = activeToday.map((c) => ({
    deviceId: c.deviceId,
    count: Math.max(0, Math.round(Number(c.count) || 0)),
  }));

  const usedToday = perDevice.reduce((sum, d) => sum + d.count, 0);
  const remainingToday = Math.max(0, limit - usedToday);

  return {
    dateISO: params.dateISO,
    usedToday,
    limit,
    remainingToday,
    isLimitReached: usedToday >= limit,
    perDevice,
  };
}

/** Tạo/cập nhật bản ghi đếm gửi hàng loạt cho riêng thiết bị hiện tại */
export function buildUpdatedDeviceBatchCountRow(params: {
  existingRow?: DailyBatchSendCount;
  dateISO: string;
  deviceId: string;
  delta?: number;
  nowISO?: string;
}): DailyBatchSendCount {
  const nowISO = params.nowISO ?? new Date().toISOString();
  const delta = params.delta ?? 1;
  const prevCount =
    params.existingRow && !params.existingRow.deleted
      ? Math.max(0, Math.round(Number(params.existingRow.count) || 0))
      : 0;
  return {
    id: getDailyBatchCountRowId(params.dateISO, params.deviceId),
    dateISO: params.dateISO,
    deviceId: params.deviceId,
    count: Math.max(0, prevCount + delta),
    updatedAt: nowISO,
    deleted: false,
  };
}
