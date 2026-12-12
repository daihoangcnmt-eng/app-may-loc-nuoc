import { useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Camera, CheckCircle2, Loader2, Sparkles, X } from 'lucide-react';
import { db } from '../db/database';
import { DEFAULT_SETTINGS } from '../data/defaultCatalog';
import { getAiAvailability, runMachineLabelScannerAI } from '../ai/aiActions';
import { compressImageForAI } from '../utils/photoUtils';
import {
  ALL_MACHINE_TYPES,
  filterMachineModelPresets,
  findMachineModelPreset,
  formatMachineDisplayName,
  isUnknownBrandValue,
  MACHINE_BRAND_CHIPS,
  MACHINE_TYPE_LABEL_MAP,
  type MachineModelPreset,
} from '../data/machinePresets';
import type { DatePrecision, Machine, MachineType } from '../types/models';
import { buildApproxDate } from '../utils/apartmentActions';
import { todayISO } from '../utils/format';
import { newUUID } from '../utils/uuid';

interface MachineFormModalProps {
  apartmentId: string;
  /** Truyền vào để SỬA CHÍNH MÁY ĐÓ (giữ nguyên id & lịch sử thay lõi); bỏ trống để THÊM MÁY MỚI */
  machine?: Machine;
  title?: string;
  onClose: () => void;
  onSaved: (machineId: string) => void;
  onNotify: (msg: string) => void;
}

const KNOWN_BRAND_SET = new Set<string>(
  MACHINE_BRAND_CHIPS.filter((b) => b !== 'Khác')
);

const QUICK_CORE_COUNTS = [8, 9, 10, 11, 12];

