import * as XLSX from 'xlsx';
import type {
  Apartment,
  ApproxDate,
  Contact,
  ContactRole,
  CoreGroup,
  CustomerSource,
  InventoryItem,
  Job,
  JobItem,
  JobStatus,
  Machine,
  Material,
  MaterialGroup,
  MergeCandidate,
  NotebookEntry,
  Referrer,
  ReviewFlag,
  ServiceType,
  StockMovement,
} from '../types/models.ts';
import { getLocalDeviceId, newUUID } from './uuid.ts';

export interface FinancialTotals {
  jobCount: number;
  collected: number;
  materialCost: number;
  commission: number;
  costPlusCommission: number;
  profit: number;
}

export interface ExcelRawTotals {
  allRows: {
    count: number;
    sumQ: number;
    sumP: number;
    sumX: number;
    sumR: number;
  };
  doneRows: {
    count: number;
    sumQ: number;
    sumP: number;
    sumX: number;
    sumR: number;
  };
}

export interface ReviewBreakdown {
  thieu_stt: number;
  ngay_bat_thuong: number;
  xong_thieu_loi: number;
  thieu_gia_nhap: number;
  bao_gia_dang_chu: number;
  chua_xong_co_tien: number;
  true_thieu_hoa_hong: number;
  nghi_nguoi_gioi_thieu: number;
  nghi_trung_can: number;
  can_chua_ro_vai_tro: number;
  khach_thieu_sdt: number;
  may_thieu_moc_ro_cn: number;
}

export interface ParsedExcelResult {
  apartments: Apartment[];
  machines: Machine[];
  contacts: Contact[];
  jobs: Job[];
  referrers: Referrer[];
  notebook: NotebookEntry[];
  inventory: InventoryItem[];
  stockMovements: StockMovement[];
  newMaterials: Material[];
  mergeCandidates: MergeCandidate[];
  skippedEmptyRows: number;
  totalsAll: FinancialTotals;
  totalsDone: FinancialTotals;
  excelRawTotals: ExcelRawTotals;
  reviewBreakdown: ReviewBreakdown;
}

function cleanStr(val: unknown): string {
  if (val === null || val === undefined) return '';
  return String(val).replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
}

function toNumber(val: unknown): number | null {
  if (typeof val === 'number' && !Number.isNaN(val)) return val;
  const s = cleanStr(val);
  if (!s) return null;
  const n = Number(s);
  return Number.isNaN(n) ? null : n;
}

