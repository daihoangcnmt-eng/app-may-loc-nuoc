import * as XLSX from 'xlsx';
import type {
  Apartment,
  AppSettings,
  Contact,
  Inquiry,
  InventoryItem,
  Job,
  Machine,
  MachineProduct,
  Material,
  MessageTemplate,
  NotebookEntry,
  Referrer,
  ServicePackage,
  SocialPostHistory,
  StockAudit,
  StockMovement,
  TroubleshootingLog,
} from '../types/models.ts';
import { DEFAULT_SETTINGS } from '../data/defaultCatalog.ts';
import {
  CUSTOMER_TAG_LABELS,
  evaluateApartmentTags,
} from './customerTagEngine.ts';
import { getVNDateParts } from './driveBackupLogic.ts';
import {
  CORE_GROUP_LABELS,
  MACHINE_TYPE_LABELS,
  MATERIAL_GROUP_LABELS,
  ROLE_LABELS,
  SERVICE_LABELS,
  SOURCE_LABELS,
  STATUS_LABELS,
} from './format.ts';
import {
  INQUIRY_INTEREST_LABELS,
  INQUIRY_REJECT_REASON_LABELS,
  INQUIRY_SOURCE_LABELS,
  INQUIRY_STATUS_LABELS,
} from './inquiryEngine.ts';
import {
  computeInventorySnapshot,
  computeMonthlyInventoryReport,
  getMovementSignedDelta,
  STOCK_AUDIT_REASON_LABELS,
  STOCK_MOVEMENT_LABELS,
} from './inventoryEngine.ts';
import {
  computePeriodStats,
  getJobStatsDate,
  isFullSetJob,
  resolveJobCustomerSource,
  resolveJobEffectiveRole,
  summarizeReferrers,
} from './statsEngine.ts';
import {
  getEffectivePaymentStatus,
  getJobPaidAmount,
  getJobRemainingDebt,
  getLatestPaymentDate,
  PAYMENT_STATUS_LABELS,
} from './paymentEngine.ts';
import { resolveJobTdsValues } from './tdsEngine.ts';
import { filterAndSortNotebook, sortMessageTemplates } from './templatesNotebookLogic.ts';

export interface FullExcelExportDataset {
  apartments: Apartment[];
  contacts: Contact[];
  machines: Machine[];
  jobs: Job[];
  referrers: Referrer[];
  materials: Material[];
  packages: ServicePackage[];
  templates: MessageTemplate[];
  notebook: NotebookEntry[];
  stockMovements?: StockMovement[];
  stockAudits?: StockAudit[];
  inventory?: InventoryItem[];
  machineProducts?: MachineProduct[];
  troubleshootingLogs?: TroubleshootingLog[];
  socialPostHistory?: SocialPostHistory[];
  inquiries?: Inquiry[];
  settings?: Pick<AppSettings, 'defaultMinStock'>;
  todayISO?: string;
}

/**
 * Tên file xuất Excel theo giờ Việt Nam (Asia/Ho_Chi_Minh):
 * - Xuất toàn bộ: `sao-luu-YYYY-MM-DD-HHmm.xlsx`
 * - Xuất theo kỳ thống kê (nếu truyền suffix): `sao-luu-YYYY-MM-DD-HHmm-thong-ke-<periodKey>.xlsx`
 */
export function buildExcelBackupFilename(
  date: Date = new Date(),
  options?: { periodKey?: string }
): string {
  const p = getVNDateParts(date);
  const base = `sao-luu-${p.year}-${p.month}-${p.day}-${p.hour}${p.minute}`;
  if (options?.periodKey) {
    return `${base}-thong-ke-${options.periodKey}.xlsx`;
  }
  return `${base}.xlsx`;
}

/** Chuyển ngày ISO (YYYY-MM-DD hoặc ISO datetime) sang chuỗi dd/mm/yyyy */
export function formatDateForExcel(iso?: string): string {
  if (!iso) return '';
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return iso;
  return `${m[3]}/${m[2]}/${m[1]}`;
}

function formatApproxDateForExcel(approx?: { isoDate?: string; precision?: string; label?: string }): string {
  if (!approx) return '';
  if (approx.label) return approx.label;
  if (!approx.isoDate) return '';
  if (approx.precision === 'year') return approx.isoDate.slice(0, 4);
  if (approx.precision === 'month') {
    const [y, mo] = approx.isoDate.split('-');
    return `${mo}/${y}`;
  }
  return formatDateForExcel(approx.isoDate);
}

/** Định dạng cột số tiền (#,##0) và độ rộng cột tự động cho 1 sheet */
function finalizeSheet(
  ws: XLSX.WorkSheet,
  headers: string[],
  rows: Array<Array<string | number>>,
  moneyColIndices: number[] = []
): XLSX.WorkSheet {
  const moneySet = new Set(moneyColIndices);
  const colWidths = headers.map((h, ci) => {
    let maxLen = h.length + 2;
    for (const r of rows) {
      const val = r[ci];
      const str = val == null ? '' : String(val);
      const firstLineLen = str.split('\n')[0]?.length ?? 0;
      if (firstLineLen + 2 > maxLen) maxLen = firstLineLen + 2;
    }
    return { wch: Math.min(48, Math.max(10, maxLen)) };
  });
  ws['!cols'] = colWidths;

  if (moneySet.size > 0 && ws['!ref']) {
    const range = XLSX.utils.decode_range(ws['!ref']);
    for (let R = 1; R <= range.e.r; R++) {
      for (const C of moneySet) {
        const addr = XLSX.utils.encode_cell({ r: R, c: C });
        const cell = ws[addr];
        if (cell && typeof cell.v === 'number') {
          cell.z = '#,##0';
        }
      }
    }
  }
  return ws;
}

