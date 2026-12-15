import { useEffect, useState } from 'react';
import {
  Backpack,
  Boxes,
  CalendarDays,
  ChevronDown,
  ClipboardCheck,
  Coins,
  Droplets,
  Loader2,
  PhoneCall,
  Sparkles,
  Sun,
  TrendingUp,
  Wallet,
  Wrench,
} from 'lucide-react';
import type { AppSettings } from '../types/models';
import { formatDateVN, formatMoney } from '../utils/format';
import type { MorningBriefingData } from '../utils/morningBriefingEngine';
import { useSyncEngineState } from '../utils/syncStore';

interface MorningBriefingCardProps {
  briefing: MorningBriefingData;
  settings: AppSettings;
  onOpenSchedule: () => void;
  onOpenPackingList: () => void;
  onOpenCareList: () => void;
  onOpenInquiries?: () => void;
  onOpenReceivables: () => void;
  onOpenInventory: () => void;
  onOpenInventoryAudit?: () => void;
  onSnoozeAuditReminder?: () => void;
  onOpenReferrers: () => void;
  onOpenStats: () => void;
  onScrollToDue: () => void;
  onNotify: (msg: string) => void;
}

export function MorningBriefingCard({
  briefing,
  settings,
  onOpenSchedule,
  onOpenPackingList,
  onOpenCareList,
  onOpenInquiries,
  onOpenReceivables,
  onOpenInventory,
  onOpenInventoryAudit,
  onSnoozeAuditReminder,
  onOpenReferrers,
  onOpenStats,
  onScrollToDue,
  onNotify,
}: MorningBriefingCardProps) {
  const [expanded, setExpanded] = useState(true);
  const [aiText, setAiText] = useState<string>(briefing.existingAiRun?.resultText || '');
  const [aiBusy, setAiBusy] = useState(false);
  const syncState = useSyncEngineState();

  useEffect(() => {
    if (briefing.existingAiRun?.resultText) {
      setAiText(briefing.existingAiRun.resultText);
    }
  }, [briefing.existingAiRun?.resultText]);

  const aiAvail = (() => {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return { available: false, reason: 'Đang mất mạng — AI cần Internet' };
    }
    if (!settings?.apiKey?.trim()) {
      return { available: false, reason: 'Chưa nhập khóa API Gemini (vào Thêm → Trợ lý AI)' };
    }
    if (settings.aiFeatures?.morning_briefing === false) {
      return { available: false, reason: 'Tính năng AI này đang tắt trong Cài đặt AI' };
    }
    return { available: true };
  })();
  const syncDone = !syncState.enabled || (syncState.status === 'synced' && Boolean(syncState.lastSyncedAt));

  async function handleGeneratePriority() {
    if (!aiAvail.available || aiBusy) return;
    setAiBusy(true);
    try {
      const { runMorningBriefingPriorityAI } = await import('../ai/aiActions');
      const res = await runMorningBriefingPriorityAI({
        briefing,
        syncCompletedAfterOpen: syncDone,
      });
      if (res.text) {
        setAiText(res.text);
      } else if (res.skippedReason) {
        onNotify(res.skippedReason);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Không lấy được gợi ý ưu tiên sáng nay.');
    } finally {
      setAiBusy(false);
    }
  }

  return (
    <section className="rounded-3xl border border-amber-200 bg-gradient-to-br from-amber-50 via-white to-sky-50 p-3.5 shadow-xs space-y-2.5">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="flex w-full items-center justify-between text-left"
      >
        <div className="flex items-center gap-2">
          <span className="flex h-9 w-9 items-center justify-center rounded-2xl bg-amber-500 text-white shadow-xs">
            <Sun className="h-5 w-5" />
          </span>
          <div>
            <h2 className="text-sm font-extrabold text-slate-900">
              Bản tin sáng • {formatDateVN(briefing.todayISO)}
            </h2>
            <p className="text-[11px] text-slate-500">
              {briefing.scheduledTodayCount} lịch hẹn • {briefing.unpaidCount} chưa thu •{' '}
              {briefing.dueCoreMachinesCount} đến hạn lõi
            </p>
          </div>
        </div>
        <ChevronDown
          className={`h-5 w-5 text-slate-400 transition-transform ${expanded ? 'rotate-180' : ''}`}
        />
      </button>

      {expanded && (
        <div className="space-y-2.5 pt-1">
          {/* Câu "Ưu tiên hôm nay" từ AI (tối đa 1 lần/ngày cho cả 2 máy) */}
          {aiText ? (
            <div className="flex items-start gap-2 rounded-2xl border border-violet-200 bg-violet-50/80 px-3 py-2 text-xs text-violet-950">
              <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-violet-600" />
              <div>
                <span className="font-extrabold">Ưu tiên hôm nay (AI): </span>
                <span>{aiText}</span>
              </div>
            </div>
          ) : (
            <button
              type="button"
              disabled={!aiAvail.available || aiBusy}
              onClick={() => void handleGeneratePriority()}
              title={aiAvail.reason}
              className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-violet-200 bg-violet-50/70 py-2 text-[11px] font-extrabold text-violet-800 active:bg-violet-100 disabled:opacity-50"
            >
              {aiBusy ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  AI đang tóm tắt ưu tiên hôm nay...
                </>
              ) : (
                <>
                  <Sparkles className="h-3.5 w-3.5" />
                  {aiAvail.available
                    ? 'Xem 1–2 câu "Ưu tiên hôm nay" (AI • 1 lần/ngày)'
                    : `AI ưu tiên hôm nay (${aiAvail.reason || 'chưa sẵn sàng'})`}
                </>
              )}
            </button>
          )}

          {/* Các dòng số liệu bấm mở đúng màn liên quan (100% offline) */}
          <div className="grid grid-cols-1 gap-1.5 text-xs">
            <button
              type="button"
              onClick={onOpenSchedule}
              className="flex items-center justify-between rounded-xl bg-white px-3 py-2 border border-slate-200/80 active:bg-sky-50"
            >
              <span className="flex items-center gap-2 font-semibold text-slate-700">
                <CalendarDays className="h-4 w-4 text-sky-600" />
                Lịch hẹn hôm nay
              </span>
              <span className="font-extrabold text-sky-700">{briefing.scheduledTodayCount} việc</span>
            </button>

            <button
              type="button"
              onClick={onOpenPackingList}
              className="flex items-center justify-between rounded-xl bg-white px-3 py-2 border border-slate-200/80 active:bg-emerald-50"
            >
              <span className="flex items-center gap-2 font-semibold text-slate-700">
                <Backpack className="h-4 w-4 text-emerald-600" />
                Đồ cần mang hôm nay
              </span>
              <span
                className={`font-extrabold ${
                  briefing.packingShortageCount > 0 ? 'text-rose-600' : 'text-emerald-700'
                }`}
              >
                {briefing.packingItemsCount} món
                {briefing.packingShortageCount > 0 ? ` (Thiếu ${briefing.packingShortageCount})` : ''}
              </span>
            </button>

            <button
              type="button"
              onClick={onOpenInquiries ?? onOpenCareList}
              className="flex items-center justify-between rounded-xl bg-white px-3 py-2 border border-slate-200/80 active:bg-amber-50"
            >
              <span className="flex items-center gap-2 font-semibold text-slate-700">
                <PhoneCall className="h-4 w-4 text-amber-600" />
                Khách hỏi giá đến hạn nhắc
              </span>
              <span className="font-extrabold text-amber-800">{briefing.needCallbackCount} khách</span>
            </button>

            <button
              type="button"
              onClick={onScrollToDue}
              className="flex items-center justify-between rounded-xl bg-white px-3 py-2 border border-slate-200/80 active:bg-rose-50"
            >
              <span className="flex items-center gap-2 font-semibold text-slate-700">
                <Wrench className="h-4 w-4 text-rose-600" />
                Đến hạn / quá hạn thay lõi
              </span>
              <span className="font-extrabold text-rose-700">
                {briefing.dueCoreMachinesCount} máy ({briefing.overdueMachinesCount} quá hạn)
              </span>
            </button>

            <button
              type="button"
              onClick={onOpenReceivables}
              className="flex items-center justify-between rounded-xl bg-white px-3 py-2 border border-slate-200/80 active:bg-rose-50"
            >
              <span className="flex items-center gap-2 font-semibold text-slate-700">
                <Wallet className="h-4 w-4 text-rose-600" />
                Tiền khách chưa thu
              </span>
              <span
                className={`font-extrabold ${
                  briefing.unpaidAmount > 0 ? 'text-rose-600' : 'text-emerald-700'
                }`}
              >
                {formatMoney(briefing.unpaidAmount)} ({briefing.unpaidCount})
              </span>
            </button>

            {briefing.roCheckCount > 0 && (
              <button
                type="button"
                onClick={onOpenCareList}
                className="flex items-center justify-between rounded-xl bg-cyan-50 px-3 py-2 border border-cyan-200 active:bg-cyan-100"
              >
                <span className="flex items-center gap-2 font-bold text-cyan-900">
                  <Droplets className="h-4 w-4 text-cyan-600" />
                  Nước sau lõi RO cần kiểm tra màng
                </span>
                <span className="font-extrabold text-cyan-800">{briefing.roCheckCount} máy</span>
              </button>
            )}

            {briefing.functionalLowCount > 0 && (
              <button
                type="button"
                onClick={onOpenCareList}
                className="flex items-center justify-between rounded-xl bg-amber-50 px-3 py-2 border border-amber-200 active:bg-amber-100"
              >
                <span className="flex items-center gap-2 font-bold text-amber-900">
                  <Droplets className="h-4 w-4 text-amber-600" />
                  Lõi chức năng (khoáng) có thể đã hết
                </span>
                <span className="font-extrabold text-amber-800">
                  {briefing.functionalLowCount} máy
                </span>
              </button>
            )}

            {briefing.auditReminder?.show && (
              <div className="rounded-xl border border-violet-300 bg-violet-50 px-3 py-2 space-y-1.5">
                <div className="flex items-start justify-between gap-2">
                  <span className="flex items-start gap-2 font-extrabold text-violet-950">
                    <ClipboardCheck className="mt-0.5 h-4 w-4 shrink-0 text-violet-600" />
                    <span>{briefing.auditReminder.title}</span>
                  </span>
                </div>
                <div className="flex items-center gap-1.5 pl-6">
                  <button
                    type="button"
                    onClick={onOpenInventoryAudit ?? onOpenInventory}
                    className="rounded-lg bg-violet-600 px-2.5 py-1 text-[11px] font-extrabold text-white active:bg-violet-700"
                  >
                    Kiểm kho ngay
                  </button>
                  {onSnoozeAuditReminder && (
                    <button
                      type="button"
                      onClick={onSnoozeAuditReminder}
                      className="rounded-lg border border-violet-200 bg-white px-2.5 py-1 text-[11px] font-bold text-violet-800 active:bg-violet-100"
                    >
                      Hoãn 1 ngày
                    </button>
                  )}
                </div>
              </div>
            )}

            <button
              type="button"
              onClick={onOpenInventory}
              className="flex items-center justify-between rounded-xl bg-white px-3 py-2 border border-slate-200/80 active:bg-amber-50"
            >
              <span className="flex items-center gap-2 font-semibold text-slate-700">
                <Boxes className="h-4 w-4 text-amber-600" />
                Vật tư sắp hết / hết hàng
              </span>
              <span
                className={`font-extrabold ${
                  briefing.lowStockCount > 0 ? 'text-amber-700' : 'text-emerald-700'
                }`}
              >
                {briefing.lowStockCount} loại
              </span>
            </button>

            <button
              type="button"
              onClick={onOpenStats}
              className="flex items-center justify-between rounded-xl bg-white px-3 py-2 border border-slate-200/80 active:bg-emerald-50"
            >
              <span className="flex items-center gap-2 font-semibold text-slate-700">
                <TrendingUp className="h-4 w-4 text-emerald-600" />
                Hôm qua ({briefing.yesterdayJobsCount} việc)
              </span>
              <span className="font-extrabold text-emerald-700">
                Thu {formatMoney(briefing.yesterdayRevenue)} • Lãi {formatMoney(briefing.yesterdayProfit)}
              </span>
            </button>

            <button
              type="button"
              onClick={onOpenReferrers}
              className="flex items-center justify-between rounded-xl bg-white px-3 py-2 border border-slate-200/80 active:bg-indigo-50"
            >
              <span className="flex items-center gap-2 font-semibold text-slate-700">
                <Coins className="h-4 w-4 text-indigo-600" />
                Hoa hồng còn nợ
              </span>
              <span
                className={`font-extrabold ${
                  briefing.unpaidCommissionAmount > 0 ? 'text-indigo-700' : 'text-emerald-700'
                }`}
              >
                {formatMoney(briefing.unpaidCommissionAmount)}
              </span>
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
