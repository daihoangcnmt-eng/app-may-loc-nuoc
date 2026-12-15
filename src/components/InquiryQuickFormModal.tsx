import { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  AlertTriangle,
  Building2,
  Check,
  Loader2,
  MessageSquareText,
  Sparkles,
  UserCheck,
  X,
} from 'lucide-react';
import { db } from '../db/database';
import { DEFAULT_SETTINGS } from '../data/defaultCatalog';
import type {
  CustomerSource,
  Inquiry,
  InquiryInterestType,
  InquirySourceKind,
} from '../types/models';
import { getAiAvailability, runCustomerChatReaderAI } from '../ai/aiActions';
import { formatMoney, todayISO } from '../utils/format';
import { saveInquiryToDb } from '../utils/inquiryActions';
import {
  buildNewInquiry,
  checkInquiryPhoneDuplicate,
  INQUIRY_INTEREST_LABELS,
  INQUIRY_SOURCE_LABELS,
  mapInquirySourceToCustomerSource,
} from '../utils/inquiryEngine';
import { getRecentlyPostedGroups } from '../utils/socialPostEngine';
import { getLocalDeviceId } from '../utils/uuid';
import { normalizePhoneVN } from '../utils/zalo';

export interface InquiryQuickSeed {
  customerName?: string;
  zaloName?: string;
  phone?: string;
  interestType?: InquiryInterestType;
  machineProductId?: string;
  packageId?: string;
  interestLabel?: string;
  quotedPrice?: number;
  sourceKind?: InquirySourceKind;
  customerSource?: CustomerSource;
  sourceGroupId?: string;
  sourceGroupName?: string;
  areaOrBuilding?: string;
  unitCodeHint?: string;
  notes?: string;
  openAiPaste?: boolean;
}

interface InquiryQuickFormModalProps {
  initial?: Inquiry;
  seed?: InquiryQuickSeed;
  onClose: () => void;
  onSaved: (saved: Inquiry) => void;
  onOpenExistingInquiry?: (inquiry: Inquiry) => void;
  onOpenApartment?: (apartmentId: string) => void;
  onNotify: (msg: string) => void;
}

const INTEREST_OPTIONS: InquiryInterestType[] = [
  'may_moi',
  'thay_loi',
  'sua_chua',
  'goi_dich_vu',
  'khac',
];

const SOURCE_OPTIONS: InquirySourceKind[] = [
  'nhom_dang_bai',
  'nguoi_gioi_thieu',
  'khach_cu_gioi_thieu',
  'khac',
];