function createSheetFromAoA(
  headers: string[],
  rows: Array<Array<string | number>>,
  moneyColIndices: number[] = []
): XLSX.WorkSheet {
  const ws = XLSX.utils.aoa_to_sheet([headers, ...rows]);
  return finalizeSheet(ws, headers, rows, moneyColIndices);
}

/**
 * Tạo Workbook Excel (.xlsx) chứa TOÀN BỘ dữ liệu app (8 trang tính):
 * 1. Căn hộ
 * 2. Chủ nhà & Khách thuê
 * 3. Máy lọc nước
 * 4. Công việc
 * 5. Người giới thiệu & HH
 * 6. Vật tư & Gói
 * 7. Tin nhắn mẫu
 * 8. Sổ tay
 */
export function buildFullExportWorkbook(dataset: FullExcelExportDataset): XLSX.WorkBook {
  const apartments = dataset.apartments.filter((x) => !x.deleted);
  const contacts = dataset.contacts.filter((x) => !x.deleted);
  const machines = dataset.machines.filter((x) => !x.deleted);
  const jobs = dataset.jobs.filter((x) => !x.deleted);
  const referrers = dataset.referrers.filter((x) => !x.deleted);
  const materials = dataset.materials.filter((x) => !x.deleted);
  const packages = dataset.packages.filter((x) => !x.deleted);
  const templates = sortMessageTemplates(dataset.templates);
  const notebook = filterAndSortNotebook(dataset.notebook, '');

  const aptById = new Map(apartments.map((a) => [a.id, a]));
  const contactById = new Map(contacts.map((c) => [c.id, c]));
  const refById = new Map(referrers.map((r) => [r.id, r]));

  const wb = XLSX.utils.book_new();

  // 1. Căn hộ
  const exportTodayISO =
    dataset.todayISO ||
    (() => {
      const p = getVNDateParts(new Date());
      return `${p.year}-${p.month}-${p.day}`;
    })();
  const exportSettings: AppSettings = {
    ...DEFAULT_SETTINGS,
    ...(dataset.settings ?? {}),
    id: 'main',
  };
  const aptHeaders = [
    'Mã căn chuẩn hóa',
    'Mã căn gốc',
    'Dự án / Tòa',
    'Địa chỉ chi tiết',
    'Chủ nhà',
    'SĐT Chủ nhà',
    'Người đang thuê',
    'SĐT Khách thuê',
    'Người giới thiệu',
    'Ghi chú',
    'Nhãn',
  ];
  const aptRows = apartments.map((a) => {
    const owner = a.ownerContactId ? contactById.get(a.ownerContactId) : undefined;
    const tenant = a.currentTenantContactId ? contactById.get(a.currentTenantContactId) : undefined;
    const ref = a.defaultReferrerId ? refById.get(a.defaultReferrerId) : undefined;
    const tags = evaluateApartmentTags({
      apartment: a,
      allApartments: apartments,
      machines,
      contacts,
      jobs,
      referrers,
      settings: exportSettings,
      todayISO: exportTodayISO,
    }).effectiveTags;
    return [
      a.normalizedUnitCode || '',
      a.unitCode || '',
      a.project || '',
      a.detailAddress || '',
      owner?.name || '',
      owner?.phone || '',
      tenant?.name || '',
      tenant?.phone || '',
      ref?.name || '',
      a.notes || '',
      tags.map((t) => CUSTOMER_TAG_LABELS[t]).join(', '),
    ];
  });
  XLSX.utils.book_append_sheet(wb, createSheetFromAoA(aptHeaders, aptRows), 'Căn hộ');

  // 2. Chủ nhà & Khách thuê
  const aptsByContact = new Map<string, string[]>();
  for (const a of apartments) {
    const label = a.normalizedUnitCode || a.unitCode || a.detailAddress || a.project;
    const ids = new Set<string>();
    if (a.ownerContactId) ids.add(a.ownerContactId);
    if (a.currentTenantContactId) ids.add(a.currentTenantContactId);
    for (const h of a.occupancyHistory ?? []) ids.add(h.contactId);
    for (const cid of ids) {
      const arr = aptsByContact.get(cid) ?? [];
      if (label && !arr.includes(label)) arr.push(label);
      aptsByContact.set(cid, arr);
    }
  }
  const ctHeaders = [
    'Tên khách hàng',
    'Vai trò',
    'SĐT',
    'Tên Zalo',
    'Nguồn khách',
    'Căn hộ liên quan',
    'Người giới thiệu',
    'Ghi chú',
  ];
  const ctRows = contacts.map((c) => [
    c.name || '',
    ROLE_LABELS[c.role] || c.role,
    c.phone || '',
    c.zaloName || '',
    SOURCE_LABELS[c.source] || c.source,
    (aptsByContact.get(c.id) ?? []).join(', '),
    c.referrerId ? refById.get(c.referrerId)?.name || '' : '',
    c.notes || '',
  ]);
  XLSX.utils.book_append_sheet(wb, createSheetFromAoA(ctHeaders, ctRows), 'Chủ nhà & Khách thuê');

  // 3. Máy lọc nước
  const macHeaders = [
    'Mã căn',
    'Dự án',
    'Hãng máy',
    'Loại máy',
    'Model',
    'Số lõi',
    'Ngày mua / lắp',
    'Mốc lõi thô (ngoài)',
    'Mốc chức năng (ngoài)',
    'Mốc RO (ngoài)',
    'Ghi chú',
  ];
  const macRows = machines.map((m) => {
    const apt = aptById.get(m.apartmentId);
    return [
      apt?.normalizedUnitCode || apt?.unitCode || apt?.detailAddress || '',
      apt?.project || '',
      m.brand || '',
      m.machineType ? MACHINE_TYPE_LABELS[m.machineType] || m.machineType : '',
      m.model || '',
      m.coreCount ?? '',
      formatApproxDateForExcel(m.purchaseDate),
      formatApproxDateForExcel(m.externalLastReplaced?.loi_tho),
      formatApproxDateForExcel(m.externalLastReplaced?.cum_chuc_nang),
      formatApproxDateForExcel(m.externalLastReplaced?.loi_ro),
      m.notes || '',
    ];
  });
  XLSX.utils.book_append_sheet(wb, createSheetFromAoA(macHeaders, macRows), 'Máy lọc nước');

  // 4. Công việc (ngày dd/mm/yyyy, tiền dạng số)
  const sortedJobs = [...jobs].sort((a, b) =>
    getJobStatsDate(b).localeCompare(getJobStatsDate(a))
  );
  const jobHeaders = [
    'STT',
    'Ngày liên hệ',
    'Ngày hẹn',
    'Giờ hẹn',
    'Ngày thi công',
    'Mã căn',
    'Dự án',
    'Khách hàng',
    'SĐT',
    'Vai trò',
    'Nguồn khách',
    'Trạng thái',
    'Loại dịch vụ',
    'Nhóm lõi thay',
    'Vật tư sử dụng',
    'Giá thu (đ)',
    'Giá vốn (đ)',
    'Hoa hồng (đ)',
    'TT Hoa hồng',
    'Ngày trả HH',
    'Lợi nhuận (đ)',
    'Người giới thiệu',
    'Ghi chú',
    'TT Thanh toán',
    'Đã thu (đ)',
    'Còn nợ (đ)',
    'Ngày thu',
    'TDS Nước cấp (ppm)',
    'TDS Nước sau lõi RO (ppm)',
    'TDS Nước sau cụm lõi chức năng (ppm)',
    'Nguyên nhân sự cố',
    'Kết quả kiểm tra',
  ];
  const jobRows = sortedJobs.map((j) => {
    const apt = aptById.get(j.apartmentId);
    const ct = contactById.get(j.contactId);
    const role = resolveJobEffectiveRole(j, aptById, contactById);
    const source = resolveJobCustomerSource(j, contactById);
    const ref = j.referrerId ? refById.get(j.referrerId) : undefined;
    const tds = resolveJobTdsValues(j);
    return [
      j.stt ?? '',
      formatDateForExcel(j.contactDate),
      formatDateForExcel(j.scheduledDate),
      j.scheduledTime || '',
      formatDateForExcel(j.executionDate),
      apt?.normalizedUnitCode || apt?.unitCode || apt?.detailAddress || '',
      apt?.project || '',
      ct?.name || '',
      ct?.phone || '',
      ROLE_LABELS[role] || role,
      SOURCE_LABELS[source] || source,
      STATUS_LABELS[j.status] || j.status,
      (j.serviceTypes ?? []).map((s) => SERVICE_LABELS[s] || s).join(', '),
      (j.coreGroupsReplaced ?? []).map((c) => CORE_GROUP_LABELS[c] || c).join(', '),
      (j.items ?? []).map((it) => `${it.name} x${it.quantity}`).join('; '),
      Number(j.collectedAmount) || 0,
      Number(j.totalCost) || 0,
      Number(j.commissionAmount) || 0,
      j.commissionAmount > 0
        ? j.commissionStatus === 'da_tra'
          ? 'Đã trả'
          : 'Chưa trả'
        : '',
      formatDateForExcel(j.commissionPaidDate),
      Number(j.profit) || 0,
      ref?.name || '',
      j.notes || '',
      PAYMENT_STATUS_LABELS[getEffectivePaymentStatus(j)] || '',
      getJobPaidAmount(j),
      getJobRemainingDebt(j),
      formatDateForExcel(getLatestPaymentDate(j)),
      tds.tdsFeed !== undefined ? tds.tdsFeed : '',
      tds.tdsAfterRo !== undefined ? tds.tdsAfterRo : '',
      tds.tdsAfterFunctional !== undefined ? tds.tdsAfterFunctional : '',
      j.actualCause || '',
      (j.inspectionFindings ?? []).filter(Boolean).join('; '),
    ];
  });
  XLSX.utils.book_append_sheet(
    wb,
    createSheetFromAoA(jobHeaders, jobRows, [15, 16, 17, 20, 24, 25]),
    'Công việc'
  );

  // 5. Người giới thiệu & Hoa hồng
  const refOverview = summarizeReferrers({ referrers, jobs, apartments, contacts });
  const refHeaders = [
    'Tên người giới thiệu',
    'SĐT',
    'Tên Zalo',
    'Cách tính hoa hồng',
    'Giá trị riêng',
    'Tổng khách',
    'Số việc xong',
    'Doanh thu mang lại (đ)',
    'Tổng hoa hồng (đ)',
    'Đã trả (đ)',
    'Còn nợ (đ)',
    'Ghi chú',
  ];
  const refRows = refOverview.summaries.map((s) => [
    s.referrer.name,
    s.referrer.phone || '',
    s.referrer.zaloName || '',
    s.referrer.customCommissionType === 'fixed'
      ? 'Cố định (đ/việc)'
      : s.referrer.customCommissionType === 'percent'
        ? 'Theo % giá thu'
        : 'Mặc định Cài đặt',
    s.referrer.customCommissionValue ?? '',
    s.customerCount,
    s.doneJobs.length,
    s.revenueBrought,
    s.totalCommission,
    s.paidCommission,
    s.unpaidCommission,
    s.referrer.notes || '',
  ]);
  XLSX.utils.book_append_sheet(
    wb,
    createSheetFromAoA(refHeaders, refRows, [7, 8, 9, 10]),
    'Người giới thiệu & HH'
  );

  // 6. Vật tư & Gói dịch vụ
  const catHeaders = [
    'Phân loại',
    'Tên vật tư / Gói',
    'Nhóm / Đối tượng',
    'Giá nhập (đ)',
    'Giá tham khảo / Giá gói (đ)',
    'Thay toàn bộ',
    'Ghi chú / Mô tả',
  ];
  const catRows: Array<Array<string | number>> = [
    ...materials.map((m) => [
      'Vật tư',
      m.name,
      MATERIAL_GROUP_LABELS[m.group] || m.group,
      Number(m.importPrice) || 0,
      Number(m.refPrice) || 0,
      '',
      m.notes || '',
    ]),
    ...packages.map((p) => [
      'Gói dịch vụ',
      p.name,
      p.targetRole === 'chu_nha'
        ? 'Ưu tiên Chủ nhà'
        : p.targetRole === 'khach_thue'
          ? 'Ưu tiên Khách thuê'
          : 'Dùng chung',
      0,
      Number(p.price) || 0,
      p.isFullSet ? 'Có' : 'Không',
      p.description || '',
    ]),
  ];
  XLSX.utils.book_append_sheet(
    wb,
    createSheetFromAoA(catHeaders, catRows, [3, 4]),
    'Vật tư & Gói'
  );

  // 7. Tin nhắn mẫu
  const tplHeaders = ['Thứ tự', 'Loại mẫu', 'Tiêu đề', 'Mô tả', 'Nội dung'];
  const tplRows = templates.map((t, idx) => [
    idx + 1,
    t.isCustom ? 'Tự tạo' : 'Mặc định',
    t.title,
    t.description || '',
    t.body,
  ]);
  XLSX.utils.book_append_sheet(wb, createSheetFromAoA(tplHeaders, tplRows), 'Tin nhắn mẫu');

  // 8. Sổ tay
  const noteHeaders = ['Ghim', 'Tiêu đề', 'Nội dung', 'Cập nhật lúc'];
  const noteRows = notebook.map((n) => [
    n.pinned ? 'Có' : '',
    n.title,
    n.content,
    formatDateForExcel(n.updatedAt),
  ]);
  XLSX.utils.book_append_sheet(wb, createSheetFromAoA(noteHeaders, noteRows), 'Sổ tay');

  // 9. Kho (Tồn kho & Giá vốn bình quân tính từ sổ stockMovements)
  const stockMovements = (dataset.stockMovements ?? []).filter((x) => !x.deleted);
  const stockAudits = (dataset.stockAudits ?? []).filter((x) => !x.deleted);
  const todayStr =
    dataset.todayISO ??
    (() => {
      const p = getVNDateParts(new Date());
      return `${p.year}-${p.month}-${p.day}`;
    })();
  const invSnapshot = computeInventorySnapshot({
    materials,
    stockMovements,
    stockAudits,
    inventory: dataset.inventory,
    jobs,
    packages,
    settings: dataset.settings,
    todayISO: todayStr,
  });
  const matById = new Map(materials.map((m) => [m.id, m]));

  const khoHeaders = [
    'Tên vật tư',
    'Nhóm',
    'Đơn vị',
    'Số tồn',
    'Mức tối thiểu',
    'Giá vốn bình quân (đ)',
    'Giá trị tồn (đ)',
    'Dùng 90 ngày',
    'Nhu cầu việc hẹn',
    'Trạng thái',
  ];
  const statusLabelMap: Record<string, string> = {
    am: 'Tồn âm (cần kiểm tra)',
    het: 'Hết hàng',
    sap_het: 'Sắp hết',
    du: 'Đủ hàng',
    chua_theo_doi: 'Chưa nhập kho',
  };
  const khoRows = invSnapshot.items.map((it) => [
    it.material.name,
    MATERIAL_GROUP_LABELS[it.material.group] || it.material.group,
    it.unit,
    it.stockQty,
    it.minStock,
    it.avgCost,
    it.stockValue,
    it.usedLast90Days,
    it.scheduledDemand,
    statusLabelMap[it.status] || it.status,
  ]);
  XLSX.utils.book_append_sheet(
    wb,
    createSheetFromAoA(khoHeaders, khoRows, [5, 6]),
    'Kho'
  );

  // 10. Sổ nhập xuất (toàn bộ phát sinh stockMovements)
  const sortedMovs = [...stockMovements].sort((a, b) =>
    (b.date || '').localeCompare(a.date || '') ||
    (b.updatedAt || '').localeCompare(a.updatedAt || '')
  );
  const movHeaders = [
    'Ngày',
    'Loại phát sinh',
    'Vật tư',
    'Số lượng (+ / -)',
    'Đơn giá (đ)',
    'Thành tiền (đ)',
    'Nơi mua / NCC',
    'Mã việc / Phiếu',
    'Ghi chú',
  ];
  const movRows = sortedMovs.map((m) => {
    const delta = getMovementSignedDelta(m);
    const unitCost = Number(m.unitCost) || 0;
    return [
      formatDateForExcel(m.date),
      STOCK_MOVEMENT_LABELS[m.type] || m.type,
      matById.get(m.materialId)?.name || m.materialId,
      delta,
      unitCost,
      Math.round(Math.abs(delta) * unitCost),
      m.supplier || '',
      m.jobId ? `Việc ${m.jobId.slice(0, 8)}` : m.receiptId ? `Phiếu ${m.receiptId.slice(0, 8)}` : '',
      m.note || '',
    ];
  });
  XLSX.utils.book_append_sheet(
    wb,
    createSheetFromAoA(movHeaders, movRows, [4, 5]),
    'Sổ nhập xuất'
  );

  // 11. Máy bán (Danh mục máy lọc nước kinh doanh — Chặng 5b)
  const activeProducts = (dataset.machineProducts ?? []).filter((p) => !p.deleted);
  const mpHeaders = [
    'Hãng',
    'Model',
    'Tên đầy đủ',
    'Loại máy',
    'Số lõi',
    'Công suất',
    'Bảo hành',
    'Giá nhập / ĐL (đ)',
    'Giá bán (đ)',
    'Lãi dự kiến (đ)',
    'Giá web PA (đ)',
    'Chênh lệch vs Web (đ)',
    'Trạng thái',
    'Ngày cập nhật giá',
    'Link sản phẩm',
    'Ghi chú',
  ];
  const mpRows: Array<Array<string | number>> = activeProducts.map((p) => {
    const dealer = Number(p.dealerPrice) || 0;
    const selling = Number(p.sellingPrice) || 0;
    const web = Number(p.webPrice) || 0;
    const profit = selling > 0 && dealer > 0 ? selling - dealer : 0;
    const diffWeb = web > 0 && selling > 0 ? selling - web : 0;
    return [
      p.brand || '',
      p.model || '',
      p.fullName || '',
      MACHINE_TYPE_LABELS[p.machineType] || p.machineType,
      p.coreCount ?? '',
      p.capacity || '',
      p.warranty || '',
      dealer,
      selling,
      profit,
      web,
      diffWeb,
      p.status === 'ngung_ban' ? 'Ngừng bán' : 'Đang bán',
      formatDateForExcel(p.priceUpdatedDate),
      p.webUrl || '',
      p.notes || '',
    ];
  });
  XLSX.utils.book_append_sheet(
    wb,
    createSheetFromAoA(mpHeaders, mpRows, [7, 8, 9, 10, 11]),
    'Máy bán'
  );

  // 12. Sổ tay sự cố (Chặng 6B)
  const activeTroubleLogs = (dataset.troubleshootingLogs ?? [])
    .filter((t) => !t.deleted)
    .sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  const troubleHeaders = [
    'Ngày',
    'Hãng máy',
    'Model',
    'Triệu chứng',
    'Nguyên nhân thực tế',
    'Cách xử lý',
    'Vật tư đã dùng',
    'TDS Nước cấp (ppm)',
    'TDS Nước sau lõi RO (ppm)',
    'TDS Nước sau cụm lõi chức năng (ppm)',
  ];
  const troubleRows: Array<Array<string | number>> = activeTroubleLogs.map((t) => {
    const feed = typeof t.tdsFeed === 'number' ? t.tdsFeed : t.tdsIn;
    const afterRo = typeof t.tdsAfterRo === 'number' ? t.tdsAfterRo : t.tdsOut;
    return [
      formatDateForExcel(t.date),
      t.brand || '',
      t.model || '',
      (t.symptoms ?? []).join(', '),
      t.actualCause || '',
      t.resolution || '',
      (t.materialsUsed ?? []).join('; '),
      typeof feed === 'number' ? feed : '',
      typeof afterRo === 'number' ? afterRo : '',
      typeof t.tdsAfterFunctional === 'number' ? t.tdsAfterFunctional : '',
    ];
  });
  XLSX.utils.book_append_sheet(
    wb,
    createSheetFromAoA(troubleHeaders, troubleRows),
    'Sổ tay sự cố'
  );

  // 13. Kiểm kho (mọi lần kiểm kho, chi tiết từng món — Chặng 6C.3)
  const sortedAudits = [...stockAudits].sort((a, b) =>
    (b.completedAt || b.auditDate || '').localeCompare(a.completedAt || a.auditDate || '')
  );
  const auditHeaders = [
    'Ngày kiểm kho',
    'Tháng',
    'Thiết bị',
    'Vật tư',
    'Đơn vị',
    'Tồn app',
    'Số đếm thực tế',
    'Phát sinh máy khác',
    'Mốc chuẩn chốt',
    'Chênh lệch',
    'Giá vốn (đ)',
    'Giá trị chênh lệch (đ)',
    'Lý do',
    'Trạng thái đếm',
    'Ghi chú',
  ];
  const auditRows: Array<Array<string | number>> = [];
  for (const audit of sortedAudits) {
    for (const item of audit.items) {
      auditRows.push([
        formatDateForExcel(audit.auditDate),
        audit.monthKey || audit.auditDate.slice(0, 7),
        audit.deviceName || '',
        item.materialName,
        item.unit,
        item.appQty,
        item.countedQty,
        item.concurrentDelta ?? 0,
        item.finalBaselineQty,
        item.diff,
        item.unitCost,
        item.diffValue,
        item.reason ? STOCK_AUDIT_REASON_LABELS[item.reason] || item.reason : '',
        item.counted ? 'Đã đếm' : 'Giữ số app',
        [
          audit.isInitialBaseline ? 'Mốc ban đầu (không tính hao hụt)' : '',
          item.note || audit.note || '',
        ]
          .filter(Boolean)
          .join(' • '),
      ]);
    }
  }
  XLSX.utils.book_append_sheet(
    wb,
    createSheetFromAoA(auditHeaders, auditRows, [10, 11]),
    'Kiểm kho'
  );

  // 14. Bài đăng nhóm (Chặng 6D)
  const activeSocialPosts = (dataset.socialPostHistory ?? [])
    .filter((p) => !p.deleted && !p.undone)
    .sort((a, b) => (b.postedAt || b.postedDate || '').localeCompare(a.postedAt || a.postedDate || ''));
  const socialHeaders = [
    'Ngày đăng',
    'Nhóm',
    'Nền tảng',
    'Cách đăng',
    'Tiêu đề thẻ',
    'Nội dung',
  ];
  const platformLabelMap: Record<string, string> = {
    zalo: 'Zalo',
    facebook: 'Facebook',
    khac: 'Khác',
  };
  const methodLabelMap: Record<string, string> = {
    share_direct: 'Chia sẻ thẳng',
    open_and_paste: 'Mở nhóm + Dán',
  };
  const socialRows: Array<Array<string | number>> = activeSocialPosts.map((p) => [
    formatDateForExcel(p.postedDate),
    p.groupName || '',
    platformLabelMap[p.platform] || p.platform,
    methodLabelMap[p.methodUsed] || p.methodUsed,
    p.cardTitle || '',
    p.content || '',
  ]);
  XLSX.utils.book_append_sheet(
    wb,
    createSheetFromAoA(socialHeaders, socialRows),
    'Bài đăng nhóm'
  );

  // 15. Khách hỏi giá (Chặng 6E-1)
  const activeInquiries = (dataset.inquiries ?? [])
    .filter((i) => !i.deleted)
    .sort((a, b) =>
      (b.lastContactDate || b.updatedAt || '').localeCompare(a.lastContactDate || a.updatedAt || '')
    );
  const inqHeaders = [
    'Ngày liên hệ cuối',
    'Tên khách',
    'Tên Zalo',
    'SĐT',
    'Hỏi về',
    'Máy / Gói quan tâm',
    'Giá đã báo',
    'Nguồn',
    'Khu vực / Tòa',
    'Trạng thái',
    'Số lần nhắc',
    'Ngày nhắc kế',
    'Lý do từ chối',
    'Ghi chú',
  ];
  const inqRows: Array<Array<string | number>> = activeInquiries.map((i) => [
    formatDateForExcel(i.lastContactDate),
    i.customerName || '',
    i.zaloName || '',
    i.phone || '',
    INQUIRY_INTEREST_LABELS[i.interestType] || i.interestType,
    i.interestLabel || '',
    i.quotedPrice ?? 0,
    i.sourceGroupName
      ? `${INQUIRY_SOURCE_LABELS[i.sourceKind]} (${i.sourceGroupName})`
      : i.referrerName
        ? `${INQUIRY_SOURCE_LABELS[i.sourceKind]} (${i.referrerName})`
        : INQUIRY_SOURCE_LABELS[i.sourceKind] || i.sourceKind,
    [i.unitCodeHint, i.areaOrBuilding].filter(Boolean).join(' • '),
    INQUIRY_STATUS_LABELS[i.status] || i.status,
    i.remindCount || 0,
    formatDateForExcel(i.nextFollowUpDate),
    i.rejectReason
      ? `${INQUIRY_REJECT_REASON_LABELS[i.rejectReason]}${i.rejectNote ? `: ${i.rejectNote}` : ''}`
      : '',
    i.notes || '',
  ]);
  XLSX.utils.book_append_sheet(
    wb,
    createSheetFromAoA(inqHeaders, inqRows, [6]),
    'Khách hỏi giá'
  );

  return wb;
}

