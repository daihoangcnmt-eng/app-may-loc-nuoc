import { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  AlertTriangle,
  Backpack,
  CheckSquare,
  Copy,
  Square,
  X,
} from 'lucide-react';
import { db } from '../db/database';
import { DEFAULT_SETTINGS } from '../data/defaultCatalog';
import { formatDateVN, todayISO } from '../utils/format';
import { copyToClipboard } from '../utils/messaging';
import {
  computeDailyPackingList,
  formatPackingShortageBuyList,
} from '../utils/packingEngine';

interface DailyPackingModalProps {
  initialDateISO?: string;
  onClose: () => void;
  onNotify: (msg: string) => void;
}

const PACKING_CHECK_PREFIX = 'mln_packing_checked_v1_';

function loadCheckedIds(dateISO: string): Set<string> {
  try {
    const raw = window.localStorage.getItem(`${PACKING_CHECK_PREFIX}${dateISO}`);
    return new Set(raw ? (JSON.parse(raw) as string[]) : []);
  } catch {
    return new Set();
  }
}

function saveCheckedIds(dateISO: string, set: Set<string>): void {
  try {
    window.localStorage.setItem(`${PACKING_CHECK_PREFIX}${dateISO}`, JSON.stringify(Array.from(set)));
  } catch {
    // ignore
  }
}