export function excelSerialToISO(serial: unknown): string | undefined {
  const n = toNumber(serial);
  if (n === null || n < 30000 || n > 65000) return undefined;
  const utcDays = Math.floor(n - 25569);
  const d = new Date(utcDays * 86400 * 1000);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function stripDiacritics(str: string): string {
  return str
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D');
}

function slugKey(str: string): string {
  return stripDiacritics(str)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** Chuẩn hóa mã căn hộ (ví dụ "a2,23,08", "A22308", "B-09-15", "B0503") → "A2.23.08", "B.09.15", "B.05.03" */
export function normalizeUnitCode(raw: string): string {
  const s = cleanStr(raw).replace(/\n.*/s, '').trim();
  if (!s) return '';

  // Loại trừ các chuỗi mô tả máy hoặc địa chỉ dài không phải mã căn
  const lower = s.toLowerCase();
  if (
    lower.includes('lõi') ||
    lower.includes('đường') ||
    lower.includes('khu phố') ||
    lower.includes('dự án') ||
    lower.includes('gần ') ||
    lower.includes('kdc ') ||
    lower.includes('noxh') ||
    lower.includes('tầng ') ||
    lower.includes('vsip') ||
    lower.includes('mizuki') ||
    lower.includes('lái thiêu') ||
    lower.includes('bình chuẩn') ||
    lower.includes('chơn thành') ||
    lower.includes('lê văn lương') ||
    s.length > 16
  ) {
    return '';
  }

  const upper = s.toUpperCase().replace(/\s+/g, ' ').trim();

  // Dạng có 3 phần rõ ràng: A2.23.08, A2 23 08, a2,23,08, A2-14-08, B.18.15, B-09-15, E11,03, SB24.12
  const m3 = upper.match(/^([A-Z]{1,2}\d?)[\s.,-]+(\d{1,2})[\s.,-]+(\d{1,2})$/);
  if (m3) {
    const block = m3[1];
    const floor = m3[2].padStart(2, '0');
    const room = m3[3].padStart(2, '0');
    return `${block}.${floor}.${room}`;
  }

  // Dạng Block + 4 chữ số liền nhau hoặc tách 1 dấu: A1-1807, A2 1312, A21715, A11807, A22701, B0503, B2711, b2414, A1104
  const mBlock4 = upper.match(/^([A-Z]{1,2}\d?)[\s.,-]*(\d{2})(\d{2})$/);
  if (mBlock4) {
    const block = mBlock4[1];
    const floor = mBlock4[2];
    const room = mBlock4[3];
    return `${block}.${floor}.${room}`;
  }

  // Dạng Block + 2 số + dấu + 2 số: B14.09, B04-13, B26,02, B05.03, C13.08, SB24.12, B15 15
  const m2 = upper.match(/^([A-Z]{1,2})(\d{1,2})[\s.,-]+(\d{2})$/);
  if (m2) {
    const block = m2[1];
    const floor = m2[2].padStart(2, '0');
    const room = m2[3].padStart(2, '0');
    return `${block}.${floor}.${room}`;
  }

  // Dạng E home 4: C1.204, C2 017, C4229
  const mEhome = upper.match(/^([A-Z]\d)[\s.,-]+(\d{3})$/);
  if (mEhome) {
    return `${mEhome[1]}.${mEhome[2]}`;
  }
  const mEhomeCompact = upper.match(/^([A-Z]\d)(\d{3})$/);
  if (mEhomeCompact) {
    return `${mEhomeCompact[1]}.${mEhomeCompact[2]}`;
  }

  return '';
}

function extractMapsLink(detailAddr: string, note: string): { mapsLink?: string; cleanedAddr: string } {
  const urlRe = /(https?:\/\/[^\s]+)/i;
  let mapsLink: string | undefined;
  let cleanedAddr = detailAddr;

  const mAddr = detailAddr.match(urlRe);
  if (mAddr) {
    mapsLink = mAddr[1].trim();
    cleanedAddr = detailAddr.replace(mAddr[1], '').trim();
  } else {
    const mNote = note.match(urlRe);
    if (mNote) {
      mapsLink = mNote[1].trim();
    }
  }
  return { mapsLink, cleanedAddr };
}

function extractSuggestedReferrer(customerRaw: string, noteRaw: string): string | undefined {
  const sources = [customerRaw, noteRaw];
  for (const text of sources) {
    if (!text || !/giới\s*thiệu/i.test(text)) continue;

    // Ưu tiên trong ngoặc: "(zalo Như Quỳnh giới thiệu)", "(a Luân giới thiệu)"
    const paren = text.match(/\(([^)]*giới\s*thiệu[^)]*)\)/i);
    if (paren) {
      const cleaned = paren[1]
        .replace(/giới\s*thiệu.*/i, '')
        .replace(/\bzalo\b/gi, '')
        .trim();
      if (cleaned) return cleaned;
    }

    // Trong ghi chú: "chị hang Tran quận 7 giới thiệu...", "anh Luân giới thiệu", "TRang giới thiệu"
    const before = text.match(/([^,;.\n]+?)\s+giới\s*thiệu/i);
    if (before) {
      const cleaned = before[1]
        .replace(/^\s*-\s*/, '')
        .replace(/\bzalo\b/gi, '')
        .trim();
      if (cleaned) return cleaned;
    }
    return 'Cần kiểm tra người giới thiệu';
  }
  return undefined;
}

interface ParsedCustomerInfo {
  name: string;
  phone?: string;
  zaloName?: string;
  facebookName?: string;
  channel: 'zalo' | 'fb' | 'other';
}

function parseCustomerCell(raw: string): ParsedCustomerInfo {
  let text = cleanStr(raw);
  if (!text) {
    return { name: 'Khách chưa rõ tên', channel: 'other' };
  }

  // 1. Tách SĐT (10 số bắt đầu bằng 0, có thể xen khoảng trắng/dấu phẩy/chấm/gạch)
  let phone: string | undefined;
  const phoneMatch = text.match(/(0\d(?:[\s.,-]*\d){8,9})/);
  if (phoneMatch) {
    const digits = phoneMatch[1].replace(/\D/g, '');
    if (digits.length === 10 && digits.startsWith('0')) {
      phone = digits;
    }
    text = text.replace(phoneMatch[0], ' ');
  }

  // 2. Xác định kênh Zalo / Facebook
  const hasZalo = /zalo/i.test(text);
  const hasFb = /\bfb\b|facebook/i.test(text);
  const channel: 'zalo' | 'fb' | 'other' = hasZalo ? 'zalo' : hasFb ? 'fb' : 'other';

  // Trường hợp có cả FB và Zalo ngăn bởi dấu phẩy (ví dụ: "FB Trang Viên , zalo VŨ Xuân Đạt")
  let zaloName: string | undefined;
  let facebookName: string | undefined;
  if (hasFb && hasZalo && text.includes(',')) {
    const parts = text.split(',').map((p) => p.trim());
    for (const part of parts) {
      if (/zalo/i.test(part)) {
        zaloName = part.replace(/zalo/gi, '').trim();
      } else if (/\bfb\b|facebook/i.test(part)) {
        facebookName = part.replace(/\bfb\b|facebook/gi, '').trim();
      }
    }
  }

  // 3. Làm sạch tên hiển thị
  let cleaned = text
    .replace(/\([^)]*giới\s*thiệu[^)]*\)/gi, ' ')
    .replace(/\(\s*lần\s*\d+\s*\)/gi, ' ')
    .replace(/\(\s*\)/g, ' ')
    .replace(/số\s*của\s*em/gi, ' ')
    .replace(/^\s*(?:zalo|fb|facebook)\s*/i, '')
    // Trường hợp dính liền "zaloThuy Nguyen"
    .replace(/^zalo(?=[A-ZÀ-Ỹa-zà-ỹ])/i, '');

  // Bỏ mã căn dính ở cuối tên khách (ví dụ "Lan Anh A2.07.07", "Đông A118807", "Kiệt b2414")
  cleaned = cleaned
    .replace(/\s+[AB]\d?[\s.,-]*\d{2}[\s.,-]*\d{2,3}\s*$/i, '')
    .replace(/[-–—,\s]+$/g, '')
    .replace(/^[-–—,\s]+/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();

  if (!cleaned) cleaned = cleanStr(raw);

  if (hasZalo && !zaloName) {
    zaloName = cleaned;
  }
  if (hasFb && !facebookName) {
    facebookName = cleaned;
  }

  return {
    name: cleaned,
    phone,
    zaloName,
    facebookName,
    channel,
  };
}

