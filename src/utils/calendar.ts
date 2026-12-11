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
import { isAndroidDevice } from './zalo.ts';

export interface CalendarEventData {
  title: string;
  location: string;
  description: string;
  startDate: Date;
  endDate: Date;
  remindHoursPrimary: number;
  remindHoursSecondary: number;
}

/**
 * Tạo dữ liệu sự kiện lịch từ 1 công việc Hẹn.
 * Tiêu đề: "Hẹn [loại việc] – [mã căn] [tên]"
 * Ghi chú: SĐT, gói/vật tư, giá, ghi chú công việc.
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
  if (price > 0) descLines.push(`Giá dự kiến: ${formatMoney(price)}`);
  if (job.notes?.trim()) descLines.push(`Ghi chú: ${job.notes.trim()}`);

  const dateStr = job.scheduledDate || job.contactDate || new Date().toISOString().slice(0, 10);
  const dm = dateStr.match(/^(\d{4})-(\d{2})-(\d{2})/);
  const startMins = parseTimeToMinutes(job.scheduledTime) ?? 9 * 60;
  const durationMins = getJobDurationMinutes(job, settings);

  const startDate = dm
    ? new Date(
        Number(dm[1]),
        Number(dm[2]) - 1,
        Number(dm[3]),
        Math.floor(startMins / 60),
        startMins % 60,
        0,
        0
      )
    : new Date();
  const endDate = new Date(startDate.getTime() + durationMins * 60 * 1000);

  return {
    title,
    location,
    description: descLines.join('\n') || 'Lịch hẹn từ app Quản Lý Máy Lọc Nước',
    startDate,
    endDate,
    remindHoursPrimary: settings?.calendarRemindHoursPrimary ?? 6,
    remindHoursSecondary: settings?.calendarRemindHoursSecondary ?? 1,
  };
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
 * K1: Android Intent INSERT mở thẳng màn hình tạo sự kiện app Lịch (Google Calendar / Samsung Calendar)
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
 * K2: Sinh nội dung file .ics chuẩn RFC 5545 kèm VALARM (mốc 1 mặc định -PT6H và mốc 2 mặc định -PT1H)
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
 * K3: Link Google Calendar TEMPLATE (mở web hoặc app Google Calendar)
 */
export function buildGoogleCalendarUrl(ev: CalendarEventData): string {
  const dates = `${formatUtcCalendarTimestamp(ev.startDate)}/${formatUtcCalendarTimestamp(ev.endDate)}`;
  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text: ev.title,
    dates,
    location: ev.location,
    details: ev.description,
  });
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}

export function downloadIcsFile(ev: CalendarEventData): void {
  const content = buildIcsContent(ev);
  const blob = new Blob([content], { type: 'text/calendar;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `lich-hen-${ev.startDate.toISOString().slice(0, 10)}.ics`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

/**
 * Mở/thêm sự kiện vào lịch điện thoại theo cách K1, K2 hoặc K3.
 * Mặc định Android = K1; nếu K1 không rời trang trong 1,5 giây (hủy hẹn giờ khi visibilitychange/pagehide) thì tự dùng K3!
 */
export function launchAddToCalendar(
  ev: CalendarEventData,
  options?: { method?: CalendarOpenMethod; enableFallbackToK3?: boolean }
): { usedMethod: CalendarOpenMethod; url?: string } {
  const preferred = options?.method ?? (isAndroidDevice() ? 'K1' : 'K3');
  const method: CalendarOpenMethod =
    preferred === 'K1' && !isAndroidDevice() ? 'K3' : preferred;

  if (method === 'K2') {
    downloadIcsFile(ev);
    return { usedMethod: 'K2' };
  }

  if (method === 'K3') {
    const url = buildGoogleCalendarUrl(ev);
    window.open(url, '_blank', 'noopener,noreferrer');
    return { usedMethod: 'K3', url };
  }

  // K1: Android Intent INSERT + fallback K3 sau 1,5s nếu trang chưa bị ẩn
  const intentUrl = buildAndroidCalendarIntentUrl(ev);
  const fallbackToK3 = options?.enableFallbackToK3 !== false;

  if (fallbackToK3 && typeof window !== 'undefined') {
    let leftPage = false;
    const onLeave = () => {
      leftPage = true;
      cleanup();
    };
    const onVisibility = () => {
      if (document.hidden) onLeave();
    };
    const cleanup = () => {
      window.removeEventListener('pagehide', onLeave);
      window.removeEventListener('blur', onLeave);
      document.removeEventListener('visibilitychange', onVisibility);
    };

    window.addEventListener('pagehide', onLeave, { once: true });
    window.addEventListener('blur', onLeave, { once: true });
    document.addEventListener('visibilitychange', onVisibility);

    window.setTimeout(() => {
      cleanup();
      if (!leftPage && !document.hidden) {
        window.location.href = buildGoogleCalendarUrl(ev);
      }
    }, 1500);
  }

  window.location.href = intentUrl;
  return { usedMethod: 'K1', url: intentUrl };
}