export function DailyPackingModal({
  initialDateISO,
  onClose,
  onNotify,
}: DailyPackingModalProps) {
  const [dateISO, setDateISO] = useState(initialDateISO || todayISO());
  const [checkedIds, setCheckedIds] = useState<Set<string>>(() => loadCheckedIds(initialDateISO || todayISO()));

  const jobs = useLiveQuery(() => db.jobs.filter((x) => !x.deleted).toArray(), []) ?? [];
  const apartments = useLiveQuery(() => db.apartments.filter((x) => !x.deleted).toArray(), []) ?? [];
  const machines = useLiveQuery(() => db.machines.filter((x) => !x.deleted).toArray(), []) ?? [];
  const materials = useLiveQuery(() => db.materials.filter((x) => !x.deleted).toArray(), []) ?? [];
  const packages = useLiveQuery(() => db.packages.filter((x) => !x.deleted).toArray(), []) ?? [];
  const stockMovements =
    useLiveQuery(() => db.stockMovements.filter((x) => !x.deleted).toArray(), []) ?? [];
  const stockAudits =
    useLiveQuery(() => db.stockAudits.filter((x) => !x.deleted).toArray(), []) ?? [];
  const inventory = useLiveQuery(() => db.inventory.filter((x) => !x.deleted).toArray(), []) ?? [];
  const reminderCycles =
    useLiveQuery(() => db.reminderCycles.filter((x) => !x.deleted).toArray(), []) ?? [];
  const settings = useLiveQuery(() => db.settings.get('main'), []) ?? DEFAULT_SETTINGS;

  const result = useMemo(
    () =>
      computeDailyPackingList({
        dateISO,
        jobs,
        apartments,
        machines,
        materials,
        packages,
        stockMovements,
        stockAudits,
        inventory,
        reminderCycles,
        settings,
      }),
    [dateISO, jobs, apartments, machines, materials, packages, stockMovements, stockAudits, inventory, reminderCycles, settings]
  );

  function handleDateChange(nextDate: string) {
    setDateISO(nextDate);
    setCheckedIds(loadCheckedIds(nextDate));
  }

  function toggleChecked(matId: string) {
    setCheckedIds((prev) => {
      const next = new Set(prev);
      if (next.has(matId)) next.delete(matId);
      else next.add(matId);
      saveCheckedIds(dateISO, next);
      return next;
    });
  }

  async function handleCopyShortage() {
    const text = formatPackingShortageBuyList(result);
    if (!text) return;
    await copyToClipboard(text);
    onNotify('Đã chép danh sách vật tư thiếu đi mua!');
  }

  const pickedCount = result.items.filter((i) => checkedIds.has(i.materialId)).length;

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-slate-100">
      <div className="flex items-center justify-between border-b border-slate-200 bg-white px-4 py-3 shadow-xs">
        <div className="flex items-center gap-2">
          <Backpack className="h-5 w-5 text-emerald-600" />
          <div>
            <h2 className="text-base font-extrabold text-slate-900">Đồ cần mang theo</h2>
            <p className="text-[11px] text-slate-500">
              Tổng hợp 100% offline từ lịch hẹn, lõi đến hạn & gợi ý sửa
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

      <div className="flex-1 overflow-y-auto px-4 py-3 space-y-3">
        {/* Chọn ngày */}
        <div className="flex items-center justify-between rounded-2xl border border-slate-200 bg-white px-3.5 py-2.5">
          <div>
            <p className="text-xs font-bold text-slate-700">Ngày đi làm</p>
            <p className="text-[11px] text-slate-500">
              {result.scheduledJobCount} lịch hẹn • Đã lấy {pickedCount}/{result.items.length} món
            </p>
          </div>
          <input
            type="date"
            value={dateISO}
            onChange={(e) => handleDateChange(e.target.value)}
            className="rounded-xl border border-slate-300 bg-slate-50 px-2.5 py-1.5 text-sm font-bold text-slate-800"
          />
        </div>

        {/* Cảnh báo thiếu hàng so với tồn kho */}
        {result.hasShortage && (
          <div className="rounded-2xl border border-rose-300 bg-rose-50 p-3.5 space-y-2">
            <div className="flex items-start gap-2 text-rose-800">
              <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-rose-600" />
              <div className="text-xs">
                <p className="font-extrabold">
                  Thiếu {result.shortageItems.length} loại vật tư so với tồn kho!
                </p>
                <p className="mt-0.5 text-rose-700">
                  Cần mua bổ sung trước khi đi làm ngày {formatDateVN(dateISO)}.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={handleCopyShortage}
              className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-rose-600 py-2.5 text-xs font-extrabold text-white active:bg-rose-700"
            >
              <Copy className="h-4 w-4" />
              Chép DS đi mua gửi nhà cung cấp
            </button>
          </div>
        )}

        {/* Danh sách vật tư cần mang */}
        {result.items.length === 0 ? (
          <div className="rounded-2xl border border-slate-200 bg-white p-6 text-center text-sm text-slate-500">
            Ngày {formatDateVN(dateISO)} chưa có lịch hẹn nào cần chuẩn bị vật tư.
          </div>
        ) : (
          <div className="space-y-2">
            {result.items.map((item) => {
              const checked = checkedIds.has(item.materialId);
              const isShort = item.shortageQty > 0;
              return (
                <button
                  key={item.materialId}
                  type="button"
                  onClick={() => toggleChecked(item.materialId)}
                  className={`flex w-full items-start gap-3 rounded-2xl border p-3.5 text-left transition ${
                    checked
                      ? 'border-emerald-300 bg-emerald-50/70 opacity-75'
                      : isShort
                        ? 'border-rose-300 bg-white'
                        : 'border-slate-200 bg-white'
                  }`}
                >
                  {checked ? (
                    <CheckSquare className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600" />
                  ) : (
                    <Square className="mt-0.5 h-5 w-5 shrink-0 text-slate-400" />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={`text-sm font-extrabold ${
                          checked ? 'line-through text-slate-500' : 'text-slate-900'
                        }`}
                      >
                        {item.materialName}
                      </span>
                      <span className="shrink-0 rounded-full bg-sky-100 px-2.5 py-0.5 text-xs font-extrabold text-sky-800">
                        Cần {item.neededQty} {item.unit}
                      </span>
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px]">
                      <span
                        className={`font-bold ${
                          isShort ? 'text-rose-600' : 'text-emerald-700'
                        }`}
                      >
                        Kho còn: {item.onHandQty} {item.unit}
                        {isShort ? ` (Thiếu ${item.shortageQty})` : ' ✓ Đủ'}
                      </span>
                    </div>
                    <p className="mt-1 text-[11px] text-slate-500">
                      Cho: {item.sources.join(' • ')}
                    </p>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