/**
 * Xuất Excel Báo cáo Kho Tháng (Nhập – Xuất – Tồn: đầu kỳ + nhập - xuất = cuối kỳ).
 */
export function buildMonthlyInventoryWorkbook(params: {
  monthKey: string;
  materials: Material[];
  stockMovements: StockMovement[];
  stockAudits?: StockAudit[];
  inventory?: InventoryItem[];
}): XLSX.WorkBook {
  const report = computeMonthlyInventoryReport(params);
  const wb = XLSX.utils.book_new();

  const headers = [
    'Vật tư',
    'Nhóm',
    'Đơn vị',
    'Tồn đầu kỳ',
    'Nhập / Hoàn',
    'Xuất / Giảm',
    'Tồn cuối kỳ',
    'Giá vốn BQ (đ)',
    'Giá trị tồn cuối (đ)',
  ];
  const rows: Array<Array<string | number>> = report.rows.map((r) => [
    r.material.name,
    MATERIAL_GROUP_LABELS[r.material.group] || r.material.group,
    r.unit,
    r.openingQty,
    r.inQty,
    r.outQty,
    r.closingQty,
    r.closingAvgCost,
    r.closingValue,
  ]);

  rows.push([
    `TỔNG THÁNG ${params.monthKey}`,
    '',
    '',
    report.totalOpeningQty,
    report.totalInQty,
    report.totalOutQty,
    report.totalClosingQty,
    0,
    report.totalClosingValue,
  ]);

  if (report.monthAuditCount > 0) {
    rows.push([
      `HAO HỤT KIỂM KHO THÁNG ${params.monthKey} (${report.monthAuditCount} lần)`,
      '',
      '',
      0,
      report.monthlySurplusQty,
      report.monthlyShortageQty,
      0,
      0,
      -report.monthlyShortageValue,
    ]);
  }

  XLSX.utils.book_append_sheet(
    wb,
    createSheetFromAoA(headers, rows, [7, 8]),
    `Kho ${params.monthKey}`
  );

  const monthAudits = (params.stockAudits ?? [])
    .filter((a) => !a.deleted && (a.monthKey === params.monthKey || a.auditDate.startsWith(params.monthKey)))
    .sort((a, b) => (b.completedAt || b.auditDate).localeCompare(a.completedAt || a.auditDate));
  if (monthAudits.length > 0) {
    const auditHeaders = [
      'Ngày kiểm kho',
      'Vật tư',
      'Đơn vị',
      'Tồn app',
      'Số đếm',
      'Chênh lệch',
      'Giá vốn (đ)',
      'Giá trị lệch (đ)',
      'Lý do',
    ];
    const auditRows: Array<Array<string | number>> = [];
    for (const a of monthAudits) {
      for (const it of a.items) {
        auditRows.push([
          formatDateForExcel(a.auditDate),
          it.materialName,
          it.unit,
          it.appQty,
          it.countedQty,
          it.diff,
          it.unitCost,
          it.diffValue,
          it.reason ? STOCK_AUDIT_REASON_LABELS[it.reason] || it.reason : '',
        ]);
      }
    }
    XLSX.utils.book_append_sheet(
      wb,
      createSheetFromAoA(auditHeaders, auditRows, [6, 7]),
      'Kiểm kho'
    );
  }
  return wb;
}