function parseServiceTypes(raw: string): ServiceType[] {
  const s = cleanStr(raw).toLowerCase();
  if (!s) return [];
  const res: ServiceType[] = [];
  if (s.includes('thay lõi')) res.push('thay_loi');
  if (s.includes('sửa chữa') || s.includes('sửa')) res.push('sua_chua');
  if (s.includes('lắp đặt') || s.includes('lắp')) res.push('lap_dat');
  if (s.includes('tư vấn')) res.push('tu_van');
  if (s.includes('bảo hành')) res.push('bao_hanh');
  return res;
}

function parseStatus(raw: string): JobStatus {
  const s = cleanStr(raw).toLowerCase();
  if (s === 'đã xong') return 'da_xong';
  if (s === 'hẹn') return 'hen';
  if (s === 'đợi phản hồi') return 'doi_phan_hoi';
  if (s === 'không phản hồi') return 'khong_phan_hoi';
  if (s === 'hủy' || s === 'huỷ') return 'huy';
  if (s === 'đã báo giá') return 'da_bao_gia';
  return 'moi_lien_he';
}

function parseRole(raw: string): ContactRole {
  const s = cleanStr(raw).toLowerCase();
  if (s.includes('chủ')) return 'chu_nha';
  if (s.includes('thuê')) return 'khach_thue';
  return 'chua_ro';
}

/** Tách ô vật tư dạng "Kangaroo thường 90k (150k)" hoặc nhiều món ngăn bởi "," hoặc "+" */
function parseMaterialCell(raw: string, group: MaterialGroup): { items: JobItem[]; hasMissingImport: boolean } {
  const text = cleanStr(raw);
  if (!text) return { items: [], hasMissingImport: false };

  const segments = text
    .split(/\s*[,+]\s*/)
    .map((s) => s.trim())
    .filter(Boolean);

  const items: JobItem[] = [];
  let hasMissingImport = false;

  for (const seg of segments) {
    let name = seg;
    let importPrice = 0;
    let refPrice = 0;
    let missingImportPrice = false;

    // Trích giá tham khảo trong ngoặc: "(150k)", "( 230k)", "(750k)"
    const refMatch = name.match(/\(\s*(\d+(?:[.,]\d+)?)\s*k\s*\)/i);
    if (refMatch) {
      refPrice = Math.round(Number(refMatch[1].replace(',', '.')) * 1000);
      name = name.replace(refMatch[0], ' ').trim();
    }

    // Kiểm tra dấu "..." báo thiếu giá nhập
    if (/\.{2,}/.test(name)) {
      missingImportPrice = true;
      hasMissingImport = true;
      name = name.replace(/\.{2,}/g, ' ').trim();
    }

    // Trích giá nhập dạng "90k", "585K", "150k"
    const importMatch = name.match(/(\d+(?:[.,]\d+)?)\s*k\b/i);
    if (importMatch) {
      importPrice = Math.round(Number(importMatch[1].replace(',', '.')) * 1000);
      name = name.replace(importMatch[0], ' ').trim();
    } else if (refPrice > 0) {
      missingImportPrice = true;
      hasMissingImport = true;
    }

    name = name.replace(/\s{2,}/g, ' ').replace(/[-–—]+$/, '').trim() || seg;

    items.push({
      name,
      group,
      quantity: 1,
      importPrice,
      refPrice,
      missingImportPrice,
    });
  }

  return { items, hasMissingImport };
}

