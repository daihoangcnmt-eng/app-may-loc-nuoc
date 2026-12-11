import type {
  Apartment,
  AppSettings,
  CalendarOpenMethod,
  Contact,
  Job,
} from '../types/models.ts';
import { formatMoney, SERVICE_LABELS } from './format.ts';
import {
  getApartmentShortLabel,
  getJobDurationMinutes,
  parseTimeToMinutes,
} from './scheduler.ts';

export const CALENDAR_TIMEZONE = 'Asia/Ho_Chi_Minh';
export const CALENDAR_ADDED_EVENT = 'mln:calendar-added';

export interface CalendarEventData {
  title: string;
  location: string;
  description: string;
  /** Ngày hẹn dạng YYYY-MM-DD (giờ địa phương Việt Nam) */
  dateISO: string;
  /** Giờ bắt đầu tính bằng phút từ 00:00 (ví dụ 09:00 = 540) */
  startMinutes: number;
  /** Thời lượng tính bằng phút (ví dụ 45) */
  durationMinutes: number;
  startDate: Date;
  endDate: Date;
  remindHoursPrimary: number;
  remindHoursSecondary: number;
}

/**
 * Tạo dữ liệu sự kiện lịch từ 1 công việc Hẹn.
 * - Tiêu đề (text): "Hẹn [loại việc] – [mã căn] [tên]"
 * - Địa điểm (location): mã căn + dự án + địa chỉ chi tiết
 * - Ghi chú (details): Mã căn, SĐT, gói/vật tư, giá, ghi chú công việc.
 */
export function buildCalendarEventFromJob(params: {
  job: Job;
  apartment?: Apartment;
  contact?: Contact;
  packageName?: string;
  settings?: AppSettings;
}): CalendarEventData {
  const { job, apartment, contact, packageName, settings } = params;
  const serviceText =
    (job.serviceTypes ?? []).map((s) => SERVICE_LABELS[s]).join(', ') || 'Thay lõi lọc';
  const unitLabel = getApartmentShortLabel(apartment);
  const customerName = contact?.name || 'Khách hàng';

  const title = `Hẹn ${serviceText} – ${unitLabel} ${customerName}`.trim();

  const locationParts = [
    apartment?.normalizedUnitCode || apartment?.unitCode,
    apartment?.project,
    apartment?.detailAddress &&
    apartment.detailAddress !== apartment.unitCode &&
    apartment.detailAddress !== apartment.normalizedUnitCode
      ? apartment.detailAddress
      : '',
  ].filter(Boolean);
  const location = locationParts.join(', ') || unitLabel;

  const descLines: string[] = [];
  descLines.push(`Mã căn: ${unitLabel}${apartment?.project && apartment.project !== unitLabel ? ` (${apartment.project})` : ''}`);
  if (contact?.phone) descLines.push(`SĐT: ${contact.phone}`);
  if (contact?.zaloName) descLines.push(`Zalo: ${contact.zaloName}`);
  if (packageName) descLines.push(`Gói: ${packageName}`);
  if (job.items?.length) {
    const itemsLine = job.items
      .map((it) => `${it.name}${it.quantity > 1 ? ` x${it.quantity}` : ''}`)
      .join(', ');
    descLines.push(`Vật tư: ${itemsLine}`);
  }
  const price = job.collectedAmount || job.quotedPrice || 0;
  if (price > 0) descLines.push(`Giá: ${formatMoney(price)}`);
  if (job.notes?.trim()) descLines.push(`Ghi chú: ${job.notes.trim()}`);

  const dateISO = job.scheduledDate || job.contactDate || new Date().toISOString().slice(0, 10);
  const dm = dateISO.match(/^(\d{4})-(\d{2})-(\d{2})/);
  const startMinutes = parseTimeToMinutes(job.scheduledTime) ?? 9 * 60;
  const durationMinutes = getJobDurationMinutes(job, settings);

  const startDate = dm
    ? new Date(
        Number(dm[1]),
        Number(dm[2]) - 1,
        Number(dm[3]),
        Math.floor(startMinutes / 60),
        startMinutes % 60,
        0,
        0
      )
    : new Date();
  const endDate = new Date(startDate.getTime() + durationMinutes * 60 * 1000);

  return {
    title,
    location,
    description: descLines.join('\n'),
    dateISO,
    startMinutes,
    durationMinutes,
    startDate,
    endDate,
    remindHoursPrimary: settings?.calendarRemindHoursPrimary ?? 6,
    remindHoursSecondary: settings?.calendarRemindHoursSecondary ?? 1,
  };
}

/** Format giờ địa phương dạng YYYYMMDDTHHmmss (KHÔNG có chữ Z) — tránh lệch múi giờ trên Google Calendar */
export function formatLocalCalendarTimestamp(d: Date): string {
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${yyyy}${mm}${dd}T${hh}${mi}${ss}`;
}

function formatUtcCalendarTimestamp(d: Date): string {
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mi = String(d.getUTCMinutes()).padStart(2, '0');
  const ss = String(d.getUTCSeconds()).padStart(2, '0');
  return `${yyyy}${mm}${dd}T${hh}${mi}${ss}Z`;
}

function escapeIcsText(text: string): string {
  return String(text || '')
    .replace(/\\/g, '\\\\')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\n/g, '\\n')
    .replace(/,/g, '\\,')
    .replace(/;/g, '\\;');
}

/**
 * K1 (chỉ giữ trong trang thử — S20 FE: K1 ✗):
 * Android Intent INSERT
 */
export function buildAndroidCalendarIntentUrl(ev: CalendarEventData): string {
  const beginTime = ev.startDate.getTime();
  const endTime = ev.endDate.getTime();
  const title = encodeURIComponent(ev.title);
  const location = encodeURIComponent(ev.location);
  const description = encodeURIComponent(ev.description);
  return `intent:#Intent;action=android.intent.action.INSERT;type=vnd.android.cursor.item/event;l.beginTime=${beginTime};l.endTime=${endTime};S.title=${title};S.eventLocation=${location};S.description=${description};end`;
}

