import { useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  AlertTriangle,
  CheckCircle2,
  HeartHandshake,
  Loader2,
  MessageCircle,
  Play,
  SkipForward,
  Sparkles,
  X,
} from 'lucide-react';
import { db, notifyLocalDataMutated } from '../db/database';
import { DEFAULT_SETTINGS } from '../data/defaultCatalog';
import { getAiAvailability, runCareMessageComposerAI } from '../ai/aiActions';
import { trySendWithinLimit } from '../utils/batchLimitDb';
import {
  computeDailyBatchSendStatus,
  getTodayDateISOVN,
} from '../utils/batchLimitEngine';
import {
  buildCareList,
  CARE_CATEGORY_LABELS,
  type CareItemCategory,
  type CareQueueItem,
} from '../utils/careListEngine';
import { ROLE_LABELS, todayISO } from '../utils/format';
import {
  copyKeywordAndOpenZalo,
  copyToClipboard,
  openZaloChatWithPhone,
} from '../utils/messaging';
import { markInquiryRemindedInDb, markInquiryRepliedInDb } from '../utils/inquiryActions';
import { markReminderSent } from '../utils/reminderActions';
import { getLocalDeviceId } from '../utils/uuid';
import { normalizePhoneVN } from '../utils/zalo';
import { MessageSheet } from './MessageSheet';

interface CareCenterModalProps {
  onClose: () => void;
  onNotify: (msg: string) => void;
}