/** Ánh xạ tên tồn kho ở Trang tính 3 sang vật tư sẵn có trong bảng giá */
function matchInventoryToMaterial(rawName: string, materials: Material[]): Material | undefined {
  const key = slugKey(rawName)
    .replace(/\bkagaroo\b/g, 'kangaroo')
    .replace(/\bfilmtech\b/g, 'filmtec');

  // 1. Khớp các từ khóa đặc trưng rõ ràng từ Trang tính 3
  const rules: Array<{ test: (k: string) => boolean; id: string }> = [
    { test: (k) => k.includes('karofi') && k.includes('smax pro v'), id: 'mat_tho_karofi_smax_prov' },
    { test: (k) => k.includes('karofi') && k.includes('smax pro') && !k.includes('pro v'), id: 'mat_tho_karofi_smax_pro' },
    { test: (k) => k.includes('karofi') && k.includes('duo'), id: 'mat_tho_karofi_duo' },
    { test: (k) => k.includes('kangaroo') && (k.includes('1 2 3') || k.includes('123') || k.includes('tho')) && !k.includes('duc'), id: 'mat_tho_kangaroo_thuong' },
    { test: (k) => k.includes('kangaroo') && k.includes('duc'), id: 'mat_tho_kangaroo_duc' },
    { test: (k) => k.includes('ro') && k.includes('filmtec'), id: 'mat_ro_filmtec' },
    { test: (k) => k.includes('ro') && k.includes('purifim'), id: 'mat_ro_purifim' },
    { test: (k) => k.includes('karofi') && (k.includes('5 6 7 8 9') || k.includes('56789')), id: 'mat_cn_karofi_56789' },
    { test: (k) => k.includes('karofi') && k.includes('hp6 2'), id: 'mat_cn_karofi_hp62' },
    { test: (k) => k.includes('karofi') && k.includes('hp6 0'), id: 'mat_cn_karofi_hp60' },
  ];

  for (const r of rules) {
    if (r.test(key)) {
      const found = materials.find((m) => m.id === r.id);
      if (found) return found;
    }
  }

  // 2. So khớp trực tiếp theo tên chuẩn hóa
  return materials.find((m) => {
    const mk = slugKey(m.name);
    return mk === key || (mk.length >= 6 && (key.includes(mk) || mk.includes(key)));
  });
}

function parseSheet2Notebook(wb: XLSX.WorkBook, nowISO: string, deviceId: string): NotebookEntry[] {
  const sheetName = wb.SheetNames[1];
  if (!sheetName) return [];
  const ws = wb.Sheets[sheetName];
  const rows = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, defval: '', raw: true });

  const guideLines: string[] = [];
  const priceNoteLines: string[] = [];

  for (let i = 0; i < rows.length; i++) {
    const cells = rows[i].map((c) => cleanStr(c)).filter(Boolean);
    if (cells.length === 0) continue;
    const line = cells.join(' — ');
    if (i < 10) {
      guideLines.push(line);
    } else {
      priceNoteLines.push(line);
    }
  }

  const entries: NotebookEntry[] = [];
  if (guideLines.length > 0) {
    entries.push({
      id: newUUID(),
      title: 'Thời gian thay lõi khuyến nghị (Excel)',
      content: guideLines.join('\n'),
      updatedAt: nowISO,
      deviceId,
    });
  }
  if (priceNoteLines.length > 0) {
    entries.push({
      id: newUUID(),
      title: 'Ghi chú giá nhập & báo giá tham khảo (Excel)',
      content: priceNoteLines.join('\n'),
      updatedAt: nowISO,
      deviceId,
    });
  }
  return entries;
}

function parseSheet3Inventory(
  wb: XLSX.WorkBook,
  existingMaterials: Material[],
  fallbackDate: string,
  nowISO: string,
  deviceId: string
): {
  inventory: InventoryItem[];
  stockMovements: StockMovement[];
  newMaterials: Material[];
} {
  const sheetName = wb.SheetNames[2];
  if (!sheetName) return { inventory: [], stockMovements: [], newMaterials: [] };

  const ws = wb.Sheets[sheetName];
  const rows = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, defval: '', raw: true });

  let recordedDate = fallbackDate;
  let inventoryStartIdx = -1;

  // Tìm dòng chứa ngày tồn kho (serial số Excel dạng 46184) ở nửa dưới Trang tính 3
  for (let i = 8; i < rows.length; i++) {
    const first = rows[i][0];
    const iso = excelSerialToISO(first);
    if (iso) {
      recordedDate = iso;
      inventoryStartIdx = i + 1;
      break;
    }
  }

  if (inventoryStartIdx < 0) return { inventory: [], stockMovements: [], newMaterials: [] };

  const allKnownMaterials = [...existingMaterials];
  const newMaterials: Material[] = [];
  const inventory: InventoryItem[] = [];
  const stockMovements: StockMovement[] = [];

  for (let i = inventoryStartIdx; i < rows.length; i++) {
    const rawName = cleanStr(rows[i][0]);
    const qty = toNumber(rows[i][1]);
    const unit = cleanStr(rows[i][2]) || 'cái';
    if (!rawName || qty === null || qty <= 0) continue;

    let mat = matchInventoryToMaterial(rawName, allKnownMaterials);
    if (!mat) {
      const matId = newUUID();
      mat = {
        id: matId,
        name: rawName,
        group: 'phu_kien',
        importPrice: 0,
        refPrice: 0,
        missingImportPrice: true,
        notes: 'Tạo tự động từ tồn kho đầu kỳ (Excel Trang tính 3)',
        active: true,
        updatedAt: nowISO,
        deviceId,
      };
      allKnownMaterials.push(mat);
      newMaterials.push(mat);
    }

    const invId = newUUID();
    inventory.push({
      id: invId,
      materialId: mat.id,
      name: rawName,
      quantity: qty,
      unit,
      minStock: 1,
      recordedDate,
      updatedAt: nowISO,
      deviceId,
    });

    stockMovements.push({
      id: newUUID(),
      materialId: mat.id,
      type: 'dau-ky',
      quantity: qty,
      unitCost: mat.importPrice || 0,
      date: recordedDate,
      note: `Tồn đầu kỳ từ Excel (${rawName} — ${qty} ${unit})`,
      updatedAt: nowISO,
      deviceId,
    });
  }

  return { inventory, stockMovements, newMaterials };
}