/**
 * Xuất Excel thống kê kỳ đang xem (Tháng `YYYY-MM` hoặc Cả năm `YYYY`):
 * - Sheet 1: `Tổng hợp` (KPI tài chính, Khách mới/quay lại, Phân tích Vai trò, Phân tích Nguồn khách)
 * - Sheet 2: `Danh sách việc` (từng việc Đã xong trong kỳ — khớp 100% với thống kê)
 */
export function buildPeriodStatsWorkbook(params: {
  mode: 'month' | 'year';
  periodKey: string;
  jobs: Job[];
  apartments: Apartment[];
  contacts: Contact[];
  packages: ServicePackage[];
}): XLSX.WorkBook {
  const stats = computePeriodStats(params);
  const aptById = new Map(params.apartments.filter((a) => !a.deleted).map((a) => [a.id, a]));
  const contactById = new Map(params.contacts.filter((c) => !c.deleted).map((c) => [c.id, c]));
  const pkgById = new Map(params.packages.filter((p) => !p.deleted).map((p) => [p.id, p]));

  const wb = XLSX.utils.book_new();

  // Sheet 1: Tổng hợp
  const summaryRows: Array<Array<string | number>> = [
    ['Kỳ thống kê', params.mode === 'month' ? `Tháng ${params.periodKey}` : `Năm ${params.periodKey}`, '', ''],
    ['Số việc Đã xong', stats.jobCount, '', ''],
    ['Doanh thu (đ)', stats.revenue, '', ''],
    ['Vốn vật tư (đ)', stats.cost, '', ''],
    ['Hoa hồng giới thiệu (đ)', stats.commission, '', ''],
    ['Lợi nhuận (đ)', stats.profit, '', ''],
    ['Khách mới (số việc)', stats.newCustomerJobs.length, '', ''],
    ['Khách quay lại (số việc)', stats.returningCustomerJobs.length, '', ''],
    ['', '', '', ''],
    ['PHÂN TÍCH BÁN MÁY & DỊCH VỤ', 'Số việc', 'Doanh thu (đ)', 'Lợi nhuận (đ)'],
    [
      'Bán máy mới',
      stats.machineSales.jobCount,
      stats.machineSales.revenue,
      stats.machineSales.profit,
    ],
    [
      'Thay lõi & Dịch vụ',
      stats.serviceOnly.jobCount,
      stats.serviceOnly.revenue,
      stats.serviceOnly.profit,
    ],
    ['', '', '', ''],
    ['PHÂN TÍCH THEO VAI TRÒ', 'Số việc', 'Tỷ lệ thay toàn bộ (%)', 'Lợi nhuận TB (đ)'],
    ...stats.byRole.map((r) => [
      ROLE_LABELS[r.role],
      r.jobCount,
      r.fullSetRate,
      r.avgProfit,
    ]),
    ['', '', '', ''],
    ['PHÂN TÍCH THEO NGUỒN KHÁCH', 'Số việc', 'Doanh thu (đ)', 'Lợi nhuận (đ)'],
    ...stats.bySource.map((s) => [
      SOURCE_LABELS[s.source],
      s.jobCount,
      s.totalRevenue,
      s.totalProfit,
    ]),
  ];
  const summaryHeaders = ['Chỉ tiêu', 'Giá trị / SL', 'Phụ 1', 'Phụ 2'];
  const summaryWs = createSheetFromAoA(summaryHeaders, summaryRows, []);
  // Định dạng tiền cho các ô tiền cụ thể trên Sheet Tổng hợp
  for (const rIdx of [3, 4, 5, 6]) {
    const cell = summaryWs[XLSX.utils.encode_cell({ r: rIdx, c: 1 })];
    if (cell && typeof cell.v === 'number') cell.z = '#,##0';
  }
  XLSX.utils.book_append_sheet(wb, summaryWs, 'Tổng hợp');

  // Sheet 2: Danh sách việc
  const jobHeaders = [
    'STT',
    'Ngày thi công',
    'Ngày liên hệ',
    'Mã căn',
    'Dự án',
    'Khách hàng',
    'Vai trò',
    'Nguồn khách',
    'Loại dịch vụ',
    'Thay toàn bộ',
    'Giá thu (đ)',
    'Giá vốn (đ)',
    'Hoa hồng (đ)',
    'Lợi nhuận (đ)',
    'Ghi chú',
  ];
  const jobRows = stats.jobs.map((j) => {
    const apt = aptById.get(j.apartmentId);
    const ct = contactById.get(j.contactId);
    const role = resolveJobEffectiveRole(j, aptById, contactById);
    const source = resolveJobCustomerSource(j, contactById);
    return [
      j.stt ?? '',
      formatDateForExcel(j.executionDate),
      formatDateForExcel(j.contactDate),
      apt?.normalizedUnitCode || apt?.unitCode || apt?.detailAddress || '',
      apt?.project || '',
      ct?.name || '',
      ROLE_LABELS[role] || role,
      SOURCE_LABELS[source] || source,
      (j.serviceTypes ?? []).map((s) => SERVICE_LABELS[s] || s).join(', '),
      isFullSetJob(j, pkgById) ? 'Có' : 'Không',
      Number(j.collectedAmount) || 0,
      Number(j.totalCost) || 0,
      Number(j.commissionAmount) || 0,
      Number(j.profit) || 0,
      j.notes || '',
    ];
  });
  XLSX.utils.book_append_sheet(
    wb,
    createSheetFromAoA(jobHeaders, jobRows, [10, 11, 12, 13]),
    'Danh sách việc'
  );

  return wb;
}

/** Ghi WorkBook ra mảng byte `.xlsx` chuẩn UTF-8 (mở được bằng Excel và Google Sheets không lỗi font) */
export function workbookToXlsxBytes(wb: XLSX.WorkBook): Uint8Array {
  const out = XLSX.write(wb, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer;
  return new Uint8Array(out);
}

/** Tải file `.xlsx` xuống điện thoại/máy tính */
export function downloadWorkbookAsXlsx(wb: XLSX.WorkBook, filename: string): Uint8Array {
  const bytes = workbookToXlsxBytes(wb);
  const blob = new Blob([bytes.buffer as ArrayBuffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
  return bytes;
}
