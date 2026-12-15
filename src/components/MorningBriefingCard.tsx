import { useEffect, useMemo, useState } from 'react';
import {
  Boxes,
  ChevronRight,
  Coins,
  Droplets,
  Loader2,
  Megaphone,
  MessageCircle,
  Sparkles,
  Wallet,
  Wrench,
} from 'lucide-react';
import type { AppSettings } from '../types/models';
import { formatMoney } from '../utils/format';
import type { MorningBriefingData } from '../utils/morningBriefingEngine';
import { useSyncEngineState } from '../utils/syncStore';
import { buildTodaySummaryTiles, type TodaySummaryTile } from '../utils/todayQueueEngine';

interface MorningBriefingCardProps {
  briefing: MorningBriefingData;
  settings: AppSettings;
  socialPendingGroupsCount: number;
  socialEnabledGroupsCount: number;
  onOpenCareList: () => void;
  onOpenInquiries?: () => void;
  onOpenReceivables: () => void;
  onOpenReferrers?: () => void;
  onOpenInventory: () => void;
  onOpenInventoryAudit?: () => void;
  onOpenSocialGroups?: () => void;
  onScrollToDue: () => void;
  onNotify: (msg: string) => void;
}

const TILE_ICON: Record<TodaySummaryTile['key'], typeof Wrench> = {
  due: Wrench,
  unpaid: Wallet,
  inventory: Boxes,
  machine_alert: Droplets,
  inquiries: MessageCircle,
  social: Megaphone,
};

function getTileClasses(tone: TodaySummaryTile['tone']): {
  card: string;
  count: string;
  icon: string;
  sub: string;
} {
  switch (tone) {
    case 'danger':
      return {
        card: 'border-rose-200 bg-rose-50/80 active:bg-rose-100',
        count: 'text-rose-700',
        icon: 'text-rose-600',
        sub: 'text-rose-700/90',
      };
    case 'warning':
      return {
        card: 'border-amber-200 bg-amber-50/80 active:bg-amber-100',
        count: 'text-amber-800',
        icon: 'text-amber-600',
        sub: 'text-amber-800/90',
      };
    case 'success':
      return {
        card: 'border-emerald-200/80 bg-emerald-50/50 active:bg-emerald-100',
        count: 'text-emerald-700',
        icon: 'text-emerald-600',
        sub: 'text-emerald-700/90',
      };
    case 'action':
      return {
        card: 'border-sky-200 bg-sky-50/80 active:bg-sky-100',
        count: 'text-sky-700',
        icon: 'text-sky-600',
        sub: 'text-sky-700/90',
      };
    default:
      return {
        card: 'border-slate-200 bg-white active:bg-slate-50',
        count: 'text-slate-800',
        icon: 'text-slate-500',
        sub: 'text-slate-500',
      };
  }
}

