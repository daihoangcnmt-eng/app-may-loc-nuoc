import { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  BarChart3,
  Calendar,
  CalendarDays,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CloudUpload,
  Coins,
  FileSpreadsheet,
  Loader2,
  Mic,
  MicOff,
  Search,
  Sparkles,
  TrendingUp,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import { db } from '../db/database';
import { DEFAULT_SETTINGS } from '../data/defaultCatalog';
import type { Job } from '../types/models';
import {
  getAiAvailability,
  runReportCommentaryAI,
  runStatsVoiceQueryAI,
} from '../ai/aiActions';
import type { ReportCommentaryResult } from '../ai/schemas';
import { blobToBase64 } from '../utils/photoUtils';
import {
  SAMPLE_STATS_QUESTIONS,
  type StatsQueryExecutionResult,
} from '../utils/statsQueryEngine';
import { exportPeriodStatsToExcel } from '../utils/excelExportRunner';
import { addDaysISO } from '../utils/dueEngine';
import {
  formatDateVN,
  formatMoney,
  ROLE_LABELS,
  SOURCE_LABELS,
  todayISO,
} from '../utils/format';
import {
  computePeriodStats,
  computeYearly12MonthsSeries,
  getJobMonthKey,
  getJobStatsDate,
  shiftMonthKey,
} from '../utils/statsEngine';
import { computeSocialGroupPerformance, SOCIAL_PLATFORM_LABELS } from '../utils/socialPostEngine';
import type { QuickJobPrefill } from './TodayView';
import { WorkCalendarSection } from './WorkCalendarSection';

interface StatsViewProps {
  onOpenQuickJob: (prefill?: QuickJobPrefill) => void;
  onOpenApartment?: (apartmentId: string) => void;
  onNotify: (msg: string) => void;
}

interface DrilldownState {
  title: string;
  subtitle?: string;
  jobs: Job[];
}

function formatCompactMoney(amount: number): string {
  const abs = Math.abs(amount);
  const sign = amount < 0 ? '-' : '';
  if (abs >= 1_000_000) {
    const tr = abs / 1_000_000;
    return `${sign}${tr >= 10 ? tr.toFixed(0) : tr.toFixed(1).replace(/\.0$/, '')}tr`;
  }
  if (abs >= 1_000) {
    return `${sign}${Math.round(abs / 1_000)}k`;
  }
  return `${sign}${abs}`;
}

function formatMonthLabelVN(monthKey: string): string {
  const [y, m] = monthKey.split('-');
  return `Tháng ${Number(m)}/${y}`;
}

export function StatsView({ onOpenQuickJob, onOpenApartment, onNotify }: StatsViewProps) {
  const jobs =
    useLiveQuery(() => db.jobs.filter((x) => !x.deleted).toArray(), []) ?? [];
  const apartments =
    useLiveQuery(() => db.apartments.filter((x) => !x.deleted).toArray(), []) ?? [];
  const contacts =
    useLiveQuery(() => db.contacts.filter((x) => !x.deleted).toArray(), []) ?? [];
  const packages =
    useLiveQuery(() => db.packages.filter((x) => !x.deleted).toArray(), []) ?? [];
  const socialGroups =
    useLiveQuery(() => db.socialGroups.filter((x) => !x.deleted).toArray(), []) ?? [];
  const socialPostHistory =
    useLiveQuery(() => db.socialPostHistory.filter((x) => !x.deleted).toArray(), []) ?? [];
  const settings = useLiveQuery(() => db.settings.get('main'), []) ?? DEFAULT_SETTINGS;

  const groupPerformance = useMemo(
    () =>
      computeSocialGroupPerformance({
        groups: socialGroups,
        contacts,
        jobs,
        history: socialPostHistory,
      }),
    [socialGroups, contacts, jobs, socialPostHistory]
  );

  const currentMonthKey = todayISO().slice(0, 7);
  const currentYear = Number(currentMonthKey.slice(0, 4));

  const [mode, setMode] = useState<'month' | 'year' | 'calendar'>('month');
  const [selectedMonth, setSelectedMonth] = useState(currentMonthKey);
  const [selectedYear, setSelectedYear] = useState(currentYear);
  const [userPickedPeriod, setUserPickedPeriod] = useState(false);
  const [drilldown, setDrilldown] = useState<DrilldownState | null>(null);
  const [exporting, setExporting] = useState(false);

  // Chặng 6C: Hỏi số liệu bằng lời (gõ hoặc mic) & AI nhận xét báo cáo
  const [voiceQuestion, setVoiceQuestion] = useState('');
  const [qaBusy, setQaBusy] = useState(false);
  const [qaResult, setQaResult] = useState<StatsQueryExecutionResult | null>(null);
  const [qaMicError, setQaMicError] = useState<string | null>(null);
  const [qaAiError, setQaAiError] = useState<string | null>(null);
  const [recording, setRecording] = useState(false);
  const mediaRecRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const [commentaryBusy, setCommentaryBusy] = useState(false);
  const [commentary, setCommentary] = useState<ReportCommentaryResult | null>(null);
  const [activeAiPanel, setActiveAiPanel] = useState<'none' | 'qa' | 'commentary'>('none');
  const [openSection, setOpenSection] = useState<{
    machineService: boolean;
    byRole: boolean;
    bySource: boolean;
    socialGroups: boolean;
  }>({
    machineService: false,
    byRole: false,
    bySource: false,
    socialGroups: false,
  });

  const touchStartX = useRef<number | null>(null);
  const touchStartY = useRef<number | null>(null);

  // Nếu tháng hiện tại chưa có việc xong nào nhưng DB có dữ liệu các tháng trước -> tự nhảy đến tháng mới nhất có dữ liệu để xem ngay
  useEffect(() => {
    if (userPickedPeriod || jobs.length === 0) return;
    const doneMonths = jobs
      .filter((j) => j.status === 'da_xong')
      .map((j) => getJobMonthKey(j))
      .filter(Boolean)
      .sort();
    if (doneMonths.length === 0) return;
    if (!doneMonths.includes(currentMonthKey)) {
      const latest = doneMonths[doneMonths.length - 1];
      setSelectedMonth(latest);
      setSelectedYear(Number(latest.slice(0, 4)));
    }
  }, [jobs, currentMonthKey, userPickedPeriod]);

  const activeYear = mode === 'year' ? selectedYear : Number(selectedMonth.slice(0, 4));
  const statsMode: 'month' | 'year' = mode === 'year' ? 'year' : 'month';
  const periodKey = statsMode === 'month' ? selectedMonth : String(selectedYear);

  const stats = useMemo(
    () =>
      computePeriodStats({
        mode: statsMode,
        periodKey,
        jobs,
        apartments,
        contacts,
        packages,
      }),
    [statsMode, periodKey, jobs, apartments, contacts, packages]
  );

  // Hôm qua thu / lãi — dùng ĐÚNG quy tắc Bản tin sáng (dời khỏi Bản tin sáng ở 7C-1)
  const yesterdaySummary = useMemo(() => {
    const yesterdayISO = addDaysISO(todayISO(), -1);
    const doneJobs = jobs.filter(
      (j) =>
        !j.deleted &&
        j.status === 'da_xong' &&
        (j.executionDate || j.contactDate || '').slice(0, 10) === yesterdayISO
    );
    return {
      dateISO: yesterdayISO,
      jobs: doneJobs,
      count: doneJobs.length,
      revenue: doneJobs.reduce((s, j) => s + (j.collectedAmount || 0), 0),
      profit: doneJobs.reduce((s, j) => s + (j.profit || 0), 0),
    };
  }, [jobs]);

  const series12 = useMemo(
    () => computeYearly12MonthsSeries(jobs, activeYear),
    [jobs, activeYear]
  );

  const maxBarValue = useMemo(() => {
    let m = 0;
    for (const pt of series12) {
      m = Math.max(m, pt.revenue, pt.profit);
    }
    return m;
  }, [series12]);

  const aptById = useMemo(() => new Map(apartments.map((a) => [a.id, a])), [apartments]);
  const contactById = useMemo(() => new Map(contacts.map((c) => [c.id, c])), [contacts]);

  function stepPeriod(delta: number) {
    setUserPickedPeriod(true);
    if (mode === 'month') {
      const next = shiftMonthKey(selectedMonth, delta);
      setSelectedMonth(next);
      setSelectedYear(Number(next.slice(0, 4)));
    } else {
      setSelectedYear((y) => y + delta);
    }
  }

  function handleTouchStart(e: React.TouchEvent) {
    touchStartX.current = e.touches[0]?.clientX ?? null;
    touchStartY.current = e.touches[0]?.clientY ?? null;
  }

  function handleTouchEnd(e: React.TouchEvent) {
    if (mode === 'calendar') {
      touchStartX.current = null;
      touchStartY.current = null;
      return;
    }
    if (touchStartX.current === null || touchStartY.current === null) return;
    const endX = e.changedTouches[0]?.clientX ?? touchStartX.current;
    const endY = e.changedTouches[0]?.clientY ?? touchStartY.current;
    const dx = endX - touchStartX.current;
    const dy = endY - touchStartY.current;
    touchStartX.current = null;
    touchStartY.current = null;

    if (Math.abs(dx) >= 60 && Math.abs(dx) > Math.abs(dy) * 1.4) {
      stepPeriod(dx < 0 ? 1 : -1);
    }
  }

  function openDrilldown(title: string, list: Job[], subtitle?: string) {
    setDrilldown({ title, jobs: list, subtitle });
  }

  async function handleExportPeriod(alsoUploadToDrive: boolean) {
    if (exporting) return;
    setExporting(true);
    try {
      const res = await exportPeriodStatsToExcel({
        mode: statsMode,
        periodKey,
        alsoUploadToDrive,
      });
      onNotify(res.message);
    } catch {
      onNotify('Không thể xuất file Excel cho kỳ này.');
    } finally {
      setExporting(false);
    }
  }

  const periodLabel = statsMode === 'month' ? formatMonthLabelVN(selectedMonth) : `Cả năm ${selectedYear}`;
  const qaAiAvail = getAiAvailability(settings, 'stats_voice_qa');
  const commentAiAvail = getAiAvailability(settings, 'report_commentary');

  async function handleAskStatsQuestion(qOverride?: string) {
    const q = (qOverride ?? voiceQuestion).trim();
    if (!q) return;
    if (qOverride) setVoiceQuestion(qOverride);
    setQaMicError(null);
    setQaAiError(null);
    if (!qaAiAvail.available) {
      const msg = qaAiAvail.reason || 'Chưa cấu hình AI.';
      setQaAiError(msg);
      onNotify(msg);
      return;
    }
    setQaBusy(true);
    setQaResult(null);
    try {
      const res = await runStatsVoiceQueryAI({ question: q });
      setQaResult(res);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Không gọi được AI tra cứu số liệu.';
      setQaAiError(`Lỗi gọi AI: ${msg}`);
      onNotify(`Lỗi gọi AI: ${msg}`);
    } finally {
      setQaBusy(false);
    }
  }

  async function handleToggleVoiceMic() {
    if (recording && mediaRecRef.current) {
      mediaRecRef.current.stop();
      setRecording(false);
      return;
    }
    setQaMicError(null);
    setQaAiError(null);
    if (!qaAiAvail.available) {
      const msg = qaAiAvail.reason || 'Chưa cấu hình AI.';
      setQaAiError(msg);
      onNotify(msg);
      return;
    }
    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === 'undefined'
    ) {
      const msg = 'Lỗi micro: Trình duyệt không hỗ trợ ghi âm. Bạn vẫn có thể gõ câu hỏi vào ô bên cạnh để hỏi AI bình thường.';
      setQaMicError(msg);
      onNotify(msg);
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const rec = new MediaRecorder(stream);
      chunksRef.current = [];
      rec.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunksRef.current.push(ev.data);
      };
      rec.onerror = () => {
        stream.getTracks().forEach((t) => t.stop());
        setRecording(false);
        const msg = 'Lỗi micro: Không ghi được âm thanh. Bạn hãy gõ câu hỏi vào ô bên cạnh nhé.';
        setQaMicError(msg);
        onNotify(msg);
      };
      rec.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(chunksRef.current, { type: rec.mimeType || 'audio/webm' });
        if (blob.size < 400) {
          setQaMicError('Lỗi micro: Đoạn ghi âm quá ngắn — hãy nói rõ hơn hoặc gõ chữ vào ô bên cạnh.');
          return;
        }
        setQaBusy(true);
        setQaResult(null);
        try {
          const base64Data = await blobToBase64(blob);
          const res = await runStatsVoiceQueryAI({
            audio: { mimeType: blob.type || 'audio/webm', base64Data },
          });
          setQaResult(res);
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Không gọi được AI để xử lý câu hỏi.';
          setQaAiError(`Lỗi gọi AI: ${msg}`);
          onNotify(`Lỗi gọi AI: ${msg}`);
        } finally {
          setQaBusy(false);
        }
      };
      mediaRecRef.current = rec;
      rec.start();
      setRecording(true);
    } catch {
      const msg = 'Lỗi micro: Không mở được micro (chưa cấp quyền). Bạn vẫn gõ câu hỏi vào ô bên cạnh để hỏi AI bình thường nhé!';
      setQaMicError(msg);
      onNotify(msg);
    }
  }

  async function handleGenerateStatsCommentary() {
    if (!commentAiAvail.available || commentaryBusy) return;
    setCommentaryBusy(true);
    try {
      const metricsText = [
        `- Kỳ báo cáo: ${periodLabel}`,
        `- Tổng việc Đã xong: ${stats.jobCount} (Khách mới: ${stats.newCustomerJobs.length}, Quay lại: ${stats.returningCustomerJobs.length})`,
        `- Doanh thu: ${formatMoney(stats.revenue)} | Thực thu: ${formatMoney(stats.paidRevenue)} | Chưa thu: ${formatMoney(stats.unpaidRevenue)}`,
        `- Vốn: ${formatMoney(stats.cost)} | Hoa hồng: ${formatMoney(stats.commission)} | Lợi nhuận: ${formatMoney(stats.profit)}`,
        `- Bán máy mới: ${stats.machineSales.jobCount} máy, doanh thu ${formatMoney(stats.machineSales.revenue)}, lãi ${formatMoney(stats.machineSales.profit)}`,
        `- Theo vai trò: ${stats.byRole.map((r) => `${ROLE_LABELS[r.role]} ${r.jobCount} việc (full ${r.fullSetRate}%, lãi TB ${formatMoney(r.avgProfit)})`).join('; ')}`,
        `- Top nguồn khách: ${stats.bySource.slice(0, 4).map((s) => `${SOURCE_LABELS[s.source]} ${s.jobCount} việc (${formatMoney(s.totalProfit)} lãi)`).join('; ')}`,
      ].join('\n');
      const res = await runReportCommentaryAI({
        reportType: 'stats',
        periodLabel,
        aggregatedMetricsText: metricsText,
      });
      setCommentary(res);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Không lấy được nhận xét AI.');
    } finally {
      setCommentaryBusy(false);
    }
  }

  return (
    <div
      className="space-y-4 pb-8"
      onTouchStart={handleTouchStart}
      onTouchEnd={handleTouchEnd}
    >
      {/* Thanh chuyển Tháng / Năm / Lịch (gọn 1 dòng, không xuống dòng) */}
      <div className="space-y-2.5">
        <div className="grid grid-cols-3 gap-1.5 rounded-2xl bg-slate-200/80 p-1 text-xs font-extrabold">
          <button
            type="button"
            onClick={() => {
              setMode('month');
              setUserPickedPeriod(true);
            }}
            className={`flex min-h-11 items-center justify-center gap-1 whitespace-nowrap rounded-xl transition ${
              mode === 'month' ? 'bg-white text-sky-700 shadow-xs' : 'text-slate-600'
            }`}
          >
            <Calendar className="h-3.5 w-3.5 shrink-0" />
            Tháng
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('year');
              setSelectedYear(Number(selectedMonth.slice(0, 4)));
              setUserPickedPeriod(true);
            }}
            className={`flex min-h-11 items-center justify-center gap-1 whitespace-nowrap rounded-xl transition ${
              mode === 'year' ? 'bg-white text-sky-700 shadow-xs' : 'text-slate-600'
            }`}
          >
            <BarChart3 className="h-3.5 w-3.5 shrink-0" />
            Năm
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('calendar');
            }}
            className={`flex min-h-11 items-center justify-center gap-1 whitespace-nowrap rounded-xl transition ${
              mode === 'calendar' ? 'bg-white text-sky-700 shadow-xs' : 'text-slate-600'
            }`}
          >
            <CalendarDays className="h-3.5 w-3.5 shrink-0" />
            Lịch
          </button>
        </div>

        {mode === 'calendar' ? (
          <WorkCalendarSection
            jobs={jobs}
            apartments={apartments}
            contacts={contacts}
            onOpenQuickJob={onOpenQuickJob}
            onOpenApartment={onOpenApartment}
          />
        ) : (
          <div className="flex items-center justify-between rounded-2xl border border-slate-200 bg-white px-2 py-2 shadow-xs">
            <button
              type="button"
              onClick={() => stepPeriod(-1)}
              className="flex h-11 w-11 items-center justify-center rounded-xl text-slate-700 active:bg-slate-100"
              aria-label="Kỳ trước"
            >
              <ChevronLeft className="h-5 w-5" />
            </button>

            <div className="text-center">
              <div className="text-base font-extrabold text-slate-900">{periodLabel}</div>
              <div className="text-xs text-slate-500">
                Việc Đã xong · Bấm vào số để xem danh sách
              </div>
            </div>

            <button
              type="button"
              onClick={() => stepPeriod(1)}
              className="flex h-11 w-11 items-center justify-center rounded-xl text-slate-700 active:bg-slate-100"
              aria-label="Kỳ sau"
            >
              <ChevronRight className="h-5 w-5" />
            </button>
          </div>
        )}
      </div>

      {mode !== 'calendar' && (
      <>
      {/* 1. KHỐI SỐ CHÍNH LÊN ĐẦU (gồm 1 dòng Hôm qua thu/lãi) */}
      <section className="rounded-3xl bg-gradient-to-br from-sky-600 to-sky-700 p-4 text-white shadow-md space-y-3">
        <div className="grid grid-cols-2 gap-2.5">
          <button
            type="button"
            onClick={() =>
              openDrilldown(`Doanh thu • ${periodLabel}`, stats.jobs, `${stats.jobCount} việc Đã xong`)
            }
            className="rounded-2xl bg-white/15 p-3 text-left active:bg-white/25"
          >
            <div className="text-xs font-semibold text-sky-100">Doanh thu</div>
            <div className="mt-0.5 text-lg font-black">{formatMoney(stats.revenue)}</div>
          </button>

          <button
            type="button"
            onClick={() =>
              openDrilldown(`Lợi nhuận • ${periodLabel}`, stats.jobs, `${stats.jobCount} việc Đã xong`)
            }
            className="rounded-2xl bg-white p-3 text-left text-emerald-800 shadow-xs active:bg-emerald-50"
          >
            <div className="flex items-center gap-1 text-xs font-bold text-emerald-700">
              <TrendingUp className="h-3.5 w-3.5" />
              Lợi nhuận
            </div>
            <div className="mt-0.5 text-lg font-black text-emerald-700">
              {formatMoney(stats.profit)}
            </div>
          </button>
        </div>

        {/* Đã thu / Chưa thu trong kỳ */}
        <div className="grid grid-cols-2 gap-2">
          <div className="rounded-2xl bg-emerald-500/25 px-3 py-2 text-left">
            <div className="text-[11px] font-semibold text-emerald-100">Thực tế đã thu</div>
            <div className="mt-0.5 text-sm font-black text-white">
              {formatMoney(stats.paidRevenue)}
            </div>
          </div>
          <button
            type="button"
            onClick={() =>
              openDrilldown(
                `Chưa thu tiền • ${periodLabel}`,
                stats.unpaidJobs,
                `${stats.unpaidJobs.length} việc còn công nợ`
              )
            }
            className={`rounded-2xl px-3 py-2 text-left ${
              stats.unpaidRevenue > 0
                ? 'bg-rose-500/90 text-white active:bg-rose-600'
                : 'bg-white/15 text-sky-100'
            }`}
          >
            <div className="text-[11px] font-semibold">
              Chưa thu ({stats.unpaidJobs.length} việc)
            </div>
            <div className="mt-0.5 text-sm font-black">
              {formatMoney(stats.unpaidRevenue)}
            </div>
          </button>
        </div>

        <div className="grid grid-cols-3 gap-2">
          <button
            type="button"
            onClick={() => openDrilldown(`Vốn vật tư • ${periodLabel}`, stats.jobs)}
            className="rounded-2xl bg-white/15 p-2.5 text-left active:bg-white/25"
          >
            <div className="text-[11px] font-semibold text-sky-100">Vốn</div>
            <div className="mt-0.5 text-xs font-extrabold">{formatMoney(stats.cost)}</div>
          </button>

          <button
            type="button"
            onClick={() =>
              openDrilldown(
                `Hoa hồng giới thiệu • ${periodLabel}`,
                stats.commissionJobs,
                `${stats.commissionJobs.length} việc có hoa hồng`
              )
            }
            className="rounded-2xl bg-white/15 p-2.5 text-left active:bg-white/25"
          >
            <div className="flex items-center gap-1 text-[11px] font-semibold text-amber-200">
              <Coins className="h-3 w-3" />
              Hoa hồng
            </div>
            <div className="mt-0.5 text-xs font-extrabold">{formatMoney(stats.commission)}</div>
          </button>

          <button
            type="button"
            onClick={() => openDrilldown(`Tất cả việc Đã xong • ${periodLabel}`, stats.jobs)}
            className="rounded-2xl bg-white/15 p-2.5 text-left active:bg-white/25"
          >
            <div className="text-[11px] font-semibold text-sky-100">Số việc</div>
            <div className="mt-0.5 text-sm font-black">{stats.jobCount} việc</div>
          </button>
        </div>

        {/* Khách mới / Khách quay lại */}
        <div className="grid grid-cols-2 gap-2 border-t border-white/15 pt-2.5">
          <button
            type="button"
            onClick={() =>
              openDrilldown(
                `Khách mới • ${periodLabel}`,
                stats.newCustomerJobs,
                'Lần đầu hoàn thành dịch vụ'
              )
            }
            className="flex items-center justify-between rounded-2xl bg-white/15 px-3 py-2 text-left active:bg-white/25"
          >
            <div>
              <div className="text-[11px] font-semibold text-sky-100">Khách mới</div>
              <div className="text-base font-black">{stats.newCustomerJobs.length}</div>
            </div>
            <Users className="h-5 w-5 text-sky-200" />
          </button>

          <button
            type="button"
            onClick={() =>
              openDrilldown(
                `Khách quay lại • ${periodLabel}`,
                stats.returningCustomerJobs,
                'Đã từng làm dịch vụ trước đó'
              )
            }
            className="flex items-center justify-between rounded-2xl bg-white/15 px-3 py-2 text-left active:bg-white/25"
          >
            <div>
              <div className="text-[11px] font-semibold text-sky-100">Khách quay lại</div>
              <div className="text-base font-black">{stats.returningCustomerJobs.length}</div>
            </div>
            <UserCheck className="h-5 w-5 text-emerald-200" />
          </button>
        </div>

        {/* 1 dòng Hôm qua thu / lãi (xác nhận xem rõ thay phần dời từ Bản tin sáng 7C-1) */}
        <button
          type="button"
          onClick={() =>
            openDrilldown(
              `Hôm qua (${formatDateVN(yesterdaySummary.dateISO)})`,
              yesterdaySummary.jobs,
              `${yesterdaySummary.count} việc Đã xong • Thu ${formatMoney(yesterdaySummary.revenue)} • Lãi ${formatMoney(yesterdaySummary.profit)}`
            )
          }
          className="flex min-h-11 w-full items-center justify-between gap-2 rounded-2xl bg-white/15 px-3 text-left text-xs font-bold text-white active:bg-white/25"
        >
          <span className="truncate">
            Hôm qua ({yesterdaySummary.count} việc): Thu{' '}
            <strong>{formatMoney(yesterdaySummary.revenue)}</strong> · Lãi{' '}
            <strong>{formatMoney(yesterdaySummary.profit)}</strong>
          </span>
          <ChevronRight className="h-4 w-4 shrink-0 text-sky-100" />
        </button>
      </section>

      {/* 2. GỘP "HỎI SỐ LIỆU (AI)" & "AI NHẬN XÉT" THÀNH 1 HÀNG NHỎ DƯỚI KHỐI SỐ */}
      <section className="space-y-2.5">
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => setActiveAiPanel((p) => (p === 'qa' ? 'none' : 'qa'))}
            className={`flex min-h-11 items-center justify-center gap-1.5 whitespace-nowrap rounded-2xl border px-3 text-xs font-extrabold transition ${
              activeAiPanel === 'qa'
                ? 'border-violet-600 bg-violet-600 text-white'
                : 'border-violet-200 bg-violet-50 text-violet-900 active:bg-violet-100'
            }`}
          >
            <Sparkles className="h-4 w-4 shrink-0" />
            Hỏi số liệu (AI)
          </button>
          <button
            type="button"
            disabled={commentaryBusy}
            onClick={() => {
              if (activeAiPanel === 'commentary' && commentary) {
                setActiveAiPanel('none');
                return;
              }
              setActiveAiPanel('commentary');
              if (!commentary && commentAiAvail.available) {
                void handleGenerateStatsCommentary();
              }
            }}
            className={`flex min-h-11 items-center justify-center gap-1.5 whitespace-nowrap rounded-2xl border px-3 text-xs font-extrabold transition disabled:opacity-50 ${
              activeAiPanel === 'commentary'
                ? 'border-amber-500 bg-amber-500 text-white'
                : 'border-amber-200 bg-amber-50 text-amber-900 active:bg-amber-100'
            }`}
          >
            {commentaryBusy ? (
              <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
            ) : (
              <Sparkles className="h-4 w-4 shrink-0" />
            )}
            AI nhận xét
          </button>
        </div>

        {/* Panel Hỏi số liệu (AI) khi bấm mở */}
        {activeAiPanel === 'qa' && (
          <div className="rounded-3xl border border-violet-200 bg-white p-3.5 shadow-xs space-y-2.5">
            {!qaAiAvail.available && (
              <p className="text-xs font-semibold text-slate-500">{qaAiAvail.reason}</p>
            )}
            <div className="flex gap-1.5">
              <button
                type="button"
                disabled={!qaAiAvail.available || qaBusy}
                onClick={() => void handleToggleVoiceMic()}
                className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-white ${
                  recording ? 'bg-rose-600 animate-pulse' : 'bg-violet-600 active:bg-violet-700'
                } disabled:opacity-45`}
                title={recording ? 'Bấm dừng ghi âm' : 'Nói câu hỏi số liệu'}
              >
                {recording ? <MicOff className="h-5 w-5" /> : <Mic className="h-5 w-5" />}
              </button>
              <input
                type="text"
                value={voiceQuestion}
                onChange={(e) => setVoiceQuestion(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void handleAskStatsQuestion();
                }}
                placeholder='VD: "tháng này lãi bao nhiêu", "tháng 11 bán mấy máy"...'
                className="h-11 flex-1 rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm font-semibold"
              />
              <button
                type="button"
                disabled={!qaAiAvail.available || qaBusy || !voiceQuestion.trim()}
                onClick={() => void handleAskStatsQuestion()}
                className="flex h-11 shrink-0 items-center justify-center rounded-xl bg-sky-600 px-3 text-xs font-extrabold text-white disabled:opacity-45"
              >
                {qaBusy ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Search className="h-4 w-4" />
                )}
              </button>
            </div>
            <div className="flex gap-1.5 overflow-x-auto pb-0.5">
              {SAMPLE_STATS_QUESTIONS.map((sq) => (
                <button
                  key={sq}
                  type="button"
                  disabled={!qaAiAvail.available || qaBusy}
                  onClick={() => void handleAskStatsQuestion(sq)}
                  className="min-h-9 shrink-0 whitespace-nowrap rounded-full border border-violet-200 bg-violet-50 px-2.5 text-xs font-bold text-violet-800 disabled:opacity-45"
                >
                  {sq}
                </button>
              ))}
            </div>

            {qaMicError && (
              <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-bold text-amber-900">
                {qaMicError}
              </div>
            )}
            {qaAiError && (
              <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-bold text-rose-800">
                {qaAiError}
              </div>
            )}

            {qaResult && (
              <div
                className={`rounded-2xl border p-3 space-y-1.5 ${
                  qaResult.supported
                    ? 'border-sky-200 bg-sky-50/70'
                    : 'border-amber-200 bg-amber-50'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="text-xs font-bold text-slate-600">{qaResult.headline}</p>
                    <p className="text-lg font-black text-sky-800">{qaResult.primaryValueText}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setQaResult(null)}
                    className="rounded-lg bg-white p-1 text-slate-400"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
                {qaResult.details.map((line, i) => (
                  <p key={i} className="text-sm text-slate-700">
                    {line}
                  </p>
                ))}
                {qaResult.jobs.length > 0 && (
                  <button
                    type="button"
                    onClick={() =>
                      openDrilldown(
                        qaResult.headline,
                        qaResult.jobs,
                        `${qaResult.jobs.length} việc liên quan`
                      )
                    }
                    className="mt-1 inline-flex min-h-11 items-center gap-1 rounded-xl bg-sky-600 px-3 text-xs font-extrabold text-white"
                  >
                    Xem {qaResult.jobs.length} việc tạo nên con số này ›
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {/* Panel AI nhận xét khi bấm mở */}
        {activeAiPanel === 'commentary' && (
          <div className="rounded-3xl border border-amber-200 bg-white p-3.5 shadow-xs space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-extrabold text-slate-900">
                Nhận xét báo cáo ({periodLabel})
              </span>
              <button
                type="button"
                disabled={!commentAiAvail.available || commentaryBusy}
                onClick={() => void handleGenerateStatsCommentary()}
                className="min-h-9 whitespace-nowrap rounded-xl bg-amber-500 px-3 text-xs font-extrabold text-white disabled:opacity-45"
              >
                {commentaryBusy
                  ? 'Đang phân tích...'
                  : commentary
                    ? 'Phân tích lại'
                    : 'Chạy nhận xét'}
              </button>
            </div>
            {!commentAiAvail.available && (
              <p className="text-xs text-slate-500">{commentAiAvail.reason}</p>
            )}
            {commentary && (
              <div className="space-y-2 rounded-2xl bg-amber-50/70 p-3 text-sm text-slate-800">
                <p className="font-bold text-slate-900">{commentary.summary}</p>
                {commentary.highlights.length > 0 && (
                  <ul className="list-disc space-y-0.5 pl-4 text-slate-700">
                    {commentary.highlights.map((h, i) => (
                      <li key={i}>{h}</li>
                    ))}
                  </ul>
                )}
                {commentary.actionItems.length > 0 && (
                  <div className="space-y-1 rounded-xl border border-amber-200 bg-white p-2.5">
                    <p className="text-xs font-extrabold text-amber-900">Việc nên làm tháng tới:</p>
                    {commentary.actionItems.map((a, i) => (
                      <p key={i} className="text-slate-700">
                        • {a}
                      </p>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </section>

      {/* Biểu đồ Doanh thu & Lợi nhuận 12 tháng */}
      <section className="rounded-3xl border border-slate-200 bg-white p-4 shadow-xs space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-extrabold text-slate-900">
              Biểu đồ 12 tháng năm {activeYear}
            </h2>
            <p className="text-[11px] text-slate-500">Chạm từng cột tháng để xem chi tiết</p>
          </div>
          <div className="flex items-center gap-2.5 text-[10px] font-bold">
            <span className="flex items-center gap-1 text-sky-700">
              <span className="h-2.5 w-2.5 rounded-xs bg-sky-500" />
              Doanh thu
            </span>
            <span className="flex items-center gap-1 text-emerald-700">
              <span className="h-2.5 w-2.5 rounded-xs bg-emerald-500" />
              Lợi nhuận
            </span>
          </div>
        </div>

        <div className="grid grid-cols-12 items-end gap-1 pt-2" style={{ height: '164px' }}>
          {series12.map((pt) => {
            const revPct = maxBarValue > 0 ? Math.round((pt.revenue / maxBarValue) * 100) : 0;
            const profPct =
              maxBarValue > 0 ? Math.max(0, Math.round((pt.profit / maxBarValue) * 100)) : 0;
            const isSelected = mode === 'month' && pt.monthKey === selectedMonth;

            return (
              <button
                key={pt.monthKey}
                type="button"
                onClick={() => {
                  setUserPickedPeriod(true);
                  if (mode === 'year' || pt.monthKey === selectedMonth) {
                    openDrilldown(
                      `${formatMonthLabelVN(pt.monthKey)} (${pt.jobCount} việc)`,
                      pt.jobs,
                      `Doanh thu ${formatMoney(pt.revenue)} • Lãi ${formatMoney(pt.profit)}`
                    );
                  } else {
                    setSelectedMonth(pt.monthKey);
                    setSelectedYear(activeYear);
                  }
                }}
                className={`flex h-full flex-col items-center justify-end gap-1 rounded-lg px-0.5 py-1 transition ${
                  isSelected ? 'bg-sky-50 ring-1 ring-sky-400' : 'active:bg-slate-50'
                }`}
                title={`${pt.label}: Thu ${formatMoney(pt.revenue)}, Lãi ${formatMoney(pt.profit)} (${pt.jobCount} việc)`}
              >
                <div className="text-[8px] font-bold text-slate-500 leading-none">
                  {pt.revenue > 0 ? formatCompactMoney(pt.revenue) : ''}
                </div>
                <div className="flex w-full flex-1 items-end justify-center gap-[2px]">
                  <div
                    className="w-1.5 rounded-t-xs bg-sky-500 transition-all"
                    style={{ height: `${pt.revenue > 0 ? Math.max(6, revPct) : 2}%` }}
                  />
                  <div
                    className="w-1.5 rounded-t-xs bg-emerald-500 transition-all"
                    style={{ height: `${pt.profit > 0 ? Math.max(4, profPct) : 0}%` }}
                  />
                </div>
                <span
                  className={`text-[10px] font-extrabold leading-none ${
                    isSelected ? 'text-sky-700' : 'text-slate-500'
                  }`}
                >
                  {pt.label}
                </span>
              </button>
            );
          })}
        </div>
      </section>

      {/* 4. CÁC PHÂN TÍCH THU GỌN — MỖI MỤC 1 DÒNG TÓM TẮT BẤM ĐỂ MỞ */}
      <div className="space-y-2.5">
        {/* Phân tích Bán máy & Dịch vụ */}
        <section className="rounded-3xl border border-slate-200 bg-white p-3.5 shadow-xs">
          <button
            type="button"
            onClick={() =>
              setOpenSection((s) => ({ ...s, machineService: !s.machineService }))
            }
            className="flex min-h-11 w-full items-center justify-between gap-2 text-left"
          >
            <div className="min-w-0">
              <h2 className="text-sm font-extrabold text-slate-900">Bán máy &amp; Dịch vụ</h2>
              <p className="truncate text-xs text-slate-500">
                Bán máy {stats.machineSales.jobCount} (lãi {formatMoney(stats.machineSales.profit)}) ·
                Dịch vụ {stats.serviceOnly.jobCount} (lãi {formatMoney(stats.serviceOnly.profit)})
              </p>
            </div>
            <ChevronDown
              className={`h-5 w-5 shrink-0 text-slate-400 transition-transform ${
                openSection.machineService ? 'rotate-180' : ''
              }`}
            />
          </button>

          {openSection.machineService && (
            <div className="mt-3 grid grid-cols-1 gap-2 border-t border-slate-100 pt-3">
              <button
                type="button"
                onClick={() =>
                  openDrilldown(
                    `Bán máy mới • ${periodLabel}`,
                    stats.machineSales.jobs,
                    `${stats.machineSales.jobCount} máy • Doanh thu ${formatMoney(stats.machineSales.revenue)} • Lãi ${formatMoney(stats.machineSales.profit)}`
                  )
                }
                className="space-y-1.5 rounded-2xl border border-emerald-200 bg-emerald-50/70 p-3 text-left active:bg-emerald-100/70"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="rounded-lg bg-emerald-600 px-2 py-0.5 text-xs font-extrabold text-white">
                    Bán máy ({stats.machineSales.jobCount})
                  </span>
                  <span className="text-sm font-black text-emerald-800">
                    Lãi {formatMoney(stats.machineSales.profit)}
                  </span>
                </div>
                <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs font-semibold text-emerald-950">
                  <span>Thu: {formatMoney(stats.machineSales.revenue)}</span>
                  <span>Vốn: {formatMoney(stats.machineSales.cost)}</span>
                  {stats.machineSales.commission > 0 && (
                    <span>HH: {formatMoney(stats.machineSales.commission)}</span>
                  )}
                </div>
              </button>

              <button
                type="button"
                onClick={() =>
                  openDrilldown(
                    `Dịch vụ thay lõi & sửa chữa • ${periodLabel}`,
                    stats.serviceOnly.jobs,
                    `${stats.serviceOnly.jobCount} việc • Doanh thu ${formatMoney(stats.serviceOnly.revenue)} • Lãi ${formatMoney(stats.serviceOnly.profit)}`
                  )
                }
                className="space-y-1.5 rounded-2xl border border-slate-200 bg-slate-50/70 p-3 text-left active:bg-slate-100"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="rounded-lg bg-sky-100 px-2 py-0.5 text-xs font-extrabold text-sky-900">
                    Thay lõi &amp; Dịch vụ ({stats.serviceOnly.jobCount})
                  </span>
                  <span className="text-sm font-black text-slate-900">
                    Lãi {formatMoney(stats.serviceOnly.profit)}
                  </span>
                </div>
                <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs font-semibold text-slate-600">
                  <span>Thu: {formatMoney(stats.serviceOnly.revenue)}</span>
                  <span>Vốn: {formatMoney(stats.serviceOnly.cost)}</span>
                  {stats.serviceOnly.commission > 0 && (
                    <span>HH: {formatMoney(stats.serviceOnly.commission)}</span>
                  )}
                </div>
              </button>
            </div>
          )}
        </section>

        {/* Phân tích theo Vai trò: Chủ nhà / Khách thuê / Chưa rõ */}
        <section className="rounded-3xl border border-slate-200 bg-white p-3.5 shadow-xs">
          <button
            type="button"
            onClick={() => setOpenSection((s) => ({ ...s, byRole: !s.byRole }))}
            className="flex min-h-11 w-full items-center justify-between gap-2 text-left"
          >
            <div className="min-w-0">
              <h2 className="text-sm font-extrabold text-slate-900">Chủ nhà / Khách thuê</h2>
              <p className="truncate text-xs text-slate-500">
                {stats.byRole
                  .map((r) => `${ROLE_LABELS[r.role]} ${r.jobCount}`)
                  .join(' · ')}
              </p>
            </div>
            <ChevronDown
              className={`h-5 w-5 shrink-0 text-slate-400 transition-transform ${
                openSection.byRole ? 'rotate-180' : ''
              }`}
            />
          </button>

          {openSection.byRole && (
            <div className="mt-3 space-y-2 border-t border-slate-100 pt-3">
              {stats.byRole.map((row) => (
                <div
                  key={row.role}
                  className="space-y-2 rounded-2xl border border-slate-200 bg-slate-50/70 p-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        openDrilldown(
                          `${ROLE_LABELS[row.role]} • ${periodLabel}`,
                          row.jobs,
                          `${row.jobCount} việc • Tổng lãi ${formatMoney(row.totalProfit)}`
                        )
                      }
                      className="flex items-center gap-2 text-left"
                    >
                      <span
                        className={`rounded-lg px-2 py-0.5 text-xs font-extrabold ${
                          row.role === 'chu_nha'
                            ? 'bg-emerald-100 text-emerald-800'
                            : row.role === 'khach_thue'
                              ? 'bg-amber-100 text-amber-900'
                              : 'bg-slate-200 text-slate-700'
                        }`}
                      >
                        {ROLE_LABELS[row.role]}
                      </span>
                      <span className="text-sm font-extrabold text-slate-900 underline decoration-slate-300">
                        {row.jobCount} việc
                      </span>
                    </button>
                    <span className="text-xs font-bold text-slate-600">
                      Thu {formatMoney(row.totalRevenue)}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-2 text-xs">
                    <button
                      type="button"
                      onClick={() =>
                        openDrilldown(
                          `Thay toàn bộ (${ROLE_LABELS[row.role]}) • ${periodLabel}`,
                          row.fullSetJobs,
                          `${row.fullSetCount}/${row.jobCount} việc (${row.fullSetRate}%)`
                        )
                      }
                      className="rounded-xl border border-slate-200/80 bg-white p-2 text-left active:bg-sky-50"
                    >
                      <div className="text-[11px] text-slate-500">Tỷ lệ thay toàn bộ</div>
                      <div className="mt-0.5 font-extrabold text-sky-700">
                        {row.fullSetRate}%{' '}
                        <span className="font-semibold text-slate-500">
                          ({row.fullSetCount} việc)
                        </span>
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() =>
                        openDrilldown(
                          `Lợi nhuận TB (${ROLE_LABELS[row.role]}) • ${periodLabel}`,
                          row.jobs,
                          `Tổng lãi ${formatMoney(row.totalProfit)} / ${row.jobCount} việc`
                        )
                      }
                      className="rounded-xl border border-slate-200/80 bg-white p-2 text-left active:bg-emerald-50"
                    >
                      <div className="text-[11px] text-slate-500">Lợi nhuận TB / việc</div>
                      <div className="mt-0.5 font-extrabold text-emerald-700">
                        {formatMoney(row.avgProfit)}
                      </div>
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Phân tích theo Nguồn khách */}
        <section className="rounded-3xl border border-slate-200 bg-white p-3.5 shadow-xs">
          <button
            type="button"
            onClick={() => setOpenSection((s) => ({ ...s, bySource: !s.bySource }))}
            className="flex min-h-11 w-full items-center justify-between gap-2 text-left"
          >
            <div className="min-w-0">
              <h2 className="text-sm font-extrabold text-slate-900">Nguồn khách</h2>
              <p className="truncate text-xs text-slate-500">
                {stats.bySource.length === 0
                  ? 'Chưa có việc Đã xong trong kỳ'
                  : `${stats.bySource.length} nguồn · Dẫn đầu: ${SOURCE_LABELS[stats.bySource[0].source]} (${stats.bySource[0].sharePercent}%)`}
              </p>
            </div>
            <ChevronDown
              className={`h-5 w-5 shrink-0 text-slate-400 transition-transform ${
                openSection.bySource ? 'rotate-180' : ''
              }`}
            />
          </button>

          {openSection.bySource && (
            <div className="mt-3 space-y-2 border-t border-slate-100 pt-3">
              {stats.bySource.length === 0 ? (
                <div className="rounded-2xl bg-slate-50 p-4 text-center text-xs text-slate-500">
                  Chưa có việc "Đã xong" trong {periodLabel.toLowerCase()}.
                </div>
              ) : (
                stats.bySource.map((row) => (
                  <button
                    key={row.source}
                    type="button"
                    onClick={() =>
                      openDrilldown(
                        `Nguồn: ${SOURCE_LABELS[row.source]} • ${periodLabel}`,
                        row.jobs,
                        `Doanh thu ${formatMoney(row.totalRevenue)} • Lãi ${formatMoney(row.totalProfit)}`
                      )
                    }
                    className="w-full space-y-1.5 rounded-2xl border border-slate-200 bg-slate-50/70 p-3 text-left active:bg-sky-50"
                  >
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-extrabold text-slate-900">
                        {SOURCE_LABELS[row.source]}
                      </span>
                      <span className="shrink-0 font-extrabold text-sky-700">
                        {row.jobCount} việc ({row.sharePercent}%)
                      </span>
                    </div>

                    <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200">
                      <div
                        className="h-full rounded-full bg-sky-500"
                        style={{ width: `${Math.max(4, row.sharePercent)}%` }}
                      />
                    </div>

                    <div className="flex items-center justify-between text-xs text-slate-600">
                      <span>
                        Thu: <strong className="text-slate-800">{formatMoney(row.totalRevenue)}</strong>
                      </span>
                      <span>
                        Lãi:{' '}
                        <strong className="text-emerald-700">{formatMoney(row.totalProfit)}</strong>
                      </span>
                    </div>
                  </button>
                ))
              )}
            </div>
          )}
        </section>

        {/* Hiệu quả từng nhóm đăng bài (Chặng 6D) */}
        {groupPerformance.length > 0 && (
          <section className="rounded-3xl border border-slate-200 bg-white p-3.5 shadow-xs">
            <button
              type="button"
              onClick={() =>
                setOpenSection((s) => ({ ...s, socialGroups: !s.socialGroups }))
              }
              className="flex min-h-11 w-full items-center justify-between gap-2 text-left"
            >
              <div className="min-w-0">
                <h2 className="text-sm font-extrabold text-slate-900">Đăng bài nhóm</h2>
                <p className="truncate text-xs text-slate-500">
                  {groupPerformance.length} nhóm ·{' '}
                  {groupPerformance.reduce((s, g) => s + g.customerCount, 0)} khách · Thu{' '}
                  {formatMoney(groupPerformance.reduce((s, g) => s + g.revenue, 0))}
                </p>
              </div>
              <ChevronDown
                className={`h-5 w-5 shrink-0 text-slate-400 transition-transform ${
                  openSection.socialGroups ? 'rotate-180' : ''
                }`}
              />
            </button>

            {openSection.socialGroups && (
              <div className="mt-3 space-y-2 border-t border-slate-100 pt-3">
                {groupPerformance.map((g) => (
                  <div
                    key={g.groupId}
                    className="flex items-center justify-between gap-2 rounded-2xl border border-slate-200 bg-slate-50/70 px-3 py-2.5 text-xs"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="rounded bg-sky-100 px-1.5 py-0.5 text-[10px] font-extrabold text-sky-800">
                          {SOCIAL_PLATFORM_LABELS[g.platform]}
                        </span>
                        <span className="truncate font-extrabold text-slate-900">
                          {g.groupName}
                        </span>
                      </div>
                      <div className="mt-0.5 text-[11px] text-slate-500">
                        {g.postCount} bài đăng · {g.customerCount} khách
                      </div>
                    </div>
                    <div className="shrink-0 text-right font-extrabold text-emerald-700">
                      {formatMoney(g.revenue)}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}
      </div>

      {/* 5. XUẤT EXCEL / LÊN DRIVE ĐẶT Ở CUỐI TRANG */}
      <div className="flex gap-2 pt-1">
        <button
          type="button"
          disabled={exporting}
          onClick={() => void handleExportPeriod(false)}
          className="flex min-h-11 flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-2xl border border-emerald-300 bg-emerald-50 px-3 text-sm font-extrabold text-emerald-900 active:bg-emerald-100 disabled:opacity-60"
        >
          <FileSpreadsheet className="h-4 w-4 shrink-0 text-emerald-700" />
          {exporting
            ? 'Đang xuất Excel...'
            : mode === 'month'
              ? 'Xuất Excel tháng này'
              : `Xuất Excel năm ${selectedYear}`}
        </button>
        {settings.syncEnabled && (
          <button
            type="button"
            disabled={exporting}
            onClick={() => void handleExportPeriod(true)}
            className="flex min-h-11 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-2xl bg-emerald-600 px-3.5 text-sm font-extrabold text-white active:bg-emerald-700 disabled:opacity-60"
            title="Xuất Excel và tải lên thư mục May Loc Nuoc - Sao luu trên Drive"
          >
            <CloudUpload className="h-4 w-4 shrink-0" />
            Lên Drive
          </button>
        )}
      </div>

      {/* Modal xem danh sách việc tạo nên 1 con số thống kê */}
      {drilldown && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-3 sm:items-center">
          <div className="flex max-h-[86vh] w-full max-w-md flex-col rounded-3xl bg-white shadow-2xl overflow-hidden">
            <div className="flex items-start justify-between gap-2 border-b border-slate-100 p-4">
              <div className="min-w-0">
                <h3 className="text-base font-extrabold text-slate-900">{drilldown.title}</h3>
                {drilldown.subtitle && (
                  <p className="mt-0.5 text-xs text-slate-500">{drilldown.subtitle}</p>
                )}
              </div>
              <button
                type="button"
                onClick={() => setDrilldown(null)}
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-slate-100 text-slate-600"
                aria-label="Đóng"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Tóm tắt nhanh của danh sách đang xem */}
            {drilldown.jobs.length > 0 && (
              <div className="grid grid-cols-3 gap-2 border-b border-slate-100 bg-slate-50 px-4 py-2.5 text-center text-xs">
                <div>
                  <div className="text-[10px] text-slate-500">Tổng thu</div>
                  <div className="font-extrabold text-slate-900">
                    {formatMoney(drilldown.jobs.reduce((s, j) => s + (j.collectedAmount || 0), 0))}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] text-slate-500">Vốn + HH</div>
                  <div className="font-extrabold text-amber-700">
                    {formatMoney(
                      drilldown.jobs.reduce(
                        (s, j) => s + (j.totalCost || 0) + (j.commissionAmount || 0),
                        0
                      )
                    )}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] text-slate-500">Tổng lãi</div>
                  <div className="font-extrabold text-emerald-700">
                    {formatMoney(drilldown.jobs.reduce((s, j) => s + (j.profit || 0), 0))}
                  </div>
                </div>
              </div>
            )}

            <div className="flex-1 overflow-y-auto p-3 space-y-2">
              {drilldown.jobs.length === 0 ? (
                <div className="py-8 text-center text-sm text-slate-500">
                  Không có công việc nào trong mục này.
                </div>
              ) : (
                drilldown.jobs.map((job) => {
                  const apt = aptById.get(job.apartmentId);
                  const ct = contactById.get(job.contactId);
                  const aptLabel =
                    apt?.normalizedUnitCode ||
                    apt?.unitCode ||
                    apt?.detailAddress ||
                    apt?.project ||
                    'Căn hộ';

                  return (
                    <button
                      key={job.id}
                      type="button"
                      onClick={() => {
                        setDrilldown(null);
                        onOpenQuickJob({ jobId: job.id });
                      }}
                      className="w-full rounded-2xl border border-slate-200 bg-white p-3 text-left active:bg-sky-50 space-y-1"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-1.5">
                          <span className="rounded-lg bg-sky-100 px-2 py-0.5 text-xs font-extrabold text-sky-900">
                            {aptLabel}
                          </span>
                          <span className="truncate text-xs font-bold text-slate-800">
                            {ct?.name || 'Khách'}
                          </span>
                        </div>
                        <span className="shrink-0 text-[11px] font-semibold text-slate-500">
                          {formatDateVN(getJobStatsDate(job))}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <span className="text-slate-600">
                          Thu: <strong className="text-slate-900">{formatMoney(job.collectedAmount)}</strong>
                          {job.commissionAmount > 0
                            ? ` • HH ${formatMoney(job.commissionAmount)}`
                            : ''}
                        </span>
                        <span className="font-extrabold text-emerald-700">
                          Lãi {formatMoney(job.profit)}
                        </span>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}
      </>
      )}
    </div>
  );
}
