import { useEffect, useMemo, useState } from 'react';
import {
  Building2,
  Calendar,
  ChevronLeft,
  ChevronRight,
  Clock,
  ExternalLink,
} from 'lucide-react';
import type { Apartment, Contact, Job, ServiceType } from '../types/models';
import { formatDateVN, formatMoney, STATUS_LABELS, todayISO } from '../utils/format';
import { shiftMonthKey } from '../utils/statsEngine';
import {
  buildWorkCalendarMonth,
  getCalendarJobDate,
  SERVICE_TYPE_ORDER,
  SERVICE_VISUAL_META,
  type CalendarStatusScope,
} from '../utils/visualHistoryEngine';
import { ServiceTypeIcon } from './ApartmentTimelineSection';
import type { QuickJobPrefill } from './TodayView';

interface WorkCalendarSectionProps {
  jobs: Job[];
  apartments: Apartment[];
  contacts: Contact[];
  onOpenQuickJob: (prefill?: QuickJobPrefill) => void;
  onOpenApartment?: (apartmentId: string) => void;
}

const WEEKDAY_HEADERS = ['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN'];

function formatMonthTitleVN(monthKey: string): string {
  const [y, m] = monthKey.split('-');
  return `Tháng ${Number(m)}/${y}`;
}

export function WorkCalendarSection({
  jobs,
  apartments,
  contacts,
  onOpenQuickJob,
  onOpenApartment,
}: WorkCalendarSectionProps) {
  const today = todayISO();
  const currentMonthKey = today.slice(0, 7);

  const [monthKey, setMonthKey] = useState(currentMonthKey);
  const [userPickedMonth, setUserPickedMonth] = useState(false);
  const [filterBuildingKey, setFilterBuildingKey] = useState<string>('all');
  const [filterServiceType, setFilterServiceType] = useState<'all' | ServiceType>('all');
  const [statusScope, setStatusScope] = useState<CalendarStatusScope>('da_xong');
  const [selectedDateISO, setSelectedDateISO] = useState<string>(today);

  // Tự mở tháng mới nhất có dữ liệu nếu tháng hiện tại chưa có việc
  useEffect(() => {
    if (userPickedMonth || jobs.length === 0) return;
    const validMonths = jobs
      .filter(
        (j) =>
          !j.deleted &&
          (statusScope === 'da_xong'
            ? j.status === 'da_xong'
            : j.status === 'da_xong' || j.status === 'hen')
      )
      .map((j) => getCalendarJobDate(j).slice(0, 7))
      .filter((m) => m.length === 7)
      .sort();
    if (validMonths.length === 0) return;
    if (!validMonths.includes(currentMonthKey)) {
      const latestMonth = validMonths[validMonths.length - 1];
      setMonthKey(latestMonth);
    }
  }, [jobs, currentMonthKey, statusScope, userPickedMonth]);

  const calendarData = useMemo(
    () =>
      buildWorkCalendarMonth({
        monthKey,
        jobs,
        apartments,
        contacts,
        filterBuildingKey,
        filterServiceType,
        statusScope,
      }),
    [monthKey, jobs, apartments, contacts, filterBuildingKey, filterServiceType, statusScope]
  );

  // Khi chuyển tháng, tự chọn hôm nay (nếu thuộc tháng) hoặc ngày gần nhất có việc trong tháng
  useEffect(() => {
    if (selectedDateISO.startsWith(monthKey)) return;
    if (today.startsWith(monthKey)) {
      setSelectedDateISO(today);
      return;
    }
    const datesWithJobs = Array.from(calendarData.jobsByDate.keys()).sort();
    if (datesWithJobs.length > 0) {
      setSelectedDateISO(datesWithJobs[datesWithJobs.length - 1]);
    } else {
      setSelectedDateISO(`${monthKey}-01`);
    }
  }, [monthKey, today, calendarData.jobsByDate, selectedDateISO]);

  const selectedDayJobs = useMemo(
    () => calendarData.jobsByDate.get(selectedDateISO) ?? [],
    [calendarData.jobsByDate, selectedDateISO]
  );

  function stepMonth(delta: number) {
    setUserPickedMonth(true);
    setMonthKey((prev) => shiftMonthKey(prev, delta));
  }

  return (
    <div className="space-y-3.5">
      {/* Bộ điều hướng tháng & phạm vi */}
      <section className="rounded-3xl border border-slate-200 bg-white p-3.5 shadow-xs space-y-3">
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => stepMonth(-1)}
            className="flex h-10 w-10 items-center justify-center rounded-xl border border-slate-200 bg-slate-50 text-slate-700 active:bg-slate-100"
            aria-label="Tháng trước"
          >
            <ChevronLeft className="h-5 w-5" />
          </button>

          <div className="text-center">
            <div className="text-base font-black text-slate-900">
              {formatMonthTitleVN(monthKey)}
            </div>
            <div className="text-[11px] font-semibold text-slate-500">
              {calendarData.totalJobsInMonth} công việc
              {filterBuildingKey !== 'all' || filterServiceType !== 'all' ? ' (đang lọc)' : ''}
            </div>
          </div>

          <button
            type="button"
            onClick={() => stepMonth(1)}
            className="flex h-10 w-10 items-center justify-center rounded-xl border border-slate-200 bg-slate-50 text-slate-700 active:bg-slate-100"
            aria-label="Tháng sau"
          >
            <ChevronRight className="h-5 w-5" />
          </button>
        </div>

        {/* Bộ lọc Tòa & Phạm vi Đã xong / Gồm hẹn */}
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <div className="relative flex items-center">
            <Building2 className="pointer-events-none absolute left-3 h-4 w-4 text-slate-400" />
            <select
              value={filterBuildingKey}
              onChange={(e) => setFilterBuildingKey(e.target.value)}
              aria-label="Lọc theo tòa"
              className="h-10 w-full rounded-xl border border-slate-200 bg-slate-50 pl-9 pr-3 text-xs font-bold text-slate-800"
            >
              <option value="all">Tất cả tòa / khu vực</option>
              {calendarData.buildingOptions.map((opt) => (
                <option key={opt.key} value={opt.key}>
                  {opt.label} ({opt.count})
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-2 gap-1 rounded-xl bg-slate-100 p-1">
            <button
              type="button"
              onClick={() => setStatusScope('da_xong')}
              className={`h-8 rounded-lg text-[11px] font-extrabold transition ${
                statusScope === 'da_xong'
                  ? 'bg-white text-sky-700 shadow-xs'
                  : 'text-slate-600'
              }`}
            >
              Đã thi công
            </button>
            <button
              type="button"
              onClick={() => setStatusScope('da_xong_va_hen')}
              className={`h-8 rounded-lg text-[11px] font-extrabold transition ${
                statusScope === 'da_xong_va_hen'
                  ? 'bg-white text-sky-700 shadow-xs'
                  : 'text-slate-600'
              }`}
            >
              Gồm lịch hẹn
            </button>
          </div>
        </div>

        {/* Thanh tóm tắt tháng: tổng số việc theo loại (bấm vào để lọc loại việc) */}
        <div className="space-y-1.5 border-t border-slate-100 pt-2.5">
          <div className="flex items-center justify-between text-[11px]">
            <span className="font-bold text-slate-600">Tóm tắt tháng (chạm để lọc loại):</span>
            {monthKey !== currentMonthKey && (
              <button
                type="button"
                onClick={() => {
                  setUserPickedMonth(true);
                  setMonthKey(currentMonthKey);
                  setSelectedDateISO(today);
                }}
                className="font-extrabold text-sky-700 underline"
              >
                Về tháng này
              </button>
            )}
          </div>
          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={() => setFilterServiceType('all')}
              className={`rounded-full px-2.5 py-1 text-[11px] font-extrabold ${
                filterServiceType === 'all'
                  ? 'bg-slate-900 text-white'
                  : 'border border-slate-200 bg-slate-50 text-slate-700'
              }`}
            >
              Tất cả ({calendarData.monthJobs.length === calendarData.totalJobsInMonth && filterServiceType === 'all'
                ? calendarData.totalJobsInMonth
                : Object.values(calendarData.primaryCountsByServiceType).reduce((s, n) => s + n, 0)})
            </button>
            {SERVICE_TYPE_ORDER.map((type) => {
              const count = calendarData.countsByServiceType[type];
              const meta = SERVICE_VISUAL_META[type];
              const active = filterServiceType === type;
              return (
                <button
                  key={type}
                  type="button"
                  onClick={() => setFilterServiceType(active ? 'all' : type)}
                  className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-bold transition ${
                    active
                      ? 'border-slate-900 bg-slate-900 text-white'
                      : count > 0
                        ? meta.badgeClass
                        : 'border-slate-200 bg-slate-50 text-slate-400'
                  }`}
                >
                  <span
                    className={`h-2 w-2 rounded-full ${active ? 'bg-white' : meta.dotBgClass}`}
                  />
                  {meta.shortLabel}: {count}
                </button>
              );
            })}
          </div>
        </div>
      </section>

      {/* Lưới lịch tháng */}
      <section className="rounded-3xl border border-slate-200 bg-white p-3 shadow-xs">
        <div className="mb-1.5 grid grid-cols-7 text-center text-[11px] font-extrabold text-slate-500">
          {WEEKDAY_HEADERS.map((d) => (
            <div key={d} className="py-1">
              {d}
            </div>
          ))}
        </div>

        <div className="grid grid-cols-7 gap-1">
          {calendarData.gridCells.map((cell) => {
            const isSelected = cell.dateISO === selectedDateISO && cell.inCurrentMonth;
            const isToday = cell.dateISO === today;
            const jobCount = cell.jobs.length;

            return (
              <button
                key={cell.dateISO}
                type="button"
                disabled={!cell.inCurrentMonth}
                onClick={() => setSelectedDateISO(cell.dateISO)}
                className={`relative flex min-h-[54px] flex-col items-center justify-between rounded-xl border p-1 text-center transition ${
                  !cell.inCurrentMonth
                    ? 'border-transparent bg-transparent text-slate-300 opacity-35'
                    : isSelected
                      ? 'border-sky-600 bg-sky-50 ring-2 ring-sky-200'
                      : jobCount > 0
                        ? 'border-slate-200 bg-white active:bg-slate-50'
                        : 'border-slate-100 bg-slate-50/40 text-slate-500 active:bg-slate-100'
                }`}
              >
                <div className="flex w-full items-center justify-between px-0.5">
                  <span
                    className={`text-xs font-extrabold leading-none ${
                      isToday
                        ? 'rounded-full bg-sky-600 px-1.5 py-0.5 text-[10px] text-white'
                        : isSelected
                          ? 'text-sky-800'
                          : jobCount > 0
                            ? 'text-slate-900'
                            : 'text-slate-400'
                    }`}
                  >
                    {cell.dayOfMonth}
                  </span>
                  {jobCount > 0 && (
                    <span className="rounded-full bg-slate-800 px-1.5 py-0.2 text-[9px] font-black text-white">
                      {jobCount}
                    </span>
                  )}
                </div>

                {/* Chấm màu theo loại việc */}
                <div className="flex min-h-[10px] flex-wrap items-center justify-center gap-0.5 pt-1">
                  {cell.serviceTypes.slice(0, 4).map((st) => (
                    <span
                      key={st}
                      className={`h-2 w-2 rounded-full ${SERVICE_VISUAL_META[st].dotBgClass}`}
                    />
                  ))}
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* Danh sách việc trong ngày đang chọn */}
      <section className="rounded-3xl border border-slate-200 bg-white p-4 shadow-xs space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-sky-100 text-sky-700">
              <Calendar className="h-4 w-4" />
            </span>
            <div>
              <h3 className="text-sm font-extrabold text-slate-900">
                Ngày {formatDateVN(selectedDateISO)} ({selectedDayJobs.length} việc)
              </h3>
              <p className="text-[11px] text-slate-500">Bấm vào công việc để xem hoặc sửa</p>
            </div>
          </div>
        </div>

        {selectedDayJobs.length === 0 ? (
          <p className="rounded-2xl bg-slate-50 px-3 py-4 text-center text-xs text-slate-500">
            Không có công việc thi công nào trong ngày {formatDateVN(selectedDateISO)}.
          </p>
        ) : (
          <div className="space-y-2">
            {selectedDayJobs.map((item) => {
              const primaryMeta = SERVICE_VISUAL_META[item.primaryServiceType];
              const unitLabel =
                item.apartment?.normalizedUnitCode ||
                item.apartment?.unitCode ||
                item.apartment?.detailAddress ||
                'Không rõ căn';
              return (
                <div
                  key={item.job.id}
                  className="rounded-2xl border border-slate-200 bg-slate-50/70 p-3 space-y-1.5"
                >
                  <button
                    type="button"
                    onClick={() => onOpenQuickJob({ jobId: item.job.id })}
                    className="w-full text-left space-y-1.5 active:opacity-80"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span
                          className={`h-2.5 w-2.5 shrink-0 rounded-full ${primaryMeta.dotBgClass}`}
                        />
                        <span className="truncate text-sm font-black text-slate-900">
                          {unitLabel}
                        </span>
                        {item.contact?.name && (
                          <span className="truncate text-xs font-semibold text-slate-600">
                            • {item.contact.name}
                          </span>
                        )}
                      </div>
                      <span
                        className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold ${
                          item.job.status === 'da_xong'
                            ? 'bg-emerald-100 text-emerald-800'
                            : 'bg-sky-100 text-sky-800'
                        }`}
                      >
                        {STATUS_LABELS[item.job.status]}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      {item.serviceTypes.map((st) => {
                        const meta = SERVICE_VISUAL_META[st];
                        return (
                          <span
                            key={st}
                            className={`inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 text-[10px] font-extrabold ${meta.badgeClass}`}
                          >
                            <ServiceTypeIcon iconKey={meta.iconKey} className="h-3 w-3" />
                            {meta.label}
                          </span>
                        );
                      })}
                      <span className="text-[11px] font-semibold text-slate-500">
                        {item.buildingLabel}
                      </span>
                      {item.job.scheduledTime && (
                        <span className="inline-flex items-center gap-0.5 text-[11px] font-bold text-sky-700">
                          <Clock className="h-3 w-3" />
                          {item.job.scheduledTime}
                        </span>
                      )}
                    </div>

                    {item.itemsSummary && (
                      <div className="text-xs text-slate-700">{item.itemsSummary}</div>
                    )}

                    <div className="flex items-center justify-between pt-0.5 text-xs">
                      <span className="font-extrabold text-slate-900">
                        {formatMoney(item.job.collectedAmount)}
                      </span>
                      <span className="text-[11px] font-semibold text-slate-500">
                        {item.paymentStatusLabel}
                      </span>
                    </div>
                  </button>

                  {onOpenApartment && item.apartment && (
                    <div className="border-t border-slate-200/70 pt-1.5 text-right">
                      <button
                        type="button"
                        onClick={() => onOpenApartment(item.apartment!.id)}
                        className="inline-flex items-center gap-1 text-[11px] font-bold text-sky-700"
                      >
                        Mở chi tiết căn
                        <ExternalLink className="h-3 w-3" />
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