/**
 * Hàm phân tích toàn bộ file Excel (dùng chung 100% giữa giao diện app và script verify-import.mjs)
 */
export function parseExcelWorkbook(
  wb: XLSX.WorkBook,
  existingMaterials: Material[],
  options?: { deviceId?: string }
): ParsedExcelResult {
  const nowISO = new Date().toISOString();
  const todayStr = nowISO.slice(0, 10);
  const deviceId = options?.deviceId ?? getLocalDeviceId();

  const ws1 = wb.Sheets[wb.SheetNames[0]];
  if (!ws1) {
    throw new Error('Không tìm thấy Trang tính 1 trong file Excel.');
  }

  const rows1 = XLSX.utils.sheet_to_json<unknown[]>(ws1, { header: 1, defval: '', raw: true });

  const contactsMap = new Map<string, Contact>();
  const apartmentsMap = new Map<string, Apartment>();
  const machinesByApt = new Map<string, Machine[]>();
  const referrersMap = new Map<string, Referrer>();
  const jobs: Job[] = [];

  let skippedEmptyRows = 0;

  const excelRawTotals: ExcelRawTotals = {
    allRows: { count: 0, sumQ: 0, sumP: 0, sumX: 0, sumR: 0 },
    doneRows: { count: 0, sumQ: 0, sumP: 0, sumX: 0, sumR: 0 },
  };

  const meaningfulCols = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 18, 20, 21, 23, 24];

  for (let i = 1; i < rows1.length; i++) {
    const row = rows1[i];
    const hasMeaningful = meaningfulCols.some((idx) => cleanStr(row[idx]) !== '');
    if (!hasMeaningful) {
      skippedEmptyRows++;
      continue;
    }

    const excelRowNum = i + 1;
    const sttNum = toNumber(row[0]);
    const contactDate = excelSerialToISO(row[1]);
    const customerRaw = cleanStr(row[2]);
    const projectRaw = cleanStr(row[3]);
    const detailAddrRaw = cleanStr(row[4]);
    const serviceRaw = cleanStr(row[5]);
    const brandRaw = cleanStr(row[6]);
    const modelRaw = cleanStr(row[7]);
    const thoRaw = cleanStr(row[8]);
    const roRaw = cleanStr(row[9]);
    const cnRaw = cleanStr(row[10]);
    const pkRaw = cleanStr(row[11]);
    const quoteRaw = row[12];
    const executionDate = excelSerialToISO(row[13]);
    const statusRaw = cleanStr(row[14]);
    const rawCostNum = toNumber(row[15]) ?? 0;
    const collectedNum = toNumber(row[16]) ?? 0;
    const excelProfitNum = toNumber(row[17]) ?? 0;
    const buyRaw = row[18];
    const roleRaw = cleanStr(row[20]);
    const noteRaw = cleanStr(row[21]);
    const hasReferrerFlag = row[22] === true || cleanStr(row[22]).toUpperCase() === 'TRUE';
    const commissionNum = toNumber(row[23]) ?? 0;
    const referrerColRaw = cleanStr(row[24]);

    const cellP = ws1[XLSX.utils.encode_cell({ r: i, c: 15 })];
    const costFormula = typeof cellP?.f === 'string' ? cellP.f : '';

    const status = parseStatus(statusRaw);
    const role = parseRole(roleRaw);
    const reviewFlags: ReviewFlag[] = [];

    // Tổng gốc từ Excel để đối chiếu 100%
    excelRawTotals.allRows.count++;
    excelRawTotals.allRows.sumQ += collectedNum;
    excelRawTotals.allRows.sumP += rawCostNum;
    excelRawTotals.allRows.sumX += commissionNum;
    excelRawTotals.allRows.sumR += excelProfitNum;
    if (status === 'da_xong') {
      excelRawTotals.doneRows.count++;
      excelRawTotals.doneRows.sumQ += collectedNum;
      excelRawTotals.doneRows.sumP += rawCostNum;
      excelRawTotals.doneRows.sumX += commissionNum;
      excelRawTotals.doneRows.sumR += excelProfitNum;
    }

    // 1. Người giới thiệu chính thức (Cột W/X/Y) & nghi ngờ trong tên/ghi chú
    let referrerId: string | undefined;
    if (referrerColRaw) {
      const rKey = slugKey(referrerColRaw);
      let ref = referrersMap.get(rKey);
      if (!ref) {
        ref = {
          id: newUUID(),
          name: referrerColRaw,
          customCommissionType: 'default',
          createdAt: nowISO,
          updatedAt: nowISO,
          deviceId,
        };
        referrersMap.set(rKey, ref);
      }
      referrerId = ref.id;
    }

    if (hasReferrerFlag && commissionNum <= 0) {
      reviewFlags.push('true_thieu_hoa_hong');
    }

    const suggestedReferrerName = !referrerId
      ? extractSuggestedReferrer(customerRaw, noteRaw)
      : undefined;
    if (suggestedReferrerName) {
      reviewFlags.push('nghi_nguoi_gioi_thieu');
    }

    // 2. Khách hàng / Người liên hệ
    const custInfo = parseCustomerCell(customerRaw);
    const source: CustomerSource = referrerId
      ? 'nguoi_gioi_thieu'
      : custInfo.channel === 'zalo'
        ? 'zalo_chua_ro'
        : custInfo.channel === 'fb'
          ? 'fb_chua_ro'
          : 'khac';

    const contactLookupKey = custInfo.phone
      ? `phone:${custInfo.phone}`
      : `name:${slugKey(custInfo.name)}`;

    let contact = contactsMap.get(contactLookupKey);
    if (!contact) {
      contact = {
        id: newUUID(),
        name: custInfo.name,
        phone: custInfo.phone,
        zaloName: custInfo.zaloName,
        facebookName: custInfo.facebookName,
        source,
        role,
        referrerId,
        createdAt: nowISO,
        updatedAt: nowISO,
        deviceId,
      };
      contactsMap.set(contactLookupKey, contact);
    } else {
      if (!contact.phone && custInfo.phone) contact.phone = custInfo.phone;
      if (!contact.zaloName && custInfo.zaloName) contact.zaloName = custInfo.zaloName;
      if (!contact.facebookName && custInfo.facebookName) contact.facebookName = custInfo.facebookName;
      if (contact.role === 'chua_ro' && role !== 'chua_ro') contact.role = role;
      if (!contact.referrerId && referrerId) contact.referrerId = referrerId;
    }

    // 3. Căn hộ / Địa điểm (chuẩn hóa mã căn nhưng KHÔNG tự gộp các kiểu viết khác nhau)
    const { mapsLink, cleanedAddr } = extractMapsLink(detailAddrRaw, noteRaw);
    const normalizedUnit = normalizeUnitCode(cleanedAddr);
    const unitCodeRaw = normalizedUnit ? cleanedAddr.replace(/\n.*/s, '').trim() : '';
    const projectClean = projectRaw || (normalizedUnit ? 'Chưa rõ dự án' : 'Nhà riêng / Khác');

    const exactAptKey = unitCodeRaw
      ? `unit:${slugKey(projectClean)}|raw:${unitCodeRaw.toLowerCase()}`
      : cleanedAddr
        ? `addr:${slugKey(projectClean)}|${slugKey(cleanedAddr)}`
        : `lead:${slugKey(projectClean)}|${contact.id}`;

    let apartment = apartmentsMap.get(exactAptKey);
    if (!apartment) {
      apartment = {
        id: newUUID(),
        project: projectClean,
        unitCode: unitCodeRaw,
        normalizedUnitCode: normalizedUnit,
        detailAddress: cleanedAddr,
        mapsLink,
        ownerContactId: role === 'chu_nha' ? contact.id : undefined,
        currentTenantContactId: role === 'khach_thue' ? contact.id : undefined,
        occupancyHistory: [
          {
            contactId: contact.id,
            role,
            fromDate: contactDate || executionDate,
            isCurrent: true,
          },
        ],
        defaultReferrerId: referrerId,
        createdAt: nowISO,
        updatedAt: nowISO,
        deviceId,
      };
      apartmentsMap.set(exactAptKey, apartment);
    } else {
      if (!apartment.mapsLink && mapsLink) apartment.mapsLink = mapsLink;
      if (role === 'chu_nha') apartment.ownerContactId = contact.id;
      if (role === 'khach_thue') apartment.currentTenantContactId = contact.id;
      if (!apartment.defaultReferrerId && referrerId) apartment.defaultReferrerId = referrerId;
      const alreadyInHistory = apartment.occupancyHistory.some((h) => h.contactId === contact!.id);
      if (!alreadyInHistory) {
        apartment.occupancyHistory.push({
          contactId: contact.id,
          role,
          fromDate: contactDate || executionDate,
          isCurrent: true,
        });
      }
    }

    // 4. Máy lọc nước thuộc căn hộ
    const aptMachines = machinesByApt.get(apartment.id) ?? [];
    const buyISO = excelSerialToISO(buyRaw);
    const buyDateObj: ApproxDate | undefined = buyISO
      ? { isoDate: buyISO, precision: 'exact' }
      : undefined;
    const buyNoteStr = !buyISO && cleanStr(buyRaw) ? cleanStr(buyRaw) : undefined;

    let machine = aptMachines.find(
      (m) =>
        (!brandRaw && m.brand) ||
        (brandRaw && slugKey(m.brand) === slugKey(brandRaw)) ||
        (!m.brand && !brandRaw)
    );
    if (!machine) {
      if (aptMachines.length > 0 && !brandRaw) {
        machine = aptMachines[0];
      } else {
        machine = {
          id: newUUID(),
          apartmentId: apartment.id,
          brand: brandRaw || 'Chưa rõ hãng',
          model: modelRaw,
          purchaseDate: buyDateObj,
          purchaseNote: buyNoteStr,
          createdAt: nowISO,
          updatedAt: nowISO,
          deviceId,
        };
        aptMachines.push(machine);
        machinesByApt.set(apartment.id, aptMachines);
      }
    } else {
      if (machine.brand === 'Chưa rõ hãng' && brandRaw) machine.brand = brandRaw;
      if (!machine.model && modelRaw) machine.model = modelRaw;
      if (!machine.purchaseDate && buyDateObj) machine.purchaseDate = buyDateObj;
      if (!machine.purchaseNote && buyNoteStr) machine.purchaseNote = buyNoteStr;
    }

    // 5. Vật tư & Nhóm lõi
    const parsedTho = parseMaterialCell(thoRaw, 'loi_tho');
    const parsedRo = parseMaterialCell(roRaw, 'loi_ro');
    const parsedCn = parseMaterialCell(cnRaw, 'cum_chuc_nang');
    const parsedPk = parseMaterialCell(pkRaw, 'phu_kien');
    const items: JobItem[] = [
      ...parsedTho.items,
      ...parsedRo.items,
      ...parsedCn.items,
      ...parsedPk.items,
    ];

    if (
      parsedTho.hasMissingImport ||
      parsedRo.hasMissingImport ||
      parsedCn.hasMissingImport ||
      parsedPk.hasMissingImport
    ) {
      reviewFlags.push('thieu_gia_nhap');
    }

    const coreGroupsReplaced: CoreGroup[] = [];
    if (thoRaw) coreGroupsReplaced.push('loi_tho');
    if (roRaw) coreGroupsReplaced.push('loi_ro');
    if (cnRaw) coreGroupsReplaced.push('cum_chuc_nang');

    const serviceTypes = parseServiceTypes(serviceRaw);
    if (
      status === 'da_xong' &&
      items.length === 0 &&
      (serviceTypes.length === 0 || serviceTypes.includes('thay_loi'))
    ) {
      reviewFlags.push('xong_thieu_loi');
    }

    // 6. Kiểm tra STT, Ngày bất thường, Báo giá chữ, Chưa xong mà có tiền
    if (sttNum === null) {
      reviewFlags.push('thieu_stt');
    }

    const isBadYear = (iso?: string) => {
      if (!iso) return false;
      const y = Number(iso.slice(0, 4));
      return y < 2024 || y > 2027;
    };
    if (
      (contactDate && executionDate && executionDate < contactDate) ||
      isBadYear(contactDate) ||
      isBadYear(executionDate)
    ) {
      reviewFlags.push('ngay_bat_thuong');
    }

    let quotedPrice: number | undefined;
    let quotedNote: string | undefined;
    const quoteAsNum = toNumber(quoteRaw);
    if (quoteAsNum !== null) {
      quotedPrice = quoteAsNum;
    } else if (cleanStr(quoteRaw)) {
      quotedNote = cleanStr(quoteRaw);
      reviewFlags.push('bao_gia_dang_chu');
    }

    if (status !== 'da_xong' && (rawCostNum !== 0 || collectedNum !== 0)) {
      reviewFlags.push('chua_xong_co_tien');
    }

    // 7. Tách Vốn vật tư & Hoa hồng cho 4 dòng Uyên (tránh trừ 2 lần 45.000đ)
    let materialCost = rawCostNum;
    const commissionAlreadyIncluded =
      commissionNum > 0 &&
      rawCostNum >= commissionNum &&
      (costFormula.includes(String(commissionNum)) ||
        Math.abs(collectedNum - rawCostNum - excelProfitNum) <= 1);

    if (commissionAlreadyIncluded) {
      materialCost = rawCostNum - commissionNum;
    }

    const profit = collectedNum - materialCost - commissionNum;
    const totalRefPrice = items.reduce((acc, it) => acc + it.refPrice * it.quantity, 0);

    const combinedNotes = [
      noteRaw,
      quotedNote ? `Báo giá (Excel): ${quotedNote}` : '',
      suggestedReferrerName ? `Nghi người giới thiệu: ${suggestedReferrerName}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    jobs.push({
      id: newUUID(),
      stt: sttNum ?? undefined,
      contactDate,
      executionDate,
      apartmentId: apartment.id,
      machineId: machine.id,
      contactId: contact.id,
      serviceTypes,
      items,
      quotedPrice,
      quotedNote,
      useCostOverride: true,
      totalCost: materialCost,
      totalRefPrice,
      collectedAmount: collectedNum,
      referrerId,
      suggestedReferrerName,
      commissionAmount: commissionNum,
      commissionStatus: commissionNum > 0 ? 'da_tra' : undefined,
      commissionPaidDate: commissionNum > 0 ? executionDate || contactDate : undefined,
      profit,
      status,
      coreGroupsReplaced,
      notes: combinedNotes || undefined,
      reviewFlags: reviewFlags.length > 0 ? reviewFlags : undefined,
      sourceRowNumber: excelRowNum,
      importedFromExcel: true,
      createdAt: nowISO,
      updatedAt: nowISO,
      deviceId,
    });
  }

  const apartments = Array.from(apartmentsMap.values());
  const contacts = Array.from(contactsMap.values());
  const referrers = Array.from(referrersMap.values());
  const machines = Array.from(machinesByApt.values()).flat();

  // Tìm nhóm nghi trùng mã căn hộ (cùng dự án & cùng normalizedUnitCode nhưng viết khác nhau)
  const byNormKey = new Map<string, Apartment[]>();
  for (const apt of apartments) {
    if (!apt.normalizedUnitCode) continue;
    const key = `${slugKey(apt.project)}|${apt.normalizedUnitCode}`;
    const list = byNormKey.get(key) ?? [];
    list.push(apt);
    byNormKey.set(key, list);
  }

  const mergeCandidates: MergeCandidate[] = [];
  for (const [, list] of byNormKey.entries()) {
    if (list.length >= 2) {
      mergeCandidates.push({
        id: newUUID(),
        normalizedKey: list[0].normalizedUnitCode,
        project: list[0].project,
        apartmentIds: list.map((a) => a.id),
        resolved: false,
        updatedAt: nowISO,
        deviceId,
      });
    }
  }

  // Đọc Trang tính 2 (Sổ tay) & Trang tính 3 (Tồn đầu kỳ)
  const notebook = parseSheet2Notebook(wb, nowISO, deviceId);
  const { inventory, stockMovements, newMaterials } = parseSheet3Inventory(
    wb,
    existingMaterials,
    todayStr,
    nowISO,
    deviceId
  );

  // Tính tổng hợp tài chính
  const calcTotals = (list: Job[]): FinancialTotals => {
    const collected = list.reduce((s, j) => s + j.collectedAmount, 0);
    const materialCost = list.reduce((s, j) => s + j.totalCost, 0);
    const commission = list.reduce((s, j) => s + j.commissionAmount, 0);
    const profit = list.reduce((s, j) => s + j.profit, 0);
    return {
      jobCount: list.length,
      collected,
      materialCost,
      commission,
      costPlusCommission: materialCost + commission,
      profit,
    };
  };

  const totalsAll = calcTotals(jobs);
  const totalsDone = calcTotals(jobs.filter((j) => j.status === 'da_xong'));

  // Thống kê chi tiết các mục "Cần kiểm tra"
  const countFlag = (flag: ReviewFlag) =>
    jobs.filter((j) => j.reviewFlags?.includes(flag)).length;

  const canChuaRoVaiTro = apartments.filter(
    (a) => !a.ownerContactId && !a.currentTenantContactId
  ).length;

  const khachThieuSdt = contacts.filter((c) => !c.phone).length;

  // Máy chưa có mốc RO hoặc Cụm chức năng (chưa từng thay RO/CN qua mình VÀ không có ngày mua máy)
  const doneJobsByMachine = new Map<string, Job[]>();
  for (const j of jobs) {
    if (j.status !== 'da_xong' || !j.machineId) continue;
    const arr = doneJobsByMachine.get(j.machineId) ?? [];
    arr.push(j);
    doneJobsByMachine.set(j.machineId, arr);
  }
  let mayThieuMocRoCn = 0;
  for (const m of machines) {
    const mJobs = doneJobsByMachine.get(m.id) ?? [];
    const hasRo =
      Boolean(m.purchaseDate) ||
      Boolean(m.externalLastReplaced?.loi_ro) ||
      mJobs.some((j) => j.coreGroupsReplaced.includes('loi_ro'));
    const hasCn =
      Boolean(m.purchaseDate) ||
      Boolean(m.externalLastReplaced?.cum_chuc_nang) ||
      mJobs.some((j) => j.coreGroupsReplaced.includes('cum_chuc_nang'));
    if (!hasRo || !hasCn) {
      mayThieuMocRoCn++;
    }
  }

  const reviewBreakdown: ReviewBreakdown = {
    thieu_stt: countFlag('thieu_stt'),
    ngay_bat_thuong: countFlag('ngay_bat_thuong'),
    xong_thieu_loi: countFlag('xong_thieu_loi'),
    thieu_gia_nhap: countFlag('thieu_gia_nhap'),
    bao_gia_dang_chu: countFlag('bao_gia_dang_chu'),
    chua_xong_co_tien: countFlag('chua_xong_co_tien'),
    true_thieu_hoa_hong: countFlag('true_thieu_hoa_hong'),
    nghi_nguoi_gioi_thieu: countFlag('nghi_nguoi_gioi_thieu'),
    nghi_trung_can: mergeCandidates.length,
    can_chua_ro_vai_tro: canChuaRoVaiTro,
    khach_thieu_sdt: khachThieuSdt,
    may_thieu_moc_ro_cn: mayThieuMocRoCn,
  };

  return {
    apartments,
    machines,
    contacts,
    jobs,
    referrers,
    notebook,
    inventory,
    stockMovements,
    newMaterials,
    mergeCandidates,
    skippedEmptyRows,
    totalsAll,
    totalsDone,
    excelRawTotals,
    reviewBreakdown,
  };
}
