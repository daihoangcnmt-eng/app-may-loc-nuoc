import { useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  ArrowLeft,
  Check,
  CheckCircle2,
  ExternalLink,
  Eye,
  EyeOff,
  FileSpreadsheet,
  FileUp,
  MessageCircle,
  Pencil,
  Plus,
  Scale,
  Search,
  ShoppingBag,
  Sparkles,
  Store,
  TrendingDown,
  TrendingUp,
  X,
} from 'lucide-react';
import { db } from '../db/database';
import type {
  MachineProduct,
  MachineProductStatus,
  MachineType,
  Material,
} from '../types/models';
import {
  ALL_MACHINE_TYPES,
  filterMachineModelPresets,
  findMachineModelPreset,
  MACHINE_BRAND_CHIPS,
  MACHINE_TYPE_LABEL_MAP,
  MACHINE_MODEL_PRESETS,
} from '../data/machinePresets';
import { formatDateVN, formatMoney, todayISO } from '../utils/format';
import {
  buildAppliedDealerQuoteUpdates,
  buildAppliedWebJsonUpdates,
  composeMachineQuoteMessage,
  computeMachineProductMetrics,
  extractDealerQuoteRowsFromAoA,
  filterAndSortMachineProducts,
  formatMachineProductSpecs,
  getProductPhuongAnhUrl,
  isDealerQuoteStale,
  parseCsvToRows,
  previewDealerQuoteImport,
  previewWebJsonImport,
  recommendMachinesForConsultation,
  type ConsultationCriteria,
  type DealerQuoteImportPreviewItem,
  type HotColdPref,
  type HouseholdSize,
  type PlacementPref,
  type WaterSourceType,
  type WebJsonImportPreview,
} from '../utils/machineCatalogEngine';
import { getLocalDeviceId, newUUID } from '../utils/uuid';
import { MessageSheet } from './MessageSheet';
import type { InquiryQuickSeed } from './InquiryQuickFormModal';

export type MachineCatalogSubTab = 'catalog' | 'consult' | 'import';

interface MachineCatalogViewProps {
  initialTab?: MachineCatalogSubTab;
  preselectedApartmentId?: string;
  onBack: () => void;
  onSellMachine: (params: { product: MachineProduct; apartmentId?: string }) => void;
  onQuickAddInquiry?: (seed: InquiryQuickSeed) => void;
  onNotify: (msg: string) => void;
}

const BUDGET_PRESETS = [
  { label: 'Dưới 5 triệu', max: 5_000_000 },
  { label: '5 – 8 triệu', max: 8_000_000 },
  { label: '8 – 12 triệu', max: 12_000_000 },
  { label: 'Trên 12 triệu', max: 30_000_000 },
  { label: 'Không giới hạn', max: 0 },
];

const WATER_SOURCES: Array<{ key: WaterSourceType; label: string }> = [
  { key: 'nuoc_may', label: 'Nước máy' },
  { key: 'chung_cu', label: 'Chung cư' },
  { key: 'nuoc_gieng', label: 'Nước giếng' },
  { key: 'nhiem_phen', label: 'Nhiễm phèn' },
  { key: 'nuoc_cung', label: 'Nước cứng' },
];

const HOUSEHOLD_SIZES: Array<{ key: HouseholdSize; label: string }> = [
  { key: '1_2', label: '1 – 2 người' },
  { key: '3_5', label: '3 – 5 người' },
  { key: '6_plus', label: '6+ người' },
];

const PLACEMENT_OPTIONS: Array<{ key: PlacementPref; label: string }> = [
  { key: 'de_gam', label: 'Để gầm bếp' },
  { key: 'co_tu', label: 'Tủ đứng' },
  { key: 'khong_quan_trong', label: 'Sao cũng được' },
];

const HOT_COLD_OPTIONS: Array<{ key: HotColdPref; label: string }> = [
  { key: 'khong', label: 'Chỉ nước lọc nguội' },
  { key: 'nong_nguoi', label: 'Nóng – Nguội' },
  { key: 'nong_lanh', label: 'Nóng – Lạnh – Nguội' },
];

