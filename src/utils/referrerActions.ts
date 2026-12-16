import { db } from '../db/database';
import type { Referrer } from '../types/models';
import { todayISO } from './format';
import { getLocalDeviceId, newUUID } from './uuid';
import { normalizePhoneVN } from './zalo';

/** Thêm mới hoặc cập nhật Người giới thiệu (tự gắn UUID + updatedAt + deviceId qua hook Dexie v6) */
export async function saveReferrerRecord(params: {
  id?: string;
  name: string;
  phone?: string;
  zaloName?: string;
  customCommissionType: 'default' | 'fixed' | 'percent';
  customCommissionValue?: number;
  notes?: string;
}): Promise<Referrer> {
  const nowISO = new Date().toISOString();
  const existing = params.id ? await db.referrers.get(params.id) : undefined;
  const cleanPhone = params.phone ? normalizePhoneVN(params.phone) || undefined : undefined;

  const record: Referrer = {
    ...(existing ?? {}),
    id: existing?.id ?? newUUID(),
    name: params.name.trim(),
    phone: cleanPhone,
    zaloName: params.zaloName?.trim() || undefined,
    customCommissionType: params.customCommissionType,
    customCommissionValue:
      params.customCommissionType === 'default'
        ? undefined
        : Math.max(0, Number(params.customCommissionValue) || 0),
    notes: params.notes?.trim() || undefined,
    createdAt: existing?.createdAt ?? nowISO,
    updatedAt: nowISO,
    deviceId: getLocalDeviceId(),
    deleted: false,
  };

  await db.referrers.put(record);
  return record;
}

/** Xóa mềm (tombstone) người giới thiệu để đồng bộ sang máy kia */
export async function softDeleteReferrer(referrerId: string): Promise<void> {
  const existing = await db.referrers.get(referrerId);
  if (!existing) return;
  const nowISO = new Date().toISOString();
  await db.referrers.put({
    ...existing,
    deleted: true,
    updatedAt: nowISO,
    deviceId: getLocalDeviceId(),
  });
}

/** Đánh dấu 1 việc đã trả hoặc chưa trả hoa hồng (+ ngày trả) */
export async function setJobCommissionStatus(params: {
  jobId: string;
  status: 'da_tra' | 'chua_tra';
  paidDate?: string;
}): Promise<void> {
  const job = await db.jobs.get(params.jobId);
  if (!job) return;
  const nowISO = new Date().toISOString();
  await db.jobs.put({
    ...job,
    commissionStatus: params.status,
    commissionPaidDate:
      params.status === 'da_tra' ? params.paidDate || todayISO() : undefined,
    updatedAt: nowISO,
    deviceId: getLocalDeviceId(),
  });
}

/** Đánh dấu "Trả hết" toàn bộ các việc đang nợ hoa hồng của 1 người giới thiệu */
export async function payAllCommissionsForReferrer(params: {
  referrerId: string;
  paidDate?: string;
}): Promise<number> {
  const paidDate = params.paidDate || todayISO();
  const nowISO = new Date().toISOString();
  const deviceId = getLocalDeviceId();

  const jobs = await db.jobs
    .filter(
      (j) =>
        !j.deleted &&
        j.referrerId === params.referrerId &&
        j.status === 'da_xong' &&
        (j.commissionAmount || 0) > 0 &&
        j.commissionStatus !== 'da_tra'
    )
    .toArray();

  if (jobs.length === 0) return 0;

  await db.transaction('rw', [db.jobs], async () => {
    const updated = jobs.map((j) => ({
      ...j,
      commissionStatus: 'da_tra' as const,
      commissionPaidDate: paidDate,
      updatedAt: nowISO,
      deviceId,
    }));
    await db.jobs.bulkPut(updated);
  });

  return jobs.length;
}
