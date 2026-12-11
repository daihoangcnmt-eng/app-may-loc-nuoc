import { useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  AlertTriangle,
  ArrowLeft,
  CalendarDays,
  CalendarPlus,
  ChevronLeft,
  ChevronRight,
  Clock,
  List,
  MapPin,
  MessageCircle,
  Phone,
  Plus,
} from 'lucide-react';
import { db } from '../db/database';
import { DEFAULT_SETTINGS } from '../data/defaultCatalog';
import type { Apartment, Contact, Job } from '../types/models';
import { buildCalendarEventFromJob, launchAddToCalendar } from '../utils/calendar';
import { addDaysISO } from '../utils/dueEngine';
import {
  DAY_OF_WEEK_LABELS,
  formatDateVN,
  formatMoney,
  SERVICE_LABELS,
  todayISO,
} from '../utils/format';
import {
  buildGoogleMapsUrl,
  composeAppointmentConfirmMessage,
} from '../utils/messaging';
import {
  checkScheduleConflicts,
  formatMinutesToTime,
  getApartmentShortLabel,
  getDayOfWeekKey,
  getJobDurationMinutes,
  getWeekStartMondayISO,
  getWorkingHoursForDate,
  parseTimeToMinutes,
} from '../utils/scheduler';
import { normalizePhoneVN } from '../utils/zalo';
import { MessageSheet } from './MessageSheet';
import type { QuickJobPrefill } from './TodayView';

interface ScheduleViewProps {
  onBack: () => void;
  onOpenQuickJob: (prefill?: QuickJobPrefill) => void;
  onNotify: (msg: string) => void;
}

const HOUR_HEIGHT_PX = 64;