/**
 * K2 (chỉ giữ trong trang thử — S20 FE: K2 ✗ chỉ tải file):
 * Sinh file .ics chuẩn RFC 5545 kèm VALARM
 */
export function buildIcsContent(ev: CalendarEventData): string {
  const nowStamp = formatUtcCalendarTimestamp(new Date());
  const dtStart = formatUtcCalendarTimestamp(ev.startDate);
  const dtEnd = formatUtcCalendarTimestamp(ev.endDate);
  const uid = `mln-${ev.startDate.getTime()}-${Math.random().toString(36).slice(2, 8)}@maylocnuoc.local`;

  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//App May Loc Nuoc//Lich Hen//VI',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:${uid}`,
    `DTSTAMP:${nowStamp}`,
    `DTSTART:${dtStart}`,
    `DTEND:${dtEnd}`,
    `SUMMARY:${escapeIcsText(ev.title)}`,
    `LOCATION:${escapeIcsText(ev.location)}`,
    `DESCRIPTION:${escapeIcsText(ev.description)}`,
  ];

  if (ev.remindHoursPrimary > 0) {
    lines.push(
      'BEGIN:VALARM',
      'ACTION:DISPLAY',
      `TRIGGER:-PT${Math.round(ev.remindHoursPrimary)}H`,
      `DESCRIPTION:${escapeIcsText(`Nhắc trước ${ev.remindHoursPrimary} giờ: ${ev.title}`)}`,
      'END:VALARM'
    );
  }

  if (ev.remindHoursSecondary > 0 && ev.remindHoursSecondary !== ev.remindHoursPrimary) {
    lines.push(
      'BEGIN:VALARM',
      'ACTION:DISPLAY',
      `TRIGGER:-PT${Math.round(ev.remindHoursSecondary)}H`,
      `DESCRIPTION:${escapeIcsText(`Nhắc trước ${ev.remindHoursSecondary} giờ: ${ev.title}`)}`,
      'END:VALARM'
    );
  }

  lines.push('END:VEVENT', 'END:VCALENDAR');
  return lines.join('\r\n');
}

/**
 * K3 (MẶC ĐỊNH — S20 FE ✓):
 * Link Google Calendar TEMPLATE dùng giờ địa phương YYYYMMDDTHHmmss/YYYYMMDDTHHmmss (KHÔNG chữ Z)
 * kèm ctz=Asia/Ho_Chi_Minh và mã hóa URL chuẩn tiếng Việt cho text, location, details.
 */
export function buildGoogleCalendarUrl(ev: CalendarEventData): string {
  const startLocal = formatLocalCalendarTimestamp(ev.startDate);
  const endLocal = formatLocalCalendarTimestamp(ev.endDate);
  const dates = `${startLocal}/${endLocal}`;

  const queryParts = [
    'action=TEMPLATE',
    `text=${encodeURIComponent(ev.title)}`,
    `dates=${dates}`,
    `ctz=${encodeURIComponent(CALENDAR_TIMEZONE)}`,
    `location=${encodeURIComponent(ev.location)}`,
    `details=${encodeURIComponent(ev.description)}`,
  ];

  return `https://calendar.google.com/calendar/render?${queryParts.join('&')}`;
}

export function downloadIcsFile(ev: CalendarEventData): void {
  const content = buildIcsContent(ev);
  const blob = new Blob([content], { type: 'text/calendar;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `lich-hen-${ev.dateISO}.ics`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

/**
 * Mở/thêm sự kiện vào lịch điện thoại.
 * CHỐT thực tế S20 FE: mặc định dùng K3 (Google Calendar TEMPLATE) mở ngay lập tức, không chờ K1 1,5s.
 * K1 và K2 chỉ chạy khi truyền rõ options.method = 'K1' | 'K2' (trong trang thử).
 */
export function launchAddToCalendar(
  ev: CalendarEventData,
  options?: { method?: CalendarOpenMethod; isTest?: boolean }
): { usedMethod: CalendarOpenMethod; url?: string } {
  const method: CalendarOpenMethod = options?.method ?? 'K3';

  if (method === 'K2') {
    downloadIcsFile(ev);
    return { usedMethod: 'K2' };
  }

  if (method === 'K1') {
    const intentUrl = buildAndroidCalendarIntentUrl(ev);
    window.location.href = intentUrl;
    return { usedMethod: 'K1', url: intentUrl };
  }

  // Mặc định K3: mở thẳng Google Calendar ngay
  const url = buildGoogleCalendarUrl(ev);
  window.open(url, '_blank', 'noopener,noreferrer');

  if (!options?.isTest && typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(CALENDAR_ADDED_EVENT));
  }

  return { usedMethod: 'K3', url };
}
