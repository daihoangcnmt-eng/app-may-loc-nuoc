import { db } from '../db/database';
import type { CoreGroup, JobStatus, ReminderCycle } from '../types/models';
import { addDaysISO, makeReminderCycleId, type EnrichedDueItem } from './dueEngine';
import { todayISO } from './format';
import { getLocalDeviceId } from './uuid';

/** Đánh dấu "Đã nhắc" (lần 1 hoặc lần 2) cho 1 mục đến hạn */
export async function markReminderSent(item: EnrichedDueItem, today = todayISO()): Promise<number> {
  if (!item.dueDate) return 0;
  const existing = await db.reminderCycles.get(item.cycleId);
  const isSameDue = existing && !existing.deleted && existing.forDueDate === item.dueDate;
  const nextCount = isSameDue ? Math.min(2, (existing.remindCount || 0) + 1) : 1;

  const updated: ReminderCycle = {
    id: item.cycleId,
    machineId: item.machineId,
    apartmentId: item.apartmentId,
    coreGroup: item.coreGroup,
    forDueDate: item.dueDate,
    remindCount: nextCount,
    firstRemindedAt: isSameDue && existing.firstRemindedAt ? existing.firstRemindedAt : today,
    lastRemindedAt: today,
    snoozedUntil: undefined,
    stoppedReason: undefined,
    stoppedAt: undefined,
    deleted: false,
    deviceId: getLocalDeviceId(),
    updatedAt: new Date().toISOString(),
  };
  await db.reminderCycles.put(updated);
  return nextCount;
}

/** Hoãn nhắc 7 ngày (1 tuần) hoặc 30 ngày (1 tháng) */
export async function snoozeReminder(
  item: EnrichedDueItem,
  days: number,
  today = todayISO()
): Promise<string> {
  if (!item.dueDate) return today;
  const until = addDaysISO(today, days);
  const existing = await db.reminderCycles.get(item.cycleId);
  const isSameDue = existing && !existing.deleted && existing.forDueDate === item.dueDate;

  const updated: ReminderCycle = {
    id: item.cycleId,
    machineId: item.machineId,
    apartmentId: item.apartmentId,
    coreGroup: item.coreGroup,
    forDueDate: item.dueDate,
    remindCount: isSameDue ? existing.remindCount : 0,
    firstRemindedAt: isSameDue ? existing.firstRemindedAt : undefined,
    lastRemindedAt: isSameDue ? existing.lastRemindedAt : undefined,
    snoozedUntil: until,
    stoppedReason: undefined,
    stoppedAt: undefined,
    deleted: false,
    deviceId: getLocalDeviceId(),
    updatedAt: new Date().toISOString(),
  };
  await db.reminderCycles.put(updated);
  return until;
}

/** Dừng đợt nhắc hiện tại vì "Không có nhu cầu" */
export async function stopReminderNoNeed(item: EnrichedDueItem, today = todayISO()): Promise<void> {
  if (!item.dueDate) return;
  const existing = await db.reminderCycles.get(item.cycleId);
  const isSameDue = existing && !existing.deleted && existing.forDueDate === item.dueDate;

  const updated: ReminderCycle = {
    id: item.cycleId,
    machineId: item.machineId,
    apartmentId: item.apartmentId,
    coreGroup: item.coreGroup,
    forDueDate: item.dueDate,
    remindCount: isSameDue ? existing.remindCount : 0,
    firstRemindedAt: isSameDue ? existing.firstRemindedAt : undefined,
    lastRemindedAt: isSameDue ? existing.lastRemindedAt : undefined,
    snoozedUntil: undefined,
    stoppedReason: 'khong_nhu_cau',
    stoppedAt: today,
    deleted: false,
    deviceId: getLocalDeviceId(),
    updatedAt: new Date().toISOString(),
  };
  await db.reminderCycles.put(updated);
}

/** Mở lại một đợt nhắc đã dừng (xóa mềm tombstone để đồng bộ sang máy kia) */
export async function reopenStoppedReminder(cycleId: string): Promise<void> {
  const existing = await db.reminderCycles.get(cycleId);
  if (!existing) return;
  await db.reminderCycles.update(cycleId, {
    deleted: true,
    updatedAt: new Date().toISOString(),
    deviceId: getLocalDeviceId(),
  });
}

/** Khi tạo/chốt việc Hẹn hoặc Đã xong -> kết thúc đợt nhắc của các nhóm lõi tương ứng */
export async function finishReminderCyclesForJob(params: {
  machineId?: string;
  apartmentId: string;
  coreGroups: CoreGroup[];
  status: JobStatus;
  today?: string;
}): Promise<void> {
  const { machineId, coreGroups, status } = params;
  if (!machineId || coreGroups.length === 0) return;
  if (status !== 'da_xong' && status !== 'hen') return;

  const today = params.today ?? todayISO();
  const nowISO = new Date().toISOString();
  const deviceId = getLocalDeviceId();

  for (const cg of coreGroups) {
    const id = makeReminderCycleId(machineId, cg);
    const existing = await db.reminderCycles.get(id);
    if (status === 'da_xong') {
      // Đã thay xong -> xóa mềm cycle cũ để đồng bộ sang máy kia
      if (existing && !existing.deleted) {
        await db.reminderCycles.update(id, {
          deleted: true,
          stoppedReason: 'da_xong',
          stoppedAt: today,
          updatedAt: nowISO,
          deviceId,
        });
      }
    } else if (existing && !existing.deleted) {
      await db.reminderCycles.put({
        ...existing,
        stoppedReason: 'da_hen',
        stoppedAt: today,
        updatedAt: nowISO,
        deviceId,
      });
    }
  }
}