export function ScheduleView({ onBack, onOpenQuickJob, onNotify }: ScheduleViewProps) {
  const apartments =
    useLiveQuery(() => db.apartments.filter((x) => !x.deleted).toArray(), []) ?? [];
  const contacts =
    useLiveQuery(() => db.contacts.filter((x) => !x.deleted).toArray(), []) ?? [];
  const jobs = useLiveQuery(() => db.jobs.filter((x) => !x.deleted).toArray(), []) ?? [];
  const packages =
    useLiveQuery(() => db.packages.filter((x) => !x.deleted).toArray(), []) ?? [];
  const templates =
    useLiveQuery(() => db.templates.filter((x) => !x.deleted).toArray(), []) ?? [];
  const materials =
    useLiveQuery(() => db.materials.filter((x) => !x.deleted).toArray(), []) ?? [];
  const settings = useLiveQuery(() => db.settings.get('main'), []) ?? DEFAULT_SETTINGS;

  const today = todayISO();
  const [mode, setMode] = useState<'day' | 'week'>('day');
  const [selectedDate, setSelectedDate] = useState(today);
  const [messageTarget, setMessageTarget] = useState<{
    contact?: Contact;
    apartment?: Apartment;
    subtitle?: string;
    initialMessage?: string;
  } | null>(null);

  const touchStartX = useRef<number | null>(null);
  const touchStartY = useRef<number | null>(null);

  const aptById = useMemo(() => new Map(apartments.map((a) => [a.id, a])), [apartments]);
  const contactById = useMemo(() => new Map(contacts.map((c) => [c.id, c])), [contacts]);
  const pkgById = useMemo(() => new Map(packages.map((p) => [p.id, p])), [packages]);

  const scheduledJobs = useMemo(
    () => jobs.filter((j) => j.status === 'hen'),
    [jobs]
  );

  // Dữ liệu cho ngày đang chọn
  const dayJobs = useMemo(
    () =>
      scheduledJobs
        .filter((j) => (j.scheduledDate || j.executionDate) === selectedDate)
        .sort((a, b) =>
          (a.scheduledTime || '99:99').localeCompare(b.scheduledTime || '99:99')
        ),
    [scheduledJobs, selectedDate]
  );

  const timedDayJobs = useMemo(
    () => dayJobs.filter((j) => parseTimeToMinutes(j.scheduledTime) !== null),
    [dayJobs]
  );
  const untimedDayJobs = useMemo(
    () => dayJobs.filter((j) => parseTimeToMinutes(j.scheduledTime) === null),
    [dayJobs]
  );

  const workingHours = useMemo(
    () => getWorkingHoursForDate(selectedDate, settings),
    [selectedDate, settings]
  );

  const { startHour, endHour } = useMemo(() => {
    const whStart = Math.floor((parseTimeToMinutes(workingHours.start) ?? 8 * 60) / 60);
    const whEnd = Math.ceil((parseTimeToMinutes(workingHours.end) ?? 20 * 60) / 60);
    let minH = whStart;
    let maxH = whEnd;
    for (const j of timedDayJobs) {
      const s = parseTimeToMinutes(j.scheduledTime)!;
      const e = s + getJobDurationMinutes(j, settings);
      minH = Math.min(minH, Math.floor(s / 60));
      maxH = Math.max(maxH, Math.ceil(e / 60));
    }
    return {
      startHour: Math.max(6, minH),
      endHour: Math.min(23, Math.max(minH + 4, maxH)),
    };
  }, [workingHours, timedDayJobs, settings]);

  // Dữ liệu cho chế độ xem tuần (Thứ 2 -> Chủ nhật)
  const weekMonday = useMemo(() => getWeekStartMondayISO(selectedDate), [selectedDate]);
  const weekDays = useMemo(() => {
    return Array.from({ length: 7 }, (_, i) => {
      const date = addDaysISO(weekMonday, i);
      const list = scheduledJobs
        .filter((j) => (j.scheduledDate || j.executionDate) === date)
        .sort((a, b) =>
          (a.scheduledTime || '99:99').localeCompare(b.scheduledTime || '99:99')
        );
      return {
        date,
        dayLabel: DAY_OF_WEEK_LABELS[getDayOfWeekKey(date)],
        jobs: list,
      };
    });
  }, [weekMonday, scheduledJobs]);

  function handleTouchStart(e: React.TouchEvent) {
    touchStartX.current = e.touches[0]?.clientX ?? null;
    touchStartY.current = e.touches[0]?.clientY ?? null;
  }

  function handleTouchEnd(e: React.TouchEvent) {
    if (touchStartX.current === null || touchStartY.current === null) return;
    const endX = e.changedTouches[0]?.clientX ?? touchStartX.current;
    const endY = e.changedTouches[0]?.clientY ?? touchStartY.current;
    const dx = endX - touchStartX.current;
    const dy = endY - touchStartY.current;
    touchStartX.current = null;
    touchStartY.current = null;

    if (Math.abs(dx) >= 60 && Math.abs(dx) > Math.abs(dy) * 1.4) {
      const step = mode === 'week' ? 7 : 1;
      setSelectedDate((d) => addDaysISO(d, dx < 0 ? step : -step));
    }
  }

  function handleAddJobToCalendar(job: Job) {
    const apt = aptById.get(job.apartmentId);
    const ct = contactById.get(job.contactId);
    const pkgName = job.packageId ? pkgById.get(job.packageId)?.name : undefined;
    const ev = buildCalendarEventFromJob({
      job,
      apartment: apt,
      contact: ct,
      packageName: pkgName,
      settings,
    });
    launchAddToCalendar(ev);
    onNotify('Đang mở Google Calendar để lưu lịch hẹn...');
  }

  function openConfirmMessage(job: Job) {
    const apt = aptById.get(job.apartmentId);
    const ct = contactById.get(job.contactId);
    const initialMessage = composeAppointmentConfirmMessage({
      contact: ct,
      apartment: apt,
      scheduledDate: job.scheduledDate || selectedDate,
      scheduledTime: job.scheduledTime,
      templates,
    });
    setMessageTarget({
      contact: ct,
      apartment: apt,
      subtitle: `Xác nhận lịch hẹn • ${getApartmentShortLabel(apt)}`,
      initialMessage,
    });
  }

  const dayName = DAY_OF_WEEK_LABELS[getDayOfWeekKey(selectedDate)];
  const timelineHours = Array.from(
    { length: endHour - startHour + 1 },
    (_, i) => startHour + i
  );

  return (
    <div
      className="space-y-3.5 pb-8"
      onTouchStart={handleTouchStart}
      onTouchEnd={handleTouchEnd}
    >
      {/* Thanh trên cùng: Quay lại + Chuyển chế độ Ngày / Tuần + Đặt hẹn */}
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={onBack}
          className="flex h-10 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-sm font-bold text-slate-700 active:bg-slate-50"
        >
          <ArrowLeft className="h-4 w-4" />
          Hôm nay
        </button>

        <div className="flex rounded-xl bg-slate-200/80 p-0.5 text-xs font-bold">
          <button
            type="button"
            onClick={() => setMode('day')}
            className={`flex items-center gap-1 rounded-lg px-3 py-1.5 ${
              mode === 'day' ? 'bg-white text-sky-700 shadow-2xs' : 'text-slate-600'
            }`}
          >
            <Clock className="h-3.5 w-3.5" />
            Ngày
          </button>
          <button
            type="button"
            onClick={() => setMode('week')}
            className={`flex items-center gap-1 rounded-lg px-3 py-1.5 ${
              mode === 'week' ? 'bg-white text-sky-700 shadow-2xs' : 'text-slate-600'
            }`}
          >
            <List className="h-3.5 w-3.5" />
            Tuần
          </button>
        </div>

        <button
          type="button"
          onClick={() =>
            onOpenQuickJob({
              status: 'hen',
              scheduledDate: selectedDate,
              scheduledTime: '09:00',
            })
          }
          className="flex h-10 items-center gap-1 rounded-xl bg-sky-600 px-3 text-xs font-extrabold text-white active:bg-sky-700"
        >
          <Plus className="h-4 w-4" />
          Đặt hẹn
        </button>
      </div>

      {/* Bộ chọn ngày / tuần (vuốt trái/phải đổi ngày) */}
      <div className="flex items-center justify-between rounded-2xl border border-slate-200 bg-white px-2 py-2 shadow-xs">
        <button
          type="button"
          onClick={() => setSelectedDate((d) => addDaysISO(d, mode === 'week' ? -7 : -1))}
          className="flex h-10 w-10 items-center justify-center rounded-xl text-slate-600 active:bg-slate-100"
          aria-label="Ngày trước"
        >
          <ChevronLeft className="h-5 w-5" />
        </button>

        <div className="text-center">
          {mode === 'day' ? (
            <>
              <div className="text-sm font-extrabold text-slate-900">
                {dayName}, {formatDateVN(selectedDate)}
              </div>
              <div className="text-[11px] text-slate-500">
                {selectedDate === today
                  ? 'Hôm nay'
                  : workingHours.enabled
                    ? `Làm việc ${workingHours.start}–${workingHours.end}`
                    : 'Ngày nghỉ'}{' '}
                • {dayJobs.length} lịch hẹn • Vuốt ngang đổi ngày
              </div>
            </>
          ) : (
            <>
              <div className="text-sm font-extrabold text-slate-900">
                Tuần {formatDateVN(weekMonday).slice(0, 5)} –{' '}
                {formatDateVN(addDaysISO(weekMonday, 6)).slice(0, 5)}
              </div>
              <div className="text-[11px] text-slate-500">
                Tổng {weekDays.reduce((s, d) => s + d.jobs.length, 0)} lịch hẹn trong tuần
              </div>
            </>
          )}
        </div>

        <button
          type="button"
          onClick={() => setSelectedDate((d) => addDaysISO(d, mode === 'week' ? 7 : 1))}
          className="flex h-10 w-10 items-center justify-center rounded-xl text-slate-600 active:bg-slate-100"
          aria-label="Ngày sau"
        >
          <ChevronRight className="h-5 w-5" />
        </button>
      </div>

      {selectedDate !== today && (
        <button
          type="button"
          onClick={() => setSelectedDate(today)}
          className="flex h-9 w-full items-center justify-center gap-1.5 rounded-xl border border-sky-200 bg-sky-50 text-xs font-bold text-sky-800"
        >
          <CalendarDays className="h-3.5 w-3.5" />
          Quay về hôm nay ({formatDateVN(today)})
        </button>
      )}

      {/* CHẾ ĐỘ XEM NGÀY DẠNG DÒNG THỜI GIAN (TIMELINE) */}
      {mode === 'day' ? (
        <div className="space-y-3">
          {/* Việc hẹn trong ngày chưa nhập giờ */}
          {untimedDayJobs.length > 0 && (
            <div className="rounded-2xl border border-amber-200 bg-amber-50/70 p-3 space-y-2">
              <div className="text-xs font-extrabold text-amber-900">
                Chưa chọn giờ cụ thể ({untimedDayJobs.length})
              </div>
              {untimedDayJobs.map((job) => {
                const apt = aptById.get(job.apartmentId);
                const ct = contactById.get(job.contactId);
                return (
                  <button
                    key={job.id}
                    type="button"
                    onClick={() => onOpenQuickJob({ jobId: job.id })}
                    className="flex w-full items-center justify-between rounded-xl border border-amber-200 bg-white px-3 py-2 text-left text-xs"
                  >
                    <div className="min-w-0">
                      <div className="font-extrabold text-slate-900">
                        {getApartmentShortLabel(apt)} • {ct?.name || 'Khách'}
                      </div>
                      <div className="text-slate-500">
                        {job.serviceTypes.map((s) => SERVICE_LABELS[s]).join(', ') || 'Thay lõi'}
                      </div>
                    </div>
                    <span className="shrink-0 font-bold text-sky-700">Chọn giờ</span>
                  </button>
                );
              })}
            </div>
          )}

          {/* Dòng thời gian theo giờ */}
          <div className="rounded-3xl border border-slate-200 bg-white p-3 shadow-xs">
            <div
              className="relative"
              style={{ height: `${(endHour - startHour) * HOUR_HEIGHT_PX + 24}px` }}
            >
              {/* Vạch giờ */}
              {timelineHours.map((h) => {
                const top = (h - startHour) * HOUR_HEIGHT_PX;
                return (
                  <div
                    key={h}
                    style={{ top: `${top}px` }}
                    className="absolute left-0 right-0 flex items-start"
                  >
                    <span className="w-12 shrink-0 -mt-2 text-[11px] font-bold text-slate-400">
                      {String(h).padStart(2, '0')}:00
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        onOpenQuickJob({
                          status: 'hen',
                          scheduledDate: selectedDate,
                          scheduledTime: `${String(h).padStart(2, '0')}:00`,
                        })
                      }
                      className="h-[64px] flex-1 border-t border-dashed border-slate-200 text-left hover:bg-sky-50/40"
                      title={`Đặt hẹn lúc ${String(h).padStart(2, '0')}:00`}
                    />
                  </div>
                );
              })}

              {/* Các khối lịch hẹn đặt đúng theo giờ & thời lượng */}
              {timedDayJobs.map((job) => {
                const startMins = parseTimeToMinutes(job.scheduledTime)!;
                const dur = getJobDurationMinutes(job, settings);
                const endMins = startMins + dur;
                const topPx = ((startMins - startHour * 60) / 60) * HOUR_HEIGHT_PX;
                const heightPx = Math.max(54, (dur / 60) * HOUR_HEIGHT_PX - 4);
                const apt = aptById.get(job.apartmentId);
                const ct = contactById.get(job.contactId);
                const conflicts = checkScheduleConflicts({
                  date: selectedDate,
                  startTime: job.scheduledTime!,
                  durationMinutes: dur,
                  apartment: apt,
                  existingJobs: scheduledJobs,
                  apartmentsById: aptById,
                  contactsById: contactById,
                  settings,
                  excludeJobId: job.id,
                });
                const hasConflict = conflicts.length > 0;

                return (
                  <div
                    key={job.id}
                    style={{ top: `${topPx + 2}px`, minHeight: `${heightPx}px` }}
                    className={`absolute left-12 right-1 z-10 rounded-2xl border-l-4 p-2.5 shadow-sm ${
                      hasConflict
                        ? 'border-l-rose-600 border border-rose-300 bg-rose-50/95'
                        : 'border-l-sky-600 border border-sky-200 bg-sky-50/95'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-1.5">
                      <button
                        type="button"
                        onClick={() => onOpenQuickJob({ jobId: job.id })}
                        className="min-w-0 flex-1 text-left"
                      >
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            className={`text-xs font-black ${
                              hasConflict ? 'text-rose-800' : 'text-sky-900'
                            }`}
                          >
                            {formatMinutesToTime(startMins)}–{formatMinutesToTime(endMins)} ({dur}p)
                          </span>
                          {hasConflict && (
                            <span className="inline-flex items-center gap-0.5 rounded bg-rose-600 px-1.5 py-0.5 text-[10px] font-extrabold text-white">
                              <AlertTriangle className="h-2.5 w-2.5" />
                              Trùng
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 truncate text-sm font-extrabold text-slate-900">
                          {getApartmentShortLabel(apt)}{' '}
                          <span className="font-semibold text-slate-600">
                            • {ct?.name || 'Khách'}
                          </span>
                        </div>
                        <div className="truncate text-[11px] text-slate-600">
                          {apt?.project} •{' '}
                          {job.serviceTypes.map((s) => SERVICE_LABELS[s]).join(', ') || 'Thay lõi'}
                          {job.collectedAmount > 0 ? ` • ${formatMoney(job.collectedAmount)}` : ''}
                        </div>
                      </button>

                      <div className="flex shrink-0 flex-col gap-1">
                        <button
                          type="button"
                          onClick={() => openConfirmMessage(job)}
                          className="flex h-7 w-7 items-center justify-center rounded-lg bg-sky-600 text-white"
                          title="Nhắn xác nhận lịch hẹn"
                        >
                          <MessageCircle className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleAddJobToCalendar(job)}
                          className="flex h-7 w-7 items-center justify-center rounded-lg border border-sky-300 bg-white text-sky-800"
                          title="Thêm vào lịch điện thoại"
                        >
                          <CalendarPlus className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            {dayJobs.length === 0 && (
              <p className="mt-2 text-center text-xs text-slate-400">
                Ngày này chưa có lịch hẹn — chạm vào bất kỳ mốc giờ nào hoặc bấm "+ Đặt hẹn".
              </p>
            )}
          </div>
        </div>
      ) : (
        /* CHẾ ĐỘ XEM TUẦN DẠNG DANH SÁCH */
        <div className="space-y-2.5">
          {weekDays.map((wd) => {
            const isToday = wd.date === today;
            return (
              <div
                key={wd.date}
                className={`rounded-2xl border bg-white p-3.5 shadow-xs space-y-2 ${
                  isToday ? 'border-sky-400 ring-1 ring-sky-200' : 'border-slate-200'
                }`}
              >
                <div className="flex items-center justify-between">
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedDate(wd.date);
                      setMode('day');
                    }}
                    className="flex items-center gap-2 text-left"
                  >
                    <span
                      className={`text-sm font-extrabold ${
                        isToday ? 'text-sky-700' : 'text-slate-900'
                      }`}
                    >
                      {wd.dayLabel}, {formatDateVN(wd.date)}
                    </span>
                    {isToday && (
                      <span className="rounded-full bg-sky-600 px-2 py-0.5 text-[10px] font-extrabold text-white">
                        Hôm nay
                      </span>
                    )}
                  </button>
                  <span className="text-xs font-bold text-slate-500">
                    {wd.jobs.length > 0 ? `${wd.jobs.length} hẹn` : 'Trống'}
                  </span>
                </div>

                {wd.jobs.length > 0 && (
                  <div className="space-y-1.5 border-t border-slate-100 pt-2">
                    {wd.jobs.map((job) => {
                      const apt = aptById.get(job.apartmentId);
                      const ct = contactById.get(job.contactId);
                      const dur = getJobDurationMinutes(job, settings);
                      const startMins = parseTimeToMinutes(job.scheduledTime);
                      const phone = normalizePhoneVN(ct?.phone);

                      return (
                        <div
                          key={job.id}
                          className="rounded-xl border border-slate-200 bg-slate-50 p-2.5 space-y-2"
                        >
                          <button
                            type="button"
                            onClick={() => onOpenQuickJob({ jobId: job.id })}
                            className="w-full text-left"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="rounded-md bg-sky-100 px-2 py-0.5 text-xs font-extrabold text-sky-900">
                                {startMins !== null
                                  ? `${formatMinutesToTime(startMins)}–${formatMinutesToTime(startMins + dur)}`
                                  : 'Chưa chọn giờ'}
                              </span>
                              <span className="text-xs font-bold text-slate-500">
                                {apt?.project}
                              </span>
                            </div>
                            <div className="mt-1 text-sm font-extrabold text-slate-900">
                              {getApartmentShortLabel(apt)} • {ct?.name || 'Khách'}
                            </div>
                            <div className="text-xs text-slate-600">
                              {job.serviceTypes.map((s) => SERVICE_LABELS[s]).join(', ') || 'Thay lõi'}
                              {job.collectedAmount > 0 ? ` • ${formatMoney(job.collectedAmount)}` : ''}
                            </div>
                          </button>

                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => openConfirmMessage(job)}
                              className="flex h-8 flex-1 items-center justify-center gap-1 rounded-lg bg-sky-600 text-[11px] font-bold text-white"
                            >
                              <MessageCircle className="h-3.5 w-3.5" />
                              Nhắn xác nhận
                            </button>
                            <button
                              type="button"
                              onClick={() => handleAddJobToCalendar(job)}
                              className="flex h-8 items-center justify-center gap-1 rounded-lg border border-sky-200 bg-white px-2.5 text-[11px] font-bold text-sky-800"
                            >
                              <CalendarPlus className="h-3.5 w-3.5" />
                              Lịch
                            </button>
                            {apt && (
                              <a
                                href={buildGoogleMapsUrl(apt)}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600"
                                aria-label="Bản đồ"
                              >
                                <MapPin className="h-3.5 w-3.5" />
                              </a>
                            )}
                            {phone && (
                              <a
                                href={`tel:${phone}`}
                                className="flex h-8 w-8 items-center justify-center rounded-lg border border-emerald-200 bg-emerald-50 text-emerald-700"
                                aria-label="Gọi"
                              >
                                <Phone className="h-3.5 w-3.5" />
                              </a>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {messageTarget && (
        <MessageSheet
          contact={messageTarget.contact}
          apartment={messageTarget.apartment}
          titleSubtitle={messageTarget.subtitle}
          initialMessage={messageTarget.initialMessage}
          templates={templates}
          packages={packages}
          materials={materials}
          onClose={() => setMessageTarget(null)}
          onNotify={onNotify}
        />
      )}
    </div>
  );
}