export function MorningBriefingCard({
  briefing,
  settings,
  socialPendingGroupsCount,
  socialEnabledGroupsCount,
  onOpenCareList,
  onOpenInquiries,
  onOpenReceivables,
  onOpenReferrers,
  onOpenInventory,
  onOpenInventoryAudit,
  onOpenSocialGroups,
  onScrollToDue,
  onNotify,
}: MorningBriefingCardProps) {
  const [aiText, setAiText] = useState<string>(briefing.existingAiRun?.resultText || '');
  const [aiExpanded, setAiExpanded] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const syncState = useSyncEngineState();

  useEffect(() => {
    if (briefing.existingAiRun?.resultText) {
      setAiText(briefing.existingAiRun.resultText);
    }
  }, [briefing.existingAiRun?.resultText]);

  const tiles = useMemo(
    () =>
      buildTodaySummaryTiles({
        briefing,
        socialPendingGroupsCount,
        socialEnabledGroupsCount,
      }),
    [briefing, socialPendingGroupsCount, socialEnabledGroupsCount]
  );

  const aiAvail = (() => {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return { available: false, reason: 'Đang mất mạng — AI cần Internet' };
    }
    if (!settings?.apiKey?.trim()) {
      return { available: false, reason: 'Chưa cài khóa API Gemini' };
    }
    if (settings.aiFeatures?.morning_briefing === false) {
      return { available: false, reason: 'Đang tắt trong Trợ lý AI' };
    }
    return { available: true };
  })();
  const syncDone =
    !syncState.enabled || (syncState.status === 'synced' && Boolean(syncState.lastSyncedAt));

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

  function handleTileClick(key: TodaySummaryTile['key']) {
    switch (key) {
      case 'due':
        if (briefing.dueCoreMachinesCount > 0) {
          onScrollToDue();
        } else {
          onOpenCareList();
        }
        return;
      case 'unpaid':
        onOpenReceivables();
        return;
      case 'inventory':
        if (briefing.lowStockCount === 0 && briefing.auditReminder.show && onOpenInventoryAudit) {
          onOpenInventoryAudit();
        } else {
          onOpenInventory();
        }
        return;
      case 'machine_alert':
        onOpenCareList();
        return;
      case 'inquiries':
        (onOpenInquiries ?? onOpenCareList)();
        return;
      case 'social':
        if (onOpenSocialGroups) onOpenSocialGroups();
        return;
    }
  }

  return (
    <section className="space-y-2.5">
      {/* Lưới 6 ô tóm tắt bấm được — lấy số từ đúng các engine hiện có */}
      <div className="grid grid-cols-3 gap-2">
        {tiles.map((tile) => {
          const Icon = TILE_ICON[tile.key];
          const cls = getTileClasses(tile.tone);
          return (
            <button
              key={tile.key}
              type="button"
              onClick={() => handleTileClick(tile.key)}
              className={`flex min-h-[82px] flex-col justify-between rounded-2xl border p-2.5 text-left shadow-xs transition active:scale-[0.98] ${cls.card}`}
            >
              <div className="flex items-center justify-between gap-1">
                <span className="truncate whitespace-nowrap text-xs font-bold text-slate-700">
                  {tile.label}
                </span>
                <Icon className={`h-4 w-4 shrink-0 ${cls.icon}`} />
              </div>
              <div className={`text-xl font-black leading-none ${cls.count}`}>{tile.count}</div>
              <div className={`truncate whitespace-nowrap text-[11px] font-semibold ${cls.sub}`}>
                {tile.subLabel}
              </div>
            </button>
          );
        })}
      </div>

      {/* 1 dòng nhỏ Hoa hồng còn nợ — CHỈ hiện khi còn nợ > 0 (dùng đúng số từ MorningBriefingData) */}
      {briefing.unpaidCommissionAmount > 0 && onOpenReferrers && (
        <button
          type="button"
          onClick={onOpenReferrers}
          className="flex min-h-11 w-full items-center justify-between gap-2 rounded-2xl border border-rose-200 bg-rose-50/80 px-3.5 text-left text-sm font-bold text-rose-800 active:bg-rose-100"
        >
          <span className="flex min-w-0 items-center gap-2">
            <Coins className="h-4 w-4 shrink-0 text-rose-600" />
            <span className="truncate">
              Hoa hồng còn nợ: {formatMoney(briefing.unpaidCommissionAmount)} ·{' '}
              {briefing.unpaidCommissionReferrersCount} người
            </span>
          </span>
          <ChevronRight className="h-4 w-4 shrink-0 text-rose-500" />
        </button>
      )}

      {/* Câu AI "Ưu tiên hôm nay" gọn 1 dòng */}
      {aiText ? (
        <button
          type="button"
          onClick={() => setAiExpanded((v) => !v)}
          className="flex min-h-11 w-full items-center gap-2 rounded-2xl border border-violet-200 bg-violet-50/80 px-3 py-2 text-left text-sm text-violet-950 active:bg-violet-100"
        >
          <Sparkles className="h-4 w-4 shrink-0 text-violet-600" />
          <span className={aiExpanded ? 'leading-snug' : 'truncate'}>
            <strong className="font-extrabold">Ưu tiên hôm nay: </strong>
            {aiText}
          </span>
        </button>
      ) : (
        <button
          type="button"
          disabled={!aiAvail.available || aiBusy}
          onClick={() => void handleGeneratePriority()}
          title={aiAvail.reason}
          className="flex min-h-11 w-full items-center justify-center gap-1.5 rounded-2xl border border-violet-200 bg-violet-50/70 px-3 text-sm font-bold text-violet-800 active:bg-violet-100 disabled:opacity-55"
        >
          {aiBusy ? (
            <>
              <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
              <span className="truncate whitespace-nowrap">Đang tóm tắt ưu tiên hôm nay...</span>
            </>
          ) : (
            <>
              <Sparkles className="h-4 w-4 shrink-0" />
              <span className="truncate whitespace-nowrap">
                {aiAvail.available
                  ? 'Ưu tiên hôm nay (AI)'
                  : `Ưu tiên hôm nay (${aiAvail.reason || 'chưa sẵn sàng'})`}
              </span>
            </>
          )}
        </button>
      )}
    </section>
  );
}