export function MachineFormModal({
  apartmentId,
  machine,
  title,
  onClose,
  onSaved,
  onNotify,
}: MachineFormModalProps) {
  const isEdit = Boolean(machine);
  const today = todayISO();
  const currentYear = today.slice(0, 4);
  const currentMonth = String(Number(today.slice(5, 7)));

  const initialBrand =
    machine && !isUnknownBrandValue(machine.brand) ? machine.brand.trim() : '';
  const initialIsCustomBrand = Boolean(initialBrand && !KNOWN_BRAND_SET.has(initialBrand));

  const [brandChip, setBrandChip] = useState<string>(
    initialIsCustomBrand ? 'Khác' : initialBrand
  );
  const [customBrand, setCustomBrand] = useState<string>(
    initialIsCustomBrand ? initialBrand : ''
  );
  const [machineType, setMachineType] = useState<MachineType | ''>(
    machine?.machineType ?? ''
  );
  const [model, setModel] = useState<string>(machine?.model || '');
  const [showModelDropdown, setShowModelDropdown] = useState(false);
  const [coreCountInput, setCoreCountInput] = useState<string>(
    machine?.coreCount ? String(machine.coreCount) : ''
  );

  const pd = machine?.purchaseDate;
  const [purchaseMode, setPurchaseMode] = useState<'none' | DatePrecision>(
    pd ? pd.precision : 'none'
  );
  const [purchaseExact, setPurchaseExact] = useState<string>(
    pd?.precision === 'exact' ? pd.isoDate : today
  );
  const [purchaseMonth, setPurchaseMonth] = useState<string>(
    pd?.isoDate ? String(Number(pd.isoDate.slice(5, 7))) : currentMonth
  );
  const [purchaseYear, setPurchaseYear] = useState<string>(
    pd?.isoDate ? pd.isoDate.slice(0, 4) : currentYear
  );
  const [notes, setNotes] = useState<string>(machine?.notes || '');
  const [saving, setSaving] = useState(false);

  // Chụp tem máy lọc nước (AI — Chặng 6A #5)
  const settings = useLiveQuery(() => db.settings.get('main'), []) ?? DEFAULT_SETTINGS;
  const labelFileRef = useRef<HTMLInputElement | null>(null);
  const [scanningLabel, setScanningLabel] = useState(false);
  const [uncertainAiFields, setUncertainAiFields] = useState<string[]>([]);
  const aiLabelAvail = getAiAvailability(settings, 'machine_label_scanner');

  async function handleScanMachineLabel(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || scanningLabel) return;
    setScanningLabel(true);
    try {
      const c = await compressImageForAI(file);
      const res = await runMachineLabelScannerAI({
        image: { mimeType: c.mimeType, base64Data: c.base64 },
      });
      if (res.model) handleModelChange(res.model);
      if (res.brand) {
        if (KNOWN_BRAND_SET.has(res.brand)) {
          setBrandChip(res.brand);
          setCustomBrand('');
        } else {
          setBrandChip('Khác');
          setCustomBrand(res.brand);
        }
      }
      if (res.machineType) setMachineType(res.machineType);
      if (res.coreCount) setCoreCountInput(String(res.coreCount));
      if (res.manufactureDate) {
        const mFull = res.manufactureDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
        const mMonth = res.manufactureDate.match(/^(\d{4})-(\d{2})$/);
        const mYear = res.manufactureDate.match(/^(\d{4})$/);
        if (mFull) {
          setPurchaseMode('exact');
          setPurchaseExact(res.manufactureDate);
        } else if (mMonth) {
          setPurchaseMode('month');
          setPurchaseYear(mMonth[1]);
          setPurchaseMonth(String(Number(mMonth[2])));
        } else if (mYear) {
          setPurchaseMode('year');
          setPurchaseYear(mYear[1]);
        }
      }
      setUncertainAiFields(res.uncertainFields ?? []);
      onNotify(
        `AI đã đọc tem máy${res.model ? `: ${res.brand || ''} ${res.model}` : ''} — bạn kiểm tra rồi bấm Lưu nhé!`
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Không đọc được ảnh tem máy.');
    } finally {
      setScanningLabel(false);
    }
  }

  const effectiveBrand = useMemo(() => {
    if (brandChip === 'Khác') return customBrand.trim();
    return brandChip.trim() || customBrand.trim();
  }, [brandChip, customBrand]);

  const modelSuggestions = useMemo(() => filterMachineModelPresets(model), [model]);

  function applyModelPreset(preset: MachineModelPreset) {
    setModel(preset.model);
    if (KNOWN_BRAND_SET.has(preset.brand)) {
      setBrandChip(preset.brand);
      setCustomBrand('');
    } else {
      setBrandChip('Khác');
      setCustomBrand(preset.brand);
    }
    setMachineType(preset.machineType);
    if (preset.coreCount && !coreCountInput) {
      setCoreCountInput(String(preset.coreCount));
    }
    setShowModelDropdown(false);
  }

  function handleModelChange(val: string) {
    setModel(val);
    setShowModelDropdown(true);
    const exact = findMachineModelPreset(val);
    if (exact) {
      if (KNOWN_BRAND_SET.has(exact.brand)) {
        setBrandChip(exact.brand);
        setCustomBrand('');
      } else {
        setBrandChip('Khác');
        setCustomBrand(exact.brand);
      }
      setMachineType(exact.machineType);
      if (exact.coreCount && !coreCountInput) {
        setCoreCountInput(String(exact.coreCount));
      }
    }
  }

  const previewLabel = formatMachineDisplayName({
    brand: effectiveBrand || 'Chưa rõ hãng',
    model: model.trim(),
    machineType: machineType || undefined,
  });

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;

    const finalBrand = effectiveBrand || 'Chưa rõ hãng';
    const finalModel = model.trim();
    const parsedCoreCount = Number(coreCountInput.replace(/[^\d]/g, ''));
    const finalCoreCount =
      parsedCoreCount >= 1 && parsedCoreCount <= 20 ? parsedCoreCount : undefined;

    const purchaseDate =
      purchaseMode === 'none'
        ? undefined
        : buildApproxDate({
            precision: purchaseMode,
            exactDate: purchaseExact,
            month: Number(purchaseMonth),
            year: Number(purchaseYear),
          });

    setSaving(true);
    try {
      const nowISO = new Date().toISOString();

      if (isEdit && machine) {
        await db.machines.update(machine.id, {
          brand: finalBrand,
          machineType: machineType || undefined,
          model: finalModel,
          coreCount: finalCoreCount,
          purchaseDate,
          notes: notes.trim() || undefined,
          updatedAt: nowISO,
        });
        onNotify(`Đã cập nhật máy: ${previewLabel}`);
        onSaved(machine.id);
      } else {
        const newId = newUUID();
        const newMachine: Machine = {
          id: newId,
          apartmentId,
          brand: finalBrand,
          machineType: machineType || undefined,
          model: finalModel,
          coreCount: finalCoreCount,
          purchaseDate,
          notes: notes.trim() || undefined,
          createdAt: nowISO,
          updatedAt: nowISO,
        };
        await db.machines.put(newMachine);
        onNotify(`Đã thêm máy mới: ${previewLabel}`);
        onSaved(newId);
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 sm:items-center sm:p-3">
      <form
        onSubmit={handleSubmit}
        className="max-h-[92vh] w-full max-w-md overflow-y-auto rounded-t-3xl bg-white p-4 pb-6 shadow-2xl sm:rounded-3xl space-y-3.5"
      >
        <div className="flex items-start justify-between gap-2">
          <div>
            <h3 className="text-lg font-extrabold text-slate-900">
              {title || (isEdit ? 'Bổ sung / Sửa thông tin máy' : 'Thêm máy lọc nước mới')}
            </h3>
            {isEdit && (
              <p className="mt-0.5 text-[11px] text-slate-500">
                Cập nhật trực tiếp trên máy hiện tại (giữ nguyên toàn bộ lịch sử thay lõi).
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-slate-100 text-slate-600"
            aria-label="Đóng"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Xem trước tên hiển thị máy + nút Chụp tem máy (AI) */}
        <div className="flex items-center justify-between gap-2 rounded-2xl border border-sky-200 bg-sky-50/70 px-3 py-2 text-xs">
          <div className="min-w-0">
            <span className="text-slate-500">Hiển thị: </span>
            <strong className="text-sm font-extrabold text-sky-900">{previewLabel}</strong>
            {coreCountInput && Number(coreCountInput) > 0 && (
              <span className="ml-1.5 rounded bg-white px-1.5 py-0.5 text-[11px] font-bold text-slate-600">
                {coreCountInput} lõi
              </span>
            )}
          </div>
          <input
            ref={labelFileRef}
            type="file"
            accept="image/*"
            capture="environment"
            onChange={(e) => void handleScanMachineLabel(e)}
            className="hidden"
          />
          <button
            type="button"
            disabled={scanningLabel}
            onClick={() => {
              if (!aiLabelAvail.available) {
                onNotify(aiLabelAvail.reason || 'Chưa sẵn sàng dùng AI.');
                return;
              }
              labelFileRef.current?.click();
            }}
            className={`flex h-9 shrink-0 items-center gap-1 rounded-xl px-2.5 text-[11px] font-extrabold ${
              aiLabelAvail.available
                ? 'bg-violet-600 text-white active:bg-violet-700'
                : 'bg-slate-200 text-slate-400'
            }`}
            title={aiLabelAvail.reason || 'Chụp ảnh tem máy để AI tự điền'}
          >
            {scanningLabel ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Camera className="h-3.5 w-3.5" />
            )}
            {scanningLabel ? 'Đang đọc...' : 'Chụp tem (AI)'}
          </button>
        </div>

        {uncertainAiFields.length > 0 && (
          <div className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-[11px] font-bold text-amber-950">
            AI chưa chắc chắn các ô: {uncertainAiFields.join(', ')} — bạn kiểm tra lại trước khi Lưu nhé!
          </div>
        )}

        {/* 1. MODEL (có gợi ý danh sách model — chọn model tự điền Hãng & Loại máy) */}
        <div className="relative space-y-1.5">
          <div className="flex items-center justify-between">
            <label className="text-xs font-bold uppercase tracking-wide text-slate-500">
              Model máy
            </label>
            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-sky-700">
              <Sparkles className="h-3 w-3" />
              Chọn gợi ý tự điền Hãng & Loại
            </span>
          </div>
          <div className="relative">
            <input
              type="text"
              value={model}
              onFocus={() => setShowModelDropdown(true)}
              onChange={(e) => handleModelChange(e.target.value)}
              placeholder="Gõ model (vd: KAQ-U95 PRO, MP-U1368...)"
              className="h-11 w-full rounded-xl border border-slate-300 bg-white px-3.5 pr-9 text-sm font-bold text-slate-900 focus:border-sky-500 focus:outline-none"
            />
            {model && (
              <button
                type="button"
                onClick={() => {
                  setModel('');
                  setShowModelDropdown(true);
                }}
                className="absolute right-2.5 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-full bg-slate-100 text-slate-500"
                aria-label="Xóa model"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          {showModelDropdown && modelSuggestions.length > 0 && (
            <div className="max-h-44 overflow-y-auto rounded-2xl border border-sky-200 bg-white p-1.5 shadow-lg">
              <div className="flex items-center justify-between px-2 pb-1 text-[10px] font-bold uppercase text-slate-400">
                <span>Gợi ý model ({modelSuggestions.length})</span>
                <button
                  type="button"
                  onClick={() => setShowModelDropdown(false)}
                  className="text-sky-700 underline"
                >
                  Đóng gợi ý
                </button>
              </div>
              <div className="flex flex-wrap gap-1.5 p-1">
                {modelSuggestions.map((preset) => (
                  <button
                    key={preset.model}
                    type="button"
                    onClick={() => applyModelPreset(preset)}
                    className={`rounded-lg border px-2.5 py-1.5 text-xs font-extrabold transition-colors ${
                      model.toUpperCase() === preset.model.toUpperCase()
                        ? 'border-sky-600 bg-sky-600 text-white'
                        : 'border-slate-200 bg-slate-50 text-slate-800 active:bg-sky-50'
                    }`}
                  >
                    {preset.model}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* 2. HÃNG MÁY (Chip + ô gõ) */}
        <div className="space-y-1.5">
          <label className="block text-xs font-bold uppercase tracking-wide text-slate-500">
            Hãng máy
          </label>
          <div className="flex flex-wrap gap-1.5">
            {MACHINE_BRAND_CHIPS.map((b) => (
              <button
                key={b}
                type="button"
                onClick={() => {
                  setBrandChip(b);
                  if (b !== 'Khác') setCustomBrand('');
                }}
                className={`rounded-xl px-3 py-1.5 text-xs font-bold ${
                  brandChip === b
                    ? 'bg-sky-600 text-white shadow-2xs'
                    : 'border border-slate-200 bg-slate-50 text-slate-700'
                }`}
              >
                {b}
              </button>
            ))}
          </div>
          {(brandChip === 'Khác' || !brandChip) && (
            <input
              type="text"
              value={customBrand}
              onChange={(e) => {
                setCustomBrand(e.target.value);
                if (e.target.value.trim()) setBrandChip('Khác');
              }}
              placeholder="Hoặc gõ tên hãng khác (vd: Ao Smith, Korihome...)"
              className="h-10 w-full rounded-xl border border-slate-300 px-3 text-sm font-semibold"
            />
          )}
        </div>

        {/* 3. LOẠI MÁY */}
        <div className="space-y-1.5">
          <label className="block text-xs font-bold uppercase tracking-wide text-slate-500">
            Loại máy
          </label>
          <div className="flex flex-wrap gap-1.5">
            {ALL_MACHINE_TYPES.map((mt) => (
              <button
                key={mt}
                type="button"
                onClick={() => setMachineType(mt)}
                className={`rounded-xl px-3 py-1.5 text-xs font-bold ${
                  machineType === mt
                    ? 'bg-emerald-600 text-white shadow-2xs'
                    : 'border border-slate-200 bg-slate-50 text-slate-700'
                }`}
              >
                {MACHINE_TYPE_LABEL_MAP[mt]}
              </button>
            ))}
          </div>
        </div>

        {/* 4. SỐ LÕI */}
        <div className="space-y-1.5">
          <label className="block text-xs font-bold uppercase tracking-wide text-slate-500">
            Số lõi (tùy chọn)
          </label>
          <div className="flex items-center gap-2">
            <input
              type="number"
              inputMode="numeric"
              min={1}
              max={20}
              value={coreCountInput}
              onChange={(e) => setCoreCountInput(e.target.value)}
              placeholder="Vd: 10"
              className="h-10 w-24 rounded-xl border border-slate-300 px-3 text-center text-sm font-bold"
            />
            <div className="flex flex-wrap gap-1">
              {QUICK_CORE_COUNTS.map((n) => (
                <button
                  key={n}
                  type="button"
                  onClick={() => setCoreCountInput(String(n))}
                  className={`h-9 rounded-lg px-2.5 text-xs font-bold ${
                    coreCountInput === String(n)
                      ? 'bg-slate-800 text-white'
                      : 'border border-slate-200 bg-slate-50 text-slate-600'
                  }`}
                >
                  {n}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* 5. NGÀY MUA / LẮP MÁY (Tháng/Năm, Chỉ Năm, Ngày cụ thể) */}
        <div className="space-y-2">
          <label className="block text-xs font-bold uppercase tracking-wide text-slate-500">
            Ngày mua / lắp máy
          </label>
          <div className="grid grid-cols-4 gap-1.5">
            {(
              [
                { key: 'none', label: 'Chưa rõ' },
                { key: 'month', label: 'Tháng/Năm' },
                { key: 'year', label: 'Chỉ Năm' },
                { key: 'exact', label: 'Ngày cụ thể' },
              ] as const
            ).map((m) => (
              <button
                key={m.key}
                type="button"
                onClick={() => setPurchaseMode(m.key)}
                className={`h-9 rounded-xl text-[11px] font-bold ${
                  purchaseMode === m.key
                    ? 'bg-sky-600 text-white'
                    : 'border border-slate-200 bg-slate-50 text-slate-600'
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>

          {purchaseMode === 'month' && (
            <div className="grid grid-cols-2 gap-2">
              <select
                value={purchaseMonth}
                onChange={(e) => setPurchaseMonth(e.target.value)}
                className="h-10 rounded-xl border border-slate-300 bg-white px-3 text-sm font-bold"
              >
                {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => (
                  <option key={m} value={m}>
                    Tháng {m}
                  </option>
                ))}
              </select>
              <input
                type="number"
                inputMode="numeric"
                value={purchaseYear}
                onChange={(e) => setPurchaseYear(e.target.value)}
                placeholder="2024"
                className="h-10 rounded-xl border border-slate-300 px-3 text-sm font-bold"
              />
            </div>
          )}

          {purchaseMode === 'year' && (
            <input
              type="number"
              inputMode="numeric"
              value={purchaseYear}
              onChange={(e) => setPurchaseYear(e.target.value)}
              placeholder="Ví dụ: 2023"
              className="h-10 w-full rounded-xl border border-slate-300 px-3 text-sm font-bold"
            />
          )}

          {purchaseMode === 'exact' && (
            <input
              type="date"
              value={purchaseExact}
              onChange={(e) => setPurchaseExact(e.target.value)}
              className="h-10 w-full rounded-xl border border-slate-300 px-3 text-sm font-semibold"
            />
          )}
        </div>

        {/* Ghi chú */}
        <div>
          <label className="mb-1 block text-xs font-bold uppercase tracking-wide text-slate-500">
            Ghi chú máy (tùy chọn)
          </label>
          <textarea
            rows={2}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Vị trí đặt máy, loại cút nối, lưu ý..."
            className="w-full rounded-xl border border-slate-300 p-2.5 text-sm"
          />
        </div>

        <button
          type="submit"
          disabled={saving}
          className="flex h-12 w-full items-center justify-center gap-2 rounded-2xl bg-sky-600 text-base font-extrabold text-white shadow-sm active:bg-sky-700 disabled:opacity-60"
        >
          <CheckCircle2 className="h-5 w-5" />
          {saving ? 'Đang lưu...' : isEdit ? 'Lưu thông tin máy' : 'Thêm máy mới'}
        </button>
      </form>
    </div>
  );
}