export function MachineCatalogView({
  initialTab = 'catalog',
  preselectedApartmentId,
  onBack,
  onSellMachine,
  onQuickAddInquiry,
  onNotify,
}: MachineCatalogViewProps) {
  const products =
    useLiveQuery(() => db.machineProducts.filter((p) => !p.deleted).toArray(), []) ?? [];
  const materials =
    useLiveQuery(() => db.materials.filter((m) => !m.deleted).toArray(), []) ?? [];
  const packages =
    useLiveQuery(() => db.packages.filter((p) => !p.deleted).toArray(), []) ?? [];
  const templates =
    useLiveQuery(() => db.templates.filter((t) => !t.deleted).toArray(), []) ?? [];
  const preselectedApt = useLiveQuery(
    () => (preselectedApartmentId ? db.apartments.get(preselectedApartmentId) : undefined),
    [preselectedApartmentId]
  );

  const today = todayISO();
  const [subTab, setSubTab] = useState<MachineCatalogSubTab>(initialTab);
  const [customerMode, setCustomerMode] = useState(false);

  // Bộ lọc danh mục
  const [searchQuery, setSearchQuery] = useState('');
  const [brandFilter, setBrandFilter] = useState('all');
  const [typeFilter, setTypeFilter] = useState<'all' | MachineType>('all');
  const [priceFilter, setPriceFilter] = useState<'all' | 'under_5m' | '5m_8m' | '8m_12m' | 'over_12m'>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | MachineProductStatus>('dang_ban');

  // So sánh 2-3 máy
  const [compareIds, setCompareIds] = useState<string[]>([]);
  const [showCompareModal, setShowCompareModal] = useState(false);

  // Modal thêm / sửa máy bán
  const [editingProduct, setEditingProduct] = useState<MachineProduct | 'new' | null>(null);

  // Gửi báo giá qua MessageSheet (Nhắn 2 chạm) + lưu vào Sổ khách hỏi giá (Chặng 6E-1)
  const [quoteMessageTarget, setQuoteMessageTarget] = useState<{
    product: MachineProduct;
    subtitle: string;
    initialMessage: string;
  } | null>(null);

  // Tư vấn bán máy
  const [consult, setConsult] = useState<ConsultationCriteria>({
    budgetMax: 8_000_000,
    waterSource: 'chung_cu',
    peopleCount: '3_5',
    placement: 'de_gam',
    needHotCold: 'khong',
    preferIonKiem: false,
  });

  // Nhập file JSON crawl & Báo giá đại lý CSV/Excel
  const jsonInputRef = useRef<HTMLInputElement | null>(null);
  const csvInputRef = useRef<HTMLInputElement | null>(null);
  const [webPreview, setWebPreview] = useState<WebJsonImportPreview | null>(null);
  const [selectedWebIds, setSelectedWebIds] = useState<Set<string>>(new Set());
  const [csvPreview, setCsvPreview] = useState<DealerQuoteImportPreviewItem[] | null>(null);
  const [selectedCsvIds, setSelectedCsvIds] = useState<Set<string>>(new Set());
  const [csvQuoteDate, setCsvQuoteDate] = useState(today);
  const [importBusy, setImportBusy] = useState(false);

  const availableBrands = useMemo(() => {
    const set = new Set<string>();
    for (const p of products) {
      if (p.brand?.trim()) set.add(p.brand.trim());
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'vi'));
  }, [products]);

  const filteredProducts = useMemo(
    () =>
      filterAndSortMachineProducts(products, {
        query: searchQuery,
        brand: brandFilter,
        machineType: typeFilter,
        priceRange: priceFilter,
        status: customerMode ? 'dang_ban' : statusFilter,
      }),
    [products, searchQuery, brandFilter, typeFilter, priceFilter, statusFilter, customerMode]
  );

  const recommendations = useMemo(
    () => recommendMachinesForConsultation(products, consult, 3),
    [products, consult]
  );

  const compareProducts = useMemo(
    () =>
      compareIds
        .map((id) => products.find((p) => p.id === id))
        .filter((p): p is MachineProduct => Boolean(p)),
    [compareIds, products]
  );

  const machineMaterials = useMemo(
    () => materials.filter((m) => m.group === 'may' && m.active),
    [materials]
  );

  function toggleCompare(productId: string) {
    setCompareIds((prev) => {
      if (prev.includes(productId)) return prev.filter((id) => id !== productId);
      if (prev.length >= 3) {
        onNotify('Chỉ so sánh tối đa 3 máy cùng lúc — bỏ chọn 1 máy trước nhé!');
        return prev;
      }
      return [...prev, productId];
    });
  }

  function openQuoteForProduct(product: MachineProduct) {
    const msg = composeMachineQuoteMessage({
      product,
      templates,
    });
    setQuoteMessageTarget({
      product,
      subtitle: `Báo giá ${product.brand} ${product.model}`,
      initialMessage: msg,
    });
  }

  async function handleSeedPresetsQuick() {
    const existingKeys = new Set(products.map((p) => p.model.toUpperCase().replace(/[\s\-_.]+/g, '')));
    const nowISO = new Date().toISOString();
    const deviceId = getLocalDeviceId();
    const toAdd: MachineProduct[] = [];

    for (const preset of MACHINE_MODEL_PRESETS) {
      const k = preset.model.toUpperCase().replace(/[\s\-_.]+/g, '');
      if (existingKeys.has(k)) continue;
      toAdd.push({
        id: newUUID(),
        brand: preset.brand,
        model: preset.model,
        fullName: `Máy lọc nước ${preset.brand} ${preset.model} (${MACHINE_TYPE_LABEL_MAP[preset.machineType]})`,
        machineType: preset.machineType,
        coreCount: preset.coreCount ?? (preset.machineType === 'nong_lanh' ? 10 : 9),
        warranty: '36 tháng chính hãng',
        dealerPrice: 0,
        sellingPrice: 0,
        status: 'dang_ban',
        missingDealerPrice: true,
        createdAt: nowISO,
        updatedAt: nowISO,
        deviceId,
        deleted: false,
      });
    }

    if (toAdd.length === 0) {
      onNotify('Tất cả 27 model phổ biến đều đã có trong danh mục.');
      return;
    }
    await db.machineProducts.bulkPut(toAdd);
    onNotify(`Đã nạp nhanh ${toAdd.length} model gợi ý (chưa có giá — bạn nhập báo giá hoặc JSON web để cập nhật giá).`);
  }

  async function handleWebJsonFileSelected(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const preview = previewWebJsonImport({ existingProducts: products, crawledData: parsed });
      setWebPreview(preview);
      setSelectedWebIds(
        new Set(preview.allItems.filter((it) => it.selectedByDefault).map((it) => it.previewId))
      );
      onNotify(
        `Đã đọc file: ${preview.newItems.length} mới, ${preview.priceChangedItems.length} đổi giá, ${preview.discontinuedItems.length} không còn trên nguồn.`
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'File JSON không hợp lệ.');
    }
  }

  async function handleApplyWebJson() {
    if (!webPreview || importBusy) return;
    setImportBusy(true);
    try {
      const res = buildAppliedWebJsonUpdates({
        preview: webPreview,
        selectedPreviewIds: selectedWebIds,
        deviceId: getLocalDeviceId(),
        nowISO: new Date().toISOString(),
      });
      if (res.toPut.length === 0) {
        onNotify('Bạn chưa chọn mục nào để áp dụng.');
        return;
      }
      await db.machineProducts.bulkPut(res.toPut);
      setWebPreview(null);
      setSelectedWebIds(new Set());
      onNotify(
        `Đã cập nhật danh mục: +${res.addedCount} mới, ${res.updatedCount} đổi giá/link, ${res.discontinuedCount} ngừng bán!`
      );
      setSubTab('catalog');
    } finally {
      setImportBusy(false);
    }
  }

  async function handleDealerFileSelected(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      let aoa: unknown[][] = [];
      if (file.name.toLowerCase().endsWith('.csv')) {
        const text = await file.text();
        aoa = parseCsvToRows(text);
      } else {
        const XLSX = await import('xlsx');
        const buf = await file.arrayBuffer();
        const wb = XLSX.read(buf, { type: 'array' });
        const firstSheet = wb.Sheets[wb.SheetNames[0]];
        aoa = XLSX.utils.sheet_to_json(firstSheet, { header: 1, defval: '' }) as unknown[][];
      }
      const rows = extractDealerQuoteRowsFromAoA(aoa);
      if (rows.length === 0) {
        onNotify('Không tìm thấy dòng máy nào trong file báo giá (cần cột model / ten_day_du / gia_dai_ly).');
        return;
      }
      const preview = previewDealerQuoteImport({ existingProducts: products, rows });
      setCsvPreview(preview);
      setSelectedCsvIds(
        new Set(preview.filter((x) => x.selectedByDefault).map((x) => x.previewId))
      );
      onNotify(`Đã đọc ${preview.length} dòng báo giá đại lý — kiểm tra và chọn áp dụng bên dưới.`);
    } catch {
      onNotify('Không đọc được file báo giá CSV / Excel.');
    }
  }

  async function handleApplyDealerCsv() {
    if (!csvPreview || importBusy) return;
    setImportBusy(true);
    try {
      const res = buildAppliedDealerQuoteUpdates({
        items: csvPreview,
        selectedPreviewIds: selectedCsvIds,
        quoteDate: csvQuoteDate || today,
        deviceId: getLocalDeviceId(),
        nowISO: new Date().toISOString(),
      });
      if (res.toPut.length === 0) {
        onNotify('Chưa chọn dòng báo giá nào để áp dụng.');
        return;
      }
      await db.machineProducts.bulkPut(res.toPut);
      setCsvPreview(null);
      setSelectedCsvIds(new Set());
      onNotify(`Đã lưu báo giá đại lý: +${res.addedCount} máy mới, ${res.updatedCount} máy cập nhật giá!`);
      setSubTab('catalog');
    } finally {
      setImportBusy(false);
    }
  }

  return (
    <div className="space-y-4 pb-10">
      {/* Thanh Quay lại + Chế độ khách xem */}
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={onBack}
          className="flex h-10 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-sm font-bold text-slate-700 active:bg-slate-50"
        >
          <ArrowLeft className="h-4 w-4" />
          Quay lại
        </button>

        <button
          type="button"
          onClick={() => {
            const next = !customerMode;
            setCustomerMode(next);
            if (next && subTab === 'import') setSubTab('catalog');
            onNotify(
              next
                ? 'Đã bật Chế độ khách xem — ẩn toàn bộ giá nhập & tiền lãi!'
                : 'Đã tắt Chế độ khách xem — hiện lại giá nhập & lãi dự kiến.'
            );
          }}
          className={`flex h-10 items-center gap-1.5 rounded-xl px-3 text-xs font-extrabold transition ${
            customerMode
              ? 'bg-emerald-600 text-white shadow-xs'
              : 'border border-slate-200 bg-white text-slate-700 active:bg-slate-50'
          }`}
        >
          {customerMode ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
          {customerMode ? 'Đang ẩn giá vốn' : 'Chế độ khách xem'}
        </button>
      </div>

      {/* Nhắc đang chọn máy bán cho căn hộ cụ thể */}
      {preselectedApt && (
        <div className="rounded-2xl border border-sky-200 bg-sky-50 px-3.5 py-2.5 text-xs font-bold text-sky-900">
          Đang chọn máy bán / lắp đặt cho căn:{' '}
          <strong>
            {preselectedApt.normalizedUnitCode || preselectedApt.unitCode || preselectedApt.detailAddress}{' '}
            ({preselectedApt.project})
          </strong>
        </div>
      )}

      {/* Thanh chuyển tab con */}
      <div className={`grid gap-1 rounded-2xl bg-slate-200/80 p-1 ${customerMode ? 'grid-cols-2' : 'grid-cols-3'}`}>
        <button
          type="button"
          onClick={() => setSubTab('catalog')}
          className={`flex h-11 items-center justify-center gap-1.5 rounded-xl text-xs font-extrabold ${
            subTab === 'catalog' ? 'bg-white text-sky-700 shadow-xs' : 'text-slate-600'
          }`}
        >
          <Store className="h-4 w-4" />
          Danh mục ({products.filter((p) => p.status === 'dang_ban').length})
        </button>
        <button
          type="button"
          onClick={() => setSubTab('consult')}
          className={`flex h-11 items-center justify-center gap-1.5 rounded-xl text-xs font-extrabold ${
            subTab === 'consult' ? 'bg-white text-sky-700 shadow-xs' : 'text-slate-600'
          }`}
        >
          <Sparkles className="h-4 w-4" />
          Tư vấn chọn máy
        </button>
        {!customerMode && (
          <button
            type="button"
            onClick={() => setSubTab('import')}
            className={`flex h-11 items-center justify-center gap-1.5 rounded-xl text-xs font-extrabold ${
              subTab === 'import' ? 'bg-white text-sky-700 shadow-xs' : 'text-slate-600'
            }`}
          >
            <FileUp className="h-4 w-4" />
            Nhập giá
          </button>
        )}
      </div>

      {/* Thanh nổi So sánh 2–3 máy */}
      {compareProducts.length > 0 && (
        <div className="sticky top-[68px] z-20 flex items-center justify-between gap-2 rounded-2xl border border-sky-300 bg-sky-700 px-3.5 py-2.5 text-white shadow-lg">
          <div className="min-w-0 text-xs font-bold">
            Đang chọn so sánh ({compareProducts.length}/3):{' '}
            <span className="text-sky-100">
              {compareProducts.map((p) => p.model).join(', ')}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {compareProducts.length >= 2 && (
              <button
                type="button"
                onClick={() => setShowCompareModal(true)}
                className="flex h-9 items-center gap-1 rounded-xl bg-white px-3 text-xs font-extrabold text-sky-800"
              >
                <Scale className="h-3.5 w-3.5" />
                So sánh
              </button>
            )}
            <button
              type="button"
              onClick={() => setCompareIds([])}
              className="flex h-9 w-9 items-center justify-center rounded-xl bg-white/15 text-white"
              aria-label="Xóa chọn so sánh"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}

      {/* =================================================================== */}
      {/* TAB 1: DANH MỤC MÁY BÁN                                             */}
      {/* =================================================================== */}
      {subTab === 'catalog' && (
        <div className="space-y-3">
          {!customerMode && (
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setEditingProduct('new')}
                className="flex h-11 flex-1 items-center justify-center gap-1.5 rounded-2xl bg-sky-600 text-xs font-extrabold text-white shadow-xs active:bg-sky-700"
              >
                <Plus className="h-4 w-4" />
                Thêm máy bán
              </button>
              <button
                type="button"
                onClick={() => setSubTab('import')}
                className="flex h-11 shrink-0 items-center justify-center gap-1.5 rounded-2xl border border-emerald-300 bg-emerald-50 px-3 text-xs font-extrabold text-emerald-800 active:bg-emerald-100"
              >
                <FileUp className="h-4 w-4" />
                Nhập JSON / CSV
              </button>
            </div>
          )}

          {/* Tìm kiếm không dấu & Bộ lọc */}
          <div className="space-y-2 rounded-2xl border border-slate-200 bg-white p-3 shadow-2xs">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Tìm hãng, model, loại máy (vd: karofi, u95, nong lanh)..."
                className="h-10 w-full rounded-xl border border-slate-300 bg-slate-50 pl-9 pr-8 text-xs font-semibold"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-slate-400"
                >
                  <X className="h-4 w-4" />
                </button>
              )}
            </div>

            <div className="grid grid-cols-3 gap-1.5">
              <select
                value={brandFilter}
                onChange={(e) => setBrandFilter(e.target.value)}
                className="h-9 rounded-xl border border-slate-200 bg-white px-2 text-[11px] font-bold text-slate-700"
              >
                <option value="all">Mọi hãng</option>
                {availableBrands.map((b) => (
                  <option key={b} value={b}>
                    {b}
                  </option>
                ))}
              </select>

              <select
                value={typeFilter}
                onChange={(e) => setTypeFilter(e.target.value as 'all' | MachineType)}
                className="h-9 rounded-xl border border-slate-200 bg-white px-2 text-[11px] font-bold text-slate-700"
              >
                <option value="all">Mọi loại</option>
                {ALL_MACHINE_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {MACHINE_TYPE_LABEL_MAP[t]}
                  </option>
                ))}
              </select>

              <select
                value={priceFilter}
                onChange={(e) =>
                  setPriceFilter(
                    e.target.value as 'all' | 'under_5m' | '5m_8m' | '8m_12m' | 'over_12m'
                  )
                }
                className="h-9 rounded-xl border border-slate-200 bg-white px-2 text-[11px] font-bold text-slate-700"
              >
                <option value="all">Mọi tầm giá</option>
                <option value="under_5m">&lt; 5 triệu</option>
                <option value="5m_8m">5 – 8 triệu</option>
                <option value="8m_12m">8 – 12 triệu</option>
                <option value="over_12m">&gt; 12 triệu</option>
              </select>
            </div>

            {!customerMode && (
              <div className="flex gap-1.5 pt-0.5">
                {(
                  [
                    { key: 'dang_ban', label: `Đang bán (${products.filter((p) => p.status === 'dang_ban').length})` },
                    { key: 'ngung_ban', label: `Ngừng bán (${products.filter((p) => p.status === 'ngung_ban').length})` },
                    { key: 'all', label: `Tất cả (${products.length})` },
                  ] as const
                ).map((s) => (
                  <button
                    key={s.key}
                    type="button"
                    onClick={() => setStatusFilter(s.key)}
                    className={`rounded-lg px-2.5 py-1 text-[11px] font-extrabold ${
                      statusFilter === s.key
                        ? 'bg-sky-600 text-white'
                        : 'bg-slate-100 text-slate-600'
                    }`}
                  >
                    {s.label}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Trạng thái danh mục trống */}
          {products.length === 0 ? (
            <div className="rounded-3xl border border-slate-200 bg-white p-5 text-center space-y-3">
              <Store className="mx-auto h-10 w-10 text-sky-500" />
              <div className="text-base font-extrabold text-slate-900">
                Chưa có mẫu máy nào trong Danh mục bán
              </div>
              <p className="text-xs text-slate-500 leading-relaxed">
                Bạn có thể nhập file <strong>phuonganh-gia-web.json</strong> (từ script crawl), nhập báo giá đại lý <strong>CSV/Excel</strong>, thêm tay từng máy hoặc nạp nhanh 27 model phổ biến.
              </p>
              {!customerMode && (
                <div className="grid grid-cols-2 gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setSubTab('import')}
                    className="h-11 rounded-xl bg-sky-600 text-xs font-extrabold text-white"
                  >
                    Nhập JSON / CSV
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleSeedPresetsQuick()}
                    className="h-11 rounded-xl border border-sky-200 bg-sky-50 text-xs font-extrabold text-sky-800"
                  >
                    Nạp 27 model mẫu
                  </button>
                </div>
              )}
            </div>
          ) : filteredProducts.length === 0 ? (
            <div className="rounded-3xl border border-slate-200 bg-white p-6 text-center text-sm text-slate-500">
              Không tìm thấy mẫu máy nào khớp bộ lọc.
            </div>
          ) : (
            <div className="space-y-2.5">
              {filteredProducts.map((p) => {
                const metrics = computeMachineProductMetrics(p);
                const stale = isDealerQuoteStale(p.priceUpdatedDate, today);
                const isCompared = compareIds.includes(p.id);
                const paUrl = getProductPhuongAnhUrl(p);

                return (
                  <div
                    key={p.id}
                    className={`rounded-3xl border bg-white p-4 shadow-xs space-y-3 ${
                      p.status === 'ngung_ban'
                        ? 'border-slate-200 opacity-75'
                        : isCompared
                          ? 'border-sky-400 ring-2 ring-sky-100'
                          : 'border-slate-200'
                    }`}
                  >
                    <div className="flex gap-3">
                      {p.imageUrl && (
                        <img
                          src={p.imageUrl}
                          alt={p.model}
                          loading="lazy"
                          onError={(e) => {
                            (e.currentTarget as HTMLImageElement).style.display = 'none';
                          }}
                          className="h-20 w-20 shrink-0 rounded-2xl border border-slate-100 bg-slate-50 object-contain p-1"
                        />
                      )}
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-1">
                          <span className="rounded-lg bg-sky-100 px-2 py-0.5 text-[10px] font-extrabold text-sky-800">
                            {p.brand}
                          </span>
                          <span className="rounded-lg bg-slate-100 px-2 py-0.5 text-[10px] font-bold text-slate-700">
                            {MACHINE_TYPE_LABEL_MAP[p.machineType]}
                          </span>
                          {p.status === 'ngung_ban' && (
                            <span className="rounded-lg bg-rose-100 px-2 py-0.5 text-[10px] font-extrabold text-rose-700">
                              Ngừng bán
                            </span>
                          )}
                          {!customerMode && stale && (
                            <span className="rounded-lg bg-amber-100 px-2 py-0.5 text-[10px] font-extrabold text-amber-900">
                              Báo giá cũ – nên hỏi giá mới
                            </span>
                          )}
                          {!customerMode && (p.dealerPrice <= 0 || p.missingDealerPrice) && (
                            <span className="rounded-lg bg-rose-50 px-2 py-0.5 text-[10px] font-bold text-rose-700 border border-rose-200">
                              Thiếu giá nhập
                            </span>
                          )}
                        </div>
                        <div className="text-sm font-extrabold text-slate-900 leading-snug">
                          {p.fullName || `${p.brand} ${p.model}`}
                        </div>
                        <div className="text-[11px] font-semibold text-slate-500">
                          Mã: <strong className="text-slate-700">{p.model}</strong>
                          {p.coreCount ? ` • ${p.coreCount} lõi` : ''}
                          {p.capacity ? ` • ${p.capacity}` : ''}
                          {p.warranty ? ` • BH ${p.warranty}` : ''}
                        </div>
                      </div>
                    </div>

                    {/* Bảng giá */}
                    <div className="rounded-2xl bg-slate-50 p-3 space-y-1.5 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold text-slate-600">Giá bán trọn gói:</span>
                        <span className="text-base font-black text-sky-700">
                          {p.sellingPrice > 0 ? formatMoney(p.sellingPrice) : 'Chưa đặt giá'}
                        </span>
                      </div>

                      {p.webPrice && p.webPrice > 0 && (
                        <div className="flex items-center justify-between gap-2 text-[11px]">
                          <span className="text-slate-500">Giá web Phương Anh:</span>
                          <span className="font-bold text-slate-700">
                            {formatMoney(p.webPrice)}
                            {metrics.diffVsWebActual !== null && metrics.diffVsWebActual !== 0 && (
                              <span
                                className={`ml-1.5 rounded px-1.5 py-0.5 font-extrabold ${
                                  metrics.diffVsWebActual < 0
                                    ? 'bg-emerald-100 text-emerald-800'
                                    : 'bg-amber-100 text-amber-900'
                                }`}
                              >
                                {metrics.diffVsWebActual < 0
                                  ? `Rẻ hơn ${formatMoney(Math.abs(metrics.diffVsWebActual))}`
                                  : `Cao hơn ${formatMoney(metrics.diffVsWebActual)}`}
                              </span>
                            )}
                          </span>
                        </div>
                      )}

                      {!customerMode && (
                        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200/80 pt-1.5 text-[11px]">
                          <span className="text-slate-500">
                            Giá nhập:{' '}
                            <strong className="text-slate-800">
                              {p.dealerPrice > 0 ? formatMoney(p.dealerPrice) : '—'}
                            </strong>
                            {metrics.dealerPriceDelta !== null && metrics.dealerPriceDelta !== 0 && (
                              <span
                                className={`ml-1 inline-flex items-center font-bold ${
                                  metrics.dealerPriceDelta > 0 ? 'text-rose-600' : 'text-emerald-700'
                                }`}
                              >
                                {metrics.dealerPriceDelta > 0 ? (
                                  <TrendingUp className="mr-0.5 h-3 w-3" />
                                ) : (
                                  <TrendingDown className="mr-0.5 h-3 w-3" />
                                )}
                                {metrics.dealerPriceDelta > 0 ? '+' : ''}
                                {formatMoney(metrics.dealerPriceDelta)}
                              </span>
                            )}
                          </span>
                          <span className="font-extrabold text-emerald-700">
                            Lãi dự kiến: {formatMoney(metrics.expectedProfit)}
                          </span>
                        </div>
                      )}
                    </div>

                    {p.notes && !customerMode && (
                      <p className="text-[11px] text-slate-500 italic">Ghi chú: {p.notes}</p>
                    )}

                    {/* Các nút hành động to dễ bấm 1 tay */}
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => openQuoteForProduct(p)}
                        className="flex h-10 items-center justify-center gap-1.5 rounded-xl bg-sky-600 text-xs font-extrabold text-white active:bg-sky-700"
                      >
                        <MessageCircle className="h-4 w-4" />
                        Gửi báo giá
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          onSellMachine({ product: p, apartmentId: preselectedApartmentId })
                        }
                        className="flex h-10 items-center justify-center gap-1.5 rounded-xl bg-emerald-600 text-xs font-extrabold text-white active:bg-emerald-700"
                      >
                        <ShoppingBag className="h-4 w-4" />
                        Chốt bán / Lắp
                      </button>
                    </div>

                    <div className="flex items-center gap-1.5">
                      <a
                        href={paUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex h-9 flex-1 items-center justify-center gap-1 rounded-xl border border-slate-200 bg-slate-50 text-[11px] font-bold text-slate-700 active:bg-slate-100"
                      >
                        <ExternalLink className="h-3.5 w-3.5 text-sky-600" />
                        Xem trên Phương Anh
                      </a>
                      <button
                        type="button"
                        onClick={() => toggleCompare(p.id)}
                        className={`flex h-9 items-center justify-center gap-1 rounded-xl px-3 text-[11px] font-extrabold ${
                          isCompared
                            ? 'bg-sky-100 text-sky-800 border border-sky-300'
                            : 'border border-slate-200 bg-white text-slate-600'
                        }`}
                      >
                        <Scale className="h-3.5 w-3.5" />
                        {isCompared ? 'Đã chọn' : 'So sánh'}
                      </button>
                      {!customerMode && (
                        <button
                          type="button"
                          onClick={() => setEditingProduct(p)}
                          className="flex h-9 items-center justify-center gap-1 rounded-xl border border-slate-200 bg-white px-3 text-[11px] font-bold text-slate-700 active:bg-slate-50"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                          Sửa
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* =================================================================== */}
      {/* TAB 2: TƯ VẤN BÁN MÁY (5 CÂU HỎI NHANH → GỢI Ý TOP 3 + SO SÁNH)     */}
      {/* =================================================================== */}
      {subTab === 'consult' && (
        <div className="space-y-4">
          <section className="rounded-3xl border border-slate-200 bg-white p-4 shadow-xs space-y-4">
            <div className="flex items-center gap-2">
              <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-sky-100 text-sky-700">
                <Sparkles className="h-5 w-5" />
              </span>
              <div>
                <h2 className="text-base font-extrabold text-slate-900">Hỏi nhanh nhu cầu khách</h2>
                <p className="text-xs text-slate-500">
                  Chọn 5 tiêu chí → app tự xếp hạng 3 mẫu máy phù hợp nhất
                </p>
              </div>
            </div>

            {/* 1. Ngân sách */}
            <div>
              <div className="mb-1.5 text-xs font-extrabold text-slate-700">1. Ngân sách dự kiến</div>
              <div className="flex flex-wrap gap-1.5">
                {BUDGET_PRESETS.map((b) => (
                  <button
                    key={b.label}
                    type="button"
                    onClick={() => setConsult((c) => ({ ...c, budgetMax: b.max }))}
                    className={`rounded-xl px-3 py-2 text-xs font-bold ${
                      consult.budgetMax === b.max
                        ? 'bg-sky-600 text-white'
                        : 'border border-slate-200 bg-slate-50 text-slate-700'
                    }`}
                  >
                    {b.label}
                  </button>
                ))}
              </div>
            </div>

            {/* 2. Nguồn nước */}
            <div>
              <div className="mb-1.5 text-xs font-extrabold text-slate-700">2. Nguồn nước nhà khách</div>
              <div className="flex flex-wrap gap-1.5">
                {WATER_SOURCES.map((w) => (
                  <button
                    key={w.key}
                    type="button"
                    onClick={() => setConsult((c) => ({ ...c, waterSource: w.key }))}
                    className={`rounded-xl px-3 py-2 text-xs font-bold ${
                      consult.waterSource === w.key
                        ? 'bg-sky-600 text-white'
                        : 'border border-slate-200 bg-slate-50 text-slate-700'
                    }`}
                  >
                    {w.label}
                  </button>
                ))}
              </div>
            </div>

            {/* 3. Số người dùng */}
            <div>
              <div className="mb-1.5 text-xs font-extrabold text-slate-700">3. Số người sử dụng</div>
              <div className="grid grid-cols-3 gap-1.5">
                {HOUSEHOLD_SIZES.map((s) => (
                  <button
                    key={s.key}
                    type="button"
                    onClick={() => setConsult((c) => ({ ...c, peopleCount: s.key }))}
                    className={`h-10 rounded-xl text-xs font-bold ${
                      consult.peopleCount === s.key
                        ? 'bg-sky-600 text-white'
                        : 'border border-slate-200 bg-slate-50 text-slate-700'
                    }`}
                  >
                    {s.label}
                  </button>
                ))}
              </div>
            </div>

            {/* 4. Chỗ đặt */}
            <div>
              <div className="mb-1.5 text-xs font-extrabold text-slate-700">4. Vị trí đặt máy</div>
              <div className="grid grid-cols-3 gap-1.5">
                {PLACEMENT_OPTIONS.map((pl) => (
                  <button
                    key={pl.key}
                    type="button"
                    onClick={() => setConsult((c) => ({ ...c, placement: pl.key }))}
                    className={`h-10 rounded-xl text-xs font-bold ${
                      consult.placement === pl.key
                        ? 'bg-sky-600 text-white'
                        : 'border border-slate-200 bg-slate-50 text-slate-700'
                    }`}
                  >
                    {pl.label}
                  </button>
                ))}
              </div>
            </div>

            {/* 5. Nóng lạnh */}
            <div>
              <div className="mb-1.5 text-xs font-extrabold text-slate-700">5. Cần nước nóng / lạnh không?</div>
              <div className="grid grid-cols-3 gap-1.5">
                {HOT_COLD_OPTIONS.map((hc) => (
                  <button
                    key={hc.key}
                    type="button"
                    onClick={() => setConsult((c) => ({ ...c, needHotCold: hc.key }))}
                    className={`min-h-[40px] rounded-xl px-2 text-[11px] font-bold ${
                      consult.needHotCold === hc.key
                        ? 'bg-sky-600 text-white'
                        : 'border border-slate-200 bg-slate-50 text-slate-700'
                    }`}
                  >
                    {hc.label}
                  </button>
                ))}
              </div>
            </div>

            <label className="flex items-center gap-2 rounded-xl bg-slate-50 px-3 py-2 text-xs font-bold text-slate-700">
              <input
                type="checkbox"
                checked={Boolean(consult.preferIonKiem)}
                onChange={(e) => setConsult((c) => ({ ...c, preferIonKiem: e.target.checked }))}
                className="h-4 w-4 rounded accent-sky-600"
              />
              Ưu tiên máy tạo nước ION kiềm (tốt cho sức khỏe)
            </label>
          </section>

          {/* Top 3 gợi ý */}
          <section className="space-y-2.5">
            <div className="flex items-center justify-between px-1">
              <h3 className="text-sm font-extrabold text-slate-900">
                Top {recommendations.length} máy gợi ý phù hợp nhất
              </h3>
              {recommendations.length >= 2 && (
                <button
                  type="button"
                  onClick={() => {
                    setCompareIds(recommendations.map((r) => r.product.id));
                    setShowCompareModal(true);
                  }}
                  className="flex h-8 items-center gap-1 rounded-lg bg-sky-100 px-2.5 text-[11px] font-extrabold text-sky-800"
                >
                  <Scale className="h-3.5 w-3.5" />
                  So sánh {recommendations.length} máy này
                </button>
              )}
            </div>

            {recommendations.length === 0 ? (
              <div className="rounded-3xl border border-slate-200 bg-white p-5 text-center text-xs text-slate-500 space-y-2">
                <div>Danh mục hiện chưa có máy đang bán để gợi ý.</div>
                {!customerMode && (
                  <button
                    type="button"
                    onClick={() => setSubTab('import')}
                    className="h-10 rounded-xl bg-sky-600 px-4 text-xs font-extrabold text-white"
                  >
                    Nhập danh mục máy ngay
                  </button>
                )}
              </div>
            ) : (
              recommendations.map((rec, idx) => {
                const p = rec.product;
                const metrics = computeMachineProductMetrics(p);
                return (
                  <div
                    key={p.id}
                    className={`rounded-3xl border bg-white p-4 shadow-xs space-y-3 ${
                      idx === 0 ? 'border-emerald-400 ring-2 ring-emerald-100' : 'border-slate-200'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            className={`rounded-lg px-2 py-0.5 text-[11px] font-black ${
                              idx === 0
                                ? 'bg-emerald-600 text-white'
                                : 'bg-sky-100 text-sky-800'
                            }`}
                          >
                            #{idx + 1} {idx === 0 ? 'Phù hợp nhất' : 'Gợi ý tốt'}
                          </span>
                          <span className="rounded-lg bg-slate-100 px-2 py-0.5 text-[11px] font-bold text-slate-700">
                            {MACHINE_TYPE_LABEL_MAP[p.machineType]}
                          </span>
                        </div>
                        <div className="mt-1.5 text-base font-extrabold text-slate-900">
                          {p.fullName || `${p.brand} ${p.model}`}
                        </div>
                        <div className="text-xs font-bold text-sky-700">
                          Giá trọn gói: {p.sellingPrice > 0 ? formatMoney(p.sellingPrice) : 'Liên hệ'}
                          {!customerMode && metrics.expectedProfit > 0 && (
                            <span className="ml-2 text-emerald-700">
                              (Lãi {formatMoney(metrics.expectedProfit)})
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    <ul className="space-y-1 rounded-2xl bg-emerald-50/70 p-2.5 text-xs text-emerald-950">
                      {rec.reasons.map((reason) => (
                        <li key={reason} className="flex items-start gap-1.5 font-semibold">
                          <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" />
                          <span>{reason}</span>
                        </li>
                      ))}
                    </ul>

                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => openQuoteForProduct(p)}
                        className="flex h-10 items-center justify-center gap-1.5 rounded-xl bg-sky-600 text-xs font-extrabold text-white active:bg-sky-700"
                      >
                        <MessageCircle className="h-4 w-4" />
                        Gửi báo giá Zalo
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          onSellMachine({ product: p, apartmentId: preselectedApartmentId })
                        }
                        className="flex h-10 items-center justify-center gap-1.5 rounded-xl bg-emerald-600 text-xs font-extrabold text-white active:bg-emerald-700"
                      >
                        <ShoppingBag className="h-4 w-4" />
                        Chốt bán máy này
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </section>
        </div>
      )}

      {/* =================================================================== */}
      {/* TAB 3: NHẬP FILE JSON WEB PHƯƠNG ANH & BÁO GIÁ ĐẠI LÝ CSV/EXCEL      */}
      {/* =================================================================== */}
      {subTab === 'import' && !customerMode && (
        <div className="space-y-4">
          {/* 1. Nhập JSON từ script crawl Phương Anh */}
          <section className="rounded-3xl border border-slate-200 bg-white p-4 shadow-xs space-y-3">
            <div className="flex items-start gap-2.5">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-sky-100 text-sky-700">
                <FileUp className="h-5 w-5" />
              </span>
              <div>
                <h2 className="text-base font-extrabold text-slate-900">
                  1. Nhập giá web Phương Anh (.json)
                </h2>
                <p className="mt-0.5 text-xs text-slate-500 leading-relaxed">
                  Chọn file <code>phuonganh-gia-web.json</code> xuất từ script trên máy tính. App sẽ xem trước máy <strong>Mới / Đổi giá / Ngừng bán</strong>, tuyệt đối không ghi đè giá bán & ghi chú bạn đã tự sửa.
                </p>
              </div>
            </div>

            <input
              ref={jsonInputRef}
              type="file"
              accept=".json,application/json"
              onChange={(e) => void handleWebJsonFileSelected(e)}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => jsonInputRef.current?.click()}
              className="flex h-11 w-full items-center justify-center gap-2 rounded-2xl bg-sky-600 text-xs font-extrabold text-white active:bg-sky-700"
            >
              <FileUp className="h-4 w-4" />
              Chọn file phuonganh-gia-web.json
            </button>

            {/* Màn hình Xem trước JSON */}
            {webPreview && (
              <div className="space-y-3 border-t border-slate-100 pt-3">
                <div className="grid grid-cols-3 gap-1.5 text-center text-xs">
                  <div className="rounded-xl bg-emerald-50 p-2 text-emerald-800">
                    <div className="text-lg font-black">{webPreview.newItems.length}</div>
                    <div className="text-[10px] font-bold">Máy mới</div>
                  </div>
                  <div className="rounded-xl bg-amber-50 p-2 text-amber-900">
                    <div className="text-lg font-black">{webPreview.priceChangedItems.length}</div>
                    <div className="text-[10px] font-bold">Đổi giá nguồn</div>
                  </div>
                  <div className="rounded-xl bg-rose-50 p-2 text-rose-800">
                    <div className="text-lg font-black">{webPreview.discontinuedItems.length}</div>
                    <div className="text-[10px] font-bold">Không còn nguồn</div>
                  </div>
                </div>

                <div className="max-h-72 space-y-1.5 overflow-y-auto pr-1">
                  {[
                    ...webPreview.newItems,
                    ...webPreview.priceChangedItems,
                    ...webPreview.discontinuedItems,
                  ].map((it) => {
                    const checked = selectedWebIds.has(it.previewId);
                    const title =
                      it.incoming?.fullName ||
                      it.existingProduct?.fullName ||
                      it.incoming?.model ||
                      it.existingProduct?.model;
                    return (
                      <label
                        key={it.previewId}
                        className={`flex items-start gap-2 rounded-2xl border p-2.5 text-xs ${
                          it.kind === 'new'
                            ? 'border-emerald-200 bg-emerald-50/50'
                            : it.kind === 'price_changed'
                              ? 'border-amber-200 bg-amber-50/50'
                              : 'border-rose-200 bg-rose-50/50'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) => {
                            setSelectedWebIds((prev) => {
                              const next = new Set(prev);
                              if (e.target.checked) next.add(it.previewId);
                              else next.delete(it.previewId);
                              return next;
                            });
                          }}
                          className="mt-0.5 h-4 w-4 rounded accent-sky-600"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="font-extrabold text-slate-900">{title}</div>
                          <div className="text-[11px] text-slate-600">
                            {it.kind === 'price_changed' && it.oldWebPrice ? (
                              <>
                                {formatMoney(it.oldWebPrice)} →{' '}
                                <strong>{formatMoney(it.newWebPrice || 0)}</strong> •{' '}
                              </>
                            ) : null}
                            {it.summaryNote}
                          </div>
                        </div>
                      </label>
                    );
                  })}
                </div>

                {webPreview.unchangedItems.length > 0 && (
                  <div className="text-[11px] text-slate-500">
                    ({webPreview.unchangedItems.length} máy không đổi giá nguồn sẽ giữ nguyên)
                  </div>
                )}

                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setWebPreview(null)}
                    className="h-10 rounded-xl border border-slate-200 bg-white text-xs font-bold text-slate-600"
                  >
                    Hủy
                  </button>
                  <button
                    type="button"
                    disabled={importBusy || selectedWebIds.size === 0}
                    onClick={() => void handleApplyWebJson()}
                    className="h-10 rounded-xl bg-emerald-600 text-xs font-extrabold text-white disabled:opacity-50"
                  >
                    Áp dụng ({selectedWebIds.size} mục)
                  </button>
                </div>
              </div>
            )}
          </section>

          {/* 2. Nhập Báo giá Đại lý (CSV / Excel) */}
          <section className="rounded-3xl border border-slate-200 bg-white p-4 shadow-xs space-y-3">
            <div className="flex items-start gap-2.5">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-emerald-100 text-emerald-700">
                <FileSpreadsheet className="h-5 w-5" />
              </span>
              <div>
                <h2 className="text-base font-extrabold text-slate-900">
                  2. Nhập báo giá đại lý (.csv / .xlsx)
                </h2>
                <p className="mt-0.5 text-xs text-slate-500 leading-relaxed">
                  Hỗ trợ cột chuẩn: <code>nhom, hang, ten_day_du, model, gia_niem_yet, gia_dai_ly, ghi_chu</code>. Tự lưu lịch sử tăng/giảm giá nhập & đánh dấu dòng thiếu giá đại lý.
                </p>
              </div>
            </div>

            <div>
              <label className="mb-1 block text-xs font-bold text-slate-600">Ngày báo giá</label>
              <input
                type="date"
                value={csvQuoteDate}
                onChange={(e) => setCsvQuoteDate(e.target.value)}
                className="h-10 w-full rounded-xl border border-slate-300 bg-white px-3 text-xs font-bold"
              />
            </div>

            <input
              ref={csvInputRef}
              type="file"
              accept=".csv,.xlsx,.xls"
              onChange={(e) => void handleDealerFileSelected(e)}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => csvInputRef.current?.click()}
              className="flex h-11 w-full items-center justify-center gap-2 rounded-2xl border border-emerald-300 bg-emerald-50 text-xs font-extrabold text-emerald-900 active:bg-emerald-100"
            >
              <FileSpreadsheet className="h-4 w-4 text-emerald-700" />
              Chọn file CSV / Excel báo giá đại lý
            </button>

            {csvPreview && (
              <div className="space-y-2.5 border-t border-slate-100 pt-3">
                <div className="max-h-72 space-y-1.5 overflow-y-auto pr-1">
                  {csvPreview.map((it) => {
                    const checked = selectedCsvIds.has(it.previewId);
                    return (
                      <label
                        key={it.previewId}
                        className={`flex items-start gap-2 rounded-2xl border p-2.5 text-xs ${
                          it.missingDealerPrice
                            ? 'border-rose-200 bg-rose-50/60'
                            : it.kind === 'new'
                              ? 'border-sky-200 bg-sky-50/50'
                              : it.kind === 'price_changed'
                                ? 'border-amber-200 bg-amber-50/60'
                                : 'border-emerald-200 bg-emerald-50/40'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) => {
                            setSelectedCsvIds((prev) => {
                              const next = new Set(prev);
                              if (e.target.checked) next.add(it.previewId);
                              else next.delete(it.previewId);
                              return next;
                            });
                          }}
                          className="mt-0.5 h-4 w-4 rounded accent-emerald-600"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="font-extrabold text-slate-900">
                            {it.row.model} — {it.row.ten_day_du}
                          </div>
                          <div className="text-[11px] text-slate-600">{it.summaryNote}</div>
                        </div>
                      </label>
                    );
                  })}
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setCsvPreview(null)}
                    className="h-10 rounded-xl border border-slate-200 bg-white text-xs font-bold text-slate-600"
                  >
                    Hủy
                  </button>
                  <button
                    type="button"
                    disabled={importBusy || selectedCsvIds.size === 0}
                    onClick={() => void handleApplyDealerCsv()}
                    className="h-10 rounded-xl bg-emerald-600 text-xs font-extrabold text-white disabled:opacity-50"
                  >
                    Lưu ({selectedCsvIds.size} dòng)
                  </button>
                </div>
              </div>
            )}
          </section>
        </div>
      )}

      {/* Modal So sánh 2–3 máy cạnh nhau */}
      {showCompareModal && compareProducts.length >= 2 && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/55 sm:items-center sm:p-3">
          <div className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-t-3xl bg-white p-4 pb-6 shadow-2xl sm:rounded-3xl space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-extrabold text-slate-900">
                So sánh {compareProducts.length} mẫu máy
              </h3>
              <button
                type="button"
                onClick={() => setShowCompareModal(false)}
                className="flex h-9 w-9 items-center justify-center rounded-full bg-slate-100 text-slate-600"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200">
                    <th className="py-2 pr-2 font-bold text-slate-500">Tiêu chí</th>
                    {compareProducts.map((p) => (
                      <th key={p.id} className="min-w-[110px] px-2 py-2 font-extrabold text-slate-900">
                        <div>{p.brand}</div>
                        <div className="text-sky-700">{p.model}</div>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  <tr>
                    <td className="py-2 pr-2 font-bold text-slate-500">Loại máy</td>
                    {compareProducts.map((p) => (
                      <td key={p.id} className="px-2 py-2 font-semibold">
                        {MACHINE_TYPE_LABEL_MAP[p.machineType]}
                      </td>
                    ))}
                  </tr>
                  <tr>
                    <td className="py-2 pr-2 font-bold text-slate-500">Giá bán</td>
                    {compareProducts.map((p) => (
                      <td key={p.id} className="px-2 py-2 font-black text-sky-700">
                        {p.sellingPrice > 0 ? formatMoney(p.sellingPrice) : 'Liên hệ'}
                      </td>
                    ))}
                  </tr>
                  <tr>
                    <td className="py-2 pr-2 font-bold text-slate-500">Giá web PA</td>
                    {compareProducts.map((p) => (
                      <td key={p.id} className="px-2 py-2 font-semibold text-slate-700">
                        {p.webPrice ? formatMoney(p.webPrice) : '—'}
                      </td>
                    ))}
                  </tr>
                  {!customerMode && (
                    <tr>
                      <td className="py-2 pr-2 font-bold text-slate-500">Giá nhập / Lãi</td>
                      {compareProducts.map((p) => {
                        const m = computeMachineProductMetrics(p);
                        return (
                          <td key={p.id} className="px-2 py-2">
                            <div className="text-slate-600">{formatMoney(p.dealerPrice)}</div>
                            <div className="font-extrabold text-emerald-700">
                              +{formatMoney(m.expectedProfit)}
                            </div>
                          </td>
                        );
                      })}
                    </tr>
                  )}
                  <tr>
                    <td className="py-2 pr-2 font-bold text-slate-500">Số lõi</td>
                    {compareProducts.map((p) => (
                      <td key={p.id} className="px-2 py-2 font-semibold">
                        {p.coreCount ? `${p.coreCount} lõi` : '—'}
                      </td>
                    ))}
                  </tr>
                  <tr>
                    <td className="py-2 pr-2 font-bold text-slate-500">Công suất</td>
                    {compareProducts.map((p) => (
                      <td key={p.id} className="px-2 py-2">
                        {p.capacity || '—'}
                      </td>
                    ))}
                  </tr>
                  <tr>
                    <td className="py-2 pr-2 font-bold text-slate-500">Bảo hành</td>
                    {compareProducts.map((p) => (
                      <td key={p.id} className="px-2 py-2">
                        {p.warranty || '—'}
                      </td>
                    ))}
                  </tr>
                  <tr>
                    <td className="py-2 pr-2 font-bold text-slate-500">Thông số</td>
                    {compareProducts.map((p) => (
                      <td key={p.id} className="px-2 py-2 text-[11px] text-slate-600">
                        {formatMachineProductSpecs(p)}
                      </td>
                    ))}
                  </tr>
                  <tr>
                    <td className="py-2 pr-2 font-bold text-slate-500">Chọn</td>
                    {compareProducts.map((p) => (
                      <td key={p.id} className="px-2 py-2 space-y-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            setShowCompareModal(false);
                            openQuoteForProduct(p);
                          }}
                          className="w-full rounded-lg bg-sky-600 py-1.5 text-[11px] font-extrabold text-white"
                        >
                          Báo giá
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setShowCompareModal(false);
                            onSellMachine({ product: p, apartmentId: preselectedApartmentId });
                          }}
                          className="w-full rounded-lg bg-emerald-600 py-1.5 text-[11px] font-extrabold text-white"
                        >
                          Chốt bán
                        </button>
                      </td>
                    ))}
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Modal Thêm / Sửa Mẫu máy bán */}
      {editingProduct && (
        <MachineProductEditorModal
          initial={editingProduct === 'new' ? undefined : editingProduct}
          machineMaterials={machineMaterials}
          onClose={() => setEditingProduct(null)}
          onSaved={(msg) => {
            setEditingProduct(null);
            onNotify(msg);
          }}
        />
      )}

      {/* Sheet Nhắn 2 chạm Gửi báo giá máy qua Zalo + lưu vào Sổ khách hỏi giá */}
      {quoteMessageTarget && (
        <MessageSheet
          titleSubtitle={quoteMessageTarget.subtitle}
          initialMessage={quoteMessageTarget.initialMessage}
          templates={templates}
          packages={packages}
          materials={materials}
          onMessageDispatched={
            onQuickAddInquiry
              ? () => {
                  const p = quoteMessageTarget.product;
                  setQuoteMessageTarget(null);
                  onQuickAddInquiry({
                    interestType: 'may_moi',
                    machineProductId: p.id,
                    interestLabel: `${p.brand} ${p.model}`.trim(),
                    quotedPrice: p.sellingPrice > 0 ? p.sellingPrice : undefined,
                    sourceKind: 'khac',
                  });
                }
              : undefined
          }
          onClose={() => setQuoteMessageTarget(null)}
          onNotify={onNotify}
        />
      )}
    </div>
  );
}

// =========================================================================
// MODAL THÊM / SỬA MÁY BÁN
// =========================================================================
function MachineProductEditorModal({
  initial,
  machineMaterials,
  onClose,
  onSaved,
}: {
  initial?: MachineProduct;
  machineMaterials: Material[];
  onClose: () => void;
  onSaved: (msg: string) => void;
}) {
  const [brand, setBrand] = useState(initial?.brand || 'Karofi');
  const [model, setModel] = useState(initial?.model || '');
  const [fullName, setFullName] = useState(initial?.fullName || '');
  const [machineType, setMachineType] = useState<MachineType>(initial?.machineType || 'ro_de_gam');
  const [coreCount, setCoreCount] = useState(initial?.coreCount ? String(initial.coreCount) : '');
  const [capacity, setCapacity] = useState(initial?.capacity || '');
  const [warranty, setWarranty] = useState(initial?.warranty || '36 tháng chính hãng');
  const [specs, setSpecs] = useState(initial?.specs || '');
  const [dealerPrice, setDealerPrice] = useState(initial?.dealerPrice ? String(initial.dealerPrice) : '');
  const [sellingPrice, setSellingPrice] = useState(initial?.sellingPrice ? String(initial.sellingPrice) : '');
  const [listPrice, setListPrice] = useState(initial?.listPrice ? String(initial.listPrice) : '');
  const [webPrice, setWebPrice] = useState(initial?.webPrice ? String(initial.webPrice) : '');
  const [webUrl, setWebUrl] = useState(initial?.webUrl || '');
  const [imageUrl, setImageUrl] = useState(initial?.imageUrl || '');
  const [thoMonths, setThoMonths] = useState(
    initial?.defaultCoreMonths?.loi_tho ? String(initial.defaultCoreMonths.loi_tho) : ''
  );
  const [cnMonths, setCnMonths] = useState(
    initial?.defaultCoreMonths?.cum_chuc_nang ? String(initial.defaultCoreMonths.cum_chuc_nang) : ''
  );
  const [roMonths, setRoMonths] = useState(
    initial?.defaultCoreMonths?.loi_ro ? String(initial.defaultCoreMonths.loi_ro) : ''
  );
  const [linkedMaterialId, setLinkedMaterialId] = useState(initial?.linkedMaterialId || '');
  const [createStockMaterial, setCreateStockMaterial] = useState(false);
  const [status, setStatus] = useState<MachineProductStatus>(initial?.status || 'dang_ban');
  const [notes, setNotes] = useState(initial?.notes || '');
  const [showPresetList, setShowPresetList] = useState(false);

  const presetMatches = useMemo(() => filterMachineModelPresets(model).slice(0, 6), [model]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const cleanModel = model.trim();
    const cleanBrand = brand.trim() || 'Khác';
    if (!cleanModel) return;

    const nowISO = new Date().toISOString();
    const today = todayISO();
    const deviceId = getLocalDeviceId();
    const dealerNum = Math.max(0, Number(dealerPrice.replace(/[^\d]/g, '')) || 0);
    const sellNum = Math.max(0, Number(sellingPrice.replace(/[^\d]/g, '')) || 0);
    const listNum = Math.max(0, Number(listPrice.replace(/[^\d]/g, '')) || 0);
    const webNum = Math.max(0, Number(webPrice.replace(/[^\d]/g, '')) || 0);

    let finalLinkedMatId = linkedMaterialId || undefined;
    if (!finalLinkedMatId && createStockMaterial) {
      const matId = newUUID();
      await db.materials.put({
        id: matId,
        name: fullName.trim() || `${cleanBrand} ${cleanModel}`,
        group: 'may',
        unit: 'máy',
        minStock: 1,
        importPrice: dealerNum,
        refPrice: sellNum,
        active: true,
        updatedAt: nowISO,
        deviceId,
        deleted: false,
      });
      finalLinkedMatId = matId;
    }

    const hist = [...(initial?.dealerPriceHistory ?? [])];
    if (dealerNum > 0 && (hist.length === 0 || hist[hist.length - 1].dealerPrice !== dealerNum)) {
      hist.push({ date: today, dealerPrice: dealerNum, source: 'manual' });
    }

    const defaultCoreMonths: Partial<Record<'loi_tho' | 'cum_chuc_nang' | 'loi_ro', number>> = {};
    if (Number(thoMonths) > 0) defaultCoreMonths.loi_tho = Number(thoMonths);
    if (Number(cnMonths) > 0) defaultCoreMonths.cum_chuc_nang = Number(cnMonths);
    if (Number(roMonths) > 0) defaultCoreMonths.loi_ro = Number(roMonths);

    const sellingChangedByUser = !initial || sellNum !== initial.sellingPrice || initial.manualSellingPrice;

    const record: MachineProduct = {
      ...(initial ?? {}),
      id: initial?.id ?? newUUID(),
      brand: cleanBrand,
      model: cleanModel,
      fullName: fullName.trim() || `Máy lọc nước ${cleanBrand} ${cleanModel}`,
      machineType,
      coreCount: Number(coreCount) > 0 ? Number(coreCount) : undefined,
      capacity: capacity.trim() || undefined,
      warranty: warranty.trim() || undefined,
      specs: specs.trim() || undefined,
      dealerPrice: dealerNum,
      sellingPrice: sellNum,
      manualSellingPrice: sellNum > 0 ? sellingChangedByUser : initial?.manualSellingPrice,
      listPrice: listNum > 0 ? listNum : undefined,
      webPrice: webNum > 0 ? webNum : undefined,
      webUrl: webUrl.trim() || undefined,
      imageUrl: imageUrl.trim() || undefined,
      defaultCoreMonths: Object.keys(defaultCoreMonths).length > 0 ? defaultCoreMonths : undefined,
      dealerPriceHistory: hist,
      priceUpdatedDate: dealerNum > 0 ? today : initial?.priceUpdatedDate,
      linkedMaterialId: finalLinkedMatId,
      status,
      missingDealerPrice: dealerNum <= 0,
      notes: notes.trim() || undefined,
      createdAt: initial?.createdAt ?? nowISO,
      updatedAt: nowISO,
      deviceId,
      deleted: false,
    };

    await db.machineProducts.put(record);
    onSaved(initial ? `Đã cập nhật máy ${record.model}!` : `Đã thêm máy ${record.model} vào danh mục!`);
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/55 sm:items-center sm:p-3">
      <form
        onSubmit={handleSubmit}
        className="max-h-[92vh] w-full max-w-md overflow-y-auto rounded-t-3xl bg-white p-4 pb-6 shadow-2xl sm:rounded-3xl space-y-3.5"
      >
        <div className="flex items-center justify-between">
          <h3 className="text-base font-extrabold text-slate-900">
            {initial ? `Sửa máy ${initial.model}` : 'Thêm máy bán mới'}
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="flex h-9 w-9 items-center justify-center rounded-full bg-slate-100 text-slate-600"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Hãng (chip chọn nhanh) */}
        <div>
          <label className="mb-1 block text-xs font-bold text-slate-600">Hãng máy</label>
          <div className="mb-1.5 flex flex-wrap gap-1.5">
            {MACHINE_BRAND_CHIPS.map((b) => (
              <button
                key={b}
                type="button"
                onClick={() => setBrand(b)}
                className={`rounded-lg px-2.5 py-1 text-xs font-bold ${
                  brand === b ? 'bg-sky-600 text-white' : 'bg-slate-100 text-slate-700'
                }`}
              >
                {b}
              </button>
            ))}
          </div>
          <input
            type="text"
            value={brand}
            onChange={(e) => setBrand(e.target.value)}
            placeholder="Nhập tên hãng..."
            className="h-10 w-full rounded-xl border border-slate-300 px-3 text-sm font-bold"
          />
        </div>

        {/* Model (có gợi ý từ machinePresets) */}
        <div className="relative">
          <label className="mb-1 block text-xs font-bold text-slate-600">Model *</label>
          <input
            type="text"
            required
            value={model}
            onFocus={() => setShowPresetList(true)}
            onChange={(e) => {
              const v = e.target.value;
              setModel(v);
              setShowPresetList(true);
              const found = findMachineModelPreset(v);
              if (found) {
                setBrand(found.brand);
                setMachineType(found.machineType);
                if (found.coreCount && !coreCount) setCoreCount(String(found.coreCount));
              }
            }}
            placeholder="Vd: KAQ-U95 PRO"
            className="h-10 w-full rounded-xl border border-slate-300 px-3 text-sm font-bold"
          />
          {showPresetList && presetMatches.length > 0 && (
            <div className="mt-1 flex flex-wrap gap-1">
              {presetMatches.map((p) => (
                <button
                  key={p.model}
                  type="button"
                  onClick={() => {
                    setModel(p.model);
                    setBrand(p.brand);
                    setMachineType(p.machineType);
                    if (p.coreCount) setCoreCount(String(p.coreCount));
                    if (!fullName) {
                      setFullName(`Máy lọc nước ${p.brand} ${p.model}`);
                    }
                    setShowPresetList(false);
                  }}
                  className="rounded-lg border border-sky-200 bg-sky-50 px-2 py-1 text-[11px] font-bold text-sky-800"
                >
                  {p.model} ({p.brand})
                </button>
              ))}
            </div>
          )}
        </div>

        <div>
          <label className="mb-1 block text-xs font-bold text-slate-600">Tên đầy đủ hiển thị</label>
          <input
            type="text"
            value={fullName}
            onChange={(e) => setFullName(e.target.value)}
            placeholder="Máy lọc nước Karofi KAQ-U95 PRO 10 lõi..."
            className="h-10 w-full rounded-xl border border-slate-300 px-3 text-xs font-semibold"
          />
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="mb-1 block text-xs font-bold text-slate-600">Loại máy</label>
            <select
              value={machineType}
              onChange={(e) => setMachineType(e.target.value as MachineType)}
              className="h-10 w-full rounded-xl border border-slate-300 bg-white px-2 text-xs font-bold"
            >
              {ALL_MACHINE_TYPES.map((t) => (
                <option key={t} value={t}>
                  {MACHINE_TYPE_LABEL_MAP[t]}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-bold text-slate-600">Trạng thái</label>
            <select
              value={status}
              onChange={(e) => setStatus(e.target.value as MachineProductStatus)}
              className="h-10 w-full rounded-xl border border-slate-300 bg-white px-2 text-xs font-bold"
            >
              <option value="dang_ban">Đang bán</option>
              <option value="ngung_ban">Ngừng bán</option>
            </select>
          </div>
        </div>

        <div className="grid grid-cols-3 gap-2">
          <div>
            <label className="mb-1 block text-[11px] font-bold text-slate-600">Số lõi</label>
            <input
              type="number"
              inputMode="numeric"
              value={coreCount}
              onChange={(e) => setCoreCount(e.target.value)}
              placeholder="10"
              className="h-10 w-full rounded-xl border border-slate-300 px-2.5 text-center text-sm font-bold"
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] font-bold text-slate-600">Công suất</label>
            <input
              type="text"
              value={capacity}
              onChange={(e) => setCapacity(e.target.value)}
              placeholder="20 L/giờ"
              className="h-10 w-full rounded-xl border border-slate-300 px-2.5 text-xs font-semibold"
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] font-bold text-slate-600">Bảo hành</label>
            <input
              type="text"
              value={warranty}
              onChange={(e) => setWarranty(e.target.value)}
              placeholder="36 tháng"
              className="h-10 w-full rounded-xl border border-slate-300 px-2.5 text-xs font-semibold"
            />
          </div>
        </div>

        {/* Giá nhập / Giá bán / Giá web / Niêm yết */}
        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="mb-1 block text-xs font-bold text-slate-600">Giá nhập / Đại lý (đ)</label>
            <input
              type="number"
              inputMode="numeric"
              value={dealerPrice}
              onChange={(e) => setDealerPrice(e.target.value)}
              placeholder="4200000"
              className="h-10 w-full rounded-xl border border-slate-300 px-3 text-sm font-bold"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-bold text-sky-700">Giá bán của mình (đ)</label>
            <input
              type="number"
              inputMode="numeric"
              value={sellingPrice}
              onChange={(e) => setSellingPrice(e.target.value)}
              placeholder="5500000"
              className="h-10 w-full rounded-xl border border-sky-300 bg-sky-50/40 px-3 text-sm font-black text-sky-900"
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] font-bold text-slate-600">Giá web Phương Anh (đ)</label>
            <input
              type="number"
              inputMode="numeric"
              value={webPrice}
              onChange={(e) => setWebPrice(e.target.value)}
              placeholder="5790000"
              className="h-10 w-full rounded-xl border border-slate-300 px-3 text-xs font-bold"
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] font-bold text-slate-600">Giá niêm yết hãng (đ)</label>
            <input
              type="number"
              inputMode="numeric"
              value={listPrice}
              onChange={(e) => setListPrice(e.target.value)}
              placeholder="6900000"
              className="h-10 w-full rounded-xl border border-slate-300 px-3 text-xs font-bold"
            />
          </div>
        </div>

        <div>
          <label className="mb-1 block text-xs font-bold text-slate-600">Thông số nổi bật</label>
          <input
            type="text"
            value={specs}
            onChange={(e) => setSpecs(e.target.value)}
            placeholder="Màng RO Mỹ, hiển thị TDS thông minh, kết nối AioTec..."
            className="h-10 w-full rounded-xl border border-slate-300 px-3 text-xs font-semibold"
          />
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="mb-1 block text-[11px] font-bold text-slate-600">Link web Phương Anh</label>
            <input
              type="url"
              value={webUrl}
              onChange={(e) => setWebUrl(e.target.value)}
              placeholder="https://phuonganhwater.com/..."
              className="h-9 w-full rounded-xl border border-slate-300 px-2.5 text-xs"
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] font-bold text-slate-600">Link ảnh (chỉ lưu URL)</label>
            <input
              type="url"
              value={imageUrl}
              onChange={(e) => setImageUrl(e.target.value)}
              placeholder="https://..."
              className="h-9 w-full rounded-xl border border-slate-300 px-2.5 text-xs"
            />
          </div>
        </div>

        {/* Chu kỳ lõi riêng (tùy chọn) */}
        <div>
          <label className="mb-1 block text-[11px] font-bold text-slate-600">
            Chu kỳ thay lõi riêng (tháng — để trống dùng Cài đặt chung 9/18/24)
          </label>
          <div className="grid grid-cols-3 gap-2">
            <input
              type="number"
              inputMode="numeric"
              value={thoMonths}
              onChange={(e) => setThoMonths(e.target.value)}
              placeholder="Thô (9)"
              className="h-9 rounded-xl border border-slate-300 px-2 text-center text-xs font-bold"
            />
            <input
              type="number"
              inputMode="numeric"
              value={cnMonths}
              onChange={(e) => setCnMonths(e.target.value)}
              placeholder="CN (18)"
              className="h-9 rounded-xl border border-slate-300 px-2 text-center text-xs font-bold"
            />
            <input
              type="number"
              inputMode="numeric"
              value={roMonths}
              onChange={(e) => setRoMonths(e.target.value)}
              placeholder="RO (24)"
              className="h-9 rounded-xl border border-slate-300 px-2 text-center text-xs font-bold"
            />
          </div>
        </div>

        {/* Liên kết Kho vật tư (tự trừ kho khi bán máy) */}
        <div className="rounded-2xl border border-slate-200 bg-slate-50 p-3 space-y-2">
          <label className="block text-[11px] font-bold text-slate-700">
            Liên kết Kho vật tư (tự trừ tồn khi bán / hoàn kho khi hủy)
          </label>
          <select
            value={linkedMaterialId}
            onChange={(e) => setLinkedMaterialId(e.target.value)}
            className="h-9 w-full rounded-xl border border-slate-300 bg-white px-2 text-xs font-semibold"
          >
            <option value="">-- Không theo dõi tồn kho (lấy từ đại lý khi có đơn) --</option>
            {machineMaterials.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
          {!linkedMaterialId && (
            <label className="flex items-center gap-2 text-[11px] font-bold text-sky-800">
              <input
                type="checkbox"
                checked={createStockMaterial}
                onChange={(e) => setCreateStockMaterial(e.target.checked)}
                className="h-4 w-4 rounded accent-sky-600"
              />
              Tự tạo mặt hàng máy này trong Kho vật tư để theo dõi tồn
            </label>
          )}
        </div>

        <div>
          <label className="mb-1 block text-xs font-bold text-slate-600">Ghi chú riêng</label>
          <textarea
            rows={2}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Điểm mạnh khi tư vấn, ưu đãi kèm theo..."
            className="w-full rounded-xl border border-slate-300 p-2.5 text-xs"
          />
        </div>

        {initial?.dealerPriceHistory && initial.dealerPriceHistory.length > 0 && (
          <div className="rounded-xl bg-slate-50 p-2.5 text-[11px] text-slate-600 space-y-1">
            <div className="font-bold text-slate-700">Lịch sử giá nhập:</div>
            {initial.dealerPriceHistory.slice(-4).map((h, i) => (
              <div key={`${h.date}-${i}`} className="flex justify-between">
                <span>{formatDateVN(h.date)}</span>
                <strong>{formatMoney(h.dealerPrice)}</strong>
              </div>
            ))}
          </div>
        )}

        <div className="grid grid-cols-2 gap-2 pt-1">
          <button
            type="button"
            onClick={onClose}
            className="h-11 rounded-xl border border-slate-200 bg-white text-xs font-bold text-slate-600"
          >
            Hủy
          </button>
          <button
            type="submit"
            className="flex h-11 items-center justify-center gap-1.5 rounded-xl bg-sky-600 text-xs font-extrabold text-white active:bg-sky-700"
          >
            <Check className="h-4 w-4" />
            Lưu máy bán
          </button>
        </div>
      </form>
    </div>
  );
}