export function CareCenterModal({ onClose, onNotify }: CareCenterModalProps) {
  const apartments = useLiveQuery(() => db.apartments.filter((x) => !x.deleted).toArray(), []) ?? [];
  const machines = useLiveQuery(() => db.machines.filter((x) => !x.deleted).toArray(), []) ?? [];
  const contacts = useLiveQuery(() => db.contacts.filter((x) => !x.deleted).toArray(), []) ?? [];
  const jobs = useLiveQuery(() => db.jobs.filter((x) => !x.deleted).toArray(), []) ?? [];
  const inquiries = useLiveQuery(() => db.inquiries.filter((x) => !x.deleted).toArray(), []) ?? [];
  const machineProducts =
    useLiveQuery(() => db.machineProducts.filter((x) => !x.deleted).toArray(), []) ?? [];
  const reminderCycles =
    useLiveQuery(() => db.reminderCycles.filter((x) => !x.deleted).toArray(), []) ?? [];
  const templates = useLiveQuery(() => db.templates.filter((x) => !x.deleted).toArray(), []) ?? [];
  const packages = useLiveQuery(() => db.packages.filter((x) => !x.deleted).toArray(), []) ?? [];
  const materials = useLiveQuery(() => db.materials.filter((x) => !x.deleted).toArray(), []) ?? [];
  const settings = useLiveQuery(() => db.settings.get('main'), []) ?? DEFAULT_SETTINGS;
  const todayDateVN = getTodayDateISOVN();
  const batchCountsToday =
    useLiveQuery(
      () => db.dailyBatchSendCounts.where('dateISO').equals(todayDateVN).toArray(),
      [todayDateVN]
    ) ?? [];
  const batchLimitStatus = computeDailyBatchSendStatus({
    counts: batchCountsToday,
    dateISO: todayDateVN,
    limit: settings.dailyBatchMessageLimit,
  });

  const today = todayISO();
  const careItems = useMemo(
    () =>
      buildCareList({
        todayISO: today,
        apartments,
        machines,
        contacts,
        jobs,
        inquiries,
        machineProducts,
        reminderCycles,
        templates,
        packages,
        materials,
        settings,
      }),
    [
      today,
      apartments,
      machines,
      contacts,
      jobs,
      inquiries,
      machineProducts,
      reminderCycles,
      templates,
      packages,
      materials,
      settings,
    ]
  );

  const [catFilter, setCatFilter] = useState<'all' | CareItemCategory>('all');
  const [customMessages, setCustomMessages] = useState<Record<string, string>>({});
  const [aiBusyId, setAiBusyId] = useState<string | null>(null);
  const [activeSheet, setActiveSheet] = useState<{ item: CareQueueItem; message: string } | null>(null);

  // Chế độ Soạn & gửi hàng loạt (lần lượt từng khách)
  const [batchQueue, setBatchQueue] = useState<CareQueueItem[] | null>(null);
  const [batchIdx, setBatchIdx] = useState(0);
  const [batchSentCount, setBatchSentCount] = useState(0);
  const countedBatchItemIdRef = useRef<string | null>(null);

  const aiAvail = getAiAvailability(settings, 'care_message_composer');
  const thankYouEnabled = settings.thankYouFollowUpEnabled !== false;

  const filteredItems = useMemo(
    () => (catFilter === 'all' ? careItems : careItems.filter((i) => i.category === catFilter)),
    [careItems, catFilter]
  );

  async function toggleThankYouSetting() {
    await db.settings.put({
      ...DEFAULT_SETTINGS,
      ...settings,
      id: 'main',
      thankYouFollowUpEnabled: !thankYouEnabled,
      sharedSettingsUpdatedAt: new Date().toISOString(),
      sharedSettingsDeviceId: getLocalDeviceId(),
    });
    notifyLocalDataMutated('settings');
    onNotify(
      !thankYouEnabled
        ? 'Đã BẬT gợi ý tin cảm ơn sau làm 1–2 ngày.'
        : 'Đã TẮT gợi ý tin cảm ơn sau làm.'
    );
  }

  async function handleAiComposeForItem(item: CareQueueItem) {
    if (!aiAvail.available) {
      onNotify(aiAvail.reason || 'Chưa cấu hình AI.');
      return;
    }
    setAiBusyId(item.id);
    try {
      const msg = await runCareMessageComposerAI({
        careContext: item.aiContextSummary,
        defaultDraft: customMessages[item.id] || item.defaultMessage,
        roleLabel: ROLE_LABELS[item.effectiveRole],
      });
      setCustomMessages((prev) => ({ ...prev, [item.id]: msg }));
      onNotify(`AI đã soạn xong tin riêng cho ${item.contact?.name || 'khách'}!`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Không gọi được AI soạn tin.');
    } finally {
      setAiBusyId(null);
    }
  }

  async function markItemDone(item: CareQueueItem, options?: { fromBatch?: boolean }) {
    if (item.category === 'cam_on_sau_lam' && item.job) {
      await db.jobs.update(item.job.id, { thankYouSentAt: new Date().toISOString() });
      onNotify('Đã ghi nhận gửi tin cảm ơn!');
    } else if (item.category === 'hoi_gia_chua_mua' && item.inquiry) {
      const res = await markInquiryRemindedInDb(item.inquiry.id, {
        recordBatch: !options?.fromBatch,
      });
      const stepNum = res.updated?.remindCount ?? (item.inquiry.remindCount + 1);
      onNotify(`Đã ghi nhận nhắc khách hỏi giá lần ${stepNum}/2!`);
    } else if (item.dueItem) {
      await markReminderSent(item.dueItem, today);
      onNotify('Đã ghi nhận đã nhắc (tôn trọng giới hạn tối đa 2 lần/đợt)!');
    }
  }

  const batchCurrent = batchQueue ? batchQueue[batchIdx] : undefined;

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-slate-100">
      <div className="flex items-center justify-between border-b border-slate-200 bg-white px-4 py-3 shadow-xs">
        <div className="flex items-center gap-2">
          <HeartHandshake className="h-5 w-5 text-rose-600" />
          <div>
            <h2 className="text-base font-extrabold text-slate-900">
              Nhắc chăm sóc lại ({careItems.length})
            </h2>
            <p className="text-[11px] text-slate-500">
              Tự lập danh sách • Hôm nay đã gửi hàng loạt: {batchLimitStatus.usedToday}/{batchLimitStatus.limit} tin (2 máy)
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded-xl bg-slate-100 p-2 text-slate-600"
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      {/* Thanh bật/tắt Tin cảm ơn & nút Gửi hàng loạt */}
      <div className="border-b border-slate-200 bg-white px-4 py-2.5 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => void toggleThankYouSetting()}
            className={`rounded-xl border px-3 py-1.5 text-[11px] font-extrabold ${
              thankYouEnabled
                ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                : 'border-slate-300 bg-slate-100 text-slate-500'
            }`}
          >
            Tin cảm ơn sau 1–2 ngày: {thankYouEnabled ? 'ĐANG BẬT' : 'ĐÃ TẮT'}
          </button>

          {filteredItems.length > 0 && !batchQueue && (
            <button
              type="button"
              disabled={batchLimitStatus.isLimitReached}
              onClick={() => {
                if (batchLimitStatus.isLimitReached) {
                  onNotify(
                    `Đã hết hạn mức ${batchLimitStatus.limit} tin hàng loạt hôm nay (cả 2 máy).`
                  );
                  return;
                }
                setBatchQueue([...filteredItems]);
                setBatchIdx(0);
                setBatchSentCount(0);
              }}
              className="flex items-center gap-1 rounded-xl bg-sky-600 px-3 py-1.5 text-[11px] font-extrabold text-white active:bg-sky-700 disabled:opacity-45"
            >
              <Play className="h-3.5 w-3.5" />
              {batchLimitStatus.isLimitReached
                ? `Hết hạn mức (${batchLimitStatus.usedToday}/${batchLimitStatus.limit})`
                : `Gửi hàng loạt (${filteredItems.length})`}
            </button>
          )}
        </div>

        {/* Chip lọc nhóm chăm sóc */}
        {!batchQueue && (
          <div className="flex gap-1.5 overflow-x-auto pb-0.5">
            <button
              type="button"
              onClick={() => setCatFilter('all')}
              className={`shrink-0 rounded-full px-3 py-1 text-[11px] font-bold ${
                catFilter === 'all' ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-600'
              }`}
            >
              Tất cả ({careItems.length})
            </button>
            {(Object.keys(CARE_CATEGORY_LABELS) as CareItemCategory[]).map((k) => {
              const count = careItems.filter((i) => i.category === k).length;
              if (count === 0) return null;
              return (
                <button
                  key={k}
                  type="button"
                  onClick={() => setCatFilter(k)}
                  className={`shrink-0 rounded-full px-3 py-1 text-[11px] font-bold ${
                    catFilter === k ? 'bg-sky-600 text-white' : 'bg-slate-100 text-slate-600'
                  }`}
                >
                  {CARE_CATEGORY_LABELS[k]} ({count})
                </button>
              );
            })}
          </div>
        )}
      </div>

      <div className="flex-1 overflow-y-auto px-4 py-3 space-y-2.5">
        {/* Chế độ gửi hàng loạt lần lượt từng khách */}
        {batchQueue ? (
          batchCurrent &&
          batchLimitStatus.isLimitReached &&
          countedBatchItemIdRef.current !== batchCurrent.id ? (
            <div className="rounded-3xl border-2 border-amber-400 bg-amber-50 p-5 text-center space-y-3">
              <AlertTriangle className="mx-auto h-9 w-9 text-amber-600" />
              <p className="text-base font-extrabold text-amber-950">
                Đã đạt giới hạn {batchLimitStatus.limit} tin hàng loạt hôm nay (cả 2 máy)
              </p>
              <p className="text-xs text-amber-900">
                App tự dừng gửi hàng loạt để tránh Zalo hạn chế tài khoản. Anh có thể điều chỉnh giới hạn trong Cài đặt.
              </p>
              <button
                type="button"
                onClick={() => setBatchQueue(null)}
                className="rounded-xl bg-amber-600 px-5 py-2.5 text-xs font-extrabold text-white"
              >
                Quay lại danh sách
              </button>
            </div>
          ) : batchCurrent ? (
            <div className="rounded-3xl border border-sky-200 bg-white p-4 shadow-sm space-y-3">
              <div className="flex items-center justify-between text-xs">
                <span className="rounded-full bg-sky-100 px-2.5 py-0.5 font-extrabold text-sky-800">
                  Khách {batchIdx + 1} / {batchQueue.length} • Đã gửi {batchSentCount}
                </span>
                <button
                  type="button"
                  onClick={() => setBatchQueue(null)}
                  className="font-bold text-slate-500"
                >
                  Thoát hàng loạt
                </button>
              </div>

              <div>
                <p className="text-base font-extrabold text-slate-900">{batchCurrent.title}</p>
                <p className="text-xs text-slate-500">
                  {CARE_CATEGORY_LABELS[batchCurrent.category]} • {batchCurrent.subtitle}
                </p>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-slate-700">Nội dung gửi Zalo:</span>
                  <button
                    type="button"
                    disabled={!aiAvail.available || aiBusyId === batchCurrent.id}
                    onClick={() => void handleAiComposeForItem(batchCurrent)}
                    className="flex items-center gap-1 rounded-lg bg-violet-100 px-2.5 py-1 text-[11px] font-extrabold text-violet-800 disabled:opacity-45"
                  >
                    {aiBusyId === batchCurrent.id ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Sparkles className="h-3.5 w-3.5" />
                    )}
                    AI viết riêng
                  </button>
                </div>
                <textarea
                  rows={5}
                  value={customMessages[batchCurrent.id] ?? batchCurrent.defaultMessage}
                  onChange={(e) =>
                    setCustomMessages((prev) => ({ ...prev, [batchCurrent.id]: e.target.value }))
                  }
                  className="w-full rounded-2xl border border-slate-200 bg-slate-50 p-3 text-xs leading-relaxed text-slate-900"
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={async () => {
                    const alreadyCounted = countedBatchItemIdRef.current === batchCurrent.id;
                    const gate = await trySendWithinLimit({
                      limit: settings.dailyBatchMessageLimit,
                      skipIncrement: alreadyCounted,
                    });
                    if (!gate.allowed) {
                      onNotify(gate.message || 'Đã đạt giới hạn gửi tin hôm nay.');
                      return;
                    }
                    countedBatchItemIdRef.current = batchCurrent.id;
                    const msg = customMessages[batchCurrent.id] ?? batchCurrent.defaultMessage;
                    const phone = normalizePhoneVN(batchCurrent.contact?.phone);
                    if (phone.length >= 9) {
                      await openZaloChatWithPhone({ phone, message: msg, settings, onNotify });
                    } else {
                      await copyToClipboard(msg);
                      await copyKeywordAndOpenZalo({
                        contact: batchCurrent.contact,
                        apartment: batchCurrent.apartment,
                        settings,
                        onNotify,
                      });
                    }
                  }}
                  className="flex items-center justify-center gap-1.5 rounded-2xl bg-sky-600 py-3 text-xs font-extrabold text-white active:bg-sky-700"
                >
                  <MessageCircle className="h-4 w-4" />
                  Mở Zalo & Chép tin
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    const alreadyCounted = countedBatchItemIdRef.current === batchCurrent.id;
                    const gate = await trySendWithinLimit({
                      limit: settings.dailyBatchMessageLimit,
                      skipIncrement: alreadyCounted,
                    });
                    if (!gate.allowed) {
                      onNotify(gate.message || 'Đã đạt giới hạn gửi tin hôm nay.');
                      return;
                    }
                    await markItemDone(batchCurrent, { fromBatch: true });
                    countedBatchItemIdRef.current = null;
                    setBatchSentCount((c) => c + 1);
                    setBatchIdx((i) => i + 1);
                    if (gate.status.isLimitReached) {
                      onNotify(`Đã đạt giới hạn ${gate.status.limit} tin hôm nay (cả 2 máy).`);
                    }
                  }}
                  className="flex items-center justify-center gap-1.5 rounded-2xl bg-emerald-600 py-3 text-xs font-extrabold text-white active:bg-emerald-700"
                >
                  <CheckCircle2 className="h-4 w-4" />
                  Đã gửi & Tiếp
                </button>
              </div>
              <button
                type="button"
                onClick={() => setBatchIdx((i) => i + 1)}
                className="flex w-full items-center justify-center gap-1 rounded-xl border border-slate-200 bg-slate-50 py-2 text-xs font-bold text-slate-600"
              >
                <SkipForward className="h-3.5 w-3.5" />
                Bỏ qua khách này
              </button>
            </div>
          ) : (
            <div className="rounded-3xl border border-emerald-200 bg-emerald-50 p-6 text-center space-y-3">
              <CheckCircle2 className="mx-auto h-10 w-10 text-emerald-600" />
              <p className="text-base font-extrabold text-emerald-900">
                Hoàn thành đợt chăm sóc ({batchSentCount}/{batchQueue.length} khách đã gửi)!
              </p>
              <button
                type="button"
                onClick={() => setBatchQueue(null)}
                className="rounded-xl bg-emerald-600 px-5 py-2.5 text-xs font-extrabold text-white"
              >
                Quay lại danh sách
              </button>
            </div>
          )
        ) : filteredItems.length === 0 ? (
          <div className="rounded-2xl border border-slate-200 bg-white p-6 text-center text-sm text-slate-500">
            Hiện không có khách nào cần nhắc trong nhóm này.
          </div>
        ) : (
          filteredItems.map((item) => {
            const msgText = customMessages[item.id] ?? item.defaultMessage;
            const isBusy = aiBusyId === item.id;
            return (
              <div
                key={item.id}
                className="rounded-2xl border border-slate-200 bg-white p-3.5 shadow-xs space-y-2"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <span className="inline-block rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-extrabold text-slate-700">
                      {CARE_CATEGORY_LABELS[item.category]}
                    </span>
                    <p className="mt-1 text-sm font-extrabold text-slate-900">{item.title}</p>
                    <p className="text-xs text-slate-500">{item.subtitle}</p>
                  </div>
                  <span className="shrink-0 rounded-lg bg-sky-50 px-2 py-0.5 text-[10px] font-bold text-sky-700">
                    {ROLE_LABELS[item.effectiveRole]}
                  </span>
                </div>

                <p className="rounded-xl bg-slate-50 p-2.5 text-xs text-slate-700 whitespace-pre-wrap line-clamp-3">
                  {msgText}
                </p>

                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    disabled={!aiAvail.available || isBusy}
                    onClick={() => void handleAiComposeForItem(item)}
                    title={aiAvail.reason}
                    className="flex min-h-11 items-center justify-center gap-1 rounded-xl border border-violet-200 bg-violet-50 py-2 text-xs font-extrabold text-violet-800 active:bg-violet-100 disabled:opacity-45"
                  >
                    {isBusy ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Sparkles className="h-3.5 w-3.5" />
                    )}
                    AI soạn tin riêng
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveSheet({ item, message: msgText })}
                    className="flex min-h-11 items-center justify-center gap-1 rounded-xl bg-sky-600 py-2 text-xs font-extrabold text-white active:bg-sky-700"
                  >
                    <MessageCircle className="h-3.5 w-3.5" />
                    Nhắn 2 chạm
                  </button>
                </div>
                {item.category === 'hoi_gia_chua_mua' && item.inquiry && (
                  <button
                    type="button"
                    onClick={async () => {
                      await markInquiryRepliedInDb(item.inquiry!.id);
                      onNotify(`Đã đặt lại lịch nhắc cho ${item.inquiry!.customerName} từ hôm nay!`);
                    }}
                    className="flex min-h-11 w-full items-center justify-center gap-1 rounded-xl border border-emerald-200 bg-emerald-50 py-2 text-xs font-extrabold text-emerald-800 active:bg-emerald-100"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    Khách đã trả lời (đặt lại lịch)
                  </button>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Nhắn 2 chạm (tự ghi đã nhắc khi gửi) */}
      {activeSheet && (
        <MessageSheet
          dueItem={activeSheet.item.dueItem}
          contact={activeSheet.item.contact}
          apartment={activeSheet.item.apartment}
          titleSubtitle={`${CARE_CATEGORY_LABELS[activeSheet.item.category]} • ${activeSheet.item.title}`}
          initialMessage={activeSheet.message}
          templates={templates}
          packages={packages}
          materials={materials}
          onMarkedReminded={async () => {
            await markItemDone(activeSheet.item);
          }}
          onMessageDispatched={
            activeSheet.item.category === 'hoi_gia_chua_mua' && activeSheet.item.inquiry
              ? async () => {
                  await markItemDone(activeSheet.item, { fromBatch: true });
                }
              : undefined
          }
          onClose={() => setActiveSheet(null)}
          onNotify={onNotify}
        />
      )}
    </div>
  );
}