export function InquiryQuickFormModal({
  initial,
  seed,
  onClose,
  onSaved,
  onOpenExistingInquiry,
  onOpenApartment,
  onNotify,
}: InquiryQuickFormModalProps) {
  const inquiries = useLiveQuery(() => db.inquiries.filter((x) => !x.deleted).toArray(), []) ?? [];
  const apartments = useLiveQuery(() => db.apartments.filter((x) => !x.deleted).toArray(), []) ?? [];
  const contacts = useLiveQuery(() => db.contacts.filter((x) => !x.deleted).toArray(), []) ?? [];
  const machineProducts =
    useLiveQuery(
      () => db.machineProducts.filter((x) => !x.deleted && x.status === 'dang_ban').toArray(),
      []
    ) ?? [];
  const packages =
    useLiveQuery(() => db.packages.filter((x) => !x.deleted && x.active).toArray(), []) ?? [];
  const referrers = useLiveQuery(() => db.referrers.filter((x) => !x.deleted).toArray(), []) ?? [];
  const socialGroups =
    useLiveQuery(() => db.socialGroups.filter((x) => !x.deleted).toArray(), []) ?? [];
  const socialPostHistory =
    useLiveQuery(() => db.socialPostHistory.filter((x) => !x.deleted && !x.undone).toArray(), []) ??
    [];
  const settings = useLiveQuery(() => db.settings.get('main'), []) ?? DEFAULT_SETTINGS;

  const today = todayISO();

  const recentGroups14d = useMemo(
    () =>
      getRecentlyPostedGroups({
        history: socialPostHistory,
        groups: socialGroups,
        todayISO: today,
        withinDays: 14,
      }),
    [socialPostHistory, socialGroups, today]
  );

  const [customerName, setCustomerName] = useState(
    initial?.customerName ?? seed?.customerName ?? ''
  );
  const [zaloName, setZaloName] = useState(initial?.zaloName ?? seed?.zaloName ?? '');
  const [phone, setPhone] = useState(initial?.phone ?? seed?.phone ?? '');
  const [interestType, setInterestType] = useState<InquiryInterestType>(
    initial?.interestType ?? seed?.interestType ?? 'may_moi'
  );
  const [machineProductId, setMachineProductId] = useState(
    initial?.machineProductId ?? seed?.machineProductId ?? ''
  );
  const [packageId, setPackageId] = useState(initial?.packageId ?? seed?.packageId ?? '');
  const [interestLabel, setInterestLabel] = useState(
    initial?.interestLabel ?? seed?.interestLabel ?? ''
  );
  const [quotedPriceInput, setQuotedPriceInput] = useState(() => {
    const val = initial?.quotedPrice ?? seed?.quotedPrice;
    return val && val > 0 ? String(val) : '';
  });
  const [sourceKind, setSourceKind] = useState<InquirySourceKind>(
    initial?.sourceKind ?? seed?.sourceKind ?? 'nhom_dang_bai'
  );
  const [sourceGroupId, setSourceGroupId] = useState(
    initial?.sourceGroupId ?? seed?.sourceGroupId ?? ''
  );
  const [sourceGroupName, setSourceGroupName] = useState(
    initial?.sourceGroupName ?? seed?.sourceGroupName ?? ''
  );
  const [referrerId, setReferrerId] = useState(initial?.referrerId ?? '');
  const [referrerName, setReferrerName] = useState(initial?.referrerName ?? '');
  const [areaOrBuilding, setAreaOrBuilding] = useState(
    initial?.areaOrBuilding ?? seed?.areaOrBuilding ?? ''
  );
  const [unitCodeHint, setUnitCodeHint] = useState(
    initial?.unitCodeHint ?? seed?.unitCodeHint ?? ''
  );
  const [notes, setNotes] = useState(initial?.notes ?? seed?.notes ?? '');
  const [saving, setSaving] = useState(false);

  // Dán tin nhắn -> AI Đọc tin khách 6A điền sẵn form hỏi giá
  const [showAiPaste, setShowAiPaste] = useState(Boolean(seed?.openAiPaste));
  const [pasteText, setPasteText] = useState('');
  const [aiBusy, setAiBusy] = useState(false);
  const chatAiAvail = getAiAvailability(settings, 'customer_chat_reader');

  const phoneDuplicate = useMemo(
    () =>
      checkInquiryPhoneDuplicate({
        phone,
        inquiries,
        contacts,
        apartments,
        excludeInquiryId: initial?.id,
      }),
    [phone, inquiries, contacts, apartments, initial?.id]
  );

  function handleSelectMachineProduct(id: string) {
    setMachineProductId(id);
    setPackageId('');
    const prod = machineProducts.find((p) => p.id === id);
    if (prod) {
      setInterestLabel(`${prod.brand} ${prod.model}`.trim());
      if (prod.sellingPrice > 0) setQuotedPriceInput(String(prod.sellingPrice));
    }
  }

  function handleSelectPackage(id: string) {
    setPackageId(id);
    setMachineProductId('');
    const pkg = packages.find((p) => p.id === id);
    if (pkg) {
      setInterestLabel(pkg.name);
      if (pkg.price > 0) setQuotedPriceInput(String(pkg.price));
    }
  }

  async function handleAnalyzePastedMessage() {
    if (!pasteText.trim()) {
      onNotify('Hãy dán đoạn tin nhắn khách hỏi giá trước.');
      return;
    }
    if (!chatAiAvail.available) {
      onNotify(chatAiAvail.reason || 'Chưa cấu hình AI.');
      return;
    }
    setAiBusy(true);
    try {
      const res = await runCustomerChatReaderAI({ chatText: pasteText.trim() });
      if (res.customerName) setCustomerName(res.customerName);
      if (res.phone) setPhone(res.phone);
      if (res.project) setAreaOrBuilding(res.project);
      if (res.unitCode) setUnitCodeHint(res.unitCode);
      if (res.requestedService === 'lap_dat' || res.requestedService === 'tu_van' || res.intent === 'hoi_mua_may') {
        setInterestType('may_moi');
      } else if (res.requestedService === 'sua_chua' || res.intent === 'bao_hong') {
        setInterestType('sua_chua');
      } else if (res.requestedService === 'thay_loi') {
        setInterestType('thay_loi');
      }
      if (res.summary) {
        setInterestLabel((prev) => prev || res.summary);
        setNotes((prev) => (prev ? `${prev}\n${res.summary}` : res.summary));
      }
      setShowAiPaste(false);
      onNotify('AI đã điền sẵn thông tin khách hỏi giá — kiểm tra rồi bấm Lưu!');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Không đọc được tin nhắn.');
    } finally {
      setAiBusy(false);
    }
  }

  async function handleSave() {
    if (saving) return;
    if (!customerName.trim() && !zaloName.trim() && normalizePhoneVN(phone).length < 9) {
      onNotify('Nhập ít nhất Tên / Tên Zalo hoặc SĐT khách.');
      return;
    }
    if (phoneDuplicate.kind === 'existing_inquiry' && !initial) {
      onNotify('SĐT này đã có trong Sổ khách hỏi giá — hãy bấm "Mở bản cũ" để cập nhật!');
      return;
    }

    setSaving(true);
    try {
      const parsedPrice = Number(quotedPriceInput.replace(/[^\d]/g, ''));
      const cleanQuotedPrice = Number.isFinite(parsedPrice) && parsedPrice > 0 ? parsedPrice : undefined;
      const phoneNorm = normalizePhoneVN(phone);

      let record: Inquiry;
      if (initial) {
        record = {
          ...initial,
          customerName: customerName.trim() || zaloName.trim() || initial.customerName,
          zaloName: zaloName.trim() || undefined,
          phone: phoneNorm || undefined,
          phoneNormalized: phoneNorm.length >= 9 ? phoneNorm : undefined,
          interestType,
          machineProductId: machineProductId || undefined,
          packageId: packageId || undefined,
          interestLabel: interestLabel.trim() || INQUIRY_INTEREST_LABELS[interestType],
          quotedPrice: cleanQuotedPrice,
          sourceKind,
          customerSource: mapInquirySourceToCustomerSource(sourceKind, initial.customerSource),
          sourceGroupId: sourceKind === 'nhom_dang_bai' ? sourceGroupId || undefined : undefined,
          sourceGroupName:
            sourceKind === 'nhom_dang_bai' ? sourceGroupName.trim() || undefined : undefined,
          referrerId: sourceKind === 'nguoi_gioi_thieu' ? referrerId || undefined : undefined,
          referrerName:
            sourceKind === 'nguoi_gioi_thieu' || sourceKind === 'khach_cu_gioi_thieu'
              ? referrerName.trim() || undefined
              : undefined,
          areaOrBuilding: areaOrBuilding.trim() || undefined,
          unitCodeHint: unitCodeHint.trim() || undefined,
          notes: notes.trim() || undefined,
          updatedAt: new Date().toISOString(),
        };
      } else {
        record = buildNewInquiry({
          customerName: customerName.trim() || zaloName.trim() || phoneNorm,
          zaloName: zaloName.trim() || undefined,
          phone: phoneNorm || undefined,
          interestType,
          machineProductId: machineProductId || undefined,
          packageId: packageId || undefined,
          interestLabel: interestLabel.trim() || INQUIRY_INTEREST_LABELS[interestType],
          quotedPrice: cleanQuotedPrice,
          sourceKind,
          customerSource: seed?.customerSource,
          sourceGroupId: sourceKind === 'nhom_dang_bai' ? sourceGroupId || undefined : undefined,
          sourceGroupName:
            sourceKind === 'nhom_dang_bai' ? sourceGroupName.trim() || undefined : undefined,
          referrerId: sourceKind === 'nguoi_gioi_thieu' ? referrerId || undefined : undefined,
          referrerName:
            sourceKind === 'nguoi_gioi_thieu' || sourceKind === 'khach_cu_gioi_thieu'
              ? referrerName.trim() || undefined
              : undefined,
          areaOrBuilding: areaOrBuilding.trim() || undefined,
          unitCodeHint: unitCodeHint.trim() || undefined,
          notes: notes.trim() || undefined,
          lastContactDate: today,
          settings,
          deviceId: getLocalDeviceId(),
        });
      }

      await saveInquiryToDb(record);
      onSaved(record);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/55 sm:items-center sm:p-3">
      <div className="max-h-[92vh] w-full max-w-md overflow-y-auto rounded-t-3xl bg-white p-4 pb-6 shadow-2xl sm:rounded-3xl space-y-3.5">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h3 className="text-lg font-extrabold text-slate-900">
              {initial ? 'Sửa khách hỏi giá' : '+ Khách hỏi giá nhanh'}
            </h3>
            <p className="text-xs text-slate-500">
              Lưu riêng vào sổ — KHÔNG tạo căn hộ cho đến khi khách chốt.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-slate-100 text-slate-600"
            aria-label="Đóng"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Nút Dán tin nhắn -> AI điền sẵn */}
        {!initial && (
          <div className="space-y-2">
            <button
              type="button"
              onClick={() => setShowAiPaste((v) => !v)}
              className="flex min-h-11 w-full items-center justify-center gap-1.5 rounded-2xl border border-violet-200 bg-violet-50 px-3 text-xs font-extrabold text-violet-800 active:bg-violet-100"
            >
              <Sparkles className="h-4 w-4" />
              {showAiPaste ? 'Ẩn ô dán tin nhắn' : 'Dán tin nhắn (AI Đọc tin khách điền sẵn)'}
            </button>
            {showAiPaste && (
              <div className="rounded-2xl border border-violet-200 bg-violet-50/50 p-3 space-y-2">
                <textarea
                  rows={3}
                  value={pasteText}
                  onChange={(e) => setPasteText(e.target.value)}
                  placeholder="Dán tin nhắn Zalo/Facebook của khách hỏi giá vào đây..."
                  className="w-full rounded-xl border border-violet-200 bg-white p-2.5 text-sm text-slate-800"
                />
                <button
                  type="button"
                  disabled={aiBusy || !chatAiAvail.available}
                  onClick={() => void handleAnalyzePastedMessage()}
                  title={chatAiAvail.reason}
                  className="flex min-h-11 w-full items-center justify-center gap-1.5 rounded-xl bg-violet-600 text-xs font-extrabold text-white active:bg-violet-700 disabled:opacity-50"
                >
                  {aiBusy ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      AI đang đọc tin nhắn...
                    </>
                  ) : (
                    <>
                      <MessageSquareText className="h-4 w-4" />
                      {chatAiAvail.available
                        ? 'Điền sẵn từ tin nhắn'
                        : chatAiAvail.reason || 'AI chưa sẵn sàng'}
                    </>
                  )}
                </button>
              </div>
            )}
          </div>
        )}

        {/* 1. Tên / Zalo & SĐT + chống trùng realtime */}
        <div className="grid grid-cols-2 gap-2.5">
          <div>
            <label className="mb-1 block text-xs font-bold text-slate-600">Tên khách / Zalo *</label>
            <input
              type="text"
              value={customerName}
              onChange={(e) => setCustomerName(e.target.value)}
              placeholder="Vd: Chị Lan / Lan Rivana"
              className="h-11 w-full rounded-xl border border-slate-300 px-3 text-sm font-bold text-slate-900"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-bold text-slate-600">SĐT (không bắt buộc)</label>
            <input
              type="tel"
              inputMode="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="0909..."
              className="h-11 w-full rounded-xl border border-slate-300 px-3 text-sm font-bold text-slate-900"
            />
          </div>
        </div>

        {/* Cảnh báo chống trùng SĐT */}
        {phoneDuplicate.kind === 'existing_inquiry' && (
          <div className="rounded-2xl border-2 border-amber-300 bg-amber-50 p-3 space-y-2">
            <div className="flex items-start gap-2 text-xs font-bold text-amber-950">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
              <span>{phoneDuplicate.message}</span>
            </div>
            {onOpenExistingInquiry && (
              <button
                type="button"
                onClick={() => onOpenExistingInquiry(phoneDuplicate.inquiry)}
                className="flex min-h-11 w-full items-center justify-center rounded-xl bg-amber-600 text-xs font-extrabold text-white active:bg-amber-700"
              >
                Mở bản ghi cũ của {phoneDuplicate.inquiry.customerName}
              </button>
            )}
          </div>
        )}

        {phoneDuplicate.kind === 'existing_customer' && (
          <div className="rounded-2xl border border-sky-300 bg-sky-50 p-3 space-y-2">
            <div className="flex items-start gap-2 text-xs font-bold text-sky-950">
              <UserCheck className="mt-0.5 h-4 w-4 shrink-0 text-sky-600" />
              <span>{phoneDuplicate.message}</span>
            </div>
            {phoneDuplicate.apartment && onOpenApartment && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenApartment(phoneDuplicate.apartment!.id);
                }}
                className="flex min-h-11 w-full items-center justify-center gap-1.5 rounded-xl border border-sky-300 bg-white text-xs font-extrabold text-sky-800 active:bg-sky-100"
              >
                <Building2 className="h-4 w-4" />
                Mở hồ sơ căn hộ sẵn có
              </button>
            )}
          </div>
        )}

        <div>
          <label className="mb-1 block text-xs font-semibold text-slate-600">
            Tên gợi nhớ Zalo (nếu khác tên khách)
          </label>
          <input
            type="text"
            value={zaloName}
            onChange={(e) => setZaloName(e.target.value)}
            placeholder="Để trống sẽ dùng Tên khách"
            className="h-11 w-full rounded-xl border border-slate-200 px-3 text-sm text-slate-800"
          />
        </div>

        {/* 2. Hỏi về & Máy/Gói + Giá đã báo */}
        <div>
          <label className="mb-1.5 block text-xs font-bold text-slate-600">Hỏi về</label>
          <div className="flex flex-wrap gap-1.5">
            {INTEREST_OPTIONS.map((opt) => (
              <button
                key={opt}
                type="button"
                onClick={() => setInterestType(opt)}
                className={`min-h-11 rounded-xl border px-3 text-xs font-extrabold ${
                  interestType === opt
                    ? 'border-sky-600 bg-sky-600 text-white'
                    : 'border-slate-200 bg-white text-slate-700'
                }`}
              >
                {INQUIRY_INTEREST_LABELS[opt]}
              </button>
            ))}
          </div>
        </div>

        {interestType === 'may_moi' && machineProducts.length > 0 && (
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-600">
              Chọn mẫu máy (tự điền giá bán app)
            </label>
            <select
              value={machineProductId}
              onChange={(e) => handleSelectMachineProduct(e.target.value)}
              className="h-11 w-full rounded-xl border border-slate-300 bg-white px-3 text-xs font-bold text-slate-800"
            >
              <option value="">-- Nhập tay tên máy bên dưới --</option>
              {machineProducts.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.brand} {p.model} — {formatMoney(p.sellingPrice)}
                </option>
              ))}
            </select>
          </div>
        )}

        {(interestType === 'goi_dich_vu' || interestType === 'thay_loi') && packages.length > 0 && (
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-600">
              Chọn gói dịch vụ (tự điền giá app)
            </label>
            <select
              value={packageId}
              onChange={(e) => handleSelectPackage(e.target.value)}
              className="h-11 w-full rounded-xl border border-slate-300 bg-white px-3 text-xs font-bold text-slate-800"
            >
              <option value="">-- Nhập tay bên dưới --</option>
              {packages.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} — {formatMoney(p.price)}
                </option>
              ))}
            </select>
          </div>
        )}

        <div className="grid grid-cols-2 gap-2.5">
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-600">Máy / Gói quan tâm</label>
            <input
              type="text"
              value={interestLabel}
              onChange={(e) => setInterestLabel(e.target.value)}
              placeholder="Vd: Karofi U95 / Bộ 3 lõi"
              className="h-11 w-full rounded-xl border border-slate-300 px-3 text-sm font-semibold text-slate-900"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-600">Giá đã báo (đ)</label>
            <input
              type="number"
              inputMode="numeric"
              value={quotedPriceInput}
              onChange={(e) => setQuotedPriceInput(e.target.value)}
              placeholder="5200000"
              className="h-11 w-full rounded-xl border border-slate-300 px-3 text-sm font-extrabold text-sky-800"
            />
          </div>
        </div>

        {/* 3. Nguồn khách (có nhóm đăng bài 14 ngày 6D, NGT, Khách cũ GT, Khác) */}
        <div className="space-y-2">
          <label className="block text-xs font-bold text-slate-600">Nguồn khách</label>
          <div className="flex flex-wrap gap-1.5">
            {SOURCE_OPTIONS.map((sk) => (
              <button
                key={sk}
                type="button"
                onClick={() => setSourceKind(sk)}
                className={`min-h-11 rounded-xl border px-3 text-xs font-bold ${
                  sourceKind === sk
                    ? 'border-emerald-600 bg-emerald-600 text-white'
                    : 'border-slate-200 bg-white text-slate-700'
                }`}
              >
                {INQUIRY_SOURCE_LABELS[sk]}
              </button>
            ))}
          </div>

          {sourceKind === 'nhom_dang_bai' && recentGroups14d.length > 0 && (
            <div className="space-y-1">
              <div className="text-[11px] font-semibold text-slate-500">
                Nhóm vừa đăng trong 14 ngày:
              </div>
              <div className="flex flex-wrap gap-1.5">
                {recentGroups14d.map((g) => (
                  <button
                    key={g.groupId}
                    type="button"
                    onClick={() => {
                      setSourceGroupId(g.groupId);
                      setSourceGroupName(g.groupName);
                    }}
                    className={`min-h-11 rounded-xl border px-2.5 text-xs font-bold ${
                      sourceGroupId === g.groupId
                        ? 'border-sky-600 bg-sky-50 text-sky-900'
                        : 'border-slate-200 bg-slate-50 text-slate-700'
                    }`}
                  >
                    {g.groupName}
                  </button>
                ))}
              </div>
            </div>
          )}

          {sourceKind === 'nguoi_gioi_thieu' && referrers.length > 0 && (
            <select
              value={referrerId}
              onChange={(e) => {
                const rid = e.target.value;
                setReferrerId(rid);
                const found = referrers.find((r) => r.id === rid);
                setReferrerName(found?.name ?? '');
              }}
              className="h-11 w-full rounded-xl border border-slate-300 bg-white px-3 text-xs font-bold text-slate-800"
            >
              <option value="">-- Chọn người giới thiệu --</option>
              {referrers.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name} {r.phone ? `(${r.phone})` : ''}
                </option>
              ))}
            </select>
          )}

          {sourceKind === 'khach_cu_gioi_thieu' && (
            <input
              type="text"
              value={referrerName}
              onChange={(e) => setReferrerName(e.target.value)}
              placeholder="Tên / căn khách cũ giới thiệu..."
              className="h-11 w-full rounded-xl border border-slate-300 px-3 text-sm text-slate-800"
            />
          )}
        </div>

        {/* 4. Khu vực / Tòa + Ghi chú */}
        <div className="grid grid-cols-2 gap-2.5">
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-600">Khu vực / Tòa nhà</label>
            <input
              type="text"
              value={areaOrBuilding}
              onChange={(e) => setAreaOrBuilding(e.target.value)}
              placeholder="Vd: Rivana / Opal"
              className="h-11 w-full rounded-xl border border-slate-200 px-3 text-sm text-slate-800"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-600">Mã căn (nếu có)</label>
            <input
              type="text"
              value={unitCodeHint}
              onChange={(e) => setUnitCodeHint(e.target.value)}
              placeholder="Vd: A1.12.05"
              className="h-11 w-full rounded-xl border border-slate-200 px-3 text-sm text-slate-800"
            />
          </div>
        </div>

        <div>
          <label className="mb-1 block text-xs font-semibold text-slate-600">Ghi chú</label>
          <textarea
            rows={2}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Khách đang phân vân, hẹn cuối tuần xem lại..."
            className="w-full rounded-xl border border-slate-200 p-2.5 text-sm text-slate-800"
          />
        </div>

        <button
          type="button"
          disabled={saving || (phoneDuplicate.kind === 'existing_inquiry' && !initial)}
          onClick={() => void handleSave()}
          className="flex h-12 w-full items-center justify-center gap-2 rounded-2xl bg-sky-600 text-sm font-extrabold text-white shadow-sm active:bg-sky-700 disabled:opacity-50"
        >
          <Check className="h-5 w-5" />
          {saving ? 'Đang lưu...' : initial ? 'Lưu thay đổi' : 'Lưu vào Sổ khách hỏi giá'}
        </button>
      </div>
    </div>
  );
}
